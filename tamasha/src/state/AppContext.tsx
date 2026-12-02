import React, {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { MixerEngine, type MixerStateSnapshot } from '../engine/mixer';
import {
  fetchLibraryJson,
  mergeOverrides,
  validateLibraryData,
  type CutOverridesMap,
  type LibraryData,
  type Track,
} from '../lib/library';
import {
  buildSet,
  getCutDuration,
  swapSong,
  type BuiltSet,
  type SetBuilderInput,
  type SetItem,
} from '../lib/setBuilder';
import {
  getIdbBadIds,
  getIdbLibrary,
  getIdbOverrides,
  getIdbPads,
  loadSavedSets,
  loadSettings,
  loadWizardChoices,
  restoreBuiltInPads,
  saveSavedSets,
  saveSettings,
  saveWizardChoices,
  setIdbBadIds,
  setIdbLibrary,
  setIdbOverrides,
  setIdbPads,
  type AppSettings,
  type SavedSet,
  type SoundPad,
  type WizardChoices,
} from '../lib/storage';
import {
  AppContext,
  type AppContextValue,
  type AppState,
  type AuthStatus,
  type RoutePath,
} from './useApp';

type Action =
  | { type: 'SET_ROUTE'; route: RoutePath }
  | { type: 'SET_AUTH'; status: AuthStatus; error?: string | null }
  | {
      type: 'INIT_LOADED';
      library: LibraryData | null;
      libraryError: string | null;
      overrides: CutOverridesMap;
      badIds: string[];
      pads: SoundPad[];
    }
  | { type: 'SET_LIBRARY'; library: LibraryData }
  | { type: 'SET_OVERRIDES'; overrides: CutOverridesMap }
  | { type: 'SET_BAD_IDS'; badIds: string[] }
  | { type: 'SET_PADS'; pads: SoundPad[] }
  | { type: 'SET_SETTINGS'; settings: AppSettings }
  | { type: 'SET_WIZARD_CHOICES'; choices: WizardChoices }
  | { type: 'SET_SAVED_SETS'; sets: SavedSet[] }
  | { type: 'SET_CURRENT_SET'; set: BuiltSet | null }
  | { type: 'OPEN_CUE_EDITOR'; trackId: string | null }
  | { type: 'SET_MIXER_SNAPSHOT'; snapshot: MixerStateSnapshot };

function parseHashRoute(hash: string): RoutePath {
  const clean = hash.trim() || '#/';
  if (
    clean === '#/' ||
    clean === '#/set' ||
    clean === '#/live' ||
    clean === '#/transitions' ||
    clean === '#/library'
  ) {
    return clean;
  }
  return '#/';
}

function recomputeBuiltSetTracks(items: SetItem[], prev: BuiltSet): BuiltSet {
  const tracks: Track[] = [];
  for (const item of items) {
    if (item.type === 'track') {
      tracks.push(item.track);
    }
  }
  const totalSeconds = tracks.reduce((sum, t) => sum + getCutDuration(t), 0);
  return {
    ...prev,
    items,
    tracks,
    totalSeconds,
  };
}

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'SET_ROUTE':
      return { ...state, route: action.route };
    case 'SET_AUTH':
      return {
        ...state,
        authStatus: action.status,
        loginError: action.error !== undefined ? action.error : state.loginError,
      };
    case 'INIT_LOADED':
      return {
        ...state,
        libraryLoading: false,
        library: action.library
          ? mergeOverrides(action.library, action.overrides)
          : null,
        libraryError: action.libraryError,
        overrides: action.overrides,
        badIds: action.badIds,
        pads: action.pads,
      };
    case 'SET_LIBRARY':
      return {
        ...state,
        library: mergeOverrides(action.library, state.overrides),
        libraryError: null,
        libraryLoading: false,
      };
    case 'SET_OVERRIDES': {
      const updatedLib = state.library
        ? mergeOverrides(state.library, action.overrides)
        : null;
      let updatedSet = state.currentSet;
      if (updatedSet && updatedLib) {
        const trackMap = new Map(updatedLib.tracks.map((t) => [t.id, t]));
        const newItems = updatedSet.items.map((item) => {
          if (item.type === 'track') {
            const fresh = trackMap.get(item.track.id);
            if (fresh) {
              return { ...item, track: fresh };
            }
          }
          return item;
        });
        updatedSet = recomputeBuiltSetTracks(newItems, updatedSet);
      }
      return {
        ...state,
        overrides: action.overrides,
        library: updatedLib,
        currentSet: updatedSet,
      };
    }
    case 'SET_BAD_IDS':
      return { ...state, badIds: action.badIds };
    case 'SET_PADS':
      return { ...state, pads: action.pads };
    case 'SET_SETTINGS':
      return { ...state, settings: action.settings };
    case 'SET_WIZARD_CHOICES':
      return { ...state, wizardChoices: action.choices };
    case 'SET_SAVED_SETS':
      return { ...state, savedSets: action.sets };
    case 'SET_CURRENT_SET':
      return { ...state, currentSet: action.set };
    case 'OPEN_CUE_EDITOR':
      return { ...state, cueEditorTrackId: action.trackId };
    case 'SET_MIXER_SNAPSHOT':
      return { ...state, mixerSnapshot: action.snapshot };
    default:
      return state;
  }
}

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [mixer] = useState<MixerEngine>(() => new MixerEngine());

  const [state, dispatch] = useReducer(reducer, undefined, (): AppState => ({
    route: parseHashRoute(window.location.hash),
    authStatus: 'checking',
    loginError: null,
    library: null,
    libraryLoading: true,
    libraryError: null,
    overrides: {},
    badIds: [],
    pads: [],
    settings: loadSettings(),
    wizardChoices: loadWizardChoices(),
    savedSets: loadSavedSets(),
    currentSet: null,
    cueEditorTrackId: null,
    mixerSnapshot: mixer.getSnapshot(),
  }));

  const navigate = useCallback((route: RoutePath) => {
    if (window.location.hash !== route) {
      window.location.hash = route;
    }
    dispatch({ type: 'SET_ROUTE', route });
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      dispatch({ type: 'SET_ROUTE', route: parseHashRoute(window.location.hash) });
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    const unsub = mixer.subscribe((snapshot) => {
      dispatch({ type: 'SET_MIXER_SNAPSHOT', snapshot });
    });
    return unsub;
  }, [mixer]);

  useEffect(() => {
    mixer.updateConfig({
      crossfadeSeconds: state.settings.crossfadeSeconds,
      stingerLatencyMs: state.settings.stingerLatencyMs,
      stingerLevel: state.settings.stingerLevel,
      pads: state.pads,
    });
  }, [
    mixer,
    state.settings.crossfadeSeconds,
    state.settings.stingerLatencyMs,
    state.settings.stingerLevel,
    state.pads,
  ]);

  const badIdsRef = useRef<string[]>(state.badIds);

  useEffect(() => {
    badIdsRef.current = state.badIds;
  }, [state.badIds]);

  useEffect(() => {
    mixer.setOnBadTrack((trackId: string) => {
      if (!badIdsRef.current.includes(trackId)) {
        const next = [...badIdsRef.current, trackId];
        dispatch({ type: 'SET_BAD_IDS', badIds: next });
        void setIdbBadIds(next);
      }
    });
  }, [mixer]);

  const loadInitialData = useCallback(async () => {
    const [overrides, badIds, pads, idbLib] = await Promise.all([
      getIdbOverrides(),
      getIdbBadIds(),
      getIdbPads(),
      getIdbLibrary(),
    ]);

    let library: LibraryData | null = null;
    let libraryError: string | null = null;

    try {
      library = await fetchLibraryJson();
    } catch (err) {
      if (idbLib) {
        try {
          library = validateLibraryData(idbLib);
        } catch (e2) {
          libraryError =
            e2 instanceof Error ? e2.message : 'Failed to validate stored library.json';
        }
      } else {
        libraryError =
          err instanceof Error ? err.message : 'Failed to load library.json';
      }
    }

    dispatch({
      type: 'INIT_LOADED',
      library,
      libraryError,
      overrides,
      badIds,
      pads,
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function checkSessionAndLoad() {
      try {
        const res = await fetch('/api/session', { cache: 'no-store' });
        if (cancelled) return;
        if (res.status === 401) {
          dispatch({ type: 'SET_AUTH', status: 'unauthenticated', error: null });
          return;
        }
        if (res.status === 200) {
          const contentType = res.headers.get('content-type') || '';
          if (contentType.includes('application/json')) {
            dispatch({ type: 'SET_AUTH', status: 'authenticated', error: null });
            await loadInitialData();
            return;
          }
        }
        // 404 or non-JSON (Vite dev server without serverless functions)
        dispatch({ type: 'SET_AUTH', status: 'not_required', error: null });
        await loadInitialData();
      } catch {
        if (!cancelled) {
          dispatch({ type: 'SET_AUTH', status: 'not_required', error: null });
          await loadInitialData();
        }
      }
    }
    void checkSessionAndLoad();
    return () => {
      cancelled = true;
    };
  }, [loadInitialData]);

  const login = useCallback(
    async (password: string): Promise<boolean> => {
      dispatch({ type: 'SET_AUTH', status: 'unauthenticated', error: null });
      try {
        const res = await fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password }),
        });
        if (res.ok) {
          dispatch({ type: 'SET_AUTH', status: 'authenticated', error: null });
          await loadInitialData();
          return true;
        }
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        dispatch({
          type: 'SET_AUTH',
          status: 'unauthenticated',
          error: data.error || 'Wrong password.',
        });
        return false;
      } catch {
        dispatch({
          type: 'SET_AUTH',
          status: 'unauthenticated',
          error: 'Network error while signing in.',
        });
        return false;
      }
    },
    [loadInitialData]
  );

  const logout = useCallback(async (): Promise<void> => {
    mixer.stopAll();
    try {
      await fetch('/api/logout', { method: 'POST' });
    } catch {
      // Ignore network errors on logout
    }
    dispatch({ type: 'SET_AUTH', status: 'unauthenticated', error: null });
  }, [mixer]);

  const loadLibraryFromFile = useCallback(async (file: File) => {
    const text = await file.text();
    const raw: unknown = JSON.parse(text);
    const validated = validateLibraryData(raw);
    await setIdbLibrary(validated);
    dispatch({ type: 'SET_LIBRARY', library: validated });
  }, []);

  const updateWizardChoices = useCallback((choices: WizardChoices) => {
    saveWizardChoices(choices);
    dispatch({ type: 'SET_WIZARD_CHOICES', choices });
  }, []);

  const updateSettings = useCallback(
    (partial: Partial<AppSettings>) => {
      const next: AppSettings = { ...state.settings, ...partial };
      saveSettings(next);
      dispatch({ type: 'SET_SETTINGS', settings: next });
    },
    [state.settings]
  );

  const generateSetFromWizard = useCallback(
    (seedOverride?: number) => {
      if (!state.library) return;
      const seed = seedOverride ?? Date.now() % 1000000;
      const padIds = state.pads.map((p) => p.id);
      const input: SetBuilderInput = {
        languages: state.wizardChoices.languages,
        kinds: state.wizardChoices.kinds,
        night: state.wizardChoices.night,
        crowd: state.wizardChoices.crowd,
        lengthMin: state.wizardChoices.lengthMin,
        seed,
        useTransitions: state.wizardChoices.useTransitions,
        padIds,
      };
      const built = buildSet(state.library.tracks, input, state.badIds);
      dispatch({ type: 'SET_CURRENT_SET', set: built });
      navigate('#/set');
    },
    [state.library, state.pads, state.wizardChoices, state.badIds, navigate]
  );

  const buildQuickTestSet = useCallback(
    (tracks: Track[]) => {
      const items: SetItem[] = tracks.map((t, idx) => ({
        type: 'track',
        id: `quick-${t.id}-${idx}`,
        track: t,
        targetEnergy: t.energy,
      }));
      const totalSeconds = tracks.reduce((sum, t) => sum + getCutDuration(t), 0);
      const built: BuiltSet = {
        items,
        tracks,
        relaxationNote: null,
        totalSeconds,
        input: {
          languages: [],
          kinds: {},
          night: 'peak',
          crowd: 'medium',
          lengthMin: Math.max(1, Math.round(totalSeconds / 60)),
          seed: Date.now() % 100000,
          useTransitions: false,
          padIds: [],
        },
      };
      dispatch({ type: 'SET_CURRENT_SET', set: built });
      navigate('#/set');
    },
    [navigate]
  );

  const rebuildCurrentSet = useCallback(() => {
    if (!state.library || !state.currentSet) return;
    const nextSeed = (state.currentSet.input.seed + 7919) % 1000000;
    const nextInput: SetBuilderInput = {
      ...state.currentSet.input,
      seed: nextSeed,
      padIds: state.pads.map((p) => p.id),
    };
    const built = buildSet(state.library.tracks, nextInput, state.badIds);
    dispatch({ type: 'SET_CURRENT_SET', set: built });
  }, [state.library, state.currentSet, state.pads, state.badIds]);

  const swapSetTrack = useCallback(
    (trackIndexInTracks: number) => {
      if (!state.library || !state.currentSet) return;
      const nextSeed = (state.currentSet.input.seed + trackIndexInTracks * 131 + 17) % 1000000;
      const updated = swapSong(
        state.currentSet,
        trackIndexInTracks,
        state.library.tracks,
        nextSeed,
        state.badIds
      );
      dispatch({
        type: 'SET_CURRENT_SET',
        set: { ...updated, input: { ...updated.input, seed: nextSeed } },
      });
    },
    [state.library, state.currentSet, state.badIds]
  );

  const removeSetItem = useCallback(
    (itemIndex: number) => {
      if (!state.currentSet) return;
      const nextItems = state.currentSet.items.filter((_, idx) => idx !== itemIndex);
      dispatch({
        type: 'SET_CURRENT_SET',
        set: recomputeBuiltSetTracks(nextItems, state.currentSet),
      });
    },
    [state.currentSet]
  );

  const moveSetItem = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (!state.currentSet) return;
      const items = [...state.currentSet.items];
      if (
        fromIndex < 0 ||
        fromIndex >= items.length ||
        toIndex < 0 ||
        toIndex >= items.length
      ) {
        return;
      }
      const [moved] = items.splice(fromIndex, 1);
      items.splice(toIndex, 0, moved);
      dispatch({
        type: 'SET_CURRENT_SET',
        set: recomputeBuiltSetTracks(items, state.currentSet),
      });
    },
    [state.currentSet]
  );

  const changeSetTransitionPad = useCallback(
    (itemIndex: number, padId: string) => {
      if (!state.currentSet) return;
      const nextItems = state.currentSet.items.map((item, idx) => {
        if (idx === itemIndex && item.type === 'transition') {
          return { ...item, padId };
        }
        return item;
      });
      dispatch({
        type: 'SET_CURRENT_SET',
        set: { ...state.currentSet, items: nextItems },
      });
    },
    [state.currentSet]
  );

  const insertTransitionInSet = useCallback(
    (afterItemIndex: number, padId: string) => {
      if (!state.currentSet) return;
      const nextItems = [...state.currentSet.items];
      nextItems.splice(afterItemIndex + 1, 0, {
        type: 'transition',
        id: `trans-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        padId,
      });
      dispatch({
        type: 'SET_CURRENT_SET',
        set: { ...state.currentSet, items: nextItems },
      });
    },
    [state.currentSet]
  );

  const saveCurrentSet = useCallback(
    (name: string) => {
      if (!state.currentSet) return;
      const tracksSnapshot: Record<string, Track> = {};
      for (const t of state.currentSet.tracks) {
        tracksSnapshot[t.id] = t;
      }
      const newSaved: SavedSet = {
        id: `set-${Date.now()}`,
        name: name.trim() || 'Untitled set',
        createdAt: new Date().toISOString(),
        inputs: state.currentSet.input,
        items: state.currentSet.items,
        tracksSnapshot,
        relaxationNote: state.currentSet.relaxationNote,
      };
      const nextSets = [newSaved, ...state.savedSets];
      saveSavedSets(nextSets);
      dispatch({ type: 'SET_SAVED_SETS', sets: nextSets });
    },
    [state.currentSet, state.savedSets]
  );

  const loadSavedSet = useCallback(
    (saved: SavedSet) => {
      const tracks: Track[] = [];
      const hydratedItems: SetItem[] = saved.items.map((item) => {
        if (item.type === 'track') {
          const libTrack = state.library?.tracks.find((t) => t.id === item.track.id);
          const resolved = libTrack ?? saved.tracksSnapshot[item.track.id] ?? item.track;
          tracks.push(resolved);
          return { ...item, track: resolved };
        }
        return item;
      });
      const totalSeconds = tracks.reduce((sum, t) => sum + getCutDuration(t), 0);
      const built: BuiltSet = {
        items: hydratedItems,
        tracks,
        relaxationNote: saved.relaxationNote,
        totalSeconds,
        input: saved.inputs,
      };
      dispatch({ type: 'SET_CURRENT_SET', set: built });
      navigate('#/set');
    },
    [state.library, navigate]
  );

  const renameSavedSet = useCallback(
    (id: string, newName: string) => {
      const trimmed = newName.trim();
      if (!trimmed) return;
      const nextSets = state.savedSets.map((s) =>
        s.id === id ? { ...s, name: trimmed } : s
      );
      saveSavedSets(nextSets);
      dispatch({ type: 'SET_SAVED_SETS', sets: nextSets });
    },
    [state.savedSets]
  );

  const deleteSavedSet = useCallback(
    (id: string) => {
      const nextSets = state.savedSets.filter((s) => s.id !== id);
      saveSavedSets(nextSets);
      dispatch({ type: 'SET_SAVED_SETS', sets: nextSets });
    },
    [state.savedSets]
  );

  const startLiveSet = useCallback(() => {
    if (!state.currentSet) return;
    mixer.loadSetItems(state.currentSet.items);
    navigate('#/live');
  }, [state.currentSet, mixer, navigate]);

  const endSetAndReset = useCallback(() => {
    mixer.stopAll();
    navigate('#/');
  }, [mixer, navigate]);

  const openCueEditor = useCallback((trackId: string | null) => {
    dispatch({ type: 'OPEN_CUE_EDITOR', trackId });
  }, []);

  const saveCutOverride = useCallback(
    async (trackId: string, cutIn: number, cutOut: number) => {
      const nextOverrides: CutOverridesMap = {
        ...state.overrides,
        [trackId]: { in: cutIn, out: cutOut },
      };
      await setIdbOverrides(nextOverrides);
      dispatch({ type: 'SET_OVERRIDES', overrides: nextOverrides });
    },
    [state.overrides]
  );

  const retryBadTrack = useCallback(
    async (trackId: string) => {
      const nextBad = state.badIds.filter((id) => id !== trackId);
      await setIdbBadIds(nextBad);
      dispatch({ type: 'SET_BAD_IDS', badIds: nextBad });
    },
    [state.badIds]
  );

  const savePad = useCallback(
    async (updatedPad: SoundPad) => {
      const nextPads = state.pads.map((p) => (p.id === updatedPad.id ? updatedPad : p));
      await setIdbPads(nextPads);
      mixer.stinger.invalidatePadCache(updatedPad.id);
      dispatch({ type: 'SET_PADS', pads: nextPads });
    },
    [state.pads, mixer.stinger]
  );

  const deletePadAudio = useCallback(
    async (padId: string) => {
      const nextPads = state.pads.map((p) =>
        p.id === padId
          ? {
              ...p,
              voiceBlob: null,
              voiceFileName: null,
              loopBlob: null,
              loopFileName: null,
            }
          : p
      );
      await setIdbPads(nextPads);
      mixer.stinger.invalidatePadCache(padId);
      dispatch({ type: 'SET_PADS', pads: nextPads });
    },
    [state.pads, mixer.stinger]
  );

  const createNewPad = useCallback(async (): Promise<number> => {
    const newPad: SoundPad = {
      id: `pad-custom-${Date.now()}`,
      slotIndex: state.pads.length,
      name: `Custom Pad ${state.pads.length + 1}`,
      category: 'Loop',
      voiceBlob: null,
      voiceFileName: null,
      loopBlob: null,
      loopFileName: null,
      loopBpm: 120,
      defaultBars: 4,
      defaultRepeats: 1,
      duckLevel: 20,
      voiceGain: 1.0,
      loopGain: 0.9,
      loopMode: 'loop',
      builtin: false,
    };
    const nextPads = [...state.pads, newPad];
    await setIdbPads(nextPads);
    dispatch({ type: 'SET_PADS', pads: nextPads });
    return nextPads.length - 1;
  }, [state.pads]);

  const deletePad = useCallback(
    async (padId: string) => {
      if (state.pads.length <= 1) return;
      const nextPads = state.pads.filter((p) => p.id !== padId);
      await setIdbPads(nextPads);
      mixer.stinger.invalidatePadCache(padId);
      dispatch({ type: 'SET_PADS', pads: nextPads });
    },
    [state.pads, mixer.stinger]
  );

  const restoreBuiltIns = useCallback(async () => {
    const merged = await restoreBuiltInPads();
    for (const p of merged) {
      if (p.builtin) {
        mixer.stinger.invalidatePadCache(p.id);
      }
    }
    dispatch({ type: 'SET_PADS', pads: merged });
  }, [mixer.stinger]);

  const rehearsePad = useCallback(
    (pad: SoundPad, songAOverride?: Track, songBOverride?: Track) => {
      const playable =
        state.library?.tracks.filter((t) => t.playable && !state.badIds.includes(t.id)) ?? [];
      const songA = songAOverride ?? playable[0] ?? state.currentSet?.tracks[0];
      const songB = songBOverride ?? playable[1] ?? playable[0] ?? state.currentSet?.tracks[1];
      if (!songA || !songB) return;
      mixer.prepareRehearsal(songA, songB, pad);
      navigate('#/live');
    },
    [state.library, state.badIds, state.currentSet, mixer, navigate]
  );

  const findTrackById = useCallback(
    (trackId: string): Track | null => {
      const fromLib = state.library?.tracks.find((t) => t.id === trackId);
      if (fromLib) return fromLib;
      const fromSet = state.currentSet?.tracks.find((t) => t.id === trackId);
      return fromSet ?? null;
    },
    [state.library, state.currentSet]
  );

  const value = useMemo<AppContextValue>(
    () => ({
      state,
      mixer,
      navigate,
      login,
      logout,
      loadLibraryFromFile,
      updateWizardChoices,
      updateSettings,
      generateSetFromWizard,
      buildQuickTestSet,
      rebuildCurrentSet,
      swapSetTrack,
      removeSetItem,
      moveSetItem,
      changeSetTransitionPad,
      insertTransitionInSet,
      saveCurrentSet,
      loadSavedSet,
      renameSavedSet,
      deleteSavedSet,
      startLiveSet,
      endSetAndReset,
      openCueEditor,
      saveCutOverride,
      retryBadTrack,
      savePad,
      deletePadAudio,
      createNewPad,
      deletePad,
      restoreBuiltIns,
      rehearsePad,
      findTrackById,
    }),
    [
      state,
      mixer,
      navigate,
      login,
      logout,
      loadLibraryFromFile,
      updateWizardChoices,
      updateSettings,
      generateSetFromWizard,
      buildQuickTestSet,
      rebuildCurrentSet,
      swapSetTrack,
      removeSetItem,
      moveSetItem,
      changeSetTransitionPad,
      insertTransitionInSet,
      saveCurrentSet,
      loadSavedSet,
      renameSavedSet,
      deleteSavedSet,
      startLiveSet,
      endSetAndReset,
      openCueEditor,
      saveCutOverride,
      retryBadTrack,
      savePad,
      deletePadAudio,
      createNewPad,
      deletePad,
      restoreBuiltIns,
      rehearsePad,
      findTrackById,
    ]
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};
