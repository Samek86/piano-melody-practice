import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { NoteMatcher } from '../game/NoteMatcher.ts';
import { midiToFrequency } from '../../utils.ts';
import { fingerprintsForJudging, type SpectralPeak } from './fingerprint.ts';
import { activePitchContext, estimateOffsetRatio, judgingHzByMidi } from './octaveOffset.ts';
import {
  fingerprintsByMidi,
  measuredHzByMidi,
  sanitizeProfileDocument,
  type PianoProfileDocument
} from './pianoProfiles.ts';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/red-piano-profile.json', import.meta.url), 'utf8')
) as PianoProfileDocument;

const HIGH = 0.2;
let now = 0;
const realNow = Date.now;

beforeEach(() => {
  now = 1_000_000;
  Date.now = () => now;
});

afterEach(() => {
  Date.now = realNow;
});

function matcherFor(document: PianoProfileDocument) {
  const pitch = activePitchContext(document);
  const peaks = fingerprintsForJudging(
    fingerprintsByMidi(document),
    pitch.fundamentals,
    document.calibratedToleranceCents
  );
  return new NoteMatcher({
    toleranceCents: 50,
    sustainWindowMs: 50,
    debounceMs: 40,
    a4Hz: 445,
    getA4Hz: () => document.referenceA4Hz,
    calibratedToleranceCents: document.calibratedToleranceCents,
    measuredHzForMidi: (midi) => pitch.fundamentals.get(midi),
    hzTargetsForMidi: (midi) => pitch.targets.get(midi),
    peaksForMidi: (midi) => peaks.get(midi)
  });
}

function tick(
  matcher: NoteMatcher,
  freq: number | null,
  peaks: SpectralPeak[],
  ms = 80
) {
  let last = matcher.checkMatch(freq, HIGH, peaks);
  if (last.matched) return last;
  for (let elapsed = 10; elapsed <= ms; elapsed += 10) {
    now += 10;
    last = matcher.checkMatch(freq, HIGH, peaks);
    if (last.matched) return last;
  }
  return last;
}

function cents(a: number, b: number) {
  return 1200 * Math.log2(a / b);
}

test('the live red-piano profile loads and keeps the measured Hz', () => {
  const document = sanitizeProfileDocument(fixture);
  assert.equal(document.profiles[0].name, '빨간피아노');
  assert.equal(document.profiles[0].notes['72'], 705.8823529411765);
  assert.equal(document.profiles[0].fingerprints['77'][0].hz, 310.546875);
  const ratio = estimateOffsetRatio(document.profiles[0].notes, document.referenceA4Hz);
  assert.ok(ratio > 3.9 && ratio < 4.1, `offset ${ratio}`);
  const judging = judgingHzByMidi(document);
  const c5 = midiToFrequency(72, 445) * ratio;
  assert.ok(Math.abs(cents(judging.get(72) ?? 0, c5)) < 1);
  assert.ok(Math.abs(cents(judging.get(60) ?? 0, document.profiles[0].notes['60'])) < 1);
});

test('2117 Hz plus body resonance matches C5 and not F5', () => {
  const document = sanitizeProfileDocument(fixture);
  const peaks: SpectralPeak[] = [
    { hz: 2117, strength: 1 },
    { hz: 4234, strength: 0.35 },
    { hz: 310.5, strength: 0.4 },
    { hz: 269.5, strength: 0.3 }
  ];
  const asC5 = matcherFor(document);
  asC5.setTargetNote(72);
  assert.equal(tick(asC5, 2117, peaks).matched, true);

  const asF5 = matcherFor(document);
  asF5.setTargetNote(77);
  assert.equal(tick(asF5, 2117, peaks).matched, false);

  const copied = sanitizeProfileDocument(structuredClone(fixture));
  copied.profiles[0].fingerprints['72'] = copied.profiles[0].fingerprints['77'];
  const shared = fingerprintsForJudging(
    fingerprintsByMidi(copied),
    judgingHzByMidi(copied),
    copied.calibratedToleranceCents
  );
  assert.equal(shared.has(72), false);
  assert.equal(shared.has(77), false);
  const stillC5 = matcherFor(copied);
  stillC5.setTargetNote(72);
  assert.equal(tick(stillC5, 2117, peaks).matched, true);
  const stillF5 = matcherFor(copied);
  stillF5.setTargetNote(77);
  assert.equal(tick(stillF5, 2117, peaks).matched, false);
});

