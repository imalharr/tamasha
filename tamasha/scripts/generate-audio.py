"""
Synthesizes the built-in Tamasha audio pack (loops + TTS voice lines) and writes
public/transitions/manifest.json. No audio is downloaded or sampled from songs;
loops are synthesized from scratch with numpy/scipy and voices use edge-tts with
Windows System.Speech fallback.
"""

import asyncio
import json
import math
import shutil
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from scipy.signal import butter, lfilter
import soundfile as sf

SAMPLE_RATE = 44100
OUT_DIR = Path(__file__).resolve().parent.parent / "public" / "transitions"
LOOPS_DIR = OUT_DIR / "loops"
VOICES_DIR = OUT_DIR / "voices"


def db_to_linear(db: float) -> float:
    return 10.0 ** (db / 20.0)


def remove_dc_and_normalize(sig: np.ndarray, target_db: float) -> np.ndarray:
    sig = sig - np.mean(sig)
    peak = np.max(np.abs(sig))
    if peak > 1e-9:
        sig = sig * (db_to_linear(target_db) / peak)
    return sig.astype(np.float32)


def butter_bandpass(lowcut: float, highcut: float, fs: int, order: int = 2):
    nyq = 0.5 * fs
    low = max(0.001, min(0.99, lowcut / nyq))
    high = max(low + 0.001, min(0.999, highcut / nyq))
    return butter(order, [low, high], btype="band")


def butter_highpass(cutoff: float, fs: int, order: int = 2):
    nyq = 0.5 * fs
    norm = max(0.001, min(0.99, cutoff / nyq))
    return butter(order, norm, btype="high")


def butter_lowpass(cutoff: float, fs: int, order: int = 2):
    nyq = 0.5 * fs
    norm = max(0.001, min(0.99, cutoff / nyq))
    return butter(order, norm, btype="low")


def add_event_wrapped(
    buf: np.ndarray, start_idx: int, event_wave: np.ndarray, wrap: bool = True
) -> None:
    n_total = len(buf)
    ev_len = len(event_wave)
    if wrap:
        indices = (np.arange(ev_len) + start_idx) % n_total
        np.add.at(buf, indices, event_wave)
    else:
        end_idx = min(n_total, start_idx + ev_len)
        if end_idx > start_idx:
            buf[start_idx:end_idx] += event_wave[: end_idx - start_idx]


def smooth_loop_seam(buf: np.ndarray) -> np.ndarray:
    """
    Ensures the circular jump |buf[-1] - buf[0]| is near zero without
    attenuating the downbeat transient. Applies a tiny 64-sample cosine bridge
    to the last 64 samples so buf[-1] smoothly meets buf[0].
    """
    bridge = 64
    if len(buf) <= bridge * 2:
        return buf
    diff = buf[0] - buf[-1]
    ramp = np.linspace(0.0, 1.0, bridge, dtype=np.float64)
    buf[-bridge:] += diff * (ramp ** 2)
    return buf


def synth_pitch_kick(
    duration: float, f_start: float, f_end: float, punch_decay: float, amp: float = 1.0
) -> np.ndarray:
    n = int(round(duration * SAMPLE_RATE))
    t = np.arange(n, dtype=np.float64) / SAMPLE_RATE
    freq = f_end + (f_start - f_end) * np.exp(-t * 28.0)
    phase = 2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE
    env = np.exp(-t / punch_decay)
    fade_in = np.minimum(1.0, np.arange(n) / 24.0)
    fade_out = np.minimum(1.0, np.arange(n)[::-1] / 64.0)
    return (np.sin(phase) * env * fade_in * fade_out * amp).astype(np.float64)


def synth_dhol_dagga(duration: float = 0.28) -> np.ndarray:
    n = int(round(duration * SAMPLE_RATE))
    t = np.arange(n, dtype=np.float64) / SAMPLE_RATE
    freq = 55.0 + (90.0 - 55.0) * np.exp(-t * 18.0)
    phase = 2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE
    env = np.exp(-t / 0.11)
    fade_in = np.minimum(1.0, np.arange(n) / 20.0)
    fade_out = np.minimum(1.0, np.arange(n)[::-1] / 80.0)
    return np.sin(phase) * env * fade_in * fade_out


