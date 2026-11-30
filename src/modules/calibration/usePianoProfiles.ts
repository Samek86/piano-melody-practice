import { useMemo, useSyncExternalStore } from 'react';
import {
  getPianoProfileVersion,
  loadProfiles,
  subscribePianoProfiles,
  type PianoProfileDocument
} from './pianoProfiles.ts';

export function usePianoProfileDocument(): PianoProfileDocument {
  const version = useSyncExternalStore(
    subscribePianoProfiles,
    getPianoProfileVersion,
    getPianoProfileVersion
  );
  return useMemo(() => loadProfiles(), [version]);
}
