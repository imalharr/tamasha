import type { Track } from '../lib/library';
import type { SetItem, SetTransitionItem } from '../lib/setBuilder';
import type { SoundPad } from '../lib/storage';
import { computeEqualPowerVolumes, formatClockTimestamp } from './clock';
import {
  DeckController,
  type DeckId,
  type DeckStatus,
  YT_STATE_BUFFERING,
  YT_STATE_PLAYING,
  YT_STATE_UNSTARTED,
  ytStateName,
} from './deck';
import { StingerEngine } from './stinger';

const MAIN_TICK_MS = 250;
const RAMP_TICK_MS = 100;
const STALL_TIMEOUT_SEC = 8;
const CAPABILITY_TEST_VOLUME = 37;
const CAPABILITY_WAIT_MS = 300;
const FATAL_YT_ERRORS = new Set([2, 5, 100, 101, 150]);

export interface DeckSnapshot {
  id: DeckId;
  track: Track | null;
  status: DeckStatus;
  volume: number;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
}

export interface LogEntry {
  id: string;
  time: string;
  message: string;
}

export interface CalibrationResult {
  measurementsMs: number[];
  medianMs: number;
}

export interface MixerStateSnapshot {
  started: boolean;
  finished: boolean;
  mode: 'auto' | 'manual';
  playFull: boolean;
  crossfader: number;
  liveDeckId: DeckId;
  deckA: DeckSnapshot;
  deckB: DeckSnapshot;
  queue: SetItem[];
  volumeControl: boolean | null;
  wakeLockActive: boolean;
  stalled: boolean;
  logs: LogEntry[];
  secondsUntilTransition: number | null;
  nextTransitionLabel: string;
  stingerLatencyMs: number;
}

export class MixerEngine {
  private deckA: DeckController;
  private deckB: DeckController;
  public readonly stinger: StingerEngine;

  private started = false;
  private finished = false;
  private mode: 'auto' | 'manual' = 'auto';
  private playFull = false;
  private crossfader = 0;
  private liveDeckId: DeckId = 'A';
  private queue: SetItem[] = [];
  private padsMap = new Map<string, SoundPad>();

  private crossfadeSeconds = 6;
  private stingerLatencyMs = 250;
  private volumeControl: boolean | null = null;
  private wakeLockSentinel: WakeLockSentinel | null = null;
  private wakeLockActive = false;
  private stalled = false;
  private stallStartMs: number | null = null;

  private logs: LogEntry[] = [];
  private logCounter = 0;
  private listeners = new Set<(snap: MixerStateSnapshot) => void>();
  private onBadTrackCallback: ((trackId: string) => void) | null = null;

  private mainIntervalId: ReturnType<typeof setInterval> | null = null;
  private rampIntervalId: ReturnType<typeof setInterval> | null = null;
  private rehearseStopTimerId: ReturnType<typeof setTimeout> | null = null;
  private rehearsing = false;
  private rehearseStartSecOverride: number | null = null;
  private transitioning = false;
  private activeStingerIncomingId: DeckId | null = null;

