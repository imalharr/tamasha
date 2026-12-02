import React, { useEffect, useRef, useState } from 'react';
import type { DeckSnapshot } from '../../engine/mixer';
import type { Track } from '../../lib/library';
import { formatTime } from '../../lib/time';
import { useApp } from '../../state/useApp';
import { TopHeader } from '../shared/TopHeader';

function formatLogDownloadFilename(date: Date = new Date()): string {
  const yyyy = String(date.getFullYear());
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `tamasha-log-${yyyy}${mm}${dd}-${hh}${min}.txt`;
}

function renderWaveformOrTimeline(
  track: Track | null,
  currentTime: number,
  duration: number,
  accentColor: string
): React.ReactNode {
  const totalDur = Math.max(1, duration || track?.duration || 180);
  const cutIn = track ? Math.max(0, Math.min(totalDur, track.cut.in)) : 0;
  const cutOut = track ? Math.max(cutIn + 1, Math.min(totalDur, track.cut.out)) : totalDur;
  const playhead = Math.max(0, Math.min(totalDur, currentTime));

  const inX = (cutIn / totalDur) * 600;
  const outX = (cutOut / totalDur) * 600;
  const headX = (playhead / totalDur) * 600;

  if (track && Array.isArray(track.waveform) && track.waveform.length === 600) {
    const topPts: string[] = [];
    const botPts: string[] = [];
    for (let i = 0; i < 600; i += 4) {
      const amp = Math.max(0.05, Math.min(1, track.waveform[i]));
      const yTop = Math.round(40 - amp * 34);
      const yBot = Math.round(40 + amp * 34);
      topPts.push(`${i === 0 ? 'M' : 'L'}${i} ${yTop}`);
      botPts.unshift(`L${i} ${yBot}`);
    }
    const polyPath = `${topPts.join(' ')} ${botPts.join(' ')} Z`;

    return (
      <svg
        viewBox="0 0 600 80"
        preserveAspectRatio="none"
        role="img"
        aria-label="Waveform with IN and OUT markers"
        style={{ display: 'block', width: '100%', height: '64px' }}
      >
        <path d={polyPath} fill="#54505F" />
        <rect
          x={inX}
          y="0"
          width={Math.max(2, outX - inX)}
          height="80"
          fill={accentColor}
          fillOpacity="0.28"
        />
        <path d={`M${inX} 0V80M${outX} 0V80`} stroke={accentColor} strokeWidth="2" />
        <path d={`M${headX} 0V80`} stroke="#EAE4D8" strokeWidth="2.5" />
      </svg>
    );
  }

  return (
    <svg
      viewBox="0 0 600 80"
      preserveAspectRatio="none"
      role="img"
      aria-label="Timeline bar with IN and OUT bracket and playhead"
      style={{ display: 'block', width: '100%', height: '64px' }}
    >
      <rect x="0" y="34" width="600" height="12" fill="#231F2B" />
      <rect
        x={inX}
        y="26"
        width={Math.max(2, outX - inX)}
        height="28"
        fill={accentColor}
        fillOpacity="0.28"
      />
      <path
        d={`M${inX + 8} 16H${inX}V64H${inX + 8} M${outX - 8} 16H${outX}V64H${outX - 8}`}
        fill="none"
        stroke={accentColor}
        strokeWidth="2.5"
      />
      <path d={`M${headX} 8V72`} stroke="#EAE4D8" strokeWidth="2.5" />
    </svg>
  );
}

