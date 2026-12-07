import type { MatchResult } from '../../types';
import { frequencyToMidi, midiToFrequency } from '../../utils.ts';
import { clampCalibratedTolerance } from '../calibration/pitchCalibration.ts';
import {
  aggregateFingerprint,
  judgeFingerprint,
  type FingerprintKey,
  type SpectralPeak
} from '../calibration/fingerprint.ts';

/**
 * Mic acceptance for every expected note, flat and sharp.
 * One semitone. A neighboring white key a whole step away (C or E vs D, ±200¢)
 * stays outside. A black key exactly one semitone away is on the boundary and
 * is accepted.
 */
export const MIC_FLAT_TOLERANCE_CENTS = 100;
export const MIC_SHARP_TOLERANCE_CENTS = 100;

/**
 * Stored settings from the −80/+50 window must not keep rejecting notes.
 * Mic mode always uses the current ±100¢ window.
 */
export function coerceMicTolerance(): {
  toleranceCents: number;
  flatToleranceCents: number;
  sharpToleranceCents: number;
} {
  return {
    toleranceCents: MIC_FLAT_TOLERANCE_CENTS,
    flatToleranceCents: MIC_FLAT_TOLERANCE_CENTS,
    sharpToleranceCents: MIC_SHARP_TOLERANCE_CENTS
  };
}

/** Partials the mic reports instead of the written fundamental. 2× is the octave. */
export const EXPECTED_NOTE_HARMONIC_RATIOS = [1 / 2, 2, 3] as const;

/**
 * One bad frame must not wipe sustain progress. Long enough to cover a
 * throttled detector frame, short enough that a held wrong note still resets.
 */
export const MATCH_DROPOUT_GRACE_MS = 80;

export interface NoteMatchingConfig {
  /**
   * Symmetric fallback when flat/sharp bounds are omitted.
   * Mic path passes flatToleranceCents / sharpToleranceCents (±100).
   */
  toleranceCents: number;
  /**
   * How many cents below the target still count as a match (flat side).
   * Defaults to toleranceCents when omitted.
   * Mic default is MIC_FLAT_TOLERANCE_CENTS (100) for every expected note.
   */
  flatToleranceCents?: number;
  /**
   * How many cents above the target still count as a match (sharp side).
   * Defaults to toleranceCents when omitted.
   * Mic default is MIC_SHARP_TOLERANCE_CENTS (100) for every expected note.
   */
  sharpToleranceCents?: number;
  sustainWindowMs: number;
  debounceMs: number;
  a4Hz?: number;
  /**
   * Standard pitch for uncalibrated notes. When omitted, `a4Hz` is used.
   * The app passes the configured reference (default A4 = 445 Hz).
   */
  getA4Hz?: () => number;
  /**
   * Measured Hz for a MIDI note, if that key has been calibrated.
   * Judging compares the mic to this frequency, not to the nearest note name.
   * A value near some other note's standard pitch is still this note's target.
   */
  measuredHzForMidi?: (midi: number) => number | undefined;
  /** ± cents around the measured frequency, or around each stored partial. Clamped to 20–50, default 30. */
  calibratedToleranceCents?: number | (() => number);
  /** Peaks stored for a key. Missing or a single Hz-only note uses frequency matching. */
  peaksForMidi?: (midi: number) => SpectralPeak[] | undefined;
}

/** True when centsOff is within [-flatTolerance, +sharpTolerance]. */
export function isWithinCentsTolerance(
  centsOff: number,
  flatToleranceCents: number,
  sharpToleranceCents: number
): boolean {
  return centsOff >= -flatToleranceCents && centsOff <= sharpToleranceCents;
}

/** Continuous (unrounded) MIDI from frequency. */
export function frequencyToContinuousMidi(frequency: number, a4Hz: number): number {
  return 69 + 12 * Math.log2(frequency / a4Hz);
}

/**
 * Nearest MIDI of `pitchClass` to `continuousMidi`, and cents from that pitch.
 * Used so flat-of-target frequencies (which round to the note below) can still match.
 */