test('every key from F3 to C6 matches a two-octave-sharp tone', () => {
  const document = sanitizeProfileDocument(fixture);
  for (let midi = 53; midi <= 84; midi += 1) {
    const fundamental = 4 * midiToFrequency(midi, 445);
    const peaks: SpectralPeak[] = [
      { hz: fundamental, strength: 1 },
      { hz: fundamental * 2, strength: 0.45 },
      { hz: fundamental * 3, strength: 0.2 }
    ];
    const matcher = matcherFor(document);
    matcher.setTargetNote(midi);
    assert.equal(tick(matcher, fundamental, peaks).matched, true, `midi ${midi}`);

    for (const other of [midi - 1, midi + 1]) {
      if (other < 53 || other > 84) continue;
      const neighbor = matcherFor(document);
      neighbor.setTargetNote(other);
      assert.equal(tick(neighbor, fundamental, peaks).matched, false, `${midi} vs ${other}`);
    }
  }
});

test('a profile saved before fingerprints still loads', () => {
  const legacy = {
    activeId: 'old-piano',
    referenceA4Hz: 445,
    calibratedToleranceCents: 30,
    profiles: [
      {
        id: 'old-piano',
        name: '예전 피아노',
        updatedAt: '2026-01-01T00:00:00.000Z',
        notes: { '60': 261.6, '72': 2117 }
      }
    ]
  };
  const document = sanitizeProfileDocument(legacy);
  assert.equal(document.profiles[0].notes['60'], 261.6);
  assert.equal(document.profiles[0].notes['72'], 2117);
  assert.deepEqual(document.profiles[0].fingerprints, {});
  assert.equal(document.profiles[0].lowMidi, 53);
  assert.equal(document.profiles[0].highMidi, 84);
  assert.equal(measuredHzByMidi(document).get(72), 2117);

  const source = structuredClone(fixture);
  const { fingerprints, ...profile } = source.profiles[0];
  assert.ok(fingerprints['77'].length >= 2);
  const loaded = sanitizeProfileDocument({ ...source, profiles: [profile] });
  assert.equal(loaded.profiles[0].notes['53'], 703.125);
  assert.deepEqual(loaded.profiles[0].fingerprints, {});
  assert.equal(document.profiles[0].resonanceLowHz, null);
  assert.equal(document.profiles[0].resonanceHighHz, null);
});

test('2117 Hz plus body resonance matches C5 at equal and louder body levels', () => {
  const document = sanitizeProfileDocument(fixture);
  for (const ratio of [0.5, 1, 1.5]) {
    const loudest = Math.max(1, ratio, ratio * 0.9);
    const peaks: SpectralPeak[] = [
      { hz: 2117, strength: 1 / loudest },
      { hz: 302, strength: ratio / loudest },
      { hz: 269, strength: (ratio * 0.9) / loudest }
    ];
    const heard = ratio >= 1 ? 302 : 2117;
    const matcher = matcherFor(document);
    matcher.setTargetNote(72);
    assert.equal(tick(matcher, heard, peaks).matched, true, `detected ${heard} at ratio ${ratio}`);

    for (const other of [71, 73]) {
      const neighbor = matcherFor(document);
      neighbor.setTargetNote(other);
      assert.equal(tick(neighbor, heard, peaks).matched, false, `ratio ${ratio} vs ${other}`);
    }
  }
  const fromPeaks = matcherFor(document);
  fromPeaks.setTargetNote(72);
  const loudBody: SpectralPeak[] = [
    { hz: 302, strength: 1 },
    { hz: 269, strength: 0.9 },
    { hz: 2117, strength: 1 / 1.5 }
  ];
  assert.equal(tick(fromPeaks, null, loudBody).matched, true);

  const targets = activePitchContext(document).targets.get(72) ?? [];
  assert.ok(targets.every((hz) => Math.abs(hz - 48000 / 68) > 20));
});

test('G#3 and B3 match both the 4× offset and the stored 6× measurement', () => {
  const document = sanitizeProfileDocument(fixture);
  for (const midi of [56, 59]) {
    for (const multiple of [4, 6]) {
      const hz = multiple * midiToFrequency(midi, 445);
      const peaks: SpectralPeak[] = [
        { hz, strength: 1 },
        { hz: hz * 2, strength: 0.4 }
      ];
      const matcher = matcherFor(document);
      matcher.setTargetNote(midi);
      assert.equal(tick(matcher, hz, peaks).matched, true, `midi ${midi} ×${multiple}`);
      for (const other of [midi - 1, midi + 1]) {
        const neighbor = matcherFor(document);
        neighbor.setTargetNote(other);
        assert.equal(
          tick(neighbor, hz, peaks).matched,
          false,
          `midi ${midi} ×${multiple} vs ${other}`
        );
      }
    }
  }
});
