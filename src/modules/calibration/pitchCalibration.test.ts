import assert from 'node:assert/strict';
import { test } from 'node:test';
import { midiToFrequency } from '../../utils.ts';
import {
  CAPTURE_MAX_HZ,
  CAPTURE_MIN_HZ,
  CAPTURE_TIMEOUT_MS,
  CAPTURE_WINDOW_MS,
  calibrationNoteRange,
  captureOutcome,
  chromaticRange,
  collisionWarningText,
  DEFAULT_RANGE_HIGH_MIDI,
  DEFAULT_RANGE_LOW_MIDI,
  describeLivePitch,
  findCloseMeasurements,
  formatCents,
  formatHz,
  gaugePercent,
  hzToStore,
  isCapturableFrequency,
  measurementProgress,
  measurementWarning,
  medianHz,
  pushCaptureSample,
  songNotesOutsideRange,
  stableMedianHz,
  startCapture
} from './pitchCalibration.ts';

test('medianHz is the middle sample, and averages the two middle samples when even', () => {
  assert.equal(medianHz([]), null);
  assert.equal(medianHz([Number.NaN, 0, -3]), null);
  assert.equal(medianHz([3, 1, 2]), 2);
  assert.equal(medianHz([1, 2, 3, 4]), 2.5);
});

test('stable capture keeps the median after the attack and still returns a short take', () => {
  const session = [
    { t: 0, hz: 1000 },
    { t: 250, hz: 440 },
    { t: 400, hz: 442 },
    { t: 800, hz: 438 },
    { t: 1200, hz: 441 }
  ];
  assert.equal(stableMedianHz(session), medianHz([440, 442, 438, 441]));
  assert.equal(stableMedianHz([{ t: 0, hz: 880 }, { t: 50, hz: 882 }]), 881);
});

test('capture waits 1.5s after the first tone and times out when the mic stays quiet', () => {
  let quiet = startCapture(62, 0);
  quiet = pushCaptureSample(quiet, 100, null);
  assert.equal(captureOutcome(quiet, CAPTURE_TIMEOUT_MS - 1), 'pending');
  assert.equal(captureOutcome(quiet, CAPTURE_TIMEOUT_MS), 'timeout');

  let heard = startCapture(62, 0);
  heard = pushCaptureSample(heard, 300, 440.2);
  heard = pushCaptureSample(heard, 500, null);
  heard = pushCaptureSample(heard, 700, 439.8);
  assert.equal(captureOutcome(heard, 300 + CAPTURE_WINDOW_MS - 1), 'pending');
  assert.equal(captureOutcome(heard, 300 + CAPTURE_WINDOW_MS), 'ready');
  // The first frame is inside the attack window and is left out of the median.
  assert.equal(stableMedianHz(heard.samples), 439.8);
});

test('a stored reading far from the written note is described, not discarded', () => {
  const a4 = midiToFrequency(69, 445);
  const warning = measurementWarning(62, a4, 445);
  assert.ok(warning);
  assert.match(warning, /저장했습니다/);
  assert.match(warning, /D4/);
  assert.match(warning, /A4/);
  assert.equal(measurementWarning(62, midiToFrequency(62, 445), 445), null);
});

test('measurements within about 60 cents warn, and a whole tone apart does not', () => {
  const low = 440;
  const close = low * 2 ** (50 / 1200);
  const apart = low * 2 ** (200 / 1200);
  const pairs = findCloseMeasurements({ '62': low, '69': close, '64': apart });
  assert.equal(pairs.length, 1);
  assert.deepEqual(
    [pairs[0].midiA, pairs[0].midiB].sort((a, b) => a - b),
    [62, 69]
  );
  assert.match(collisionWarningText(pairs[0]), /60센트/);
});

