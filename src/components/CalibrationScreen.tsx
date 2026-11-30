import React from 'react';
import { AudioCapture } from '../modules/audio/AudioCapture';
import { PitchDetector } from '../modules/audio/PitchDetector';
import { bootstrapAudioCapture, takeBootstrappedAudioCapture } from '../modules/audio/audioSession';
import {
  CAPTURE_MAX_HZ,
  CAPTURE_MIN_HZ,
  chromaticRange,
  captureOutcome,
  collisionWarningText,
  DEFAULT_RANGE_HIGH_MIDI,
  DEFAULT_RANGE_LOW_MIDI,
  findCloseMeasurements,
  formatHz,
  measurementProgress,
  measurementWarning,
  pushCaptureSample,
  SELECTABLE_RANGE_HIGH_MIDI,
  SELECTABLE_RANGE_LOW_MIDI,
  songNotesOutsideRange,
  stableMedianHz,
  startCapture,
  type CaptureSession
} from '../modules/calibration/pitchCalibration';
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
  type PianoProfileDocument
} from '../modules/calibration/pianoProfiles';
import { ProfileServerError, putServerProfiles, syncPianoProfiles } from '../modules/calibration/pianoProfileSync';
import { usePianoProfileDocument } from '../modules/calibration/usePianoProfiles';
import { clearAdminToken, ensureAdminToken, readAdminToken } from '../modules/editor/songServerSync';
import { useSongCatalog } from '../modules/editor/songOverrides';
import { midiToFrequency, resolveMicFrequency, YIN_HOLDOVER_MS } from '../utils';
import { midiLabel, PitchMonitor } from './PitchMonitor';