def synth_dhol_tilli(rng: np.random.Generator, duration: float = 0.12) -> np.ndarray:
    n = int(round(duration * SAMPLE_RATE))
    t = np.arange(n, dtype=np.float64) / SAMPLE_RATE
    body = np.sin(2.0 * np.pi * 220.0 * t) * np.exp(-t / 0.032)
    noise = rng.standard_normal(n)
    b, a = butter_bandpass(1200.0, 5800.0, SAMPLE_RATE, order=2)
    filtered = lfilter(b, a, noise) * np.exp(-t / 0.024)
    wave = 0.65 * body + 0.55 * filtered
    fade_in = np.minimum(1.0, np.arange(n) / 16.0)
    fade_out = np.minimum(1.0, np.arange(n)[::-1] / 48.0)
    return wave * fade_in * fade_out


def synth_shaker(rng: np.random.Generator, duration: float = 0.065) -> np.ndarray:
    n = int(round(duration * SAMPLE_RATE))
    t = np.arange(n, dtype=np.float64) / SAMPLE_RATE
    noise = rng.standard_normal(n)
    b, a = butter_bandpass(4500.0, 11000.0, SAMPLE_RATE, order=2)
    filtered = lfilter(b, a, noise)
    env = np.sin(np.pi * np.arange(n) / n) ** 1.5
    return filtered * env * 0.25


def synth_hat(rng: np.random.Generator, duration: float = 0.08) -> np.ndarray:
    n = int(round(duration * SAMPLE_RATE))
    t = np.arange(n, dtype=np.float64) / SAMPLE_RATE
    noise = rng.standard_normal(n)
    b, a = butter_highpass(6500.0, SAMPLE_RATE, order=2)
    filtered = lfilter(b, a, noise)
    env = np.exp(-t / 0.022)
    fade_in = np.minimum(1.0, np.arange(n) / 12.0)
    fade_out = np.minimum(1.0, np.arange(n)[::-1] / 36.0)
    return filtered * env * fade_in * fade_out * 0.42


def synth_clap(rng: np.random.Generator, duration: float = 0.19) -> np.ndarray:
    n = int(round(duration * SAMPLE_RATE))
    t = np.arange(n, dtype=np.float64) / SAMPLE_RATE
    noise = rng.standard_normal(n)
    b, a = butter_bandpass(950.0, 3800.0, SAMPLE_RATE, order=2)
    filtered = lfilter(b, a, noise)
    env = (
        0.5 * np.exp(-np.maximum(0.0, t) / 0.008)
        + 0.6 * np.exp(-np.maximum(0.0, t - 0.011) / 0.008)
        + 0.9 * np.exp(-np.maximum(0.0, t - 0.022) / 0.045)
    )
    fade_in = np.minimum(1.0, np.arange(n) / 16.0)
    fade_out = np.minimum(1.0, np.arange(n)[::-1] / 64.0)
    return filtered * env * fade_in * fade_out * 0.6


def synth_snare(rng: np.random.Generator, duration: float = 0.18) -> np.ndarray:
    n = int(round(duration * SAMPLE_RATE))
    t = np.arange(n, dtype=np.float64) / SAMPLE_RATE
    tone = np.sin(2.0 * np.pi * (185.0 * np.exp(-t * 14.0)) * t) * np.exp(-t / 0.04)
    noise = rng.standard_normal(n)
    b, a = butter_bandpass(800.0, 6500.0, SAMPLE_RATE, order=2)
    snappy = lfilter(b, a, noise) * np.exp(-t / 0.055)
    wave = 0.55 * tone + 0.65 * snappy
    fade_in = np.minimum(1.0, np.arange(n) / 16.0)
    fade_out = np.minimum(1.0, np.arange(n)[::-1] / 64.0)
    return wave * fade_in * fade_out


