import type { Track } from './library';

export type NightMood = 'warming' | 'peak' | 'winding';
export type CrowdSize = 'small' | 'medium' | 'large';

export interface SetBuilderInput {
  languages: string[];
  kinds: Record<string, string[]> | string[];
  night: NightMood;
  crowd: CrowdSize;
  lengthMin: number;
  seed: number;
  useTransitions: boolean;
  padIds: string[];
}

export interface SetTrackItem {
  type: 'track';
  id: string;
  track: Track;
  targetEnergy: number;
}

export interface SetTransitionItem {
  type: 'transition';
  id: string;
  padId: string;
  bars?: 4 | 8;
  repeats?: 1 | 2 | 4;
}

export type SetItem = SetTrackItem | SetTransitionItem;

export interface BuiltSet {
  items: SetItem[];
  tracks: Track[];
  relaxationNote: string | null;
  totalSeconds: number;
  input: SetBuilderInput;
}

const MIN_POOL_SIZE = 8;
const SECONDS_PER_MIN = 60;
const ENERGY_WEIGHT = 2;
const SAME_PREV_ARTIST_PENALTY = 100;
const RECENT_ARTIST_PENALTY = 6;
const BPM_DIFF_PENALTY = 4;
const BPM_DIFF_THRESHOLD = 0.12;
const SAME_KIND_RUN_PENALTY = 1.5;
const SAME_LANG_RUN_PENALTY = 1;
const LOW_CONFIDENCE_PENALTY = 1.5;
const MAX_JITTER = 1.5;

export function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function computeTargetEnergy(
  progress: number,
  night: NightMood,
  crowd: CrowdSize
): number {
  const p = Math.max(0, Math.min(1, progress));
  let base: number;
  if (night === 'warming') {
    base = 3 + 5 * Math.pow(p, 0.9);
  } else if (night === 'peak') {
    base = 7.5 + 1.5 * Math.sin(p * Math.PI);
  } else {
    base = 8 - 5 * p;
  }

  const crowdShift = crowd === 'small' ? -1 : crowd === 'large' ? 1 : 0;
  return Math.max(1, Math.min(10, base + crowdShift));
}

function normalizeArtist(artist: string): string {
  return artist.trim().toLowerCase();
}

function matchesKindSelection(
  track: Track,
  kinds: Record<string, string[]> | string[]
): boolean {
  if (Array.isArray(kinds)) {
    if (kinds.length === 0 || kinds.includes('Anything')) return true;
    return kinds.includes(track.kind);
  }
  const langKinds = kinds[track.language];
  if (!langKinds || langKinds.length === 0 || langKinds.includes('Anything')) {
    return true;
  }
  return langKinds.includes(track.kind);
}

function hasAnyKindFilter(kinds: Record<string, string[]> | string[]): boolean {
  if (Array.isArray(kinds)) {
    return kinds.length > 0 && !kinds.includes('Anything');
  }
  return Object.values(kinds).some(
    (list) => Array.isArray(list) && list.length > 0 && !list.includes('Anything')
  );
}

export function filterPoolWithRelaxation(
  allTracks: Track[],
  badIds: Set<string>,
  languages: string[],
  kinds: Record<string, string[]> | string[]
): { pool: Track[]; relaxationNote: string | null } {
  const playableTracks = allTracks.filter((t) => t.playable && !badIds.has(t.id));
  const hasLangFilter = languages.length > 0;
  const hasKindFilter = hasAnyKindFilter(kinds);

  const strictMatches = playableTracks.filter((t) => {
    const langOk = !hasLangFilter || languages.includes(t.language);
    const kindOk = matchesKindSelection(t, kinds);
    return langOk && kindOk;
  });

  if (strictMatches.length >= MIN_POOL_SIZE || (!hasKindFilter && !hasLangFilter)) {
    return { pool: strictMatches, relaxationNote: null };
  }

  if (hasKindFilter) {
    const langOnlyMatches = playableTracks.filter(
      (t) => !hasLangFilter || languages.includes(t.language)
    );
    if (langOnlyMatches.length >= MIN_POOL_SIZE || !hasLangFilter) {
      return {
        pool: langOnlyMatches,
        relaxationNote: `Fewer than ${MIN_POOL_SIZE} songs matched your chosen kinds, so kinds were relaxed to include all kinds in your selected languages.`,
      };
    }
  }

  return {
    pool: playableTracks,
    relaxationNote: hasKindFilter
      ? `Fewer than ${MIN_POOL_SIZE} songs matched your filters, so both kinds and languages were relaxed to include the full playable library.`
      : `Fewer than ${MIN_POOL_SIZE} songs matched your chosen languages, so languages were relaxed to include the full playable library.`,
  };
}