function profileErrorMessage(error: unknown): string {
  if (error instanceof ProfileServerError && error.status === 503) {
    return '서버에 관리자 토큰 파일이 아직 없습니다.';
  }
  if (error instanceof ProfileServerError && error.status === 401) {
    return '관리자 토큰이 맞지 않습니다.';
  }
  return '서버에 저장하지 못했습니다. 연결을 확인한 뒤 다시 저장해 주세요.';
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
  const finishRef = React.useRef<(midi: number, hz: number | null) => void>(() => {});
  const startMicRef = React.useRef<(() => void) | null>(null);
  const remoteTimer = React.useRef<number | null>(null);

  React.useEffect(() => {
    setA4Draft(String(doc.referenceA4Hz));
  }, [doc.referenceA4Hz]);

  React.useEffect(() => {
    void syncPianoProfiles();
    return () => {
      if (remoteTimer.current != null) window.clearTimeout(remoteTimer.current);
    };
  }, []);

  const pushRemote = React.useCallback(async (promptForToken: boolean) => {
    let token = readAdminToken();
    if (!token && promptForToken) {
      token = ensureAdminToken((message) => window.prompt(message)) ?? '';
    }
    if (!token) {
      setSyncText('이 기기에만 저장됨');
      return;
    }
    try {
      await putServerProfiles(loadProfiles(), token);
      setSyncText('서버에 저장됨');
    } catch (error) {
      if (error instanceof ProfileServerError && error.status === 401) clearAdminToken();
      setSyncText(profileErrorMessage(error));
    }
  }, []);

  const commit = React.useCallback(
    (next: PianoProfileDocument, remote: 'now' | 'soon' = 'now') => {
      saveProfiles(next);
      if (remote === 'soon') {
        if (remoteTimer.current != null) window.clearTimeout(remoteTimer.current);
        remoteTimer.current = window.setTimeout(() => {
          void pushRemote(false);
        }, 400);
        return;
      }
      void pushRemote(false);
    },
    [pushRemote]
  );

  finishRef.current = (midi, hz) => {
    setMeasuringMidi(null);
    sessionRef.current = null;
    if (hz == null) {
      setBanner('소리를 감지하지 못했습니다. 건반을 1–2초 누르고 다시 측정해 주세요.');
      return;
    }
    const latest = loadProfiles();
    if (!latest.activeId) return;
    const next = setMeasuredNote(latest, latest.activeId, midi, hz);
    commit(next);
    setBanner(measurementWarning(midi, hz, next.referenceA4Hz));
  };

  React.useEffect(() => {
    let cancelled = false;
    let raf = 0;
    let generation = 0;
    let capture: AudioCapture | null = null;
    let detector: PitchDetector | null = null;
    let lastYin: { freq: number; at: number } | null = null;
    let lastUi = 0;

    const loop = (gen: number) => {
      if (cancelled || gen !== generation || !capture || !detector) return;
      if (capture.state === 'suspended') {
        void capture.resume();
        raf = requestAnimationFrame(() => loop(gen));
        return;
      }
      try {
        const buffer = capture.getAudioBuffer();
        const yinResult = buffer ? detector.detect(buffer) : null;
        const spectrum = capture.getSpectrumPeak({
          minHz: CAPTURE_MIN_HZ,
          maxHz: CAPTURE_MAX_HZ,
          foldHarmonics: false,
          requireLowProminence: false
        });
        const yinFreq = yinResult?.frequency ?? null;
        const now = Date.now();
        if (yinFreq != null) lastYin = { freq: yinFreq, at: now };
        const recentYin =
          yinFreq == null && lastYin && now - lastYin.at <= YIN_HOLDOVER_MS ? lastYin.freq : null;
        const hz = resolveMicFrequency(yinFreq, spectrum.frequency, recentYin).frequency;
        if (now - lastUi > 50) {
          lastUi = now;
          setLiveHz(hz);
        }
        const session = sessionRef.current;
        if (session) {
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
      detector = new PitchDetector({
        sampleRate: capture.getSampleRate(),
        threshold: 0.2,
        analysisInterval: 40,
        noiseGate: -68,
        minFrequency: CAPTURE_MIN_HZ,
        maxFrequency: CAPTURE_MAX_HZ,
        minReliableHz: CAPTURE_MIN_HZ,
        skipLowFrequencyGate: true
      });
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
    sessionRef.current = startCapture(midi, Date.now());
  };

  const cancelMeasure = () => {
    sessionRef.current = null;
    setMeasuringMidi(null);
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
  const collisions = findCloseMeasurements(measured);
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
          미니 피아노 파3–도6입니다. 측정값은 그 건반의 기준으로 저장되며, 마이크가 다른
          음이나 다른 옥타브처럼 들어도 버리지 않습니다. 보정된 음은 측정 주파수 ±
          {doc.calibratedToleranceCents}센트(배음 1/2·2·3배 포함) 안에서 맞다고 봅니다.
          아직 측정하지 않은 음은 표준 음고 ±100센트를 사용합니다.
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
          <label className="calibration-field calibration-field-grow">
            보정된 음 허용 오차 ±{doc.calibratedToleranceCents}센트 (20–50)
            <input
              type="range"
              min={20}
              max={50}
              step={1}
              value={doc.calibratedToleranceCents}
              onChange={(event) => {
                commit(setCalibratedTolerance(loadProfiles(), Number(event.target.value)), 'soon');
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
          <button type="button" className="btn btn-secondary" onClick={() => void pushRemote(true)}>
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

        {banner && <p className="calibration-warning">{banner}</p>}
        {collisions.map((pair) => (
          <p key={`${pair.midiA}-${pair.midiB}`} className="calibration-warning">
            {collisionWarningText(pair)}
          </p>
        ))}
        {micError && <p className="calibration-warning">{micError}</p>}

        <div className="calibration-monitor">
          <PitchMonitor
            frequency={liveHz}
            referenceA4Hz={doc.referenceA4Hz}
            measuredByMidi={measured}
          />
        </div>

        {!micReady && (
          <button type="button" className="btn btn-primary" onClick={() => startMicRef.current?.()}>
            마이크 켜기
          </button>
        )}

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
            const warning = hasValue ? measurementWarning(midi, stored, doc.referenceA4Hz) : null;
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
                {warning && <p className="calibration-row-warning">{warning}</p>}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