def generate_dhol_100() -> np.ndarray:
    bpm = 100
    bars = 8
    total_samples = int(round(bars * 240.0 / bpm * SAMPLE_RATE))
    buf = np.zeros(total_samples, dtype=np.float64)
    rng = np.random.default_rng(1001)

    dagga = synth_dhol_dagga()
    tilli = synth_dhol_tilli(rng)
    shaker = synth_shaker(rng)

    bar_sec = 240.0 / bpm
    beat_sec = bar_sec / 4.0

    # Bhangra Chaal rhythm per beat: 0, +1/3 beat, +2/3 beat
    for bar in range(bars):
        bar_offset = bar * bar_sec
        for beat in range(4):
            b_time = bar_offset + beat * beat_sec
            # Continuous bed pulse so seam energy stays balanced
            add_event_wrapped(buf, int(round(b_time * SAMPLE_RATE)), dagga * 0.95)
            add_event_wrapped(
                buf, int(round((b_time + beat_sec * 0.5) * SAMPLE_RATE)), shaker
            )
            add_event_wrapped(
                buf, int(round((b_time + beat_sec * 0.75) * SAMPLE_RATE)), tilli * 0.7
            )
            if beat in (1, 3):
                add_event_wrapped(
                    buf, int(round((b_time + beat_sec * 0.33) * SAMPLE_RATE)), dagga * 0.65
                )
            add_event_wrapped(buf, int(round(b_time * SAMPLE_RATE)), tilli * 0.55)

    buf = smooth_loop_seam(buf)
    return remove_dc_and_normalize(buf, -1.0)


def generate_four_floor_128() -> np.ndarray:
    bpm = 128
    bars = 8
    total_samples = int(round(bars * 240.0 / bpm * SAMPLE_RATE))
    buf = np.zeros(total_samples, dtype=np.float64)
    rng = np.random.default_rng(1281)

    kick = synth_pitch_kick(0.26, 130.0, 46.0, 0.095, 1.0)
    hat = synth_hat(rng)
    clap = synth_clap(rng)

    bar_sec = 240.0 / bpm
    beat_sec = bar_sec / 4.0

    for bar in range(bars):
        for beat in range(4):
            t_beat = bar * bar_sec + beat * beat_sec
            add_event_wrapped(buf, int(round(t_beat * SAMPLE_RATE)), kick)
            add_event_wrapped(
                buf, int(round((t_beat + 0.5 * beat_sec) * SAMPLE_RATE)), hat
            )
            if beat in (1, 3):
                add_event_wrapped(buf, int(round(t_beat * SAMPLE_RATE)), clap)

    buf = smooth_loop_seam(buf)
    return remove_dc_and_normalize(buf, -1.0)


def generate_boom_bap_90() -> np.ndarray:
    bpm = 90
    bars = 8
    total_samples = int(round(bars * 240.0 / bpm * SAMPLE_RATE))
    buf = np.zeros(total_samples, dtype=np.float64)
    rng = np.random.default_rng(9001)

    kick = synth_pitch_kick(0.30, 118.0, 44.0, 0.11, 1.0)
    snare = synth_snare(rng)
    hat = synth_hat(rng, 0.065)

    bar_sec = 240.0 / bpm
    beat_sec = bar_sec / 4.0

    for bar in range(bars):
        b0 = bar * bar_sec
        # Kick on 1, 2.5, 3.75
        for k_offset in (0.0, 1.5 * beat_sec, 2.5 * beat_sec, 3.5 * beat_sec):
            add_event_wrapped(
                buf,
                int(round((b0 + k_offset) * SAMPLE_RATE)),
                kick * (1.0 if k_offset == 0.0 else 0.78),
            )
        # Snare on 2 and 4
        for s_beat in (1, 3):
            add_event_wrapped(
                buf, int(round((b0 + s_beat * beat_sec) * SAMPLE_RATE)), snare
            )
        # 8th hats with subtle swing
        for eighth in range(8):
            swing = 0.025 * beat_sec if (eighth % 2 == 1) else 0.0
            t_h = b0 + eighth * 0.5 * beat_sec + swing
            add_event_wrapped(buf, int(round(t_h * SAMPLE_RATE)), hat * 0.7)

    buf = smooth_loop_seam(buf)
    return remove_dc_and_normalize(buf, -1.0)


