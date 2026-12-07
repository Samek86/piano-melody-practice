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
  /** Loudest recurring partial. Shown in the list and used if peaks are absent. */
  hz: number;
  peaks: SpectralPeak[];
}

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
    return { matched: false, explains: false, centsOff: 200, score: 0 };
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
  const matched = explains && targetScore >= bestOther + FINGERPRINT_MARGIN;
  return {
    matched,
    explains,
    centsOff: matched || explains ? Math.min(centsOff, toleranceCents) : 200,
    score: targetScore
  };
}
