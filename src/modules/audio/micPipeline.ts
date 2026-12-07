import { YIN_HOLDOVER_MS } from '../../utils.ts';
import { chooseMicFrequency } from './chooseMicFrequency.ts';
import { AudioCapture } from './AudioCapture.ts';
import {
  MIC_SPECTRUM_OPTIONS,
  micPitchDetectorConfig
} from './micPipelineConfig.ts';
import { PitchDetector } from './PitchDetector.ts';
import type { SpectralPeak } from './spectralPeaks.ts';

export {
  MIC_PITCH_DETECTOR_OPTIONS,
  MIC_SPECTRUM_OPTIONS,
  micPitchDetectorConfig
} from './micPipelineConfig.ts';

export function createMicPitchDetector(sampleRate: number): PitchDetector {
  return new PitchDetector(micPitchDetectorConfig(sampleRate));
}

export interface MicHoldState {
  lastYin: { freq: number; at: number } | null;
}

export interface MicFrame {
  /** Frequency passed to judging and shown on the pitch monitor. */
  frequency: number | null;
  source: string;
  clarity: number;
  peak: number;
  peakDb: number;
  levelPct: number;
  /** Partials from the same FFT frame. Empty when the spectrum is quiet. */
  peaks: SpectralPeak[];
}

/**
 * YIN, FFT peak, and holdover combined the same way in practice and calibration.
 * The returned frequency is the only Hz either screen should display or store.
 */
export function readMicFrame(
  capture: AudioCapture,
  detector: PitchDetector,
  hold: MicHoldState,
  now = Date.now(),
  pitch?: { isResonance?: (hz: number) => boolean; noteHz?: number[]; toleranceCents?: number }
): MicFrame {
  const level = capture.getLevel();
  const spectrum = capture.getSpectrumPeak({ ...MIC_SPECTRUM_OPTIONS });
  const peaks = capture.getSpectrumPeaks({
    minHz: MIC_SPECTRUM_OPTIONS.minHz,
    maxHz: MIC_SPECTRUM_OPTIONS.maxHz
  });
  const buffer = capture.getAudioBuffer();
  const yinResult = buffer ? detector.detect(buffer) : null;
  const yinFreq = yinResult?.trusted === false ? null : (yinResult?.frequency ?? null);
  const resonance = pitch?.isResonance ?? (() => false);
  if (yinFreq != null && !resonance(yinFreq)) {
    hold.lastYin = { freq: yinFreq, at: now };
  }
  const recentYin =
    yinFreq == null && hold.lastYin && now - hold.lastYin.at <= YIN_HOLDOVER_MS
      ? hold.lastYin.freq
      : null;
  const resolved = chooseMicFrequency({
    yinHz: yinFreq,
    fftHz: spectrum.frequency,
    recentYinHz: recentYin,
    peaks,
    isResonance: resonance,
    noteHz: pitch?.noteHz,
    toleranceCents: pitch?.toleranceCents
  });
  const frequency = resolved.frequency;
  const clarity = yinFreq != null ? (yinResult?.clarity ?? 0.7) : frequency != null ? 0.7 : 0;
  return {
    frequency,
    source: resolved.source,
    clarity,
    peak: level.peak,
    peakDb: spectrum.peakDb,
    levelPct: Math.min(100, Math.round(level.peak * 400)),
    peaks
  };
}
