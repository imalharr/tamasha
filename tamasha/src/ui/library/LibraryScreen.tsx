import React, { useRef, useState } from 'react';
import { formatTime } from '../../lib/time';
import { useApp } from '../../state/useApp';
import { TopHeader } from '../shared/TopHeader';

export const LibraryScreen: React.FC = () => {
  const {
    state,
    openCueEditor,
    retryBadTrack,
    loadLibraryFromFile,
  } = useApp();

  const [searchQuery, setSearchQuery] = useState('');
  const [langFilter, setLangFilter] = useState<string>('ALL');
  const [kindFilter, setKindFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'PLAYABLE' | 'UNPLAYABLE' | 'LOW_CONF' | 'OVERRIDDEN'>('ALL');
  const filePickerRef = useRef<HTMLInputElement | null>(null);
  const [fileLoadMessage, setFileLoadMessage] = useState<string | null>(null);

  const library = state.library;

  if (!library) {
    return (
      <div className="library-page">
        <TopHeader />
        <h1 className="library-heading">Library</h1>
        <p style={{ color: 'var(--dm)' }}>No library loaded.</p>
      </div>
    );
  }

  const tracks = library.tracks;
  const playableCount = tracks.filter((t) => t.playable && !state.badIds.includes(t.id)).length;
  const unplayableTracks = tracks.filter((t) => !t.playable || state.badIds.includes(t.id));
  const lowConfCount = tracks.filter((t) => t.cut.confidence === 'low').length;
  const overridesCount = Object.keys(state.overrides).length;

  const langCounts: Record<string, number> = {};
  const kindCounts: Record<string, number> = {};
  const unplayableReasons: Record<string, number> = {};

  for (const t of tracks) {
    langCounts[t.language] = (langCounts[t.language] ?? 0) + 1;
    const kKey = `${t.language}: ${t.kind}`;
    kindCounts[kKey] = (kindCounts[kKey] ?? 0) + 1;
    if (!t.playable) {
      const r = t.playable_reason || 'unspecified';
      unplayableReasons[r] = (unplayableReasons[r] ?? 0) + 1;
    }
  }

  const allKinds = Array.from(new Set(tracks.map((t) => t.kind)));

  const filteredTracks = tracks.filter((t) => {
    if (langFilter !== 'ALL' && t.language !== langFilter) return false;
    if (kindFilter !== 'ALL' && t.kind !== kindFilter) return false;
    const isRuntimeBad = state.badIds.includes(t.id);
    if (statusFilter === 'PLAYABLE' && (!t.playable || isRuntimeBad)) return false;
    if (statusFilter === 'UNPLAYABLE' && t.playable && !isRuntimeBad) return false;
    if (statusFilter === 'LOW_CONF' && t.cut.confidence !== 'low') return false;
    if (statusFilter === 'OVERRIDDEN' && !state.overrides[t.id]) return false;

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const match =
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.id.toLowerCase().includes(q) ||
        t.channel.toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });

  const handleExportOverrides = () => {
    const payload: Record<string, { in: number; out: number }> = {};
    for (const [id, cut] of Object.entries(state.overrides)) {
      payload[id] = {
        in: Number(cut.in.toFixed(2)),
        out: Number(cut.out.toFixed(2)),
      };
    }
    const jsonString = JSON.stringify(payload, null, 2);
    const blob = new Blob([jsonString], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'overrides.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await loadLibraryFromFile(file);
      setFileLoadMessage(`Loaded and stored "${file.name}" in IndexedDB.`);
    } catch (err) {
      setFileLoadMessage(
        err instanceof Error ? `Error: ${err.message}` : 'Failed to parse library file.'
      );
    }
  };

  return (
    <div className="library-page">
      <TopHeader />

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-end',
          flexWrap: 'wrap',
          gap: '16px',
        }}
      >
        <div>
          <h1 className="library-heading">Library</h1>
          <p style={{ margin: 0, fontSize: '13px', color: 'var(--dm)' }}>
            Version {library.version} | Generated {new Date(library.generated_at).toLocaleString()}
          </p>
        </div>

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <input
            ref={filePickerRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={(e) => void handleFileUpload(e)}
          />
          <button
            type="button"
            className="btn-outline"
            onClick={() => filePickerRef.current?.click()}
          >
            Load library.json from disk
          </button>
          <button
            type="button"
            className="btn-primary"
            style={{ padding: '12px 22px', fontSize: '18px' }}
            onClick={handleExportOverrides}
          >
            Export overrides ({overridesCount})
          </button>
        </div>
      </div>

      {fileLoadMessage && (
        <div className="banner-alert" role="status">
          <span>{fileLoadMessage}</span>
          <button
            type="button"
            className="btn-outline"
            onClick={() => setFileLoadMessage(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="library-stats-grid">
        <div>
          <div className="stat-block-label">Total tracks</div>
          <div className="stat-block-value">{tracks.length}</div>
          <div style={{ fontSize: '11px', color: 'var(--dm)', marginTop: '4px' }}>
            {playableCount} playable / {unplayableTracks.length} unplayable
          </div>
        </div>

        <div>
          <div className="stat-block-label">Low-confidence cuts</div>
          <div className="stat-block-value" style={{ color: 'var(--a)' }}>
            {lowConfCount}
          </div>
          <div style={{ fontSize: '11px', color: 'var(--dm)', marginTop: '4px' }}>
            {overridesCount} manual overrides saved locally
          </div>
        </div>

        <div>
          <div className="stat-block-label">Counts by language</div>
          <div style={{ fontSize: '12px', marginTop: '6px', lineHeight: 1.6 }}>
            {Object.entries(langCounts).map(([lang, count]) => (
              <div key={lang}>
                {lang}: <strong>{count}</strong>
              </div>
            ))}
          </div>
        </div>

        <div>
          <div className="stat-block-label">Counts by kind</div>
          <div style={{ fontSize: '12px', marginTop: '6px', lineHeight: 1.6 }}>
            {Object.entries(kindCounts).map(([k, count]) => (
              <div key={k}>
                {k}: <strong>{count}</strong>
              </div>
            ))}
          </div>
        </div>

        <div>
          <div className="stat-block-label">Unplayable reasons</div>
          <div style={{ fontSize: '12px', marginTop: '6px', lineHeight: 1.6 }}>
            {Object.keys(unplayableReasons).length === 0 && state.badIds.length === 0 ? (
              <span style={{ color: 'var(--dm)' }}>None</span>
            ) : (
              <>
                {Object.entries(unplayableReasons).map(([reason, cnt]) => (
                  <div key={reason}>
                    {reason}: <strong>{cnt}</strong>
                  </div>
                ))}
                {state.badIds.length > 0 && (
                  <div>
                    Runtime failed (badIds): <strong>{state.badIds.length}</strong>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {state.badIds.length > 0 && (
        <div style={{ marginTop: '28px', padding: '16px', border: '1px solid var(--danger)' }}>
          <h2 className="section-heading-sm" style={{ margin: '0 0 8px' }}>
            Runtime failed tracks (badIds: {state.badIds.length})
          </h2>
          <p style={{ margin: '0 0 12px', fontSize: '12px', color: 'var(--dm)' }}>
            These video IDs reported YouTube error codes (2, 5, 100, 101, or 150) at runtime and
            are excluded from new sets. Click Retry to restore a track.
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {state.badIds.map((badId) => {
              const t = tracks.find((trk) => trk.id === badId);
              return (
                <div
                  key={badId}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '8px 0',
                    borderBottom: '1px solid var(--ln)',
                  }}
                >
                  <span>
                    <strong>{t ? t.title : badId}</strong>{' '}
                    <span style={{ color: 'var(--dm)' }}>({badId})</span>
                  </span>
                  <button
                    type="button"
                    className="btn-outline"
                    onClick={() => void retryBadTrack(badId)}
                  >
                    Retry
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="library-filters-bar">
        <input
          type="text"
          className="input-field"
          style={{ minWidth: '240px', flex: 1 }}
          placeholder="Search title, artist, channel, or video ID..."
          value={searchQuery}
          aria-label="Search library tracks"
          onChange={(e) => setSearchQuery(e.target.value)}
        />

        <select
          className="input-field"
          value={langFilter}
          aria-label="Filter by language"
          onChange={(e) => setLangFilter(e.target.value)}
        >
          <option value="ALL">All languages</option>
          {library.taxonomy.languages.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>

        <select
          className="input-field"
          value={kindFilter}
          aria-label="Filter by kind"
          onChange={(e) => setKindFilter(e.target.value)}
        >
          <option value="ALL">All kinds</option>
          {allKinds.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>

        <select
          className="input-field"
          value={statusFilter}
          aria-label="Filter by status"
          onChange={(e) =>
            setStatusFilter(
              e.target.value as
                | 'ALL'
                | 'PLAYABLE'
                | 'UNPLAYABLE'
                | 'LOW_CONF'
                | 'OVERRIDDEN'
            )
          }
        >
          <option value="ALL">All statuses ({tracks.length})</option>
          <option value="PLAYABLE">Playable only ({playableCount})</option>
          <option value="UNPLAYABLE">Unplayable / Failed ({unplayableTracks.length})</option>
          <option value="LOW_CONF">Low-confidence cuts ({lowConfCount})</option>
          <option value="OVERRIDDEN">Manually overridden ({overridesCount})</option>
        </select>
      </div>

      <div className="library-table">
        {filteredTracks.map((track) => {
          const isBad = state.badIds.includes(track.id);
          const hasOverride = Boolean(state.overrides[track.id]);

          return (
            <div key={track.id} className="library-track-row">
              <div>
                <div
                  style={{
                    fontFamily: 'var(--font-display)',
                    fontSize: '24px',
                    letterSpacing: '0.02em',
                  }}
                >
                  {track.title}
                </div>
                <div style={{ fontSize: '11px', color: 'var(--dm)' }}>
                  {track.artist} | ID: {track.id}
                </div>
              </div>

              <div style={{ fontSize: '12px' }}>
                {track.language}
                <div style={{ fontSize: '11px', color: 'var(--dm)' }}>{track.kind}</div>
              </div>

              <div style={{ fontSize: '12px' }}>
                E{track.energy}/10
                <div style={{ fontSize: '11px', color: 'var(--dm)' }}>
                  {track.bpm ? `${track.bpm} BPM` : 'No BPM'}
                </div>
              </div>

              <div style={{ fontSize: '12px' }}>
                {formatTime(track.cut.in)} - {formatTime(track.cut.out)}
                <div style={{ fontSize: '11px', color: 'var(--dm)' }}>
                  {track.cut.source} ({track.cut.confidence})
                  {hasOverride ? ' *' : ''}
                </div>
              </div>

              <div>
                {!track.playable ? (
                  <span className="set-badge danger">
                    Unplayable: {track.playable_reason || 'blocked'}
                  </span>
                ) : isBad ? (
                  <span className="set-badge danger">Runtime badId</span>
                ) : track.cut.confidence === 'low' ? (
                  <span className="set-badge">Low confidence</span>
                ) : (
                  <span style={{ fontSize: '11px', color: 'var(--dm)' }}>Playable</span>
                )}
              </div>

              <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                {isBad && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => void retryBadTrack(track.id)}
                  >
                    Retry
                  </button>
                )}
                <button
                  type="button"
                  className="btn-outline"
                  onClick={() => openCueEditor(track.id)}
                >
                  Cue editor
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
