import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  NoteMatcher,
  isWithinCentsTolerance,
  coerceMicTolerance,
  MIC_FLAT_TOLERANCE_CENTS,
  MIC_SHARP_TOLERANCE_CENTS
} from './NoteMatcher.ts';
import { midiToFrequency } from '../../utils.ts';

const C4 = 261.63;
const D4 = 293.66;
const HIGH = 0.2;
const LOW = 0.04;

/** Shift a frequency by the given number of cents (negative = flat). */
function freqCents(baseHz: number, cents: number): number {
  return baseHz * Math.pow(2, cents / 1200);
}

let now = 0;
const realNow = Date.now;

beforeEach(() => {
  now = 1_000_000;
  Date.now = () => now;
});

afterEach(() => {
  Date.now = realNow;
});

function createMatcher(overrides: Partial<ConstructorParameters<typeof NoteMatcher>[0]> = {}) {
  return new NoteMatcher({
    toleranceCents: 50,
    sustainWindowMs: 50,
    debounceMs: 40,
    a4Hz: 440,
    ...overrides
  });
}

function tick(matcher: NoteMatcher, freq: number | null, peak: number, ms: number) {
  const step = 10;
  let last = matcher.checkMatch(freq, peak);
  if (last.matched) return last;
  for (let elapsed = step; elapsed <= ms; elapsed += step) {
    now += step;
    last = matcher.checkMatch(freq, peak);
    if (last.matched) return last;
  }
  return last;
}

function tickPeaks(
  matcher: NoteMatcher,
  freq: number,
  peaks: { hz: number; strength: number }[],
  ms: number
) {
  const step = 10;
  let last = matcher.checkMatch(freq, HIGH, peaks);
  if (last.matched) return last;
  for (let elapsed = step; elapsed <= ms; elapsed += step) {
    now += step;
    last = matcher.checkMatch(freq, HIGH, peaks);
    if (last.matched) return last;
  }
  return last;
}

function matchFirstC(matcher: NoteMatcher) {
  matcher.setTargetNote(60);
  const result = tick(matcher, C4, HIGH, 60);
  assert.equal(result.matched, true);
}

test('held same pitch does not count as the next identical note', () => {
  const matcher = createMatcher();
  matchFirstC(matcher);
  matcher.setTargetNote(60);

  const held = tick(matcher, C4, HIGH, 200);
  assert.equal(held.matched, false);
});

test('re-striking the same note after a volume dip counts as a new note', () => {
  const matcher = createMatcher();
  matchFirstC(matcher);
  matcher.setTargetNote(60);

  tick(matcher, C4, HIGH, 20);
  tick(matcher, C4, LOW, 30);
  const second = tick(matcher, C4, HIGH, 60);

  assert.equal(second.matched, true);
});

test('a shallow volume dip then re-strike still counts as a new note', () => {
  const matcher = createMatcher();
  matchFirstC(matcher);
  matcher.setTargetNote(60);

  tick(matcher, C4, HIGH, 20);
  tick(matcher, C4, 0.14, 30);
  const second = tick(matcher, C4, HIGH, 60);

  assert.equal(second.matched, true);
});

test('a re-strike during debounce is still recognized after debounce', () => {
  const matcher = createMatcher();
  matchFirstC(matcher);
  matcher.setTargetNote(60);

  tick(matcher, C4, LOW, 20);
  tick(matcher, C4, HIGH, 20);
  const afterDebounce = tick(matcher, C4, HIGH, 80);

  assert.equal(afterDebounce.matched, true);
});

test('quiet leftover ring after a long note does not auto-advance', () => {
  const matcher = createMatcher();
  matchFirstC(matcher);
  matcher.setTargetNote(60);

  tick(matcher, C4, LOW, 40);
  const leftover = tick(matcher, C4, LOW, 120);

  assert.equal(leftover.matched, false);
});

