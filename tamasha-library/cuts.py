"""Choose IN/OUT cut points and perform full-song audio analysis (waveform, BPM, energy)."""

from __future__ import annotations

import json
import math
import random
import shutil
import sqlite3
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import librosa
import numpy as np
from google.genai import types
from pydantic import BaseModel, Field
from tqdm import tqdm

import db
import quota
import tag

DEFAULT_ANALYZER_PATH: str = r"..\naux-analyzer"
AUDIO_CACHE_DIR: Path = db.DATA_DIR / "audio_cache"

WAVEFORM_POINTS: int = 600
MIN_BPM: float = 80.0
MAX_BPM: float = 175.0
LOW_CONFIDENCE_CV_THRESHOLD: float = 0.06
HIGH_CONFIDENCE_CV_THRESHOLD: float = 0.03

MIN_CUT_SPAN_SEC: float = 45.0
MAX_CUT_SPAN_SEC: float = 120.0
MIN_END_MARGIN_SEC: float = 5.0

YTDLP_TIMEOUT_SEC: int = 180
YTDLP_MAX_RETRIES: int = 3
MAX_CONSECUTIVE_BOT_OR_429: int = 3


class GeminiVideoCutResponse(BaseModel):
    """Structured schema for Gemini YouTube video IN/OUT analysis."""

    in_sec: float = Field(description="Start time in seconds right before the main chorus or drop.")
    out_sec: float = Field(description="End time in seconds cleanly after the hook, 60 to 90s after in_sec.")
    bpm: Optional[float] = Field(default=None, description="Estimated tempo in BPM between 80 and 175.")
    reason: Optional[str] = Field(default=None, description="Brief explanation of why this window was chosen.")


def import_naux_analyzer(analyzer_path: str = DEFAULT_ANALYZER_PATH) -> Tuple[Any, Any]:
    """Import features and structure modules from the sibling naux-analyzer directory."""
    resolved = Path(analyzer_path).resolve()
    if not resolved.exists():
        raise FileNotFoundError(
            f"naux-analyzer folder not found at '{resolved}'. Use --analyzer-path to specify its location."
        )
    resolved_str = str(resolved)
    if resolved_str not in sys.path:
        sys.path.insert(0, resolved_str)

    import features as naux_features  # type: ignore
    import structure as naux_structure  # type: ignore

    return naux_features, naux_structure


def compute_waveform_envelope(y: np.ndarray, n_points: int = WAVEFORM_POINTS) -> List[float]:
    """Compute a 600-point RMS envelope covering the FULL song from 0 to full duration.

    Applies a 98th percentile clip so one loud hit does not flatten the rest,
    light 3-point smoothing, and normalizes into 0..1 (rounded to 4 decimal places).
    """
    if len(y) == 0:
        return [0.0] * n_points

    chunks = np.array_split(y, n_points)
    rms_vals = np.array(
        [float(np.sqrt(np.mean(np.square(c, dtype=np.float64)))) if len(c) > 0 else 0.0 for c in chunks],
        dtype=np.float64,
    )

    p98 = float(np.percentile(rms_vals, 98))
    if p98 > 1e-9:
        rms_vals = np.clip(rms_vals, 0.0, p98)

    # Light smoothing (3-point kernel [0.25, 0.5, 0.25] with edge padding)
    if len(rms_vals) >= 3:
        padded = np.pad(rms_vals, (1, 1), mode="edge")
        kernel = np.array([0.25, 0.5, 0.25], dtype=np.float64)
        rms_vals = np.convolve(padded, kernel, mode="valid")

    peak = float(np.max(rms_vals)) if len(rms_vals) > 0 else 0.0
    if peak <= 1e-9:
        return [0.0] * n_points

    normed = np.clip(rms_vals / peak, 0.0, 1.0)
    result = [round(float(x), 4) for x in normed]
    if len(result) < n_points:
        result.extend([0.0] * (n_points - len(result)))
    elif len(result) > n_points:
        result = result[:n_points]
    return result


