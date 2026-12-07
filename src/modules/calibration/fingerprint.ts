import type { SpectralPeak } from '../audio/spectralPeaks.ts';

export type { SpectralPeak };

/** How many partials to keep on a key. */
export const FINGERPRINT_PEAK_LIMIT = 5;
/** A partial must show up in this fraction of frames to be part of the key. */
export const FINGERPRINT_MIN_HIT_RATIO = 0.3;
/** Lowest score that still counts as "this key is sounding". */
export const FINGERPRINT_MIN_SCORE = 0.55;
/** Target must lead the next-best calibrated key by this much. */
export const FINGERPRINT_MARGIN = 0.12;

export interface NoteFingerprint {
  /** Loudest recurring partial. Not the Hz stored for the key. */
  hz: number;
  peaks: SpectralPeak[];
}

/** A peak this common across calibrated keys is the piano body, not the note. */
export const SHARED_PEAK_KEY_RATIO = 0.5;

const HARMONIC_RATIOS = [1, 2, 3, 4, 5, 1 / 2, 1 / 3, 1 / 4, 1 / 5];

function centsBetween(a: number, b: number): number {
  if (!(a > 0) || !(b > 0)) return Number.POSITIVE_INFINITY;
  return Math.abs(1200 * Math.log2(a / b));
}

function nearestPeak(
  peaks: SpectralPeak[],
  hz: number,
  toleranceCents: number
): { peak: SpectralPeak; cents: number } | null {
  let best: { peak: SpectralPeak; cents: number } | null = null;
  for (const peak of peaks) {
    const cents = centsBetween(peak.hz, hz);
    if (cents <= toleranceCents && (best == null || cents < best.cents)) {
      best = { peak, cents };
    }
  }
  return best;
}

/**
 * Turn per-frame peak lists into the partials that keep coming back.
 * A harmonic that is loud on only some strikes is still kept if it recurs.
 */
export function aggregateFingerprint(
  frames: SpectralPeak[][],
  toleranceCents: number
): NoteFingerprint | null {
  const usable = frames.filter((frame) => frame.length > 0);
  if (usable.length === 0) return null;
  const minHits = Math.max(1, Math.ceil(usable.length * FINGERPRINT_MIN_HIT_RATIO));

  interface Cluster {
    hz: number[];
    strengths: number[];
    frames: Set<number>;
  }
  const clusters: Cluster[] = [];

  usable.forEach((frame, frameIndex) => {
    for (const peak of frame) {
      let best: { cluster: Cluster; cents: number } | null = null;
      for (const cluster of clusters) {
        const center = cluster.hz[0];
        const cents = centsBetween(peak.hz, center);
        if (cents <= toleranceCents && (best == null || cents < best.cents)) {
          best = { cluster, cents };
        }
      }
      if (best) {
        best.cluster.hz.push(peak.hz);
        best.cluster.strengths.push(peak.strength);
        best.cluster.frames.add(frameIndex);
      } else {
        clusters.push({ hz: [peak.hz], strengths: [peak.strength], frames: new Set([frameIndex]) });
      }
    }
  });

  const recurring = clusters.filter((cluster) => cluster.frames.size >= minHits);
  if (recurring.length === 0) return null;

  const summarized = recurring.map((cluster) => {
    const sortedHz = [...cluster.hz].sort((a, b) => a - b);
    const mid = Math.floor(sortedHz.length / 2);
    const hz = sortedHz.length % 2 === 1 ? sortedHz[mid] : (sortedHz[mid - 1] + sortedHz[mid]) / 2;
    const strength =
      cluster.strengths.reduce((sum, value) => sum + value, 0) / cluster.strengths.length;
    return { hz, strength, hits: cluster.frames.size };
  });
  summarized.sort((a, b) => b.hits * b.strength - a.hits * a.strength);
  const top = summarized.slice(0, FINGERPRINT_PEAK_LIMIT);
  const loudest = Math.max(...top.map((peak) => peak.strength));
  const peaks = top
    .map((peak) => ({ hz: peak.hz, strength: loudest > 0 ? peak.strength / loudest : 0 }))
    .sort((a, b) => b.strength - a.strength);
  return { hz: peaks[0].hz, peaks };
}

function coverage(
  source: SpectralPeak[],
  target: SpectralPeak[],
  toleranceCents: number
): number {
  let total = 0;
  let matched = 0;
  for (const peak of source) {
    total += peak.strength;
    const hit = nearestPeak(target, peak.hz, toleranceCents);
    if (!hit) continue;
    matched += peak.strength * (1 - hit.cents / toleranceCents);
  }
  return total > 0 ? matched / total : 0;
}

/** How well live peaks explain a stored fingerprint. 1 is a full match. */
export function scoreFingerprint(
  live: SpectralPeak[],
  stored: SpectralPeak[],
  toleranceCents: number
): number {
  if (live.length === 0 || stored.length === 0 || !(toleranceCents > 0)) return 0;
  const recall = coverage(stored, live, toleranceCents);
  const precision = coverage(live, stored, toleranceCents);
  return 0.55 * recall + 0.45 * precision;
}

export interface FingerprintKey {
  midi: number;
  peaks: SpectralPeak[];
}

