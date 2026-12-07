import assert from 'node:assert/strict';
import { test } from 'node:test';
import { peaksFromSpectrum, type SpectralPeak } from '../audio/spectralPeaks.ts';
import {
  aggregateFingerprint,
  fingerprintsForJudging,
  judgeFingerprint,
  type FingerprintKey
} from './fingerprint.ts';

function spectrum(partials: Array<{ hz: number; db: number }>, binHz = 5, bins = 450): Float64Array {
  const db = new Float64Array(bins).fill(-90);
  for (const partial of partials) {
    const bin = Math.round(partial.hz / binHz);
    db[bin] = partial.db;
    if (bin > 0) db[bin - 1] = partial.db - 10;
    if (bin + 1 < bins) db[bin + 1] = partial.db - 10;
  }
  return db;
}

function peak(hz: number, strength: number): SpectralPeak {
  return { hz, strength };
}

test('a weak fundamental and a loud 4th harmonic are both kept, loudest first', () => {
  const db = spectrum([
    { hz: 176.6, db: -28 },
    { hz: 353, db: -14 },
    { hz: 530, db: -18 },
    { hz: 706, db: -8 }
  ]);
  const peaks = peaksFromSpectrum(db, 5, 90, 2000, 5);
  assert.ok(peaks.length >= 3);
  assert.ok(Math.abs(peaks[0].hz - 706) < 8);
  assert.equal(peaks[0].strength, 1);
  assert.ok(peaks.some((item) => Math.abs(item.hz - 177) < 8 && item.strength < 0.2));
});

test('fingerprint keeps partials that trade off being the loudest', () => {
  const fourth = [peak(706, 1), peak(353, 0.4), peak(177, 0.15)];
  const second = [peak(353, 1), peak(706, 0.7), peak(177, 0.2)];
  const fingerprint = aggregateFingerprint([fourth, second, fourth, second], 30);
  assert.ok(fingerprint);
  const hz = fingerprint.peaks.map((item) => item.hz);
  assert.ok(hz.some((value) => Math.abs(value - 706) < 15));
  assert.ok(hz.some((value) => Math.abs(value - 353) < 15));
  assert.ok(hz.some((value) => Math.abs(value - 177) < 15));
  assert.ok(fingerprint.hz > 600);
});

function library(): FingerprintKey[] {
  return [
    {
      midi: 53,
      peaks: [peak(706, 1), peak(353, 0.45), peak(530, 0.35), peak(177, 0.2)]
    },
    {
      midi: 65,
      peaks: [peak(706, 1), peak(353, 0.4), peak(1059, 0.45), peak(1412, 0.3)]
    },
    {
      midi: 67,
      peaks: [peak(784, 1), peak(392, 0.4), peak(1176, 0.35)]
    },
    {
      midi: 79,
      peaks: [peak(1568, 1), peak(784, 0.55)]
    }
  ];
}

test('the right key wins when a different harmonic is loudest', () => {
  const keys = library();
  const loudFourth = [peak(706, 1), peak(353, 0.5), peak(530, 0.3), peak(177, 0.15)];
  const loudSecond = [peak(353, 1), peak(706, 0.6), peak(177, 0.2), peak(530, 0.25)];
  const asFourth = judgeFingerprint(loudFourth, keys, 53, 30);
  const asSecond = judgeFingerprint(loudSecond, keys, 53, 30);
  assert.equal(asFourth.matched, true);
  assert.equal(asSecond.matched, true);
  assert.equal(judgeFingerprint(loudFourth, keys, 65, 30).matched, false);
});

test('a shared harmonic alone does not pass, and octave siblings stay distinct', () => {
  const keys = library();
  const onlyShared = judgeFingerprint([peak(706, 1)], keys, 53, 30);
  assert.equal(onlyShared.matched, false);

  const g4 = judgeFingerprint([peak(392, 0.45), peak(784, 1), peak(1176, 0.3)], keys, 67, 30);
  const g5 = judgeFingerprint([peak(784, 0.5), peak(1568, 1)], keys, 79, 30);
  assert.equal(g4.matched, true);
  assert.equal(g5.matched, true);
  assert.equal(judgeFingerprint([peak(784, 1)], keys, 67, 30).matched, false);
  assert.equal(judgeFingerprint([peak(784, 1)], keys, 79, 30).matched, false);
});

test('body resonance shared by half the keys is dropped, and identical leftovers use Hz', () => {
  const body = [peak(310.5, 1), peak(269.5, 1)];
  const raw = new Map<number, ReturnType<typeof peak>[]>([
    [72, body],
    [77, [peak(310.5, 1), peak(269.5, 0.9)]],
    [60, [peak(1060, 1), peak(2120, 0.6), peak(310.5, 0.4)]],
    [65, [peak(1412, 1), peak(2824, 0.5)]]
  ]);
  const fundamentals = new Map<number, number>([
    [72, 2117],
    [77, 2826],
    [60, 1060],
    [65, 1412]
  ]);
  const usable = fingerprintsForJudging(raw, fundamentals, 50);
  assert.equal(usable.has(72), false);
  assert.equal(usable.has(77), false);
  assert.ok(usable.get(60)?.every((item) => Math.abs(item.hz - 310.5) > 20));
  assert.equal(usable.get(60)?.[0].strength, 1);
  assert.ok(usable.has(65));
});