def compute_bpm_with_confidence(
    y: np.ndarray, sr: int = 22050
) -> Tuple[float, float, str, np.ndarray]:
    """Run librosa beat tracking, normalize BPM into [80, 175], and compute confidence from IBI CV.

    Returns:
      - bpm (float): normalized into [80, 175], rounded to 1 decimal place
      - bpm_raw (float): raw tempo from librosa, rounded to 1 decimal place
      - bpm_confidence (str): 'high', 'medium', or 'low' (low when CV of inter-beat intervals > 0.06)
      - beat_times (np.ndarray): adjusted beat timestamps in seconds
    """
    tempo, beat_frames = librosa.beat.beat_track(y=y, sr=sr)
    if isinstance(tempo, np.ndarray):
        raw_val = float(tempo.item() if tempo.size == 1 else tempo[0])
    else:
        raw_val = float(tempo)

    beat_times = librosa.frames_to_time(beat_frames, sr=sr)

    # Compute coefficient of variation of inter-beat intervals
    if len(beat_times) >= 3:
        ibi = np.diff(beat_times)
        mean_ibi = float(np.mean(ibi))
        if mean_ibi > 1e-6:
            cv = float(np.std(ibi) / mean_ibi)
        else:
            cv = 1.0
    else:
        cv = 1.0

    if len(beat_times) < 4 or cv > LOW_CONFIDENCE_CV_THRESHOLD:
        bpm_confidence = "low"
    elif cv <= HIGH_CONFIDENCE_CV_THRESHOLD:
        bpm_confidence = "high"
    else:
        bpm_confidence = "medium"

    if raw_val <= 0.0 or math.isnan(raw_val):
        raw_val = 120.0
        bpm_confidence = "low"

    bpm_raw = round(raw_val, 1)
    norm_bpm = float(raw_val)

    # Normalize into [80, 175] by doubling or halving
    while norm_bpm < MIN_BPM:
        norm_bpm *= 2.0
        if len(beat_times) > 1:
            midpoints = (beat_times[:-1] + beat_times[1:]) / 2.0
            beat_times = np.sort(np.concatenate([beat_times, midpoints]))

    while norm_bpm > MAX_BPM:
        norm_bpm /= 2.0
        if len(beat_times) > 1:
            beat_times = beat_times[::2]

    if len(beat_times) == 0:
        sec_per_beat = 60.0 / max(norm_bpm, 120.0)
        track_dur = len(y) / float(sr) if sr > 0 else 180.0
        beat_times = np.arange(0.0, track_dur, sec_per_beat)

    bpm = round(norm_bpm, 1)
    return bpm, bpm_raw, bpm_confidence, beat_times


def compute_onset_density(y: np.ndarray, sr: int, duration_sec: float) -> float:
    """Compute onset rate (onsets per second) across the track."""
    if duration_sec <= 0 or len(y) == 0:
        return 0.0
    onsets = librosa.onset.onset_detect(y=y, sr=sr, units="time")
    return float(len(onsets)) / float(duration_sec)


def choose_bar_cut_from_hook(
    bar_times: np.ndarray,
    hook_info: Dict[str, Any],
    duration_sec: float,
) -> Tuple[float, float, str]:
    """Choose a 16-to-32 bar IN/OUT window snapped to bar boundaries around the detected hook."""
    hook_start = float(hook_info.get("start", hook_info.get("hook_start_sec", 0.0)))
    hook_conf_str = str(hook_info.get("confidence", "medium"))
    end_limit = max(30.0, float(duration_sec) - MIN_END_MARGIN_SEC)

    if bar_times is None or len(bar_times) < 8:
        in_sec = max(0.0, min(hook_start - 4.0, end_limit - 60.0))
        out_sec = min(end_limit, in_sec + 80.0)
        conf = hook_conf_str if hook_conf_str in ("high", "medium", "low") else "medium"
        return round(in_sec, 1), round(out_sec, 1), conf

    bars_arr = np.asarray(bar_times, dtype=np.float64)
    hook_bar_idx = int(np.argmin(np.abs(bars_arr - hook_start)))

    in_bar_idx = max(0, hook_bar_idx - 4)
    if in_bar_idx == hook_bar_idx and hook_bar_idx > 0:
        in_bar_idx = hook_bar_idx - 1

    in_sec = float(bars_arr[in_bar_idx])

    chosen_out_idx = min(len(bars_arr) - 1, in_bar_idx + 24)
    for target_bars in (32, 28, 24, 20, 16):
        cand_idx = in_bar_idx + target_bars
        if cand_idx < len(bars_arr):
            cand_out = float(bars_arr[cand_idx])
            span = cand_out - in_sec
            if 50.0 <= span <= 110.0 and cand_out <= end_limit:
                chosen_out_idx = cand_idx
                break

    out_sec = float(bars_arr[chosen_out_idx])
    if out_sec > end_limit:
        valid_indices = np.where(bars_arr <= end_limit)[0]
        if len(valid_indices) > 0:
            chosen_out_idx = int(valid_indices[-1])
            out_sec = float(bars_arr[chosen_out_idx])
        else:
            out_sec = end_limit

    if out_sec - in_sec > 110.0:
        valid_indices = np.where(bars_arr <= in_sec + 110.0)[0]
        if len(valid_indices) > 0:
            chosen_out_idx = int(valid_indices[-1])
            out_sec = float(bars_arr[chosen_out_idx])
        else:
            out_sec = in_sec + 90.0

    if out_sec - in_sec < 45.0:
        out_sec = min(end_limit, in_sec + 80.0)
        if out_sec - in_sec < 45.0:
            in_sec = max(0.0, out_sec - 60.0)

    confidence = hook_conf_str if hook_conf_str in ("high", "medium", "low") else "medium"
    return round(in_sec, 1), round(out_sec, 1), confidence


