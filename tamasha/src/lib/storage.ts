import { get, set } from 'idb-keyval';
import type { CutOverridesMap, LibraryData, Track } from './library';
import type { CrowdSize, NightMood, SetItem, SetBuilderInput } from './setBuilder';

const LS_SAVED_SETS_KEY = 'tamasha_saved_sets_v1';
const LS_WIZARD_CHOICES_KEY = 'tamasha_wizard_choices_v1';
const LS_SETTINGS_KEY = 'tamasha_settings_v1';

const IDB_LIBRARY_KEY = 'tamasha_idb_library_v1';
const IDB_OVERRIDES_KEY = 'tamasha_idb_overrides_v1';
const IDB_BAD_IDS_KEY = 'tamasha_idb_bad_ids_v1';
const IDB_PADS_KEY = 'tamasha_idb_pads_v2';
const IDB_BUILTIN_SEED_VERSION_KEY = 'tamasha_idb_builtin_seed_version_v1';
const CURRENT_BUILTIN_SEED_VERSION = 1;

export const DEFAULT_CROSSFADE_SECONDS = 6;
export const DEFAULT_STINGER_LATENCY_MS = 250;
export const DEFAULT_DUCK_LEVEL = 20;
export const DEFAULT_STINGER_LEVEL = 0.9;

export interface AppSettings {
  crossfadeSeconds: number;
  stingerLatencyMs: number;
  duckLevel: number;
  stingerLevel: number;
  transitionFrequency: 'every3' | 'every' | 'peaks';
}

export interface WizardChoices {
  languages: string[];
  kinds: Record<string, string[]>;
  night: NightMood;
  crowd: CrowdSize;
  lengthMin: 30 | 60 | 90 | 120;
  useTransitions: boolean;
}

export interface SavedSet {
  id: string;
  name: string;
  createdAt: string;
  inputs: SetBuilderInput;
  items: SetItem[];
  tracksSnapshot: Record<string, Track>;
  relaxationNote: string | null;
}

export type PadCategory = 'Voice' | 'Riser' | 'Scratch' | 'Loop' | 'Effect' | 'Hit' | 'Gap';
export type PadLoopMode = 'loop' | 'once';

export interface SoundPad {
  id: string;
  slotIndex: number;
  name: string;
  category: PadCategory;
  voiceBlob: Blob | null;
  voiceFileName: string | null;
  loopBlob: Blob | null;
  loopFileName: string | null;
  loopBpm: number;
  defaultBars: 4 | 8;
  defaultRepeats: 1 | 2 | 4;
  duckLevel: number;
  voiceGain: number;
  loopGain: number;
  loopMode: PadLoopMode;
  builtin: boolean;
}

export interface ManifestPadEntry {
  id: string;
  name: string;
  category?: PadCategory;
  voiceFile: string | null;
  loopFile: string | null;
  loopBpm: number;
  bars: 4 | 8;
  repeats: 1 | 2 | 4;
  duckLevel: number;
  voiceGain: number;
  loopGain: number;
  loopMode: PadLoopMode;
  builtin: boolean;
}

export interface TransitionsManifest {
  version: number;
  sampleRate: number;
  pads: ManifestPadEntry[];
}

