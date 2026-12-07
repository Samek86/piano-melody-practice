import {
  clampCalibratedTolerance,
  clampReferenceA4,
  clampSelectableMidi,
  DEFAULT_CALIBRATED_TOLERANCE_CENTS,
  DEFAULT_RANGE_HIGH_MIDI,
  DEFAULT_RANGE_LOW_MIDI,
  DEFAULT_REFERENCE_A4_HZ
} from './pitchCalibration.ts';
import type { SpectralPeak } from './fingerprint.ts';

const STORAGE_KEY = 'piano-practice-piano-profiles';
const ID_OK = /^[A-Za-z0-9_-]{1,80}$/;

export interface PianoProfile {
  id: string;
  name: string;
  updatedAt: string;
  /** Lowest key on this piano, MIDI. Default F3. */
  lowMidi: number;
  /** Highest key on this piano, MIDI. Default C6. */
  highMidi: number;
  /** MIDI note as a decimal string → measured Hz. May sit far from that note's standard pitch. */
  notes: Record<string, number>;
  /** Recurring partials for a key. Absent on profiles measured before fingerprints. */
  fingerprints: Record<string, SpectralPeak[]>;
  /** Inclusive body-resonance band. Null when the profile does not set one. */
  resonanceLowHz: number | null;
  resonanceHighHz: number | null;
}

export interface PianoProfileDocument {
  updatedAt: string;
  activeId: string | null;
  referenceA4Hz: number;
  calibratedToleranceCents: number;
  profiles: PianoProfile[];
}

type Listener = () => void;
const listeners = new Set<Listener>();
let version = 0;

export function subscribePianoProfiles(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getPianoProfileVersion(): number {
  return version;
}

function emit(): void {
  version += 1;
  listeners.forEach((listener) => listener());
}

export function emptyProfileDocument(): PianoProfileDocument {
  return {
    updatedAt: '',
    activeId: null,
    referenceA4Hz: DEFAULT_REFERENCE_A4_HZ,
    calibratedToleranceCents: DEFAULT_CALIBRATED_TOLERANCE_CENTS,
    profiles: []
  };
}

export function newProfileId(now = Date.now()): string {
  const rand = Math.floor(Math.random() * 36 ** 4).toString(36);
  return `p${now.toString(36)}${rand}`;
}

function cleanName(name: string): string {
  return name.trim().slice(0, 80);
}

function cleanNotes(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const notes: Record<string, number> = {};
  for (const [key, hz] of Object.entries(value as Record<string, unknown>)) {
    if (!/^\d+$/.test(key)) continue;
    const midi = Number(key);
    if (!Number.isInteger(midi) || midi < 0 || midi > 127 || String(midi) !== key) continue;
    if (typeof hz !== 'number' || !Number.isFinite(hz) || hz < 1 || hz > 20000) continue;
    notes[key] = hz;
  }
  return notes;
}

function cleanPeaks(value: unknown): SpectralPeak[] | null {
  if (!Array.isArray(value) || value.length < 2 || value.length > 8) return null;
  const peaks: SpectralPeak[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return null;
    const hz = (entry as { hz?: unknown }).hz;
    const strength = (entry as { strength?: unknown }).strength;
    if (typeof hz !== 'number' || !Number.isFinite(hz) || hz < 1 || hz > 20000) return null;
    if (typeof strength !== 'number' || !Number.isFinite(strength) || strength < 0 || strength > 1) {
      return null;
    }
    peaks.push({ hz, strength });
  }
  return peaks;
}

function cleanFingerprints(value: unknown): Record<string, SpectralPeak[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const fingerprints: Record<string, SpectralPeak[]> = {};
  for (const [key, peaks] of Object.entries(value as Record<string, unknown>)) {
    if (!/^\d+$/.test(key)) continue;
    const midi = Number(key);
    if (!Number.isInteger(midi) || midi < 0 || midi > 127 || String(midi) !== key) continue;
    const cleaned = cleanPeaks(peaks);
    if (cleaned) fingerprints[key] = cleaned;
  }
  return fingerprints;
}

function cleanResonanceBand(value: Partial<PianoProfile>): { low: number | null; high: number | null } {
  const low = value.resonanceLowHz;
  const high = value.resonanceHighHz;
  if (typeof low !== 'number' || typeof high !== 'number') return { low: null, high: null };
  if (!Number.isFinite(low) || !Number.isFinite(high)) return { low: null, high: null };
  if (low < 40 || high > 2000 || high - low < 10) return { low: null, high: null };
  return { low, high };
}

function cleanProfile(value: unknown): PianoProfile | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<PianoProfile>;
  if (typeof raw.id !== 'string' || !ID_OK.test(raw.id)) return null;
  if (typeof raw.name !== 'string' || !cleanName(raw.name)) return null;
  let lowMidi = clampSelectableMidi(
    typeof raw.lowMidi === 'number' ? raw.lowMidi : undefined,
    DEFAULT_RANGE_LOW_MIDI
  );
  let highMidi = clampSelectableMidi(
    typeof raw.highMidi === 'number' ? raw.highMidi : undefined,
    DEFAULT_RANGE_HIGH_MIDI
  );
  if (lowMidi > highMidi) {
    const swap = lowMidi;
    lowMidi = highMidi;
    highMidi = swap;
  }
  return {
    id: raw.id,
    name: cleanName(raw.name),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    lowMidi,
    highMidi,
    notes: cleanNotes(raw.notes),
    fingerprints: cleanFingerprints(raw.fingerprints),
    resonanceLowHz: cleanResonanceBand(raw).low,
    resonanceHighHz: cleanResonanceBand(raw).high
  };
}

