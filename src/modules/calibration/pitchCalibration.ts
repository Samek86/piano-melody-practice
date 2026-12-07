import { calculateCentsOff, frequencyToMidi, midiToFrequency, midiToNoteNameEng } from '../../utils.ts';

/** Configured standard pitch. The user's piano is tuned around A4 = 445 Hz. */
export const DEFAULT_REFERENCE_A4_HZ = 445;
export const MIN_REFERENCE_A4_HZ = 400;
export const MAX_REFERENCE_A4_HZ = 500;

/** Cents window around a stored measurement. Adjustable, default 30. */
export const DEFAULT_CALIBRATED_TOLERANCE_CENTS = 30;
export const MIN_CALIBRATED_TOLERANCE_CENTS = 20;
export const MAX_CALIBRATED_TOLERANCE_CENTS = 50;

/** Two stored measurements this close get a warning. They are still both kept. */
export const CLOSE_MEASUREMENT_CENTS = 60;

/**
 * Kawai 32-key mini piano, F3–C6. Profiles default to this span and can widen it.
 * F3 is MIDI 53, C6 is MIDI 84 (32 chromatic keys).
 */
export const DEFAULT_RANGE_LOW_MIDI = 53;
export const DEFAULT_RANGE_HIGH_MIDI = 84;
/** Lowest and highest notes the range selectors offer (A0–C8). */
export const SELECTABLE_RANGE_LOW_MIDI = 21;
export const SELECTABLE_RANGE_HIGH_MIDI = 108;

/**
 * Calibration keeps any detected pitch in this band, including readings an
 * octave or more away from the key being measured. Outside the band is silence
 * or a detector glitch, not a rejected note.
 */
export const CAPTURE_MIN_HZ = 80;
export const CAPTURE_MAX_HZ = 5000;

/**
 * After the first detected frame, keep listening this long and store the median
 * of the settled part. Long enough to skip the attack, short enough to hold a key.
 */
export const CAPTURE_WINDOW_MS = 1500;
export const CAPTURE_SETTLE_MS = 200;
/** Give up if the mic never hears a tone after the button press. */
export const CAPTURE_TIMEOUT_MS = 4000;

export function clampReferenceA4(value: number | undefined): number {
  if (value == null || !Number.isFinite(value)) return DEFAULT_REFERENCE_A4_HZ;
  return Math.min(MAX_REFERENCE_A4_HZ, Math.max(MIN_REFERENCE_A4_HZ, value));
}

export function clampCalibratedTolerance(value: number | undefined): number {
  if (value == null || !Number.isFinite(value)) return DEFAULT_CALIBRATED_TOLERANCE_CENTS;
  return Math.min(
    MAX_CALIBRATED_TOLERANCE_CENTS,
    Math.max(MIN_CALIBRATED_TOLERANCE_CENTS, value)
  );
}