def analyze_audio_file_for_library(
    audio_file: str,
    naux_features: Any,
    naux_structure: Any,
    compute_cuts: bool = False,
    cut_source_label: str = "local_file",
) -> Dict[str, Any]:
    """Analyze a WAV or local audio file for full-song waveform, BPM+confidence, loudness, and optional cuts."""
    loaded = naux_features.load_audio(Path(audio_file), sr=22050)
    if len(loaded) == 3:
        y, sr, actual_duration = loaded
    else:
        y, sr = loaded
        actual_duration = float(len(y)) / float(sr) if sr > 0 else 0.0

    bpm, bpm_raw, bpm_confidence, beat_times = compute_bpm_with_confidence(y, sr=sr)
    lufs, _ = naux_features.compute_loudness_and_gain(y, sr=sr)
    waveform = compute_waveform_envelope(y, n_points=WAVEFORM_POINTS)
    onset_dens = compute_onset_density(y, sr, actual_duration)

    result: Dict[str, Any] = {
        "bpm": bpm,
        "bpm_raw": bpm_raw,
        "bpm_confidence": bpm_confidence,
        "lufs": float(lufs),
        "onset_density": float(onset_dens),
        "waveform": waveform,
        "waveform_span": "full",
        "waveform_duration": round(float(actual_duration), 2),
    }

    if compute_cuts:
        _, bar_times = naux_features.compute_downbeats_and_bars(y, beat_times, sr=sr)
        hook_info = naux_structure.detect_hook_repetition(
            y=y,
            sr=sr,
            beat_times=beat_times,
            bar_times=bar_times,
            total_duration=actual_duration,
        )
        in_sec, out_sec, confidence = choose_bar_cut_from_hook(bar_times, hook_info, actual_duration)
        result["in"] = in_sec
        result["out"] = out_sec
        result["source"] = cut_source_label
        result["confidence"] = confidence

    return result


def rank_normalize_local_energy(conn: sqlite3.Connection) -> None:
    """Rank-normalize energy into 1..10 across all tracks with audio analysis (lufs + onset_density).

    Tracks without audio analysis keep their existing energy untouched.
    """
    rows = conn.execute(
        """
        SELECT video_id, lufs, onset_density
          FROM tracks
         WHERE COALESCE(playable, 1) = 1
           AND lufs IS NOT NULL
           AND onset_density IS NOT NULL
        """
    ).fetchall()

    if len(rows) < 2:
        return

    vids = [str(r["video_id"]) for r in rows]
    lufs_arr = np.array([float(r["lufs"]) for r in rows], dtype=np.float64)
    onset_arr = np.array([float(r["onset_density"]) for r in rows], dtype=np.float64)

    def _percentile_ranks(arr: np.ndarray) -> np.ndarray:
        order = np.argsort(arr)
        ranks = np.empty_like(order, dtype=np.float64)
        ranks[order] = np.linspace(0.0, 1.0, len(arr))
        return ranks

    combined = 0.55 * _percentile_ranks(lufs_arr) + 0.45 * _percentile_ranks(onset_arr)
    final_ranks = _percentile_ranks(combined)

    now = db.utc_now_iso()
    with conn:
        for vid, r_val in zip(vids, final_ranks):
            energy_score = int(np.clip(round(1.0 + r_val * 9.0), 1, 10))
            conn.execute(
                "UPDATE tracks SET energy = ?, updated_at = ? WHERE video_id = ?",
                (energy_score, now, vid),
            )


