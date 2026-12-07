/** A spectral partial: frequency and strength relative to the loudest peak (1 = loudest). */
export interface SpectralPeak {
  hz: number;
  strength: number;
}

/**
 * Local maxima in a magnitude spectrum, strongest first.
 * `db` is one value per FFT bin. Peaks closer than a few bins are one partial.
 */
export function peaksFromSpectrum(
  db: ArrayLike<number>,
  binHz: number,
  minHz: number,
  maxHz: number,
  limit = 8
): SpectralPeak[] {
  if (!(binHz > 0) || db.length < 3) return [];
  const minBin = Math.max(1, Math.ceil(minHz / binHz));
  const maxBin = Math.min(db.length - 2, Math.floor(maxHz / binHz));
  const found: Array<{ bin: number; db: number }> = [];
  for (let bin = minBin; bin <= maxBin; bin += 1) {
    const value = db[bin];
    if (!Number.isFinite(value) || value < -80) continue;
    if (value < db[bin - 1] || value < db[bin + 1]) continue;
    let neighbor = -Infinity;
    for (let offset = -3; offset <= 3; offset += 1) {
      if (offset === 0) continue;
      const sample = db[bin + offset];
      if (Number.isFinite(sample) && sample > neighbor) neighbor = sample;
    }
    if (value - neighbor < 3) continue;
    found.push({ bin, db: value });
  }
  found.sort((a, b) => b.db - a.db);
  const spaced: Array<{ bin: number; db: number }> = [];
  for (const peak of found) {
    if (spaced.some((kept) => Math.abs(kept.bin - peak.bin) <= 2)) continue;
    spaced.push(peak);
    if (spaced.length >= limit) break;
  }
  if (spaced.length === 0) return [];
  const loudest = spaced[0].db;
  return spaced
    .map((peak) => ({
      hz: peak.bin * binHz,
      strength: Math.pow(10, (peak.db - loudest) / 20)
    }))
    .sort((a, b) => b.strength - a.strength);
}
