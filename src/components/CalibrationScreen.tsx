import React from 'react';
import { AudioCapture } from '../modules/audio/AudioCapture';
import { createMicPitchDetector, readMicFrame, type MicHoldState } from '../modules/audio/micPipeline';
import { encodeWavMono } from '../modules/audio/wavFile';
import { bootstrapAudioCapture, takeBootstrappedAudioCapture } from '../modules/audio/audioSession';
import {
  chromaticRange,
  captureOutcome,
  DEFAULT_RANGE_HIGH_MIDI,
  DEFAULT_RANGE_LOW_MIDI,
  formatHz,
  hzToStore,
  measurementProgress,
  pushCaptureSample,
  SELECTABLE_RANGE_HIGH_MIDI,
  SELECTABLE_RANGE_LOW_MIDI,
  songNotesOutsideRange,
  stableMedianHz,
  startCapture,
  type CaptureSession
} from '../modules/calibration/pitchCalibration';
import { aggregateFingerprint, type SpectralPeak } from '../modules/calibration/fingerprint';
import {
  activeProfile,
  createProfile,
  deleteProfile,
  exportProfileFile,
  importProfileJson,
  loadProfiles,
  renameProfile,
  saveProfiles,
  selectProfile,
  setCalibratedTolerance,
  setMeasuredNote,
  setProfileRange,
  setReferenceA4,
  setResonanceBand,
  type PianoProfileDocument
} from '../modules/calibration/pianoProfiles';
import { activePitchContext } from '../modules/calibration/octaveOffset';
import { putServerProfiles, syncPianoProfiles } from '../modules/calibration/pianoProfileSync';
import { usePianoProfileDocument } from '../modules/calibration/usePianoProfiles';
import { useSongCatalog } from '../modules/editor/songOverrides';
import { midiToFrequency } from '../utils';
import { midiLabel, PitchMonitor } from './PitchMonitor';

const SERVER_SAVE_DEBOUNCE_MS = 1000;

function profileErrorMessage(): string {
  return '서버에 저장하지 못했습니다. 연결을 확인한 뒤 다시 저장해 주세요.';
}

interface MeasurementDiagnostic {
  midi: number;
  sampleRate: number;
  samples: Float32Array;
  frames: Array<{ t: number; hz: number | null; peaks: SpectralPeak[] }>;
}