const DeckChannelStrip: React.FC<{
  deck: DeckSnapshot;
  accentColor: string;
  ytContainerRef: React.RefObject<HTMLDivElement | null>;
  started: boolean;
  onVolumeChange: (vol: number) => void;
}> = ({ deck, accentColor, ytContainerRef, started, onVolumeChange }) => {
  const isDeckA = deck.id === 'A';
  const activeStatuses = new Set(['LIVE', 'FADING IN', 'FADING OUT', 'STINGER']);
  const isChipActive = activeStatuses.has(deck.status);
  const shouldSpin = deck.isPlaying || deck.status === 'LIVE' || deck.status === 'FADING IN';

  let cutProgress = 0;
  if (deck.track) {
    const span = Math.max(1, deck.track.cut.out - deck.track.cut.in);
    cutProgress = Math.max(
      0,
      Math.min(1, (deck.currentTime - deck.track.cut.in) / span)
    );
  }

  const isNeedleOnRecord =
    deck.track !== null &&
    (deck.status === 'LIVE' ||
      deck.status === 'FADING IN' ||
      deck.status === 'FADING OUT' ||
      deck.status === 'STINGER' ||
      deck.isPlaying);

  const needleX = isNeedleOnRecord ? Math.round(288 - cutProgress * 64) : 356;
  const needleY = isNeedleOnRecord ? Math.round(92 + cutProgress * 36) : 124;
  const elbowX = isNeedleOnRecord ? 332 : 356;
  const elbowY = isNeedleOnRecord ? 64 : 70;

  return (
    <div className="deck-strip">
      <div className="deck-header-row">
        <span style={{ fontSize: '12px', color: accentColor, fontWeight: 500 }}>
          DECK {deck.id}
        </span>
        <span
          className={`status-chip ${isDeckA ? 'deck-a' : 'deck-b'} ${isChipActive ? 'active' : ''}`}
        >
          {deck.status}
        </span>
      </div>

      <div className="platter-wrap">
        <div className={`platter-disc ${shouldSpin ? 'spin' : ''}`}>
          <svg
            viewBox="0 0 340 340"
            role="img"
            aria-label={`Record on deck ${deck.id}`}
            style={{ display: 'block', width: '100%', height: '100%' }}
          >
            <circle cx="170" cy="170" r="166" fill="#07060A" stroke="#231F2B" strokeWidth="3" />
            <circle cx="170" cy="170" r="150" fill="none" stroke="#15121B" strokeWidth="1" />
            <circle cx="170" cy="170" r="138" fill="none" stroke="#15121B" strokeWidth="1" />
            <circle cx="170" cy="170" r="126" fill="none" stroke="#15121B" strokeWidth="1" />
            <circle cx="170" cy="170" r="114" fill="none" stroke="#15121B" strokeWidth="1" />
            <circle cx="170" cy="170" r="102" fill="none" stroke="#15121B" strokeWidth="1" />
            <circle cx="170" cy="170" r="90" fill="none" stroke="#15121B" strokeWidth="1" />
            <circle cx="170" cy="170" r="78" fill="none" stroke="#15121B" strokeWidth="1" />
            <circle cx="170" cy="170" r="62" fill={accentColor} />
            <circle cx="170" cy="170" r="5" fill="#0D0B12" />
            <text
              x="170"
              y="150"
              textAnchor="middle"
              fontFamily="Bebas Neue, sans-serif"
              fontWeight="400"
              fontSize="22"
              fill="#0D0B12"
            >
              {deck.id}
            </text>
            <text
              x="170"
              y="198"
              textAnchor="middle"
              fontFamily="DM Mono, monospace"
              fontSize="9"
              fill="#0D0B12"
            >
              33 1/3
            </text>
          </svg>
        </div>

        <svg
          viewBox="0 0 380 340"
          aria-hidden="true"
          className="platter-tonearm"
        >
          <circle cx="350" cy="30" r="15" fill="#231F2B" stroke="#54505F" />
          <path
            d={`M350 30L${elbowX} ${elbowY}L${needleX} ${needleY}`}
            fill="none"
            stroke={isNeedleOnRecord ? '#EAE4D8' : '#6A6575'}
            strokeWidth="5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle
            cx={needleX}
            cy={needleY}
            r="6"
            fill={isNeedleOnRecord ? accentColor : '#54505F'}
          />
        </svg>
      </div>

      <div className="deck-track-title">
        {deck.track ? deck.track.title : 'No track loaded'}
      </div>
      <div className="deck-track-artist">
        {deck.track ? deck.track.artist : 'Idle channel'}
      </div>

      <div className="deck-waveform-box">
        {renderWaveformOrTimeline(
          deck.track,
          deck.currentTime,
          deck.duration,
          accentColor
        )}
      </div>

      <div className="deck-time-row">
        <span style={{ color: accentColor }}>
          In {deck.track ? formatTime(deck.track.cut.in) : '0:00'}
        </span>
        <span>
          {formatTime(deck.currentTime)} /{' '}
          {deck.track ? formatTime(deck.track.cut.out) : '0:00'}
        </span>
        <span style={{ color: accentColor }}>
          Out {deck.track ? formatTime(deck.track.cut.out) : '0:00'}
        </span>
      </div>

      <div className="deck-bottom-row">
        <div className="yt-source-tile">
          <div ref={ytContainerRef} style={{ width: '200px', height: '200px' }} />
          {!started && (
            <div className="yt-source-placeholder">
              YouTube source
              <br />
              kept visible, 200 x 200
            </div>
          )}
        </div>

        <div className="deck-fader-unit">
          <div className="vertical-fader-track">
            <input
              type="range"
              min={0}
              max={100}
              value={deck.volume}
              aria-label={`Deck ${deck.id} channel volume fader`}
              className="vertical-fader-input"
              onChange={(e) => onVolumeChange(Number(e.target.value))}
            />
          </div>
          <div
            className="segmented-meter"
            role="img"
            aria-label={`Deck ${deck.id} level ${deck.volume}%`}
          >
            <div
              className={`segmented-meter-fill ${isDeckA ? 'deck-a' : 'deck-b'}`}
              style={{ height: `${deck.volume}%` }}
            />
          </div>
        </div>

        <div style={{ fontSize: '11px', color: 'var(--dm)', lineHeight: 1.5, maxWidth: '130px' }}>
          Vol: {deck.volume}%
          <br />
          The player stays on screen. The record is what you watch.
        </div>
      </div>
    </div>
  );
};

