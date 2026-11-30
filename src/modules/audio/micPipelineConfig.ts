import type { PitchDetectionConfig } from './PitchDetector.ts';

/**
 * One detector setup for practice judging and calibration capture.
 * Sample rate is filled in from the open AudioContext. Every other field is shared.
 */
export const MIC_PITCH_DETECTOR_OPTIONS = {
  threshold: 0.2,
  analysisInterval: 40,
  noiseGate: -68,
  minFrequency: 55,
  maxFrequency: 2500,
  minReliableHz: 90,
  skipLowFrequencyGate: false
} as const;

/**
 * Spectrum peak options. These match AudioCapture.getSpectrumPeak() defaults:
 * 90–2000 Hz, drop a weak low peak, fold harmonics.
 */
export const MIC_SPECTRUM_OPTIONS = {
  minHz: 90,
  maxHz: 2000,
  foldHarmonics: true,
  requireLowProminence: true
} as const;

export function micPitchDetectorConfig(sampleRate: number): PitchDetectionConfig {
  return { sampleRate, ...MIC_PITCH_DETECTOR_OPTIONS };
}
