import { midiToFrequency } from '../../utils.ts';
import { isKeySpecificPeak, type SpectralPeak } from './fingerprint.ts';
import { activeProfile, type PianoProfile, type PianoProfileDocument } from './pianoProfiles.ts';

/** A stored Hz this far from standard × offset is not used for judging. */
export const OCTAVE_OFFSET_TRUST_CENTS = 150;

/**
 * Median of measured/standard across the profile.
 * A toy piano that speaks two octaves sharp has a median near 4.
 */
export function estimateOffsetRatio(notes: Record<string, number>, a4Hz: number): number {
  const ratios: number[] = [];
  for (const [key, hz] of Object.entries(notes)) {
    const midi = Number(key);
    if (!Number.isInteger(midi) || !(hz > 0)) continue;
    const standard = midiToFrequency(midi, a4Hz);
    if (!(standard > 0)) continue;
    const ratio = hz / standard;
    if (Number.isFinite(ratio) && ratio > 0) ratios.push(ratio);
  }
  if (ratios.length === 0) return 1;
  ratios.sort((a, b) => a - b);
  const mid = Math.floor(ratios.length / 2);
  return ratios.length % 2 === 1 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2;
}

/** Judging pitch for one key. The stored Hz is left unchanged by the caller. */
export function judgingFrequency(
  midi: number,
  measuredHz: number,
  a4Hz: number,
  offsetRatio: number
): number {
  const expected = midiToFrequency(midi, a4Hz) * offsetRatio;
  if (!(measuredHz > 0) || !(expected > 0) || !Number.isFinite(expected)) return measuredHz;
  const cents = Math.abs(1200 * Math.log2(measuredHz / expected));
  if (!Number.isFinite(cents) || cents > OCTAVE_OFFSET_TRUST_CENTS) return expected;
  return measuredHz;
}

/** Hz the practice matcher should use when only one number is wanted. */
export function judgingHzByMidi(document: PianoProfileDocument): Map<number, number> {
  const map = new Map<number, number>();
  const profile = activeProfile(document);
  if (!profile) return map;
  const ratio = estimateOffsetRatio(profile.notes, document.referenceA4Hz);
  for (const [key, hz] of Object.entries(profile.notes)) {
    const midi = Number(key);
    if (!Number.isInteger(midi) || !(hz > 0)) continue;
    map.set(midi, judgingFrequency(midi, hz, document.referenceA4Hz, ratio));
  }
  return map;
}

const LAG_SAMPLE_RATES = [48000, 44100, 32000, 22050, 16000];
const MUSICAL_MULTIPLES = [1, 2, 3, 4, 5, 6, 8];

/** True when Hz is sampleRate/integer, the autocorrelation fallback. */
export function isIntegerLagFrequency(hz: number): boolean {
  if (!(hz > 0)) return false;
  for (const rate of LAG_SAMPLE_RATES) {
    const lag = Math.round(rate / hz);
    if (lag < 8 || lag > 4000) continue;
    if (Math.abs(rate / lag - hz) <= 0.02) return true;
  }
  return false;
}

function centsBetween(a: number, b: number): number {
  if (!(a > 0) || !(b > 0)) return Number.POSITIVE_INFINITY;
  return Math.abs(1200 * Math.log2(a / b));
}

function isMusicalMultiple(hz: number, standardHz: number): boolean {
  return MUSICAL_MULTIPLES.some((multiple) => centsBetween(hz, standardHz * multiple) <= 40);
}

/**
 * A stored Hz may be used for judging when it is not autocorrelation junk
 * and it does not sit on a semitone neighbor's stored Hz.
 * A 6× reading that happens to land on sampleRate/N is still trusted.
 */
export function measurementIsTrusted(
  midi: number,
  measuredHz: number,
  a4Hz: number,
  neighborHz: number[],
  toleranceCents: number,
  isResonance: (hz: number) => boolean = () => false
): boolean {
  if (!(measuredHz > 0)) return false;
  if (isResonance(measuredHz)) return false;
  const standard = midiToFrequency(midi, a4Hz);
  if (isIntegerLagFrequency(measuredHz) && !isMusicalMultiple(measuredHz, standard)) return false;
  for (const other of neighborHz) {
    if (centsBetween(measuredHz, other) <= toleranceCents) return false;
  }
  return true;
}

function neighborMeasured(notes: Record<string, number>, midi: number): number[] {
  const found: number[] = [];
  for (const neighbor of [midi - 1, midi + 1]) {
    const hz = notes[String(neighbor)];
    if (typeof hz === 'number' && hz > 0) found.push(hz);
  }
  return found;
}

