import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../lib/library';
import type { SoundPad } from '../lib/storage';
import { YT_STATE_PLAYING, YT_STATE_PAUSED } from './deck';
import { MixerEngine } from './mixer';
import { StingerEngine, type DecodedPadBuffers } from './stinger';
import type { YTPlayerInstance } from './ytLoader';

interface RecordedSource {
  buffer: AudioBuffer | null;
  loop: boolean;
  loopStart: number;
  loopEnd: number;
  startedAt: number | null;
  stoppedAt: number | null;
}

interface RecordedGain {
  setValues: Array<{ value: number; time: number }>;
  linearRamps: Array<{ value: number; time: number }>;
  cancelledAt: number | null;
}

class FakeAudioContext {
  public currentTime = 10.0;
  public state: AudioContextState = 'running';
  public destination = {} as AudioDestinationNode;
  public sources: RecordedSource[] = [];
  public gains: RecordedGain[] = [];

  public async resume(): Promise<void> {
    this.state = 'running';
  }

  public createBufferSource(): AudioBufferSourceNode {
    const rec: RecordedSource = {
      buffer: null,
      loop: false,
      loopStart: 0,
      loopEnd: 0,
      startedAt: null,
      stoppedAt: null,
    };
    this.sources.push(rec);

    const node = {
      get buffer() {
        return rec.buffer;
      },
      set buffer(b: AudioBuffer | null) {
        rec.buffer = b;
      },
      get loop() {
        return rec.loop;
      },
      set loop(v: boolean) {
        rec.loop = v;
      },
      get loopStart() {
        return rec.loopStart;
      },
      set loopStart(v: number) {
        rec.loopStart = v;
      },
      get loopEnd() {
        return rec.loopEnd;
      },
      set loopEnd(v: number) {
        rec.loopEnd = v;
      },
      connect: () => {},
      disconnect: () => {},
      start: (when?: number) => {
        rec.startedAt = when ?? this.currentTime;
      },
      stop: (when?: number) => {
        rec.stoppedAt = when ?? this.currentTime;
      },
    };
    return node as unknown as AudioBufferSourceNode;
  }

  public createGain(): GainNode {
    const rec: RecordedGain = {
      setValues: [],
      linearRamps: [],
      cancelledAt: null,
    };
    this.gains.push(rec);

    const node = {
      gain: {
        value: 1.0,
        setValueAtTime: (val: number, time: number) => {
          node.gain.value = val;
          rec.setValues.push({ value: val, time });
        },
        linearRampToValueAtTime: (val: number, time: number) => {
          node.gain.value = val;
          rec.linearRamps.push({ value: val, time });
        },
        exponentialRampToValueAtTime: (val: number, time: number) => {
          node.gain.value = val;
          rec.linearRamps.push({ value: val, time });
        },
        cancelScheduledValues: (time: number) => {
          rec.cancelledAt = time;
        },
      },
      connect: () => {},
      disconnect: () => {},
    };
    return node as unknown as GainNode;
  }

  public async decodeAudioData(): Promise<AudioBuffer> {
    throw new Error('Corrupt audio buffer');
  }
}

function makeFakeAudioBuffer(duration: number): AudioBuffer {
  return {
    duration,
    length: Math.round(duration * 44100),
    sampleRate: 44100,
    numberOfChannels: 1,
    getChannelData: () => new Float32Array(0),
    copyFromChannel: () => {},
    copyToChannel: () => {},
  } as unknown as AudioBuffer;
}

function makePad(overrides: Partial<SoundPad> = {}): SoundPad {
  return {
    id: 'test-pad',
    slotIndex: 0,
    name: 'Test Pad',
    category: 'Voice',
    voiceBlob: new Blob(['v']),
    voiceFileName: 'v.wav',
    loopBlob: new Blob(['l']),
    loopFileName: 'l.wav',
    loopBpm: 120,
    defaultBars: 4,
    defaultRepeats: 2,
    duckLevel: 20,
    voiceGain: 1.0,
    loopGain: 0.9,
    loopMode: 'loop',
    builtin: true,
    ...overrides,
  };
}

