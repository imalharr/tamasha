# Tamasha

Tamasha is a party DJ web app that reads a tagged song library (`data/library.json`), builds a mood-based set with deterministic code, and plays it through two visible YouTube IFrame decks (`200 x 200`) with equal-power auto crossfade, a manual crossfader, a live queue, and bar-synced Web Audio stinger transitions (neural TTS voice lines + synthesized beat loops).

> **Monorepo**: Part of the unified [Tamasha Monorepo README](../README.md) alongside the Python CLI library builder in [tamasha-library](../tamasha-library/README.md).

---

## 1. Local Development (Laptop & Phone on Same Wi-Fi)

### Install & Start Dev Server
```powershell
npm install
npm run dev
```

During `npm run dev`, a Vite dev-server plugin serves `data/library.json` at `/library.json` automatically, and the password gate is bypassed so local development works immediately.

### Open on Your Phone over LAN Wi-Fi
Expose the Vite dev server on your local network:
```powershell
npx vite --host
```
1. Find your laptop's Wi-Fi IPv4 address in PowerShell:
   ```powershell
   ipconfig
   ```
2. Open `http://<YOUR_LAPTOP_IP>:5173` on your phone (both devices must be on the same Wi-Fi network).

---

## 2. Running Tests & Building for Production

```powershell
# Run linter (oxlint)
npm run lint

# Run all Vitest unit & scheduler tests
npm test

# Type-check (tsc -b) and build production bundle into dist/
npm run build
```

---

## 3. Updating `data/library.json` from the Python Builder

`data/library.json` is kept outside `public/` and is gitignored so your library is never pushed to GitHub or served publicly without authentication.

To copy a newly generated `..\tamasha-library\out\library.json` (built with [tamasha-library](../tamasha-library/README.md)) into `data\library.json` and validate its track count:
```powershell
npm run library:update
```

---

## 4. Protected Deploy on Vercel

Tamasha uses Vercel Serverless Functions (`api/login.ts`, `api/session.ts`, `api/library.ts`, `api/logout.ts`) to protect the app behind a password and serve `data/library.json` only to authenticated sessions via an `HttpOnly; Secure; SameSite=Lax` HMAC-signed cookie (`tamasha_session`, valid for 30 days).

### Required Environment Variables
See `.env.example`:
- `APP_PASSWORD`: The password required on the login screen.
- `SESSION_SECRET`: A random 32+ byte hex secret used to sign and verify session cookies with HMAC-SHA256.

Generate a strong `SESSION_SECRET` in PowerShell:
```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### Deploy Steps (Vercel CLI)
Because `data/library.json` is in `.gitignore` (never committed to GitHub) while `.vercelignore` excludes only `node_modules`, `dist`, and `.env`, deploying from your machine with the Vercel CLI uploads `data/library.json` directly into the serverless function bundle (`includeFiles: "data/**"` in `vercel.json`):

```powershell
# 1. Install Vercel CLI if needed and link your project
npx vercel link

# 2. Add environment variables to Vercel Production & Preview
npx vercel env add APP_PASSWORD
npx vercel env add SESSION_SECRET

# 3. Ensure data/library.json is up to date
npm run library:update

# 4. Deploy to production
npx vercel --prod
```

### Rotating Password & Session Secret
- To change the booth password, update `APP_PASSWORD` in your Vercel project settings (`npx vercel env rm APP_PASSWORD` then `npx vercel env add APP_PASSWORD`) and redeploy.
- To immediately invalidate all existing 30-day cookies across all devices, rotate `SESSION_SECRET` and redeploy.

---

## 5. Built-in Audio Pack & Regenerating Transitions

Tamasha ships with 5 synthesized stereo beat loops (`dhol_100.wav`, `four_floor_128.wav`, `boom_bap_90.wav`, `breakdown_110.wav`, `riser_120.wav`), 9 neural TTS voice lines (6 English, 2 Hindi, 1 Bengali), and 10 pre-wired pad presets in `public/transitions/manifest.json`.

### Regenerate & Verify Audio Files
```powershell
# Create Python 3.11 virtual environment and install dependencies (already set up in scripts/.venv)
py -3.11 -m venv scripts\.venv
.\scripts\.venv\Scripts\pip.exe install -r scripts\requirements.txt

# Generate all loops, TTS voice lines, and manifest.json
.\scripts\.venv\Scripts\python.exe scripts\generate-audio.py

# Verify sample counts, headroom, DC offset, and zero-crossing loop seams without ears
.\scripts\.venv\Scripts\python.exe scripts\verify-audio.py
```

### Customizing Pads, Rehearsing, and Calibrating Stinger Latency
1. **Custom Audio**: Open `#/transitions`, select any pad (or click **Add a sound**), and upload your own `.wav` or `.mp3` voice clip and/or loop clip. Built-in pads are marked with a `built-in` badge; if you edit or delete them, click **Restore built-ins** at any time to restore the 10 defaults without overwriting your custom pads.
2. **Calibrating Latency**: On `#/transitions`, click **Calibrate latency**. Tamasha creates a visible `200 x 200` probe player, runs 5 silent play/pause rounds on a parked track, and sets **Stinger latency offset** to the median startup time in milliseconds.
3. **Rehearsing a Transition**: Click **Rehearse** on any pad tile (or choose Song A and Song B in the Rehearse panel). Tamasha loads Song A (`25s` before `OUT`) -> the stinger pad -> Song B (`15s`), switches to `#/live`, and logs the exact landing drift (`STINGER LANDED on Deck B: drift +XXms`) when you tap **START**.
4. **Tuning Stinger Offset by Ear**: Check the timestamped event log on `#/live` (or export it with **Copy log** / **Download log**). If drift is positive (next song came in late after the loop ended), increase **Stinger latency offset** (`0..800 ms`) by that amount; if negative (next song came in early over the loop tail), decrease it.
