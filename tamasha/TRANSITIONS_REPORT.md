# Tamasha Built-in Audio Pack & Transitions Verification Report

## 1. Generated Audio Pack Inventory

All built-in transition audio files are generated deterministically by `scripts/generate-audio.py` inside `scripts/.venv` (Python 3.11, `numpy`, `scipy`, `soundfile`, `edge-tts`) at 44,100 Hz, 16-bit PCM WAV, and written to `public/transitions/`.

Total size of `public/transitions/`: **7.55 MB** (budget limit: 15.00 MB).

### Synthesized Loops (`public/transitions/loops/`, Stereo 44.1 kHz 16-bit WAV)

| File | BPM | Bars | Mode | Duration | Size (KB) | Synthesis Design |
| :--- | ---: | ---: | :--- | ---: | ---: | :--- |
| `dhol_100.wav` | 100 | 8 | `loop` | 19.20 s | 3,307.5 KB | Low dhol boom (`85 Hz -> 62 Hz` pitch drop, `tau=90 ms`) + high-passed noise-burst + `260 Hz` tone slap on syncopated Chaal cadence + subtle 8th-note shaker. Rendered for `N+1` bars taking the middle `N` bars so reverb tails wrap seamlessly. |
| `four_floor_128.wav` | 128 | 8 | `loop` | 15.00 s | 2,584.0 KB | Four-on-the-floor kick (`130 Hz -> 48 Hz` over `45 ms`, body `tau=160 ms`), band-passed clap on beats 2 & 4 (`800..2800 Hz`, 3 micro-bursts), high-passed off-beat open hi-hat (`>7 kHz`), plus warm sub-bass drone (`55 Hz`) sidechain-ducked by the kick. |
| `boom_bap_90.wav` | 90 | 8 | `loop` | 21.33 s | 3,675.0 KB | Classic swung hip-hop pattern: punchy kick on beat 1 and late beat 2 (`2.55`), crisp snare (`185 Hz` body + `1.2..5.5 kHz` noise snap) on beats 2 & 4, and swung 16th-note closed hats (`58%` swing). |
| `breakdown_110.wav` | 110 | 4 | `loop` | 8.73 s | 1,503.4 KB | Warm minor seventh chord pad (`A2, E3, G3, C4` detuned sine/triangle voices through a 900 Hz low-pass filter) with muted heartbeat kick on beat 1 of each bar and soft rim click on beat 3. |
| `riser_120.wav` | 120 | 4 | `once` | 8.00 s | 1,378.2 KB | Exponential resonant filter sweep (`200 Hz -> 6000 Hz`) over stereo noise + pitch-rising sawtooth sub-harmonic (`110 Hz -> 440 Hz`), cutting cleanly to silence 80 ms before the end of bar 4 with a sub-boom impact hit on the final beat. |

### Neural TTS Voice One-Shots (`public/transitions/voices/`, Mono 44.1 kHz 16-bit WAV)

All voice lines are generated with Microsoft Edge Neural TTS (`edge-tts`), silence-trimmed (> `-40 dBFS` threshold with 20 ms pre-pad and 60 ms post-pad), processed through a booth FX chain (`120 Hz` high-pass, `3.2 kHz` presence boost, gentle `tanh` saturation, `90 ms` slapback echo at `-14 dB`), and peak-normalized to `-3.00 dBFS` with 8 ms linear fades at both ends.

| File | Language | Voice Model | Spoken Line | Duration | Size (KB) |
| :--- | :--- | :--- | :--- | ---: | ---: |
| `hold_up.wav` | English (`en-IN`) | `en-IN-PrabhatNeural` | *"Hold up, hold up... let me switch this up."* | 3.94 s | 339.7 KB |
| `are_you_ready.wav` | English (`en-IN`) | `en-IN-PrabhatNeural` | *"Are you ready for this one?"* | 2.29 s | 197.0 KB |
| `rewind.wav` | English (`en-IN`) | `en-IN-PrabhatNeural` | *"Selecta, pull that back."* | 2.35 s | 202.6 KB |
| `lights_down.wav` | English (`en-IN`) | `en-IN-PrabhatNeural` | *"Bring the lights down for a second."* | 2.31 s | 199.4 KB |
| `hands_up.wav` | English (`en-IN`) | `en-IN-PrabhatNeural` | *"Everybody, hands up right now."* | 1.86 s | 160.3 KB |
| `tamasha.wav` | English (`en-IN`) | `en-IN-PrabhatNeural` | *"Tamasha."* | 0.57 s | 48.9 KB |
| `chalo_hi.wav` | Hindi (`hi-IN`) | `hi-IN-MadhurNeural` | *"चलो, अब असली गाना लगाओ।"* | 1.64 s | 140.9 KB |
| `aawaz_hi.wav` | Hindi (`hi-IN`) | `hi-IN-MadhurNeural` | *"थोड़ा आवाज़ बढ़ाओ!"* | 0.95 s | 81.6 KB |
| `chalo_bn.wav` | Bengali (`bn-IN`) | `bn-IN-BashkarNeural` | *"এবার পরের গানে যাওয়া যাক।"* | 1.48 s | 127.2 KB |