test('capture keeps any pitch from 80 to 5000 Hz and ignores the expected note', () => {
  assert.equal(isCapturableFrequency(CAPTURE_MIN_HZ), true);
  assert.equal(isCapturableFrequency(CAPTURE_MAX_HZ), true);
  assert.equal(isCapturableFrequency(CAPTURE_MIN_HZ - 0.1), false);
  assert.equal(isCapturableFrequency(CAPTURE_MAX_HZ + 0.1), false);
  assert.equal(isCapturableFrequency(null), false);

  // Measuring D4. The mic reports about an octave low, then a high partial.
  let session = startCapture(62, 0);
  session = pushCaptureSample(session, 100, 80);
  session = pushCaptureSample(session, 200, 147);
  session = pushCaptureSample(session, 400, 3500);
  session = pushCaptureSample(session, 500, 50);
  session = pushCaptureSample(session, 600, 5000);
  session = pushCaptureSample(session, 700, 5200);
  assert.deepEqual(
    session.samples.map((sample) => sample.hz),
    [80, 147, 3500, 5000]
  );
  assert.equal(session.midi, 62);
  // The early frames are the attack. The settled reading is kept even though it is not D4.
  assert.equal(stableMedianHz(session.samples), 4250);
});

test('default keyboard is F3–C6 and song notes outside that choice are listed', () => {
  assert.equal(DEFAULT_RANGE_LOW_MIDI, 53);
  assert.equal(DEFAULT_RANGE_HIGH_MIDI, 84);
  const keys = chromaticRange(DEFAULT_RANGE_LOW_MIDI, DEFAULT_RANGE_HIGH_MIDI);
  assert.equal(keys.length, 32);
  assert.equal(keys[0], 53);
  assert.equal(keys[keys.length - 1], 84);

  const songs = [
    { notes: [{ pitch: 48 }, { pitch: 60 }, { rest: true }, { pitch: 86 }] },
    { notes: [{ pitch: 84 }, { pitch: 48 }] }
  ];
  assert.deepEqual(songNotesOutsideRange(songs, 53, 84), [48, 86]);
  assert.deepEqual(songNotesOutsideRange(songs, 48, 86), []);
});

test('note range is every chromatic step from the lowest song pitch to the highest', () => {
  const songs = [
    { notes: [{ pitch: 60 }, { rest: true }, { pitch: 64 }] },
    { notes: [{ pitch: 62 }, { pitch: 67 }] }
  ];
  assert.deepEqual(calibrationNoteRange(songs), [60, 61, 62, 63, 64, 65, 66, 67]);
  assert.deepEqual(calibrationNoteRange([]), []);
  assert.deepEqual(measurementProgress([60, 61, 62], { '60': 261.6, '62': 440 }), {
    measured: 2,
    total: 3
  });
});

test('live pitch reports cents against the calibrated value and against A4 = 445', () => {
  const d4 = midiToFrequency(62, 445);
  const reading = describeLivePitch(d4, 445, { '62': d4 * 2 ** (10 / 1200) });
  assert.ok(reading);
  assert.equal(reading.nearestMidi, 62);
  assert.ok(Math.abs(reading.standardCents) < 0.01);
  assert.ok(reading.calibratedCents != null && reading.calibratedCents < -9 && reading.calibratedCents > -11);
  assert.equal(formatHz(293.66), '293.7 Hz');
  assert.equal(formatCents(-3.24), '-3.2¢');
  assert.equal(formatCents(3.26), '+3.3¢');
  assert.equal(formatCents(0), '0.0¢');
  assert.equal(gaugePercent(0), 50);
  assert.equal(gaugePercent(50), 100);
  assert.equal(gaugePercent(-80), 0);

  const uncalibrated = describeLivePitch(d4, 445, {});
  assert.equal(uncalibrated?.calibratedHz, null);
  assert.equal(describeLivePitch(null, 445, {}), null);
});

test('the stored Hz is the median reading, not the loudest fingerprint peak', () => {
  assert.equal(hzToStore(2117), 2117);
  assert.equal(hzToStore(null), null);
  assert.equal(hzToStore(0), null);
});
