// Audio capture module
import { foldHarmonicPeak, peakProminenceDb } from './harmonicFold.ts';
import { peaksFromSpectrum, type SpectralPeak } from './spectralPeaks.ts';

export class AudioCapture {
  private audioContext: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private freqBuffer: Float32Array | null = null;
  private clipChunks: Float32Array[] = [];
  private clipRecording = false;
  private clipNode: ScriptProcessorNode | null = null;
  private clipMute: GainNode | null = null;

  get isReady(): boolean {
    return !!(this.audioContext && this.analyser);
  }

  async initialize(): Promise<void> {
    try {
      // Prefer the voice/unprocessed mic; AGC helps quiet piano through phone mics
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: true,
          channelCount: 1
        }
      });

      this.audioContext = new AudioContext();
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }

      this.sourceNode = this.audioContext.createMediaStreamSource(this.mediaStream);
      console.log(
        `[AudioCapture] Initialized sampleRate=${this.audioContext.sampleRate} state=${this.audioContext.state}`
      );

      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 8192;
      this.analyser.smoothingTimeConstant = 0.3;
      this.analyser.minDecibels = -100;
      this.analyser.maxDecibels = -10;
      this.sourceNode.connect(this.analyser);
      this.freqBuffer = new Float32Array(this.analyser.frequencyBinCount);
    } catch (error) {
      this.cleanup();
      throw new Error(`마이크 접근 실패: ${(error as Error).message}`);
    }
  }

  getSampleRate(): number {
    return this.audioContext?.sampleRate ?? 44100;
  }

  /** Keep the latest ~1.5 s of mic audio for a calibration diagnostic download. */
  beginMeasurementClip(): void {
    this.clipChunks = [];
    this.clipRecording = true;
    this.ensureClipNode();
  }

  discardMeasurementClip(): void {
    this.clipRecording = false;
    this.clipChunks = [];
  }

  takeMeasurementClip(): { samples: Float32Array; sampleRate: number } | null {
    this.clipRecording = false;
    const sampleRate = this.getSampleRate();
    const chunks = this.clipChunks;
    this.clipChunks = [];
    if (chunks.length === 0) return null;
    const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const samples = new Float32Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      samples.set(chunk, offset);
      offset += chunk.length;
    }
    return { samples, sampleRate };
  }

  private ensureClipNode(): void {
    if (this.clipNode || !this.audioContext || !this.sourceNode) return;
    if (typeof this.audioContext.createScriptProcessor !== 'function') return;
    const node = this.audioContext.createScriptProcessor(4096, 1, 1);
    const mute = this.audioContext.createGain();
    mute.gain.value = 0;
    node.onaudioprocess = (event) => {
      if (!this.clipRecording || !this.audioContext) return;
      const input = event.inputBuffer.getChannelData(0);
      this.clipChunks.push(new Float32Array(input));
      const maxSamples = Math.floor(this.audioContext.sampleRate * 1.5);
      let total = this.clipChunks.reduce((sum, chunk) => sum + chunk.length, 0);
      while (total > maxSamples && this.clipChunks.length > 1) {
        total -= this.clipChunks[0].length;
        this.clipChunks.shift();
      }
    };
    this.sourceNode.connect(node);
    node.connect(mute);
    mute.connect(this.audioContext.destination);
    this.clipNode = node;
    this.clipMute = mute;
  }

  getAudioBuffer(): Float32Array | null {
    if (!this.analyser) return null;
    const buffer = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(buffer);
    return buffer;
  }

  /**
   * Peak magnitude in dB and dominant frequency via FFT (robust fallback).
   * Defaults match practice: 90–2000 Hz, drop a weak low peak, fold harmonics.
   * Calibration passes a wider band and skips the fold so an off-pitch toy
   * piano is stored as heard.
   */
  getSpectrumPeak(options?: {
    minHz?: number;
    maxHz?: number;
    foldHarmonics?: boolean;
    requireLowProminence?: boolean;
  }): { peakDb: number; frequency: number | null } {
    if (!this.analyser || !this.freqBuffer || !this.audioContext) {
      return { peakDb: -Infinity, frequency: null };
    }
    // Cast needed across TS lib versions for Float32Array generics
    this.analyser.getFloatFrequencyData(this.freqBuffer as unknown as Float32Array<ArrayBuffer>);

    const sampleRate = this.audioContext.sampleRate;
    const binHz = sampleRate / this.analyser.fftSize;
    const minHz = options?.minHz ?? 90;
    const maxHz = options?.maxHz ?? 5000;
    const foldHarmonics = options?.foldHarmonics ?? true;
    const requireLowProminence = options?.requireLowProminence ?? true;
    const minBin = Math.max(1, Math.floor(minHz / binHz));
    const maxBin = Math.min(this.freqBuffer.length - 1, Math.floor(maxHz / binHz));

    let bestBin = -1;
    let bestDb = -Infinity;
    for (let i = minBin; i <= maxBin; i++) {
      const db = this.freqBuffer[i];
      if (db > bestDb) {
        bestDb = db;
        bestBin = i;
      }
    }

    if (bestBin < 0 || bestDb < -75) {
      return { peakDb: bestDb, frequency: null };
    }
    
    let frequency = bestBin * binHz;
    
    // For frequencies 90-150 Hz, require clear spectral peak to avoid rumble
    // (Real piano notes have clear peaks; rumble has broad low-frequency energy)
    if (requireLowProminence && frequency < 150) {
      const peakProminence = this.calculatePeakProminence(bestBin, bestDb);
      if (peakProminence < 6) {
        // Not a clear enough peak, likely noise
        return { peakDb: bestDb, frequency: null };
      }
    }
    
    // Practice folds a loud partial down to a likely fundamental.
    // Calibration keeps the peak it heard, even when that is another octave.
    if (foldHarmonics) {
      frequency = this.estimateFundamental(frequency, bestDb, binHz);
    }
    
    return { peakDb: bestDb, frequency };
  }

  /**
   * Strongest partials in the same band as getSpectrumPeak, without folding
   * them into one fundamental. Calibration stores these; practice compares them.
   */
  getSpectrumPeaks(options?: { minHz?: number; maxHz?: number; limit?: number }): SpectralPeak[] {
    if (!this.analyser || !this.freqBuffer || !this.audioContext) return [];
    this.analyser.getFloatFrequencyData(this.freqBuffer as unknown as Float32Array<ArrayBuffer>);
    const binHz = this.audioContext.sampleRate / this.analyser.fftSize;
    return peaksFromSpectrum(
      this.freqBuffer,
      binHz,
      options?.minHz ?? 90,
      options?.maxHz ?? 5000,
      options?.limit ?? 8
    );
  }

  /** Calculate how prominent the peak is compared to neighboring bins */
  private calculatePeakProminence(peakBin: number, peakDb: number): number {
    if (!this.freqBuffer) return 0;
    return peakProminenceDb(this.freqBuffer, peakBin, peakDb);
  }

  /**
   * Estimate the fundamental when the loudest bin is a 2nd or 3rd harmonic.
   * Accepts a fundamental as much as 24 dB under the peak, but not a
   * subharmonic in the rumble band (D4/3 ≈ 98 Hz).
   */
  private estimateFundamental(peakFreq: number, peakDb: number, binHz: number): number {
    if (!this.freqBuffer) return peakFreq;
    return foldHarmonicPeak(this.freqBuffer, binHz, peakFreq, peakDb);
  }

  getLevel(): { rms: number; peak: number } {
    const buffer = this.getAudioBuffer();
    if (!buffer) return { rms: 0, peak: 0 };
    let sum = 0;
    let peak = 0;
    for (let i = 0; i < buffer.length; i++) {
      const v = buffer[i];
      sum += v * v;
      const a = Math.abs(v);
      if (a > peak) peak = a;
    }
    return { rms: Math.sqrt(sum / buffer.length), peak };
  }

  async suspend(): Promise<void> {
    await this.audioContext?.suspend();
  }

  async resume(): Promise<void> {
    if (this.audioContext?.state === 'suspended') {
      await this.audioContext.resume();
    }
  }

  cleanup(): void {
    try {
      this.mediaStream?.getTracks().forEach((track) => track.stop());
    } catch {
      /* ignore */
    }
    try {
      void this.audioContext?.close();
    } catch {
      /* ignore */
    }
    try {
      this.clipNode?.disconnect();
      this.clipMute?.disconnect();
    } catch {
      /* ignore */
    }
    this.clipNode = null;
    this.clipMute = null;
    this.clipRecording = false;
    this.clipChunks = [];
    this.audioContext = null;
    this.mediaStream = null;
    this.analyser = null;
    this.sourceNode = null;
    this.freqBuffer = null;
  }

  get state(): string {
    return this.audioContext?.state || 'closed';
  }
}