  public constructor() {
    this.stinger = new StingerEngine();
    this.deckA = new DeckController('A', {
      onStateChange: (id, st) => this.handleDeckStateChange(id, st),
      onError: (id, code, trk) => this.handleDeckError(id, code, trk),
    });
    this.deckB = new DeckController('B', {
      onStateChange: (id, st) => this.handleDeckStateChange(id, st),
      onError: (id, code, trk) => this.handleDeckError(id, code, trk),
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && this.started && !this.finished) {
          void this.requestWakeLock();
        }
      });
    }
  }

  public getDecksForTesting(): { deckA: DeckController; deckB: DeckController } {
    return { deckA: this.deckA, deckB: this.deckB };
  }

  public setVolumeControlForTesting(val: boolean): void {
    this.volumeControl = val;
  }

  public setStartedForTesting(val: boolean, liveDeckId: DeckId = 'A'): void {
    this.started = val;
    this.finished = false;
    this.liveDeckId = liveDeckId;
  }

  public subscribe(listener: (snap: MixerStateSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public setOnBadTrack(cb: (trackId: string) => void): void {
    this.onBadTrackCallback = cb;
  }

  public updateConfig(params: {
    crossfadeSeconds: number;
    stingerLatencyMs: number;
    stingerLevel?: number;
    pads: SoundPad[];
  }): void {
    this.crossfadeSeconds = Math.max(1, Math.min(15, params.crossfadeSeconds));
    this.stingerLatencyMs = Math.max(0, Math.min(800, params.stingerLatencyMs));
    if (typeof params.stingerLevel === 'number') {
      this.stinger.setStingerLevel(params.stingerLevel);
    }
    this.padsMap.clear();
    for (const p of params.pads) {
      this.padsMap.set(p.id, p);
    }
  }

  public loadSetItems(items: SetItem[]): void {
    this.stopAll();
    this.rehearsing = false;
    this.rehearseStartSecOverride = null;
    this.queue = [...items];
    this.started = false;
    this.finished = false;
    this.stalled = false;
    this.mode = 'auto';
    this.liveDeckId = 'A';
    this.crossfader = 0;

    const firstTrack = this.peekFirstTrack(this.queue);
    const remainingAfterFirst = this.removeFirstTrackFromList(this.queue);
    const secondTrack = this.peekFirstTrack(remainingAfterFirst);

    this.deckA.track = firstTrack;
    this.deckA.status = firstTrack ? 'CUED' : 'IDLE';
    this.deckA.volume = 100;

    this.deckB.track = secondTrack;
    this.deckB.status = secondTrack ? 'CUED' : 'IDLE';
    this.deckB.volume = 0;

    this.log('SET LOADED: ready to start');
    this.emit();
  }

  public async startSet(
    containerA: HTMLElement,
    containerB: HTMLElement,
    initialStartSecondsOverride?: number
  ): Promise<void> {
    if (this.started) return;

    this.stinger.ensureContext();
    await this.requestWakeLock();

    const firstTrack = this.popNextTrackFromQueue();
    if (!firstTrack) {
      this.log('QUEUE EMPTY: cannot start set');
      return;
    }

    this.started = true;
    this.finished = false;
    this.liveDeckId = 'A';
    this.crossfader = 0;
    this.mode = 'auto';

    this.log('INITIALIZING YOUTUBE DECKS A & B');
    await Promise.all([
      this.deckA.initPlayer(containerA),
      this.deckB.initPlayer(containerB),
    ]);

    await this.runVolumeCapabilityTest();

    const startSec =
      typeof initialStartSecondsOverride === 'number'
        ? initialStartSecondsOverride
        : this.rehearseStartSecOverride !== null
          ? this.rehearseStartSecOverride
          : firstTrack.cut.in;
    this.rehearseStartSecOverride = null;

    this.deckA.status = 'LIVE';
    this.log(
      `START DECK A: "${firstTrack.title}" at IN=${startSec.toFixed(1)}s`
    );
    this.deckA.loadAndPlay(firstTrack, startSec, 100);

    this.cueUpcomingTrackOnDeck('B');
    this.startMainLoop();
    this.emit();
  }

  public async calibrateStingerLatency(
    track: Track,
    containerEl: HTMLElement
  ): Promise<CalibrationResult> {
    this.log(`CALIBRATE LATENCY: starting 5 silent rounds using "${track.title}"`);
    const probeDeck = new DeckController('B', {
      onStateChange: () => {},
      onError: () => {},
    });

    await probeDeck.initPlayer(containerEl);
    probeDeck.mute();
    probeDeck.setVolume(0);
    probeDeck.cueTrack(track, track.cut.in);
    await new Promise<void>((r) => globalThis.setTimeout(r, 400));

    // Initial warm-up play/pause so network buffer is primed
    probeDeck.play();
    await probeDeck.waitForPlaying(4000);
    probeDeck.pause();
    probeDeck.seekTo(track.cut.in);
    await new Promise<void>((r) => globalThis.setTimeout(r, 350));

    const measurementsMs: number[] = [];
    for (let round = 1; round <= 5; round++) {
      probeDeck.ytState = YT_STATE_UNSTARTED;
      const tStart = performance.now();
      probeDeck.play();
      const started = await probeDeck.waitForPlaying(3500);
      const elapsed = started
        ? Math.max(20, Math.min(800, Math.round(performance.now() - tStart)))
        : 250;
      measurementsMs.push(elapsed);
      this.log(`CALIBRATE ROUND ${round}/5: ${elapsed}ms`);
      probeDeck.pause();
      probeDeck.seekTo(track.cut.in);
      await new Promise<void>((r) => globalThis.setTimeout(r, 280));
    }

    probeDeck.stop();
    probeDeck.destroy();
    containerEl.innerHTML = '';

    const sorted = [...measurementsMs].sort((a, b) => a - b);
    const medianMs = sorted[Math.floor(sorted.length / 2)];
    this.stingerLatencyMs = medianMs;
    this.log(
      `CALIBRATE COMPLETE: measurements=[${measurementsMs.join(', ')}]ms -> median=${medianMs}ms`
    );
    this.emit();

    return { measurementsMs, medianMs };
  }

  public prepareRehearsal(songA: Track, songB: Track, pad: SoundPad): number {
    this.stopAll();
    const startAtA = Math.max(songA.cut.in, songA.cut.out - 25);
    const items: SetItem[] = [
      {
        type: 'track',
        id: `rehearse-a-${songA.id}`,
        track: songA,
        targetEnergy: songA.energy,
      },
      {
        type: 'transition',
        id: `rehearse-stinger-${pad.id}`,
        padId: pad.id,
        bars: pad.defaultBars,
        repeats: pad.defaultRepeats,
      },
      {
        type: 'track',
        id: `rehearse-b-${songB.id}`,
        track: songB,
        targetEnergy: songB.energy,
      },
    ];
    this.loadSetItems(items);
    this.rehearsing = true;
    this.rehearseStartSecOverride = startAtA;
    this.log(
      `REHEARSE PREPARED: "${songA.title}" (last 25s before OUT, starts at ${startAtA.toFixed(1)}s) -> Pad "${pad.name}" -> "${songB.title}" (15s)`
    );
    this.emit();
    return startAtA;
  }

  private async runVolumeCapabilityTest(): Promise<void> {
    this.deckA.setVolume(CAPABILITY_TEST_VOLUME);
    await new Promise<void>((r) => globalThis.setTimeout(r, CAPABILITY_WAIT_MS));
    const reported = this.deckA.getRawVolume();
    if (reported === CAPABILITY_TEST_VOLUME) {
      this.volumeControl = true;
      this.deckA.setVolume(100);
      this.log('VOLUME CONTROL VERIFIED: smooth equal-power fades active');
    } else {
      this.volumeControl = false;
      this.deckA.setVolume(100);
      this.log('VOLUME CONTROL UNAVAILABLE: using hard cuts');
    }
  }

  private async requestWakeLock(): Promise<void> {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) {
      this.wakeLockActive = false;
      this.log('WAKE LOCK UNAVAILABLE: browser does not support navigator.wakeLock');
      this.emit();
      return;
    }
    try {
      this.wakeLockSentinel = await navigator.wakeLock.request('screen');
      this.wakeLockActive = true;
      this.wakeLockSentinel.addEventListener('release', () => {
        this.wakeLockActive = false;
        this.emit();
      });
      this.log('WAKE LOCK ACQUIRED');
    } catch {
      this.wakeLockActive = false;
      this.log('WAKE LOCK UNAVAILABLE: request denied');
    }
    this.emit();
  }

  private releaseWakeLock(): void {
    if (this.wakeLockSentinel) {
      void this.wakeLockSentinel.release();
      this.wakeLockSentinel = null;
    }
    this.wakeLockActive = false;
  }

  private getDeck(id: DeckId): DeckController {
    return id === 'A' ? this.deckA : this.deckB;
  }

  private getOtherDeckId(id: DeckId): DeckId {
    return id === 'A' ? 'B' : 'A';
  }

  private peekFirstTrack(list: SetItem[]): Track | null {
    for (const item of list) {
      if (item.type === 'track') return item.track;
    }
    return null;
  }

  private removeFirstTrackFromList(list: SetItem[]): SetItem[] {
    const idx = list.findIndex((i) => i.type === 'track');
    if (idx === -1) return list;
    return list.slice(idx + 1);
  }

  private popNextTrackFromQueue(): Track | null {
    while (this.queue.length > 0 && this.queue[0].type === 'transition') {
      this.queue.shift();
    }
    const next = this.queue.shift();
    if (next && next.type === 'track') {
      return next.track;
    }
    return null;
  }

  private peekPendingStinger(): SetTransitionItem | null {
    if (this.queue.length > 0 && this.queue[0].type === 'transition') {
      return this.queue[0];
    }
    return null;
  }

  private cueUpcomingTrackOnDeck(deckId: DeckId): void {
    const deck = this.getDeck(deckId);
    const nextTrack = this.peekFirstTrack(this.queue);
    if (nextTrack) {
      deck.cueTrack(nextTrack, nextTrack.cut.in);
      this.log(
        `CUED DECK ${deckId}: "${nextTrack.title}" (IN=${nextTrack.cut.in.toFixed(1)}s)`
      );
    } else {
      deck.track = null;
      deck.status = 'IDLE';
      deck.setVolume(0);
    }
  }

  private startMainLoop(): void {
    if (this.mainIntervalId !== null) {
      globalThis.clearInterval(this.mainIntervalId);
    }
    this.mainIntervalId = globalThis.setInterval(() => {
      this.tick();
    }, MAIN_TICK_MS);
  }

  public tick(): void {
    if (!this.started || this.finished) return;

    const liveDeck = this.getDeck(this.liveDeckId);
    if (!liveDeck.track) return;

    if (
      liveDeck.ytState === YT_STATE_UNSTARTED ||
      liveDeck.ytState === YT_STATE_BUFFERING
    ) {
      if (this.stallStartMs === null) {
        this.stallStartMs = performance.now();
      } else if (
        !this.stalled &&
        (performance.now() - this.stallStartMs) / 1000 >= STALL_TIMEOUT_SEC
      ) {
        this.stalled = true;
        this.log(`STALL on Deck ${this.liveDeckId} (> ${STALL_TIMEOUT_SEC}s buffering)`);
      }
    } else {
      this.stallStartMs = null;
      if (this.stalled) {
        this.stalled = false;
      }
    }

    if (this.mode === 'auto' && !this.transitioning) {
      const cur = liveDeck.getCurrentTime();
      const dur = liveDeck.getDuration();
      const outPoint = this.playFull ? dur : Math.min(liveDeck.track.cut.out, dur);
      const pendingStinger = this.peekPendingStinger();
      const leadTime = pendingStinger ? 2.5 : this.crossfadeSeconds;

      if (cur > 0 && outPoint > 0 && cur >= outPoint - leadTime) {
        const intendedStart = outPoint - leadTime;
        const drift = cur - intendedStart;
        this.log(
          `AUTO TRIGGER reached at ${cur.toFixed(2)}s (intended ${intendedStart.toFixed(2)}s, drift ${drift >= 0 ? '+' : ''}${drift.toFixed(2)}s)`
        );
        void this.triggerTransition(false);
      }
    }

    this.emit();
  }

  public skipNow(): void {
    if (!this.started || this.finished) return;
    this.log('MANUAL SKIP requested');
    if (this.activeStingerIncomingId !== null) {
      // Abort active stinger with 100ms fade and immediately promote incoming deck
      this.stinger.cancelActive(true);
      const incomingId = this.activeStingerIncomingId;
      const outgoingId = this.getOtherDeckId(incomingId);
      this.activeStingerIncomingId = null;
      this.transitioning = false;
      const outDeck = this.getDeck(outgoingId);
      const inDeck = this.getDeck(incomingId);
      if (inDeck.track) {
        inDeck.unMute();
        inDeck.loadAndPlay(inDeck.track, inDeck.track.cut.in, 100);
        this.completeTransition(outDeck, inDeck);
        return;
      }
    }
    void this.triggerTransition(true);
  }

  public setPlayFull(val: boolean): void {
    this.playFull = val;
    this.log(`PLAY FULL ${val ? 'ENABLED' : 'DISABLED'}`);
    this.emit();
  }

  public setAutoMode(): void {
    this.mode = 'auto';
    this.crossfader = this.liveDeckId === 'A' ? 0 : 1;
    const { volumeA, volumeB } = computeEqualPowerVolumes(this.crossfader);
    this.deckA.setVolume(volumeA);
    this.deckB.setVolume(volumeB);
    this.deckA.status = this.liveDeckId === 'A' ? 'LIVE' : this.deckA.track ? 'CUED' : 'IDLE';
    this.deckB.status = this.liveDeckId === 'B' ? 'LIVE' : this.deckB.track ? 'CUED' : 'IDLE';
    this.log(`MODE: AUTO (snapped crossfader to Deck ${this.liveDeckId})`);
    this.emit();
  }

  public setManualCrossfader(value: number): void {
    const clamped = Math.max(0, Math.min(1, value));
    if (this.mode !== 'manual') {
      this.mode = 'manual';
      this.cancelAutoRamp();
      this.stinger.cancelActive(true);
      this.activeStingerIncomingId = null;
      this.transitioning = false;
      this.log('MANUAL TAKEOVER: crossfader moved');
    }

    this.crossfader = clamped;
    const { volumeA, volumeB } = computeEqualPowerVolumes(clamped);
    this.deckA.unMute();
    this.deckB.unMute();
    this.deckA.setVolume(volumeA);
    this.deckB.setVolume(volumeB);

    if (volumeA > 0 && this.deckA.track && this.deckA.ytState !== YT_STATE_PLAYING) {
      this.deckA.play();
    }
    if (volumeB > 0 && this.deckB.track && this.deckB.ytState !== YT_STATE_PLAYING) {
      this.deckB.play();
    }

    if (clamped < 0.05) {
      this.liveDeckId = 'A';
      if (this.deckA.track) this.deckA.status = 'LIVE';
      if (this.deckB.track) this.deckB.status = 'CUED';
    } else if (clamped > 0.95) {
      this.liveDeckId = 'B';
      if (this.deckB.track) this.deckB.status = 'LIVE';
      if (this.deckA.track) this.deckA.status = 'CUED';
    } else {
      if (this.deckA.track) {
        this.deckA.status = clamped < 0.5 ? 'LIVE' : 'FADING OUT';
      }
      if (this.deckB.track) {
        this.deckB.status = clamped >= 0.5 ? 'LIVE' : 'FADING IN';
      }
      this.liveDeckId = clamped < 0.5 ? 'A' : 'B';
    }

    this.emit();
  }

  public setDeckVolume(deckId: DeckId, vol: number): void {
    const deck = this.getDeck(deckId);
    deck.setVolume(vol);
    this.emit();
  }

  private cancelAutoRamp(): void {
    if (this.rampIntervalId !== null) {
      globalThis.clearInterval(this.rampIntervalId);
      this.rampIntervalId = null;
    }
  }

  public async triggerTransition(isSkip: boolean): Promise<void> {
    if (this.transitioning) {
      this.cancelAutoRamp();
      this.stinger.cancelActive(true);
      this.activeStingerIncomingId = null;
    }
    this.transitioning = true;

    const outgoingId = this.liveDeckId;
    const incomingId = this.getOtherDeckId(outgoingId);
    const outgoingDeck = this.getDeck(outgoingId);
    const incomingDeck = this.getDeck(incomingId);

    const pendingStinger = this.peekPendingStinger();
    if (pendingStinger) {
      this.queue.shift();
    }

    const nextTrack = this.popNextTrackFromQueue();
    if (!nextTrack) {
      outgoingDeck.stop();
      this.finishSet();
      return;
    }

    if (!incomingDeck.track || incomingDeck.track.id !== nextTrack.id) {
      incomingDeck.cueTrack(nextTrack, nextTrack.cut.in);
    }

    if (pendingStinger && !isSkip) {
      const pad = this.padsMap.get(pendingStinger.padId);
      if (pad) {
        try {
          const decoded = await this.stinger.decodePad(pad);
          const plan = this.stinger.computePlan(
            pad,
            decoded,
            pendingStinger.bars,
            pendingStinger.repeats
          );

          // Check if outgoing song OUT is too close to the end of the video to support the stinger tail
          if (outgoingDeck.track && this.volumeControl !== false) {
            const vidDur = outgoingDeck.getDuration();
            const outPt = outgoingDeck.track.cut.out;
            const neededAfterT0 = plan.loopStartOffset + plan.barSeconds;
            const availableAfterT0 = vidDur - (outPt - plan.totalLeadSeconds);
            if (vidDur > 0 && availableAfterT0 < neededAfterT0) {
              this.log(
                `STINGER SKIPPED: outgoing video ends ${availableAfterT0.toFixed(1)}s after T0 (needs ${neededAfterT0.toFixed(1)}s), falling back to crossfade`
              );
              await this.runStandardCrossfade(outgoingDeck, incomingDeck);
              return;
            }
          }

          await this.runStingerSequence(
            outgoingDeck,
            incomingDeck,
            pad,
            decoded,
            pendingStinger.bars,
            pendingStinger.repeats
          );
          return;
        } catch (err) {
          this.log(
            `STINGER DECODE FAILED (${err instanceof Error ? err.message : 'error'}): falling back to crossfade`
          );
        }
      }
    }

    await this.runStandardCrossfade(outgoingDeck, incomingDeck);
  }

  private async runStingerSequence(
    outgoingDeck: DeckController,
    incomingDeck: DeckController,
    pad: SoundPad,
    decoded: Awaited<ReturnType<StingerEngine['decodePad']>>,
    barsOverride?: 4 | 8,
    repeatsOverride?: 1 | 2 | 4
  ): Promise<void> {
    this.log(`STINGER START: "${pad.name}" between Deck ${outgoingDeck.id} and Deck ${incomingDeck.id}`);
    outgoingDeck.status = 'STINGER';
    incomingDeck.status = 'STINGER';
    this.activeStingerIncomingId = incomingDeck.id;
    this.emit();

    const nextTrack = incomingDeck.track!;
    this.stinger.scheduleLiveStinger({
      pad,
      decoded,
      barsOverride,
      repeatsOverride,
      volumeControlAvailable: this.volumeControl !== false,
      latencyOffsetMs: this.stingerLatencyMs,
      onDuckStep: (v) => {
        outgoingDeck.setVolume(v);
        this.emit();
      },
      onFadeOutStep: (v) => {
        outgoingDeck.setVolume(v);
        this.emit();
      },
      onPauseOutgoing: () => {
        outgoingDeck.setVolume(0);
        outgoingDeck.pause();
        outgoingDeck.status = 'IDLE';
        this.emit();
      },
      onPrimeIncoming: () => {
        if (this.activeStingerIncomingId !== incomingDeck.id) return;
        this.log(`PRIMING DECK ${incomingDeck.id} muted for stinger landing`);
        incomingDeck.mute();
        incomingDeck.play();
        void incomingDeck.waitForPlaying(1200).then((started) => {
          if (started && this.activeStingerIncomingId === incomingDeck.id) {
            incomingDeck.pause();
            incomingDeck.seekTo(nextTrack.cut.in);
            incomingDeck.unMute();
            incomingDeck.setVolume(0);
          }
        });
      },
      onLaunchIncoming: (intendedLandCtxTime) => {
        if (this.activeStingerIncomingId !== incomingDeck.id) return;
        incomingDeck.unMute();
        incomingDeck.setVolume(100);
        incomingDeck.play();
        void incomingDeck.waitForPlaying(3000).then(() => {
          if (this.activeStingerIncomingId !== incomingDeck.id) return;
          const actualCtxTime = this.stinger.getCurrentCtxTime();
          const driftMs = Math.round((actualCtxTime - intendedLandCtxTime) * 1000);
          this.log(
            `STINGER LANDED on Deck ${incomingDeck.id}: drift ${driftMs >= 0 ? '+' : ''}${driftMs}ms`
          );
          this.activeStingerIncomingId = null;
          this.completeTransition(outgoingDeck, incomingDeck);

          if (this.rehearsing) {
            if (this.rehearseStopTimerId !== null) {
              globalThis.clearTimeout(this.rehearseStopTimerId);
            }
            this.rehearseStopTimerId = globalThis.setTimeout(() => {
              this.rehearsing = false;
              this.log(
                `REHEARSE COMPLETE: stopped "${nextTrack.title}" after 15s (check drift line above)`
              );
              this.finishSet();
              this.deckA.pause();
              this.deckB.pause();
              this.emit();
            }, 15000);
          }
        });
      },
    });
  }

  private async runStandardCrossfade(
    outgoingDeck: DeckController,
    incomingDeck: DeckController
  ): Promise<void> {
    const nextTrack = incomingDeck.track!;

    if (this.volumeControl === false) {
      this.log(`HARD CUT: Deck ${outgoingDeck.id} -> Deck ${incomingDeck.id} ("${nextTrack.title}")`);
      outgoingDeck.pause();
      outgoingDeck.setVolume(0);
      incomingDeck.setVolume(100);
      incomingDeck.loadAndPlay(nextTrack, nextTrack.cut.in, 100);
      await incomingDeck.waitForPlaying(4000);
      this.completeTransition(outgoingDeck, incomingDeck);
      return;
    }

    this.log(
      `CROSSFADE START (${this.crossfadeSeconds}s): Deck ${outgoingDeck.id} -> Deck ${incomingDeck.id} ("${nextTrack.title}")`
    );
    outgoingDeck.status = 'FADING OUT';
    incomingDeck.status = 'FADING IN';
    incomingDeck.setVolume(0);
    incomingDeck.loadAndPlay(nextTrack, nextTrack.cut.in, 0);
    this.emit();

    const playStarted = await incomingDeck.waitForPlaying(4500);
    if (!playStarted) {
      this.log(`WARNING: Deck ${incomingDeck.id} slow to report PLAYING, starting ramp anyway`);
    } else {
      this.log(`DECK ${incomingDeck.id} reported PLAYING, beginning equal-power volume ramp`);
    }

    const totalMs = this.crossfadeSeconds * 1000;
    const startTime = performance.now();
    const loggedMilestones = new Set<number>();

    await new Promise<void>((resolve) => {
      this.rampIntervalId = globalThis.setInterval(() => {
        if (this.mode !== 'auto') {
          this.cancelAutoRamp();
          resolve();
          return;
        }
        const elapsed = performance.now() - startTime;
        const p = Math.max(0, Math.min(1, elapsed / totalMs));

        const angle = (p * Math.PI) / 2;
        const outVol = Math.round(Math.cos(angle) * 100);
        const inVol = Math.round(Math.sin(angle) * 100);

        outgoingDeck.setVolume(outVol);
        incomingDeck.setVolume(inVol);
        this.crossfader = outgoingDeck.id === 'A' ? p : 1 - p;

        for (const m of [25, 50, 75]) {
          if (p * 100 >= m && !loggedMilestones.has(m)) {
            loggedMilestones.add(m);
            this.log(
              `RAMP ${m}%: Deck ${outgoingDeck.id}=${outVol}% / Deck ${incomingDeck.id}=${inVol}%`
            );
          }
        }

        this.emit();

        if (p >= 1) {
          this.cancelAutoRamp();
          resolve();
        }
      }, RAMP_TICK_MS);
    });

    if (this.mode === 'auto') {
      this.completeTransition(outgoingDeck, incomingDeck);
    }
  }

  private completeTransition(
    outgoingDeck: DeckController,
    incomingDeck: DeckController
  ): void {
    outgoingDeck.pause();
    outgoingDeck.setVolume(0);
    outgoingDeck.status = 'IDLE';

    incomingDeck.setVolume(100);
    incomingDeck.status = 'LIVE';
    this.liveDeckId = incomingDeck.id;
    this.crossfader = incomingDeck.id === 'A' ? 0 : 1;
    this.transitioning = false;
    this.activeStingerIncomingId = null;

    this.log(`TRANSITION COMPLETE: Deck ${incomingDeck.id} is now LIVE`);
    this.cueUpcomingTrackOnDeck(outgoingDeck.id);
    this.emit();
  }

  private finishSet(): void {
    this.finished = true;
    this.transitioning = false;
    this.activeStingerIncomingId = null;
    this.cancelAutoRamp();
    this.stinger.cancelActive(false);
    if (this.mainIntervalId !== null) {
      globalThis.clearInterval(this.mainIntervalId);
      this.mainIntervalId = null;
    }
    this.deckA.status = 'IDLE';
    this.deckB.status = 'IDLE';
    this.releaseWakeLock();
    this.log('SET FINISHED');
    this.emit();
  }

  public stopAll(): void {
    this.cancelAutoRamp();
    this.stinger.cancelActive(false);
    this.activeStingerIncomingId = null;
    if (this.mainIntervalId !== null) {
      globalThis.clearInterval(this.mainIntervalId);
      this.mainIntervalId = null;
    }
    if (this.rehearseStopTimerId !== null) {
      globalThis.clearTimeout(this.rehearseStopTimerId);
      this.rehearseStopTimerId = null;
    }
    this.deckA.stop();
    this.deckB.stop();
    this.releaseWakeLock();
    this.started = false;
    this.transitioning = false;
    this.emit();
  }

  private handleDeckStateChange(deckId: DeckId, state: number): void {
    this.log(`DECK ${deckId} state -> ${ytStateName(state)}`);
    this.emit();
  }

  public handleDeckError(deckId: DeckId, code: number, track: Track | null): void {
    const vid = track?.id ?? 'unknown';
    this.log(`ERROR on Deck ${deckId}: code ${code} (video ${vid})`);
    if (FATAL_YT_ERRORS.has(code) && track?.id && this.onBadTrackCallback) {
      this.onBadTrackCallback(track.id);
    }
    if (this.started && !this.finished) {
      if (this.activeStingerIncomingId === deckId) {
        // Incoming song failed while priming during a stinger
        this.log(
          `STINGER ABORTED: incoming Deck ${deckId} failed during prime, stopping loop and skipping to next song`
        );
        this.stinger.cancelActive(true);
        this.activeStingerIncomingId = null;
        this.transitioning = false;
        const nextCandidate = this.popNextTrackFromQueue();
        const outDeck = this.getDeck(this.liveDeckId);
        const inDeck = this.getDeck(deckId);
        if (nextCandidate) {
          inDeck.unMute();
          inDeck.loadAndPlay(nextCandidate, nextCandidate.cut.in, 100);
          this.completeTransition(outDeck, inDeck);
        } else {
          outDeck.stop();
          this.finishSet();
        }
        return;
      }

      if (deckId === this.liveDeckId) {
        this.log(`Skipping failed track "${track?.title ?? vid}" on live Deck ${deckId}`);
        void this.triggerTransition(true);
      } else {
        this.log(`Replacing failed cued track "${track?.title ?? vid}" on Deck ${deckId}`);
        this.popNextTrackFromQueue();
        this.cueUpcomingTrackOnDeck(deckId);
      }
    }
    this.emit();
  }

  public reorderQueue(fromIndex: number, toIndex: number): void {
    if (
      fromIndex < 0 ||
      fromIndex >= this.queue.length ||
      toIndex < 0 ||
      toIndex >= this.queue.length
    ) {
      return;
    }
    const next = [...this.queue];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    this.queue = next;
    this.syncCuedDeckWithQueueTop();
    this.emit();
  }

  public removeQueueItem(index: number): void {
    if (index < 0 || index >= this.queue.length) return;
    this.queue = this.queue.filter((_, i) => i !== index);
    this.syncCuedDeckWithQueueTop();
    this.emit();
  }

  public playQueueItemNow(index: number): void {
    if (index < 0 || index >= this.queue.length) return;
    const target = this.queue[index];
    if (target.type !== 'track') return;
    const remaining = this.queue.filter((_, i) => i !== index);
    this.queue = [target, ...remaining];
    this.syncCuedDeckWithQueueTop();
    if (this.started && !this.finished) {
      void this.triggerTransition(true);
    }
  }

  public insertTransitionBeforeNext(padId: string): void {
    if (this.queue.length > 0 && this.queue[0].type === 'transition') {
      this.queue[0] = {
        ...this.queue[0],
        padId,
      };
    } else {
      this.queue.unshift({
        type: 'transition',
        id: `live-trans-${Date.now()}`,
        padId,
      });
    }
    const pad = this.padsMap.get(padId);
    this.log(`QUEUED STINGER "${pad?.name ?? padId}" before next song`);
    this.emit();
  }

  public appendTrackToQueue(track: Track): void {
    this.queue.push({
      type: 'track',
      id: `live-track-${track.id}-${Date.now()}`,
      track,
      targetEnergy: track.energy,
    });
    this.log(`ADDED TO QUEUE: "${track.title}"`);
    this.syncCuedDeckWithQueueTop();
    this.emit();
  }

  private syncCuedDeckWithQueueTop(): void {
    if (!this.started || this.finished || this.transitioning) return;
    const idleId = this.getOtherDeckId(this.liveDeckId);
    const idleDeck = this.getDeck(idleId);
    const topTrack = this.peekFirstTrack(this.queue);
    if (topTrack && idleDeck.track?.id !== topTrack.id) {
      idleDeck.cueTrack(topTrack, topTrack.cut.in);
    } else if (!topTrack) {
      idleDeck.track = null;
      idleDeck.status = 'IDLE';
    }
  }

  public log(message: string): void {
    this.logCounter += 1;
    this.logs.push({
      id: `log-${this.logCounter}`,
      time: formatClockTimestamp(),
      message,
    });
  }

  public formatDiagnosticsLog(): string {
    const snap = this.getSnapshot();
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown';
    const driftLines = snap.logs
      .filter((l) => l.message.includes('drift'))
      .map((l) => `  [${l.time}] ${l.message}`);

    const headerLines = [
      '=== TAMASHA DIAGNOSTICS LOG ===',
      `Exported: ${new Date().toISOString()}`,
      `User-Agent: ${ua}`,
      `Capabilities: volumeControl=${snap.volumeControl === null ? 'untested' : snap.volumeControl ? 'yes' : 'no'}, wakeLock=${snap.wakeLockActive ? 'yes' : 'no'}`,
      `Settings: crossfadeSeconds=${this.crossfadeSeconds}s, stingerLatencyOffset=${this.stingerLatencyMs}ms, stingerLevel=${this.stinger.getStingerLevel()}`,
      `Stinger / Auto Drift Summary (${driftLines.length} events):`,
      ...(driftLines.length > 0 ? driftLines : ['  (no drift events recorded yet)']),
      '=== FULL EVENT LOG ===',
    ];

    const bodyLines = snap.logs.map((entry) => `${entry.time}  ${entry.message}`);
    return [...headerLines, ...bodyLines].join('\n');
  }

  public getSnapshot(): MixerStateSnapshot {
    const liveDeck = this.getDeck(this.liveDeckId);
    let secondsUntilTransition: number | null = null;
    if (this.started && !this.finished && liveDeck.track) {
      const cur = liveDeck.getCurrentTime();
      const dur = liveDeck.getDuration();
      const outPoint = this.playFull ? dur : Math.min(liveDeck.track.cut.out, dur);
      secondsUntilTransition = Math.max(0, outPoint - cur);
    }

    const pendingStinger = this.peekPendingStinger();
    const nextPad = pendingStinger ? this.padsMap.get(pendingStinger.padId) : null;
    const nextTransitionLabel = nextPad
      ? `${nextPad.category.toLowerCase()} (${nextPad.name})`
      : 'crossfade';

    return {
      started: this.started,
      finished: this.finished,
      mode: this.mode,
      playFull: this.playFull,
      crossfader: this.crossfader,
      liveDeckId: this.liveDeckId,
      deckA: {
        id: 'A',
        track: this.deckA.track,
        status: this.deckA.status,
        volume: this.deckA.volume,
        currentTime: this.deckA.getCurrentTime(),
        duration: this.deckA.getDuration(),
        isPlaying: this.deckA.ytState === YT_STATE_PLAYING,
      },
      deckB: {
        id: 'B',
        track: this.deckB.track,
        status: this.deckB.status,
        volume: this.deckB.volume,
        currentTime: this.deckB.getCurrentTime(),
        duration: this.deckB.getDuration(),
        isPlaying: this.deckB.ytState === YT_STATE_PLAYING,
      },
      queue: [...this.queue],
      volumeControl: this.volumeControl,
      wakeLockActive: this.wakeLockActive,
      stalled: this.stalled,
      logs: [...this.logs],
      secondsUntilTransition,
      nextTransitionLabel,
      stingerLatencyMs: this.stingerLatencyMs,
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }
}