export function centsToPitchClass(
  continuousMidi: number,
  pitchClass: number
): { nearestMidi: number; centsOff: number } {
  const pc = ((pitchClass % 12) + 12) % 12;
  const nearestMidi = Math.round((continuousMidi - pc) / 12) * 12 + pc;
  const centsOff = (continuousMidi - nearestMidi) * 100;
  return { nearestMidi, centsOff };
}

export interface ExpectedFrequencyMatch {
  matched: boolean;
  /** Cents versus the closest accepted reference, or the closest reference if none match. */
  centsOff: number;
}

/**
 * True when `detectedHz` is within the cents window of the expected note's
 * pitch class (any octave) or of 1/2×, 2×, or 3× that written note.
 * The 3× term is what lets a D whose loudest partial is A still count as D.
 * The same rule is used for every pitch, not only D.
 */
export function matchFrequencyToExpected(
  detectedHz: number,
  targetMidi: number,
  a4Hz: number,
  flatToleranceCents: number,
  sharpToleranceCents: number
): ExpectedFrequencyMatch {
  const continuousMidi = frequencyToContinuousMidi(detectedHz, a4Hz);
  const pitchClass = ((targetMidi % 12) + 12) % 12;
  const byPitchClass = centsToPitchClass(continuousMidi, pitchClass);
  const targetHz = midiToFrequency(targetMidi, a4Hz);
  const candidates = [byPitchClass.centsOff];
  for (const ratio of EXPECTED_NOTE_HARMONIC_RATIOS) {
    candidates.push(1200 * Math.log2(detectedHz / (targetHz * ratio)));
  }

  const inWindow = candidates.filter((centsOff) =>
    isWithinCentsTolerance(centsOff, flatToleranceCents, sharpToleranceCents)
  );
  const pool = inWindow.length > 0 ? inWindow : candidates;
  pool.sort((a, b) => Math.abs(a) - Math.abs(b));
  return { matched: inWindow.length > 0, centsOff: pool[0] };
}

/**
 * Accept `detectedHz` when it is within ±tolerance of the stored measurement,
 * or of 1/2×, 2×, or 3× that measurement. The written note's standard pitch
 * is not consulted — a key whose mic reading sits on another note still matches
 * only around the stored Hz.
 */
export function matchCalibratedFrequency(
  detectedHz: number,
  measuredHz: number,
  toleranceCents: number
): ExpectedFrequencyMatch {
  if (
    !Number.isFinite(detectedHz) ||
    detectedHz <= 0 ||
    !Number.isFinite(measuredHz) ||
    measuredHz <= 0
  ) {
    return { matched: false, centsOff: Number.POSITIVE_INFINITY };
  }
  const windowCents = clampCalibratedTolerance(toleranceCents);
  const ratios = [1, ...EXPECTED_NOTE_HARMONIC_RATIOS];
  const candidates = ratios.map((ratio) => 1200 * Math.log2(detectedHz / (measuredHz * ratio)));
  const inWindow = candidates.filter((centsOff) =>
    isWithinCentsTolerance(centsOff, windowCents, windowCents)
  );
  const pool = inWindow.length > 0 ? inWindow : candidates;
  pool.sort((a, b) => Math.abs(a) - Math.abs(b));
  return { matched: inWindow.length > 0, centsOff: pool[0] };
}

const RELEASE_DIP_RATIO = 0.75;
const ATTACK_RATIO = 1.25;
const QUIET_PEAK = 0.025;
const RELEASE_TIMEOUT_MS = 350;

export class NoteMatcher {
  private config: NoteMatchingConfig;
  private currentTargetNote: number | null = null;
  private matchStartTime: number | null = null;
  private lastMatchTime: number = 0;
  private lastMatchedPitchClass: number | null = null;
  private lastMatchedMidi: number | null = null;
  private lastInWindowAt: number | null = null;
  private requiresRelease: boolean = false;
  private releasedSeen: boolean = false;
  private peakAtMatch: number = 0;
  private minPeakSinceMatch: number = 0;
  private releaseGateArmedTime: number = 0;
  private livePeaks: SpectralPeak[] = [];
  private recentPeakFrames: Array<{ t: number; peaks: SpectralPeak[] }> = [];

