import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldHarmonicPeak, MIN_FOLDED_FUNDAMENTAL_HZ } from './harmonicFold.ts';

const BIN_HZ = 48000 / 8192;
const BINS = 600;

function spectrum(partials: Array<{ hz: number; db: number }>, floor = -120): Float32Array {
  const db = new Float32Array(BINS);
  db.fill(floor);
  for (const partial of partials) {
    const bin = Math.round(partial.hz / BIN_HZ);
    if (bin < 0 || bin >= BINS) continue;
    db[bin] = partial.db;
    // Narrow skirt so the partial is a peak, not a flat shelf.
    if (bin - 1 >= 0) db[bin - 1] = Math.max(db[bin - 1], partial.db - 18);
    if (bin + 1 < BINS) db[bin + 1] = Math.max(db[bin + 1], partial.db - 18);
  }
  return db;
}

test('folds D4 3rd harmonic (A5) down to a fundamental 20 dB quieter', () => {
  const peakHz = 293.66 * 3;
  const db = spectrum([
    { hz: peakHz, db: -20 },
    { hz: 293.66, db: -40 }
  ]);
  const folded = foldHarmonicPeak(db, BIN_HZ, Math.round(peakHz / BIN_HZ) * BIN_HZ, -20);
  assert.ok(Math.abs(folded - 293.66) < BIN_HZ * 2, `folded to ${folded}`);
});

test('does not fold a real D4 peak down into G2 rumble near 98 Hz', () => {
  const peakHz = Math.round(293.66 / BIN_HZ) * BIN_HZ;
  const db = spectrum([{ hz: 293.66, db: -20 }]);
  // Broadband energy around D4/3 ≈ 98 Hz, louder than the −24 dB floor but not a peak.
  const rumbleBin = Math.round(98 / BIN_HZ);
  for (let bin = rumbleBin - 4; bin <= rumbleBin + 4; bin++) {
    if (bin >= 0) db[bin] = -30;
  }
  const folded = foldHarmonicPeak(db, BIN_HZ, peakHz, -20);
  assert.ok(Math.abs(folded - peakHz) < 1, `folded to ${folded}`);
  assert.ok(folded > MIN_FOLDED_FUNDAMENTAL_HZ);
});

test('a prominent spike at D4/3 still cannot become the fundamental', () => {
  const peakHz = Math.round(293.66 / BIN_HZ) * BIN_HZ;
  const db = spectrum([
    { hz: 293.66, db: -20 },
    { hz: 98, db: -28 }
  ]);
  const folded = foldHarmonicPeak(db, BIN_HZ, peakHz, -20);
  assert.ok(folded > 200, `folded to ${folded}`);
});

test('prefers D4 over a weaker f/3 rumble when the peak is D5 (2nd harmonic)', () => {
  const peakHz = Math.round((293.66 * 2) / BIN_HZ) * BIN_HZ;
  const db = spectrum([
    { hz: 293.66 * 2, db: -20 },
    { hz: 293.66, db: -28 },
    { hz: 196, db: -42 }
  ]);
  const folded = foldHarmonicPeak(db, BIN_HZ, peakHz, -20);
  assert.ok(Math.abs(folded - 293.66) < BIN_HZ * 2, `folded to ${folded}`);
});

test('leaves the 3rd harmonic in place when the fundamental is more than 24 dB down', () => {
  const peakHz = Math.round((293.66 * 3) / BIN_HZ) * BIN_HZ;
  const db = spectrum([
    { hz: 293.66 * 3, db: -20 },
    { hz: 293.66, db: -52 }
  ]);
  const folded = foldHarmonicPeak(db, BIN_HZ, peakHz, -20);
  assert.ok(Math.abs(folded - peakHz) < 1, `folded to ${folded}`);
});
