import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  MIC_PITCH_DETECTOR_OPTIONS,
  MIC_SPECTRUM_OPTIONS,
  micPitchDetectorConfig
} from './micPipelineConfig.ts';

test('practice and calibration build the same pitch detector', () => {
  const practice = micPitchDetectorConfig(48000);
  const calibration = micPitchDetectorConfig(44100);
  assert.equal(practice.sampleRate, 48000);
  assert.equal(calibration.sampleRate, 44100);
  const { sampleRate: practiceRate, ...practiceRest } = practice;
  const { sampleRate: calibrationRate, ...calibrationRest } = calibration;
  assert.equal(practiceRate, 48000);
  assert.equal(calibrationRate, 44100);
  assert.deepEqual(practiceRest, calibrationRest);
  assert.deepEqual(practiceRest, MIC_PITCH_DETECTOR_OPTIONS);
  assert.equal(MIC_PITCH_DETECTOR_OPTIONS.minFrequency, 55);
  assert.equal(MIC_PITCH_DETECTOR_OPTIONS.maxFrequency, 5000);
  assert.equal(MIC_PITCH_DETECTOR_OPTIONS.minReliableHz, 90);
  assert.equal(MIC_PITCH_DETECTOR_OPTIONS.skipLowFrequencyGate, false);
  assert.deepEqual(MIC_SPECTRUM_OPTIONS, {
    minHz: 90,
    maxHz: 5000,
    foldHarmonics: true,
    requireLowProminence: true
  });
});

test('both screens read the mic only through the shared frame reader', () => {
  const practice = readFileSync(new URL('../../components/PracticeScreen.tsx', import.meta.url), 'utf8');
  const calibration = readFileSync(
    new URL('../../components/CalibrationScreen.tsx', import.meta.url),
    'utf8'
  );
  assert.match(practice, /readMicFrame\(/);
  assert.match(calibration, /readMicFrame\(/);
  assert.match(practice, /createMicPitchDetector\(/);
  assert.match(calibration, /createMicPitchDetector\(/);
  assert.doesNotMatch(practice, /new PitchDetector\(/);
  assert.doesNotMatch(calibration, /new PitchDetector\(/);
  assert.doesNotMatch(practice, /getSpectrumPeak\(/);
  assert.doesNotMatch(calibration, /getSpectrumPeak\(/);
  assert.doesNotMatch(calibration, /foldHarmonics:\s*false/);
  assert.doesNotMatch(calibration, /skipLowFrequencyGate:\s*true/);
  assert.doesNotMatch(practice, /<PitchMonitor/);
  assert.match(calibration, /<PitchMonitor/);
  assert.doesNotMatch(practice, /micDebug/);
  assert.doesNotMatch(calibration, /measurementWarning/);
  assert.doesNotMatch(calibration, /collisionWarningText/);
  assert.doesNotMatch(calibration, /가깝습니다/);
  assert.doesNotMatch(calibration, /다른 음처럼/);
  assert.doesNotMatch(calibration, /fingerprint\?\.hz/);
  assert.match(calibration, /hzToStore\(hz\)/);
  assert.match(calibration, /void pushRemote\(\)/);
  assert.match(calibration, /측정 원본/);
  assert.doesNotMatch(practice, /측정 원본/);
  assert.doesNotMatch(practice, /encodeWavMono/);
});
