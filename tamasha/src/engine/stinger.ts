import type { SoundPad } from '../lib/storage';

const BAR_SECONDS_NUMERATOR = 240;
const DUCK_DURATION_SEC = 1.5;
const VOICE_START_OFFSET_SEC = 1.0;
const LOOP_FADEOUT_SEC = 0.15;
const PRIME_LEAD_SEC = 1.5;
const ABORT_FADE_SEC = 0.1;

export interface DecodedPadBuffers {
  voiceBuffer: AudioBuffer | null;
  loopBuffer: AudioBuffer | null;
}

export interface StingerTimingPlan {
  totalLeadSeconds: number;
  voiceStartOffset: number;
  voiceDuration: number;
  loopStartOffset: number;
  barSeconds: number;
  singleLoopLength: number;
  totalLoopDuration: number;
  landOffset: number;
  effectiveRepeats: number;
}

export class StingerEngine {
  private ctx: AudioContext | null = null;
  private bufferCache = new Map<string, DecodedPadBuffers>();
  private activeNodes: AudioNode[] = [];
  private activeGains: GainNode[] = [];
  private activeTimers: Array<ReturnType<typeof setTimeout>> = [];
  private stingerLevel: number = 0.9;

  public setAudioContextForTesting(mockCtx: AudioContext): void {
    this.ctx = mockCtx;
  }

  public setBufferCacheForTesting(padId: string, decoded: DecodedPadBuffers): void {
    this.bufferCache.set(padId, decoded);
  }

  public setStingerLevel(level: number): void {
    this.stingerLevel = Math.max(0, Math.min(1, level));
  }

  public getStingerLevel(): number {
    return this.stingerLevel;
  }

  public ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public invalidatePadCache(padId: string): void {
    this.bufferCache.delete(padId);
  }

  public async decodePad(pad: SoundPad): Promise<DecodedPadBuffers> {
    const cached = this.bufferCache.get(pad.id);
    if (cached) return cached;

    const ctx = this.ensureContext();
    let voiceBuffer: AudioBuffer | null = null;
    let loopBuffer: AudioBuffer | null = null;

    if (pad.voiceBlob) {
      const ab = await pad.voiceBlob.arrayBuffer();
      voiceBuffer = await ctx.decodeAudioData(ab.slice(0));
    }
    if (pad.loopBlob) {
      const ab = await pad.loopBlob.arrayBuffer();
      loopBuffer = await ctx.decodeAudioData(ab.slice(0));
    }

    const result = { voiceBuffer, loopBuffer };
    this.bufferCache.set(pad.id, result);
    return result;
  }

  public computePlan(
    pad: SoundPad,
    decoded: DecodedPadBuffers,
    barsOverride?: 4 | 8,
    repeatsOverride?: 1 | 2 | 4
  ): StingerTimingPlan {
    const bars = barsOverride ?? pad.defaultBars;
    const isOnce = pad.loopMode === 'once';
    const effectiveRepeats = isOnce ? 1 : (repeatsOverride ?? pad.defaultRepeats);
    const bpm = Math.max(40, Math.min(240, pad.loopBpm || 120));
    const barSeconds = BAR_SECONDS_NUMERATOR / bpm;

    const voiceDuration = decoded.voiceBuffer ? decoded.voiceBuffer.duration : 0;
    const voiceStartOffset = VOICE_START_OFFSET_SEC;
    const loopStartOffset =
      decoded.voiceBuffer && voiceDuration > 0
        ? voiceStartOffset + voiceDuration
        : VOICE_START_OFFSET_SEC;

    const rawLoopLen = bars * barSeconds;
    const singleLoopLength = decoded.loopBuffer
      ? Math.min(rawLoopLen, decoded.loopBuffer.duration)
      : rawLoopLen;

    const hasLoop = Boolean(decoded.loopBuffer);
    const hasVoice = Boolean(decoded.voiceBuffer);

    const totalLoopDuration = hasLoop
      ? singleLoopLength * effectiveRepeats
      : hasVoice
        ? 0
        : singleLoopLength * effectiveRepeats;

    const landOffset = loopStartOffset + totalLoopDuration;
    const totalLeadSeconds = Math.max(2.0, Math.min(8.0, DUCK_DURATION_SEC + 1.0));

    return {
      totalLeadSeconds,
      voiceStartOffset,
      voiceDuration,
      loopStartOffset,
      barSeconds,
      singleLoopLength,
      totalLoopDuration,
      landOffset,
      effectiveRepeats,
    };
  }