/** Median of the finite positive frequencies. Even counts average the two middle values. */
export function medianHz(values: number[]): number | null {
  const sorted = values.filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export interface CaptureSample {
  t: number;
  hz: number;
}

export interface CaptureSession {
  midi: number;
  startedAt: number;
  toneStartedAt: number | null;
  samples: CaptureSample[];
}

export function startCapture(midi: number, now: number): CaptureSession {
  return { midi, startedAt: now, toneStartedAt: null, samples: [] };
}

/** True for any finite Hz in the capture band. The expected MIDI note is not consulted. */
/** Hz written onto a key. Always the median mic reading, never a fingerprint peak. */
export function hzToStore(medianHz: number | null): number | null {
  if (medianHz == null || !Number.isFinite(medianHz) || !(medianHz > 0)) return null;
  return medianHz;
}

export function isCapturableFrequency(hz: number | null | undefined): hz is number {
  return typeof hz === 'number' && Number.isFinite(hz) && hz >= CAPTURE_MIN_HZ && hz <= CAPTURE_MAX_HZ;
}

export function pushCaptureSample(
  session: CaptureSession,
  now: number,
  hz: number | null
): CaptureSession {
  if (!isCapturableFrequency(hz)) return session;
  return {
    ...session,
    toneStartedAt: session.toneStartedAt ?? now,
    samples: [...session.samples, { t: now, hz }]
  };
}

export type CaptureOutcome = 'pending' | 'ready' | 'timeout';

/**
 * `ready` once the tone has been heard for CAPTURE_WINDOW_MS.
 * `timeout` if nothing was detected for CAPTURE_TIMEOUT_MS.
 * Silence after the tone has started does not cancel the window.
 */
export function captureOutcome(session: CaptureSession, now: number): CaptureOutcome {
  if (session.toneStartedAt == null) {
    return now - session.startedAt >= CAPTURE_TIMEOUT_MS ? 'timeout' : 'pending';
  }
  return now - session.toneStartedAt >= CAPTURE_WINDOW_MS ? 'ready' : 'pending';
}

/**
 * Median of samples after the attack. If the whole take is shorter than the
 * settle time, the median of every sample is used — a short take is still saved.
 */
export function stableMedianHz(samples: CaptureSample[], settleMs = CAPTURE_SETTLE_MS): number | null {
  if (samples.length === 0) return null;
  const origin = samples[0].t;
  const settled = samples.filter((sample) => sample.t >= origin + settleMs);
  const chosen = settled.length > 0 ? settled : samples;
  return medianHz(chosen.map((sample) => sample.hz));
}

export interface SongPitchSource {
  notes: Array<{ pitch?: number; rest?: boolean }>;
}

/**
 * Every chromatic MIDI note from the lowest to the highest pitch in the songs,
 * including server overrides passed in as extra songs. Ordered low to high.
 */
export function calibrationNoteRange(songs: SongPitchSource[]): number[] {
  let min = Infinity;
  let max = -Infinity;
  for (const song of songs) {
    for (const note of song.notes) {
      if (note.rest || note.pitch == null || !Number.isFinite(note.pitch)) continue;
      const midi = Math.round(note.pitch);
      if (midi < min) min = midi;
      if (midi > max) max = midi;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  return chromaticRange(min, max);
}

export function clampSelectableMidi(value: number | undefined, fallback: number): number {
  if (value == null || !Number.isFinite(value)) return fallback;
  const midi = Math.round(value);
  return Math.min(SELECTABLE_RANGE_HIGH_MIDI, Math.max(SELECTABLE_RANGE_LOW_MIDI, midi));
}

/** Chromatic MIDI notes from low to high, inclusive. */
export function chromaticRange(lowMidi: number, highMidi: number): number[] {
  const low = Math.round(lowMidi);
  const high = Math.round(highMidi);
  if (!Number.isFinite(low) || !Number.isFinite(high) || high < low) return [];
  const notes: number[] = [];
  for (let midi = low; midi <= high; midi += 1) notes.push(midi);
  return notes;
}

/** Song pitches that sit outside the profile's chosen keyboard. Gaps between song notes are not listed. */
export function songNotesOutsideRange(
  songs: SongPitchSource[],
  lowMidi: number,
  highMidi: number
): number[] {
  const found = new Set<number>();
  for (const song of songs) {
    for (const note of song.notes) {
      if (note.rest || note.pitch == null || !Number.isFinite(note.pitch)) continue;
      const midi = Math.round(note.pitch);
      if (midi < lowMidi || midi > highMidi) found.add(midi);
    }
  }
  return [...found].sort((a, b) => a - b);
}

export function measurementProgress(
  midiNotes: number[],
  measured: Record<string, number>
): { measured: number; total: number } {
  let count = 0;
  for (const midi of midiNotes) {
    const hz = measured[String(midi)];
    if (typeof hz === 'number' && Number.isFinite(hz) && hz > 0) count += 1;
  }
  return { measured: count, total: midiNotes.length };
}

export interface CloseMeasurement {
  midiA: number;
  midiB: number;
  cents: number;
}

/** Pairs whose stored frequencies sit within ~60 cents. Octave duplicates are not close. */
export function findCloseMeasurements(
  measured: Record<string, number>,
  limitCents = CLOSE_MEASUREMENT_CENTS
): CloseMeasurement[] {
  const entries: Array<{ midi: number; hz: number }> = [];
  for (const [key, hz] of Object.entries(measured)) {
    const midi = Number(key);
    if (!Number.isInteger(midi) || !Number.isFinite(hz) || hz <= 0) continue;
    entries.push({ midi, hz });
  }
  entries.sort((a, b) => a.hz - b.hz);
  const found: CloseMeasurement[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const cents = Math.abs(calculateCentsOff(entries[j].hz, entries[i].hz));
      if (cents <= limitCents + 1e-6) {
        found.push({ midiA: entries[i].midi, midiB: entries[j].midi, cents });
      } else {
        break;
      }
    }
  }
  return found;
}

/**
 * Warning only. A measurement that lands on another note's pitch is still the
 * value for `midi` — callers must save it.
 * Returns null when the reading is still the same note and under a semitone off.
 */
export function measurementWarning(
  midi: number,
  measuredHz: number,
  referenceA4Hz: number
): string | null {
  if (!Number.isFinite(measuredHz) || measuredHz <= 0) return null;
  const standardHz = midiToFrequency(midi, referenceA4Hz);
  const cents = calculateCentsOff(measuredHz, standardHz);
  const nearest = frequencyToMidi(measuredHz, referenceA4Hz);
  const soundsLikeAnotherNote = !Number.isFinite(nearest) || nearest !== midi;
  if (!soundsLikeAnotherNote && Math.abs(cents) < 100) return null;
  const heard = Number.isFinite(nearest) ? midiToNoteNameEng(nearest) : '?';
  const written = midiToNoteNameEng(midi);
  const sign = cents > 0 ? '+' : '';
  return (
    `${written} 측정값 ${measuredHz.toFixed(1)} Hz는 표준 ${standardHz.toFixed(1)} Hz와 ` +
    `${sign}${Math.round(cents)}센트 차이이고 ${heard}에 가깝습니다. ` +
    '다른 음처럼 들려도 이 건반의 값으로 저장했습니다.'
  );
}

export function collisionWarningText(pair: CloseMeasurement): string {
  const cents = Math.round(pair.cents);
  return (
    `${midiToNoteNameEng(pair.midiA)}와 ${midiToNoteNameEng(pair.midiB)}의 측정값이 ` +
    `${cents}센트로 가깝습니다 (약 60센트 이내). 둘 다 저장되어 있고, 판정은 지금 쳐야 하는 음의 측정값을 기준으로 합니다.`
  );
}

export interface LivePitchReading {
  frequencyHz: number;
  nearestMidi: number;
  standardHz: number;
  standardCents: number;
  calibratedHz: number | null;
  calibratedCents: number | null;
}

function lookupMeasured(
  measured: ReadonlyMap<number, number> | Record<string, number>,
  midi: number
): number | undefined {
  const hz =
    measured instanceof Map
      ? measured.get(midi)
      : (measured as Record<string, number>)[String(midi)];
  return typeof hz === 'number' && Number.isFinite(hz) && hz > 0 ? hz : undefined;
}

/** Nearest note plus cents against its stored value (if any) and against standard pitch. */
export function describeLivePitch(
  frequency: number | null,
  referenceA4Hz: number,
  measured: ReadonlyMap<number, number> | Record<string, number>
): LivePitchReading | null {
  if (frequency == null || !Number.isFinite(frequency) || frequency <= 0) return null;
  const a4 = clampReferenceA4(referenceA4Hz);
  const nearestMidi = frequencyToMidi(frequency, a4);
  if (!Number.isFinite(nearestMidi)) return null;
  const standardHz = midiToFrequency(nearestMidi, a4);
  const calibratedHz = lookupMeasured(measured, nearestMidi) ?? null;
  return {
    frequencyHz: frequency,
    nearestMidi,
    standardHz,
    standardCents: calculateCentsOff(frequency, standardHz),
    calibratedHz,
    calibratedCents: calibratedHz == null ? null : calculateCentsOff(frequency, calibratedHz)
  };
}

/** 0–100 position of a cents needle. Values outside ±span pin to the ends. */
export function gaugePercent(cents: number, span = 50): number {
  if (!Number.isFinite(cents) || span <= 0) return 50;
  const clamped = Math.max(-span, Math.min(span, cents));
  return ((clamped + span) / (2 * span)) * 100;
}

export function formatHz(hz: number): string {
  return `${hz.toFixed(1)} Hz`;
}

export function formatCents(cents: number): string {
  if (!Number.isFinite(cents)) return '—';
  const rounded = Math.round(cents * 10) / 10;
  if (rounded === 0) return '0.0¢';
  const body = `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)}`;
  return `${body}¢`;
}
