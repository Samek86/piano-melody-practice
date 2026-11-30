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
  token: string,
  fetchImpl: FetchLike = fetch
): Promise<void> {
  let response: Response;
  try {
    response = await fetchImpl(PIANO_PROFILES_API, {
      method: 'PUT',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'X-Piano-Admin-Token': token
      },
      body: JSON.stringify(document)
    });
  } catch {
    throw new ProfileServerError(0);
  }
  if (!response.ok) throw new ProfileServerError(response.status);
}

/** Pull the server copy and merge it into localStorage. Offline leaves local as-is. */
export async function syncPianoProfiles(fetchImpl: FetchLike = fetch): Promise<PianoProfileDocument> {
  const local = loadProfiles();
  const server = await fetchServerProfiles(fetchImpl);
  if (server == null) return local;
  const merged = mergeProfileDocuments(local, server);
  if (JSON.stringify(merged) !== JSON.stringify(local)) saveProfiles(merged);
  return merged;
}
