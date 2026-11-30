import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  createProfile,
  emptyProfileDocument,
  loadProfiles,
  saveProfiles,
  setMeasuredNote
} from './pianoProfiles.ts';
import {
  fetchServerProfiles,
  parseServerProfilePayload,
  putServerProfiles,
  syncPianoProfiles
} from './pianoProfileSync.ts';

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

function localHome(): ReturnType<typeof createProfile> {
  let doc = createProfile(emptyProfileDocument(), '집 피아노', '2026-11-30T01:00:00.000Z');
  doc = setMeasuredNote(doc, doc.activeId!, 60, 261.2, '2026-11-30T01:00:00.000Z');
  return doc;
}

test('parse keeps a profile document and rejects a payload without profiles', () => {
  const doc = localHome();
  assert.equal(parseServerProfilePayload(doc)?.profiles[0].name, '집 피아노');
  assert.equal(parseServerProfilePayload({ songs: {} }), null);
  assert.equal(parseServerProfilePayload(null), null);
});

test('sync writes the newer server profile and keeps local when the server is unreachable', async () => {
  const local = localHome();
  saveProfiles(local);
  const server = {
    ...local,
    updatedAt: '2026-11-30T05:00:00.000Z',
    profiles: [
      {
        ...local.profiles[0],
        updatedAt: '2026-11-30T05:00:00.000Z',
        notes: { '60': 262.4 }
      }
    ]
  };
  const synced = await syncPianoProfiles(async () => Response.json(server));
  assert.equal(synced.document.profiles[0].notes['60'], 262.4);
  assert.equal(synced.uploaded, false);
  assert.equal(loadProfiles().profiles[0].notes['60'], 262.4);

  saveProfiles(local);
  const offline = await syncPianoProfiles(async () => {
    throw new Error('offline');
  });
  assert.equal(offline.document.profiles[0].notes['60'], 261.2);
  assert.equal(offline.uploaded, false);
  assert.equal(loadProfiles().profiles[0].notes['60'], 261.2);
});

test('an empty server document does not wipe local profiles and they are uploaded', async () => {
  const local = localHome();
  saveProfiles(local);
  let putBody = '';
  let putToken: string | null = 'unset';
  const fetchImpl: typeof fetch = async (_input, init) => {
    if ((init?.method ?? 'GET') === 'GET') {
      return Response.json({
        profiles: [],
        activeId: null,
        referenceA4Hz: 445,
        calibratedToleranceCents: 30,
        updatedAt: '2099-01-01T00:00:00.000Z'
      });
    }
    putToken = new Headers(init?.headers).get('X-Piano-Admin-Token');
    putBody = String(init?.body ?? '');
    return Response.json({ ok: true });
  };
  const result = await syncPianoProfiles(fetchImpl);
  assert.equal(result.uploaded, true);
  assert.equal(result.error, null);
  assert.equal(result.document.profiles[0].notes['60'], 261.2);
  assert.equal(loadProfiles().profiles[0].notes['60'], 261.2);
  assert.equal(putToken, null);
  assert.match(putBody, /집 피아노/);
});

test('PUT does not send an admin token and GET reads the public document', async () => {
  const doc = localHome();
  let auth: string | null = 'unset';
  let method = '';
  const fetchImpl: typeof fetch = async (_input, init) => {
    method = init?.method ?? 'GET';
    auth = new Headers(init?.headers).get('X-Piano-Admin-Token');
    return Response.json({ ok: true });
  };
  await putServerProfiles(doc, fetchImpl);
  assert.equal(method, 'PUT');
  assert.equal(auth, null);

  const fetched = await fetchServerProfiles(async () => Response.json(doc));
  assert.equal(fetched?.profiles[0].notes['60'], 261.2);
});