/** Always returns a usable document. Invalid entries are dropped, never thrown. */
export function sanitizeProfileDocument(value: unknown): PianoProfileDocument {
  const empty = emptyProfileDocument();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return empty;
  const raw = value as Partial<PianoProfileDocument>;
  const profiles: PianoProfile[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.profiles)) {
    for (const entry of raw.profiles) {
      const profile = cleanProfile(entry);
      if (!profile || seen.has(profile.id)) continue;
      seen.add(profile.id);
      profiles.push(profile);
    }
  }
  let activeId = typeof raw.activeId === 'string' ? raw.activeId : null;
  if (activeId && !seen.has(activeId)) activeId = profiles[0]?.id ?? null;
  return {
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    activeId,
    referenceA4Hz: clampReferenceA4(
      typeof raw.referenceA4Hz === 'number' ? raw.referenceA4Hz : undefined
    ),
    calibratedToleranceCents: clampCalibratedTolerance(
      typeof raw.calibratedToleranceCents === 'number' ? raw.calibratedToleranceCents : undefined
    ),
    profiles
  };
}

export function loadProfiles(): PianoProfileDocument {
  try {
    if (typeof localStorage === 'undefined') return emptyProfileDocument();
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyProfileDocument();
    return sanitizeProfileDocument(JSON.parse(raw) as unknown);
  } catch {
    return emptyProfileDocument();
  }
}

export function saveProfiles(document: PianoProfileDocument): void {
  const clean = sanitizeProfileDocument(document);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    /* quota / private mode */
  }
  emit();
}

export function activeProfile(document: PianoProfileDocument): PianoProfile | null {
  return document.profiles.find((profile) => profile.id === document.activeId) ?? null;
}

export function measuredHzByMidi(document: PianoProfileDocument): Map<number, number> {
  const map = new Map<number, number>();
  const profile = activeProfile(document);
  if (!profile) return map;
  for (const [key, hz] of Object.entries(profile.notes)) {
    const midi = Number(key);
    if (Number.isInteger(midi) && Number.isFinite(hz) && hz > 0) map.set(midi, hz);
  }
  return map;
}

export function fingerprintsByMidi(document: PianoProfileDocument): Map<number, SpectralPeak[]> {
  const map = new Map<number, SpectralPeak[]>();
  const profile = activeProfile(document);
  if (!profile) return map;
  for (const [key, peaks] of Object.entries(profile.fingerprints)) {
    const midi = Number(key);
    if (Number.isInteger(midi) && peaks.length >= 2) map.set(midi, peaks);
  }
  return map;
}

function touch(document: PianoProfileDocument, now: string): PianoProfileDocument {
  return { ...document, updatedAt: now };
}

