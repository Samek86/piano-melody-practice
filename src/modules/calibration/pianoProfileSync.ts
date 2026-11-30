import {
  loadProfiles,
  mergeProfileDocuments,
  saveProfiles,
  sanitizeProfileDocument,
  type PianoProfileDocument
} from './pianoProfiles.ts';

export const PIANO_PROFILES_API = '/api/piano-profiles';

export class ProfileServerError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`piano-profiles-${status}`);
    this.name = 'ProfileServerError';
    this.status = status;
  }
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function parseServerProfilePayload(payload: unknown): PianoProfileDocument | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (!Array.isArray((payload as { profiles?: unknown }).profiles)) return null;
  return sanitizeProfileDocument(payload);
}

export async function fetchServerProfiles(
  fetchImpl: FetchLike = fetch
): Promise<PianoProfileDocument | null> {
  try {
    const response = await fetchImpl(PIANO_PROFILES_API, { cache: 'no-store' });
    if (!response.ok) return null;
    return parseServerProfilePayload(await response.json());
  } catch {
    return null;
  }
}

export async function putServerProfiles(
  document: PianoProfileDocument,
  fetchImpl: FetchLike = fetch
): Promise<void> {
  let response: Response;
  try {
    response = await fetchImpl(PIANO_PROFILES_API, {
      method: 'PUT',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(document)
    });
  } catch {
    throw new ProfileServerError(0);
  }
  if (!response.ok) throw new ProfileServerError(response.status);
}

export interface ProfileSyncResult {
  document: PianoProfileDocument;
  /** True when this browser's copy was sent because the server lacked it. */
  uploaded: boolean;
  error: string | null;
}

/**
 * Merge the server copy into localStorage. An empty server document never
 * replaces profiles already on this browser; those are uploaded instead.
 * Offline leaves local as-is.
 */
export async function syncPianoProfiles(fetchImpl: FetchLike = fetch): Promise<ProfileSyncResult> {
  const local = loadProfiles();
  const server = await fetchServerProfiles(fetchImpl);
  if (server == null) return { document: local, uploaded: false, error: null };
  const merged = mergeProfileDocuments(local, server);
  if (JSON.stringify(merged) !== JSON.stringify(local)) saveProfiles(merged);
  const shouldUpload =
    (server.profiles.length === 0 && merged.profiles.length > 0) ||
    JSON.stringify(sanitizeProfileDocument(merged)) !== JSON.stringify(sanitizeProfileDocument(server));
  if (!shouldUpload) return { document: merged, uploaded: false, error: null };
  try {
    await putServerProfiles(merged, fetchImpl);
    return { document: merged, uploaded: true, error: null };
  } catch {
    return { document: merged, uploaded: false, error: 'upload-failed' };
  }
}