export interface FingerprintJudgement {
  /** Target is the best key and leads the runner-up. */
  matched: boolean;
  /** Target still explains the sound well enough to hold a repeated note. */
  explains: boolean;
  /** Neither key leads by the margin, so Hz should decide. */
  ambiguous: boolean;
  centsOff: number;
  score: number;
}

/**
 * Compare one live spectrum with every calibrated key.
 * Shared harmonics (octave siblings) only pass when the target's other partials
 * make it clearly better.
 */
export function judgeFingerprint(
  live: SpectralPeak[],
  keys: FingerprintKey[],
  targetMidi: number,
  toleranceCents: number
): FingerprintJudgement {
  const target = keys.find((key) => key.midi === targetMidi && key.peaks.length > 0);
  if (!target || live.length === 0) {
    return { matched: false, explains: false, ambiguous: true, centsOff: 200, score: 0 };
  }
  const scored = keys
    .filter((key) => key.peaks.length > 0)
    .map((key) => ({
      midi: key.midi,
      score: scoreFingerprint(live, key.peaks, toleranceCents)
    }))
    .sort((a, b) => b.score - a.score);
  const targetScore = scored.find((item) => item.midi === targetMidi)?.score ?? 0;
  const bestOther = scored.find((item) => item.midi !== targetMidi)?.score ?? 0;
  const aligned = nearestPeak(live, target.peaks[0].hz, toleranceCents);
  const centsOff = aligned ? aligned.cents : 200;
  const explains = targetScore >= FINGERPRINT_MIN_SCORE;
  const leads = targetScore >= bestOther + FINGERPRINT_MARGIN;
  const matched = explains && leads;
  const ambiguous = !leads && bestOther < targetScore + FINGERPRINT_MARGIN;
  return {
    matched,
    explains,
    ambiguous,
    centsOff: matched || explains ? Math.min(centsOff, toleranceCents) : 200,
    score: targetScore
  };
}

function peakSetsMatch(a: SpectralPeak[], b: SpectralPeak[], toleranceCents: number): boolean {
  if (a.length < 2 || b.length < 2) return false;
  const covers = (source: SpectralPeak[], target: SpectralPeak[]) =>
    source.every((peak) => target.some((other) => centsBetween(peak.hz, other.hz) <= toleranceCents));
  return covers(a, b) && covers(b, a);
}

/** True when the partial sits on this key's fundamental or a low harmonic of it. */
export function isKeySpecificPeak(
  peakHz: number,
  fundamentalHz: number,
  toleranceCents: number
): boolean {
  if (!(peakHz > 0) || !(fundamentalHz > 0) || !(toleranceCents > 0)) return false;
  return HARMONIC_RATIOS.some(
    (ratio) => centsBetween(peakHz, fundamentalHz * ratio) <= toleranceCents
  );
}

/**
 * Fingerprints practice is allowed to trust.
 * Peaks that show up on half or more of the calibrated keys are body resonance
 * and are dropped. What remains is re-weighted so a key-specific partial leads.
 * Keys whose leftover fingerprints still match each other are left out, so
 * judging falls back to Hz.
 */
export function fingerprintsForJudging(
  raw: Map<number, SpectralPeak[]>,
  fundamentalHzByMidi: Map<number, number>,
  toleranceCents: number
): Map<number, SpectralPeak[]> {
  const entries = [...raw.entries()].filter(([, peaks]) => peaks.length >= 2);
  const keyCount = entries.length;
  const withoutShared = new Map<number, SpectralPeak[]>();
  for (const [midi, peaks] of entries) {
    const kept = peaks.filter((peak) => {
      let hits = 0;
      for (const [, other] of entries) {
        if (other.some((candidate) => centsBetween(candidate.hz, peak.hz) <= toleranceCents)) {
          hits += 1;
        }
      }
      return hits < 2 || hits / keyCount < SHARED_PEAK_KEY_RATIO;
    });
    if (kept.length > 0) withoutShared.set(midi, kept);
  }

  const specific = new Map<number, SpectralPeak[]>();
  for (const [midi, peaks] of withoutShared) {
    const fundamental = fundamentalHzByMidi.get(midi);
    if (fundamental == null) continue;
    const kept = peaks.filter((peak) => isKeySpecificPeak(peak.hz, fundamental, toleranceCents));
    if (kept.length < 2) continue;
    const loudest = Math.max(...kept.map((peak) => peak.strength));
    specific.set(
      midi,
      kept
        .map((peak) => ({
          hz: peak.hz,
          strength: loudest > 0 ? peak.strength / loudest : 0
        }))
        .sort((a, b) => b.strength - a.strength)
    );
  }

  const midis = [...specific.keys()];
  const ambiguous = new Set<number>();
  for (let i = 0; i < midis.length; i += 1) {
    for (let j = i + 1; j < midis.length; j += 1) {
      const a = specific.get(midis[i]);
      const b = specific.get(midis[j]);
      if (a && b && peakSetsMatch(a, b, toleranceCents)) {
        ambiguous.add(midis[i]);
        ambiguous.add(midis[j]);
      }
    }
  }
  for (const midi of ambiguous) specific.delete(midi);
  return specific;
}