export function createProfile(
  document: PianoProfileDocument,
  name: string,
  now = new Date().toISOString()
): PianoProfileDocument {
  const label = cleanName(name) || '내 피아노';
  const profile: PianoProfile = {
    id: newProfileId(),
    name: label,
    updatedAt: now,
    lowMidi: DEFAULT_RANGE_LOW_MIDI,
    highMidi: DEFAULT_RANGE_HIGH_MIDI,
    notes: {},
    fingerprints: {},
    resonanceLowHz: null,
    resonanceHighHz: null
  };
  return touch(
    {
      ...document,
      activeId: profile.id,
      profiles: [...document.profiles, profile]
    },
    now
  );
}

export function renameProfile(
  document: PianoProfileDocument,
  profileId: string,
  name: string,
  now = new Date().toISOString()
): PianoProfileDocument {
  const label = cleanName(name);
  if (!label) return document;
  return touch(
    {
      ...document,
      profiles: document.profiles.map((profile) =>
        profile.id === profileId ? { ...profile, name: label, updatedAt: now } : profile
      )
    },
    now
  );
}

export function deleteProfile(
  document: PianoProfileDocument,
  profileId: string,
  now = new Date().toISOString()
): PianoProfileDocument {
  const profiles = document.profiles.filter((profile) => profile.id !== profileId);
  const activeId =
    document.activeId === profileId ? profiles[0]?.id ?? null : document.activeId;
  return touch({ ...document, profiles, activeId }, now);
}

/** Inclusive keyboard span for this profile. An inverted pair is swapped. */
export function setProfileRange(
  document: PianoProfileDocument,
  profileId: string,
  lowMidi: number,
  highMidi: number,
  now = new Date().toISOString()
): PianoProfileDocument {
  let low = clampSelectableMidi(lowMidi, DEFAULT_RANGE_LOW_MIDI);
  let high = clampSelectableMidi(highMidi, DEFAULT_RANGE_HIGH_MIDI);
  if (low > high) {
    const swap = low;
    low = high;
    high = swap;
  }
  let found = false;
  const profiles = document.profiles.map((profile) => {
    if (profile.id !== profileId) return profile;
    found = true;
    return { ...profile, lowMidi: low, highMidi: high, updatedAt: now };
  });
  if (!found) return document;
  return touch({ ...document, profiles }, now);
}

/** Set or clear the body-resonance band. Both ends are required; otherwise the band is cleared. */
export function setResonanceBand(
  document: PianoProfileDocument,
  profileId: string,
  lowHz: number | null,
  highHz: number | null,
  now = new Date().toISOString()
): PianoProfileDocument {
  const band = cleanResonanceBand({ resonanceLowHz: lowHz, resonanceHighHz: highHz });
  let found = false;
  const profiles = document.profiles.map((profile) => {
    if (profile.id !== profileId) return profile;
    found = true;
    return {
      ...profile,
      resonanceLowHz: band.low,
      resonanceHighHz: band.high,
      updatedAt: now
    };
  });
  if (!found) return document;
  return touch({ ...document, profiles }, now);
}

export function selectProfile(
  document: PianoProfileDocument,
  profileId: string,
  now = new Date().toISOString()
): PianoProfileDocument {
  if (!document.profiles.some((profile) => profile.id === profileId)) return document;
  return touch({ ...document, activeId: profileId }, now);
}

/**
 * Store `hz` as this MIDI note's measurement.
 * Distance from the expected pitch is irrelevant: a harmonic or a completely
 * different note is still saved. Invalid numbers (NaN, ≤ 0) are not a measurement.
 */
export function setMeasuredNote(
  document: PianoProfileDocument,
  profileId: string,
  midi: number,
  hz: number,
  now = new Date().toISOString(),
  peaks?: SpectralPeak[]
): PianoProfileDocument {
  if (!Number.isInteger(midi) || midi < 0 || midi > 127) return document;
  if (!Number.isFinite(hz) || hz < 1 || hz > 20000) return document;
  const storedPeaks = cleanPeaks(peaks) ?? undefined;
  let found = false;
  const profiles = document.profiles.map((profile) => {
    if (profile.id !== profileId) return profile;
    found = true;
    const fingerprints = { ...profile.fingerprints };
    if (storedPeaks) fingerprints[String(midi)] = storedPeaks;
    else delete fingerprints[String(midi)];
    return {
      ...profile,
      updatedAt: now,
      notes: { ...profile.notes, [String(midi)]: hz },
      fingerprints
    };
  });
  if (!found) return document;
  return touch({ ...document, profiles }, now);
}

