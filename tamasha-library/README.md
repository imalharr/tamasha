# Tamasha Library (`tamasha-library`)

Command-line library builder for the **Tamasha** party DJ web app. It ingests songs from YouTube playlists, text files of song names, and local audio folders (`mp3`, `m4a`, `flac`, `wav`), enriches metadata via the YouTube Data API v3, classifies party taxonomy tags via **Gemini 2.5 Flash**, computes optimal **IN/OUT** cut points, downloads & analyses full-song audio (`yt-dlp` + `librosa`) for 600-point waveforms, BPM, and rank-normalized energy, and exports `out\library.json` (v2), `out\report.md`, `out\needs_review.csv`, and `out\index.html`.

> **Monorepo**: Part of the [Tamasha Monorepo](../README.md). After exporting `out\library.json`, copy it into the [Tamasha DJ Booth web app](../tamasha/README.md) by running:
> ```powershell
> cd ..\tamasha && npm run library:update
> ```

---

## Setup (Windows 11 PowerShell)

1. **Activate the virtual environment**:
   ```powershell
   .\.venv\Scripts\Activate.ps1
   ```
   *(If you need to install dependencies into a fresh venv: `.\.venv\Scripts\pip.exe install -r requirements.txt`)*

2. **Ensure `ffmpeg` is installed and on `PATH`**:
   ```powershell
   winget install Gyan.FFmpeg
   ```

3. **Create `.env` from `.env.example`**:
   ```powershell
   Copy-Item .env.example .env
   ```
   Open `.env` and fill in your keys:
   ```ini
   YOUTUBE_API_KEY=your_youtube_data_api_v3_key_here
   GEMINI_API_KEY=your_gemini_api_key_here
   ```

---

## CLI Commands

All stages use `data\tamasha.db` as a resumable SQLite store. Any stage can be interrupted and resumed safely, or re-run from scratch with `--force`. Errors are logged to `data\errors.log` without crashing the run.

### 1. Check Status & Quota Usage
```powershell
python tamasha.py status
```

### 2. Ingest Songs
- **From one or more YouTube playlists** (1 quota unit per 50 items):
  ```powershell
  python tamasha.py ingest --playlist "https://www.youtube.com/playlist?list=PLxxxxxxxx" --playlist "PLyyyyyyyy"
  ```
- **From a text file of song names** (`Title - Artist`, one per line; uses `search.list` at 100 units/call, capped by `--search-budget 90`):
  ```powershell
  python tamasha.py ingest --names songs.txt --search-budget 90
  ```
- **From a local music folder** (reads ID3/Vorbis/MP4 tags via `mutagen`, falls back to `Artist - Title` filename, resolves to YouTube video ID, and retains `local_file` for local bar-snapped audio cuts):
  ```powershell
  python tamasha.py ingest --folder "D:\Music\Party"
  ```

### 3. Enrich Metadata (`videos.list` in batches of 50)
Fetches `title`, `channel`, `duration`, `status.embeddable`, `status.privacyStatus`, and `contentDetails.regionRestriction`. Flags unplayable videos (`embeddable == false`, `privacyStatus != "public"`, or restricted in `IN`) and deduplicates near-duplicate uploads.
```powershell
python tamasha.py enrich
```

### 4. Tag Songs with Gemini 2.5 Flash
Batches 25 songs per call against `taxonomy.json` (`clean_title`, `artist`, `language`, `kind`, `energy` 1..10, `vibes`). Use `--fast` for offline heuristic tagging without calling Gemini.
```powershell
python tamasha.py tag
```

