# Tamasha

A unified party DJ platform combining a **React 19 + TypeScript + Vite 8 + Vercel** dual-deck mixing desk ([`tamasha/`](tamasha/README.md)) with a **Python CLI** library builder powered by the YouTube Data API, Gemini 2.5 Flash, `yt-dlp`, and `librosa` ([`tamasha-library/`](tamasha-library/README.md)).

Tamasha lets you ingest playlists, song lists, or local audio folders into a tagged, BPM- and loudness-analyzed catalog, build deterministic mood-driven sets, and perform live through two visible `200 × 200` YouTube IFrame decks with equal-power auto-crossfade, a manual crossfader, bar-synced Web Audio stinger transitions (5 synthesized 44.1 kHz beat loops + 9 English/Hindi/Bengali neural TTS voice lines + startup latency calibration), 600-point full-song RMS waveforms, and password-gated Vercel serverless deployment.

---

## Monorepo Architecture & Data Flow

```text
YouTube Playlists / Song Names / Local Audio
        │
        ▼
tamasha-library/  (Python CLI + SQLite resumable pipeline)
  ├─ ingest       ──► YouTube playlistItems / search.list / mutagen tags
  ├─ enrich       ──► YouTube videos.list (embeddable, public, IN region, dedupe)
  ├─ tag          ──► Gemini 2.5 Flash taxonomy tagging (or --fast heuristics)
  ├─ cuts         ──► 4-tier IN/OUT windows (manual -> local bars -> Gemini -> default)
  ├─ fetch-audio  ──► yt-dlp WAV + 600-pt waveform, BPM & rank-normalized energy
  └─ export       ──► tamasha-library/out/library.json (v2)
                            │
                            │  cd tamasha && npm run library:update
                            │  (scripts/update-library.mjs)
                            ▼
                      tamasha/data/library.json
                            │
        ┌───────────────────┴───────────────────┐
        ▼                                       ▼
Local Dev (Vite Plugin)               Vercel Production (Serverless)
  GET /library.json                     POST /api/login -> HMAC cookie
  (auth bypassed locally)               GET /api/library (bundles data/**)
```

> **Privacy by design**: Both `tamasha-library/out/` and `tamasha/data/` are excluded in [`.gitignore`](.gitignore) so personal song libraries and SQLite caches are never committed to GitHub. Deploying via Vercel CLI uploads `tamasha/data/library.json` directly into `api/library.ts` (`includeFiles: "data/**"` in [`tamasha/vercel.json`](tamasha/vercel.json)) behind password authentication.

---

## Repository Structure

```text
Tamasha/
├── .gitignore                        # Root monorepo ignore rules (env, venv, node_modules, data, out)
├── README.md                         # This unified overview
├── tamasha/                          # React 19 + TypeScript + Vite 8 + Vercel DJ Booth & PWA
│   ├── api/                          # Vercel Node serverless functions (_auth.ts, login, logout, session, library)
│   ├── design/
│   │   └── tamasha mockup.html       # Interactive UI design reference
│   ├── public/
│   │   ├── transitions/              # Built-in 44.1 kHz WAV loops, TTS voices, and manifest.json (~7.55 MB)
│   │   ├── manifest.webmanifest      # PWA manifest
│   │   ├── sw.js                     # Offline service worker
│   │   └── *.png                     # PWA & Apple touch icons
│   ├── scripts/
│   │   ├── update-library.mjs        # Copies ../tamasha-library/out/library.json -> data/library.json
│   │   ├── generate-audio.py         # Deterministic loop synthesis + edge-tts voice pack generator
│   │   ├── verify-audio.py           # Automated sample-count, DC, headroom & loop-seam verifier
│   │   ├── generate-icons.mjs        # Sharp-based PNG icon generator
│   │   └── requirements.txt          # Python 3.11 dependencies for audio scripts
│   ├── src/
│   │   ├── engine/                   # clock.ts, deck.ts, mixer.ts, stinger.ts, ytLoader.ts
│   │   ├── lib/                      # library.ts, setBuilder.ts, storage.ts (IndexedDB via idb-keyval)
│   │   ├── state/                    # AppContext & router state
│   │   ├── styles/                   # App CSS
│   │   └── ui/                       # Screens: wizard/, set/, live/, transitions/, library/, shared/
│   ├── .env.example                  # APP_PASSWORD, SESSION_SECRET
│   ├── .vercelignore                 # Excludes node_modules, dist, .env, scripts/.venv (keeps data/)
│   ├── package.json
│   ├── TRANSITIONS_REPORT.md         # Audio pack synthesis & automated verification report
│   ├── vercel.json                   # Serverless bundle & security header config
│   ├── vite.config.ts                # Dev-server /library.json middleware
│   └── README.md                     # Web app operational guide
└── tamasha-library/                  # Python CLI YouTube/Gemini/librosa library builder
    ├── cuts.py                       # 4-tier cut selection, waveform/BPM/energy analysis, yt-dlp download
    ├── db.py                         # Resumable SQLite store (data/tamasha.db)
    ├── export.py                     # v2 library.json, report.md, needs_review.csv, index.html, validate, preview
    ├── overrides.json                # Tier-1 manual IN/OUT cut overrides
    ├── quota.py                      # Daily YouTube search & Gemini video budget tracking
    ├── requirements.txt              # Python dependencies (incl. google-genai, pydantic, librosa, yt-dlp)
    ├── resolve.py                    # Playlist/names/folder ingestion, rapidfuzz matching, IN-region & dedupe checks
    ├── tag.py                        # Batched Gemini 2.5 Flash tagging + --fast heuristic fallback
    ├── tamasha.py                    # CLI entrypoint (11 subcommands)
    ├── taxonomy.json                 # Languages, per-language kinds, and 9 party vibes
    ├── youtube.py                    # YouTube Data API v3 wrapper
    ├── .env.example                  # YOUTUBE_API_KEY, GEMINI_API_KEY
    └── README.md                     # Library CLI detailed reference
```