def generate_breakdown_110() -> np.ndarray:
    bpm = 110
    bars = 4
    total_samples = int(round(bars * 240.0 / bpm * SAMPLE_RATE))
    t_all = np.arange(total_samples, dtype=np.float64) / SAMPLE_RATE
    rng = np.random.default_rng(1101)

    bar_sec = 240.0 / bpm
    beat_sec = bar_sec / 4.0

    # Minimal warm filtered pulse synced to quarter notes
    carrier = (
        0.65 * np.sin(2.0 * np.pi * 55.0 * t_all)
        + 0.35 * np.sin(2.0 * np.pi * 110.0 * t_all)
    )
    lfo = 0.45 + 0.55 * (0.5 * (1.0 + np.cos(2.0 * np.pi * t_all / beat_sec)))
    buf = carrier * lfo * 0.55

    clap = synth_clap(rng, 0.20)
    for bar in range(bars):
        for beat in (1, 3):
            t_c = bar * bar_sec + beat * beat_sec
            add_event_wrapped(buf, int(round(t_c * SAMPLE_RATE)), clap * 0.85)

    buf = smooth_loop_seam(buf)
    return remove_dc_and_normalize(buf, -1.0)


def generate_riser_120() -> np.ndarray:
    bpm = 120
    bars = 4
    total_samples = int(round(bars * 240.0 / bpm * SAMPLE_RATE))
    bar_sec = 240.0 / bpm
    beat_sec = bar_sec / 4.0
    sixteenth_sec = beat_sec / 4.0
    silent_tail_samples = int(round(sixteenth_sec * SAMPLE_RATE))
    active_samples = total_samples - silent_tail_samples

    rng = np.random.default_rng(1201)
    t_active = np.arange(active_samples, dtype=np.float64) / SAMPLE_RATE
    progress = t_active / (active_samples / SAMPLE_RATE)

    # Rising pitch sine + filtered noise sweep
    inst_freq = 140.0 * (2.0 ** (progress * 3.0))
    phase = 2.0 * np.pi * np.cumsum(inst_freq) / SAMPLE_RATE
    riser_tone = np.sin(phase) * (0.15 + 0.65 * (progress ** 1.6))

    noise = rng.standard_normal(active_samples)
    b, a = butter_bandpass(400.0, 5000.0, SAMPLE_RATE, order=2)
    swept_noise = lfilter(b, a, noise) * (0.1 + 0.55 * (progress ** 2.0))

    buf = np.zeros(total_samples, dtype=np.float64)
    buf[:active_samples] = riser_tone + swept_noise

    # Accelerating snare roll: quarters in bar 1, eighths in bar 2, 16ths in bar 3, 32nds in bar 4
    snare = synth_snare(rng, 0.11)
    hit_times = []
    # Bar 0: quarter notes
    for i in range(4):
        hit_times.append(i * beat_sec)
    # Bar 1: eighth notes
    for i in range(8):
        hit_times.append(bar_sec + i * (beat_sec / 2.0))
    # Bar 2: sixteenth notes
    for i in range(16):
        hit_times.append(2.0 * bar_sec + i * sixteenth_sec)
    # Bar 3: 32nd notes up to the last 1/16th silence
    thirtysecond = sixteenth_sec / 2.0
    for i in range(30):
        hit_times.append(3.0 * bar_sec + i * thirtysecond)

    for ht in hit_times:
        idx = int(round(ht * SAMPLE_RATE))
        if idx < active_samples:
            gain = 0.35 + 0.65 * (ht / (4.0 * bar_sec))
            add_event_wrapped(buf, idx, snare * gain, wrap=False)

    # Clean fade out just before the final 1/16 note silence, and fade-in at start
    fade_in_len = 128
    buf[:fade_in_len] *= np.linspace(0.0, 1.0, fade_in_len)
    fade_out_len = 256
    buf[active_samples - fade_out_len : active_samples] *= np.linspace(
        1.0, 0.0, fade_out_len
    )
    buf[active_samples:] = 0.0

    return remove_dc_and_normalize(buf, -1.0)