export const LiveScreen: React.FC = () => {
  const { state, mixer, updateSettings } = useApp();
  const snap = state.mixerSnapshot;

  const ytARef = useRef<HTMLDivElement | null>(null);
  const ytBRef = useRef<HTMLDivElement | null>(null);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  const [selectedPadId, setSelectedPadId] = useState<string>(
    state.pads[0]?.id ?? 'pad-1'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [dragQueueIdx, setDragQueueIdx] = useState<number | null>(null);
  const [copiedNotice, setCopiedNotice] = useState(false);

  useEffect(() => {
    if (logEndRef.current && typeof logEndRef.current.scrollIntoView === 'function') {
      logEndRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [snap.logs.length]);

  const handleStartTap = async () => {
    if (!ytARef.current || !ytBRef.current) return;
    if (!snap.deckA.track && state.currentSet && state.currentSet.items.length > 0) {
      mixer.loadSetItems(state.currentSet.items);
    } else if (!snap.deckA.track && state.library && state.library.tracks.length > 0) {
      const fallbackItems = state.library.tracks
        .filter((t) => t.playable && !state.badIds.includes(t.id))
        .slice(0, 6)
        .map((t, idx) => ({
          type: 'track' as const,
          id: `auto-${t.id}-${idx}`,
          track: t,
          targetEnergy: t.energy,
        }));
      mixer.loadSetItems(fallbackItems);
    }
    await mixer.startSet(ytARef.current, ytBRef.current);
  };

  const handleCopyLog = async () => {
    const text = mixer.formatDiagnosticsLog();
    try {
      await navigator.clipboard.writeText(text);
      setCopiedNotice(true);
      window.setTimeout(() => setCopiedNotice(false), 1800);
    } catch {
      // Fallback copy via temporary textarea
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopiedNotice(true);
      window.setTimeout(() => setCopiedNotice(false), 1800);
    }
  };

  const handleDownloadLog = () => {
    const text = mixer.formatDiagnosticsLog();
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = formatLogDownloadFilename(new Date());
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const searchResults =
    searchQuery.trim().length > 0 && state.library
      ? state.library.tracks
          .filter((t) => {
            if (!t.playable || state.badIds.includes(t.id)) return false;
            const q = searchQuery.toLowerCase();
            return (
              t.title.toLowerCase().includes(q) ||
              t.artist.toLowerCase().includes(q) ||
              t.language.toLowerCase().includes(q) ||
              t.kind.toLowerCase().includes(q)
            );
          })
          .slice(0, 8)
      : [];

  const summaryLine = state.currentSet
    ? `${state.currentSet.input.languages.join(', ') || 'All languages'}. ${state.currentSet.input.night}. ${state.currentSet.input.crowd} crowd.`
    : 'Live mixing desk';

  return (
    <div className="live-page">
      <TopHeader />

      <div className="live-capability-line">
        <span>{summaryLine}</span>
        <span>
          Volume control:{' '}
          <strong style={{ color: 'var(--tx)' }}>
            {snap.volumeControl === null
              ? 'tested at start'
              : snap.volumeControl
                ? 'yes'
                : 'no'}
          </strong>{' '}
          | Wake lock:{' '}
          <strong style={{ color: 'var(--tx)' }}>
            {snap.wakeLockActive ? 'yes' : 'no'}
          </strong>{' '}
          | Crossfade: {state.settings.crossfadeSeconds}s
        </span>
      </div>

      {snap.volumeControl === false && (
        <div className="banner-alert" role="alert">
          <span>Hard cuts only on this device (browser blocks IFrame volume changes).</span>
        </div>
      )}

      {snap.stalled && (
        <div className="banner-alert" role="alert" style={{ borderColor: 'var(--danger)' }}>
          <span>
            Playback stalled on Deck {snap.liveDeckId} for over 8 seconds. Check network or tap
            SKIP.
          </span>
          <button
            type="button"
            className="btn-outline"
            onClick={() => mixer.skipNow()}
          >
            Skip now
          </button>
        </div>
      )}

      {snap.finished && (
        <div className="banner-alert" role="status">
          <span>SET FINISHED: All queued songs have played.</span>
        </div>
      )}

      <div className="live-decks-grid">
        <DeckChannelStrip
          deck={snap.deckA}
          accentColor="#F0771F"
          ytContainerRef={ytARef}
          started={snap.started}
          onVolumeChange={(v) => mixer.setDeckVolume('A', v)}
        />

        <div className="mixer-center-col">
          <div className="mixer-meters-pair">
            <div
              className="segmented-meter"
              style={{ height: '110px' }}
              role="img"
              aria-label={`Center Deck A level ${snap.deckA.volume}%`}
            >
              <div
                className="segmented-meter-fill deck-a"
                style={{ height: `${snap.deckA.volume}%` }}
              />
            </div>
            <div
              className="segmented-meter"
              style={{ height: '110px' }}
              role="img"
              aria-label={`Center Deck B level ${snap.deckB.volume}%`}
            >
              <div
                className="segmented-meter-fill deck-b"
                style={{ height: `${snap.deckB.volume}%` }}
              />
            </div>
          </div>

          <div style={{ fontSize: '12px', color: 'var(--dm)', textAlign: 'center' }}>
            Crossfader ({snap.mode.toUpperCase()})
          </div>

          <div className="crossfader-box">
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(snap.crossfader * 100)}
              aria-label="Horizontal crossfader between Deck A and Deck B"
              className="crossfader-input"
              onChange={(e) => mixer.setManualCrossfader(Number(e.target.value) / 100)}
            />
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: '12px',
              color: 'var(--dm)',
            }}
          >
            <span style={{ color: 'var(--a)' }}>A</span>
            <span style={{ color: 'var(--b)' }}>B</span>
          </div>

          {!snap.started && (
            <button
              type="button"
              className="center-btn-start"
              onClick={() => void handleStartTap()}
            >
              START
            </button>
          )}

          <button
            type="button"
            aria-pressed={snap.mode === 'auto'}
            className="center-btn-auto"
            onClick={() => mixer.setAutoMode()}
          >
            Auto
          </button>

          <button
            type="button"
            className="center-btn-skip"
            disabled={!snap.started || snap.finished}
            onClick={() => mixer.skipNow()}
          >
            Skip
          </button>

          <button
            type="button"
            aria-pressed={snap.playFull}
            className="center-btn-auto"
            onClick={() => mixer.setPlayFull(!snap.playFull)}
          >
            Play full
          </button>

          <div>
            <label
              htmlFor="crossfade-sec-slider"
              style={{
                display: 'block',
                fontSize: '11px',
                color: 'var(--dm)',
                textAlign: 'center',
                marginBottom: '4px',
              }}
            >
              Crossfade: {state.settings.crossfadeSeconds}s
            </label>
            <input
              id="crossfade-sec-slider"
              type="range"
              min={1}
              max={15}
              value={state.settings.crossfadeSeconds}
              style={{ width: '100%', accentColor: 'var(--a)' }}
              onChange={(e) =>
                updateSettings({ crossfadeSeconds: Number(e.target.value) })
              }
            />
          </div>

          <div
            style={{
              fontSize: '12px',
              color: 'var(--dm)',
              textAlign: 'center',
              lineHeight: 1.6,
            }}
          >
            {snap.secondsUntilTransition !== null ? (
              <>
                Cuts in {formatTime(snap.secondsUntilTransition)}.
                <br />
                Next: {snap.nextTransitionLabel}.
              </>
            ) : (
              <>
                Ready on Deck {snap.liveDeckId}.
                <br />
                Tap START to begin.
              </>
            )}
          </div>
        </div>

        <DeckChannelStrip
          deck={snap.deckB}
          accentColor="#86B7D4"
          ytContainerRef={ytBRef}
          started={snap.started}
          onVolumeChange={(v) => mixer.setDeckVolume('B', v)}
        />
      </div>

      <div className="live-lower-grid">
        <div>
          <h2 className="section-heading-sm">Up next in queue ({snap.queue.length})</h2>

          <div className="queue-toolbar">
            <select
              className="input-field"
              value={selectedPadId}
              aria-label="Choose stinger pad to insert before next song"
              onChange={(e) => setSelectedPadId(e.target.value)}
            >
              {state.pads.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.category}: {p.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn-outline"
              onClick={() => mixer.insertTransitionBeforeNext(selectedPadId)}
            >
              Insert transition before next song
            </button>
          </div>

          <div style={{ marginBottom: '18px' }}>
            <input
              type="text"
              className="input-field"
              style={{ width: '100%' }}
              placeholder="Search library to add song to queue..."
              value={searchQuery}
              aria-label="Search library to add song"
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchResults.length > 0 && (
              <div
                style={{
                  border: '1px solid var(--ln)',
                  background: 'var(--in)',
                  marginTop: '4px',
                  padding: '8px',
                }}
              >
                {searchResults.map((track) => (
                  <div
                    key={track.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '6px 0',
                      borderBottom: '1px solid var(--ln)',
                    }}
                  >
                    <div>
                      <span style={{ color: 'var(--tx)' }}>{track.title}</span>{' '}
                      <span style={{ color: 'var(--dm)', fontSize: '11px' }}>
                        ({track.artist} | E{track.energy})
                      </span>
                    </div>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => {
                        mixer.appendTrackToQueue(track);
                        setSearchQuery('');
                      }}
                    >
                      + Add
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {snap.queue.length === 0 ? (
            <p style={{ color: 'var(--dm)', fontSize: '12px' }}>
              Queue is empty. Search above to add more songs.
            </p>
          ) : (
            <div className="live-queue-list">
              {snap.queue.map((item, idx) => {
                if (item.type === 'transition') {
                  const pad = state.pads.find((p) => p.id === item.padId);
                  return (
                    <div
                      key={item.id}
                      className="live-queue-row"
                      draggable
                      onDragStart={() => setDragQueueIdx(idx)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => {
                        if (dragQueueIdx !== null && dragQueueIdx !== idx) {
                          mixer.reorderQueue(dragQueueIdx, idx);
                        }
                        setDragQueueIdx(null);
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <span className="set-transition-bar" />
                        <span style={{ color: 'var(--b)', fontSize: '12px' }}>
                          Stinger: {pad?.name ?? item.padId}
                        </span>
                      </div>
                      <div className="set-row-actions">
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={idx === 0}
                          aria-label="Move queue item up"
                          onClick={() => mixer.reorderQueue(idx, idx - 1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={idx === snap.queue.length - 1}
                          aria-label="Move queue item down"
                          onClick={() => mixer.reorderQueue(idx, idx + 1)}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label="Remove stinger from queue"
                          onClick={() => mixer.removeQueueItem(idx)}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  );
                }

                const { track } = item;
                return (
                  <div
                    key={item.id}
                    className="live-queue-row"
                    draggable
                    onDragStart={() => setDragQueueIdx(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (dragQueueIdx !== null && dragQueueIdx !== idx) {
                        mixer.reorderQueue(dragQueueIdx, idx);
                      }
                      setDragQueueIdx(null);
                    }}
                  >
                    <div>
                      <div
                        style={{
                          fontFamily: 'var(--font-display)',
                          fontSize: '22px',
                          letterSpacing: '0.02em',
                        }}
                      >
                        {track.title}
                      </div>
                      <div style={{ fontSize: '11px', color: 'var(--dm)' }}>
                        {track.artist} | {formatTime(track.cut.in)} - {formatTime(track.cut.out)} | E
                        {track.energy}
                      </div>
                    </div>

                    <div className="set-row-actions">
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => mixer.playQueueItemNow(idx)}
                      >
                        Play next now
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        disabled={idx === 0}
                        aria-label={`Move ${track.title} up`}
                        onClick={() => mixer.reorderQueue(idx, idx - 1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        disabled={idx === snap.queue.length - 1}
                        aria-label={`Move ${track.title} down`}
                        onClick={() => mixer.reorderQueue(idx, idx + 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`Remove ${track.title} from queue`}
                        onClick={() => mixer.removeQueueItem(idx)}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '10px',
              flexWrap: 'wrap',
              marginBottom: '12px',
            }}
          >
            <h2 className="section-heading-sm" style={{ margin: 0 }}>
              Timestamped event log
            </h2>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn-outline"
                style={{ padding: '6px 12px', fontSize: '11px' }}
                onClick={() => void handleCopyLog()}
              >
                {copiedNotice ? 'Copied' : 'Copy log'}
              </button>
              <button
                type="button"
                className="btn-outline"
                style={{ padding: '6px 12px', fontSize: '11px' }}
                onClick={handleDownloadLog}
              >
                Download log
              </button>
            </div>
          </div>

          <div className="event-log-list" role="log" aria-live="polite">
            {snap.logs.length === 0 ? (
              <div style={{ color: 'var(--dm)' }}>No events logged yet.</div>
            ) : (
              snap.logs.map((entry) => (
                <div key={entry.id} className="event-log-entry">
                  <span className="event-log-time">{entry.time}</span>
                  <span>{entry.message}</span>
                </div>
              ))
            )}
            <div ref={logEndRef} />
          </div>
        </div>
      </div>
    </div>
  );
};