def make_default_cut(duration_sec: int) -> Dict[str, Any]:
    """Compute the deterministic fallback cut: in = 12% of duration, out = in + 80s (clamped to duration - 10s)."""
    dur = max(1, int(duration_sec))
    if dur <= 35:
        in_sec = 0.0
        out_sec = float(max(1, dur - 2))
    else:
        in_sec = round(dur * 0.12, 1)
        out_sec = round(min(in_sec + 80.0, float(dur - 10)), 1)
        if out_sec <= in_sec + 15.0:
            in_sec = max(0.0, round(dur * 0.1, 1))
            out_sec = max(in_sec + 10.0, float(dur - 5))

    return {
        "in": round(float(in_sec), 1),
        "out": round(float(out_sec), 1),
        "source": "default",
        "confidence": "low",
    }


def analyze_gemini_video_cut(
    client: Any,
    video_id: str,
    title: str,
    artist: str,
    duration_sec: int,
) -> Dict[str, Any]:
    """Ask Gemini to watch the YouTube video and pick the best 60-90s party hook window."""
    yt_url = f"https://www.youtube.com/watch?v={video_id}"
    end_limit = max(30, duration_sec - int(MIN_END_MARGIN_SEC))

    prompt = (
        f"Watch this music video for '{title}' by '{artist}' (total duration: {duration_sec}s).\n"
        f"Choose the single best 60 to 90 second party dance-floor window:\n"
        f"- Skip spoken intros, studio logos, slow dramatic build-ups, and skits.\n"
        f"- Set `in_sec` right before the first big chorus or beat drop.\n"
        f"- Set `out_sec` cleanly after the hook completes (60 to 90 seconds after `in_sec`, and <= {end_limit}s).\n"
        f"- Estimate `bpm` between 80 and 175.\n"
    )

    contents = [
        types.Content(
            role="user",
            parts=[
                types.Part.from_uri(file_uri=yt_url, mime_type="video/*"),
                types.Part.from_text(text=prompt),
            ],
        )
    ]
    config = types.GenerateContentConfig(
        response_mime_type="application/json",
        response_schema=GeminiVideoCutResponse,
        temperature=0.1,
    )

    resp = tag.call_gemini_with_backoff(
        client=client,
        model=tag.GEMINI_TEXT_MODEL,
        contents=contents,
        config=config,
    )
    parsed = json.loads(resp.text or "{}")
    in_raw = float(parsed.get("in_sec", 0.0))
    out_raw = float(parsed.get("out_sec", 0.0))

    in_sec = max(0.0, in_raw)
    out_sec = min(float(end_limit), out_raw)
    span = out_sec - in_sec
    if span < MIN_CUT_SPAN_SEC or span > MAX_CUT_SPAN_SEC or in_sec >= out_sec:
        raise ValueError(f"Gemini returned invalid cut window ({in_raw}s..{out_raw}s for {duration_sec}s track)")

    bpm_val = parsed.get("bpm")
    bpm_clean: Optional[float] = None
    if bpm_val is not None:
        try:
            b = float(bpm_val)
            while 0 < b < MIN_BPM:
                b *= 2.0
            while b > MAX_BPM:
                b /= 2.0
            if MIN_BPM <= b <= MAX_BPM:
                bpm_clean = round(b, 1)
        except (TypeError, ValueError):
            bpm_clean = None

    return {
        "in": round(in_sec, 1),
        "out": round(out_sec, 1),
        "source": "gemini",
        "confidence": "high",
        "bpm": bpm_clean,
    }


def is_bot_or_rate_limit_error(error_text: str) -> bool:
    """Return True if yt-dlp output indicates HTTP 429 or a YouTube bot/sign-in check."""
    lowered = error_text.lower()
    triggers = (
        "http error 429",
        "too many requests",
        "sign in to confirm",
        "confirm you’re not a bot",
        "confirm you're not a bot",
        "not a bot",
        "status code: 429",
    )
    return any(t in lowered for t in triggers)


def cleanup_audio_cache_files(video_id: str) -> None:
    """Remove any cached WAV or partial download artifacts for a video_id."""
    if not AUDIO_CACHE_DIR.exists():
        return
    for p in AUDIO_CACHE_DIR.glob(f"{video_id}.*"):
        try:
            p.unlink(missing_ok=True)
        except OSError:
            pass