test('a different pitch still clears the repeated-note gate', () => {
  const matcher = createMatcher();
  matchFirstC(matcher);
  matcher.setTargetNote(62);

  const other = tick(matcher, D4, HIGH, 120);
  assert.equal(other.matched, true);
});

test('release gate auto-clears after timeout with renewed energy', () => {
  const matcher = createMatcher();
  matchFirstC(matcher);
  matcher.setTargetNote(60);

  // Wait past the 350ms timeout while maintaining high energy
  // The gate should auto-clear due to timeout + sustained energy
  now += 400;
  matcher.checkMatch(C4, HIGH);

  // Now should be able to match again with sustain
  const retriggered = tick(matcher, C4, HIGH, 60);
  assert.equal(retriggered.matched, true);
});

test('isWithinCentsTolerance accepts asymmetric flat/sharp windows', () => {
  assert.equal(isWithinCentsTolerance(-80, 80, 50), true);
  assert.equal(isWithinCentsTolerance(-81, 80, 50), false);
  assert.equal(isWithinCentsTolerance(50, 80, 50), true);
  assert.equal(isWithinCentsTolerance(51, 80, 50), false);
  assert.equal(isWithinCentsTolerance(-60, 80, 50), true);
});

test('slightly flat D4 matches with asymmetric mic tolerance [-80, +50]', () => {
  // Mimics mic under-reading / piano ~A445 vs internal A440: ~60¢ flat still OK
  const matcher = createMatcher({
    flatToleranceCents: 80,
    sharpToleranceCents: 50
  });
  matcher.setTargetNote(62); // D4
  const d4Exact = midiToFrequency(62, 440);
  const flat60 = freqCents(d4Exact, -60);

  const result = tick(matcher, flat60, HIGH, 60);
  assert.equal(result.matched, true);
  assert.ok(result.centsOff != null && result.centsOff < -50);
});

test('too-flat D4 is rejected beyond flatToleranceCents', () => {
  const matcher = createMatcher({
    flatToleranceCents: 80,
    sharpToleranceCents: 50
  });
  matcher.setTargetNote(62);
  const d4Exact = midiToFrequency(62, 440);
  const flat95 = freqCents(d4Exact, -95);

  const result = tick(matcher, flat95, HIGH, 60);
  assert.equal(result.matched, false);
});

test('slightly sharp D4 still matches within sharpToleranceCents', () => {
  const matcher = createMatcher({
    flatToleranceCents: 80,
    sharpToleranceCents: 50
  });
  matcher.setTargetNote(62);
  const d4Exact = midiToFrequency(62, 440);
  const sharp45 = freqCents(d4Exact, 45);

  const result = tick(matcher, sharp45, HIGH, 60);
  assert.equal(result.matched, true);
});

test('too-sharp D4 is rejected beyond sharpToleranceCents (not blown open)', () => {
  const matcher = createMatcher({
    flatToleranceCents: 80,
    sharpToleranceCents: 50
  });
  matcher.setTargetNote(62);
  const d4Exact = midiToFrequency(62, 440);
  const sharp65 = freqCents(d4Exact, 65);

  const result = tick(matcher, sharp65, HIGH, 60);
  assert.equal(result.matched, false);
});

test('omitting flat/sharp falls back to symmetric toleranceCents', () => {
  const matcher = createMatcher({ toleranceCents: 50 });
  matcher.setTargetNote(62);
  const d4Exact = midiToFrequency(62, 440);

  assert.equal(tick(matcher, freqCents(d4Exact, -45), HIGH, 60).matched, true);
  // Reset sustain / debounce between attempts
  matcher.reset();
  matcher.setTargetNote(62);
  assert.equal(tick(matcher, freqCents(d4Exact, -60), HIGH, 60).matched, false);
});