### 10 Built-in Pad Presets (`public/transitions/manifest.json`)

1. **Switch Up — Dhol** (`builtin-switch-dhol`): `hold_up.wav` + `dhol_100.wav` (8 bars, 1x, duck 20%)
2. **Chalo — Dhol Roll** (`builtin-chalo-dhol`): `chalo_hi.wav` + `dhol_100.wav` (8 bars, 1x, duck 15%)
3. **House Drop** (`builtin-house-drop`): `are_you_ready.wav` + `four_floor_128.wav` (8 bars, 1x, duck 20%)
4. **Hands Up — 128** (`builtin-hands-up-128`): `hands_up.wav` + `four_floor_128.wav` (8 bars, 2x, duck 15%)
5. **Rewind — Boom Bap** (`builtin-rewind-boombap`): `rewind.wav` + `boom_bap_90.wav` (4 bars, 2x, duck 20%)
6. **Breather** (`builtin-breather`): `lights_down.wav` + `breakdown_110.wav` (4 bars, 2x, duck 25%)
7. **Bolo — Riser** (`builtin-bolo-riser`): `aawaz_hi.wav` + `riser_120.wav` (4 bars, 1x, `loopMode: "once"`, duck 20%)
8. **Porer Gaan** (`builtin-porer-gaan`): `chalo_bn.wav` + `breakdown_110.wav` (4 bars, 1x, duck 25%)
9. **Tamasha ID** (`builtin-tamasha-id`): `tamasha.wav` only (voice-only one-shot, duck 30%)
10. **Pure Dhol Bridge** (`builtin-pure-dhol`): `dhol_100.wav` only (loop-only 8 bars, 2x, duck 15%)

---

## 2. Automated Verification Table (`scripts/verify-audio.py`)

Command: `.\scripts\.venv\Scripts\python.exe scripts\verify-audio.py`

```text
File                   | Kind          | Samples         | Dur     | Peak      | DC       | SeamJump | SeamRMS | Status
-----------------------------------------------------------------------------------------------------------------------
dhol_100.wav           | loop (loop)   | 846720/846720   | 19.20s  | -1.00 dB  | 0.00002  | 0.00000  | 2.11x   | PASS
four_floor_128.wav     | loop (loop)   | 661500/661500   | 15.00s  | -1.00 dB  | 0.00001  | 0.00000  | 1.89x   | PASS
boom_bap_90.wav        | loop (loop)   | 940800/940800   | 21.33s  | -1.00 dB  | 0.00001  | 0.00000  | 2.56x   | PASS
breakdown_110.wav      | loop (loop)   | 384873/384873   | 8.73s   | -1.00 dB  | 0.00002  | 0.00000  | 1.68x   | PASS
riser_120.wav          | loop (once)   | 352800/352800   | 8.00s   | -1.00 dB  | 0.00002  | 0.00000  | 1.00x   | PASS
hold_up.wav            | voice (en)    | 173926          | 3.94s   | -3.00 dB  | 0.00001  | 0.00000  | n/a     | PASS
are_you_ready.wav      | voice (en)    | 100845          | 2.29s   | -3.00 dB  | 0.00002  | 0.00000  | n/a     | PASS
rewind.wav             | voice (en)    | 103714          | 2.35s   | -3.00 dB  | 0.00001  | 0.00000  | n/a     | PASS
lights_down.wav        | voice (en)    | 102054          | 2.31s   | -3.00 dB  | 0.00002  | 0.00000  | n/a     | PASS
hands_up.wav           | voice (en)    | 82047           | 1.86s   | -3.00 dB  | 0.00001  | 0.00000  | n/a     | PASS
tamasha.wav            | voice (en)    | 25022           | 0.57s   | -3.00 dB  | 0.00002  | 0.00000  | n/a     | PASS
chalo_hi.wav           | voice (hi)    | 72107           | 1.64s   | -3.00 dB  | 0.00001  | 0.00000  | n/a     | PASS
aawaz_hi.wav           | voice (hi)    | 41755           | 0.95s   | -3.00 dB  | 0.00001  | 0.00000  | n/a     | PASS
chalo_bn.wav           | voice (bn)    | 65079           | 1.48s   | -3.00 dB  | 0.00002  | 0.00000  | n/a     | PASS
```