---

## Part 1 — `tamasha/` (DJ Booth Web App & PWA)

- **Stack**: React 19, TypeScript 7, Vite 8, Vitest 5, Oxlint, Web Audio API, IndexedDB (`idb-keyval`), Vercel Node Functions (`@vercel/node`), Sharp.
- **Screens (Hash Routes)**:
  - `#/` — **Wizard**: Mood, language, energy curve, and duration setup (`WizardScreen`).
  - `#/set` — **Set Builder**: Deterministic queue construction and reordering (`SetScreen`).
  - `#/live` — **Live Booth**: Dual visible `200 × 200` YouTube IFrame decks, equal-power auto-crossfade, manual crossfader, stinger pads, and timestamped event log (`LiveScreen`).
  - `#/transitions` — **Transitions Lab**: Pad editor, custom `.wav`/`.mp3` upload, startup latency calibration probe (`0..800 ms`), and Deck A → Stinger → Deck B rehearsal (`TransitionsScreen`).
  - `#/library` — **Library Browser**: Search/filter catalog and inspect/override IN/OUT cue windows (`LibraryScreen`, `CueEditorModal`).
- **Built-in Transitions Audio Pack**: Ships with 5 synthesized 44.1 kHz loops (`dhol_100.wav`, `four_floor_128.wav`, `boom_bap_90.wav`, `breakdown_110.wav`, `riser_120.wav`), 9 neural TTS voice lines (6 English, 2 Hindi, 1 Bengali), and 10 pad presets in `tamasha/public/transitions/manifest.json` (~7.55 MB total). Regenerate or verify via `scripts/generate-audio.py` and `scripts/verify-audio.py` (see [`tamasha/TRANSITIONS_REPORT.md`](tamasha/TRANSITIONS_REPORT.md)).

### Common Web App Commands (`cd tamasha`)

```powershell
npm install             # Install JS dependencies
npm run dev             # Start Vite dev server (serves data/library.json at /library.json; auth bypassed)
npx vite --host         # Expose dev server on LAN Wi-Fi for phone testing
npm run lint            # Run oxlint
npm test                # Run Vitest unit & scheduler tests
npm run build           # Type-check (tsc -b) and build production bundle to dist/
npm run library:update  # Copy ../tamasha-library/out/library.json -> data/library.json
npm run icons:generate  # Regenerate PWA PNG icons via sharp
```

---

## Part 2 — `tamasha-library/` (Python Library Builder CLI)