def download_audio_wav_ytdlp(video_id: str, wav_path: Path) -> None:
    """Download best audio via yt-dlp and convert to mono 22050 Hz WAV with retries and timeout.

    Retries up to YTDLP_MAX_RETRIES times with exponential backoff unless the error is a
    429 / bot-check error (which is surfaced immediately to the consecutive counter).
    """
    AUDIO_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    yt_url = f"https://www.youtube.com/watch?v={video_id}"
    out_tmpl = str(AUDIO_CACHE_DIR / f"{video_id}.%(ext)s")

    cmd = [
        sys.executable,
        "-m",
        "yt_dlp",
        "--no-playlist",
        "--no-warnings",
        "--quiet",
        "-f",
        "bestaudio/best",
        "-x",
        "--audio-format",
        "wav",
        "--postprocessor-args",
        "ffmpeg:-ac 1 -ar 22050",
        "--socket-timeout",
        "30",
        "-o",
        out_tmpl,
        yt_url,
    ]

    last_err = ""
    for attempt in range(1, YTDLP_MAX_RETRIES + 1):
        cleanup_audio_cache_files(video_id)
        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=YTDLP_TIMEOUT_SEC,
                check=False,
            )
            if proc.returncode == 0 and wav_path.exists() and wav_path.stat().st_size > 1024:
                return

            stderr_text = (proc.stderr or "") + "\n" + (proc.stdout or "")
            last_err = stderr_text.strip() or f"yt-dlp exited with code {proc.returncode}"
        except subprocess.TimeoutExpired as exc:
            last_err = f"yt-dlp timed out after {YTDLP_TIMEOUT_SEC}s: {exc}"
        except Exception as exc:
            last_err = f"yt-dlp execution error: {exc}"

        if is_bot_or_rate_limit_error(last_err):
            raise RuntimeError(last_err)

        if attempt < YTDLP_MAX_RETRIES:
            backoff = (2 ** attempt) + random.uniform(0.5, 2.0)
            time.sleep(backoff)

    raise RuntimeError(f"Failed after {YTDLP_MAX_RETRIES} attempts: {last_err}")