### 5. Choose IN / OUT Cuts
Applies a 4-tier priority order:
1. **Manual overrides** in `overrides.json` (`source = "manual"`, `confidence = "high"`)
2. **Local audio files** via `..\naux-analyzer` (`librosa` beat/bar tracking + vocal hook repetition, 16–32 bars `<= 110s`, 600-point RMS waveform, rank-normalized energy; `source = "local_file"`; falls back gracefully to Tier 3/4 if `naux-analyzer` is absent)
3. **Gemini 2.5 Flash YouTube video analysis** for tracks with `energy >= 7` within `--video-budget-hours` (default `7.5` hours/day; `source = "gemini"`, `confidence = "high"`; skipped when `--fast` is passed)
4. **Default window** (`in = 12% of duration`, `out = min(in + 80s, duration - 10s)`, or `0..duration - 2s` for tracks `<= 35s`; `source = "default"`, `confidence = "low"`, automatically added to `out\needs_review.csv`)

```powershell
python tamasha.py cuts --video-budget-hours 7.5
```

### 6. Fetch Audio & Compute Full Waveforms, BPM, and Energy (`fetch-audio`)
Requires `ffmpeg` on `PATH` and the sibling `..\naux-analyzer` directory (`--analyzer-path`) for audio loading and LUFS loudness computation. Downloads best audio via `yt-dlp` into `data\audio_cache\{video_id}.wav` (mono, 22050 Hz), computes:
- **600-point full-song RMS waveform** (`0..1` with 98th percentile clip and light smoothing, `waveform_span = "full"`, `waveform_duration`)
- **BPM** normalized to `80..175` (`bpm`), raw tempo (`bpm_raw`), and stability confidence (`bpm_confidence`: `high`, `medium`, `low` when inter-beat interval CV `> 0.06`)
- **Energy** rank-normalized (`1..10`) across all analyzed tracks from loudness (`lufs`) and `onset_density`
- Automatically deletes the temporary WAV file after analysis unless `--keep-audio` is passed.
- Optional `--recut` recomputes IN/OUT cuts using the local bar/hook analyzer for tracks whose cut source is `"gemini"` or `"default"` (never overwrites `"manual"` or `"high"` confidence cuts).

```powershell
# Test on 5 tracks:
python tamasha.py fetch-audio --limit 5

# Run on all playable tracks missing waveform or BPM:
python tamasha.py fetch-audio

# Recompute cuts from local audio for non-manual / non-high-confidence tracks:
python tamasha.py fetch-audio --recut
```

### 7. Export `out\library.json` (v2), `out\report.md`, `out\needs_review.csv`, and `out\index.html`
```powershell
python tamasha.py export
```

### 8. Validate `out\library.json` (`validate`)
Checks the v2 schema, verifies every non-null waveform has 600 numbers in `[0, 1]`, and prints coverage statistics:
```powershell
python tamasha.py validate
```

### 9. Render Waveform & Cut Preview (`preview`)
Saves a diagnostic plot to `out\preview_<video_id>.png` showing the 600-point full-length waveform, shaded IN/OUT cut window, BPM, and energy:
```powershell
python tamasha.py preview --id <VIDEO_ID>
```

### 10. Run Full Pipeline (`run-all`)
Runs optional ingest followed by `enrich`, `tag`, `cuts`, and `export`:
```powershell
python tamasha.py run-all --playlist "PLxxxxxxxx" --names songs.txt --folder "D:\Music"
```

### 11. Serve Standalone Prototype (`serve`)
Exports `out\` (running fast ingest/enrich/tag/cuts first if `--playlist`, `--names`, or `--folder` is provided) and launches a local HTTP server on `127.0.0.1` for the standalone `out\index.html` prototype:
```powershell
python tamasha.py serve --port 8080
```

---

## Global Flags

- `--limit N` — Process at most `N` songs in the current run (ideal for testing).
- `--force` — Re-run stages even for songs already marked `done`.
- `--dry-run` — Preview actions and counts without spending any YouTube/Gemini quota or modifying the database.
- `--search-budget N` — Daily cap on `search.list` calls (default `90` = 9,000 units).
- `--video-budget-hours H` — Daily cap on Gemini video analysis hours (default `7.5` hours).
- `--analyzer-path PATH` — Path to sibling `naux-analyzer` directory (default `..\naux-analyzer`).
- `--fast` — Fast prototype mode: skip slow Gemini video/tag calls (uses offline heuristic tagging and default/local cuts) to build a playable set immediately.