/** Peaks present on at least half of the calibrated keys, and on two keys or more. */
export function sharedResonanceHz(
  fingerprints: Record<string, SpectralPeak[]>,
  calibratedKeyCount: number,
  toleranceCents: number
): number[] {
  const lists = Object.values(fingerprints).filter((peaks) => peaks.length >= 2);
  const denom = Math.max(calibratedKeyCount, lists.length);
  if (denom < 2) return [];
  const centers: number[] = [];
  for (const peaks of lists) {
    for (const peak of peaks) {
      if (!centers.some((center) => centsBetween(center, peak.hz) <= toleranceCents)) {
        centers.push(peak.hz);
      }
    }
  }
  return centers.filter((center) => {
    const hits = lists.filter((peaks) =>
      peaks.some((peak) => centsBetween(peak.hz, center) <= toleranceCents)
    ).length;
    return hits >= 2 && hits / denom >= 0.5;
  });
}

/**
 * Body resonance: the profile band, peaks shared by half the keys, and
 * stored partials that are not harmonics of that key's offset pitch.
 */
export function resonanceFrequencies(profile: PianoProfile, a4Hz: number, toleranceCents: number): number[] {
  const ratio = estimateOffsetRatio(profile.notes, a4Hz);
  const found = sharedResonanceHz(
    profile.fingerprints,
    Object.keys(profile.notes).length,
    toleranceCents
  );
  for (const [key, peaks] of Object.entries(profile.fingerprints)) {
    const midi = Number(key);
    if (!Number.isInteger(midi)) continue;
    const fundamental = midiToFrequency(midi, a4Hz) * ratio;
    for (const peak of peaks) {
      if (isKeySpecificPeak(peak.hz, fundamental, toleranceCents)) continue;
      if (!found.some((hz) => centsBetween(hz, peak.hz) <= toleranceCents)) found.push(peak.hz);
    }
  }
  return found;
}

export function isBodyResonance(
  hz: number,
  bandLowHz: number | null,
  bandHighHz: number | null,
  resonanceHz: number[],
  toleranceCents: number
): boolean {
  if (!(hz > 0)) return false;
  if (
    bandLowHz != null &&
    bandHighHz != null &&
    bandLowHz < bandHighHz &&
    hz >= bandLowHz &&
    hz <= bandHighHz
  ) {
    return true;
  }
  return resonanceHz.some((center) => centsBetween(hz, center) <= toleranceCents);
}

/** Both the trusted measurement and standard×offset. Junk measurements contribute only the offset. */
export function judgingTargetsByMidi(document: PianoProfileDocument): Map<number, number[]> {
  const map = new Map<number, number[]>();
  const profile = activeProfile(document);
  if (!profile) return map;
  const a4 = document.referenceA4Hz;
  const tolerance = document.calibratedToleranceCents;
  const ratio = estimateOffsetRatio(profile.notes, a4);
  const resonanceHz = resonanceFrequencies(profile, a4, tolerance);
  const isResonance = (hz: number) =>
    isBodyResonance(hz, profile.resonanceLowHz, profile.resonanceHighHz, resonanceHz, tolerance);
  for (const [key, hz] of Object.entries(profile.notes)) {
    const midi = Number(key);
    if (!Number.isInteger(midi) || !(hz > 0)) continue;
    const expected = midiToFrequency(midi, a4) * ratio;
    const targets = [expected];
    if (measurementIsTrusted(midi, hz, a4, neighborMeasured(profile.notes, midi), tolerance, isResonance)) {
      if (centsBetween(hz, expected) > 5) targets.push(hz);
    }
    map.set(midi, targets);
  }
  return map;
}

export interface ActivePitchContext {
  targets: Map<number, number[]>;
  /** One Hz per key, used to decide which partials belong to that key. */
  fundamentals: Map<number, number>;
  noteHz: number[];
  toleranceCents: number;
  isResonance: (hz: number) => boolean;
}

export function activePitchContext(document: PianoProfileDocument): ActivePitchContext {
  const profile = activeProfile(document);
  const targets = judgingTargetsByMidi(document);
  const fundamentals = judgingHzByMidi(document);
  const noteHz = [...targets.values()].flat();
  const toleranceCents = document.calibratedToleranceCents;
  if (!profile) {
    return { targets, fundamentals, noteHz, toleranceCents, isResonance: () => false };
  }
  const resonanceHz = resonanceFrequencies(
    profile,
    document.referenceA4Hz,
    document.calibratedToleranceCents
  );
  return {
    targets,
    fundamentals,
    noteHz,
    toleranceCents,
    isResonance: (hz) =>
      isBodyResonance(
        hz,
        profile.resonanceLowHz,
        profile.resonanceHighHz,
        resonanceHz,
        document.calibratedToleranceCents
      )
  };
}