export function setReferenceA4(
  document: PianoProfileDocument,
  hz: number,
  now = new Date().toISOString()
): PianoProfileDocument {
  return touch({ ...document, referenceA4Hz: clampReferenceA4(hz) }, now);
}

export function setCalibratedTolerance(
  document: PianoProfileDocument,
  cents: number,
  now = new Date().toISOString()
): PianoProfileDocument {
  return touch(
    { ...document, calibratedToleranceCents: clampCalibratedTolerance(cents) },
    now
  );
}

export interface ProfileExportFile {
  kind: 'piano-profile';
  exportedAt: string;
  referenceA4Hz: number;
  calibratedToleranceCents: number;
  profile: PianoProfile;
}

export function exportProfileFile(
  document: PianoProfileDocument,
  profileId: string,
  exportedAt = new Date().toISOString()
): ProfileExportFile | null {
  const profile = document.profiles.find((item) => item.id === profileId);
  if (!profile) return null;
  return {
    kind: 'piano-profile',
    exportedAt,
    referenceA4Hz: document.referenceA4Hz,
    calibratedToleranceCents: document.calibratedToleranceCents,
    profile
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Import one profile file or a whole document.
 * Returns null when the JSON is not a profile (the caller shows an error and keeps the current set).
 * A profile whose notes sit on unexpected pitches is accepted in full.
 */
export function importProfileJson(
  text: string,
  current: PianoProfileDocument,
  now = new Date().toISOString()
): PianoProfileDocument | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;

  if (Array.isArray(parsed.profiles)) {
    const incoming = sanitizeProfileDocument(parsed);
    if (incoming.profiles.length === 0 && parsed.profiles.length > 0) return null;
    return mergeProfileDocuments(current, { ...incoming, updatedAt: now });
  }

  const wrapped = isRecord(parsed.profile) ? parsed.profile : parsed;
  const profile = cleanProfile(wrapped);
  if (!profile) return null;
  const stamped: PianoProfile = { ...profile, updatedAt: now };
  const base: PianoProfileDocument = {
    ...current,
    referenceA4Hz:
      typeof parsed.referenceA4Hz === 'number'
        ? clampReferenceA4(parsed.referenceA4Hz)
        : current.referenceA4Hz,
    calibratedToleranceCents:
      typeof parsed.calibratedToleranceCents === 'number'
        ? clampCalibratedTolerance(parsed.calibratedToleranceCents)
        : current.calibratedToleranceCents
  };
  const others = base.profiles.filter((item) => item.id !== stamped.id);
  return touch(
    {
      ...base,
      activeId: stamped.id,
      profiles: [...others, stamped]
    },
    now
  );
}

/**
 * Per-id, the newer `updatedAt` wins.
 * An empty server file never replaces local profiles. Settings follow the newer document.
 */
export function mergeProfileDocuments(
  local: PianoProfileDocument,
  server: PianoProfileDocument | null
): PianoProfileDocument {
  if (server == null) return local;
  if (server.profiles.length === 0 && local.profiles.length > 0) {
    return local;
  }
  const byId = new Map<string, PianoProfile>();
  for (const profile of server.profiles) byId.set(profile.id, profile);
  for (const profile of local.profiles) {
    const other = byId.get(profile.id);
    if (!other || profile.updatedAt > other.updatedAt) byId.set(profile.id, profile);
  }
  const profiles = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  const preferLocal = local.updatedAt > server.updatedAt;
  const settings = preferLocal ? local : server;
  let activeId = settings.activeId;
  if (activeId && !profiles.some((profile) => profile.id === activeId)) {
    activeId = profiles[0]?.id ?? null;
  }
  return sanitizeProfileDocument({ ...settings, profiles, activeId });
}
