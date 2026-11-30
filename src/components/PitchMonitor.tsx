import React from 'react';
import { midiToNoteNameEng } from '../utils';
import {
  describeLivePitch,
  formatCents,
  formatHz,
  gaugePercent
} from '../modules/calibration/pitchCalibration';

const SOLFEGE = ['도', '도♯', '레', '레♯', '미', '파', '파♯', '솔', '솔♯', '라', '라♯', '시'];

export function midiLabel(midi: number): string {
  if (!Number.isFinite(midi)) return '?';
  const rounded = Math.round(midi);
  const name = SOLFEGE[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${name}${octave} (${midiToNoteNameEng(rounded)})`;
}

function CentsGauge({ cents, span }: { cents: number; span: number }) {
  return (
    <div className="pitch-gauge" aria-hidden="true">
      <div className="pitch-gauge-center" />
      <div className="pitch-gauge-needle" style={{ left: `${gaugePercent(cents, span)}%` }} />
    </div>
  );
}

export const PitchMonitor: React.FC<{
  frequency: number | null;
  referenceA4Hz: number;
  measuredByMidi: ReadonlyMap<number, number> | Record<string, number>;
  compact?: boolean;
}> = ({ frequency, referenceA4Hz, measuredByMidi, compact = false }) => {
  const reading = describeLivePitch(frequency, referenceA4Hz, measuredByMidi);
  return (
    <section className={`pitch-monitor${compact ? ' pitch-monitor-compact' : ''}`} aria-live="polite">
      {reading ? (
        <>
          <div className="pitch-monitor-readout">
            <strong>{formatHz(reading.frequencyHz)}</strong>
            <span>{midiLabel(reading.nearestMidi)}</span>
          </div>
          <div className="pitch-gauge-row">
            <span className="pitch-gauge-label">
              보정값 대비
              {reading.calibratedCents == null ? ' · 없음' : ` ${formatCents(reading.calibratedCents)}`}
            </span>
            {reading.calibratedCents == null ? (
              <div className="pitch-gauge pitch-gauge-empty" aria-hidden="true" />
            ) : (
              <CentsGauge cents={reading.calibratedCents} span={50} />
            )}
          </div>
          <div className="pitch-gauge-row">
            <span className="pitch-gauge-label">
              표준 음고 대비 (A4={referenceA4Hz.toFixed(1)} Hz) {formatCents(reading.standardCents)}
            </span>
            <CentsGauge cents={reading.standardCents} span={50} />
          </div>
        </>
      ) : (
        <div className="pitch-monitor-readout">마이크 대기 중</div>
      )}
    </section>
  );
};
