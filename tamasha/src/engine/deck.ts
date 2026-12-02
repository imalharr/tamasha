import type { Track } from '../lib/library';
import { loadYouTubeApi, type YTPlayerInstance } from './ytLoader';

export type DeckId = 'A' | 'B';
export type DeckStatus = 'IDLE' | 'CUED' | 'LIVE' | 'FADING OUT' | 'FADING IN' | 'STINGER';

export const YT_STATE_UNSTARTED = -1;
export const YT_STATE_ENDED = 0;
export const YT_STATE_PLAYING = 1;
export const YT_STATE_PAUSED = 2;
export const YT_STATE_BUFFERING = 3;
export const YT_STATE_CUED = 5;

export function ytStateName(state: number): string {
  switch (state) {
    case YT_STATE_UNSTARTED:
      return 'UNSTARTED';
    case YT_STATE_ENDED:
      return 'ENDED';
    case YT_STATE_PLAYING:
      return 'PLAYING';
    case YT_STATE_PAUSED:
      return 'PAUSED';
    case YT_STATE_BUFFERING:
      return 'BUFFERING';
    case YT_STATE_CUED:
      return 'CUED';
    default:
      return `STATE_${state}`;
  }
}

export interface DeckCallbacks {
  onStateChange: (deckId: DeckId, state: number) => void;
  onError: (deckId: DeckId, code: number, track: Track | null) => void;
}

export class DeckController {
  public readonly id: DeckId;
  public track: Track | null = null;
  public status: DeckStatus = 'IDLE';
  public volume: number = 0;
  public ytState: number = YT_STATE_UNSTARTED;

  private player: YTPlayerInstance | null = null;
  private readyPromise: Promise<void> | null = null;
  private callbacks: DeckCallbacks;
  private playingWaiters: Array<() => void> = [];

  constructor(id: DeckId, callbacks: DeckCallbacks) {
    this.id = id;
    this.callbacks = callbacks;
  }

  public initPlayer(containerEl: HTMLElement): Promise<void> {
    if (this.readyPromise) return this.readyPromise;

    this.readyPromise = loadYouTubeApi().then(
      (YT) =>
        new Promise<void>((resolve) => {
          const targetEl = document.createElement('div');
          containerEl.innerHTML = '';
          containerEl.appendChild(targetEl);

          this.player = new YT.Player(targetEl, {
            width: '200',
            height: '200',
            playerVars: {
              controls: 1,
              playsinline: 1,
              rel: 0,
              modestbranding: 1,
              enablejsapi: 1,
              origin: typeof window !== 'undefined' ? window.location.origin : '',
            },
            events: {
              onReady: () => {
                resolve();
              },
              onStateChange: (ev) => {
                this.ytState = ev.data;
                if (ev.data === YT_STATE_PLAYING && this.playingWaiters.length > 0) {
                  const waiters = this.playingWaiters.splice(0, this.playingWaiters.length);
                  for (const w of waiters) w();
                }
                this.callbacks.onStateChange(this.id, ev.data);
              },
              onError: (ev) => {
                this.callbacks.onError(this.id, ev.data, this.track);
              },
            },
          });
        })
    );

    return this.readyPromise;
  }

  public isReady(): boolean {
    return this.player !== null;
  }

  public loadAndPlay(track: Track, startSeconds: number, initialVol: number): void {
    if (!this.player || !track || !track.id) return;
    this.track = track;
    this.setVolume(initialVol);
    this.player.loadVideoById({
      videoId: track.id,
      startSeconds: Math.max(0, startSeconds),
    });
  }

  public cueTrack(track: Track, startSeconds: number): void {
    if (!this.player || !track || !track.id) return;
    this.track = track;
    this.status = 'CUED';
    this.setVolume(0);
    this.player.cueVideoById({
      videoId: track.id,
      startSeconds: Math.max(0, startSeconds),
    });
  }

  public play(): void {
    if (!this.player || !this.track || !this.track.id) return;
    this.player.playVideo();
  }

  public pause(): void {
    if (!this.player || !this.track) return;
    this.player.pauseVideo();
  }

  public stop(): void {
    if (!this.player) return;
    this.player.stopVideo();
    this.status = 'IDLE';
  }

  public seekTo(seconds: number): void {
    if (!this.player || !this.track) return;
    this.player.seekTo(Math.max(0, seconds), true);
  }

  public setVolume(vol: number): void {
    const clamped = Math.max(0, Math.min(100, Math.round(vol)));
    this.volume = clamped;
    if (!this.player) return;
    try {
      this.player.setVolume(clamped);
    } catch {
      // Ignore transient IFrame errors
    }
  }

  public getRawVolume(): number {
    if (!this.player) return this.volume;
    try {
      return this.player.getVolume();
    } catch {
      return this.volume;
    }
  }

  public mute(): void {
    if (!this.player) return;
    try {
      this.player.mute();
    } catch {
      // Ignore
    }
  }

  public unMute(): void {
    if (!this.player) return;
    try {
      this.player.unMute();
    } catch {
      // Ignore
    }
  }

  public getCurrentTime(): number {
    if (!this.player || !this.track) return 0;
    try {
      const t = this.player.getCurrentTime();
      return Number.isFinite(t) && t >= 0 ? t : 0;
    } catch {
      return 0;
    }
  }

  public getDuration(): number {
    if (!this.player || !this.track) return this.track?.duration ?? 0;
    try {
      const d = this.player.getDuration();
      return Number.isFinite(d) && d > 0 ? d : this.track.duration;
    } catch {
      return this.track.duration;
    }
  }

  public waitForPlaying(timeoutMs: number = 4500): Promise<boolean> {
    if (this.ytState === YT_STATE_PLAYING) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const timer = globalThis.setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve(false);
      }, timeoutMs);

      this.playingWaiters.push(() => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(timer);
        resolve(true);
      });
    });
  }

  public destroy(): void {
    this.playingWaiters = [];
    if (this.player) {
      try {
        this.player.destroy();
      } catch {
        // Ignore
      }
      this.player = null;
    }
    this.readyPromise = null;
  }
}