  public playSynthesizedFallback(
    ctx: AudioContext,
    startTime: number,
    duration: number,
    barSeconds: number,
    masterLevel: number
  ): void {
    const beatSec = barSeconds / 4;
    const totalBeats = Math.max(1, Math.floor(duration / beatSec));
    for (let i = 0; i < totalBeats; i++) {
      const t = startTime + i * beatSec;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const isDownbeat = i % 4 === 0;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(isDownbeat ? 130 : 95, t);
      osc.frequency.exponentialRampToValueAtTime(42, t + 0.11);

      gain.gain.setValueAtTime((isDownbeat ? 0.5 : 0.3) * masterLevel, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.13);
      this.activeNodes.push(osc, gain);
      this.activeGains.push(gain);
    }
  }

  public async auditionPad(
    pad: SoundPad,
    barsOverride?: 4 | 8,
    repeatsOverride?: 1 | 2 | 4
  ): Promise<void> {
    this.cancelActive(false);
    const ctx = this.ensureContext();
    const decoded = await this.decodePad(pad);
    const plan = this.computePlan(pad, decoded, barsOverride, repeatsOverride);
    const t0 = ctx.currentTime + 0.05;
    const master = this.stingerLevel;
    const vLevel = Math.max(0, Math.min(2, pad.voiceGain ?? 1.0)) * master;
    const lLevel = Math.max(0, Math.min(2, pad.loopGain ?? 0.9)) * master;

    if (decoded.voiceBuffer) {
      const vSource = ctx.createBufferSource();
      vSource.buffer = decoded.voiceBuffer;
      const vGain = ctx.createGain();
      vGain.gain.setValueAtTime(vLevel, t0);
      vSource.connect(vGain);
      vGain.connect(ctx.destination);
      vSource.start(t0);
      this.activeNodes.push(vSource, vGain);
      this.activeGains.push(vGain);
    }

    const loopStart = t0 + (decoded.voiceBuffer ? plan.voiceDuration : 0);
    if (decoded.loopBuffer && plan.totalLoopDuration > 0) {
      const lSource = ctx.createBufferSource();
      lSource.buffer = decoded.loopBuffer;
      const isOnce = pad.loopMode === 'once';
      lSource.loop = !isOnce;
      if (!isOnce) {
        lSource.loopStart = 0;
        lSource.loopEnd = plan.singleLoopLength;
      }

      const lGain = ctx.createGain();
      const loopEnd = loopStart + plan.totalLoopDuration;
      lGain.gain.setValueAtTime(lLevel, loopStart);
      lGain.gain.setValueAtTime(lLevel, Math.max(loopStart, loopEnd - LOOP_FADEOUT_SEC));
      lGain.gain.linearRampToValueAtTime(0.0001, loopEnd);

      lSource.connect(lGain);
      lGain.connect(ctx.destination);
      lSource.start(loopStart);
      lSource.stop(loopEnd);
      this.activeNodes.push(lSource, lGain);
      this.activeGains.push(lGain);
    } else if (!decoded.voiceBuffer && !decoded.loopBuffer) {
      this.playSynthesizedFallback(
        ctx,
        t0,
        Math.min(4.0, plan.totalLoopDuration),
        plan.barSeconds,
        master
      );
    }
  }

