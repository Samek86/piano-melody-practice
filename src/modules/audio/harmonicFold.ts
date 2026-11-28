/**
 * Fold an FFT peak down to a likely fundamental.
 *
 * Phone mics often make a partial louder than the fundamental. For D4 the
 * loud partial is frequently the 3rd (~881 Hz, pitch class A), and the
 * fundamental near 294 Hz sits about 15–25 dB under it — past the old −15 dB
 * fold gate, so the peak stayed on A and the matcher heard the wrong note.
 *
 * D4/3 is ~98 Hz (G2), just above the 90 Hz rumble floor. Folding that far
 * turned a real D into G whenever low-frequency energy was merely "present".
 * Subharmonics below MIN_FOLDED_FUNDAMENTAL_HZ are ignored.
 */

/** Lowest frequency we will adopt as a folded fundamental. Blocks D4 → G2. */
export const MIN_FOLDED_FUNDAMENTAL_HZ = 125;

/**
 * A real fundamental may be this far under the loudest partial and still count.
 * The previous effective cutoff was about −10 dB (evidence > 0.3 on a −15 dB scale).
 */
export const FOLD_MIN_RELATIVE_DB = -24;

/** Flat rumble is not a piano partial. A real partial stands up from its neighbors. */
export const FOLD_MIN_PROMINENCE_DB = 3;

const WINDOW_RADIUS = 3;

export function peakProminenceDb(
  db: ArrayLike<number>,
  bin: number,
  peakDb: number,
  radius: number = WINDOW_RADIUS
): number {
  let neighborSum = 0;
  let neighborCount = 0;
  for (let offset = -radius; offset <= radius; offset++) {
    if (offset === 0) continue;
    const index = bin + offset;
    if (index >= 0 && index < db.length) {
      neighborSum += db[index];
      neighborCount++;
    }
  }
  if (neighborCount === 0) return 0;
  return peakDb - neighborSum / neighborCount;
}

interface Subharmonic {
  freq: number;
  evidence: number;
}

function subharmonicCandidate(
  db: ArrayLike<number>,
  binHz: number,
  targetFreq: number,
  peakDb: number
): Subharmonic | null {
  if (!Number.isFinite(targetFreq) || targetFreq < MIN_FOLDED_FUNDAMENTAL_HZ) return null;
  const targetBin = Math.round(targetFreq / binHz);
  if (targetBin < 0 || targetBin >= db.length) return null;

  let maxDb = -Infinity;
  let maxBin = targetBin;
  for (let offset = -WINDOW_RADIUS; offset <= WINDOW_RADIUS; offset++) {
    const index = targetBin + offset;
    if (index < 0 || index >= db.length) continue;
    const value = db[index];
    if (value > maxDb) {
      maxDb = value;
      maxBin = index;
    }
  }
  if (!Number.isFinite(maxDb)) return null;

  const relativeDb = maxDb - peakDb;
  if (relativeDb < FOLD_MIN_RELATIVE_DB) return null;

  const freq = maxBin * binHz;
  if (freq < MIN_FOLDED_FUNDAMENTAL_HZ) return null;

  const prominence = peakProminenceDb(db, maxBin, maxDb);
  if (prominence < FOLD_MIN_PROMINENCE_DB) return null;

  // 0 at the dB floor, 1 when the subharmonic is as loud as the peak.
  const evidence = (relativeDb - FOLD_MIN_RELATIVE_DB) / -FOLD_MIN_RELATIVE_DB;
  return { freq, evidence };
}

/**
 * If peakFreq is the 2nd or 3rd harmonic of a quieter partial, return that
 * partial. The octave (f/2) wins when it is the stronger candidate, so a D
 * whose 2nd harmonic is the peak is not pulled down to a rumble bin at f/3.
 */
export function foldHarmonicPeak(
  db: ArrayLike<number>,
  binHz: number,
  peakFreq: number,
  peakDb: number
): number {
  const half = subharmonicCandidate(db, binHz, peakFreq / 2, peakDb);
  const third = subharmonicCandidate(db, binHz, peakFreq / 3, peakDb);
  const qualified = [half, third].filter((candidate): candidate is Subharmonic => candidate != null);
  if (qualified.length === 0) return peakFreq;
  qualified.sort((a, b) => {
    if (b.evidence !== a.evidence) return b.evidence - a.evidence;
    return a.freq - b.freq;
  });
  return qualified[0].freq;
}