function downloadBytes(filename: string, bytes: Uint8Array, type: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export const CalibrationScreen: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const doc = usePianoProfileDocument();
  const songs = useSongCatalog();
  const profile = activeProfile(doc);
  const lowMidi = profile?.lowMidi ?? DEFAULT_RANGE_LOW_MIDI;
  const highMidi = profile?.highMidi ?? DEFAULT_RANGE_HIGH_MIDI;
  const notes = React.useMemo(() => chromaticRange(lowMidi, highMidi), [lowMidi, highMidi]);
  const outsideSongNotes = React.useMemo(
    () => songNotesOutsideRange(songs, lowMidi, highMidi),
    [songs, lowMidi, highMidi]
  );
  const selectableNotes = React.useMemo(
    () => chromaticRange(SELECTABLE_RANGE_LOW_MIDI, SELECTABLE_RANGE_HIGH_MIDI),
    []
  );
  const [nameDraft, setNameDraft] = React.useState('');
  const [bandLowDraft, setBandLowDraft] = React.useState('');
  const [bandHighDraft, setBandHighDraft] = React.useState('');
  const [a4Draft, setA4Draft] = React.useState(String(doc.referenceA4Hz));
  const [syncText, setSyncText] = React.useState('이 기기의 프로필');
  const [banner, setBanner] = React.useState<string | null>(null);
  const [measuringMidi, setMeasuringMidi] = React.useState<number | null>(null);
  const [skipped, setSkipped] = React.useState<Set<number>>(() => new Set());
  const [liveHz, setLiveHz] = React.useState<number | null>(null);
  const [micError, setMicError] = React.useState<string | null>(null);
  const [micReady, setMicReady] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const sessionRef = React.useRef<CaptureSession | null>(null);
  const peakFramesRef = React.useRef<SpectralPeak[][]>([]);
  const diagFramesRef = React.useRef<MeasurementDiagnostic['frames']>([]);
  const diagRef = React.useRef<MeasurementDiagnostic | null>(null);
  const captureRef = React.useRef<AudioCapture | null>(null);
  const pitchRef = React.useRef(activePitchContext(doc));
  pitchRef.current = activePitchContext(doc);
  const [hasDiag, setHasDiag] = React.useState(false);
  const finishRef = React.useRef<(midi: number, hz: number | null) => void>(() => {});
  const startMicRef = React.useRef<(() => void) | null>(null);
  const remoteTimer = React.useRef<number | null>(null);

  React.useEffect(() => {
    setA4Draft(String(doc.referenceA4Hz));
  }, [doc.referenceA4Hz]);

  React.useEffect(() => {
    setBandLowDraft(profile?.resonanceLowHz == null ? '' : String(profile.resonanceLowHz));
    setBandHighDraft(profile?.resonanceHighHz == null ? '' : String(profile.resonanceHighHz));
  }, [profile?.id, profile?.resonanceLowHz, profile?.resonanceHighHz]);

  React.useEffect(() => {
    let cancelled = false;
    void syncPianoProfiles().then((result) => {
      if (cancelled) return;
      if (result.error) setSyncText(profileErrorMessage());
      else if (result.uploaded) setSyncText('서버에 저장됨');
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const pushRemote = React.useCallback(async () => {
    if (remoteTimer.current != null) {
      window.clearTimeout(remoteTimer.current);
      remoteTimer.current = null;
    }
    try {
      await putServerProfiles(loadProfiles());
      setSyncText('서버에 저장됨');
    } catch {
      setSyncText(profileErrorMessage());
    }
  }, []);

  React.useEffect(() => {
    return () => {
      if (remoteTimer.current != null) void pushRemote();
    };
  }, [pushRemote]);

  const commit = React.useCallback(
    (next: PianoProfileDocument) => {
      saveProfiles(next);
      if (remoteTimer.current != null) window.clearTimeout(remoteTimer.current);
      remoteTimer.current = window.setTimeout(() => {
        remoteTimer.current = null;
        void pushRemote();
      }, SERVER_SAVE_DEBOUNCE_MS);
    },
    [pushRemote]
  );

  finishRef.current = (midi, hz) => {
    setMeasuringMidi(null);
    sessionRef.current = null;
    const frames = peakFramesRef.current;
    peakFramesRef.current = [];
    const clip = captureRef.current?.takeMeasurementClip() ?? null;
    const diagFrames = diagFramesRef.current;
    diagFramesRef.current = [];
    if (clip || diagFrames.length > 0) {
      diagRef.current = {
        midi,
        sampleRate: clip?.sampleRate ?? 48000,
        samples: clip?.samples ?? new Float32Array(),
        frames: diagFrames
      };
      setHasDiag(true);
    }
    if (hz == null && frames.length === 0) {
      setBanner('소리를 감지하지 못했습니다. 건반을 1–2초 누르고 다시 측정해 주세요.');
      return;
    }
    const latest = loadProfiles();
    if (!latest.activeId) return;
    const fingerprint = aggregateFingerprint(frames, latest.calibratedToleranceCents);
    const storedHz = hzToStore(hz);
    if (storedHz == null) {
      setBanner('소리를 감지하지 못했습니다. 건반을 1–2초 누르고 다시 측정해 주세요.');
      return;
    }
    commit(setMeasuredNote(latest, latest.activeId, midi, storedHz, new Date().toISOString(), fingerprint?.peaks));
    setBanner(null);
  };

  React.useEffect(() => {
    let cancelled = false;
    let raf = 0;
    let generation = 0;
    let capture: AudioCapture | null = null;
    let detector: ReturnType<typeof createMicPitchDetector> | null = null;
    const hold: MicHoldState = { lastYin: null };
    let lastUi = 0;

    const loop = (gen: number) => {
      if (cancelled || gen !== generation || !capture || !detector) return;
      if (capture.state === 'suspended') {
        void capture.resume();
        raf = requestAnimationFrame(() => loop(gen));
        return;
      }
      try {
        const now = Date.now();
        const frame = readMicFrame(capture, detector, hold, now, {
          isResonance: pitchRef.current.isResonance,
          noteHz: pitchRef.current.noteHz,
          toleranceCents: pitchRef.current.toleranceCents
        });
        const hz = frame.frequency;
        if (now - lastUi > 50) {
          lastUi = now;
          setLiveHz(hz);
        }
        const session = sessionRef.current;
        if (session) {
          diagFramesRef.current.push({ t: now, hz: frame.frequency, peaks: frame.peaks });
          if (frame.peaks.length > 0) peakFramesRef.current.push(frame.peaks);
          const next = pushCaptureSample(session, now, hz);
          sessionRef.current = next;
          const outcome = captureOutcome(next, now);
          if (outcome === 'ready') {
            sessionRef.current = null;
            finishRef.current(next.midi, stableMedianHz(next.samples));
          } else if (outcome === 'timeout') {
            sessionRef.current = null;
            finishRef.current(next.midi, null);
          }
        }
      } catch (error) {
        console.error('[Calibration] audio loop error:', error);
      }
      if (!cancelled && gen === generation) raf = requestAnimationFrame(() => loop(gen));
    };

    const begin = async (next: AudioCapture) => {
      generation += 1;
      const gen = generation;
      cancelAnimationFrame(raf);
      capture?.cleanup();
      capture = next;
      await capture.resume();
      if (cancelled || gen !== generation) {
        capture.cleanup();
        return;
      }
      detector = createMicPitchDetector(capture.getSampleRate());
      captureRef.current = capture;
      setMicReady(true);
      setMicError(null);
      raf = requestAnimationFrame(() => loop(gen));
    };

    const pending = takeBootstrappedAudioCapture();
    if (pending) void begin(pending);

    startMicRef.current = () => {
      void bootstrapAudioCapture()
        .then((created) => begin(created))
        .catch((error: Error) => {
          setMicError(error.message || '마이크를 시작하지 못했습니다.');
          setMicReady(false);
        });
    };

    return () => {
      cancelled = true;
      generation += 1;
      cancelAnimationFrame(raf);
      capture?.cleanup();
      captureRef.current = null;
      startMicRef.current = null;
    };
  }, []);

  const startMeasure = (midi: number) => {
    if (!profile) {
      setBanner('먼저 피아노 프로필을 만드세요.');
      return;
    }
    if (!micReady) {
      setBanner('측정하려면 마이크를 켜 주세요.');
      startMicRef.current?.();
      return;
    }
    setBanner(null);
    setMeasuringMidi(midi);
    peakFramesRef.current = [];
    diagFramesRef.current = [];
    captureRef.current?.beginMeasurementClip();
    sessionRef.current = startCapture(midi, Date.now());
  };

  const cancelMeasure = () => {
    sessionRef.current = null;
    captureRef.current?.discardMeasurementClip();
    diagFramesRef.current = [];
    setMeasuringMidi(null);
  };

  const downloadDiagnostic = () => {
    const diag = diagRef.current;
    if (!diag) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const base = `piano-measure-${diag.midi}-${stamp}`;
    if (diag.samples.length > 0) {
      downloadBytes(`${base}.wav`, encodeWavMono(diag.samples, diag.sampleRate), 'audio/wav');
    }
    downloadJson(`${base}.json`, {
      midi: diag.midi,
      sampleRate: diag.sampleRate,
      frames: diag.frames
    });
  };

  const skipNote = (midi: number) => {
    if (measuringMidi === midi) cancelMeasure();
    setSkipped((current) => {
      const next = new Set(current);
      next.add(midi);
      return next;
    });
  };

  const onImport = async (file: File) => {
    const next = importProfileJson(await file.text(), loadProfiles());
    if (!next) {
      setBanner('가져올 수 없는 JSON 파일입니다.');
      return;
    }
    commit(next);
    setBanner('프로필을 가져왔습니다.');
  };

  const measured = profile?.notes ?? {};
  const progress = measurementProgress(notes, measured);
  const safeName = (profile?.name ?? 'piano').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40);

  return (
    <div className="container">
      <div className="card calibration-card">
        <div className="calibration-header">
          <h1>피아노 음 보정</h1>
          <button type="button" className="btn calibration-back" onClick={onClose}>
            ← 곡 선택
          </button>
        </div>
        <p className="calibration-help">
          피아노의 낮은 음과 높은 음을 고르면 그 사이 건반을 하나씩 측정합니다. 기본은
          미니 피아노 파3–도6입니다. 한 건반을 누르면 반복해서 들리는 봉우리 몇 개를
          그 건반의 소리로 저장합니다. 연습 중에는 그 봉우리가 다른 건반보다 더 잘 맞을 때
          인정합니다. 아직 측정하지 않은 음은 표준 음고 ±100센트를 사용합니다.
        </p>

        <div className="calibration-toolbar">
          <label className="calibration-field">
            피아노
            <select
              value={profile?.id ?? ''}
              onChange={(event) => {
                if (event.target.value) commit(selectProfile(loadProfiles(), event.target.value));
              }}
            >
              {doc.profiles.length === 0 && <option value="">프로필 없음</option>}
              {doc.profiles.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className="calibration-field calibration-field-grow">
            이름
            <input
              value={nameDraft}
              placeholder="예: 집 피아노"
              onChange={(event) => setNameDraft(event.target.value)}
            />
          </label>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              commit(createProfile(loadProfiles(), nameDraft || '내 피아노'));
              setNameDraft('');
            }}
          >
            추가
          </button>
          <button
            type="button"
            className="btn calibration-back"
            disabled={!profile || !nameDraft.trim()}
            onClick={() => {
              if (!profile) return;
              commit(renameProfile(loadProfiles(), profile.id, nameDraft));
              setNameDraft('');
            }}
          >
            이름 저장
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={!profile}
            onClick={() => {
              if (!profile) return;
              if (!window.confirm(`「${profile.name}」 프로필을 삭제할까요?`)) return;
              commit(deleteProfile(loadProfiles(), profile.id));
            }}
          >
            삭제
          </button>
        </div>

        <div className="calibration-toolbar">
          <label className="calibration-field">
            표준 음고 A4 (Hz)
            <input
              type="number"
              min={400}
              max={500}
              step={0.1}
              value={a4Draft}
              onChange={(event) => setA4Draft(event.target.value)}
              onBlur={() => {
                const value = Number(a4Draft);
                if (!Number.isFinite(value)) {
                  setA4Draft(String(doc.referenceA4Hz));
                  return;
                }
                commit(setReferenceA4(loadProfiles(), value));
              }}
            />
          </label>
          <label className="calibration-field">
            낮은 음
            <select
              value={lowMidi}
              disabled={!profile}
              onChange={(event) => {
                if (!profile) return;
                commit(setProfileRange(loadProfiles(), profile.id, Number(event.target.value), highMidi));
              }}
            >
              {selectableNotes.map((midi) => (
                <option key={midi} value={midi}>
                  {midiLabel(midi)}
                </option>
              ))}
            </select>
          </label>
          <label className="calibration-field">
            높은 음
            <select
              value={highMidi}
              disabled={!profile}
              onChange={(event) => {
                if (!profile) return;
                commit(setProfileRange(loadProfiles(), profile.id, lowMidi, Number(event.target.value)));
              }}
            >
              {selectableNotes.map((midi) => (
                <option key={midi} value={midi}>
                  {midiLabel(midi)}
                </option>
              ))}
            </select>
          </label>
          <label className="calibration-field">
            공명 낮음 Hz
            <input
              type="number"
              inputMode="decimal"
              disabled={!profile}
              placeholder="없음"
              value={bandLowDraft}
              onChange={(event) => setBandLowDraft(event.target.value)}
              onBlur={() => {
                if (!profile) return;
                const low = bandLowDraft.trim() === '' ? null : Number(bandLowDraft);
                const high = bandHighDraft.trim() === '' ? null : Number(bandHighDraft);
                if (low == null && high == null) {
                  commit(setResonanceBand(loadProfiles(), profile.id, null, null));
                } else if (low != null && high != null && Number.isFinite(low) && Number.isFinite(high)) {
                  commit(setResonanceBand(loadProfiles(), profile.id, low, high));
                }
              }}
            />
          </label>
          <label className="calibration-field">
            공명 높음 Hz
            <input
              type="number"
              inputMode="decimal"
              disabled={!profile}
              placeholder="없음"
              value={bandHighDraft}
              onChange={(event) => setBandHighDraft(event.target.value)}
              onBlur={() => {
                if (!profile) return;
                const low = bandLowDraft.trim() === '' ? null : Number(bandLowDraft);
                const high = bandHighDraft.trim() === '' ? null : Number(bandHighDraft);
                if (low == null && high == null) {
                  commit(setResonanceBand(loadProfiles(), profile.id, null, null));
                } else if (low != null && high != null && Number.isFinite(low) && Number.isFinite(high)) {
                  commit(setResonanceBand(loadProfiles(), profile.id, low, high));
                }
              }}
            />
          </label>
          <label className="calibration-field calibration-field-grow">
            보정된 음 허용 오차 ±{doc.calibratedToleranceCents}센트 (20–50)
            <input
              type="range"
              min={20}
              max={50}
              step={1}
              value={doc.calibratedToleranceCents}
              onChange={(event) => {
                commit(setCalibratedTolerance(loadProfiles(), Number(event.target.value)));
              }}
            />
          </label>
        </div>

        <div className="calibration-toolbar">
          <button
            type="button"
            className="btn calibration-back"
            disabled={!profile}
            onClick={() => {
              if (!profile) return;
              const file = exportProfileFile(loadProfiles(), profile.id);
              if (!file) return;
              downloadJson(`piano-${safeName}.json`, file);
            }}
          >
            JSON 내보내기
          </button>
          <button type="button" className="btn calibration-back" onClick={() => fileRef.current?.click()}>
            JSON 가져오기
          </button>
          <input
            ref={fileRef}
            className="calibration-file"
            type="file"
            accept="application/json,.json"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void onImport(file);
            }}
          />
          <button type="button" className="btn btn-secondary" onClick={() => void pushRemote()}>
            서버에 저장
          </button>
          <span className="calibration-sync">{syncText}</span>
        </div>

        {outsideSongNotes.length > 0 && (
          <p className="calibration-notice">
            선택한 음역 밖에 곡의 음이 있습니다: {outsideSongNotes.map((midi) => midiLabel(midi)).join(', ')}.
            음역을 넓히면 그 건반도 보정할 수 있습니다.
          </p>
        )}

        <div className="calibration-progress">
          측정 {progress.measured} / {progress.total}
          <div className="progress-bar">
            <div
              className="progress-fill"
              style={{ width: `${progress.total === 0 ? 0 : (progress.measured / progress.total) * 100}%` }}
            />
          </div>
        </div>

        {banner && <p className="calibration-notice">{banner}</p>}
        {micError && <p className="calibration-notice">{micError}</p>}

        <div className="calibration-monitor">
          <PitchMonitor
            frequency={liveHz}
            referenceA4Hz={doc.referenceA4Hz}
            measuredByMidi={measured}
          />
        </div>

        <div className="calibration-toolbar">
          {!micReady && (
            <button type="button" className="btn btn-primary" onClick={() => startMicRef.current?.()}>
              마이크 켜기
            </button>
          )}
          <button
            type="button"
            className="btn calibration-back"
            disabled={!hasDiag}
            onClick={downloadDiagnostic}
          >
            측정 원본
          </button>
        </div>

        <div className="calibration-list" role="list">
          <div className="calibration-row calibration-row-head" aria-hidden="true">
            <span>음이름</span>
            <span>표준 Hz</span>
            <span>측정 Hz</span>
            <span />
          </div>
          {notes.map((midi) => {
            const stored = measured[String(midi)];
            const hasValue = typeof stored === 'number' && Number.isFinite(stored) && stored > 0;
            const peaks = profile?.fingerprints?.[String(midi)];
            const measuring = measuringMidi === midi;
            return (
              <div
                key={midi}
                role="listitem"
                className={`calibration-row${measuring ? ' is-measuring' : ''}${skipped.has(midi) ? ' is-skipped' : ''}`}
              >
                <span className="calibration-note">{midiLabel(midi)}</span>
                <span>{formatHz(midiToFrequency(midi, doc.referenceA4Hz))}</span>
                <span>{hasValue ? formatHz(stored) : skipped.has(midi) ? '건너뜀' : '—'}</span>
                <span className="calibration-actions">
                  {measuring ? (
                    <>
                      <span className="calibration-listening">듣는 중… 건반을 1–2초 누르세요</span>
                      <button type="button" className="btn calibration-back" onClick={cancelMeasure}>
                        취소
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={measuringMidi != null}
                        onClick={() => startMeasure(midi)}
                      >
                        측정
                      </button>
                      <button
                        type="button"
                        className="btn calibration-back"
                        disabled={!hasValue || measuringMidi != null}
                        onClick={() => startMeasure(midi)}
                      >
                        다시 측정
                      </button>
                      <button
                        type="button"
                        className="btn calibration-back"
                        onClick={() => skipNote(midi)}
                      >
                        건너뛰기
                      </button>
                    </>
                  )}
                </span>
                {peaks && peaks.length > 0 && (
                  <span className="calibration-peaks">
                    {peaks.map((item) => Math.round(item.hz)).join(' · ')} Hz
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
