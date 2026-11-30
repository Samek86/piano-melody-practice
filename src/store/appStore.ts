import { create } from 'zustand';
import { Song } from '../types';
import { coerceMicTolerance } from '../modules/game/NoteMatcher';
import { DEFAULT_A4_HZ, firstPlayableNoteIndex, latchDetectedFrequency } from '../utils';

const SETTINGS_KEY = 'piano-practice-settings';

function loadSettings() {
  const mic = coerceMicTolerance();
  const defaults = {
    /** Symmetric fallback. Mic mode uses the same ±100¢ on both sides. */
    toleranceCents: mic.toleranceCents,
    /** Mic: cents below the expected note that still count. Same for every pitch. */
    flatToleranceCents: mic.flatToleranceCents,
    /** Mic: cents above the expected note that still count. Same for every pitch. */
    sharpToleranceCents: mic.sharpToleranceCents,
    sustainWindowMs: 200,
    showNoteNames: true,
    showFingerNumbers: false,
    testMode: false,
    a4Hz: DEFAULT_A4_HZ
  };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<typeof defaults>;
    // Previously saved −80/+50 must not override the ±100¢ window.
    return {
      ...defaults,
      ...parsed,
      ...coerceMicTolerance(),
      testMode: false,
      a4Hz: DEFAULT_A4_HZ
    };
  } catch {
    return defaults;
  }
}

function saveSettings(settings: ReturnType<typeof loadSettings>) {
  try {
    const { testMode: _t, ...rest } = settings;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(rest));
  } catch {
    /* ignore */
  }
}

export type AppState = 'idle' | 'song-selection' | 'requesting-mic' | 'practice' | 'paused' | 'complete' | 'error' | 'calibration';
export type PracticeState = 'waiting' | 'detecting' | 'matching' | 'sustaining' | 'success' | 'wrong-note';

interface AppStore {
  // Global state
  appState: AppState;
  
  // Song related
  currentSong: Song | null;
  currentNoteIndex: number;
  
  // Audio related
  isListening: boolean;
  detectedPitch: number | null;
  detectedClarity: number;
  
  // Practice session
  practiceState: PracticeState;
  sessionStartTime: number | null;
  correctNotes: number;
  incorrectAttempts: number;
  sustainProgress: number; // 0-1
  
  // Error
  error: string | null;
  
  // Settings
  settings: {
    toleranceCents: number;
    /** Mic match: max cents below the expected note. ±100 for every pitch. */
    flatToleranceCents: number;
    /** Mic match: max cents above the expected note. ±100 for every pitch. */
    sharpToleranceCents: number;
    sustainWindowMs: number;
    showNoteNames: boolean;
    showFingerNumbers: boolean;
    testMode: boolean;
    /**
     * Internal reference pitch for A4 in Hz (fixed at 440).
     * Mic tolerance is ±100 cents around the expected note (and its 1/2×, 2×, 3×),
     * for every pitch. A whole step (±200¢, such as C or E against D) stays outside.
     */
    a4Hz: number;
  };
  
  // Actions
  setAppState: (state: AppState) => void;
  selectSong: (song: Song) => void;
  startPractice: () => void;
  pausePractice: () => void;
  resumePractice: () => void;
  exitPractice: () => void;
  
  onPitchDetected: (frequency: number | null, clarity: number) => void;
  onNoteMatched: () => void;
  onWrongNote: () => void;
  advanceToNextNote: () => void;
  skipRests: () => void;
  
  resetSession: () => void;
  setError: (error: string | null) => void;
  updateSettings: (settings: Partial<AppStore['settings']>) => void;
}

export const useAppStore = create<AppStore>((set, get) => ({
  // Initial state
  appState: 'idle',
  currentSong: null,
  currentNoteIndex: 0,
  isListening: false,
  detectedPitch: null,
  detectedClarity: 0,
  practiceState: 'waiting',
  sessionStartTime: null,
  correctNotes: 0,
  incorrectAttempts: 0,
  sustainProgress: 0,
  error: null,
  settings: loadSettings(),
  
  // Actions
  setAppState: (appState) => set({ appState }),
  
  selectSong: (song) => set({
    currentSong: song,
    currentNoteIndex: 0,
    appState: 'requesting-mic',
    settings: { ...get().settings, testMode: false }
  }),
  
  startPractice: () => set({
    appState: 'practice',
    practiceState: 'waiting',
    sessionStartTime: Date.now(),
    correctNotes: 0,
    incorrectAttempts: 0,
    isListening: true,
    sustainProgress: 0,
    detectedPitch: null,
    detectedClarity: 0
  }),
  
  pausePractice: () => set({
    appState: 'paused',
    isListening: false
  }),
  
  resumePractice: () => set({
    appState: 'practice',
    isListening: true
  }),
  
  exitPractice: () => set({
    appState: 'song-selection',
    isListening: false,
    currentSong: null,
    currentNoteIndex: 0,
    sustainProgress: 0,
    detectedPitch: null,
    settings: { ...get().settings, testMode: false }
  }),
  
  onPitchDetected: (frequency, clarity) => {
    const prev = get();
    const valid = frequency != null && Number.isFinite(frequency) && frequency > 0;
    set({
      detectedPitch: latchDetectedFrequency(prev.detectedPitch, frequency),
      detectedClarity: valid ? clarity : prev.detectedClarity,
      practiceState: valid ? 'detecting' : 'waiting'
    });
  },
  
  onNoteMatched: () => {
    const { correctNotes, currentNoteIndex, currentSong } = get();
    
    set({
      practiceState: 'success',
      correctNotes: correctNotes + 1,
      sustainProgress: 1
    });
    
    const nextPlayable = currentSong
      ? firstPlayableNoteIndex(currentSong.notes, currentNoteIndex + 1)
      : -1;

    if (nextPlayable < 0) {
      setTimeout(() => set({ appState: 'complete', isListening: false }), 500);
    } else {
      setTimeout(() => {
        set({
          currentNoteIndex: nextPlayable,
          practiceState: 'waiting',
          sustainProgress: 0
        });
      }, 50);
    }
  },
  
  onWrongNote: () => {
    const { incorrectAttempts } = get();
    set({
      practiceState: 'wrong-note',
      incorrectAttempts: incorrectAttempts + 1
    });
    
    setTimeout(() => set({ practiceState: 'waiting' }), 300);
  },
  
  advanceToNextNote: () => {
    set({
      currentNoteIndex: get().currentNoteIndex + 1,
      practiceState: 'waiting',
      sustainProgress: 0
    });
  },

  skipRests: () => {
    const { currentSong, currentNoteIndex } = get();
    if (!currentSong) return;
    const next = firstPlayableNoteIndex(currentSong.notes, currentNoteIndex);
    if (next === currentNoteIndex) return;
    if (next < 0) {
      set({ appState: 'complete', isListening: false });
      return;
    }
    set({
      currentNoteIndex: next,
      practiceState: 'waiting',
      sustainProgress: 0
    });
  },
  
  resetSession: () => set({
    currentNoteIndex: 0,
    correctNotes: 0,
    incorrectAttempts: 0,
    sessionStartTime: null,
    sustainProgress: 0
  }),
  
  setError: (error) => set({
    error,
    appState: error ? 'error' : 'idle'
  }),
  
  updateSettings: (newSettings) => set((state) => {
    const settings = { ...state.settings, ...newSettings };
    saveSettings(settings);
    return { settings };
  })
}));
