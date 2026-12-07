import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeWavMono } from './wavFile.ts';

test('diagnostic wav is a mono 16-bit header plus the samples', () => {
  const samples = new Float32Array([0, 0.5, -1]);
  const wav = encodeWavMono(samples, 48000);
  const text = String.fromCharCode(...wav.slice(0, 4));
  assert.equal(text, 'RIFF');
  assert.equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE');
  assert.equal(wav.length, 44 + samples.length * 2);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(view.getUint32(24, true), 48000);
  assert.equal(view.getUint16(22, true), 1);
});