export function scoreCandidate(
  candidate: Track,
  targetEnergy: number,
  history: Track[],
  rng: () => number
): number {
  let score = ENERGY_WEIGHT * Math.abs(candidate.energy - targetEnergy);

  const len = history.length;
  const prev = len > 0 ? history[len - 1] : undefined;
  const candArtist = normalizeArtist(candidate.artist);

  if (prev && normalizeArtist(prev.artist) === candArtist) {
    score += SAME_PREV_ARTIST_PENALTY;
  }

  const last3 = history.slice(Math.max(0, len - 3));
  if (last3.some((t) => normalizeArtist(t.artist) === candArtist)) {
    score += RECENT_ARTIST_PENALTY;
  }

  if (prev && prev.bpm !== null && candidate.bpm !== null && prev.bpm > 0) {
    const diffRatio = Math.abs(candidate.bpm - prev.bpm) / prev.bpm;
    if (diffRatio > BPM_DIFF_THRESHOLD) {
      score += BPM_DIFF_PENALTY;
    }
  }

  if (last3.length === 3 && last3.every((t) => t.kind === candidate.kind)) {
    score += SAME_KIND_RUN_PENALTY;
  }

  const last4 = history.slice(Math.max(0, len - 4));
  if (last4.length === 4 && last4.every((t) => t.language === candidate.language)) {
    score += SAME_LANG_RUN_PENALTY;
  }

  if (candidate.cut.confidence === 'low') {
    score += LOW_CONFIDENCE_PENALTY;
  }

  score += rng() * MAX_JITTER;
  return score;
}

export function getCutDuration(track: Track): number {
  return Math.max(1, track.cut.out - track.cut.in);
}

export function buildSet(
  allTracks: Track[],
  input: SetBuilderInput,
  badIdsList: string[] = []
): BuiltSet {
  const rng = createSeededRng(input.seed);
  const badIds = new Set(badIdsList);
  const { pool, relaxationNote } = filterPoolWithRelaxation(
    allTracks,
    badIds,
    input.languages,
    input.kinds
  );

  const targetTotalSec = Math.max(1, input.lengthMin) * SECONDS_PER_MIN;
  const chosenTracks: Track[] = [];
  const targetEnergies: number[] = [];
  const usedIds = new Set<string>();
  let elapsedSec = 0;

  while (elapsedSec < targetTotalSec && usedIds.size < pool.length) {
    const progress = Math.min(1, elapsedSec / targetTotalSec);
    const targetEnergy = computeTargetEnergy(progress, input.night, input.crowd);

    let bestTrack: Track | null = null;
    let bestScore = Infinity;

    for (const candidate of pool) {
      if (usedIds.has(candidate.id)) continue;
      const s = scoreCandidate(candidate, targetEnergy, chosenTracks, rng);
      if (s < bestScore) {
        bestScore = s;
        bestTrack = candidate;
      }
    }

    if (!bestTrack) break;

    usedIds.add(bestTrack.id);
    chosenTracks.push(bestTrack);
    targetEnergies.push(targetEnergy);
    elapsedSec += getCutDuration(bestTrack);
  }

  const items: SetItem[] = [];
  const validPadIds = input.padIds.filter(Boolean);
  const canPlaceTransitions = input.useTransitions && validPadIds.length > 0;

  let nextGapTarget = 3 + (rng() >= 0.5 ? 1 : 0);
  let songsSinceLastTransition = 0;
  let lastPadId: string | null = null;
  let padCursor = Math.floor(rng() * Math.max(1, validPadIds.length));

  const pickNextPadId = (): string => {
    if (validPadIds.length === 1) return validPadIds[0];
    let candidatePad = validPadIds[padCursor % validPadIds.length];
    padCursor += 1;
    if (candidatePad === lastPadId) {
      candidatePad = validPadIds[padCursor % validPadIds.length];
      padCursor += 1;
    }
    lastPadId = candidatePad;
    return candidatePad;
  };

  for (let i = 0; i < chosenTracks.length; i++) {
    const track = chosenTracks[i];
    items.push({
      type: 'track',
      id: `track-${track.id}-${i}`,
      track,
      targetEnergy: targetEnergies[i],
    });
    songsSinceLastTransition += 1;

    const hasNextSong = i < chosenTracks.length - 1;
    if (canPlaceTransitions && hasNextSong && songsSinceLastTransition >= 3) {
      const nextTrack = chosenTracks[i + 1];
      const energyRisingOrSteady = nextTrack.energy >= track.energy;
      const mustPlace = songsSinceLastTransition >= 4;
      const reachedTarget = songsSinceLastTransition >= nextGapTarget;

      if ((reachedTarget && energyRisingOrSteady) || mustPlace) {
        const padId = pickNextPadId();
        items.push({
          type: 'transition',
          id: `trans-${i}-${padId}`,
          padId,
        });
        songsSinceLastTransition = 0;
        nextGapTarget = 3 + (rng() >= 0.5 ? 1 : 0);
      }
    }
  }

  return {
    items,
    tracks: chosenTracks,
    relaxationNote,
    totalSeconds: elapsedSec,
    input,
  };
}