def run_fetch_audio_stage(
    conn: sqlite3.Connection,
    limit: Optional[int] = None,
    video_id: Optional[str] = None,
    force: bool = False,
    keep_audio: bool = False,
    recut: bool = False,
    dry_run: bool = False,
    analyzer_path: str = DEFAULT_ANALYZER_PATH,
) -> Dict[str, int]:
    """Download audio via yt-dlp (or read local_file) and compute full waveform, BPM, and energy."""
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        print("winget install Gyan.FFmpeg")
        raise SystemExit(1)

    naux_features, naux_structure = import_naux_analyzer(analyzer_path)

    if video_id:
        candidates = db.get_tracks_for_fetch_audio(conn, video_id=video_id, force=True, limit=None)
    else:
        candidates = conn.execute(
            """
            SELECT * FROM tracks
             WHERE COALESCE(playable, 1) = 1
               AND (
                   local_file IS NULL
                   OR TRIM(local_file) = ''
                   OR waveform_json IS NULL
                   OR bpm IS NULL
               )
             ORDER BY COALESCE(energy, 5) DESC, video_id ASC
            """
        ).fetchall()

    if not candidates:
        if video_id:
            print(f"fetch-audio: track '{video_id}' not found in database.")
        else:
            print("fetch-audio: no tracks waiting.")
        return {"done": 0, "failed": 0, "skipped": 0}

    if dry_run:
        to_process = 0
        to_skip = 0
        for row in candidates:
            already_done = (
                row["audio_status"] == "done"
                and row["waveform_json"] is not None
                and row["bpm"] is not None
            )
            if already_done and not force:
                to_skip += 1
            else:
                to_process += 1
        if limit is not None and limit > 0:
            to_process = min(to_process, int(limit))
        print(
            f"[DRY-RUN] Would run fetch-audio on {to_process} track(s) "
            f"(skipped={to_skip}, force={force}, keep_audio={keep_audio}, recut={recut})."
        )
        return {"done": 0, "failed": 0, "skipped": to_skip}

    AUDIO_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    overrides = db.load_overrides()

    done_count = 0
    failed_count = 0
    skipped_count = 0
    processed_attempts = 0
    consecutive_bot_or_429 = 0
    performed_download = False

    total_bar = min(len(candidates), int(limit)) if (limit is not None and limit > 0) else len(candidates)
    pbar = tqdm(total=total_bar, desc="Fetching & analyzing audio", unit="track")

    for row in candidates:
        vid = str(row["video_id"])
        already_done = (
            row["audio_status"] == "done"
            and row["waveform_json"] is not None
            and row["bpm"] is not None
        )

        if already_done and not force:
            skipped_count += 1
            pbar.set_postfix(done=done_count, failed=failed_count, skipped=skipped_count)
            continue

        if limit is not None and limit > 0 and processed_attempts >= int(limit):
            break

        processed_attempts += 1
        local_file = row["local_file"]
        has_local_file = bool(local_file and Path(str(local_file)).exists())

        # Polite random sleep of 2 to 5 seconds between YouTube downloads
        if not has_local_file and performed_download:
            time.sleep(random.uniform(2.0, 5.0))

        wav_path = AUDIO_CACHE_DIR / f"{vid}.wav"
        target_audio_path: Optional[Path] = None

        try:
            if has_local_file:
                target_audio_path = Path(str(local_file))
            else:
                performed_download = True
                download_audio_wav_ytdlp(vid, wav_path)
                target_audio_path = wav_path
                consecutive_bot_or_429 = 0

            # Cuts rule: NEVER touch any cut whose source is 'manual' or whose confidence is 'high' already.
            # Only when --recut is passed, recompute IN/OUT with the local analyzer for tracks whose cut source is 'gemini' or 'default'.
            existing_cut_source = str(row["cut_source"] or "default")
            existing_cut_conf = str(row["cut_confidence"] or "low")
            ov = overrides.get(vid, {})
            has_manual_override = isinstance(ov, dict) and ("in" in ov or "cut" in ov)

            should_recut = (
                recut
                and not has_manual_override
                and existing_cut_source != "manual"
                and existing_cut_conf != "high"
                and existing_cut_source in ("gemini", "default", "")
            )

            analysis = analyze_audio_file_for_library(
                str(target_audio_path),
                naux_features=naux_features,
                naux_structure=naux_structure,
                compute_cuts=should_recut,
                cut_source_label="local_file",
            )

            now = db.utc_now_iso()
            with conn:
                if should_recut and "in" in analysis and "out" in analysis:
                    conn.execute(
                        """
                        UPDATE tracks
                           SET waveform_json = ?,
                               waveform_span = ?,
                               waveform_duration = ?,
                               bpm = ?,
                               bpm_raw = ?,
                               bpm_confidence = ?,
                               lufs = ?,
                               onset_density = ?,
                               cut_in = ?,
                               cut_out = ?,
                               cut_source = ?,
                               cut_confidence = ?,
                               cuts_status = 'done',
                               audio_status = 'done',
                               audio_error = NULL,
                               analyzed_at = ?,
                               updated_at = ?
                         WHERE video_id = ?
                        """,
                        (
                            json.dumps(analysis["waveform"]),
                            analysis["waveform_span"],
                            analysis["waveform_duration"],
                            analysis["bpm"],
                            analysis["bpm_raw"],
                            analysis["bpm_confidence"],
                            analysis["lufs"],
                            analysis["onset_density"],
                            analysis["in"],
                            analysis["out"],
                            analysis["source"],
                            analysis["confidence"],
                            now,
                            now,
                            vid,
                        ),
                    )
                    db.remove_review_by_prefix(conn, vid, "Default cut")
                else:
                    conn.execute(
                        """
                        UPDATE tracks
                           SET waveform_json = ?,
                               waveform_span = ?,
                               waveform_duration = ?,
                               bpm = ?,
                               bpm_raw = ?,
                               bpm_confidence = ?,
                               lufs = ?,
                               onset_density = ?,
                               audio_status = 'done',
                               audio_error = NULL,
                               analyzed_at = ?,
                               updated_at = ?
                         WHERE video_id = ?
                        """,
                        (
                            json.dumps(analysis["waveform"]),
                            analysis["waveform_span"],
                            analysis["waveform_duration"],
                            analysis["bpm"],
                            analysis["bpm_raw"],
                            analysis["bpm_confidence"],
                            analysis["lufs"],
                            analysis["onset_density"],
                            now,
                            now,
                            vid,
                        ),
                    )
            done_count += 1

        except Exception as exc:
            err_msg = str(exc).strip()[:500]
            db.log_error(f"fetch-audio failed for {vid}", exc)
            now = db.utc_now_iso()
            with conn:
                conn.execute(
                    """
                    UPDATE tracks
                       SET audio_status = 'failed',
                           audio_error = ?,
                           updated_at = ?
                     WHERE video_id = ?
                    """,
                    (err_msg, now, vid),
                )
            failed_count += 1

            if is_bot_or_rate_limit_error(err_msg):
                consecutive_bot_or_429 += 1
                if consecutive_bot_or_429 >= MAX_CONSECUTIVE_BOT_OR_429:
                    pbar.update(1)
                    pbar.set_postfix(done=done_count, failed=failed_count, skipped=skipped_count)
                    pbar.close()
                    print(
                        f"\nStopped cleanly: yt-dlp encountered HTTP 429 or a YouTube sign-in/bot check "
                        f"{MAX_CONSECUTIVE_BOT_OR_429} times in a row.\n"
                        f"Progress has been saved in data\\tamasha.db (done={done_count}, failed={failed_count}, skipped={skipped_count}).\n"
                        f"Wait a few minutes (or switch networks) and resume where you left off with:\n"
                        f"  .\\.venv\\Scripts\\python.exe tamasha.py fetch-audio"
                    )
                    if done_count > 0:
                        rank_normalize_local_energy(conn)
                    return {"done": done_count, "failed": failed_count, "skipped": skipped_count}
            else:
                consecutive_bot_or_429 = 0

        finally:
            if not keep_audio and not has_local_file:
                cleanup_audio_cache_files(vid)

        pbar.update(1)
        pbar.set_postfix(done=done_count, failed=failed_count, skipped=skipped_count)

    pbar.close()

    # Recompute rank-normalized 1..10 energy across all tracks with audio analysis
    rank_normalize_local_energy(conn)

    print(f"fetch-audio complete: done={done_count}, failed={failed_count}, skipped={skipped_count}.")
    return {"done": done_count, "failed": failed_count, "skipped": skipped_count}


