import React, { useEffect, useRef, useState } from 'react';
import { loadYouTubeApi, type YTPlayerInstance } from '../../engine/ytLoader';
import type { Track } from '../../lib/library';
import { formatTime, parseTime } from '../../lib/time';
import { useApp } from '../../state/useApp';

const AUDITION_OUT_LEAD_SECONDS = 8;

const CueEditorBody: React.FC<{
  track: Track;
  onClose: () => void;
  onSaveOverride: (trackId: string, cutIn: number, cutOut: number) => Promise<void>;
}> = ({ track, onClose, onSaveOverride }) => {
  const [inField, setInField] = useState<string>(() =>
    String(Number(track.cut.in.toFixed(1)))
  );
  const [outField, setOutField] = useState<string>(() =>
    String(Number(track.cut.out.toFixed(1)))
  );
  const [validationError, setValidationError] = useState<string | null>(null);

  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const stopTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;

    void loadYouTubeApi().then((YT) => {
      if (!active || !playerContainerRef.current) return;
      const mountEl = document.createElement('div');
      playerContainerRef.current.innerHTML = '';
      playerContainerRef.current.appendChild(mountEl);

      playerRef.current = new YT.Player(mountEl, {
        width: '320',
        height: '180',
        videoId: track.id,
        playerVars: {
          controls: 1,
          playsinline: 1,
          rel: 0,
          modestbranding: 1,
          enablejsapi: 1,
          origin: window.location.origin,
        },
      });
    });

    return () => {
      active = false;
      if (stopTimerRef.current !== null) {
        window.clearTimeout(stopTimerRef.current);
      }
      if (playerRef.current) {
        try {
          playerRef.current.destroy();
        } catch {
          // Ignore
        }
        playerRef.current = null;
      }
    };
  }, [track.id]);

  const parsedIn = parseTime(inField);
  const parsedOut = parseTime(outField);

  const nudgeIn = (delta: number) => {
    const cur = parsedIn ?? track.cut.in;
    const next = Math.max(0, Math.min(track.duration - 1, Number((cur + delta).toFixed(1))));
    setInField(String(next));
    setValidationError(null);
  };

  const nudgeOut = (delta: number) => {
    const cur = parsedOut ?? track.cut.out;
    const next = Math.max(1, Math.min(track.duration, Number((cur + delta).toFixed(1))));
    setOutField(String(next));
    setValidationError(null);
  };

  const handleAuditionIn = () => {
    const val = parsedIn;
    if (val === null || val < 0 || val >= track.duration) {
      setValidationError('Enter a valid IN time before auditioning.');
      return;
    }
    if (stopTimerRef.current !== null) {
      window.clearTimeout(stopTimerRef.current);
    }
    if (playerRef.current) {
      playerRef.current.seekTo(val, true);
      playerRef.current.playVideo();
    }
  };

  const handleAuditionOut = () => {
    const val = parsedOut;
    if (val === null || val <= 0 || val > track.duration) {
      setValidationError('Enter a valid OUT time before auditioning.');
      return;
    }
    if (stopTimerRef.current !== null) {
      window.clearTimeout(stopTimerRef.current);
    }
    const startAt = Math.max(0, val - AUDITION_OUT_LEAD_SECONDS);
    if (playerRef.current) {
      playerRef.current.seekTo(startAt, true);
      playerRef.current.playVideo();
      stopTimerRef.current = window.setTimeout(() => {
        if (playerRef.current) {
          playerRef.current.pauseVideo();
        }
      }, (val - startAt) * 1000);
    }
  };

  const handleSave = async () => {
    if (parsedIn === null || parsedOut === null) {
      setValidationError('IN and OUT must be valid times (seconds or mm:ss).');
      return;
    }
    if (parsedIn < 0 || parsedIn >= parsedOut || parsedOut > track.duration) {
      setValidationError(
        `Cut must satisfy 0 <= IN < OUT <= ${track.duration}s (${formatTime(track.duration)}).`
      );
      return;
    }
    await onSaveOverride(track.id, parsedIn, parsedOut);
    onClose();
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cue-modal-title"
    >
      <div className="modal-box">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2
            id="cue-modal-title"
            style={{
              fontFamily: 'var(--font-display)',
              fontSize: '34px',
              margin: 0,
              fontWeight: 400,
            }}
          >
            Edit cut: {track.title}
          </h2>
          <button type="button" className="btn-outline" onClick={onClose}>
            Close
          </button>
        </div>

        <div style={{ fontSize: '12px', color: 'var(--dm)', marginTop: '4px' }}>
          {track.artist} | Full duration {formatTime(track.duration)} ({track.duration}s) | Source:{' '}
          {track.cut.source} ({track.cut.confidence})
        </div>

        <div className="cue-editor-player-wrap" ref={playerContainerRef} />

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: '20px',
            marginTop: '16px',
          }}
        >
          <div>
            <label
              htmlFor="cue-in-input"
              style={{ display: 'block', fontSize: '12px', color: 'var(--dm)', marginBottom: '6px' }}
            >
              IN point (seconds or mm:ss)
            </label>
            <input
              id="cue-in-input"
              type="text"
              className="input-field"
              style={{ width: '100%', marginBottom: '8px' }}
              value={inField}
              onChange={(e) => {
                setInField(e.target.value);
                setValidationError(null);
              }}
            />
            <div className="nudge-row">
              {[-5, -1, 1, 5].map((d) => (
                <button
                  key={d}
                  type="button"
                  className="icon-btn"
                  onClick={() => nudgeIn(d)}
                >
                  {d > 0 ? `+${d}s` : `${d}s`}
                </button>
              ))}
              <button
                type="button"
                className="btn-outline"
                onClick={handleAuditionIn}
              >
                Audition IN
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor="cue-out-input"
              style={{ display: 'block', fontSize: '12px', color: 'var(--dm)', marginBottom: '6px' }}
            >
              OUT point (seconds or mm:ss)
            </label>
            <input
              id="cue-out-input"
              type="text"
              className="input-field"
              style={{ width: '100%', marginBottom: '8px' }}
              value={outField}
              onChange={(e) => {
                setOutField(e.target.value);
                setValidationError(null);
              }}
            />
            <div className="nudge-row">
              {[-5, -1, 1, 5].map((d) => (
                <button
                  key={d}
                  type="button"
                  className="icon-btn"
                  onClick={() => nudgeOut(d)}
                >
                  {d > 0 ? `+${d}s` : `${d}s`}
                </button>
              ))}
              <button
                type="button"
                className="btn-outline"
                onClick={handleAuditionOut}
              >
                Audition OUT (-8s)
              </button>
            </div>
          </div>
        </div>

        {validationError && (
          <div style={{ color: 'var(--danger)', fontSize: '12px', marginTop: '14px' }}>
            {validationError}
          </div>
        )}

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: '24px',
            paddingTop: '16px',
            borderTop: '1px solid var(--ln)',
          }}
        >
          <span style={{ fontSize: '12px', color: 'var(--dm)' }}>
            {parsedIn !== null && parsedOut !== null && parsedOut > parsedIn
              ? `Cut window: ${formatTime(parsedIn)} to ${formatTime(parsedOut)} (${Math.round(parsedOut - parsedIn)}s)`
              : 'Invalid cut range'}
          </span>
          <div style={{ display: 'flex', gap: '10px' }}>
            <button type="button" className="btn-outline" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn-primary"
              style={{ padding: '12px 24px', fontSize: '20px' }}
              onClick={() => void handleSave()}
            >
              Save to local overrides
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export const CueEditorModal: React.FC = () => {
  const { state, openCueEditor, saveCutOverride, findTrackById } = useApp();
  const trackId = state.cueEditorTrackId;
  const track = trackId ? findTrackById(trackId) : null;

  if (!track) return null;

  return (
    <CueEditorBody
      key={`${track.id}-${track.cut.in}-${track.cut.out}`}
      track={track}
      onClose={() => openCueEditor(null)}
      onSaveOverride={saveCutOverride}
    />
  );
};