function makeTrack(id: string, duration = 220, cutIn = 30, cutOut = 120): Track {
  return {
    id: id.padEnd(11, '0').slice(0, 11),
    title: `Title ${id}`,
    artist: `Artist ${id}`,
    channel: 'Channel',
    duration,
    language: 'Hindi',
    kind: 'dance',
    energy: 8,
    bpm: 120,
    vibes: ['dance'],
    cut: {
      in: cutIn,
      out: cutOut,
      source: 'gemini',
      confidence: 'high',
    },
    playable: true,
    playable_reason: null,
    waveform: null,
  };
}

describe('StingerEngine scheduler & MixerEngine stinger edge cases', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('schedules voice + loop across bars (4, 8) and repeats (1, 2, 4) with accurate clock times, ducking, first-bar pause, 1.5s prime, latency offset launch, and 150ms fade', () => {
    const combos: Array<{ bars: 4 | 8; repeats: 1 | 2 | 4 }> = [
      { bars: 4, repeats: 1 },
      { bars: 4, repeats: 2 },
      { bars: 8, repeats: 4 },
    ];

    for (const { bars, repeats } of combos) {
      const engine = new StingerEngine();
      const fakeCtx = new FakeAudioContext();
      engine.setAudioContextForTesting(fakeCtx as unknown as AudioContext);

      const pad = makePad({
        loopBpm: 120, // barSeconds = 240 / 120 = 2.0s
        defaultBars: bars,
        defaultRepeats: repeats,
        duckLevel: 20,
        loopMode: 'loop',
      });
      const decoded: DecodedPadBuffers = {
        voiceBuffer: makeFakeAudioBuffer(2.5),
        loopBuffer: makeFakeAudioBuffer(16.0),
      };

      const duckSteps: Array<{ t: number; v: number }> = [];
      const fadeSteps: Array<{ t: number; v: number }> = [];
      let pausedAtOffset: number | null = null;
      let primedAtOffset: number | null = null;
      let launchedAtOffset: number | null = null;
      let reportedLandCtxTime = 0;

      const t0 = fakeCtx.currentTime; // 10.0
      const startPerf = performance.now();

      const { landCtxTime, plan } = engine.scheduleLiveStinger({
        pad,
        decoded,
        barsOverride: bars,
        repeatsOverride: repeats,
        volumeControlAvailable: true,
        latencyOffsetMs: 250,
        onDuckStep: (v) => {
          duckSteps.push({ t: (performance.now() - startPerf) / 1000, v });
        },
        onFadeOutStep: (v) => {
          fadeSteps.push({ t: (performance.now() - startPerf) / 1000, v });
        },
        onPauseOutgoing: () => {
          pausedAtOffset = (performance.now() - startPerf) / 1000;
        },
        onPrimeIncoming: () => {
          primedAtOffset = (performance.now() - startPerf) / 1000;
        },
        onLaunchIncoming: (intended) => {
          launchedAtOffset = (performance.now() - startPerf) / 1000;
          reportedLandCtxTime = intended;
        },
      });

      // Voice starts at T0 + 1.0 = 11.0s
      expect(fakeCtx.sources[0].startedAt).toBeCloseTo(t0 + 1.0, 5);
      // Loop starts when voice ends: T0 + 1.0 + 2.5 = 13.5s
      const expectedLoopStart = t0 + 3.5;
      const expectedSingleLoop = bars * 2.0;
      const expectedTotalLoop = expectedSingleLoop * repeats;
      const expectedLandCtx = expectedLoopStart + expectedTotalLoop;

      expect(fakeCtx.sources[1].startedAt).toBeCloseTo(expectedLoopStart, 5);
      expect(fakeCtx.sources[1].stoppedAt).toBeCloseTo(expectedLandCtx, 5);
      expect(fakeCtx.sources[1].loop).toBe(true);
      expect(fakeCtx.sources[1].loopStart).toBe(0);
      expect(fakeCtx.sources[1].loopEnd).toBeCloseTo(expectedSingleLoop, 5);
      expect(landCtxTime).toBeCloseTo(expectedLandCtx, 5);

      // Loop gain has 150ms fade out at the end
      const loopGain = fakeCtx.gains[1];
      expect(loopGain.setValues[1].time).toBeCloseTo(expectedLandCtx - 0.15, 5);
      expect(loopGain.linearRamps[0].time).toBeCloseTo(expectedLandCtx, 5);
      expect(loopGain.linearRamps[0].value).toBeCloseTo(0.0001, 5);

      // Advance fake timers through the whole sequence
      vi.advanceTimersByTime((plan.landOffset + 2) * 1000);

      // Ducking completes at 1.5s to 20%
      expect(duckSteps[duckSteps.length - 1].t).toBeCloseTo(1.5, 2);
      expect(duckSteps[duckSteps.length - 1].v).toBe(20);

      // Outgoing deck faded to 0 and paused within first bar of loop (3.5s + 2.0s = 5.5s)
      expect(fadeSteps[fadeSteps.length - 1].v).toBe(0);
      expect(pausedAtOffset).not.toBeNull();
      expect(pausedAtOffset!).toBeLessThanOrEqual(3.5 + 2.0 + 0.001);

      // Incoming deck primed at landOffset - 1.5s
      expect(primedAtOffset).toBeCloseTo(plan.landOffset - 1.5, 2);

      // Launch called at landOffset - 0.250s (250ms latency offset)
      expect(launchedAtOffset).toBeCloseTo(plan.landOffset - 0.25, 2);
      expect(reportedLandCtxTime).toBeCloseTo(expectedLandCtx, 5);

      // Simulate player reporting PLAYING 250ms after launch -> lands within 10ms of intended time
      const simulatedPlayingTime = t0 + launchedAtOffset! + 0.25;
      const landingDriftMs = Math.abs((simulatedPlayingTime - expectedLandCtx) * 1000);
      expect(landingDriftMs).toBeLessThan(10);
    }
  });

  it('handles voice-only, loop-only, and loopMode "once" accurately', () => {
    const engine = new StingerEngine();
    const fakeCtx = new FakeAudioContext();
    engine.setAudioContextForTesting(fakeCtx as unknown as AudioContext);

    // 1. Voice-only
    const voiceOnlyPad = makePad({ loopBlob: null });
    const voiceOnlyPlan = engine.computePlan(voiceOnlyPad, {
      voiceBuffer: makeFakeAudioBuffer(2.0),
      loopBuffer: null,
    });
    expect(voiceOnlyPlan.voiceStartOffset).toBe(1.0);
    expect(voiceOnlyPlan.totalLoopDuration).toBe(0);
    expect(voiceOnlyPlan.landOffset).toBeCloseTo(3.0, 5);

    // 2. Loop-only (starts at T0 + 1.0 since there is no voice)
    const loopOnlyPad = makePad({ voiceBlob: null, loopBpm: 120, defaultBars: 4, defaultRepeats: 2 });
    const loopOnlyPlan = engine.computePlan(loopOnlyPad, {
      voiceBuffer: null,
      loopBuffer: makeFakeAudioBuffer(16.0),
    });
    expect(loopOnlyPlan.loopStartOffset).toBe(1.0);
    expect(loopOnlyPlan.totalLoopDuration).toBeCloseTo(16.0, 5);
    expect(loopOnlyPlan.landOffset).toBeCloseTo(17.0, 5);

    // 3. loopMode "once" (forces repeats = 1 and loop = false)
    const oncePad = makePad({
      loopBpm: 120,
      defaultBars: 4,
      defaultRepeats: 4,
      loopMode: 'once',
    });
    engine.scheduleLiveStinger({
      pad: oncePad,
      decoded: {
        voiceBuffer: makeFakeAudioBuffer(0.6),
        loopBuffer: makeFakeAudioBuffer(8.0),
      },
      volumeControlAvailable: true,
      latencyOffsetMs: 250,
      onDuckStep: () => {},
      onFadeOutStep: () => {},
      onPauseOutgoing: () => {},
      onPrimeIncoming: () => {},
      onLaunchIncoming: () => {},
    });

    const loopSource = fakeCtx.sources[1];
    expect(loopSource.loop).toBe(false);
    expect(loopSource.stoppedAt! - loopSource.startedAt!).toBeCloseTo(8.0, 5);
  });

  it('handles iOS hard-cut path (volumeControl = false) by pausing outgoing immediately at T0', () => {
    const engine = new StingerEngine();
    const fakeCtx = new FakeAudioContext();
    engine.setAudioContextForTesting(fakeCtx as unknown as AudioContext);

    let duckCalled = false;
    let pausedImmediately = false;

    engine.scheduleLiveStinger({
      pad: makePad(),
      decoded: {
        voiceBuffer: makeFakeAudioBuffer(1.5),
        loopBuffer: makeFakeAudioBuffer(8.0),
      },
      volumeControlAvailable: false,
      latencyOffsetMs: 250,
      onDuckStep: () => {
        duckCalled = true;
      },
      onFadeOutStep: () => {},
      onPauseOutgoing: () => {
        pausedImmediately = true;
      },
      onPrimeIncoming: () => {},
      onLaunchIncoming: () => {},
    });

    expect(pausedImmediately).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(duckCalled).toBe(false);
  });

  it('falls back to normal crossfade when song OUT is closer to video end than the stinger needs, or when audio fails to decode', async () => {
    const mixer = new MixerEngine();
    const fakeCtx = new FakeAudioContext();
    mixer.stinger.setAudioContextForTesting(fakeCtx as unknown as AudioContext);

    const pad = makePad({ id: 'pad-stinger', loopBpm: 100, defaultBars: 8 });
    mixer.updateConfig({
      crossfadeSeconds: 4,
      stingerLatencyMs: 250,
      pads: [pad],
    });

    // Attach mock players to deck A and B
    const { deckA, deckB } = mixer.getDecksForTesting();
    const makeMockPlayer = (dur: number): YTPlayerInstance => ({
      loadVideoById: () => {
        deckB.ytState = YT_STATE_PLAYING;
      },
      cueVideoById: () => {},
      playVideo: () => {},
      pauseVideo: () => {},
      stopVideo: () => {},
      seekTo: () => {},
      setVolume: () => {},
      getVolume: () => 100,
      mute: () => {},
      unMute: () => {},
      isMuted: () => false,
      getCurrentTime: () => 98,
      getDuration: () => dur,
      getPlayerState: () => YT_STATE_PLAYING,
      destroy: () => {},
    });

    (deckA as unknown as { player: YTPlayerInstance }).player = makeMockPlayer(100);
    (deckB as unknown as { player: YTPlayerInstance }).player = makeMockPlayer(200);

    // Case 1: OUT is 99s on a 100s video -> not enough tail for stinger -> falls back to crossfade
    const shortEndTrack = makeTrack('shortEnd111', 100, 20, 99);
    const nextTrack = makeTrack('nextTrack11', 200, 30, 120);

    mixer.loadSetItems([
      { type: 'transition', id: 'tr-1', padId: 'pad-stinger' },
      { type: 'track', id: 'tk-2', track: nextTrack, targetEnergy: 8 },
    ]);
    deckA.track = shortEndTrack;
    deckA.status = 'LIVE';
    mixer.setStartedForTesting(true, 'A');
    mixer.setVolumeControlForTesting(true);
    mixer.stinger.setBufferCacheForTesting('pad-stinger', {
      voiceBuffer: makeFakeAudioBuffer(2.0),
      loopBuffer: makeFakeAudioBuffer(19.2),
    });

    const p1 = mixer.triggerTransition(false);
    await vi.advanceTimersByTimeAsync(6000);
    await p1;

    const logs1 = mixer.getSnapshot().logs.map((l) => l.message);
    expect(logs1.some((m) => m.includes('STINGER SKIPPED'))).toBe(true);
    expect(logs1.some((m) => m.includes('CROSSFADE START'))).toBe(true);

    // Case 2: Pad audio fails to decode -> falls back to crossfade
    const corruptPad = makePad({ id: 'corrupt-pad' });
    mixer.updateConfig({
      crossfadeSeconds: 4,
      stingerLatencyMs: 250,
      pads: [corruptPad],
    });
    const track3 = makeTrack('thirdTrk111', 200, 25, 110);
    mixer.loadSetItems([
      { type: 'transition', id: 'tr-2', padId: 'corrupt-pad' },
      { type: 'track', id: 'tk-3', track: track3, targetEnergy: 8 },
    ]);
    deckA.track = nextTrack;
    deckA.status = 'LIVE';
    mixer.setStartedForTesting(true, 'A');

    const p2 = mixer.triggerTransition(false);
    await vi.advanceTimersByTimeAsync(6000);
    await p2;

    const logs2 = mixer.getSnapshot().logs.map((l) => l.message);
    expect(logs2.some((m) => m.includes('STINGER DECODE FAILED'))).toBe(true);
    expect(logs2.some((m) => m.includes('CROSSFADE START'))).toBe(true);
  });

  it('Recovers cleanly when incoming song errors during priming or when SKIP / manual crossfader interrupts a stinger', async () => {
    const mixer = new MixerEngine();
    const fakeCtx = new FakeAudioContext();
    mixer.stinger.setAudioContextForTesting(fakeCtx as unknown as AudioContext);

    const pad = makePad({ id: 'pad-ok', loopBpm: 120, defaultBars: 4, defaultRepeats: 1 });
    mixer.updateConfig({ crossfadeSeconds: 4, stingerLatencyMs: 250, pads: [pad] });
    mixer.stinger.setBufferCacheForTesting('pad-ok', {
      voiceBuffer: makeFakeAudioBuffer(1.0),
      loopBuffer: makeFakeAudioBuffer(8.0),
    });

    const { deckA, deckB } = mixer.getDecksForTesting();
    const mockPlayer = (): YTPlayerInstance => ({
      loadVideoById: () => {},
      cueVideoById: () => {},
      playVideo: () => {},
      pauseVideo: () => {},
      stopVideo: () => {},
      seekTo: () => {},
      setVolume: () => {},
      getVolume: () => 100,
      mute: () => {},
      unMute: () => {},
      isMuted: () => false,
      getCurrentTime: () => 50,
      getDuration: () => 220,
      getPlayerState: () => YT_STATE_PAUSED,
      destroy: () => {},
    });
    (deckA as unknown as { player: YTPlayerInstance }).player = mockPlayer();
    (deckB as unknown as { player: YTPlayerInstance }).player = mockPlayer();

    const song1 = makeTrack('songOne1111');
    const badSong = makeTrack('badSong1111');
    const fallbackSong = makeTrack('fallback111');

    mixer.loadSetItems([
      { type: 'transition', id: 'tr-a', padId: 'pad-ok' },
      { type: 'track', id: 'tk-bad', track: badSong, targetEnergy: 8 },
      { type: 'track', id: 'tk-fb', track: fallbackSong, targetEnergy: 8 },
    ]);
    deckA.track = song1;
    deckA.status = 'LIVE';
    mixer.setStartedForTesting(true, 'A');
    mixer.setVolumeControlForTesting(true);

    // Start stinger transition
    void mixer.triggerTransition(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(mixer.getSnapshot().deckB.status).toBe('STINGER');

    // Trigger error 150 on incoming Deck B while priming
    mixer.handleDeckError('B', 150, badSong);

    const snapAfterErr = mixer.getSnapshot();
    expect(snapAfterErr.liveDeckId).toBe('B');
    expect(snapAfterErr.deckB.track?.id).toBe(fallbackSong.id);
    expect(snapAfterErr.deckB.status).toBe('LIVE');
    expect(snapAfterErr.deckA.status).toBe('IDLE');

    // Now test manual crossfader abort during a stinger (100ms fade on Web Audio)
    const song4 = makeTrack('songFour111');
    mixer.loadSetItems([
      { type: 'transition', id: 'tr-b', padId: 'pad-ok' },
      { type: 'track', id: 'tk-4', track: song4, targetEnergy: 8 },
    ]);
    deckA.track = fallbackSong;
    deckA.status = 'LIVE';
    mixer.setStartedForTesting(true, 'A');

    void mixer.triggerTransition(false);
    await vi.advanceTimersByTimeAsync(200);

    mixer.setManualCrossfader(0.8);
    const snapManual = mixer.getSnapshot();
    expect(snapManual.mode).toBe('manual');
    expect(snapManual.deckB.status).toBe('LIVE');
    expect(snapManual.deckA.status).toBe('FADING OUT');
    // Verify Web Audio gain node had a 100ms ramp down scheduled
    expect(
      fakeCtx.gains.some((g) => g.cancelledAt !== null && g.linearRamps.length > 0)
    ).toBe(true);
  });
});
