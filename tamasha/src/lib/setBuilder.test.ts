import { describe, expect, it } from 'vitest';
import { formatTime, parseTime, parseYouTubeId } from './time';
import { buildSet, computeTargetEnergy, swapSong, type SetBuilderInput } from './setBuilder';
import type { Track } from './library';

function makeMockTrack(
  index: number,
  overrides: Partial<Track> = {}
): Track {
  const padded = String(index).padStart(11, '0');
  return {
    id: padded,
    title: `Song ${index}`,
    artist: `Artist ${index % 6}`,
    channel: `Channel ${index % 3}`,
    duration: 240,
    language: index % 2 === 0 ? 'Hindi' : 'English',
    kind: index % 3 === 0 ? 'dance' : 'pop',
    energy: ((index % 10) + 1),
    bpm: 120 + (index % 8),
    vibes: ['dance'],
    cut: {
      in: 30,
      out: 110,
      source: 'gemini',
      confidence: 'high',
    },
    playable: true,
    playable_reason: null,
    waveform: null,
    ...overrides,
  };
}

const MOCK_POOL: Track[] = Array.from({ length: 30 }, (_, i) => makeMockTrack(i + 1));

const BASE_INPUT: SetBuilderInput = {
  languages: ['Hindi', 'English'],
  kinds: { Hindi: ['dance', 'pop'], English: ['dance', 'pop'] },
  night: 'warming',
  crowd: 'medium',
  lengthMin: 15,
  seed: 42,
  useTransitions: true,
  padIds: ['pad-1', 'pad-2', 'pad-3'],
};

describe('time parsing and formatting', () => {
  it('parses plain seconds, m:ss, and mm:ss accurately', () => {
    expect(parseTime('90')).toBe(90);
    expect(parseTime('45.5')).toBe(45.5);
    expect(parseTime('1:23')).toBe(83);
    expect(parseTime('01:23')).toBe(83);
    expect(parseTime('0:05')).toBe(5);
    expect(parseTime('10:00')).toBe(600);
    expect(parseTime(120)).toBe(120);
    expect(parseTime('invalid')).toBeNull();
    expect(parseTime('1:75')).toBeNull();
    expect(parseTime('-5')).toBeNull();
  });

  it('formats seconds as m:ss', () => {
    expect(formatTime(83)).toBe('1:23');
    expect(formatTime(5)).toBe('0:05');
    expect(formatTime(0)).toBe('0:00');
  });

  it('parses YouTube URLs and bare 11-char IDs', () => {
    expect(parseYouTubeId('k4yXQkG2s1E')).toBe('k4yXQkG2s1E');
    expect(parseYouTubeId('https://youtu.be/k4yXQkG2s1E?t=12')).toBe('k4yXQkG2s1E');
    expect(parseYouTubeId('https://www.youtube.com/watch?v=k4yXQkG2s1E&ab_channel=Zee')).toBe('k4yXQkG2s1E');
    expect(parseYouTubeId('https://youtube.com/shorts/k4yXQkG2s1E')).toBe('k4yXQkG2s1E');
    expect(parseYouTubeId('https://music.youtube.com/watch?v=k4yXQkG2s1E')).toBe('k4yXQkG2s1E');
    expect(parseYouTubeId('not-a-valid-id-too-long')).toBeNull();
  });
});

describe('setBuilder', () => {
  it('is strictly deterministic for identical input and seed', () => {
    const setA = buildSet(MOCK_POOL, BASE_INPUT);
    const setB = buildSet(MOCK_POOL, BASE_INPUT);
    expect(setA.tracks.map((t) => t.id)).toEqual(setB.tracks.map((t) => t.id));
    expect(setA.items).toEqual(setB.items);

    const setC = buildSet(MOCK_POOL, { ...BASE_INPUT, seed: 9999 });
    expect(setC.tracks.map((t) => t.id)).not.toEqual(setA.tracks.map((t) => t.id));
  });

  it('never includes duplicate songs in a set', () => {
    const built = buildSet(MOCK_POOL, { ...BASE_INPUT, lengthMin: 30 });
    const ids = built.tracks.map((t) => t.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
  });

  it('avoids placing the same artist back to back when alternatives exist', () => {
    const built = buildSet(MOCK_POOL, { ...BASE_INPUT, lengthMin: 20 });
    for (let i = 1; i < built.tracks.length; i++) {
      expect(built.tracks[i].artist).not.toBe(built.tracks[i - 1].artist);
    }
  });

  it('follows the target energy curve with average error under 2', () => {
    const energyPool: Track[] = [];
    for (let e = 1; e <= 10; e++) {
      for (let k = 0; k < 4; k++) {
        const idx = e * 10 + k;
        energyPool.push(
          makeMockTrack(idx, {
            artist: `UniqueArtist_${idx}`,
            energy: e,
          })
        );
      }
    }

    const built = buildSet(energyPool, {
      ...BASE_INPUT,
      night: 'warming',
      crowd: 'medium',
      lengthMin: 20,
    });

    const targetTotalSec = 20 * 60;
    let elapsed = 0;
    let totalError = 0;

    for (const track of built.tracks) {
      const p = Math.min(1, elapsed / targetTotalSec);
      const target = computeTargetEnergy(p, 'warming', 'medium');
      totalError += Math.abs(track.energy - target);
      elapsed += track.cut.out - track.cut.in;
    }

    const avgError = totalError / built.tracks.length;
    expect(avgError).toBeLessThan(2);
  });

  it('relaxes kinds first and then languages when pool has fewer than 8 songs, returning a clear note', () => {
    const tinyKindInput: SetBuilderInput = {
      ...BASE_INPUT,
      languages: ['Hindi'],
      kinds: { Hindi: ['rare-kind'] },
    };
    const resKindRelaxed = buildSet(MOCK_POOL, tinyKindInput);
    expect(resKindRelaxed.relaxationNote).toBeTruthy();
    expect(resKindRelaxed.relaxationNote).toContain('kinds were relaxed');
    expect(resKindRelaxed.tracks.length).toBeGreaterThanOrEqual(8);

    const tinyLangInput: SetBuilderInput = {
      ...BASE_INPUT,
      languages: ['NonExistentLanguage'],
      kinds: {},
    };
    const resLangRelaxed = buildSet(MOCK_POOL, tinyLangInput);
    expect(resLangRelaxed.relaxationNote).toBeTruthy();
    expect(resLangRelaxed.relaxationNote).toContain('languages were relaxed');
    expect(resLangRelaxed.tracks.length).toBeGreaterThanOrEqual(8);
  });

  it('swaps a song with the best alternative candidate without duplicating', () => {
    const initial = buildSet(MOCK_POOL, BASE_INPUT);
    const originalId = initial.tracks[2].id;
    const swapped = swapSong(initial, 2, MOCK_POOL, 123);
    expect(swapped.tracks[2].id).not.toBe(originalId);
    const allIds = swapped.tracks.map((t) => t.id);
    expect(new Set(allIds).size).toBe(allIds.length);
  });
});
