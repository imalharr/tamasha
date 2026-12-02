import React, { useState } from 'react';
import type { Track } from '../../lib/library';
import { formatDurationWords, formatTime } from '../../lib/time';
import { useApp } from '../../state/useApp';
import { TopHeader } from '../shared/TopHeader';

function buildEnergyArcSvgPaths(tracks: Track[]): {
  curvePath: string;
  stemsPath: string;
} {
  const width = 1100;
  const height = 120;
  if (tracks.length === 0) {
    return { curvePath: '', stemsPath: '' };
  }
  const mapY = (energy: number): number => {
    const clamped = Math.max(1, Math.min(10, energy));
    return Math.round(108 - ((clamped - 1) / 9) * 90);
  };

  if (tracks.length === 1) {
    const y = mapY(tracks[0].energy);
    return {
      curvePath: `M0 ${y} L${width} ${y}`,
      stemsPath: `M550 ${y}V${height}`,
    };
  }

  const pts = tracks.map((t, i) => {
    const x = Math.round(60 + (i / (tracks.length - 1)) * (width - 120));
    const y = mapY(t.energy);
    return { x, y };
  });

  let curve = `M0 ${pts[0].y} L${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const curr = pts[i];
    const next = pts[i + 1];
    const midX = Math.round((curr.x + next.x) / 2);
    curve += ` C${midX} ${curr.y} ${midX} ${next.y} ${next.x} ${next.y}`;
  }
  curve += ` L${width} ${pts[pts.length - 1].y}`;

  const stems = pts.map((p) => `M${p.x} ${p.y}V${height}`).join('');
  return { curvePath: curve, stemsPath: stems };
}

export const SetScreen: React.FC = () => {
  const {
    state,
    navigate,
    rebuildCurrentSet,
    swapSetTrack,
    removeSetItem,
    moveSetItem,
    changeSetTransitionPad,
    insertTransitionInSet,
    saveCurrentSet,
    startLiveSet,
    openCueEditor,
  } = useApp();

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [setNameInput, setSetNameInput] = useState('');
  const [savedBanner, setSavedBanner] = useState<string | null>(null);

  const currentSet = state.currentSet;

  if (!currentSet) {
    return (
      <div className="set-page">
        <TopHeader />
        <h1 className="set-heading">Tonight's set</h1>
        <p className="set-subcopy">No set built yet. Start from the wizard to build your set.</p>
        <button
          type="button"
          className="btn-primary"
          onClick={() => navigate('#/')}
        >
          Go to wizard →
        </button>
      </div>
    );
  }

  const { curvePath, stemsPath } = buildEnergyArcSvgPaths(currentSet.tracks);

  const trackOrdinalByItemIdx = currentSet.items.map((_, idx) => {
    let count = 0;
    for (let j = 0; j < idx; j++) {
      if (currentSet.items[j].type === 'track') count += 1;
    }
    return count;
  });

  return (
    <div className="set-page">
      <TopHeader />

      <h1 className="set-heading">Tonight's set</h1>
      <p className="set-subcopy">
        {currentSet.tracks.length} songs, about {formatDurationWords(currentSet.totalSeconds)} with
        the cuts ({formatTime(currentSet.totalSeconds)} total). Drag or use Up/Down to reorder.
      </p>

      {currentSet.relaxationNote && (
        <div className="banner-alert" role="status">
          <span>{currentSet.relaxationNote}</span>
        </div>
      )}

      {savedBanner && (
        <div className="banner-alert" role="status">
          <span>{savedBanner}</span>
          <button
            type="button"
            className="btn-outline"
            onClick={() => setSavedBanner(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="set-arc-box">
        <div className="set-arc-label">Energy across the night</div>
        <svg
          viewBox="0 0 1100 120"
          preserveAspectRatio="none"
          role="img"
          aria-label="Energy curve across the set"
          style={{ display: 'block', width: '100%', height: '120px' }}
        >
          {stemsPath && <path d={stemsPath} stroke="#2B2733" strokeWidth="1" />}
          {curvePath && (
            <path d={curvePath} fill="none" stroke="#F0771F" strokeWidth="2.5" />
          )}
        </svg>
      </div>

      <div className="set-list">
        {currentSet.items.map((item, itemIdx) => {
          if (item.type === 'transition') {
            const pad =
              state.pads.find((p) => p.id === item.padId) ?? state.pads[0] ?? null;
            const bars = item.bars ?? pad?.defaultBars ?? 4;
            const repeats = item.repeats ?? pad?.defaultRepeats ?? 2;

            return (
              <div
                key={item.id}
                className="set-transition-row"
                draggable
                onDragStart={() => setDragIndex(itemIdx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragIndex !== null && dragIndex !== itemIdx) {
                    moveSetItem(dragIndex, itemIdx);
                  }
                  setDragIndex(null);
                }}
              >
                <div className="set-transition-left">
                  <span className="set-transition-bar" aria-hidden="true" />
                  <span style={{ fontSize: '12px', color: 'var(--b)' }}>
                    {pad ? `${pad.category} drop` : 'Voice drop'}
                  </span>
                  <span style={{ fontSize: '12px', color: 'var(--dm)' }}>
                    {pad ? pad.name : 'Transition pad'}, then {bars} bars, repeated{' '}
                    {repeats === 1 ? 'once' : repeats === 2 ? 'twice' : '4 times'}
                  </span>
                </div>

                <div className="set-row-actions">
                  <select
                    className="input-field"
                    value={item.padId}
                    aria-label="Select transition pad"
                    onChange={(e) => changeSetTransitionPad(itemIdx, e.target.value)}
                  >
                    {state.pads.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.category}: {p.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="icon-btn"
                    disabled={itemIdx === 0}
                    aria-label="Move transition up"
                    onClick={() => moveSetItem(itemIdx, itemIdx - 1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    disabled={itemIdx === currentSet.items.length - 1}
                    aria-label="Move transition down"
                    onClick={() => moveSetItem(itemIdx, itemIdx + 1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Remove transition"
                    onClick={() => removeSetItem(itemIdx)}
                  >
                    ×
                  </button>
                </div>
              </div>
            );
          }

          const trackIndex = trackOrdinalByItemIdx[itemIdx];
          const { track } = item;
          const cutLength = Math.max(1, Math.round(track.cut.out - track.cut.in));
          const isBad = state.badIds.includes(track.id);

          return (
            <div
              key={item.id}
              className={`set-track-row ${dragIndex === itemIdx ? 'dragging' : ''}`}
              draggable
              onDragStart={() => setDragIndex(itemIdx)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragIndex !== null && dragIndex !== itemIdx) {
                  moveSetItem(dragIndex, itemIdx);
                }
                setDragIndex(null);
              }}
            >
              <span className="set-track-num">{trackIndex + 1}</span>

              <div>
                <div className="set-track-title">{track.title}</div>
                <div className="set-track-meta">
                  <span>{track.artist}</span>
                  <span>
                    {track.language} / {track.kind}
                  </span>
                  {track.bpm && <span>{track.bpm} BPM</span>}
                  {track.cut.confidence === 'low' && (
                    <span className="set-badge">Low-confidence cut</span>
                  )}
                  {(!track.playable || isBad) && (
                    <span className="set-badge danger">
                      Unplayable{track.playable_reason ? `: ${track.playable_reason}` : ''}
                    </span>
                  )}
                </div>
              </div>

              <div
                className="segmented-energy"
                role="img"
                aria-label={`Energy ${track.energy} of 10`}
                title={`Energy ${track.energy} / 10`}
              >
                {Array.from({ length: 10 }, (_, segIdx) => (
                  <div
                    key={segIdx}
                    className={`segmented-energy-cell ${segIdx < track.energy ? 'filled' : ''}`}
                  />
                ))}
              </div>

              <div className="set-cut-info">
                {formatTime(track.cut.in)} - {formatTime(track.cut.out)}
                <span className="set-cut-len">{cutLength}s cut</span>
              </div>

              <div className="set-row-actions">
                <button
                  type="button"
                  className="icon-btn"
                  title="Swap with next best candidate"
                  onClick={() => swapSetTrack(trackIndex)}
                >
                  Swap
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="Edit IN and OUT cut points"
                  onClick={() => openCueEditor(track.id)}
                >
                  Edit cut
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="Insert transition pad after this song"
                  onClick={() =>
                    insertTransitionInSet(itemIdx, state.pads[0]?.id ?? 'pad-1')
                  }
                >
                  + Pad
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={itemIdx === 0}
                  aria-label={`Move ${track.title} up`}
                  onClick={() => moveSetItem(itemIdx, itemIdx - 1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={itemIdx === currentSet.items.length - 1}
                  aria-label={`Move ${track.title} down`}
                  onClick={() => moveSetItem(itemIdx, itemIdx + 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Remove ${track.title}`}
                  onClick={() => removeSetItem(itemIdx)}
                >
                  ×
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="set-footer-bar">
        <div className="set-footer-left">
          <button
            type="button"
            className="btn-outline"
            onClick={rebuildCurrentSet}
          >
            Rebuild (new seed)
          </button>
          <button
            type="button"
            className="btn-outline"
            onClick={() => {
              setSetNameInput(
                `${currentSet.input.night.toUpperCase()} set (${currentSet.tracks.length} songs)`
              );
              setSaveModalOpen(true);
            }}
          >
            Save set
          </button>
        </div>

        <button
          type="button"
          className="btn-primary"
          style={{ padding: '20px 32px', fontSize: '22px' }}
          disabled={currentSet.tracks.length === 0}
          onClick={startLiveSet}
        >
          Start set →
        </button>
      </div>

      {saveModalOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Save set">
          <div className="modal-box" style={{ maxWidth: '460px' }}>
            <h2
              style={{
                fontFamily: 'var(--font-display)',
                fontSize: '32px',
                margin: '0 0 12px',
                fontWeight: 400,
              }}
            >
              Save set
            </h2>
            <input
              type="text"
              className="input-field"
              style={{ width: '100%' }}
              value={setNameInput}
              onChange={(e) => setSetNameInput(e.target.value)}
              placeholder="Name this set"
            />
            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                gap: '10px',
                marginTop: '20px',
              }}
            >
              <button
                type="button"
                className="btn-outline"
                onClick={() => setSaveModalOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary"
                style={{ padding: '10px 22px', fontSize: '18px' }}
                onClick={() => {
                  saveCurrentSet(setNameInput);
                  setSaveModalOpen(false);
                  setSavedBanner(`Saved "${setNameInput.trim() || 'Untitled set'}" to wizard.`);
                }}
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