- **Prerequisites**: Python 3.11+, `ffmpeg` on `PATH` (`winget install Gyan.FFmpeg`), and a virtual environment with `pip install -r requirements.txt` (`google-api-python-client`, `google-genai`, `pydantic`, `python-dotenv`, `rapidfuzz`, `isodate`, `tqdm`, `librosa`, `soundfile`, `mutagen`, `numpy`, `pyloudnorm`, `yt-dlp`, `matplotlib`).
- **Pipeline Subcommands (`cd tamasha-library`)**:
  - `python tamasha.py status` — Print SQLite stage counts and daily API quota usage.
  - `python tamasha.py ingest --playlist <URL_OR_ID> --names <FILE> --folder <DIR>` — Ingest from YouTube playlists, text lists, or local audio (`mp3`, `m4a`, `flac`, `wav`).
  - `python tamasha.py enrich` — Batch `videos.list` metadata lookup, `embeddable`/`public`/`IN`-region playability checks, and near-duplicate deduplication.
  - `python tamasha.py tag` — Batch Gemini 2.5 Flash classification (`clean_title`, `artist`, `language`, `kind`, `energy`, `vibes` from `taxonomy.json`), or offline heuristics with `--fast`.
  - `python tamasha.py cuts` — Compute IN/OUT windows via the 4-tier cascade below.
  - `python tamasha.py fetch-audio [--limit N] [--id VIDEO_ID] [--recut] [--keep-audio]` — Download mono 22.05 kHz WAV via `yt-dlp`, compute 600-point full-song RMS waveforms, BPM + confidence (`80..175`), and rank-normalized `1..10` energy from LUFS + onset density.
  - `python tamasha.py export` — Write `out/library.json` (v2), `out/report.md`, `out/needs_review.csv`, and `out/index.html`.
  - `python tamasha.py validate [--file PATH]` — Validate v2 JSON schema, 600-point waveform bounds, BPM range, and coverage stats.
  - `python tamasha.py preview --id <VIDEO_ID>` — Render diagnostic waveform + cut PNG to `out/preview_<id>.png`.
  - `python tamasha.py run-all [...]` — Run optional ingest followed by `enrich`, `tag`, `cuts`, and `export`.
  - `python tamasha.py serve [--port 8080] [...]` — Export `out/` and serve the standalone `out/index.html` prototype on `127.0.0.1`.
- **Global Flags**: `--limit N`, `--force`, `--dry-run`, `--fast`, `--search-budget N` (default `90`), `--video-budget-hours H` (default `7.5`), `--analyzer-path PATH` (default `..\naux-analyzer`).

### 4-Tier Cut Selection & Optional `..\naux-analyzer`

1. **Tier 1 — Manual Overrides**: Exact `video_id` overrides in `overrides.json` (`source = "manual"`, `confidence = "high"`).
2. **Tier 2 — Local Audio Bar/Hook Analysis (Optional External Sibling)**: Uses `..\naux-analyzer` (`--analyzer-path <PATH>`) for beat/downbeat bar snapping and vocal hook repetition. Note that `naux-analyzer` is an external sibling repository not bundled in this monorepo: `cuts` gracefully falls back to Tier 3/4 when it is absent, whereas `fetch-audio` (audio loading & LUFS loudness analysis) and Tier 2 local bar/hook cuts require `..\naux-analyzer` via `--analyzer-path`.
3. **Tier 3 — Gemini Video Analysis**: Gemini 2.5 Flash watches YouTube tracks with `energy >= 7` within `--video-budget-hours` (`source = "gemini"`, `confidence = "high"`; skipped with `--fast`).
4. **Tier 4 — Deterministic Fallback Window**: `in = 12%` of duration, `out = min(in + 80s, duration - 10s)` (or `0..duration - 2s` for tracks `<= 35s`), flagged in `out/needs_review.csv` (`source = "default"`, `confidence = "low"`).

---

## Environment Setup & Vercel Deployment

### Environment Variables

| Package | Template | Variables | Purpose |
| :--- | :--- | :--- | :--- |
| `tamasha/` | [`tamasha/.env.example`](tamasha/.env.example) | `APP_PASSWORD`, `SESSION_SECRET` | Vercel login gate & 30-day HMAC-SHA256 `tamasha_session` cookie (`HttpOnly; Secure; SameSite=Lax`). Bypassed automatically during local `npm run dev`. |
| `tamasha-library/` | [`tamasha-library/.env.example`](tamasha-library/.env.example) | `YOUTUBE_API_KEY`, `GEMINI_API_KEY` | YouTube Data API v3 (`playlistItems`, `search`, `videos`) and Gemini 2.5 Flash tagging & video cut analysis. |

### Syncing Library & Deploying to Vercel

```powershell
# 1. Export library from tamasha-library and sync into tamasha/data/library.json
cd tamasha-library
.\.venv\Scripts\python.exe tamasha.py export
cd ..\tamasha
npm run library:update

# 2. Link & configure Vercel secrets (one-time setup)
npx vercel link
npx vercel env add APP_PASSWORD
npx vercel env add SESSION_SECRET

# 3. Deploy with private data/library.json bundled into api/library.ts
npx vercel --prod
```

`tamasha/.vercelignore` excludes `node_modules`, `dist`, `.env`, and `scripts/.venv` while allowing `tamasha/data/` to bundle into the serverless deployment.

---

## Detailed Documentation

- [`tamasha/README.md`](tamasha/README.md) — Web app setup, LAN phone access, Vercel auth rotation, and transition pad calibration.
- [`tamasha/TRANSITIONS_REPORT.md`](tamasha/TRANSITIONS_REPORT.md) — Built-in audio pack inventory and automated `verify-audio.py` metrics.
- [`tamasha-library/README.md`](tamasha-library/README.md) — Complete Python CLI stage reference and flags.
