import { createContext, useContext } from 'react';
import type { MixerEngine, MixerStateSnapshot } from '../engine/mixer';
import type { CutOverridesMap, LibraryData, Track } from '../lib/library';
import type { BuiltSet } from '../lib/setBuilder';
import type { AppSettings, SavedSet, SoundPad, WizardChoices } from '../lib/storage';

export type RoutePath = '#/' | '#/set' | '#/live' | '#/transitions' | '#/library';
export type AuthStatus = 'checking' | 'authenticated' | 'unauthenticated' | 'not_required';

export interface AppState {
  route: RoutePath;
  authStatus: AuthStatus;
  loginError: string | null;
  library: LibraryData | null;
  libraryLoading: boolean;
  libraryError: string | null;
  overrides: CutOverridesMap;
  badIds: string[];
  pads: SoundPad[];
  settings: AppSettings;
  wizardChoices: WizardChoices;
  savedSets: SavedSet[];
  currentSet: BuiltSet | null;
  cueEditorTrackId: string | null;
  mixerSnapshot: MixerStateSnapshot;
}

export interface AppContextValue {
  state: AppState;
  mixer: MixerEngine;
  navigate: (route: RoutePath) => void;
  login: (password: string) => Promise<boolean>;
  logout: () => Promise<void>;
  loadLibraryFromFile: (file: File) => Promise<void>;
  updateWizardChoices: (choices: WizardChoices) => void;
  updateSettings: (partial: Partial<AppSettings>) => void;
  generateSetFromWizard: (seed?: number) => void;
  buildQuickTestSet: (tracks: Track[]) => void;
  rebuildCurrentSet: () => void;
  swapSetTrack: (trackIndexInTracks: number) => void;
  removeSetItem: (itemIndex: number) => void;
  moveSetItem: (fromIndex: number, toIndex: number) => void;
  changeSetTransitionPad: (itemIndex: number, padId: string) => void;
  insertTransitionInSet: (afterItemIndex: number, padId: string) => void;
  saveCurrentSet: (name: string) => void;
  loadSavedSet: (saved: SavedSet) => void;
  renameSavedSet: (id: string, newName: string) => void;
  deleteSavedSet: (id: string) => void;
  startLiveSet: () => void;
  endSetAndReset: () => void;
  openCueEditor: (trackId: string | null) => void;
  saveCutOverride: (trackId: string, cutIn: number, cutOut: number) => Promise<void>;
  retryBadTrack: (trackId: string) => Promise<void>;
  savePad: (pad: SoundPad) => Promise<void>;
  deletePadAudio: (padId: string) => Promise<void>;
  createNewPad: () => Promise<number>;
  deletePad: (padId: string) => Promise<void>;
  restoreBuiltIns: () => Promise<void>;
  rehearsePad: (pad: SoundPad, songA?: Track, songB?: Track) => void;
  findTrackById: (trackId: string) => Track | null;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useApp must be used inside AppProvider');
  }
  return ctx;
}