  constructor(config: NoteMatchingConfig) {
    this.config = config;
  }

  private resolveA4(): number {
    const custom = this.config.getA4Hz?.();
    if (custom != null && Number.isFinite(custom) && custom > 0) return custom;
    return this.config.a4Hz ?? 440;
  }

  /** Stored Hz for this written note, or undefined when the note is not calibrated. */
  private measuredHz(midi: number): number | undefined {
    const hz = this.config.measuredHzForMidi?.(midi);
    if (hz == null || !Number.isFinite(hz) || hz <= 0) return undefined;
    return hz;
  }

  private storedPeaks(midi: number): SpectralPeak[] | undefined {
    const peaks = this.config.peaksForMidi?.(midi);
    if (!peaks || peaks.length < 2) return undefined;
    return peaks;
  }

  private fingerprintKeys(): FingerprintKey[] {
    const lookup = this.config.peaksForMidi;
    if (!lookup) return [];
    const keys: FingerprintKey[] = [];
    for (let midi = 0; midi <= 127; midi += 1) {
      const peaks = lookup(midi);
      if (peaks && peaks.length >= 2) keys.push({ midi, peaks });
    }
    return keys;
  }

  private calibratedTolerance(): number {
    const raw = this.config.calibratedToleranceCents;
    const tolerance = typeof raw === 'function' ? raw() : raw;
    return clampCalibratedTolerance(tolerance);
  }

  /** Same 150–200 ms window calibration uses, so one noisy frame cannot decide. */
  private rememberPeaks(peaks: SpectralPeak[], now: number): void {
    if (peaks.length > 0) this.recentPeakFrames.push({ t: now, peaks });
    const cutoff = now - 180;
    this.recentPeakFrames = this.recentPeakFrames.filter((frame) => frame.t >= cutoff);
    const aggregated = aggregateFingerprint(
      this.recentPeakFrames.map((frame) => frame.peaks),
      this.calibratedTolerance()
    );
    this.livePeaks = aggregated?.peaks ?? [];
  }

  private evaluateFrequency(
    detectedFrequency: number,
    midi: number,
    a4: number,
    flatToleranceCents: number,
    sharpToleranceCents: number
  ): ExpectedFrequencyMatch {
    const peaks = this.storedPeaks(midi);
    if (peaks && this.livePeaks.length > 0) {
      const judgement = judgeFingerprint(
        this.livePeaks,
        this.fingerprintKeys(),
        midi,
        this.calibratedTolerance()
      );
      if (judgement.matched) {
        return { matched: true, centsOff: judgement.centsOff };
      }
      // A tie falls through to Hz. A clear loss to another key does not.
      if (!judgement.ambiguous) {
        return { matched: false, centsOff: judgement.centsOff };
      }
    }
    const measured = this.measuredHz(midi);
    if (measured != null) {
      const tolerance = this.calibratedTolerance();
      return matchCalibratedFrequency(detectedFrequency, measured, tolerance);
    }
    return matchFrequencyToExpected(
      detectedFrequency,
      midi,
      a4,
      flatToleranceCents,
      sharpToleranceCents
    );
  }

  /** Resolved flat/sharp windows for the uncalibrated mic match path. */
  getCentsToleranceBounds(): { flatToleranceCents: number; sharpToleranceCents: number } {
    const flatToleranceCents = this.config.flatToleranceCents ?? this.config.toleranceCents;
    const sharpToleranceCents = this.config.sharpToleranceCents ?? this.config.toleranceCents;
    return { flatToleranceCents, sharpToleranceCents };
  }

