import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseMicFrequency, highSubharmonicOrder } from './chooseMicFrequency.ts';

const c5 = 2117;
const notes = [c5];

test('a high subharmonic order is 7 for 302 Hz under a 2117 Hz partial', () => {
  assert.equal(highSubharmonicOrder(302, 2117), 7);
  assert.equal(highSubharmonicOrder(440, 880), null);
});

test('YIN on the body yields the strongest non-resonance partial', () => {
  const result = chooseMicFrequency({
    yinHz: 302,
    fftHz: 302,
    recentYinHz: null,
    peaks: [
      { hz: 302, strength: 1 },
      { hz: 269, strength: 0.9 },
      { hz: c5, strength: 0.67 }
    ],
    isResonance: (hz) => hz < 360,
    noteHz: notes,
    toleranceCents: 50
  });
  assert.equal(result.source, 'fft-above-resonance');
  assert.ok(Math.abs(result.frequency! - c5) < 1);
});

test('YIN on a high subharmonic of a calibrated note prefers that note', () => {
  const result = chooseMicFrequency({
    yinHz: 302,
    fftHz: 302,
    recentYinHz: null,
    peaks: [
      { hz: 302, strength: 1 },
      { hz: 269, strength: 0.85 },
      { hz: c5, strength: 0.67 }
    ],
    noteHz: notes,
    toleranceCents: 50
  });
  assert.equal(result.source, 'fft-above-subharmonic');
  assert.ok(Math.abs(result.frequency! - c5) < 1);
});

test('a real fundamental is kept when it is already a calibrated note', () => {
  const result = chooseMicFrequency({
    yinHz: 440,
    fftHz: 1760,
    recentYinHz: null,
    peaks: [
      { hz: 1760, strength: 1 },
      { hz: 440, strength: 0.5 }
    ],
    noteHz: [440],
    toleranceCents: 50
  });
  assert.equal(result.frequency, 440);
});