test('matchInstant ignores cents and stays pitch-class only', () => {
  const matcher = createMatcher({
    flatToleranceCents: 80,
    sharpToleranceCents: 50
  });
  matcher.setTargetNote(62); // D4
  // Soft keyboard: any D (e.g. D5 = 74) matches instantly
  const instant = matcher.matchInstant(74);
  assert.equal(instant.matched, true);
  assert.equal(instant.centsOff, 0);
});

const MIC_WINDOW = {
  flatToleranceCents: MIC_FLAT_TOLERANCE_CENTS,
  sharpToleranceCents: MIC_SHARP_TOLERANCE_CENTS
};

function attempt(midi: number, freq: number) {
  const matcher = createMatcher(MIC_WINDOW);
  matcher.setTargetNote(midi);
  return tick(matcher, freq, HIGH, 60);
}

test('mic tolerance is ±100 cents for every expected note', () => {
  assert.equal(MIC_FLAT_TOLERANCE_CENTS, 100);
  assert.equal(MIC_SHARP_TOLERANCE_CENTS, 100);
  // Saved settings cannot bring back the old −80/+50 window.
  assert.deepEqual(coerceMicTolerance(), {
    toleranceCents: 100,
    flatToleranceCents: 100,
    sharpToleranceCents: 100
  });
});

test('D4 at A440 and at A445 both match the ±100 cent window', () => {
  const at440 = midiToFrequency(62, 440);
  const at445 = midiToFrequency(62, 445);
  assert.equal(attempt(62, at440).matched, true);
  assert.equal(attempt(62, at445).matched, true);
});

test('D4 90 cents flat and 60 cents sharp match; just past one semitone does not', () => {
  const d4 = midiToFrequency(62, 440);
  assert.equal(attempt(62, freqCents(d4, -90)).matched, true);
  assert.equal(attempt(62, freqCents(d4, 60)).matched, true);
  assert.equal(attempt(62, freqCents(d4, -100)).matched, true);
  assert.equal(attempt(62, freqCents(d4, 100)).matched, true);
  assert.equal(attempt(62, freqCents(d4, -101)).matched, false);
  assert.equal(attempt(62, freqCents(d4, 101)).matched, false);
});

test('a centered semitone (C#4 or D#4) is accepted when D4 is expected', () => {
  assert.equal(attempt(62, midiToFrequency(61, 440)).matched, true);
  assert.equal(attempt(62, midiToFrequency(63, 440)).matched, true);
});

test('D4 detected as its octave, 2nd harmonic, or half frequency matches', () => {
  const d4 = midiToFrequency(62, 440);
  assert.equal(attempt(62, d4 * 2).matched, true);
  assert.equal(attempt(62, d4 / 2).matched, true);
  assert.equal(attempt(74, midiToFrequency(74, 440) * 2).matched, true);
});

test('a subharmonic at one third of the target still matches', () => {
  const d4 = midiToFrequency(62, 440);
  assert.equal(attempt(62, d4 / 3).matched, true);
  assert.equal(attempt(62, freqCents(d4 / 3, 40)).matched, true);
  assert.equal(attempt(62, freqCents(d4 / 3, 120)).matched, false);
});

test('D4 and D5 detected as the 3rd harmonic still match', () => {
  const d4 = midiToFrequency(62, 440);
  const d5 = midiToFrequency(74, 440);
  assert.equal(attempt(62, d4 * 3).matched, true);
  assert.equal(attempt(62, freqCents(d4 * 3, 60)).matched, true);
  assert.equal(attempt(62, freqCents(d4 * 3, -90)).matched, true);
  assert.equal(attempt(74, d5 * 3).matched, true);
});

test('a clear C4 or E4 is not counted as D4, and A4 is not either', () => {
  assert.equal(attempt(62, midiToFrequency(60, 440)).matched, false);
  assert.equal(attempt(62, midiToFrequency(64, 440)).matched, false);
  assert.equal(attempt(62, midiToFrequency(69, 440)).matched, false);
  const d4 = midiToFrequency(62, 440);
  assert.equal(attempt(62, freqCents(d4, -200)).matched, false);
  assert.equal(attempt(62, freqCents(d4, 200)).matched, false);
});