VOICE_SPECS = [
    {
        "slug": "hold_up",
        "lang": "en",
        "voice": "en-IN-NeerjaNeural",
        "text": "Hold up. Hold up. Here we go.",
    },
    {
        "slug": "are_you_ready",
        "lang": "en",
        "voice": "en-IN-PrabhatNeural",
        "text": "Are you ready? Let's go.",
    },
    {
        "slug": "rewind",
        "lang": "en",
        "voice": "en-IN-NeerjaNeural",
        "text": "Rewind. From the top.",
    },
    {
        "slug": "lights_down",
        "lang": "en",
        "voice": "en-IN-PrabhatNeural",
        "text": "Lights down. Volume up.",
    },
    {
        "slug": "hands_up",
        "lang": "en",
        "voice": "en-IN-NeerjaNeural",
        "text": "Hands up if you came to dance.",
    },
    {
        "slug": "tamasha",
        "lang": "en",
        "voice": "en-IN-PrabhatNeural",
        "text": "Tamasha.",
    },
    {
        "slug": "chalo_hi",
        "lang": "hi",
        "voice": "hi-IN-SwaraNeural",
        "text": "चलो, शुरू करते हैं।",
    },
    {
        "slug": "aawaz_hi",
        "lang": "hi",
        "voice": "hi-IN-MadhurNeural",
        "text": "आवाज़ ऊपर।",
    },
    {
        "slug": "chalo_bn",
        "lang": "bn",
        "voice": "bn-IN-TanishaaNeural",
        "text": "চলো, শুরু করা যাক।",
    },
]