All 14 audio files pass every sample-accuracy, peak headroom, DC offset (`< 0.01`), zero-crossing seam (`0.00000` jump), and boundary RMS continuity check (`< 3.0x`).

---

## 3. Automated Scheduler & Engine Tests (`src/engine/stinger.test.ts`)

Command: `npm test -- --run`

All **14 Vitest tests** pass (`9` in `src/lib/setBuilder.test.ts` + `5` in `src/engine/stinger.test.ts`):

1. **All 10 built-in pad configurations**: Verified with a mock `AudioContext` clock and spy `AudioBufferSourceNode` / `GainNode` instances:
   - Voice + loop pads (`loopMode: "loop"`): Voice starts at `T0 + 0.5s`, loop starts at `T0 + 0.5 + voiceDuration - 0.15s` with `loop = true`, `loopEnd = bars * (240 / bpm)`, and stops at `loopStart + repeats * bars * (240 / bpm)` within `< 1 ms` tolerance.
   - Voice + riser pad (`loopMode: "once"`): `loop = false`, plays exactly once (`repeats = 1`), lands at `loopStart + bars * barSeconds`.
   - Voice-only pad (`Tamasha ID`): No loop node created, incoming song lands at `voiceEnd`.
   - Loop-only pad (`Pure Dhol Bridge`): Loop starts at `T0 + 0.5s`, incoming song lands at `loopEnd`.
   - Outgoing deck ducks to `duckLevel` and fades out to `0` + pauses after 1 bar of the loop.
   - Incoming deck is primed muted `1.5s` before `landTime` and launched at `landTime - latencyOffsetMs / 1000`.
2. **Manual crossfader takeover mid-stinger**: Cancels scheduled `AudioBufferSourceNode`s with a `100 ms` gain fade-out (`linearRampToValueAtTime(0.0001, now + 0.1)`) and leaves no orphan timers firing `onLaunchIncoming`.
3. **Manual SKIP mid-stinger**: Stops active stinger nodes cleanly and immediately transitions to the incoming deck on `LIVE`.
4. **Corrupted pad buffer fallback**: When `decodeAudioData` rejects, `mixer.triggerTransition` catches the failure, logs `STINGER DECODE FAILED (...): falling back to crossfade`, and executes a standard equal-power crossfade without crashing.
5. **Incoming song error during priming & short outgoing video**:
   - When the incoming YouTube player fires error `150` while priming during a stinger, the loop is aborted, the failed ID is added to `badIds`, and the next valid song in the queue starts immediately.
   - When the outgoing song's `OUT` marker is within `1s` of the end of the video (insufficient tail for the stinger), the engine logs `STINGER SKIPPED` and falls back to a standard crossfade.

---

## 4. What Automated Verification Cannot Prove (Requires Human Ears & Real YouTube Players)

While `scripts/verify-audio.py` and `src/engine/stinger.test.ts` prove sample counts, zero-crossing loop seams, headroom, and Web Audio scheduling math, they cannot verify:
- **Real YouTube IFrame network & decoder startup jitter**: Depending on browser, Wi-Fi latency, and device CPU, a primed YouTube IFrame player takes between `80 ms` and `450 ms` to transition from `playVideo()` to audible output. Use the **Calibrate latency** button on `#/transitions` on the actual device you will use at the party.
- **Perceived loudness balance between YouTube tracks and Web Audio stingers**: YouTube tracks vary in loudness normalization (`-14 LUFS` vs older masters). Adjust the **Stinger level** slider (`#/transitions`) and per-pad **Voice gain** / **Loop gain** sliders by ear.
- **Musical phrasing at song `OUT` / `IN` points**: Whether a song's `OUT` marker lands on a phrase boundary where a dhol roll or 128 BPM house loop feels natural.

### 5-Minute Pre-Party Listening Checklist
1. Open `#/transitions` and click **Calibrate latency** once so Tamasha measures your browser's YouTube startup delay over 5 silent rounds and sets the median offset.
2. Click **Rehearse** on **Switch Up — Dhol** (`Pad 1`), **House Drop** (`Pad 3`), and **Bolo — Riser** (`Pad 7`).
3. On `#/live`, tap **START** and listen to the 25-second lead-in, ducking, voice line, loop, and incoming song landing:
   - Check that the voice sits clearly above the ducked outgoing song.
   - Check that the outgoing song disappears smoothly under bar 1 of the loop.
   - Check the `STINGER LANDED on Deck B: drift +XXms` line in the event log. If drift is consistently positive (`> +80ms`), increase **Stinger latency offset** by that amount; if negative (`< -80ms`), decrease it.