test('C4, E4, G4, and C5 use the same ±100 cent window', () => {
  for (const midi of [60, 64, 67, 72]) {
    const exact = midiToFrequency(midi, 440);
    assert.equal(attempt(midi, exact).matched, true, `midi ${midi} exact`);
    assert.equal(attempt(midi, freqCents(exact, -90)).matched, true, `midi ${midi} -90¢`);
    assert.equal(attempt(midi, freqCents(exact, 60)).matched, true, `midi ${midi} +60¢`);
    assert.equal(attempt(midi, freqCents(exact, -200)).matched, false, `midi ${midi} -200¢`);
    assert.equal(attempt(midi, freqCents(exact, 200)).matched, false, `midi ${midi} +200¢`);
  }
});

test('holding D as its 3rd harmonic does not auto-advance a repeated D', () => {
  const matcher = createMatcher(MIC_WINDOW);
  matcher.setTargetNote(62);
  const d4 = midiToFrequency(62, 440);
  assert.equal(tick(matcher, d4, HIGH, 60).matched, true);

  matcher.setTargetNote(62);
  const held = tick(matcher, d4 * 3, HIGH, 200);
  assert.equal(held.matched, false);
});

test('calibrated D4 stored near A4 matches that measurement, not D4 standard pitch', () => {
  // The mic consistently reports this D key around A4. Judging must follow the
  // stored Hz of the expected note, not "whatever note this frequency is nearest".
  const stored = midiToFrequency(69, 445);
  const measured = new Map<number, number>([[62, stored]]);
  const matcher = createMatcher({
    ...MIC_WINDOW,
    a4Hz: 440,
    getA4Hz: () => 445,
    calibratedToleranceCents: 30,
    measuredHzForMidi: (midi) => measured.get(midi)
  });

  matcher.setTargetNote(62);
  assert.equal(tick(matcher, stored, HIGH, 60).matched, true, 'exact stored Hz');

  matcher.reset();
  matcher.setTargetNote(62);
  assert.equal(tick(matcher, freqCents(stored, 30), HIGH, 60).matched, true, '+30¢ of stored');

  matcher.reset();
  matcher.setTargetNote(62);
  assert.equal(tick(matcher, freqCents(stored, 31), HIGH, 60).matched, false, '+31¢ of stored');

  matcher.reset();
  matcher.setTargetNote(62);
  assert.equal(
    tick(matcher, midiToFrequency(62, 445), HIGH, 60).matched,
    false,
    'standard D4 is not the stored value'
  );

  for (const ratio of [1 / 2, 2, 3]) {
    matcher.reset();
    matcher.setTargetNote(62);
    assert.equal(tick(matcher, stored * ratio, HIGH, 60).matched, true, `ratio ${ratio}`);
    matcher.reset();
    matcher.setTargetNote(62);
    assert.equal(
      tick(matcher, freqCents(stored * ratio, 25), HIGH, 60).matched,
      true,
      `ratio ${ratio} +25¢`
    );
  }
});

test('the same A-like frequency does not match an uncalibrated neighbor', () => {
  const stored = midiToFrequency(69, 445);
  const matcher = createMatcher({
    ...MIC_WINDOW,
    getA4Hz: () => 445,
    calibratedToleranceCents: 30,
    measuredHzForMidi: (midi) => (midi === 62 ? stored : undefined)
  });
  matcher.setTargetNote(64); // E4, not calibrated
  assert.equal(tick(matcher, stored, HIGH, 60).matched, false);
  matcher.reset();
  matcher.setTargetNote(64);
  const e4 = midiToFrequency(64, 445);
  assert.equal(tick(matcher, freqCents(e4, 90), HIGH, 60).matched, true);
  matcher.reset();
  matcher.setTargetNote(64);
  assert.equal(tick(matcher, freqCents(e4, 101), HIGH, 60).matched, false);
});

