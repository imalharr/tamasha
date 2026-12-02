import React, { useRef, useState } from 'react';
import type { CalibrationResult } from '../../engine/mixer';
import type { PadCategory, SoundPad } from '../../lib/storage';
import { useApp } from '../../state/useApp';
import { TopHeader } from '../shared/TopHeader';

const PAD_CATEGORIES: PadCategory[] = [
  'Voice',
  'Riser',
  'Scratch',
  'Loop',
  'Effect',
  'Hit',
  'Gap',
];

function describePadBadge(pad: SoundPad): string {
  const modeNote = pad.loopMode === 'once' ? 'one-shot' : `${pad.defaultBars} bars (${pad.defaultRepeats}x)`;
  if (pad.voiceBlob && pad.loopBlob) {
    return `Voice + ${modeNote}`;
  }
  if (pad.voiceBlob) {
    return 'Voice one-shot';
  }
  if (pad.loopBlob) {
    return modeNote;
  }
  return `${pad.defaultBars} bars`;
}

export const TransitionsScreen: React.FC = () => {
  const {
    state,
    mixer,
    savePad,
    deletePadAudio,
    createNewPad,
    deletePad,
    restoreBuiltIns,
    rehearsePad,
    updateSettings,
  } = useApp();

  const [selectedPadIdx, setSelectedPadIdx] = useState<number>(0);
  const [tapTimestamps, setTapTimestamps] = useState<number[]>([]);
  const [auditionStatus, setAuditionStatus] = useState<string | null>(null);
  const [calibrating, setCalibrating] = useState(false);
  const [calibrationResult, setCalibrationResult] = useState<CalibrationResult | null>(null);
  const [rehearseSongAId, setRehearseSongAId] = useState<string>('');
  const [rehearseSongBId, setRehearseSongBId] = useState<string>('');

  const voiceInputRef = useRef<HTMLInputElement | null>(null);
  const loopInputRef = useRef<HTMLInputElement | null>(null);
  const calibrateContainerRef = useRef<HTMLDivElement | null>(null);

  const pads = state.pads;
  const safeSelectedIdx =
    selectedPadIdx >= 0 && selectedPadIdx < pads.length ? selectedPadIdx : 0;
  const activePad: SoundPad | undefined = pads[safeSelectedIdx];

  const playableTracks =
    state.library?.tracks.filter((t) => t.playable && !state.badIds.includes(t.id)) ?? [];

  const hasAnyUploadedAudio = pads.some(
    (p) => p.voiceBlob !== null || p.loopBlob !== null
  );

  if (!activePad) {
    return (
      <div className="transitions-page">
        <TopHeader />
        <p style={{ marginTop: '32px', color: 'var(--dm)' }}>Loading sound pads...</p>
      </div>
    );
  }

  const handleUpdatePad = async (partial: Partial<SoundPad>) => {
    await savePad({
      ...activePad,
      ...partial,
    });
  };

  const handleVoiceUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await handleUpdatePad({
      voiceBlob: file,
      voiceFileName: file.name,
    });
  };

  const handleLoopUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await handleUpdatePad({
      loopBlob: file,
      loopFileName: file.name,
    });
  };

  const handleTapTempo = () => {
    const now = performance.now();
    const recent = [...tapTimestamps, now].filter((t) => now - t < 4000);
    setTapTimestamps(recent);
    if (recent.length >= 2) {
      let totalInterval = 0;
      for (let i = 1; i < recent.length; i++) {
        totalInterval += recent[i] - recent[i - 1];
      }
      const avgMs = totalInterval / (recent.length - 1);
      const computedBpm = Math.max(50, Math.min(220, Math.round(60000 / avgMs)));
      void handleUpdatePad({ loopBpm: computedBpm });
    }
  };

  const handleAudition = async () => {
    setAuditionStatus(`Auditioning "${activePad.name}"...`);
    try {
      await mixer.stinger.auditionPad(
        activePad,
        activePad.defaultBars,
        activePad.defaultRepeats
      );
      window.setTimeout(() => {
        setAuditionStatus(null);
      }, 2500);
    } catch (err) {
      setAuditionStatus(
        err instanceof Error ? `Decode failed: ${err.message}` : 'Audition failed'
      );
    }
  };

  const handleAddNewPad = async () => {
    const newIdx = await createNewPad();
    setSelectedPadIdx(newIdx);
  };

  const handleDeleteCurrentPad = async () => {
    if (pads.length <= 1) return;
    await deletePad(activePad.id);
    setSelectedPadIdx(Math.max(0, safeSelectedIdx - 1));
  };

  const handleCalibrateLatency = async () => {
    const track = playableTracks[0] ?? state.currentSet?.tracks[0];
    if (!track || !calibrateContainerRef.current || calibrating) return;
    setCalibrating(true);
    setCalibrationResult(null);
    try {
      const res = await mixer.calibrateStingerLatency(track, calibrateContainerRef.current);
      setCalibrationResult(res);
      updateSettings({ stingerLatencyMs: res.medianMs });
    } finally {
      setCalibrating(false);
    }
  };

  const handleRehearsePad = (pad: SoundPad) => {
    const songA =
      playableTracks.find((t) => t.id === rehearseSongAId) ??
      playableTracks[0] ??
      state.currentSet?.tracks[0];
    const songB =
      playableTracks.find((t) => t.id === rehearseSongBId) ??
      playableTracks[1] ??
      playableTracks[0] ??
      state.currentSet?.tracks[1];
    rehearsePad(pad, songA, songB);
  };

  return (
    <div className="transitions-page">
      <TopHeader />

      <div className="transitions-header">
        <div>
          <h1 className="transitions-heading">Transitions</h1>
          <p style={{ margin: 0, fontSize: '13px', color: 'var(--dm)' }}>
            Pick a sound, then choose how it plays between songs.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn-outline"
            onClick={() => void restoreBuiltIns()}
          >
            Restore built-ins
          </button>
          <button
            type="button"
            style={{
              background: 'transparent',
              border: '1px dashed var(--dm)',
              borderRadius: '2px',
              color: 'var(--tx)',
              padding: '10px 18px',
              fontSize: '12px',
            }}
            onClick={() => void handleAddNewPad()}
          >
            Add a sound
          </button>
        </div>
      </div>

      {!hasAnyUploadedAudio && (
        <div className="banner-alert" role="status">
          <div>
            <strong>No audio files loaded on pads.</strong> Click &quot;Restore built-ins&quot; to
            load the 10 built-in pads, or upload your own voice clip (.wav/.mp3) and loop below.
          </div>
        </div>
      )}

      <div className="pads-grid" role="group" aria-label="Sound pads">
        {pads.map((pad, idx) => {
          const isSelected = idx === safeSelectedIdx;
          return (
            <div
              key={pad.id}
              className={`pad-tile ${isSelected ? 'selected' : ''}`}
              style={{
                borderColor: isSelected ? 'var(--a)' : 'var(--ln)',
                background: isSelected ? 'rgba(240, 119, 31, 0.14)' : 'transparent',
              }}
            >
              <button
                type="button"
                aria-pressed={isSelected}
                style={{
                  background: 'transparent',
                  border: 0,
                  padding: 0,
                  textAlign: 'left',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: '10px',
                  width: '100%',
                  flex: 1,
                }}
                onClick={() => setSelectedPadIdx(idx)}
              >
                <span className="pad-tile-cat">
                  <span>{pad.category}</span>
                  <span>
                    {pad.builtin ? (
                      <span style={{ color: 'var(--b)' }}>built-in</span>
                    ) : pad.voiceBlob || pad.loopBlob ? (
                      <span style={{ color: 'var(--a)' }}>custom</span>
                    ) : null}
                  </span>
                </span>
                <span className="pad-tile-name">{pad.name}</span>
                <span className="pad-tile-meta">{describePadBadge(pad)}</span>
              </button>

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginTop: '10px',
                  paddingTop: '8px',
                  borderTop: '1px solid var(--ln)',
                  gap: '8px',
                }}
              >
                <button
                  type="button"
                  className="btn-outline"
                  style={{ padding: '4px 10px', fontSize: '11px' }}
                  onClick={() => handleRehearsePad(pad)}
                >
                  Rehearse
                </button>
                <button
                  type="button"
                  className="btn-outline"
                  style={{ padding: '4px 10px', fontSize: '11px' }}
                  onClick={() => {
                    setSelectedPadIdx(idx);
                    void mixer.stinger.auditionPad(pad, pad.defaultBars, pad.defaultRepeats);
                  }}
                >
                  Audition
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="sequence-lane-section">
        <div style={{ fontSize: '12px', color: 'var(--dm)', marginBottom: '12px' }}>
          How it plays: song fades under ({activePad.duckLevel}%), voice,{' '}
          {activePad.loopMode === 'once'
            ? 'one-shot riser/effect'
            : `loop (${activePad.defaultBars} bars), loop again (${activePad.defaultRepeats}x)`}
          , next song lands
        </div>

        <div className="sequence-lane-grid">
          <div className="sequence-seg-fade">Song fades under</div>
          <div className="sequence-seg-voice">
            Voice {activePad.voiceFileName ? `(${activePad.voiceFileName})` : ''}
          </div>
          <div className="sequence-seg-loop1">
            {activePad.loopMode === 'once'
              ? `One-shot (${activePad.loopFileName ?? 'effect'})`
              : `Loop, ${activePad.defaultBars} bars @ ${activePad.loopBpm} BPM`}
          </div>
          <div className="sequence-seg-loop2">
            {activePad.loopMode === 'once'
              ? 'No repeat (once)'
              : `Loop again (${activePad.defaultRepeats}x)`}
          </div>
          <div className="sequence-seg-land">Next song lands</div>
        </div>

        <div className="sequence-ruler">
          {Array.from({ length: 12 }, (_, i) => (
            <span key={i}>{i + 1}</span>
          ))}
        </div>
      </div>

      <div className="transitions-controls-row">
        <div>
          <div style={{ fontSize: '12px', color: 'var(--dm)', marginBottom: '10px' }}>
            Loop mode
          </div>
          <div className="segmented-toggle-group">
            {(
              [
                { id: 'loop', label: 'Bar loop' },
                { id: 'once', label: 'One-shot (once)' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={activePad.loopMode === m.id}
                className="segmented-toggle-btn"
                onClick={() => void handleUpdatePad({ loopMode: m.id })}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div style={{ fontSize: '12px', color: 'var(--dm)', marginBottom: '10px' }}>
            Loop length
          </div>
          <div className="segmented-toggle-group">
            {([4, 8] as const).map((bars) => (
              <button
                key={bars}
                type="button"
                aria-pressed={activePad.defaultBars === bars}
                className="segmented-toggle-btn"
                onClick={() => void handleUpdatePad({ defaultBars: bars })}
              >
                {bars} bars
              </button>
            ))}
          </div>
        </div>

        <div>
          <div style={{ fontSize: '12px', color: 'var(--dm)', marginBottom: '10px' }}>
            Repeats
          </div>
          <div className="segmented-toggle-group">
            {([1, 2, 4] as const).map((rep) => (
              <button
                key={rep}
                type="button"
                aria-pressed={activePad.defaultRepeats === rep}
                className="segmented-toggle-btn"
                onClick={() => void handleUpdatePad({ defaultRepeats: rep })}
              >
                {rep}x
              </button>
            ))}
          </div>
        </div>

        <div>
          <div style={{ fontSize: '12px', color: 'var(--dm)', marginBottom: '10px' }}>
            Duck level ({activePad.duckLevel}%)
          </div>
          <input
            type="range"
            min={0}
            max={60}
            value={activePad.duckLevel}
            aria-label="Duck level percentage"
            style={{ width: '160px', accentColor: 'var(--a)' }}
            onChange={(e) =>
              void handleUpdatePad({ duckLevel: Number(e.target.value) })
            }
          />
        </div>

        <div>
          <div style={{ fontSize: '12px', color: 'var(--dm)', marginBottom: '10px' }}>
            Use between
          </div>
          <div className="segmented-toggle-group">
            {(
              [
                { id: 'every', label: 'Every song' },
                { id: 'every3', label: 'Every 3rd song' },
                { id: 'peaks', label: 'Peaks only' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={state.settings.transitionFrequency === opt.id}
                className="segmented-toggle-btn"
                onClick={() => updateSettings({ transitionFrequency: opt.id })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="pad-editor-panel">
        <div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '10px',
              marginBottom: '12px',
            }}
          >
            <h2 className="section-heading-sm" style={{ margin: 0 }}>
              Edit Pad {safeSelectedIdx + 1}: {activePad.name}
            </h2>
            {activePad.builtin && (
              <span
                style={{
                  fontSize: '11px',
                  color: 'var(--b)',
                  border: '1px solid var(--b)',
                  padding: '2px 8px',
                  borderRadius: '2px',
                }}
              >
                built-in
              </span>
            )}
          </div>

          <div className="form-row">
            <label htmlFor="pad-name-input" style={{ fontSize: '12px', color: 'var(--dm)' }}>
              Pad name
            </label>
            <input
              id="pad-name-input"
              type="text"
              className="input-field"
              value={activePad.name}
              onChange={(e) => void handleUpdatePad({ name: e.target.value })}
            />
          </div>

          <div className="form-row">
            <label htmlFor="pad-cat-select" style={{ fontSize: '12px', color: 'var(--dm)' }}>
              Kind / Tag
            </label>
            <select
              id="pad-cat-select"
              className="input-field"
              value={activePad.category}
              onChange={(e) =>
                void handleUpdatePad({ category: e.target.value as PadCategory })
              }
            >
              {PAD_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div className="form-row">
            <label htmlFor="pad-bpm-input" style={{ fontSize: '12px', color: 'var(--dm)' }}>
              Loop BPM (barSeconds = 240 / BPM = {(240 / Math.max(1, activePad.loopBpm)).toFixed(2)}s)
            </label>
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
              <input
                id="pad-bpm-input"
                type="number"
                min={40}
                max={240}
                className="input-field"
                style={{ width: '110px' }}
                value={activePad.loopBpm}
                onChange={(e) =>
                  void handleUpdatePad({
                    loopBpm: Math.max(40, Math.min(240, Number(e.target.value) || 120)),
                  })
                }
              />
              <button
                type="button"
                className="btn-outline"
                onClick={handleTapTempo}
              >
                Tap tempo
              </button>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '16px',
              marginBottom: '16px',
            }}
          >
            <div>
              <label
                htmlFor="pad-voice-gain"
                style={{ display: 'block', fontSize: '12px', color: 'var(--dm)', marginBottom: '4px' }}
              >
                Voice gain: {Math.round(activePad.voiceGain * 100)}%
              </label>
              <input
                id="pad-voice-gain"
                type="range"
                min={0}
                max={150}
                value={Math.round(activePad.voiceGain * 100)}
                style={{ width: '100%', accentColor: 'var(--a)' }}
                onChange={(e) =>
                  void handleUpdatePad({ voiceGain: Number(e.target.value) / 100 })
                }
              />
            </div>

            <div>
              <label
                htmlFor="pad-loop-gain"
                style={{ display: 'block', fontSize: '12px', color: 'var(--dm)', marginBottom: '4px' }}
              >
                Loop gain: {Math.round(activePad.loopGain * 100)}%
              </label>
              <input
                id="pad-loop-gain"
                type="range"
                min={0}
                max={150}
                value={Math.round(activePad.loopGain * 100)}
                style={{ width: '100%', accentColor: 'var(--b)' }}
                onChange={(e) =>
                  void handleUpdatePad({ loopGain: Number(e.target.value) / 100 })
                }
              />
            </div>
          </div>

          <div className="form-row">
            <span style={{ fontSize: '12px', color: 'var(--dm)' }}>
              Voice file (optional one-shot)
            </span>
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                ref={voiceInputRef}
                type="file"
                accept="audio/*"
                style={{ display: 'none' }}
                onChange={(e) => void handleVoiceUpload(e)}
              />
              <button
                type="button"
                className="btn-outline"
                onClick={() => voiceInputRef.current?.click()}
              >
                Upload voice clip
              </button>
              <span style={{ fontSize: '12px', color: 'var(--tx)' }}>
                {activePad.voiceFileName ?? 'None uploaded'}
              </span>
              {activePad.voiceBlob && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() =>
                    void handleUpdatePad({ voiceBlob: null, voiceFileName: null })
                  }
                >
                  Clear voice
                </button>
              )}
            </div>
          </div>

          <div className="form-row">
            <span style={{ fontSize: '12px', color: 'var(--dm)' }}>
              Loop file (optional beat loop)
            </span>
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                ref={loopInputRef}
                type="file"
                accept="audio/*"
                style={{ display: 'none' }}
                onChange={(e) => void handleLoopUpload(e)}
              />
              <button
                type="button"
                className="btn-outline"
                onClick={() => loopInputRef.current?.click()}
              >
                Upload loop clip
              </button>
              <span style={{ fontSize: '12px', color: 'var(--tx)' }}>
                {activePad.loopFileName ?? 'None uploaded'}
              </span>
              {activePad.loopBlob && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() =>
                    void handleUpdatePad({ loopBlob: null, loopFileName: null })
                  }
                >
                  Clear loop
                </button>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', gap: '12px', marginTop: '20px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-primary"
              style={{ padding: '12px 24px', fontSize: '20px' }}
              onClick={() => void handleAudition()}
            >
              Audition pad
            </button>
            <button
              type="button"
              className="btn-outline"
              onClick={() => handleRehearsePad(activePad)}
            >
              Rehearse transition
            </button>
            <button
              type="button"
              className="btn-outline"
              onClick={() => mixer.stinger.cancelActive()}
            >
              Stop audition
            </button>
            <button
              type="button"
              className="btn-outline"
              onClick={() => void deletePadAudio(activePad.id)}
            >
              Clear pad audio
            </button>
            {pads.length > 1 && (
              <button
                type="button"
                className="btn-outline"
                onClick={() => void handleDeleteCurrentPad()}
              >
                Delete pad
              </button>
            )}
          </div>

          {auditionStatus && (
            <div style={{ fontSize: '12px', color: 'var(--a)', marginTop: '10px' }}>
              {auditionStatus}
            </div>
          )}
        </div>

        <div>
          <h2 className="section-heading-sm">Settings & Calibration</h2>

          <div className="form-row">
            <label
              htmlFor="stinger-level-input"
              style={{ fontSize: '12px', color: 'var(--tx)' }}
            >
              Stinger level (master gain):{' '}
              <strong>{Math.round(state.settings.stingerLevel * 100)}%</strong> (default 90%)
            </label>
            <input
              id="stinger-level-input"
              type="range"
              min={0}
              max={100}
              step={5}
              value={Math.round(state.settings.stingerLevel * 100)}
              style={{ width: '100%', accentColor: 'var(--a)' }}
              onChange={(e) =>
                updateSettings({ stingerLevel: Number(e.target.value) / 100 })
              }
            />
          </div>

          <div className="form-row" style={{ marginTop: '18px' }}>
            <label
              htmlFor="stinger-latency-input"
              style={{ fontSize: '12px', color: 'var(--tx)' }}
            >
              Stinger latency offset: <strong>{state.settings.stingerLatencyMs} ms</strong> (range 0
              to 800 ms, default 250 ms)
            </label>
            <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
              <input
                id="stinger-latency-input"
                type="range"
                min={0}
                max={800}
                step={10}
                value={state.settings.stingerLatencyMs}
                style={{ flex: 1, accentColor: 'var(--a)' }}
                onChange={(e) =>
                  updateSettings({ stingerLatencyMs: Number(e.target.value) })
                }
              />
              <input
                type="number"
                min={0}
                max={800}
                className="input-field"
                style={{ width: '80px' }}
                value={state.settings.stingerLatencyMs}
                onChange={(e) =>
                  updateSettings({
                    stingerLatencyMs: Math.max(0, Math.min(800, Number(e.target.value) || 0)),
                  })
                }
              />
            </div>
          </div>

          <div
            style={{
              background: 'var(--in)',
              border: '1px solid var(--ln)',
              padding: '14px',
              marginTop: '16px',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
                flexWrap: 'wrap',
              }}
            >
              <div>
                <div style={{ fontSize: '12px', color: 'var(--tx)', fontWeight: 500 }}>
                  Auto-calibrate YouTube play latency
                </div>
                <div style={{ fontSize: '11px', color: 'var(--dm)', marginTop: '2px' }}>
                  Runs 5 silent play/pause rounds on a parked muted deck and sets the median offset.
                </div>
              </div>
              <button
                type="button"
                className="btn-outline"
                disabled={calibrating || playableTracks.length === 0}
                onClick={() => void handleCalibrateLatency()}
              >
                {calibrating ? 'Calibrating (5 rounds)...' : 'Calibrate latency'}
              </button>
            </div>

            {calibrationResult && (
              <div style={{ fontSize: '11px', color: 'var(--a)', marginTop: '10px' }}>
                Measured: [{calibrationResult.measurementsMs.join('ms, ')}ms] | Median:{' '}
                <strong>{calibrationResult.medianMs}ms</strong> applied.
              </div>
            )}

            <div
              style={{
                marginTop: '12px',
                display: calibrating ? 'flex' : 'none',
                alignItems: 'center',
                gap: '12px',
              }}
            >
              <div
                ref={calibrateContainerRef}
                style={{
                  width: '200px',
                  height: '200px',
                  border: '1px dashed var(--ln)',
                  background: 'var(--bg)',
                }}
              />
              <span style={{ fontSize: '11px', color: 'var(--dm)' }}>
                Visible 200 x 200 calibration player active...
              </span>
            </div>
          </div>

          <div
            style={{
              background: 'var(--in)',
              border: '1px solid var(--ln)',
              padding: '14px',
              marginTop: '16px',
            }}
          >
            <div style={{ fontSize: '12px', color: 'var(--tx)', fontWeight: 500 }}>
              Rehearse transition pair
            </div>
            <div style={{ fontSize: '11px', color: 'var(--dm)', marginTop: '4px' }}>
              Plays the last 25 seconds of Song A before OUT, runs the selected stinger pad, plays
              15 seconds of Song B, then stops and logs landing drift.
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: '10px',
                marginTop: '10px',
              }}
            >
              <select
                className="input-field"
                aria-label="Rehearsal Song A"
                value={rehearseSongAId || (playableTracks[0]?.id ?? '')}
                onChange={(e) => setRehearseSongAId(e.target.value)}
              >
                {playableTracks.map((t) => (
                  <option key={t.id} value={t.id}>
                    Song A: {t.title}
                  </option>
                ))}
              </select>
              <select
                className="input-field"
                aria-label="Rehearsal Song B"
                value={rehearseSongBId || (playableTracks[1]?.id ?? playableTracks[0]?.id ?? '')}
                onChange={(e) => setRehearseSongBId(e.target.value)}
              >
                {playableTracks.map((t) => (
                  <option key={t.id} value={t.id}>
                    Song B: {t.title}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
