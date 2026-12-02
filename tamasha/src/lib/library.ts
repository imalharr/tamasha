export type CutSource = 'local_file' | 'gemini' | 'default' | 'manual';
export type CutConfidence = 'high' | 'medium' | 'low';

export interface TrackCut {
  in: number;
  out: number;
  source: CutSource;
  confidence: CutConfidence;
}

export interface Track {
  id: string;
  title: string;
  artist: string;
  channel: string;
  duration: number;
  language: string;
  kind: string;
  energy: number;
  bpm: number | null;
  vibes: string[];
  cut: TrackCut;
  playable: boolean;
  playable_reason: string | null;
  waveform: number[] | null;
}

export interface LibraryTaxonomy {
  languages: string[];
  kinds: Record<string, string[]>;
  vibes?: string[];
}

export interface LibraryData {
  version: number;
  generated_at: string;
  taxonomy: LibraryTaxonomy;
  tracks: Track[];
}

export type CutOverridesMap = Record<string, { in: number; out: number }>;

const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const WAVEFORM_LENGTH = 600;

function isObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

export function validateLibraryData(raw: unknown): LibraryData {
  if (!isObject(raw)) {
    throw new Error('Library root must be a JSON object.');
  }
  if (typeof raw.version !== 'number') {
    throw new Error('Library missing numeric version.');
  }
  if (typeof raw.generated_at !== 'string') {
    throw new Error('Library missing generated_at timestamp.');
  }
  if (!isObject(raw.taxonomy)) {
    throw new Error('Library missing taxonomy object.');
  }
  const tax = raw.taxonomy;
  if (!Array.isArray(tax.languages) || !tax.languages.every((l) => typeof l === 'string')) {
    throw new Error('taxonomy.languages must be an array of strings.');
  }
  if (!isObject(tax.kinds)) {
    throw new Error('taxonomy.kinds must be an object mapping language to kinds.');
  }
  const kindsRecord: Record<string, string[]> = {};
  for (const [lang, kList] of Object.entries(tax.kinds)) {
    if (!Array.isArray(kList) || !kList.every((k) => typeof k === 'string')) {
      throw new Error(`taxonomy.kinds["${lang}"] must be an array of strings.`);
    }
    kindsRecord[lang] = kList;
  }

  if (!Array.isArray(raw.tracks)) {
    throw new Error('Library tracks must be an array.');
  }

  const validatedTracks: Track[] = raw.tracks.map((item, idx) => {
    if (!isObject(item)) {
      throw new Error(`Track at index ${idx} is not an object.`);
    }
    if (typeof item.id !== 'string' || !VIDEO_ID_REGEX.test(item.id)) {
      throw new Error(`Track at index ${idx} has invalid 11-char video id.`);
    }
    if (typeof item.title !== 'string' || !item.title) {
      throw new Error(`Track ${item.id} is missing title.`);
    }
    if (typeof item.artist !== 'string') {
      throw new Error(`Track ${item.id} is missing artist.`);
    }
    if (typeof item.channel !== 'string') {
      throw new Error(`Track ${item.id} is missing channel.`);
    }
    if (typeof item.duration !== 'number' || item.duration <= 0) {
      throw new Error(`Track ${item.id} has invalid duration.`);
    }
    if (typeof item.language !== 'string') {
      throw new Error(`Track ${item.id} is missing language.`);
    }
    if (typeof item.kind !== 'string') {
      throw new Error(`Track ${item.id} is missing kind.`);
    }
    if (typeof item.energy !== 'number' || item.energy < 1 || item.energy > 10) {
      throw new Error(`Track ${item.id} energy must be between 1 and 10.`);
    }
    if (item.bpm !== null && typeof item.bpm !== 'number') {
      throw new Error(`Track ${item.id} bpm must be number or null.`);
    }
    if (!Array.isArray(item.vibes) || !item.vibes.every((v) => typeof v === 'string')) {
      throw new Error(`Track ${item.id} vibes must be an array of strings.`);
    }
    if (!isObject(item.cut)) {
      throw new Error(`Track ${item.id} is missing cut object.`);
    }
    const cutIn = item.cut.in;
    const cutOut = item.cut.out;
    const cutSource = item.cut.source;
    const cutConf = item.cut.confidence;
    if (typeof cutIn !== 'number' || typeof cutOut !== 'number' || cutIn < 0 || cutOut <= cutIn) {
      throw new Error(`Track ${item.id} has invalid cut in/out times.`);
    }
    if (
      cutSource !== 'local_file' &&
      cutSource !== 'gemini' &&
      cutSource !== 'default' &&
      cutSource !== 'manual'
    ) {
      throw new Error(`Track ${item.id} has invalid cut source.`);
    }
    if (cutConf !== 'high' && cutConf !== 'medium' && cutConf !== 'low') {
      throw new Error(`Track ${item.id} has invalid cut confidence.`);
    }
    if (typeof item.playable !== 'boolean') {
      throw new Error(`Track ${item.id} playable must be boolean.`);
    }
    if (item.playable_reason !== null && typeof item.playable_reason !== 'string') {
      throw new Error(`Track ${item.id} playable_reason must be string or null.`);
    }
    let waveform: number[] | null = null;
    if (item.waveform !== null && item.waveform !== undefined) {
      if (
        !Array.isArray(item.waveform) ||
        item.waveform.length !== WAVEFORM_LENGTH ||
        !item.waveform.every((n) => typeof n === 'number' && n >= 0 && n <= 1)
      ) {
        throw new Error(`Track ${item.id} waveform must be null or 600 numbers in 0..1.`);
      }
      waveform = item.waveform as number[];
    }

    return {
      id: item.id,
      title: item.title,
      artist: item.artist,
      channel: item.channel,
      duration: item.duration,
      language: item.language,
      kind: item.kind,
      energy: item.energy,
      bpm: item.bpm as number | null,
      vibes: item.vibes as string[],
      cut: {
        in: cutIn,
        out: Math.min(cutOut, item.duration),
        source: cutSource,
        confidence: cutConf,
      },
      playable: item.playable,
      playable_reason: item.playable_reason as string | null,
      waveform,
    };
  });

  return {
    version: raw.version,
    generated_at: raw.generated_at,
    taxonomy: {
      languages: tax.languages as string[],
      kinds: kindsRecord,
      vibes: Array.isArray(tax.vibes) ? (tax.vibes as string[]) : undefined,
    },
    tracks: validatedTracks,
  };
}