  public scheduleLiveStinger(params: {
    pad: SoundPad;
    decoded: DecodedPadBuffers;
    barsOverride?: 4 | 8;
    repeatsOverride?: 1 | 2 | 4;
    volumeControlAvailable: boolean;
    latencyOffsetMs: number;
    onDuckStep: (vol: number) => void;
    onFadeOutStep: (vol: number) => void;
    onPauseOutgoing: () => void;
    onPrimeIncoming: () => void;
    onLaunchIncoming: (intendedLandCtxTime: number) => void;
  }): { landCtxTime: number; plan: StingerTimingPlan } {
    this.cancelActive(false);
    const ctx = this.ensureContext();
    const plan = this.computePlan(
      params.pad,
      params.decoded,
      params.barsOverride,
      params.repeatsOverride
    );

    const t0 = ctx.currentTime;
    const voiceStartCtx = t0 + plan.voiceStartOffset;
    const loopStartCtx = t0 + plan.loopStartOffset;
    const landCtxTime = t0 + plan.landOffset;

    const master = this.stingerLevel;
    const vLevel = Math.max(0, Math.min(2, params.pad.voiceGain ?? 1.0)) * master;
    const lLevel = Math.max(0, Math.min(2, params.pad.loopGain ?? 0.9)) * master;

    if (params.volumeControlAvailable) {
      const duckTarget = Math.max(0, Math.min(100, params.pad.duckLevel));
      const steps = 15;
      for (let i = 1; i <= steps; i++) {
        const delayMs = (i / steps) * DUCK_DURATION_SEC * 1000;
        const v = Math.round(100 - ((100 - duckTarget) * i) / steps);
        const timer = globalThis.setTimeout(() => params.onDuckStep(v), delayMs);
        this.activeTimers.push(timer);
      }

      const firstBarMs = plan.barSeconds * 1000;
      const fadeOutStartMs = plan.loopStartOffset * 1000;
      const fadeSteps = 10;
      for (let i = 1; i <= fadeSteps; i++) {
        const delayMs = fadeOutStartMs + (i / fadeSteps) * firstBarMs;
        const v = Math.round(duckTarget * (1 - i / fadeSteps));
        const timer = globalThis.setTimeout(() => params.onFadeOutStep(v), delayMs);
        this.activeTimers.push(timer);
      }
      const pauseTimer = globalThis.setTimeout(
        () => params.onPauseOutgoing(),
        fadeOutStartMs + firstBarMs
      );
      this.activeTimers.push(pauseTimer);
    } else {
      params.onPauseOutgoing();
    }

    if (params.decoded.voiceBuffer) {
      const vSource = ctx.createBufferSource();
      vSource.buffer = params.decoded.voiceBuffer;
      const vGain = ctx.createGain();
      vGain.gain.setValueAtTime(vLevel, voiceStartCtx);
      vSource.connect(vGain);
      vGain.connect(ctx.destination);
      vSource.start(voiceStartCtx);
      this.activeNodes.push(vSource, vGain);
      this.activeGains.push(vGain);
    }

    if (params.decoded.loopBuffer && plan.totalLoopDuration > 0) {
      const lSource = ctx.createBufferSource();
      lSource.buffer = params.decoded.loopBuffer;
      const isOnce = params.pad.loopMode === 'once';
      lSource.loop = !isOnce;
      if (!isOnce) {
        lSource.loopStart = 0;
        lSource.loopEnd = plan.singleLoopLength;
      }

      const lGain = ctx.createGain();
      const fadeStart = Math.max(loopStartCtx, landCtxTime - LOOP_FADEOUT_SEC);
      lGain.gain.setValueAtTime(lLevel, loopStartCtx);
      lGain.gain.setValueAtTime(lLevel, fadeStart);
      lGain.gain.linearRampToValueAtTime(0.0001, landCtxTime);

      lSource.connect(lGain);
      lGain.connect(ctx.destination);
      lSource.start(loopStartCtx);
      lSource.stop(landCtxTime);
      this.activeNodes.push(lSource, lGain);
      this.activeGains.push(lGain);
    } else if (!params.decoded.voiceBuffer && !params.decoded.loopBuffer) {
      this.playSynthesizedFallback(
        ctx,
        loopStartCtx,
        plan.totalLoopDuration,
        plan.barSeconds,
        master
      );
    }

    const primeDelayMs = Math.max(0, (plan.landOffset - PRIME_LEAD_SEC) * 1000);
    const primeTimer = globalThis.setTimeout(() => {
      params.onPrimeIncoming();
    }, primeDelayMs);
    this.activeTimers.push(primeTimer);

    const launchDelayMs = Math.max(
      0,
      plan.landOffset * 1000 - Math.max(0, Math.min(800, params.latencyOffsetMs))
    );
    const launchTimer = globalThis.setTimeout(() => {
      params.onLaunchIncoming(landCtxTime);
    }, launchDelayMs);
    this.activeTimers.push(launchTimer);

    return { landCtxTime, plan };
  }

  public getCurrentCtxTime(): number {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  public cancelActive(withShortFade: boolean = true): void {
    for (const timer of this.activeTimers) {
      globalThis.clearTimeout(timer);
    }
    this.activeTimers = [];

    const nodesToStop = [...this.activeNodes];
    const gainsToFade = [...this.activeGains];
    this.activeNodes = [];
    this.activeGains = [];

    if (withShortFade && this.ctx && gainsToFade.length > 0) {
      const now = this.ctx.currentTime;
      for (const g of gainsToFade) {
        try {
          if (typeof g.gain.cancelScheduledValues === 'function') {
            g.gain.cancelScheduledValues(now);
          }
          g.gain.setValueAtTime(g.gain.value ?? 0.5, now);
          g.gain.linearRampToValueAtTime(0.0001, now + ABORT_FADE_SEC);
        } catch {
          // Ignore
        }
      }
      for (const node of nodesToStop) {
        try {
          if ('stop' in node && typeof (node as AudioBufferSourceNode).stop === 'function') {
            (node as AudioBufferSourceNode).stop(now + ABORT_FADE_SEC);
          }
        } catch {
          // Ignore
        }
      }
      return;
    }

    for (const node of nodesToStop) {
      try {
        if ('stop' in node && typeof (node as AudioBufferSourceNode).stop === 'function') {
          (node as AudioBufferSourceNode).stop();
        }
        node.disconnect();
      } catch {
        // Ignore already stopped nodes
      }
    }
  }
}
