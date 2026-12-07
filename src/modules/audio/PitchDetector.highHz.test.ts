import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PitchDetector } from './PitchDetector.ts';
import { micPitchDetectorConfig } from './micPipelineConfig.ts';

function tone(partials: Array<{ hz: number; amp: number }>, samples = 8192, sampleRate = 48000) {
  const buffer = new Float32Array(samples);
  for (let i = 0; i < samples; i += 1) {
    let sample = 0;
    for (const partial of partials) {
      sample += partial.amp * Math.sin((2 * Math.PI * partial.hz * i) / sampleRate);
    }
    buffer[i] = sample;
  }
  return buffer;
}

function detector() {
  return new PitchDetector({ ...micPitchDetectorConfig(48000), analysisInterval: 0 });
}

function cents(detected: number, target: number): number {
  return Math.abs(1200 * Math.log2(detected / target));
}

test('YIN tracks synthetic tones from 2 kHz through C6', () => {
  for (const hz of [2000, 2117, 3000, 4234]) {
    const result = detector().detect(tone([{ hz, amp: 0.5 }]));
    assert.ok(result?.frequency, `no pitch for ${hz}`);
    assert.equal(result?.trusted, true, `untrusted ${hz}`);
    assert.ok(cents(result!.frequency!, hz) < 15, `${hz} heard as ${result?.frequency}`);
  }
});

test('a 2117 Hz fundamental still wins when body resonance is mixed in', () => {
  const result = detector().detect(
    tone([
      { hz: 2117, amp: 0.5 },
      { hz: 310.5, amp: 0.15 },
      { hz: 269.5, amp: 0.12 }
    ])
  );
  assert.equal(result?.trusted, true);
  assert.ok(result?.frequency && cents(result.frequency, 2117) < 30);
});

test('when YIN finds nothing, the integer-lag fallback is not trusted', () => {
  const sampleRate = 48000;
  const buffer = new Float32Array(8192);
  let state = 1;
  for (let i = 0; i < buffer.length; i += 1) {
    state = (state * 16807) % 2147483647;
    buffer[i] = (state / 2147483647) * 0.4 - 0.2;
  }
  const result = detector().detect(buffer);
  assert.ok(result);
  assert.notEqual(result.trusted, true);
  if (result.frequency != null) {
    const lag = Math.round(sampleRate / result.frequency);
    assert.ok(Math.abs(sampleRate / lag - result.frequency) < 1e-6);
  }
});