export function swapSong(
  builtSet: BuiltSet,
  trackIndexInTracks: number,
  allTracks: Track[],
  seed: number,
  badIdsList: string[] = []
): BuiltSet {
  const currentTracks = builtSet.tracks;
  if (trackIndexInTracks < 0 || trackIndexInTracks >= currentTracks.length) {
    return builtSet;
  }

  const rng = createSeededRng(seed);
  const badIds = new Set(badIdsList);
  const { pool } = filterPoolWithRelaxation(
    allTracks,
    badIds,
    builtSet.input.languages,
    builtSet.input.kinds
  );

  const usedIds = new Set(currentTracks.map((t) => t.id));
  const targetTotalSec = Math.max(1, builtSet.input.lengthMin) * SECONDS_PER_MIN;
  let elapsedBefore = 0;
  for (let i = 0; i < trackIndexInTracks; i++) {
    elapsedBefore += getCutDuration(currentTracks[i]);
  }
  const progress = Math.min(1, elapsedBefore / targetTotalSec);
  const targetEnergy = computeTargetEnergy(
    progress,
    builtSet.input.night,
    builtSet.input.crowd
  );

  const historyBefore = currentTracks.slice(0, trackIndexInTracks);
  const nextTrack =
    trackIndexInTracks + 1 < currentTracks.length
      ? currentTracks[trackIndexInTracks + 1]
      : null;

  let bestCandidate: Track | null = null;
  let bestScore = Infinity;

  for (const candidate of pool) {
    if (usedIds.has(candidate.id)) continue;
    let s = scoreCandidate(candidate, targetEnergy, historyBefore, rng);
    if (
      nextTrack &&
      normalizeArtist(nextTrack.artist) === normalizeArtist(candidate.artist)
    ) {
      s += SAME_PREV_ARTIST_PENALTY;
    }
    if (s < bestScore) {
      bestScore = s;
      bestCandidate = candidate;
    }
  }

  if (!bestCandidate) {
    return builtSet;
  }

  const newTracks = [...currentTracks];
  newTracks[trackIndexInTracks] = bestCandidate;

  let currentTrackCounter = 0;
  const newItems: SetItem[] = builtSet.items.map((item) => {
    if (item.type === 'track') {
      const idx = currentTrackCounter;
      currentTrackCounter += 1;
      if (idx === trackIndexInTracks) {
        return {
          type: 'track',
          id: `track-${bestCandidate.id}-${idx}`,
          track: bestCandidate,
          targetEnergy,
        };
      }
    }
    return item;
  });

  const totalSeconds = newTracks.reduce((acc, t) => acc + getCutDuration(t), 0);

  return {
    ...builtSet,
    items: newItems,
    tracks: newTracks,
    totalSeconds,
  };
}
