"""
Verifies every generated audio file in public/transitions/ against strict
signal-processing invariants without requiring human ears. Exits non-zero if
any check fails.
"""

import json
import math
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

SAMPLE_RATE = 44100
TRANSITIONS_DIR = Path(__file__).resolve().parent.parent / "public" / "transitions"
MANIFEST_PATH = TRANSITIONS_DIR / "manifest.json"


def linear_to_db(val: float) -> float:
    if val <= 1e-12:
        return -120.0
    return 20.0 * math.log10(val)


def check_loop_seam(data: np.ndarray, is_loop: bool) -> tuple[float, float, bool]:
    jump = float(abs(data[-1] - data[0]))
    if not is_loop:
        return jump, 1.0, jump < 0.02

    win = int(round(0.005 * SAMPLE_RATE))  # 5 ms window
    seam_slice = np.concatenate([data[-win:], data[:win]])
    seam_rms = float(np.sqrt(np.mean(seam_slice ** 2)))
    overall_rms = float(np.sqrt(np.mean(data ** 2)))
    ratio = seam_rms / max(1e-6, overall_rms)
    # Check jump < 0.02 and no extreme energy spike at the seam
    ok = (jump < 0.02) and (ratio < 3.5)
    return jump, ratio, ok


def main() -> int:
    if not MANIFEST_PATH.exists():
        print(f"ERROR: {MANIFEST_PATH} not found.")
        return 1

    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    rows = []
    all_passed = True

    for loop_info in manifest["loops"]:
        rel = loop_info["file"].lstrip("/")
        fpath = TRANSITIONS_DIR.parent / rel
        data, sr = sf.read(str(fpath), dtype="float64")
        bpm = loop_info["bpm"]
        bars = loop_info["bars"]
        lmode = loop_info["loopMode"]

        expected_samples = int(round(bars * 240.0 / bpm * SAMPLE_RATE))
        actual_samples = len(data)
        len_ok = (sr == SAMPLE_RATE) and (actual_samples == expected_samples)

        peak = float(np.max(np.abs(data)))
        peak_db = linear_to_db(peak)
        no_clip = peak <= 1.0
        peak_ok = -1.5 <= peak_db <= -0.5

        dc_offset = float(abs(np.mean(data)))
        dc_ok = dc_offset < 0.01

        jump, spike_ratio, seam_ok = check_loop_seam(data, lmode == "loop")

        passed = len_ok and no_clip and peak_ok and dc_ok and seam_ok
        if not passed:
            all_passed = False

        rows.append(
            {
                "file": Path(rel).name,
                "kind": f"loop ({lmode})",
                "samples": f"{actual_samples}/{expected_samples}",
                "dur_s": f"{actual_samples / sr:.2f}s",
                "peak_db": f"{peak_db:.2f} dB",
                "dc": f"{dc_offset:.5f}",
                "seam_jump": f"{jump:.5f}",
                "seam_ratio": f"{spike_ratio:.2f}x",
                "status": "PASS" if passed else "FAIL",
            }
        )

    for voice_info in manifest["voices"]:
        rel = voice_info["file"].lstrip("/")
        fpath = TRANSITIONS_DIR.parent / rel
        data, sr = sf.read(str(fpath), dtype="float64")
        actual_samples = len(data)
        dur_sec = actual_samples / sr
        len_ok = (sr == SAMPLE_RATE) and (0.5 <= dur_sec <= 6.0)

        peak = float(np.max(np.abs(data)))
        peak_db = linear_to_db(peak)
        no_clip = peak <= 1.0
        peak_ok = -4.0 <= peak_db <= -2.0

        dc_offset = float(abs(np.mean(data)))
        dc_ok = dc_offset < 0.01

        jump = float(abs(data[-1] - data[0]))
        seam_ok = jump < 0.02

        passed = len_ok and no_clip and peak_ok and dc_ok and seam_ok
        if not passed:
            all_passed = False

        rows.append(
            {
                "file": Path(rel).name,
                "kind": f"voice ({voice_info['lang']})",
                "samples": f"{actual_samples}",
                "dur_s": f"{dur_sec:.2f}s",
                "peak_db": f"{peak_db:.2f} dB",
                "dc": f"{dc_offset:.5f}",
                "seam_jump": f"{jump:.5f}",
                "seam_ratio": "n/a",
                "status": "PASS" if passed else "FAIL",
            }
        )

    header = f"{'File':<22} | {'Kind':<13} | {'Samples':<15} | {'Dur':<7} | {'Peak':<9} | {'DC':<8} | {'SeamJump':<8} | {'SeamRMS':<7} | {'Status'}"
    print(header)
    print("-" * len(header))
    for r in rows:
        print(
            f"{r['file']:<22} | {r['kind']:<13} | {r['samples']:<15} | {r['dur_s']:<7} | {r['peak_db']:<9} | {r['dc']:<8} | {r['seam_jump']:<8} | {r['seam_ratio']:<7} | {r['status']}"
        )

    total_bytes = sum(
        p.stat().st_size for p in TRANSITIONS_DIR.rglob("*") if p.is_file()
    )
    total_mb = total_bytes / (1024 * 1024)
    print(f"\nTotal public/transitions size: {total_mb:.2f} MB (limit: 15.00 MB)")
    if total_mb >= 15.0:
        print("FAIL: Total size exceeds 15 MB limit.")
        return 1

    if not all_passed:
        print("FAIL: One or more audio verification checks failed.")
        return 1

    print("ALL AUDIO VERIFICATION CHECKS PASSED.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
