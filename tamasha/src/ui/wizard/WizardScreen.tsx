import React, { useState } from 'react';
import type { Track } from '../../lib/library';
import type { CrowdSize, NightMood } from '../../lib/setBuilder';
import { formatDurationWords, parseTime, parseYouTubeId } from '../../lib/time';
import { useApp } from '../../state/useApp';

type WizardStep = 0 | 1 | 2 | 3;

interface QuickRow {
  urlOrId: string;
  inStr: string;
  outStr: string;
  title: string;
}

const DEFAULT_QUICK_ROWS: QuickRow[] = [
  { urlOrId: 'k4yXQkG2s1E', inStr: '0:25', outStr: '1:15', title: 'Kala Chashma' },
  { urlOrId: 'jCEdTq3j-0U', inStr: '0:49', outStr: '1:50', title: 'Gallan Goodiyaan' },
  { urlOrId: '', inStr: '0:30', outStr: '1:30', title: '' },
  { urlOrId: '', inStr: '0:30', outStr: '1:30', title: '' },
  { urlOrId: '', inStr: '0:30', outStr: '1:30', title: '' },
];

const SET_LENGTH_OPTIONS: Array<30 | 60 | 90 | 120> = [30, 60, 90, 120];

function capitalizeKind(kind: string): string {
  if (!kind) return kind;
  const spaced = kind.replace(/-/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export const WizardScreen: React.FC = () => {
  const {
    state,
    navigate,
    updateWizardChoices,
    generateSetFromWizard,
    buildQuickTestSet,
    loadSavedSet,
    renameSavedSet,
    deleteSavedSet,
  } = useApp();

  const [step, setStep] = useState<WizardStep>(0);
  const [showQuickTest, setShowQuickTest] = useState(false);
  const [quickRows, setQuickRows] = useState<QuickRow[]>(DEFAULT_QUICK_ROWS);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');

  const taxonomy = state.library?.taxonomy ?? {
    languages: ['Hindi', 'Punjabi', 'English'],
    kinds: {
      Hindi: ['dance', 'retro', 'romantic', 'sufi', 'desi-hip-hop'],
      Punjabi: ['bhangra', 'dance', 'romantic', 'hip-hop'],
      English: ['hip-hop', 'pop', 'love', 'edm'],
    },
  };

  const { wizardChoices } = state;

  const toggleLanguage = (lang: string) => {
    const exists = wizardChoices.languages.includes(lang);
    const nextLangs = exists
      ? wizardChoices.languages.filter((l) => l !== lang)
      : [...wizardChoices.languages, lang];
    updateWizardChoices({
      ...wizardChoices,
      languages: nextLangs,
    });
  };

  const toggleKind = (lang: string, kind: string) => {
    const currentList = wizardChoices.kinds[lang] ?? [];
    if (kind === 'Anything') {
      updateWizardChoices({
        ...wizardChoices,
        kinds: {
          ...wizardChoices.kinds,
          [lang]: [],
        },
      });
      return;
    }
    const exists = currentList.includes(kind);
    const nextList = exists
      ? currentList.filter((k) => k !== kind)
      : [...currentList.filter((k) => k !== 'Anything'), kind];
    updateWizardChoices({
      ...wizardChoices,
      kinds: {
        ...wizardChoices.kinds,
        [lang]: nextList,
      },
    });
  };

  const setNight = (night: NightMood) => {
    updateWizardChoices({ ...wizardChoices, night });
  };

  const setCrowd = (crowd: CrowdSize) => {
    updateWizardChoices({ ...wizardChoices, crowd });
  };

  const setLengthMin = (lengthMin: 30 | 60 | 90 | 120) => {
    updateWizardChoices({ ...wizardChoices, lengthMin });
  };

  const handleQuickSetBuild = () => {
    setQuickError(null);
    const tracks: Track[] = [];
    for (let i = 0; i < quickRows.length; i++) {
      const row = quickRows[i];
      if (!row.urlOrId.trim()) continue;
      const vid = parseYouTubeId(row.urlOrId);
      if (!vid) {
        setQuickError(`Row ${i + 1}: "${row.urlOrId}" is not a valid YouTube URL or 11-char ID.`);
        return;
      }
      const inSec = parseTime(row.inStr);
      const outSec = parseTime(row.outStr);
      if (inSec === null || outSec === null || inSec < 0 || outSec <= inSec) {
        setQuickError(
          `Row ${i + 1}: IN (${row.inStr}) and OUT (${row.outStr}) must be valid times with IN < OUT.`
        );
        return;
      }
      const existing = state.library?.tracks.find((t) => t.id === vid);
      tracks.push({
        id: vid,
        title: row.title.trim() || existing?.title || `Track ${vid}`,
        artist: existing?.artist || 'Quick Test Source',
        channel: existing?.channel || 'YouTube',
        duration: Math.max(existing?.duration ?? 0, Math.ceil(outSec + 30)),
        language: existing?.language || 'Hindi',
        kind: existing?.kind || 'dance',
        energy: existing?.energy ?? 8,
        bpm: existing?.bpm ?? null,
        vibes: existing?.vibes ?? ['dance'],
        cut: {
          in: inSec,
          out: outSec,
          source: 'manual',
          confidence: 'high',
        },
        playable: true,
        playable_reason: null,
        waveform: existing?.waveform ?? null,
      });
    }

    if (tracks.length === 0) {
      setQuickError('Paste at least one YouTube URL or 11-char video ID.');
      return;
    }

    buildQuickTestSet(tracks);
  };

  const activeLanguages =
    wizardChoices.languages.length > 0 ? wizardChoices.languages : taxonomy.languages;

  const stepLabels: Array<{ step: WizardStep; name: string }> = [
    { step: 0, name: 'Language' },
    { step: 1, name: 'Kind' },
    { step: 2, name: 'Night' },
    { step: 3, name: 'Crowd' },
  ];

  return (
    <div className="wizard-page">
      <div className="top-bar">
        <a
          href="#/"
          onClick={(e) => {
            e.preventDefault();
            setStep(0);
          }}
          className="wordmark"
        >
          Tamasha
        </a>

        <div className="wizard-trail" role="tablist" aria-label="Set builder steps">
          {stepLabels.map((s) => (
            <button
              key={s.step}
              type="button"
              role="tab"
              aria-selected={step === s.step}
              className={`wizard-trail-step ${step === s.step ? 'active' : ''}`}
              onClick={() => setStep(s.step)}
            >
              {s.name}
            </button>
          ))}
        </div>

        <nav className="top-nav" aria-label="Secondary screens">
          {state.currentSet && (
            <button
              type="button"
              className="top-nav-link"
              onClick={() => navigate('#/set')}
            >
              Set
            </button>
          )}
          <button
            type="button"
            className="top-nav-link"
            onClick={() => navigate('#/live')}
          >
            Decks
          </button>
          <button
            type="button"
            className="top-nav-link"
            onClick={() => navigate('#/transitions')}
          >
            Transitions
          </button>
          <button
            type="button"
            className="top-nav-link"
            onClick={() => navigate('#/library')}
          >
            Library
          </button>
        </nav>
      </div>

      {step > 0 ? (
        <button
          type="button"
          className="wizard-back-btn"
          onClick={() => setStep((prev) => (prev - 1) as WizardStep)}
        >
          ← Back
        </button>
      ) : (
        <div style={{ marginTop: '40px' }} />
      )}

      {step === 0 && (
        <section aria-label="Language selection">
          <h1 className="wizard-heading">Which languages tonight?</h1>
          <p className="wizard-subcopy">
            Tap all the languages that belong in the room. Leave everything untapped to let the
            entire library play.
          </p>

          <div className="wizard-word-row">
            {taxonomy.languages.map((lang) => {
              const pressed = wizardChoices.languages.includes(lang);
              return (
                <button
                  key={lang}
                  type="button"
                  aria-pressed={pressed}
                  className="wizard-word-btn"
                  onClick={() => toggleLanguage(lang)}
                >
                  {lang}
                </button>
              );
            })}
          </div>

          <div className="wizard-footer">
            <span style={{ fontSize: '12px', color: 'var(--dm)' }}>
              {wizardChoices.languages.length === 0
                ? 'All languages included'
                : `${wizardChoices.languages.join(', ')} selected`}
            </span>
            <button
              type="button"
              className="btn-light"
              onClick={() => setStep(1)}
            >
              Next: what kind →
            </button>
          </div>
        </section>
      )}

      {step === 1 && (
        <section aria-label="Kind selection">
          <h1 className="wizard-heading">What are we playing?</h1>
          <p className="wizard-subcopy">
            Tap the kinds you want. A language with nothing tapped lets anything in.
          </p>

          {activeLanguages.map((lang) => {
            const availableKinds = taxonomy.kinds[lang] ?? ['general'];
            const chosenForLang = wizardChoices.kinds[lang] ?? [];
            const isAnything = chosenForLang.length === 0;
            return (
              <div key={lang}>
                <div className="wizard-group-label">{lang}</div>
                <div className="wizard-word-row">
                  <button
                    type="button"
                    aria-pressed={isAnything}
                    className="wizard-word-btn"
                    onClick={() => toggleKind(lang, 'Anything')}
                  >
                    Anything
                  </button>
                  {availableKinds.map((kind) => {
                    const pressed = chosenForLang.includes(kind);
                    return (
                      <button
                        key={`${lang}-${kind}`}
                        type="button"
                        aria-pressed={pressed}
                        className="wizard-word-btn"
                        onClick={() => toggleKind(lang, kind)}
                      >
                        {capitalizeKind(kind)}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}

          <div className="wizard-footer">
            <span style={{ fontSize: '12px', color: 'var(--dm)' }}>
              Tap kinds per language or leave on Anything
            </span>
            <button
              type="button"
              className="btn-light"
              onClick={() => setStep(2)}
            >
              Next: the night →
            </button>
          </div>
        </section>
      )}

      {step === 2 && (
        <section aria-label="Night arc selection">
          <h1 className="wizard-heading">Where is the night going?</h1>
          <p className="wizard-subcopy">
            Sets the target energy curve from the first song to the last cut.
          </p>

          <div className="wizard-word-row">
            <button
              type="button"
              aria-pressed={wizardChoices.night === 'warming'}
              className="wizard-word-btn"
              onClick={() => setNight('warming')}
            >
              Warming up
              <span className="wizard-word-sub">Climbs steady from 3 to 8</span>
            </button>
            <button
              type="button"
              aria-pressed={wizardChoices.night === 'peak'}
              className="wizard-word-btn"
              onClick={() => setNight('peak')}
            >
              Peak
              <span className="wizard-word-sub">High floor 7.5, crests at 9</span>
            </button>
            <button
              type="button"
              aria-pressed={wizardChoices.night === 'winding'}
              className="wizard-word-btn"
              onClick={() => setNight('winding')}
            >
              Winding down
              <span className="wizard-word-sub">Starts at 8, eases down to 3</span>
            </button>
          </div>

          <div className="wizard-footer">
            <span style={{ fontSize: '12px', color: 'var(--dm)' }}>
              Energy curve: {wizardChoices.night}
            </span>
            <button
              type="button"
              className="btn-light"
              onClick={() => setStep(3)}
            >
              Next: the crowd →
            </button>
          </div>
        </section>
      )}

      {step === 3 && (
        <section aria-label="Crowd and set length selection">
          <h1 className="wizard-heading">How big is the crowd?</h1>
          <p className="wizard-subcopy">
            Larger rooms push the energy target up a notch; smaller gatherings keep it conversational.
          </p>

          <div className="wizard-word-row">
            <button
              type="button"
              aria-pressed={wizardChoices.crowd === 'small'}
              className="wizard-word-btn"
              onClick={() => setCrowd('small')}
            >
              Small
              <span className="wizard-word-sub">Under 10 people (-1 energy)</span>
            </button>
            <button
              type="button"
              aria-pressed={wizardChoices.crowd === 'medium'}
              className="wizard-word-btn"
              onClick={() => setCrowd('medium')}
            >
              Medium
              <span className="wizard-word-sub">10 to 20 people (baseline)</span>
            </button>
            <button
              type="button"
              aria-pressed={wizardChoices.crowd === 'large'}
              className="wizard-word-btn"
              onClick={() => setCrowd('large')}
            >
              Large
              <span className="wizard-word-sub">20+ people (+1 energy)</span>
            </button>
          </div>

          <div className="wizard-group-label" style={{ marginTop: '44px' }}>
            How long should the set run?
          </div>
          <div className="wizard-word-row">
            {SET_LENGTH_OPTIONS.map((mins) => (
              <button
                key={mins}
                type="button"
                aria-pressed={wizardChoices.lengthMin === mins}
                className="wizard-word-btn"
                onClick={() => setLengthMin(mins)}
              >
                {mins} min
              </button>
            ))}
          </div>

          <div style={{ marginTop: '28px', display: 'flex', alignItems: 'center', gap: '10px' }}>
            <input
              id="use-transitions-toggle"
              type="checkbox"
              checked={wizardChoices.useTransitions}
              onChange={(e) =>
                updateWizardChoices({
                  ...wizardChoices,
                  useTransitions: e.target.checked,
                })
              }
            />
            <label
              htmlFor="use-transitions-toggle"
              style={{ fontSize: '12px', color: 'var(--dm)', cursor: 'pointer' }}
            >
              Place stinger transitions every 3 to 4 songs where energy rises
            </label>
          </div>

          <div className="wizard-footer">
            <span style={{ fontSize: '12px', color: 'var(--dm)' }}>
              {wizardChoices.languages.length || 'All'} languages | {wizardChoices.night} |{' '}
              {wizardChoices.crowd} crowd | {wizardChoices.lengthMin} minutes
            </span>
            <button
              type="button"
              className="btn-primary"
              style={{ padding: '20px 34px', fontSize: '24px' }}
              onClick={() => generateSetFromWizard()}
            >
              Build set →
            </button>
          </div>
        </section>
      )}

      <div className="wizard-divider-section">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '12px',
          }}
        >
          <div>
            <h2 className="wizard-section-title">Quick test set</h2>
            <p style={{ margin: 0, fontSize: '12px', color: 'var(--dm)' }}>
              Paste up to 5 YouTube URLs or 11-char video IDs with IN and OUT times to test decks
              directly without the library.
            </p>
          </div>
          <button
            type="button"
            className="btn-outline"
            onClick={() => setShowQuickTest((prev) => !prev)}
          >
            {showQuickTest ? 'Hide quick test set' : 'Quick test set'}
          </button>
        </div>

        {showQuickTest && (
          <div style={{ marginTop: '20px' }}>
            <div className="quick-test-grid">
              {quickRows.map((row, idx) => (
                <div key={idx} className="quick-test-row">
                  <span style={{ fontSize: '12px', color: 'var(--dm)' }}>{idx + 1}</span>
                  <input
                    type="text"
                    className="input-field"
                    placeholder="YouTube URL or 11-char ID (e.g. youtu.be/k4yXQkG2s1E)"
                    value={row.urlOrId}
                    aria-label={`Quick song ${idx + 1} URL or ID`}
                    onChange={(e) => {
                      const next = [...quickRows];
                      next[idx] = { ...next[idx], urlOrId: e.target.value };
                      setQuickRows(next);
                    }}
                  />
                  <input
                    type="text"
                    className="input-field"
                    placeholder="IN (0:30)"
                    value={row.inStr}
                    aria-label={`Quick song ${idx + 1} IN time`}
                    onChange={(e) => {
                      const next = [...quickRows];
                      next[idx] = { ...next[idx], inStr: e.target.value };
                      setQuickRows(next);
                    }}
                  />
                  <input
                    type="text"
                    className="input-field"
                    placeholder="OUT (1:45)"
                    value={row.outStr}
                    aria-label={`Quick song ${idx + 1} OUT time`}
                    onChange={(e) => {
                      const next = [...quickRows];
                      next[idx] = { ...next[idx], outStr: e.target.value };
                      setQuickRows(next);
                    }}
                  />
                  <input
                    type="text"
                    className="input-field"
                    placeholder="Label (optional)"
                    value={row.title}
                    aria-label={`Quick song ${idx + 1} label`}
                    onChange={(e) => {
                      const next = [...quickRows];
                      next[idx] = { ...next[idx], title: e.target.value };
                      setQuickRows(next);
                    }}
                  />
                </div>
              ))}
            </div>

            {quickError && (
              <div style={{ color: 'var(--danger)', fontSize: '12px', marginTop: '12px' }}>
                {quickError}
              </div>
            )}

            <div style={{ marginTop: '16px', display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn-primary"
                onClick={handleQuickSetBuild}
              >
                Build quick test set →
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="wizard-divider-section">
        <h2 className="wizard-section-title">Saved sets</h2>
        {state.savedSets.length === 0 ? (
          <p style={{ margin: 0, fontSize: '12px', color: 'var(--dm)' }}>
            No saved sets yet. Build a set and click Save set on the Set review screen.
          </p>
        ) : (
          <div className="saved-sets-list">
            {state.savedSets.map((saved) => {
              const trackCount = saved.items.filter((i) => i.type === 'track').length;
              const totalSec = Object.values(saved.tracksSnapshot).reduce(
                (acc, t) => acc + Math.max(1, t.cut.out - t.cut.in),
                0
              );
              const isRenaming = renamingId === saved.id;

              return (
                <div key={saved.id} className="saved-set-row">
                  <div>
                    {isRenaming ? (
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <input
                          type="text"
                          className="input-field"
                          value={renameText}
                          onChange={(e) => setRenameText(e.target.value)}
                          aria-label="New set name"
                        />
                        <button
                          type="button"
                          className="btn-outline"
                          onClick={() => {
                            renameSavedSet(saved.id, renameText);
                            setRenamingId(null);
                          }}
                        >
                          Save name
                        </button>
                        <button
                          type="button"
                          className="btn-outline"
                          onClick={() => setRenamingId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div
                        style={{
                          fontFamily: 'var(--font-display)',
                          fontSize: '24px',
                          letterSpacing: '0.02em',
                        }}
                      >
                        {saved.name}
                      </div>
                    )}
                    <div style={{ fontSize: '11px', color: 'var(--dm)' }}>
                      {trackCount} songs ({formatDurationWords(totalSec)}) | {saved.inputs.night} |{' '}
                      {new Date(saved.createdAt).toLocaleDateString()}
                    </div>
                  </div>

                  <div className="saved-set-actions">
                    <button
                      type="button"
                      className="btn-outline"
                      onClick={() => loadSavedSet(saved)}
                    >
                      Load
                    </button>
                    <button
                      type="button"
                      className="btn-outline"
                      onClick={() => {
                        setRenamingId(saved.id);
                        setRenameText(saved.name);
                      }}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      className="btn-outline"
                      onClick={() => deleteSavedSet(saved.id)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