  setTargetNote(midiNote: number): void {
    this.currentTargetNote = midiNote;
    this.matchStartTime = null;
    this.lastInWindowAt = null;
    const newPitchClass = this.getPitchClass(midiNote);
    if (this.lastMatchedPitchClass !== null && newPitchClass !== this.lastMatchedPitchClass) {
      this.clearReleaseGate();
    }
  }

  private getPitchClass(midiNote: number): number {
    return ((midiNote % 12) + 12) % 12;
  }

  private isPitchClassMatch(detected: number, target: number): boolean {
    return this.getPitchClass(detected) === this.getPitchClass(target);
  }

  private clearReleaseGate(): void {
    this.requiresRelease = false;
    this.releasedSeen = false;
  }

  private armReleaseGate(peakLevel: number): void {
    this.requiresRelease = true;
    this.releasedSeen = false;
    this.peakAtMatch = peakLevel;
    this.minPeakSinceMatch = peakLevel;
    this.releaseGateArmedTime = Date.now();
  }

  private updateReleaseGate(detectedFrequency: number | null, peakLevel: number): void {
    if (!this.requiresRelease) return;

    const now = Date.now();
    const timeSinceArmed = now - this.releaseGateArmedTime;

    this.minPeakSinceMatch = Math.min(this.minPeakSinceMatch, peakLevel);

    const noPitch = !detectedFrequency;
    const quiet = peakLevel <= QUIET_PEAK;
    const dipped = this.peakAtMatch > 0 && peakLevel <= this.peakAtMatch * RELEASE_DIP_RATIO;
    if (noPitch || quiet || dipped) {
      this.releasedSeen = true;
    }

    const trough = Math.max(this.minPeakSinceMatch, 0.005);
    const strongEnough = peakLevel >= Math.max(0.035, this.peakAtMatch * 0.25);
    const attack = peakLevel >= trough * ATTACK_RATIO;
    
    if (this.releasedSeen && attack && strongEnough) {
      this.clearReleaseGate();
    }
    
    // Auto-clear release gate after timeout if pitch is still detected with sufficient energy
    // This helps when playing consecutive notes on a real piano without perfect silence
    if (timeSinceArmed > RELEASE_TIMEOUT_MS && detectedFrequency != null && strongEnough) {
      this.clearReleaseGate();
    }
  }

  checkMatch(
    detectedFrequency: number | null,
    peakLevel: number = 0,
    livePeaks: SpectralPeak[] = []
  ): MatchResult {
    const now = Date.now();
    this.livePeaks = livePeaks;
    this.rememberPeaks(livePeaks, now);

    if (!this.currentTargetNote) {
      this.matchStartTime = null;
      this.clearReleaseGate();
      return this.createResult(false, 0);
    }

    this.updateReleaseGate(detectedFrequency, peakLevel);

    if (now - this.lastMatchTime < this.config.debounceMs) {
      return this.createResult(false, 0);
    }

    const a4 = this.resolveA4();
    const { flatToleranceCents, sharpToleranceCents } = this.getCentsToleranceBounds();

    if (!detectedFrequency) {
      return this.holdOrResetSustain(now, null, null);
    }

    // A key with a stored fingerprint is accepted when its partials fit the live
    // spectrum better than the other calibrated keys. A key with only a stored
    // Hz (older profiles) stays on that Hz ±N, including 1/2×, 2×, and 3×.
    // Uncalibrated notes stay on standard pitch ±100¢.
    const evaluation = this.evaluateFrequency(
      detectedFrequency,
      this.currentTargetNote,
      a4,
      flatToleranceCents,
      sharpToleranceCents
    );
    const detectedMidi = frequencyToMidi(detectedFrequency, a4);

    // Still holding the note we just accepted, including its octave and 3rd harmonic.
    // Otherwise a D that the mic reports as A clears the repeat gate and skips ahead.
    if (this.requiresRelease && this.lastMatchedMidi !== null) {
      const held = this.evaluateFrequency(
        detectedFrequency,
        this.lastMatchedMidi,
        a4,
        flatToleranceCents,
        sharpToleranceCents
      );
      if (held.matched) {
        this.matchStartTime = null;
        this.lastInWindowAt = null;
        return this.createResult(false, 0, detectedMidi, evaluation.centsOff);
      }
      this.clearReleaseGate();
    }

    if (!evaluation.matched) {
      return this.holdOrResetSustain(now, detectedMidi, evaluation.centsOff);
    }

    this.lastInWindowAt = now;
    if (!this.matchStartTime) {
      this.matchStartTime = now;
    }
    const sustainedMs = now - this.matchStartTime;

    if (sustainedMs >= this.config.sustainWindowMs) {
      this.lastMatchTime = now;
      this.matchStartTime = null;
      this.lastInWindowAt = null;
      // Record the written note (not the rounded detection) so a flat D, or
      // a D heard as its 3rd harmonic, still gates the next repeated D.
      this.lastMatchedPitchClass = this.getPitchClass(this.currentTargetNote);
      this.lastMatchedMidi = this.currentTargetNote;
      this.armReleaseGate(peakLevel);
      return this.createResult(true, sustainedMs, this.currentTargetNote, evaluation.centsOff);
    }

    return this.createResult(false, sustainedMs, detectedMidi, evaluation.centsOff);
  }