def run_cuts_stage(
    conn: sqlite3.Connection,
    limit: Optional[int] = None,
    force: bool = False,
    dry_run: bool = False,
    video_budget_hours: float = quota.DEFAULT_VIDEO_BUDGET_HOURS,
    analyzer_path: str = DEFAULT_ANALYZER_PATH,
    fast: bool = False,
) -> int:
    """Compute IN/OUT cuts for all waiting playable tracks across the four priority tiers."""
    overrides = db.load_overrides()
    tracks = db.get_tracks_for_stage(conn, "cuts_status", force=force, limit=limit)
    if not tracks:
        print("Cuts: no tracks waiting.")
        return 0

    if dry_run:
        local_cnt = sum(1 for r in tracks if r["local_file"] and Path(str(r["local_file"])).exists())
        manual_cnt = sum(1 for r in tracks if str(r["video_id"]) in overrides)
        rem_cnt = len(tracks) - local_cnt - manual_cnt
        mode_desc = "fast default cuts only" if fast else f"video_budget_hours={video_budget_hours}"
        print(
            f"[DRY-RUN] Would compute cuts for {len(tracks)} track(s): "
            f"{manual_cnt} manual override(s), {local_cnt} local file(s), "
            f"{rem_cnt} remote track(s) ({mode_desc})."
        )
        return len(tracks)

    naux_features = None
    naux_structure = None
    gemini_client = None
    budget_exhausted_printed = False
    processed = 0

    for row in tqdm(tracks, desc="Computing cuts", unit="song"):
        vid = str(row["video_id"])
        duration_sec = int(row["duration_sec"] or 0)
        title = str(row["clean_title"] or row["title_raw"] or vid)
        artist = str(row["artist"] or row["channel"] or "Unknown")
        local_file = row["local_file"]
        now = db.utc_now_iso()

        # Tier 1: Manual overrides from overrides.json
        ov = overrides.get(vid, {})
        if isinstance(ov, dict):
            ov_cut = ov.get("cut") if isinstance(ov.get("cut"), dict) else ov
            if "in" in ov_cut and "out" in ov_cut:
                try:
                    in_sec = round(float(ov_cut["in"]), 1)
                    out_sec = round(float(ov_cut["out"]), 1)
                    with conn:
                        conn.execute(
                            """
                            UPDATE tracks
                               SET cut_in = ?,
                                   cut_out = ?,
                                   cut_source = 'manual',
                                   cut_confidence = 'high',
                                   cuts_status = 'done',
                                   updated_at = ?
                             WHERE video_id = ?
                            """,
                            (in_sec, out_sec, now, vid),
                        )
                    db.remove_review_by_prefix(conn, vid, "Default cut")
                    processed += 1
                    continue
                except Exception as exc:
                    db.log_error(f"Invalid manual override in overrides.json for {vid}", exc)

        # Tier 2: Local audio file via ../naux-analyzer
        if local_file and Path(str(local_file)).exists():
            try:
                if naux_features is None or naux_structure is None:
                    naux_features, naux_structure = import_naux_analyzer(analyzer_path)
                res = analyze_audio_file_for_library(
                    str(local_file),
                    naux_features=naux_features,
                    naux_structure=naux_structure,
                    compute_cuts=True,
                    cut_source_label="local_file",
                )
                with conn:
                    conn.execute(
                        """
                        UPDATE tracks
                           SET cut_in = ?,
                               cut_out = ?,
                               cut_source = ?,
                               cut_confidence = ?,
                               bpm = ?,
                               bpm_raw = ?,
                               bpm_confidence = ?,
                               lufs = ?,
                               onset_density = ?,
                               waveform_json = ?,
                               waveform_span = ?,
                               waveform_duration = ?,
                               cuts_status = 'done',
                               audio_status = 'done',
                               audio_error = NULL,
                               analyzed_at = ?,
                               updated_at = ?
                         WHERE video_id = ?
                        """,
                        (
                            res["in"],
                            res["out"],
                            res["source"],
                            res["confidence"],
                            res["bpm"],
                            res["bpm_raw"],
                            res["bpm_confidence"],
                            res["lufs"],
                            res["onset_density"],
                            json.dumps(res["waveform"]),
                            res["waveform_span"],
                            res["waveform_duration"],
                            now,
                            now,
                            vid,
                        ),
                    )
                db.remove_review_by_prefix(conn, vid, "Default cut")
                processed += 1
                continue
            except Exception as exc:
                db.log_error(f"Local audio analysis failed for {local_file}, falling back", exc)

        # Tier 3: Gemini 2.5 Flash YouTube video analysis (for energy >= 7 within daily video budget)
        energy = int(row["energy"] or 5)
        if not fast and energy >= 7:
            if quota.can_spend_video_seconds(conn, duration_sec, video_budget_hours=video_budget_hours):
                try:
                    if gemini_client is None:
                        gemini_client = tag.get_gemini_client()
                    quota.record_gemini_video_call(conn, duration_sec)
                    gem_res = analyze_gemini_video_cut(
                        gemini_client,
                        video_id=vid,
                        title=title,
                        artist=artist,
                        duration_sec=duration_sec,
                    )
                    with conn:
                        conn.execute(
                            """
                            UPDATE tracks
                               SET cut_in = ?,
                                   cut_out = ?,
                                   cut_source = ?,
                                   cut_confidence = ?,
                                   bpm = COALESCE(bpm, ?),
                                   cuts_status = 'done',
                                   updated_at = ?
                             WHERE video_id = ?
                            """,
                            (
                                gem_res["in"],
                                gem_res["out"],
                                gem_res["source"],
                                gem_res["confidence"],
                                gem_res["bpm"],
                                now,
                                vid,
                            ),
                        )
                    db.remove_review_by_prefix(conn, vid, "Default cut")
                    processed += 1
                    continue
                except Exception as exc:
                    db.log_error(f"Gemini video cut failed for {vid}, falling back to default cut", exc)
            else:
                if not budget_exhausted_printed:
                    print(
                        f"Gemini video budget ({video_budget_hours}h) reached for today; "
                        f"assigning default cuts to remaining songs."
                    )
                    budget_exhausted_printed = True

        # Tier 4: Default deterministic cut (confidence = "low", added to needs_review.csv)
        def_cut = make_default_cut(duration_sec)
        with conn:
            conn.execute(
                """
                UPDATE tracks
                   SET cut_in = ?,
                       cut_out = ?,
                       cut_source = ?,
                       cut_confidence = ?,
                       cuts_status = 'done',
                       updated_at = ?
                 WHERE video_id = ?
                """,
                (
                    def_cut["in"],
                    def_cut["out"],
                    def_cut["source"],
                    def_cut["confidence"],
                    now,
                    vid,
                ),
            )
        db.add_review_item(
            conn,
            video_id=vid,
            reason=f"Default cut ({def_cut['in']}s..{def_cut['out']}s) — needs manual verification",
            title=title,
            candidates=f"https://www.youtube.com/watch?v={vid}",
        )
        processed += 1

    rank_normalize_local_energy(conn)
    return processed