export const DEFAULT_PAD_TEMPLATES: Omit<SoundPad, 'voiceBlob' | 'loopBlob'>[] = [
  {
    id: 'builtin-pad-1',
    slotIndex: 0,
    name: 'Hold up',
    category: 'Voice',
    voiceFileName: 'hold_up.wav',
    loopFileName: 'four_floor_128.wav',
    loopBpm: 128,
    defaultBars: 4,
    defaultRepeats: 2,
    duckLevel: 20,
    voiceGain: 1.0,
    loopGain: 0.9,
    loopMode: 'loop',
    builtin: true,
  },
  {
    id: 'builtin-pad-2',
    slotIndex: 1,
    name: 'Rewind',
    category: 'Scratch',
    voiceFileName: 'rewind.wav',
    loopFileName: 'boom_bap_90.wav',
    loopBpm: 90,
    defaultBars: 4,
    defaultRepeats: 2,
    duckLevel: 20,
    voiceGain: 1.0,
    loopGain: 0.9,
    loopMode: 'loop',
    builtin: true,
  },
  {
    id: 'builtin-pad-3',
    slotIndex: 2,
    name: 'Ready',
    category: 'Voice',
    voiceFileName: 'are_you_ready.wav',
    loopFileName: 'dhol_100.wav',
    loopBpm: 100,
    defaultBars: 4,
    defaultRepeats: 2,
    duckLevel: 20,
    voiceGain: 1.0,
    loopGain: 0.9,
    loopMode: 'loop',
    builtin: true,
  },
  {
    id: 'builtin-pad-4',
    slotIndex: 3,
    name: 'Lights down',
    category: 'Effect',
    voiceFileName: 'lights_down.wav',
    loopFileName: 'breakdown_110.wav',
    loopBpm: 110,
    defaultBars: 4,
    defaultRepeats: 1,
    duckLevel: 20,
    voiceGain: 1.0,
    loopGain: 0.9,
    loopMode: 'loop',
    builtin: true,
  },
  {
    id: 'builtin-pad-5',
    slotIndex: 4,
    name: 'Hands up',
    category: 'Voice',
    voiceFileName: 'hands_up.wav',
    loopFileName: 'four_floor_128.wav',
    loopBpm: 128,
    defaultBars: 8,
    defaultRepeats: 1,
    duckLevel: 20,
    voiceGain: 1.0,
    loopGain: 0.9,
    loopMode: 'loop',
    builtin: true,
  },
  {
    id: 'builtin-pad-6',
    slotIndex: 5,
    name: 'Tamasha tag',
    category: 'Riser',
    voiceFileName: 'tamasha.wav',
    loopFileName: 'riser_120.wav',
    loopBpm: 120,
    defaultBars: 4,
    defaultRepeats: 1,
    duckLevel: 20,
    voiceGain: 1.0,
    loopGain: 0.95,
    loopMode: 'once',
    builtin: true,
  },
  {
    id: 'builtin-pad-7',
    slotIndex: 6,
    name: 'Chalo',
    category: 'Voice',
    voiceFileName: 'chalo_hi.wav',
    loopFileName: 'dhol_100.wav',
    loopBpm: 100,
    defaultBars: 8,
    defaultRepeats: 1,
    duckLevel: 20,
    voiceGain: 1.0,
    loopGain: 0.9,
    loopMode: 'loop',
    builtin: true,
  },
  {
    id: 'builtin-pad-8',
    slotIndex: 7,
    name: 'Beat only',
    category: 'Loop',
    voiceFileName: null,
    loopFileName: 'dhol_100.wav',
    loopBpm: 100,
    defaultBars: 4,
    defaultRepeats: 4,
    duckLevel: 20,
    voiceGain: 1.0,
    loopGain: 0.9,
    loopMode: 'loop',
    builtin: true,
  },
];

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(LS_SETTINGS_KEY);
    if (!raw) {
      return {
        crossfadeSeconds: DEFAULT_CROSSFADE_SECONDS,
        stingerLatencyMs: DEFAULT_STINGER_LATENCY_MS,
        duckLevel: DEFAULT_DUCK_LEVEL,
        stingerLevel: DEFAULT_STINGER_LEVEL,
        transitionFrequency: 'every3',
      };
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      crossfadeSeconds:
        typeof parsed.crossfadeSeconds === 'number'
          ? Math.max(1, Math.min(15, parsed.crossfadeSeconds))
          : DEFAULT_CROSSFADE_SECONDS,
      stingerLatencyMs:
        typeof parsed.stingerLatencyMs === 'number'
          ? Math.max(0, Math.min(800, parsed.stingerLatencyMs))
          : DEFAULT_STINGER_LATENCY_MS,
      duckLevel:
        typeof parsed.duckLevel === 'number'
          ? Math.max(0, Math.min(100, parsed.duckLevel))
          : DEFAULT_DUCK_LEVEL,
      stingerLevel:
        typeof parsed.stingerLevel === 'number'
          ? Math.max(0, Math.min(1, parsed.stingerLevel))
          : DEFAULT_STINGER_LEVEL,
      transitionFrequency:
        parsed.transitionFrequency === 'every' ||
        parsed.transitionFrequency === 'peaks' ||
        parsed.transitionFrequency === 'every3'
          ? parsed.transitionFrequency
          : 'every3',
    };
  } catch {
    return {
      crossfadeSeconds: DEFAULT_CROSSFADE_SECONDS,
      stingerLatencyMs: DEFAULT_STINGER_LATENCY_MS,
      duckLevel: DEFAULT_DUCK_LEVEL,
      stingerLevel: DEFAULT_STINGER_LEVEL,
      transitionFrequency: 'every3',
    };
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(LS_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadWizardChoices(): WizardChoices {
  const fallback: WizardChoices = {
    languages: ['Hindi', 'English'],
    kinds: { Hindi: ['dance'], English: ['hip-hop', 'pop'] },
    night: 'peak',
    crowd: 'large',
    lengthMin: 60,
    useTransitions: true,
  };
  try {
    const raw = localStorage.getItem(LS_WIZARD_CHOICES_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<WizardChoices>;
    return {
      languages: Array.isArray(parsed.languages) ? parsed.languages : fallback.languages,
      kinds:
        parsed.kinds && typeof parsed.kinds === 'object' ? parsed.kinds : fallback.kinds,
      night:
        parsed.night === 'warming' || parsed.night === 'peak' || parsed.night === 'winding'
          ? parsed.night
          : fallback.night,
      crowd:
        parsed.crowd === 'small' || parsed.crowd === 'medium' || parsed.crowd === 'large'
          ? parsed.crowd
          : fallback.crowd,
      lengthMin:
        parsed.lengthMin === 30 ||
        parsed.lengthMin === 60 ||
        parsed.lengthMin === 90 ||
        parsed.lengthMin === 120
          ? parsed.lengthMin
          : 60,
      useTransitions:
        typeof parsed.useTransitions === 'boolean' ? parsed.useTransitions : true,
    };
  } catch {
    return fallback;
  }
}

export function saveWizardChoices(choices: WizardChoices): void {
  try {
    localStorage.setItem(LS_WIZARD_CHOICES_KEY, JSON.stringify(choices));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadSavedSets(): SavedSet[] {
  try {
    const raw = localStorage.getItem(LS_SAVED_SETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedSet[]) : [];
  } catch {
    return [];
  }
}

export function saveSavedSets(sets: SavedSet[]): void {
  try {
    localStorage.setItem(LS_SAVED_SETS_KEY, JSON.stringify(sets));
  } catch {
    // Ignore storage quota errors
  }
}

export async function getIdbLibrary(): Promise<LibraryData | null> {
  try {
    const data = await get<LibraryData>(IDB_LIBRARY_KEY);
    return data ?? null;
  } catch {
    return null;
  }
}

export async function setIdbLibrary(data: LibraryData): Promise<void> {
  await set(IDB_LIBRARY_KEY, data);
}

export async function getIdbOverrides(): Promise<CutOverridesMap> {
  try {
    const data = await get<CutOverridesMap>(IDB_OVERRIDES_KEY);
    return data ?? {};
  } catch {
    return {};
  }
}

export async function setIdbOverrides(overrides: CutOverridesMap): Promise<void> {
  await set(IDB_OVERRIDES_KEY, overrides);
}

export async function getIdbBadIds(): Promise<string[]> {
  try {
    const data = await get<string[]>(IDB_BAD_IDS_KEY);
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export async function setIdbBadIds(badIds: string[]): Promise<void> {
  await set(IDB_BAD_IDS_KEY, badIds);
}

async function fetchAudioBlob(url: string | null): Promise<Blob | null> {
  if (!url) return null;
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return null;
    return await res.blob();
  } catch {
    return null;
  }
}

function basenameFromUrl(url: string | null): string | null {
  if (!url) return null;
  const parts = url.split('/');
  return parts[parts.length - 1] || null;
}

export async function importBuiltInPadsFromManifest(): Promise<SoundPad[]> {
  try {
    const res = await fetch('/transitions/manifest.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('Manifest fetch failed');
    const manifest = (await res.json()) as TransitionsManifest;
    if (!Array.isArray(manifest.pads) || manifest.pads.length === 0) {
      throw new Error('Manifest has no pads');
    }

    const imported: SoundPad[] = await Promise.all(
      manifest.pads.map(async (entry, idx) => {
        const [voiceBlob, loopBlob] = await Promise.all([
          fetchAudioBlob(entry.voiceFile),
          fetchAudioBlob(entry.loopFile),
        ]);
        return {
          id: entry.id,
          slotIndex: idx,
          name: entry.name,
          category: entry.category ?? (entry.voiceFile ? 'Voice' : 'Loop'),
          voiceBlob,
          voiceFileName: basenameFromUrl(entry.voiceFile),
          loopBlob,
          loopFileName: basenameFromUrl(entry.loopFile),
          loopBpm: entry.loopBpm || 120,
          defaultBars: entry.bars === 8 ? 8 : 4,
          defaultRepeats:
            entry.repeats === 1 || entry.repeats === 2 || entry.repeats === 4
              ? entry.repeats
              : 1,
          duckLevel: typeof entry.duckLevel === 'number' ? entry.duckLevel : 20,
          voiceGain: typeof entry.voiceGain === 'number' ? entry.voiceGain : 1.0,
          loopGain: typeof entry.loopGain === 'number' ? entry.loopGain : 0.9,
          loopMode: entry.loopMode === 'once' ? 'once' : 'loop',
          builtin: Boolean(entry.builtin),
        };
      })
    );

    await set(IDB_PADS_KEY, imported);
    await set(IDB_BUILTIN_SEED_VERSION_KEY, CURRENT_BUILTIN_SEED_VERSION);
    return imported;
  } catch {
    const fallback: SoundPad[] = DEFAULT_PAD_TEMPLATES.map((tpl) => ({
      ...tpl,
      voiceBlob: null,
      loopBlob: null,
    }));
    return fallback;
  }
}

export async function getIdbPads(): Promise<SoundPad[]> {
  try {
    const seededVersion = await get<number>(IDB_BUILTIN_SEED_VERSION_KEY);
    const stored = await get<SoundPad[]>(IDB_PADS_KEY);

    if (seededVersion === CURRENT_BUILTIN_SEED_VERSION && Array.isArray(stored)) {
      return stored;
    }

    return await importBuiltInPadsFromManifest();
  } catch {
    return DEFAULT_PAD_TEMPLATES.map((tpl) => ({
      ...tpl,
      voiceBlob: null,
      loopBlob: null,
    }));
  }
}

export async function restoreBuiltInPads(): Promise<SoundPad[]> {
  const existing = await get<SoundPad[]>(IDB_PADS_KEY);
  const userCustomPads = Array.isArray(existing)
    ? existing.filter((p) => !p.builtin)
    : [];
  const builtins = await importBuiltInPadsFromManifest();
  const merged = [
    ...builtins,
    ...userCustomPads.map((p, i) => ({
      ...p,
      slotIndex: builtins.length + i,
    })),
  ];
  await set(IDB_PADS_KEY, merged);
  return merged;
}

export async function setIdbPads(pads: SoundPad[]): Promise<void> {
  await set(IDB_PADS_KEY, pads);
}