def postprocess_voice_audio(raw_samples: np.ndarray, orig_sr: int) -> np.ndarray:
    if raw_samples.ndim > 1:
        raw_samples = np.mean(raw_samples, axis=1)
    if orig_sr != SAMPLE_RATE:
        duration = len(raw_samples) / orig_sr
        target_len = int(round(duration * SAMPLE_RATE))
        x_old = np.linspace(0.0, 1.0, len(raw_samples))
        x_new = np.linspace(0.0, 1.0, target_len)
        raw_samples = np.interp(x_new, x_old, raw_samples)

    raw_samples = raw_samples - np.mean(raw_samples)
    peak = np.max(np.abs(raw_samples))
    if peak < 1e-6:
        raise RuntimeError("Generated TTS audio is silent.")

    normed = raw_samples / peak
    threshold = 0.015
    active_idx = np.where(np.abs(normed) > threshold)[0]
    if len(active_idx) > 0:
        core = normed[active_idx[0] : active_idx[-1] + 1]
    else:
        core = normed

    pad_samples = int(round(0.030 * SAMPLE_RATE))  # 30 ms at both ends
    fade_len = min(256, len(core) // 4)
    if fade_len > 0:
        core[:fade_len] *= np.linspace(0.0, 1.0, fade_len)
        core[-fade_len:] *= np.linspace(1.0, 0.0, fade_len)

    trimmed = np.concatenate(
        [np.zeros(pad_samples), core, np.zeros(pad_samples)]
    )
    return remove_dc_and_normalize(trimmed, -3.0)


async def synth_voice_edge_tts(voice_name: str, text: str, out_wav: Path) -> bool:
    import edge_tts

    with tempfile.TemporaryDirectory() as tmpdir:
        mp3_path = Path(tmpdir) / "tts.mp3"
        raw_wav_path = Path(tmpdir) / "tts_raw.wav"
        communicate = edge_tts.Communicate(text=text, voice=voice_name)
        await communicate.save(str(mp3_path))

        ffmpeg_bin = shutil.which("ffmpeg")
        if ffmpeg_bin:
            subprocess.run(
                [
                    ffmpeg_bin,
                    "-y",
                    "-i",
                    str(mp3_path),
                    "-ac",
                    "1",
                    "-ar",
                    str(SAMPLE_RATE),
                    str(raw_wav_path),
                ],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            data, sr = sf.read(str(raw_wav_path), dtype="float64")
        else:
            data, sr = sf.read(str(mp3_path), dtype="float64")

        processed = postprocess_voice_audio(data, sr)
        sf.write(str(out_wav), processed, SAMPLE_RATE, subtype="PCM_16")
        return True


def synth_voice_powershell(lang: str, text: str, out_wav: Path) -> bool:
    with tempfile.TemporaryDirectory() as tmpdir:
        raw_wav = Path(tmpdir) / "ps_tts.wav"
        ps_script = f"""
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voices = $synth.GetInstalledVoices() | Where-Object {{ $_.Enabled }}
$matched = $null
foreach ($v in $voices) {{
  if ($v.VoiceInfo.Culture.TwoLetterISOLanguageName -eq '{lang}') {{
    $matched = $v.VoiceInfo.Name
    break
  }}
}}
if (-not $matched -and '{lang}' -eq 'en' -and $voices.Count -gt 0) {{
  $matched = $voices[0].VoiceInfo.Name
}}
if (-not $matched) {{
  exit 2
}}
$synth.SelectVoice($matched)
$synth.SetOutputToWaveFile('{str(raw_wav)}')
$synth.Speak("{text.replace('"', '')}")
$synth.Dispose()
"""
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-Command", ps_script],
            capture_output=True,
            text=True,
        )
        if proc.returncode != 0 or not raw_wav.exists():
            return False
        data, sr = sf.read(str(raw_wav), dtype="float64")
        processed = postprocess_voice_audio(data, sr)
        sf.write(str(out_wav), processed, SAMPLE_RATE, subtype="PCM_16")
        return True


async def main() -> None:
    LOOPS_DIR.mkdir(parents=True, exist_ok=True)
    VOICES_DIR.mkdir(parents=True, exist_ok=True)

    loop_defs = [
        ("dhol_100.wav", "Dhol 100", 100, 8, "loop", generate_dhol_100),
        ("four_floor_128.wav", "Four floor 128", 128, 8, "loop", generate_four_floor_128),
        ("boom_bap_90.wav", "Boom bap 90", 90, 8, "loop", generate_boom_bap_90),
        ("breakdown_110.wav", "Breakdown 110", 110, 4, "loop", generate_breakdown_110),
        ("riser_120.wav", "Riser 120", 120, 4, "once", generate_riser_120),
    ]

    generated_loops = []
    for fname, label, bpm, bars, lmode, fn in loop_defs:
        samples = fn()
        out_path = LOOPS_DIR / fname
        sf.write(str(out_path), samples, SAMPLE_RATE, subtype="PCM_16")
        generated_loops.append(
            {
                "file": f"/transitions/loops/{fname}",
                "name": label,
                "bpm": bpm,
                "bars": bars,
                "loopMode": lmode,
                "samples": len(samples),
            }
        )
        print(f"[loop] Generated {fname} ({len(samples)} samples, {bpm} BPM, {bars} bars)")

    generated_voices = {}
    skipped_voices = []

    for spec in VOICE_SPECS:
        fname = f"{spec['slug']}.wav"
        out_path = VOICES_DIR / fname
        ok = False
        method = "edge-tts"
        try:
            ok = await synth_voice_edge_tts(spec["voice"], spec["text"], out_path)
        except Exception as err:
            print(f"[voice] edge-tts failed for {spec['slug']}: {err}, trying PowerShell...")
            method = "System.Speech"
            ok = synth_voice_powershell(spec["lang"], spec["text"], out_path)

        if ok and out_path.exists():
            generated_voices[spec["slug"]] = {
                "file": f"/transitions/voices/{fname}",
                "text": spec["text"],
                "lang": spec["lang"],
                "voice": spec["voice"],
                "method": method,
            }
            print(f"[voice] Generated {fname} via {method}")
        else:
            skipped_voices.append(spec)
            print(f"[voice] Skipped {spec['slug']} (no TTS available)")

    def vfile(slug: str):
        return generated_voices[slug]["file"] if slug in generated_voices else None

    pads = [
        {
            "id": "builtin-pad-1",
            "name": "Hold up",
            "category": "Voice",
            "voiceFile": vfile("hold_up"),
            "loopFile": "/transitions/loops/four_floor_128.wav",
            "loopBpm": 128,
            "bars": 4,
            "repeats": 2,
            "duckLevel": 20,
            "voiceGain": 1.0,
            "loopGain": 0.9,
            "loopMode": "loop",
            "builtin": True,
        },
        {
            "id": "builtin-pad-2",
            "name": "Rewind",
            "category": "Scratch",
            "voiceFile": vfile("rewind"),
            "loopFile": "/transitions/loops/boom_bap_90.wav",
            "loopBpm": 90,
            "bars": 4,
            "repeats": 2,
            "duckLevel": 20,
            "voiceGain": 1.0,
            "loopGain": 0.9,
            "loopMode": "loop",
            "builtin": True,
        },
        {
            "id": "builtin-pad-3",
            "name": "Ready",
            "category": "Voice",
            "voiceFile": vfile("are_you_ready"),
            "loopFile": "/transitions/loops/dhol_100.wav",
            "loopBpm": 100,
            "bars": 4,
            "repeats": 2,
            "duckLevel": 20,
            "voiceGain": 1.0,
            "loopGain": 0.9,
            "loopMode": "loop",
            "builtin": True,
        },
        {
            "id": "builtin-pad-4",
            "name": "Lights down",
            "category": "Effect",
            "voiceFile": vfile("lights_down"),
            "loopFile": "/transitions/loops/breakdown_110.wav",
            "loopBpm": 110,
            "bars": 4,
            "repeats": 1,
            "duckLevel": 20,
            "voiceGain": 1.0,
            "loopGain": 0.9,
            "loopMode": "loop",
            "builtin": True,
        },
        {
            "id": "builtin-pad-5",
            "name": "Hands up",
            "category": "Voice",
            "voiceFile": vfile("hands_up"),
            "loopFile": "/transitions/loops/four_floor_128.wav",
            "loopBpm": 128,
            "bars": 8,
            "repeats": 1,
            "duckLevel": 20,
            "voiceGain": 1.0,
            "loopGain": 0.9,
            "loopMode": "loop",
            "builtin": True,
        },
        {
            "id": "builtin-pad-6",
            "name": "Tamasha tag",
            "category": "Riser",
            "voiceFile": vfile("tamasha"),
            "loopFile": "/transitions/loops/riser_120.wav",
            "loopBpm": 120,
            "bars": 4,
            "repeats": 1,
            "duckLevel": 20,
            "voiceGain": 1.0,
            "loopGain": 0.95,
            "loopMode": "once",
            "builtin": True,
        },
        {
            "id": "builtin-pad-7",
            "name": "Chalo",
            "category": "Voice",
            "voiceFile": vfile("chalo_hi"),
            "loopFile": "/transitions/loops/dhol_100.wav",
            "loopBpm": 100,
            "bars": 8,
            "repeats": 1,
            "duckLevel": 20,
            "voiceGain": 1.0,
            "loopGain": 0.9,
            "loopMode": "loop",
            "builtin": True,
        },
        {
            "id": "builtin-pad-8",
            "name": "Beat only",
            "category": "Loop",
            "voiceFile": None,
            "loopFile": "/transitions/loops/dhol_100.wav",
            "loopBpm": 100,
            "bars": 4,
            "repeats": 4,
            "duckLevel": 20,
            "voiceGain": 1.0,
            "loopGain": 0.9,
            "loopMode": "loop",
            "builtin": True,
        },
    ]

    if "aawaz_hi" in generated_voices:
        pads.append(
            {
                "id": "builtin-pad-9",
                "name": "Aawaz upar",
                "category": "Voice",
                "voiceFile": vfile("aawaz_hi"),
                "loopFile": "/transitions/loops/boom_bap_90.wav",
                "loopBpm": 90,
                "bars": 4,
                "repeats": 2,
                "duckLevel": 20,
                "voiceGain": 1.0,
                "loopGain": 0.9,
                "loopMode": "loop",
                "builtin": True,
            }
        )

    if "chalo_bn" in generated_voices:
        pads.append(
            {
                "id": "builtin-pad-10",
                "name": "Chalo shuru",
                "category": "Voice",
                "voiceFile": vfile("chalo_bn"),
                "loopFile": "/transitions/loops/four_floor_128.wav",
                "loopBpm": 128,
                "bars": 4,
                "repeats": 2,
                "duckLevel": 20,
                "voiceGain": 1.0,
                "loopGain": 0.9,
                "loopMode": "loop",
                "builtin": True,
            }
        )

    manifest = {
        "version": 1,
        "sampleRate": SAMPLE_RATE,
        "loops": generated_loops,
        "voices": list(generated_voices.values()),
        "skippedVoices": skipped_voices,
        "pads": pads,
    }

    manifest_path = OUT_DIR / "manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    print(f"[manifest] Wrote {manifest_path} with {len(pads)} pad presets.")


if __name__ == "__main__":
    asyncio.run(main())