  /**
   * Keep a sustain streak alive across a short dropout. Silence does not
   * unlock a repeated note; a pitch that stays outside the window past the
   * grace period does.
   */
  private holdOrResetSustain(
    now: number,
    detectedMidi: number | null,
    centsOff: number | null
  ): MatchResult {
    if (
      this.matchStartTime != null &&
      this.lastInWindowAt != null &&
      now - this.lastInWindowAt <= MATCH_DROPOUT_GRACE_MS
    ) {
      return this.createResult(
        false,
        now - this.matchStartTime,
        detectedMidi ?? undefined,
        centsOff ?? undefined
      );
    }
    this.matchStartTime = null;
    this.lastInWindowAt = null;
    if (detectedMidi != null) {
      this.clearReleaseGate();
    }
    return this.createResult(false, 0, detectedMidi ?? undefined, centsOff ?? undefined);
  }

  matchInstant(midiNote: number): MatchResult {
    const now = Date.now();

    if (now - this.lastMatchTime < this.config.debounceMs) {
      return this.createResult(false, 0);
    }

    if (!this.currentTargetNote) {
      return this.createResult(false, 0);
    }

    // Use octave-invariant matching: compare pitch classes
    const isMatch = this.isPitchClassMatch(midiNote, this.currentTargetNote);

    if (isMatch) {
      this.lastMatchTime = now;
      this.matchStartTime = null;
      // For instant matches (soft keyboard), each tap is discrete
      // Record the matched pitch class but clear release requirement
      // since the next tap will be a new action
      const pitchClass = this.getPitchClass(midiNote);
      this.lastMatchedPitchClass = pitchClass;
      this.lastMatchedMidi = midiNote;
      this.clearReleaseGate();
      return this.createResult(true, 0, midiNote, 0);
    } else {
      return this.createResult(false, 0, midiNote, undefined);
    }
  }

  private createResult(
    matched: boolean,
    sustainedMs: number,
    detectedNote?: number,
    centsOff?: number
  ): MatchResult {
    return {
      matched,
      targetNote: this.currentTargetNote!,
      detectedNote: detectedNote ?? null,
      centsOff: centsOff ?? null,
      sustainedMs
    };
  }

  reset(): void {
    this.matchStartTime = null;
    this.lastMatchTime = 0;
    this.lastMatchedPitchClass = null;
    this.lastMatchedMidi = null;
    this.lastInWindowAt = null;
    this.peakAtMatch = 0;
    this.minPeakSinceMatch = 0;
    this.releaseGateArmedTime = 0;
    this.livePeaks = [];
    this.recentPeakFrames = [];
    this.clearReleaseGate();
  }
}