test('uncalibrated notes follow the configured A4 reference at ±100 cents', () => {
  const matcher = createMatcher({
    ...MIC_WINDOW,
    a4Hz: 440,
    getA4Hz: () => 445
  });
  matcher.setTargetNote(69);
  assert.equal(tick(matcher, 445, HIGH, 60).matched, true);
  matcher.reset();
  matcher.setTargetNote(69);
  assert.equal(tick(matcher, freqCents(445, -100), HIGH, 60).matched, true);
  matcher.reset();
  matcher.setTargetNote(69);
  assert.equal(tick(matcher, freqCents(445, -101), HIGH, 60).matched, false);
});

test('holding a calibrated note at its stored harmonic does not auto-advance', () => {
  const stored = midiToFrequency(69, 445);
  const matcher = createMatcher({
    ...MIC_WINDOW,
    calibratedToleranceCents: 30,
    measuredHzForMidi: (midi) => (midi === 62 ? stored : undefined)
  });
  matcher.setTargetNote(62);
  assert.equal(tick(matcher, stored, HIGH, 60).matched, true);
  matcher.setTargetNote(62);
  const held = tick(matcher, stored * 3, HIGH, 200);
  assert.equal(held.matched, false);
});

test('a short off-pitch blip does not wipe sustain progress toward D', () => {
  const matcher = createMatcher({ ...MIC_WINDOW, sustainWindowMs: 100 });
  matcher.setTargetNote(62);
  const d4 = midiToFrequency(62, 440);
  const e4 = midiToFrequency(64, 440);

  matcher.checkMatch(d4, HIGH);
  now += 40;
  matcher.checkMatch(d4, HIGH);
  now += 30;
  matcher.checkMatch(e4, HIGH);
  now += 40;
  const result = matcher.checkMatch(d4, HIGH);
  assert.equal(result.matched, true);
});

test('a fingerprint accepts the key when another harmonic is loudest, and an Hz-only note stays on frequency', () => {
  const f3 = [
    { hz: 706, strength: 1 },
    { hz: 353, strength: 0.45 },
    { hz: 530, strength: 0.35 },
    { hz: 177, strength: 0.2 }
  ];
  const f4 = [
    { hz: 706, strength: 1 },
    { hz: 353, strength: 0.4 },
    { hz: 1059, strength: 0.45 },
    { hz: 1412, strength: 0.3 }
  ];
  const library = new Map<number, typeof f3>([
    [53, f3],
    [65, f4]
  ]);
  const matcher = createMatcher({
    ...MIC_WINDOW,
    calibratedToleranceCents: 30,
    measuredHzForMidi: (midi) => (midi === 60 ? 261.6 : undefined),
    peaksForMidi: (midi) => library.get(midi)
  });
  const loudFourth = [
    { hz: 706, strength: 1 },
    { hz: 353, strength: 0.5 },
    { hz: 530, strength: 0.3 },
    { hz: 177, strength: 0.15 }
  ];
  const loudSecond = [
    { hz: 353, strength: 1 },
    { hz: 706, strength: 0.6 },
    { hz: 177, strength: 0.2 },
    { hz: 530, strength: 0.25 }
  ];
  matcher.setTargetNote(53);
  assert.equal(tickPeaks(matcher, 706, loudFourth, 60).matched, true);
  matcher.reset();
  matcher.setTargetNote(53);
  assert.equal(tickPeaks(matcher, 353, loudSecond, 60).matched, true);
  matcher.reset();
  matcher.setTargetNote(65);
  assert.equal(tickPeaks(matcher, 706, loudFourth, 60).matched, false);

  matcher.reset();
  matcher.setTargetNote(60);
  assert.equal(tick(matcher, 261.6, HIGH, 60).matched, true);
  matcher.reset();
  matcher.setTargetNote(60);
  assert.equal(tick(matcher, freqCents(261.6, 40), HIGH, 60).matched, false);
});
