import { midiToFrequency } from '../../utils.ts';
import { activeProfile, type PianoProfileDocument } from './pianoProfiles.ts';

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

/** Hz the practice matcher should use. Keys stay in the map even when substituted. */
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
