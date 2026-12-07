import type { SpectralPeak } from './spectralPeaks.ts';
import { resolveMicFrequency } from '../../utils.ts';

/** An FFT partial at least this strong can pull a subharmonic YIN reading up. */
export const STRONG_PARTIAL_STRENGTH = 0.4;

function centsBetween(a: number, b: number): number {
  if (!(a > 0) || !(b > 0)) return Number.POSITIVE_INFINITY;
  return Math.abs(1200 * Math.log2(a / b));
}

/** Integer 4–8 when `lowHz` is a high-order subharmonic of `highHz`. 2× and 3× stay with YIN. */
export function highSubharmonicOrder(lowHz: number, highHz: number): number | null {
  if (!(lowHz > 0) || !(highHz > lowHz * 3.5)) return null;
  const ratio = highHz / lowHz;
  const order = Math.round(ratio);
  if (order < 4 || order > 8) return null;
  if (centsBetween(ratio, order) > 80) return null;
  return order;
}

function nearAny(hz: number, notes: number[], toleranceCents: number): boolean {
  return notes.some((note) => centsBetween(hz, note) <= toleranceCents);
}

function strongestNotePeak(
  peaks: SpectralPeak[],
  isResonance: (hz: number) => boolean
): SpectralPeak | null {
  let best: SpectralPeak | null = null;
  for (const peak of peaks) {
    if (!(peak.hz > 0) || isResonance(peak.hz)) continue;
    if (!best || peak.strength > best.strength) best = peak;
  }
  return best;
}

/**
 * YIN locked onto the body, or onto a high subharmonic of a real note.
 * Prefer the FFT partial that is actually a calibrated pitch.
 */
export function chooseMicFrequency(input: {
  yinHz: number | null;
  fftHz: number | null;
  recentYinHz: number | null;
  peaks: SpectralPeak[];
  isResonance?: (hz: number) => boolean;
  noteHz?: number[];
  toleranceCents?: number;
}): { frequency: number | null; source: string } {
  const isResonance = input.isResonance ?? (() => false);
  const noteHz = input.noteHz ?? [];
  const tolerance = input.toleranceCents ?? 50;
  const yin = input.yinHz;
  const active = yin ?? input.recentYinHz;

  if (active != null && isResonance(active)) {
    const peak = strongestNotePeak(input.peaks, isResonance);
    if (peak) return { frequency: peak.hz, source: 'fft-above-resonance' };
  }

  if (active != null && !nearAny(active, noteHz, tolerance)) {
    let higher: SpectralPeak | null = null;
    for (const peak of input.peaks) {
      if (peak.strength < STRONG_PARTIAL_STRENGTH || isResonance(peak.hz)) continue;
      if (highSubharmonicOrder(active, peak.hz) == null) continue;
      if (noteHz.length > 0 && !nearAny(peak.hz, noteHz, tolerance)) continue;
      if (!higher || peak.strength > higher.strength) higher = peak;
    }
    if (higher) return { frequency: higher.hz, source: 'fft-above-subharmonic' };
  }

  const safeYin = yin != null && !isResonance(yin) ? yin : null;
  const safeRecent =
    input.recentYinHz != null && !isResonance(input.recentYinHz) ? input.recentYinHz : null;
  let safeFft = input.fftHz != null && !isResonance(input.fftHz) ? input.fftHz : null;
  if (safeFft == null) safeFft = strongestNotePeak(input.peaks, isResonance)?.hz ?? null;
  return resolveMicFrequency(safeYin, safeFft, yin == null ? safeRecent : null);
}
