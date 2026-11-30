import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { midiToFrequency } from '../../utils.ts';
import {
  createProfile,
  deleteProfile,
  emptyProfileDocument,
  exportProfileFile,
  importProfileJson,
  loadProfiles,
  mergeProfileDocuments,
  renameProfile,
  saveProfiles,
  selectProfile,
  setCalibratedTolerance,
  setMeasuredNote,
  setProfileRange,
  setReferenceA4
} from './pianoProfiles.ts';

beforeEach(() => {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: {
      getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      }
    }
  });
});

afterEach(() => {
  // leave a fresh map for the next file's tests that install their own storage
});

test('a new profile defaults to F3–C6 and keeps a measurement an octave off', () => {
  const now = '2026-11-30T00:00:00.000Z';
  let doc = createProfile(emptyProfileDocument(), '미니', now);
  assert.equal(doc.profiles[0].lowMidi, 53);
  assert.equal(doc.profiles[0].highMidi, 84);
  doc = setMeasuredNote(doc, doc.activeId!, 62, 3500, now);
  doc = setMeasuredNote(doc, doc.activeId!, 53, 80, now);
  doc = setProfileRange(doc, doc.activeId!, 60, 72, now);
  assert.equal(doc.profiles[0].lowMidi, 60);
  assert.equal(doc.profiles[0].highMidi, 72);
  assert.equal(doc.profiles[0].notes['62'], 3500);
  assert.equal(doc.profiles[0].notes['53'], 80);
  saveProfiles(doc);
  const loaded = loadProfiles();
  assert.equal(loaded.profiles[0].lowMidi, 60);
  assert.equal(loaded.profiles[0].notes['62'], 3500);

  const legacy = {
    updatedAt: now,
    activeId: 'home',
    referenceA4Hz: 445,
    calibratedToleranceCents: 30,
    profiles: [{ id: 'home', name: '이전', updatedAt: now, notes: { '62': 900 } }]
  };
  saveProfiles(legacy as unknown as typeof doc);
  const upgraded = loadProfiles();
  assert.equal(upgraded.profiles[0].lowMidi, 53);
  assert.equal(upgraded.profiles[0].highMidi, 84);
  assert.equal(upgraded.profiles[0].notes['62'], 900);
});

test('empty document uses A4 = 445 Hz and a ±30 cent calibrated window', () => {
  const doc = emptyProfileDocument();
  assert.equal(doc.referenceA4Hz, 445);
  assert.equal(doc.calibratedToleranceCents, 30);
  assert.equal(doc.profiles.length, 0);
});

test('saves and reloads a profile even when a note was measured on another pitch', () => {
  const now = '2026-11-30T00:00:00.000Z';
  let doc = createProfile(emptyProfileDocument(), '  집 피아노  ', now);
  const id = doc.activeId;
  assert.ok(id);
  assert.equal(doc.profiles[0].name, '집 피아노');
  const harmonic = midiToFrequency(69, 445);
  doc = setMeasuredNote(doc, id!, 62, harmonic, now);
  doc = setReferenceA4(doc, 445, now);
  doc = setCalibratedTolerance(doc, 80, now);
  assert.equal(doc.calibratedToleranceCents, 50);
  doc = setCalibratedTolerance(doc, 15, now);
  assert.equal(doc.calibratedToleranceCents, 20);
  doc = setCalibratedTolerance(doc, 30, now);
  saveProfiles(doc);

  const loaded = loadProfiles();
  assert.equal(loaded.activeId, id);
  assert.equal(loaded.profiles[0].name, '집 피아노');
  assert.equal(loaded.profiles[0].notes['62'], harmonic);
  assert.equal(loaded.referenceA4Hz, 445);
  assert.equal(loaded.calibratedToleranceCents, 30);
  assert.notEqual(loaded.profiles[0].notes['62'], midiToFrequency(62, 445));
});

test('select, rename, and delete profiles', () => {
  const now = '2026-11-30T00:00:00.000Z';
  let doc = createProfile(emptyProfileDocument(), '집 피아노', now);
  const home = doc.activeId!;
  doc = createProfile(doc, '학원', now);
  const school = doc.activeId!;
  doc = selectProfile(doc, home, now);
  assert.equal(doc.activeId, home);
  doc = renameProfile(doc, school, '연습실', now);
  assert.equal(doc.profiles.find((profile) => profile.id === school)?.name, '연습실');
  doc = deleteProfile(doc, home, now);
  assert.equal(doc.profiles.length, 1);
  assert.equal(doc.activeId, school);
  saveProfiles(doc);
  assert.equal(loadProfiles().profiles.length, 1);
});

test('export and import round-trip a profile JSON file', () => {
  const now = '2026-11-30T00:00:00.000Z';
  let doc = createProfile(emptyProfileDocument(), '집 피아노', now);
  const id = doc.activeId!;
  doc = setMeasuredNote(doc, id, 60, 130.8, now);
  const file = exportProfileFile(doc, id, now);
  assert.ok(file);
  assert.equal(file.kind, 'piano-profile');
  const imported = importProfileJson(JSON.stringify(file), emptyProfileDocument(), now);
  assert.ok(imported);
  assert.equal(imported.activeId, id);
  assert.equal(imported.profiles[0].notes['60'], 130.8);
  assert.equal(imported.profiles[0].name, '집 피아노');
  assert.equal(importProfileJson('{', doc, now), null);
  assert.equal(importProfileJson('{"name":"없음"}', doc, now), null);
});

test('merge keeps the newer profile and does not let an empty older server wipe local', () => {
  let local = createProfile(emptyProfileDocument(), '집', '2026-11-30T02:00:00.000Z');
  local = setMeasuredNote(local, local.activeId!, 62, 440, '2026-11-30T02:00:00.000Z');
  local = {
    ...local,
    updatedAt: '2026-11-30T02:00:00.000Z',
    activeId: 'home',
    profiles: [{ ...local.profiles[0], id: 'home', updatedAt: '2026-11-30T02:00:00.000Z' }]
  };
  const olderEmpty = {
    ...emptyProfileDocument(),
    updatedAt: '2026-11-30T01:00:00.000Z'
  };
  const kept = mergeProfileDocuments(local, olderEmpty);
  assert.equal(kept.profiles.length, 1);
  assert.equal(kept.profiles[0].notes['62'], 440);

  const newerEmpty = {
    ...emptyProfileDocument(),
    updatedAt: '2026-12-01T00:00:00.000Z'
  };
  const stillLocal = mergeProfileDocuments(local, newerEmpty);
  assert.equal(stillLocal.profiles.length, 1);
  assert.equal(stillLocal.profiles[0].notes['62'], 440);

  const newerServer = {
    ...local,
    updatedAt: '2026-11-30T03:00:00.000Z',
    referenceA4Hz: 446,
    profiles: [
      {
        ...local.profiles[0],
        updatedAt: '2026-11-30T03:00:00.000Z',
        notes: { '62': 441 }
      }
    ]
  };
  const merged = mergeProfileDocuments(local, newerServer);
  assert.equal(merged.profiles[0].notes['62'], 441);
  assert.equal(merged.referenceA4Hz, 446);
});