export function mergeOverrides(
  library: LibraryData,
  overrides: CutOverridesMap
): LibraryData {
  return {
    ...library,
    tracks: library.tracks.map((track) => {
      const over = overrides[track.id];
      if (!over) return track;
      const validIn = Math.max(0, Math.min(over.in, track.duration - 1));
      const validOut = Math.max(validIn + 1, Math.min(over.out, track.duration));
      return {
        ...track,
        cut: {
          in: validIn,
          out: validOut,
          source: 'manual',
          confidence: 'high',
        },
      };
    }),
  };
}

export async function fetchLibraryJson(): Promise<LibraryData> {
  let apiError: string | null = null;
  try {
    const apiRes = await fetch('/api/library', {
      cache: 'no-store',
      credentials: 'same-origin',
    });
    if (apiRes.ok) {
      const contentType = apiRes.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const json: unknown = await apiRes.json();
        return validateLibraryData(json);
      }
    } else if (apiRes.status === 401) {
      throw new Error('UNAUTHORIZED');
    } else if (apiRes.status !== 404) {
      apiError = `HTTP ${apiRes.status} from /api/library`;
    }
  } catch (err) {
    if (err instanceof Error && err.message === 'UNAUTHORIZED') {
      throw err;
    }
  }

  const devRes = await fetch('/library.json', { cache: 'no-store' });
  if (!devRes.ok) {
    throw new Error(apiError ?? `HTTP ${devRes.status} loading /library.json`);
  }
  const devJson: unknown = await devRes.json();
  return validateLibraryData(devJson);
}
