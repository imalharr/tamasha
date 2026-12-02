"""Export out/library.json (v2), out/report.md, out/needs_review.csv, out/index.html, validate & preview."""

from __future__ import annotations

import csv
import json
import sqlite3
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np

import db
import quota
import tag

OUT_DIR: Path = Path("out")
LIBRARY_JSON_PATH: Path = OUT_DIR / "library.json"
REPORT_MD_PATH: Path = OUT_DIR / "report.md"
NEEDS_REVIEW_CSV_PATH: Path = OUT_DIR / "needs_review.csv"
WEB_INDEX_PATH: Path = OUT_DIR / "index.html"

LIBRARY_VERSION: int = 2
WAVEFORM_EXPECTED_LEN: int = 600


def ensure_out_dir() -> None:
    """Create the out/ directory if it does not exist."""
    OUT_DIR.mkdir(parents=True, exist_ok=True)


def safe_load_json_list(raw: Optional[str]) -> List[Any]:
    """Parse a JSON list string safely, returning an empty list on failure."""
    if not raw:
        return []
    try:
        val = json.loads(raw)
        if isinstance(val, list):
            return val
    except Exception:
        pass
    return []


def validate_waveform_array(waveform: Any, video_id: str = "") -> Optional[List[float]]:
    """Validate that waveform is None or an array of exactly 600 numbers between 0 and 1."""
    if waveform is None:
        return None
    if not isinstance(waveform, list) or len(waveform) != WAVEFORM_EXPECTED_LEN:
        length_desc = len(waveform) if isinstance(waveform, list) else type(waveform).__name__
        raise ValueError(
            f"Track '{video_id}' has invalid waveform: expected null or list of {WAVEFORM_EXPECTED_LEN} numbers, got {length_desc}"
        )
    cleaned: List[float] = []
    for idx, x in enumerate(waveform):
        if not isinstance(x, (int, float)) or isinstance(x, bool):
            raise ValueError(f"Track '{video_id}' waveform[{idx}] is not a number: {x!r}")
        fx = float(x)
        if fx < 0.0 or fx > 1.0:
            raise ValueError(f"Track '{video_id}' waveform[{idx}]={fx} is outside [0.0, 1.0]")
        cleaned.append(round(fx, 4))
    return cleaned


def apply_track_overrides(track_dict: Dict[str, Any], override: Dict[str, Any]) -> Dict[str, Any]:
    """Merge manual overrides from overrides.json into a track export object."""
    if not isinstance(override, dict):
        return track_dict

    for scalar_key in (
        "title",
        "artist",
        "language",
        "kind",
        "energy",
        "bpm",
        "bpm_confidence",
        "waveform_span",
        "waveform_duration",
    ):
        if scalar_key in override and override[scalar_key] is not None:
            track_dict[scalar_key] = override[scalar_key]

    if isinstance(override.get("vibes"), list):
        track_dict["vibes"] = override["vibes"]

    ov_cut = override.get("cut") if isinstance(override.get("cut"), dict) else override
    if isinstance(ov_cut, dict) and "in" in ov_cut and "out" in ov_cut:
        track_dict["cut"] = {
            "in": round(float(ov_cut["in"]), 1),
            "out": round(float(ov_cut["out"]), 1),
            "source": "manual",
            "confidence": "high",
        }

    return track_dict


def build_library_payload(conn: sqlite3.Connection) -> Dict[str, Any]:
    """Construct the complete library.json (version 2) payload for all playable tracks.

    Strictly omits local file paths, internal DB status fields, and any API keys.
    Validates that every waveform is null or an array of 600 floats in [0, 1].
    """
    taxonomy = tag.load_taxonomy()
    overrides = db.load_overrides()
    rows = conn.execute(
        """
        SELECT *
          FROM tracks
         WHERE COALESCE(playable, 1) = 1
         ORDER BY video_id ASC
        """
    ).fetchall()

    tracks_out: List[Dict[str, Any]] = []
    for r in rows:
        vid = str(r["video_id"])
        dur = int(r["duration_sec"] or 0)

        cut_in = float(r["cut_in"]) if r["cut_in"] is not None else round(dur * 0.12, 1)
        cut_out = (
            float(r["cut_out"])
            if r["cut_out"] is not None
            else round(min(cut_in + 80.0, max(cut_in + 15.0, float(dur - 10))), 1)
        )
        cut_source = str(r["cut_source"] or "default")
        cut_confidence = str(r["cut_confidence"] or "low")

        waveform: Optional[List[float]] = None
        if r["waveform_json"]:
            raw_wf = safe_load_json_list(r["waveform_json"])
            if len(raw_wf) == WAVEFORM_EXPECTED_LEN:
                waveform = validate_waveform_array(raw_wf, video_id=vid)

        wf_span: Optional[str] = None
        wf_duration: Optional[float] = None
        if waveform is not None:
            wf_span = str(r["waveform_span"] or "full")
            if r["waveform_duration"] is not None:
                wf_duration = round(float(r["waveform_duration"]), 2)
            else:
                wf_duration = round(float(dur), 2)

        bpm_val: Optional[float] = round(float(r["bpm"]), 1) if r["bpm"] is not None else None
        bpm_conf: Optional[str] = str(r["bpm_confidence"]) if (bpm_val is not None and r["bpm_confidence"]) else None

        item: Dict[str, Any] = {
            "id": vid,
            "title": str(r["clean_title"] or r["title_raw"] or vid),
            "artist": str(r["artist"] or r["channel"] or "Unknown"),
            "channel": str(r["channel"] or ""),
            "duration": dur,
            "language": str(r["language"] or "Hindi"),
            "kind": str(r["kind"] or "dance"),
            "energy": int(r["energy"]) if r["energy"] is not None else 7,
            "bpm": bpm_val,
            "bpm_confidence": bpm_conf,
            "vibes": safe_load_json_list(r["vibes_json"]) or ["dance"],
            "cut": {
                "in": round(cut_in, 1),
                "out": round(cut_out, 1),
                "source": cut_source,
                "confidence": cut_confidence,
            },
            "playable": True,
            "playable_reason": r["playable_reason"],
            "waveform": waveform,
            "waveform_span": wf_span,
            "waveform_duration": wf_duration,
        }

        if vid in overrides:
            item = apply_track_overrides(item, overrides[vid])

        # Final validation on waveform before export
        item["waveform"] = validate_waveform_array(item.get("waveform"), video_id=vid)
        if item["waveform"] is None:
            item["waveform_span"] = None
            item["waveform_duration"] = None
        else:
            item["waveform_span"] = item.get("waveform_span") or "full"
            if item.get("waveform_duration") is None:
                item["waveform_duration"] = round(float(dur), 2)

        tracks_out.append(item)

    return {
        "version": LIBRARY_VERSION,
        "generated_at": db.utc_now_iso(),
        "taxonomy": taxonomy,
        "tracks": tracks_out,
    }


def write_needs_review_csv(conn: sqlite3.Connection, csv_path: Path = NEEDS_REVIEW_CSV_PATH) -> int:
    """Write out/needs_review.csv with columns video_id,title,reason,candidates."""
    ensure_out_dir()
    reviews = db.get_all_reviews(conn)

    with csv_path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["video_id", "title", "reason", "candidates"])
        for r in reviews:
            writer.writerow(
                [
                    r["video_id"],
                    r["title"] or "",
                    r["reason"] or "",
                    r["candidates"] or "",
                ]
            )

    return len(reviews)


def write_report_md(
    conn: sqlite3.Connection,
    library_payload: Dict[str, Any],
    review_count: int,
    report_path: Path = REPORT_MD_PATH,
) -> None:
    """Write a comprehensive human-readable summary to out/report.md."""
    ensure_out_dir()
    counts = db.get_stage_counts(conn)
    usage = quota.get_today_summary(conn)
    tracks = library_payload.get("tracks", [])

    lang_counter: Counter[str] = Counter()
    kind_counter: Counter[str] = Counter()
    vibe_counter: Counter[str] = Counter()
    cut_source_counter: Counter[str] = Counter()
    cut_conf_counter: Counter[str] = Counter()
    energy_counter: Counter[int] = Counter()
    bpm_conf_counter: Counter[str] = Counter()
    waveform_count = 0
    bpm_count = 0

    for t in tracks:
        lang = str(t.get("language") or "Other")
        knd = str(t.get("kind") or "general")
        lang_counter[lang] += 1
        kind_counter[f"{lang} / {knd}"] += 1
        energy_counter[int(t.get("energy") or 0)] += 1
        for v in t.get("vibes", []):
            vibe_counter[str(v)] += 1
        cut_obj = t.get("cut") or {}
        cut_source_counter[str(cut_obj.get("source") or "unknown")] += 1
        cut_conf_counter[str(cut_obj.get("confidence") or "unknown")] += 1
        if t.get("waveform") is not None:
            waveform_count += 1
        if t.get("bpm") is not None:
            bpm_count += 1
            bpm_conf_counter[str(t.get("bpm_confidence") or "unknown")] += 1

    unplayable_rows = conn.execute(
        """
        SELECT video_id, COALESCE(clean_title, title_raw, video_id) AS title,
               COALESCE(playable_reason, 'unknown') AS reason
          FROM tracks
         WHERE COALESCE(playable, 1) = 0
         ORDER BY video_id
        """
    ).fetchall()

    yt_units = int(usage.get(quota.KIND_YOUTUBE_UNITS, 0))
    yt_searches = int(usage.get(quota.KIND_YOUTUBE_SEARCHES, 0))
    gem_tags = int(usage.get(quota.KIND_GEMINI_TAG_CALLS, 0))
    gem_vid_sec = float(usage.get(quota.KIND_GEMINI_VIDEO_SEC, 0.0))

    lines: List[str] = [
        "# Tamasha Library Build Report",
        "",
        f"Generated at: `{library_payload.get('generated_at')}`",
        f"Schema version: `{library_payload.get('version')}`",
        "",
        "## Overview",
        "",
        "| Metric | Count |",
        "|---|---|",
        f"| Total tracks in DB | {counts['total']} |",
        f"| Playable tracks exported | {len(tracks)} |",
        f"| Tracks with 600-pt waveform | {waveform_count} |",
        f"| Tracks with BPM | {bpm_count} (low confidence: {bpm_conf_counter.get('low', 0)}) |",
        f"| Unplayable / skipped tracks | {counts['unplayable']} |",
        f"| Items in `needs_review.csv` | {review_count} |",
        f"| Unresolved queue pending | {counts['unresolved']['pending']} |",
        "",
        "## Stage Progress",
        "",
        "| Stage | Done | Waiting | Failed |",
        "|---|---|---|---|",
        f"| Enrich | {counts['enrich']['done']} | {counts['enrich']['pending']} | {counts['enrich']['failed']} |",
        f"| Tag | {counts['tag']['done']} | {counts['tag']['pending']} | {counts['tag']['failed']} |",
        f"| Cuts | {counts['cuts']['done']} | {counts['cuts']['pending']} | {counts['cuts']['failed']} |",
        f"| Audio (`fetch-audio`) | {counts['audio']['done']} | {counts['audio']['pending']} | {counts['audio']['failed']} |",
        "",
        "## Counts by Language",
        "",
        "| Language | Playable Songs |",
        "|---|---|",
    ]
    for lang, cnt in lang_counter.most_common():
        lines.append(f"| {lang} | {cnt} |")

    lines.extend(["", "## Counts by Language & Kind", "", "| Language / Kind | Playable Songs |", "|---|---|"])
    for lk, cnt in kind_counter.most_common():
        lines.append(f"| {lk} | {cnt} |")

    lines.extend(["", "## Counts by Vibe", "", "| Vibe | Playable Songs |", "|---|---|"])
    for vb, cnt in vibe_counter.most_common():
        lines.append(f"| {vb} | {cnt} |")

    lines.extend(["", "## Energy Histogram (Playable Tracks)", "", "| Energy | Count | Bar |", "|---|---|---|"])
    for lvl in range(1, 11):
        cnt = energy_counter.get(lvl, 0)
        bar = "█" * min(40, cnt)
        lines.append(f"| {lvl} | {cnt} | {bar} |")

    lines.extend(["", "## Cut Source & Confidence Breakdown", "", "| Cut Source | Count |", "|---|---|"])
    for src, cnt in cut_source_counter.most_common():
        lines.append(f"| {src} | {cnt} |")

    lines.extend(["", "| Cut Confidence | Count |", "|---|---|"])
    for conf, cnt in cut_conf_counter.most_common():
        lines.append(f"| {conf} | {cnt} |")

    lines.extend(["", f"## Unplayable Tracks ({len(unplayable_rows)})", ""])
    if unplayable_rows:
        lines.extend(["| Video ID | Title | Reason |", "|---|---|---|"])
        for r in unplayable_rows:
            lines.append(f"| `{r['video_id']}` | {r['title']} | {r['reason']} |")
    else:
        lines.append("_No unplayable tracks recorded._")

    lines.extend(
        [
            "",
            f"## Today's Quota Usage ({quota.today_str()})",
            "",
            f"- **YouTube API units**: {yt_units} / {quota.YOUTUBE_DAILY_QUOTA_UNITS}",
            f"- **YouTube `search.list` calls**: {yt_searches}",
            f"- **Gemini text tag batch calls**: {gem_tags}",
            f"- **Gemini video analysis**: {gem_vid_sec / 3600.0:.2f} hours ({int(gem_vid_sec)}s)",
            "",
        ]
    )
    report_path.write_text("\n".join(lines), encoding="utf-8")


def write_web_prototype(library_payload: Dict[str, Any], html_path: Path = WEB_INDEX_PATH) -> None:
    """Write a standalone, working Party DJ mixing desk web app (out/index.html) preloaded with library_payload."""
    ensure_out_dir()
    lib_json_inline = json.dumps(library_payload, ensure_ascii=False)

    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>TAMASHA — Party DJ Mixing Desk</title>
<style>
  :root {{
    --bg: #0E0E11;
    --surface: #17171C;
    --surface-raised: #1F1F26;
    --border: rgba(255, 255, 255, 0.08);
    --border-strong: rgba(255, 255, 255, 0.16);
    --text: #F4F4F6;
    --text-muted: #9898A6;
    --text-dim: #636370;
    --amber: #FF9F1C;
    --amber-soft: rgba(255, 159, 28, 0.16);
    --cyan: #2EC4B6;
    --cyan-soft: rgba(46, 196, 182, 0.16);
  }}
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  body {{
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    min-height: 100vh;
    padding: 16px 20px;
  }}
  .topbar {{
    display: flex; align-items: center; justify-content: space-between;
    padding-bottom: 14px; border-bottom: 1px solid var(--border); margin-bottom: 16px;
    flex-wrap: wrap; gap: 12px;
  }}
  .brand {{ display: flex; align-items: center; gap: 12px; }}
  .brand-mark {{
    width: 11px; height: 11px; border-radius: 50%;
    background: var(--amber); box-shadow: 0 0 12px var(--amber);
  }}
  .brand-title {{ font-weight: 700; font-size: 16px; letter-spacing: 0.06em; }}
  .brand-sub {{ font-size: 12px; color: var(--text-muted); }}
  .transport-bar {{ display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }}
  .btn {{
    height: 36px; padding: 0 14px; border-radius: 8px;
    border: 1px solid var(--border-strong); background: var(--surface-raised);
    color: var(--text); font-size: 13px; font-weight: 600; cursor: pointer;
    display: inline-flex; align-items: center; gap: 6px;
  }}
  .btn:hover {{ background: #292933; }}
  .btn-primary {{ background: var(--amber); color: #121216; border-color: var(--amber); }}
  .pill {{
    font-size: 11px; padding: 3px 9px; border-radius: 999px;
    background: var(--surface-raised); border: 1px solid var(--border); color: var(--text-muted);
    cursor: pointer;
  }}
  .pill.active {{ background: var(--amber-soft); color: var(--amber); border-color: rgba(255,159,28,0.4); }}
  .decks-grid {{
    display: grid; grid-template-columns: 1fr 220px 1fr; gap: 14px; align-items: stretch;
    margin-bottom: 18px;
  }}
  @media (max-width: 1024px) {{ .decks-grid {{ grid-template-columns: 1fr; }} }}
  .deck {{
    background: var(--surface); border: 1px solid var(--border);
    border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 10px;
  }}
  .deck.deck-a {{ border-top: 3px solid var(--amber); }}
  .deck.deck-b {{ border-top: 3px solid var(--cyan); }}
  .deck-header {{ display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }}
  .deck-badge {{
    font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 5px;
    letter-spacing: 0.06em; text-transform: uppercase;
  }}
  .deck-a .deck-badge {{ background: var(--amber-soft); color: var(--amber); }}
  .deck-b .deck-badge {{ background: var(--cyan-soft); color: var(--cyan); }}
  .track-title {{ font-size: 17px; font-weight: 700; line-height: 1.25; margin-top: 4px; }}
  .track-artist {{ font-size: 13px; color: var(--text-muted); }}
  .meta-row {{ display: flex; gap: 8px; flex-wrap: wrap; align-items: center; font-size: 12px; color: var(--text-muted); }}
  .meta-chip {{
    background: var(--surface-raised); padding: 2px 8px; border-radius: 4px;
    border: 1px solid var(--border); font-family: monospace; font-size: 11px;
  }}
  .player-box {{ display: grid; grid-template-columns: 200px 1fr; gap: 12px; align-items: center; }}
  .yt-frame-wrap {{
    width: 200px; height: 112px; background: #000; border-radius: 8px;
    overflow: hidden; border: 1px solid var(--border); position: relative;
  }}
  .cut-box {{
    background: var(--surface-raised); border: 1px solid var(--border);
    border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px;
  }}
  .progress-wrap {{
    height: 36px; background: #101014; border-radius: 6px; position: relative;
    overflow: hidden; border: 1px solid var(--border); cursor: pointer;
  }}
  .waveform-svg {{
    position: absolute; top: 0; left: 0; width: 100%; height: 100%; pointer-events: none;
  }}
  .cut-region {{
    position: absolute; top: 0; bottom: 0; background: rgba(255, 159, 28, 0.20);
    border-left: 2px solid var(--amber); border-right: 2px solid var(--amber);
    pointer-events: none;
  }}
  .deck-b .cut-region {{
    background: rgba(46, 196, 182, 0.20);
    border-left-color: var(--cyan); border-right-color: var(--cyan);
  }}
  .playhead {{
    position: absolute; top: 0; bottom: 0; width: 2px; background: #fff;
    box-shadow: 0 0 6px #fff; pointer-events: none;
  }}
  .cut-controls {{ display: flex; justify-content: space-between; align-items: center; font-size: 12px; flex-wrap: wrap; gap: 6px; }}
  .cut-input {{
    width: 62px; background: var(--bg); color: var(--text); border: 1px solid var(--border-strong);
    border-radius: 4px; padding: 3px 6px; font-family: monospace; font-size: 12px;
  }}
  .mixer-col {{
    background: var(--surface); border: 1px solid var(--border); border-radius: 12px;
    padding: 14px; display: flex; flex-direction: column; justify-content: space-between;
    align-items: center; gap: 12px; text-align: center;
  }}
  .crossfader-wrap {{ width: 100%; display: flex; flex-direction: column; gap: 6px; }}
  .crossfader {{ width: 100%; accent-color: var(--amber); cursor: pointer; }}
  .bottom-grid {{ display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }}
  @media (max-width: 900px) {{ .bottom-grid {{ grid-template-columns: 1fr; }} }}
  .panel {{
    background: var(--surface); border: 1px solid var(--border);
    border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 10px;
    max-height: 460px;
  }}
  .panel-header {{ display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }}
  .panel-title {{ font-size: 14px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-muted); }}
  .search-input {{
    background: var(--surface-raised); border: 1px solid var(--border-strong);
    color: var(--text); padding: 6px 10px; border-radius: 6px; font-size: 13px; width: 220px;
  }}
  .track-list {{ overflow-y: auto; display: flex; flex-direction: column; gap: 6px; padding-right: 4px; }}
  .track-row {{
    display: flex; justify-content: space-between; align-items: center; gap: 10px;
    padding: 8px 10px; border-radius: 8px; background: var(--surface-raised);
    border: 1px solid var(--border); font-size: 13px;
  }}
  .track-row-main {{ min-width: 0; flex: 1; }}
  .track-row-title {{ font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
  .track-row-sub {{ font-size: 11px; color: var(--text-muted); display: flex; gap: 8px; flex-wrap: wrap; margin-top: 2px; }}
  .row-actions {{ display: flex; gap: 5px; flex-shrink: 0; }}
  .btn-xs {{
    padding: 3px 8px; font-size: 11px; border-radius: 5px; cursor: pointer;
    border: 1px solid var(--border-strong); background: var(--surface); color: var(--text);
  }}
  .btn-xs:hover {{ background: var(--amber); color: #111; border-color: var(--amber); }}
</style>
</head>
<body>

<div class="topbar">
  <div class="brand">
    <div class="brand-mark"></div>
    <div>
      <div class="brand-title">TAMASHA // PARTY DJ DESK</div>
      <div class="brand-sub" id="statusSub">Loading library...</div>
    </div>
  </div>
  <div class="transport-bar">
    <label style="font-size:12px;color:var(--text-muted);display:flex;align-items:center;gap:6px;cursor:pointer;">
      <input type="checkbox" id="autoMixToggle" checked /> Auto-Crossfade at OUT point (6s)
    </label>
    <button class="btn" onclick="loadNextToIdleDeck()">Load Next to Idle Deck</button>
    <button class="btn btn-primary" onclick="triggerCrossfadeNow()">Crossfade Now ↔</button>
  </div>
</div>

<div class="decks-grid">
  <div class="deck deck-a">
    <div class="deck-header">
      <div>
        <span class="deck-badge" id="badgeA">DECK A • ON AIR</span>
        <div class="track-title" id="titleA">No Track Loaded</div>
        <div class="track-artist" id="artistA">—</div>
      </div>
      <div style="text-align:right;font-family:monospace;">
        <div style="font-size:18px;font-weight:700;color:var(--amber);" id="timeA">0:00 / 0:00</div>
        <div style="font-size:11px;color:var(--text-muted);" id="remainA">Cut left: --</div>
      </div>
    </div>
    <div class="meta-row" id="metaA"></div>
    <div class="player-box">
      <div class="yt-frame-wrap"><div id="playerA"></div></div>
      <div class="cut-box">
        <div class="progress-wrap" onclick="seekDeck('A', event)">
          <svg class="waveform-svg" id="waveSvgA" viewBox="0 0 600 36" preserveAspectRatio="none"></svg>
          <div class="cut-region" id="cutRegionA"></div>
          <div class="playhead" id="playheadA" style="left:0%"></div>
        </div>
        <div class="cut-controls">
          <div>
            IN (s): <input type="number" step="0.5" class="cut-input" id="inA" onchange="updateCutFromInput('A')" />
            OUT (s): <input type="number" step="0.5" class="cut-input" id="outA" onchange="updateCutFromInput('A')" />
          </div>
          <div style="display:flex;gap:6px;">
            <button class="btn-xs" onclick="jumpToIn('A')">⏮ Jump IN</button>
            <button class="btn-xs" onclick="togglePlay('A')">⏯ Play/Pause</button>
          </div>
        </div>
        <div style="font-size:11px;color:var(--text-dim);" id="reasonA"></div>
      </div>
    </div>
  </div>

  <div class="mixer-col">
    <div>
      <div style="font-size:11px;color:var(--text-muted);letter-spacing:0.08em;">ACTIVE DECK</div>
      <div style="font-size:24px;font-weight:800;margin-top:4px;color:var(--amber);" id="activeDeckIndicator">DECK A</div>
    </div>
    <div class="crossfader-wrap">
      <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-muted);">
        <span>A (100%)</span><span>MIX</span><span>B (100%)</span>
      </div>
      <input type="range" min="0" max="100" value="0" class="crossfader" id="crossfader" oninput="onCrossfaderInput(this.value)" />
    </div>
    <div style="display:flex;flex-direction:column;gap:6px;width:100%;">
      <button class="btn btn-primary" style="width:100%;justify-content:center;" onclick="triggerCrossfadeNow()">⚡ Crossfade A ↔ B</button>
      <button class="btn" style="width:100%;justify-content:center;" onclick="shuffleQueue()">🔀 Shuffle Queue</button>
    </div>
  </div>

  <div class="deck deck-b">
    <div class="deck-header">
      <div>
        <span class="deck-badge" id="badgeB">DECK B • CUED</span>
        <div class="track-title" id="titleB">No Track Loaded</div>
        <div class="track-artist" id="artistB">—</div>
      </div>
      <div style="text-align:right;font-family:monospace;">
        <div style="font-size:18px;font-weight:700;color:var(--cyan);" id="timeB">0:00 / 0:00</div>
        <div style="font-size:11px;color:var(--text-muted);" id="remainB">Cut left: --</div>
      </div>
    </div>
    <div class="meta-row" id="metaB"></div>
    <div class="player-box">
      <div class="yt-frame-wrap"><div id="playerB"></div></div>
      <div class="cut-box">
        <div class="progress-wrap" onclick="seekDeck('B', event)">
          <svg class="waveform-svg" id="waveSvgB" viewBox="0 0 600 36" preserveAspectRatio="none"></svg>
          <div class="cut-region" id="cutRegionB"></div>
          <div class="playhead" id="playheadB" style="left:0%"></div>
        </div>
        <div class="cut-controls">
          <div>
            IN (s): <input type="number" step="0.5" class="cut-input" id="inB" onchange="updateCutFromInput('B')" />
            OUT (s): <input type="number" step="0.5" class="cut-input" id="outB" onchange="updateCutFromInput('B')" />
          </div>
          <div style="display:flex;gap:6px;">
            <button class="btn-xs" onclick="jumpToIn('B')">⏮ Jump IN</button>
            <button class="btn-xs" onclick="togglePlay('B')">⏯ Play/Pause</button>
          </div>
        </div>
        <div style="font-size:11px;color:var(--text-dim);" id="reasonB"></div>
      </div>
    </div>
  </div>
</div>

<div class="bottom-grid">
  <div class="panel">
    <div class="panel-header">
      <div class="panel-title">Up Next Queue (<span id="queueCount">0</span>)</div>
      <div style="display:flex;gap:6px;" id="vibeFilters"></div>
    </div>
    <div class="track-list" id="queueList"></div>
  </div>

  <div class="panel">
    <div class="panel-header">
      <div class="panel-title">Playlist Library (<span id="libCount">0</span>)</div>
      <input type="text" class="search-input" id="searchInput" placeholder="Search song, artist, vibe..." oninput="renderLibrary()" />
    </div>
    <div class="track-list" id="libraryList"></div>
  </div>
</div>

<script>
const LIBRARY_DATA = {lib_json_inline};
const tracks = LIBRARY_DATA.tracks || [];
let queue = [...tracks];
let activeDeck = 'A';
let isCrossfading = false;
let activeVibe = 'all';

const deckState = {{
  A: {{ player: null, ready: false, track: null, cutIn: 20, cutOut: 100 }},
  B: {{ player: null, ready: false, track: null, cutIn: 20, cutOut: 100 }}
}};

function fmtTime(sec) {{
  if (!sec || isNaN(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return m + ":" + (s < 10 ? "0" : "") + s;
}}

function getTrackTimelineDuration(t) {{
  if (!t) return 1;
  if (t.waveform && t.waveform_duration && t.waveform_duration > 0) return t.waveform_duration;
  return Math.max(1, t.duration || 1);
}}

function renderWaveformSvg(deckId, t) {{
  const svg = document.getElementById('waveSvg' + deckId);
  if (!svg) return;
  if (!t || !Array.isArray(t.waveform) || t.waveform.length !== 600) {{
    svg.innerHTML = '';
    return;
  }}
  const wf = t.waveform;
  const strokeColor = deckId === 'A' ? 'rgba(255,159,28,0.55)' : 'rgba(46,196,182,0.55)';
  let d = 'M 0 36 ';
  for (let i = 0; i < 600; i++) {{
    const h = Math.max(1, Math.min(35, wf[i] * 34));
    const y = (36 - h).toFixed(1);
    d += `L ${{i}} ${{y}} `;
  }}
  d += 'L 600 36 Z';
  svg.innerHTML = `<path d="${{d}}" fill="${{strokeColor}}" />`;
}}

const tagScript = document.createElement('script');
tagScript.src = "https://www.youtube.com/iframe_api";
document.head.appendChild(tagScript);

function onYouTubeIframeAPIReady() {{
  deckState.A.player = new YT.Player('playerA', {{
    height: '112', width: '200',
    playerVars: {{ playsinline: 1, controls: 1, rel: 0, modestbranding: 1 }},
    events: {{
      onReady: () => {{
        deckState.A.ready = true;
        if (queue.length > 0) loadTrackToDeck('A', queue.shift(), true);
        renderQueue();
      }}
    }}
  }});
  deckState.B.player = new YT.Player('playerB', {{
    height: '112', width: '200',
    playerVars: {{ playsinline: 1, controls: 1, rel: 0, modestbranding: 1 }},
    events: {{
      onReady: () => {{
        deckState.B.ready = true;
        if (queue.length > 0) loadTrackToDeck('B', queue.shift(), false);
        renderQueue();
      }}
    }}
  }});
}}

function loadTrackToDeck(deckId, track, autoPlay) {{
  if (!track) return;
  const st = deckState[deckId];
  st.track = track;
  st.cutIn = (track.cut && typeof track.cut.in === 'number') ? track.cut.in : 20;
  st.cutOut = (track.cut && typeof track.cut.out === 'number') ? track.cut.out : Math.max(30, track.duration - 10);

  document.getElementById('title' + deckId).textContent = track.title;
  document.getElementById('artist' + deckId).textContent = track.artist;
  document.getElementById('in' + deckId).value = st.cutIn;
  document.getElementById('out' + deckId).value = st.cutOut;
  document.getElementById('reason' + deckId).textContent =
    `Cut (${{track.cut?.source || 'default'}} / ${{track.cut?.confidence || 'low'}})`;

  const chips = [
    `Energy ${{track.energy}}/10`,
    track.bpm ? `${{track.bpm}} BPM (${{track.bpm_confidence || 'med'}})` : null,
    track.language,
    track.kind,
    ...(track.vibes || [])
  ].filter(Boolean);
  document.getElementById('meta' + deckId).innerHTML =
    chips.map(c => `<span class="meta-chip">${{c}}</span>`).join('');

  renderWaveformSvg(deckId, track);
  updateCutBarVisual(deckId);

  if (st.ready && st.player) {{
    if (autoPlay) {{
      st.player.loadVideoById({{ videoId: track.id, startSeconds: st.cutIn }});
      st.player.setVolume(deckId === activeDeck ? 100 : 0);
    }} else {{
      st.player.cueVideoById({{ videoId: track.id, startSeconds: st.cutIn }});
      st.player.setVolume(deckId === activeDeck ? 100 : 0);
    }}
  }}
}}

function updateCutBarVisual(deckId) {{
  const st = deckState[deckId];
  if (!st.track) return;
  const dur = getTrackTimelineDuration(st.track);
  const leftPct = Math.min(100, Math.max(0, (st.cutIn / dur) * 100));
  const widthPct = Math.min(100 - leftPct, Math.max(1, ((st.cutOut - st.cutIn) / dur) * 100));
  const el = document.getElementById('cutRegion' + deckId);
  el.style.left = leftPct + '%';
  el.style.width = widthPct + '%';
}}

function updateCutFromInput(deckId) {{
  const st = deckState[deckId];
  st.cutIn = parseFloat(document.getElementById('in' + deckId).value) || 0;
  st.cutOut = parseFloat(document.getElementById('out' + deckId).value) || 60;
  updateCutBarVisual(deckId);
}}

function jumpToIn(deckId) {{
  const st = deckState[deckId];
  if (st.ready && st.player) {{
    st.player.seekTo(st.cutIn, true);
    st.player.playVideo();
  }}
}}

function togglePlay(deckId) {{
  const st = deckState[deckId];
  if (!st.ready || !st.player) return;
  const state = st.player.getPlayerState();
  if (state === YT.PlayerState.PLAYING) st.player.pauseVideo();
  else st.player.playVideo();
}}

function seekDeck(deckId, ev) {{
  const st = deckState[deckId];
  if (!st.track || !st.ready || !st.player) return;
  const rect = ev.currentTarget.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
  const targetSec = ratio * getTrackTimelineDuration(st.track);
  st.player.seekTo(targetSec, true);
}}

function onCrossfaderInput(val) {{
  const v = Number(val);
  const volA = Math.round(100 - v);
  const volB = Math.round(v);
  if (deckState.A.ready && deckState.A.player) deckState.A.player.setVolume(volA);
  if (deckState.B.ready && deckState.B.player) deckState.B.player.setVolume(volB);
  activeDeck = v < 50 ? 'A' : 'B';
  updateActiveBadges();
}}

function updateActiveBadges() {{
  document.getElementById('activeDeckIndicator').textContent = 'DECK ' + activeDeck;
  document.getElementById('activeDeckIndicator').style.color = activeDeck === 'A' ? 'var(--amber)' : 'var(--cyan)';
  document.getElementById('badgeA').textContent = activeDeck === 'A' ? 'DECK A • ON AIR' : 'DECK A • CUED';
  document.getElementById('badgeB').textContent = activeDeck === 'B' ? 'DECK B • ON AIR' : 'DECK B • CUED';
}}

function triggerCrossfadeNow() {{
  if (isCrossfading) return;
  const fromDeck = activeDeck;
  const toDeck = activeDeck === 'A' ? 'B' : 'A';
  const toSt = deckState[toDeck];
  const fromSt = deckState[fromDeck];

  if (!toSt.track && queue.length > 0) {{
    loadTrackToDeck(toDeck, queue.shift(), false);
    renderQueue();
  }}
  if (!toSt.ready || !toSt.player || !toSt.track) return;

  isCrossfading = true;
  toSt.player.seekTo(toSt.cutIn, true);
  toSt.player.setVolume(0);
  toSt.player.playVideo();

  const steps = 30;
  const stepMs = 200;
  let currentStep = 0;
  const slider = document.getElementById('crossfader');

  const timer = setInterval(() => {{
    currentStep++;
    const ratio = currentStep / steps;
    const sliderVal = toDeck === 'B' ? Math.round(ratio * 100) : Math.round((1 - ratio) * 100);
    slider.value = sliderVal;
    onCrossfaderInput(sliderVal);

    if (currentStep >= steps) {{
      clearInterval(timer);
      if (fromSt.ready && fromSt.player) fromSt.player.pauseVideo();
      activeDeck = toDeck;
      updateActiveBadges();
      isCrossfading = false;
      if (queue.length > 0) {{
        loadTrackToDeck(fromDeck, queue.shift(), false);
        renderQueue();
      }}
    }}
  }}, stepMs);
}}

function loadNextToIdleDeck() {{
  const idleDeck = activeDeck === 'A' ? 'B' : 'A';
  if (queue.length > 0) {{
    loadTrackToDeck(idleDeck, queue.shift(), false);
    renderQueue();
  }}
}}

function shuffleQueue() {{
  for (let i = queue.length - 1; i > 0; i--) {{
    const j = Math.floor(Math.random() * (i + 1));
    [queue[i], queue[j]] = [queue[j], queue[i]];
  }}
  renderQueue();
}}

setInterval(() => {{
  ['A', 'B'].forEach(d => {{
    const st = deckState[d];
    if (!st.ready || !st.player || !st.track || typeof st.player.getCurrentTime !== 'function') return;
    const cur = st.player.getCurrentTime() || 0;
    const dur = getTrackTimelineDuration(st.track);
    document.getElementById('time' + d).textContent = `${{fmtTime(cur)}} / ${{fmtTime(dur)}}`;
    const pct = Math.min(100, Math.max(0, (cur / dur) * 100));
    document.getElementById('playhead' + d).style.left = pct + '%';

    const rem = st.cutOut - cur;
    document.getElementById('remain' + d).textContent =
      rem > 0 ? `Cut left: ${{fmtTime(rem)}}` : `Past OUT point`;

    if (d === activeDeck && !isCrossfading && document.getElementById('autoMixToggle').checked) {{
      const state = st.player.getPlayerState();
      if (state === YT.PlayerState.PLAYING && cur >= st.cutOut - 1.0) {{
        triggerCrossfadeNow();
      }}
    }}
  }});
}}, 250);

function filterByVibe(vb) {{
  activeVibe = vb;
  if (vb === 'all') queue = [...tracks];
  else queue = tracks.filter(t => (t.vibes || []).includes(vb) || t.kind === vb);
  renderVibePills();
  renderQueue();
}}

function renderVibePills() {{
  const pills = ['all', 'dance', 'wedding', 'sangeet', 'pregame', 'romantic', 'sing-along', 'nostalgic'];
  document.getElementById('vibeFilters').innerHTML = pills.map(p =>
    `<span class="pill ${{activeVibe === p ? 'active' : ''}}" onclick="filterByVibe('${{p}}')">${{p}}</span>`
  ).join('');
}}

function renderQueue() {{
  document.getElementById('queueCount').textContent = queue.length;
  const el = document.getElementById('queueList');
  el.innerHTML = queue.map((t, idx) => `
    <div class="track-row">
      <div class="track-row-main">
        <div class="track-row-title">${{idx + 1}}. ${{t.title}}</div>
        <div class="track-row-sub">
          <span>${{t.artist}}</span>
          <span>• Energy ${{t.energy}}</span>
          ${{t.bpm ? `<span>• ${{t.bpm}} BPM</span>` : ''}}
          <span>• Cut ${{fmtTime(t.cut?.in)}}–${{fmtTime(t.cut?.out)}} (${{t.cut?.source}})</span>
        </div>
      </div>
      <div class="row-actions">
        <button class="btn-xs" onclick="loadFromQueue(${{idx}}, 'A')">Deck A</button>
        <button class="btn-xs" onclick="loadFromQueue(${{idx}}, 'B')">Deck B</button>
      </div>
    </div>
  `).join('');
}}

function loadFromQueue(idx, deckId) {{
  const [tr] = queue.splice(idx, 1);
  loadTrackToDeck(deckId, tr, deckId === activeDeck);
  renderQueue();
}}

function loadById(id, deckId) {{
  const tr = tracks.find(t => t.id === id);
  if (tr) loadTrackToDeck(deckId, tr, deckId === activeDeck);
}}

function enqueueById(id) {{
  const tr = tracks.find(t => t.id === id);
  if (tr) {{ queue.push(tr); renderQueue(); }}
}}

function renderLibrary() {{
  const q = (document.getElementById('searchInput').value || '').toLowerCase().trim();
  const filtered = tracks.filter(t => {{
    if (!q) return true;
    const hay = `${{t.title}} ${{t.artist}} ${{t.language}} ${{t.kind}} ${{(t.vibes||[]).join(' ')}}`.toLowerCase();
    return hay.includes(q);
  }});
  document.getElementById('libCount').textContent = filtered.length;
  document.getElementById('libraryList').innerHTML = filtered.map(t => `
    <div class="track-row">
      <div class="track-row-main">
        <div class="track-row-title">${{t.title}}</div>
        <div class="track-row-sub">
          <span>${{t.artist}}</span>
          <span>• E${{t.energy}}</span>
          ${{t.bpm ? `<span>• ${{t.bpm}} BPM</span>` : ''}}
          <span>• ${{t.language}} (${{t.kind}})</span>
          <span>• ${{(t.vibes||[]).join(', ')}}</span>
        </div>
      </div>
      <div class="row-actions">
        <button class="btn-xs" onclick="enqueueById('${{t.id}}')">+ Queue</button>
        <button class="btn-xs" onclick="loadById('${{t.id}}', 'A')">A</button>
        <button class="btn-xs" onclick="loadById('${{t.id}}', 'B')">B</button>
      </div>
    </div>
  `).join('');
}}

document.getElementById('statusSub').textContent =
  `${{tracks.length}} playable songs loaded • v${{LIBRARY_DATA.version}}`;
renderVibePills();
renderQueue();
renderLibrary();
</script>
</body>
</html>
"""
    html_path.write_text(html, encoding="utf-8")


def run_export_stage(conn: sqlite3.Connection, dry_run: bool = False) -> Dict[str, int]:
    """Run the export stage: write out/library.json, out/report.md, out/needs_review.csv, and out/index.html."""
    payload = build_library_payload(conn)
    playable_count = len(payload["tracks"])

    if dry_run:
        rev_cnt = len(db.get_all_reviews(conn))
        print(
            f"[DRY-RUN] Would export {playable_count} track(s) to '{LIBRARY_JSON_PATH}' (v{LIBRARY_VERSION}), "
            f"write summary to '{REPORT_MD_PATH}', and write {rev_cnt} review row(s) to '{NEEDS_REVIEW_CSV_PATH}'."
        )
        return {"exported": playable_count, "review": rev_cnt}

    ensure_out_dir()
    with LIBRARY_JSON_PATH.open("w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2, ensure_ascii=False)

    review_count = write_needs_review_csv(conn, NEEDS_REVIEW_CSV_PATH)
    write_report_md(conn, payload, review_count, REPORT_MD_PATH)
    write_web_prototype(payload, WEB_INDEX_PATH)

    print(
        f"Exported {playable_count} playable track(s) to {LIBRARY_JSON_PATH} (v{LIBRARY_VERSION}), "
        f"{review_count} review item(s) to {NEEDS_REVIEW_CSV_PATH}, "
        f"report to {REPORT_MD_PATH}, and web prototype to {WEB_INDEX_PATH}."
    )
    return {"exported": playable_count, "review": review_count}


def run_validate_stage(
    conn: sqlite3.Connection,
    library_path: Path = LIBRARY_JSON_PATH,
) -> Dict[str, Any]:
    """Validate out/library.json against the v2 schema and print waveform/BPM coverage stats."""
    if not library_path.exists():
        print(f"Error: '{library_path}' does not exist. Run `python tamasha.py export` first.")
        raise SystemExit(1)

    try:
        data = json.loads(library_path.read_text(encoding="utf-8"))
    except Exception as exc:
        print(f"Error: Failed to parse '{library_path}' as JSON: {exc}")
        raise SystemExit(1)

    errors: List[str] = []
    if not isinstance(data, dict):
        errors.append("Root JSON payload must be an object.")
        tracks: List[Any] = []
    else:
        version = data.get("version")
        if version != LIBRARY_VERSION:
            errors.append(f"Expected version == {LIBRARY_VERSION}, found {version!r}.")
        tracks = data.get("tracks") if isinstance(data.get("tracks"), list) else []
        if not isinstance(data.get("tracks"), list):
            errors.append("'tracks' must be a list.")

    with_waveform = 0
    with_bpm = 0
    low_conf_bpm = 0
    missing_waveform = 0

    required_keys = {
        "id",
        "title",
        "artist",
        "channel",
        "duration",
        "language",
        "kind",
        "energy",
        "bpm",
        "bpm_confidence",
        "vibes",
        "cut",
        "playable",
        "playable_reason",
        "waveform",
        "waveform_span",
        "waveform_duration",
    }

    for idx, tr in enumerate(tracks):
        if not isinstance(tr, dict):
            errors.append(f"tracks[{idx}] is not an object.")
            continue

        vid = str(tr.get("id") or f"index_{idx}")
        missing_keys = required_keys - set(tr.keys())
        if missing_keys:
            errors.append(f"Track '{vid}' is missing keys: {sorted(missing_keys)}")

        # Validate waveform: null or array of 600 numbers between 0 and 1
        wf = tr.get("waveform")
        if wf is None:
            missing_waveform += 1
        else:
            try:
                validate_waveform_array(wf, video_id=vid)
                with_waveform += 1
            except ValueError as exc:
                errors.append(str(exc))

            if tr.get("waveform_span") != "full":
                errors.append(f"Track '{vid}' has waveform but waveform_span={tr.get('waveform_span')!r} (expected 'full').")
            wf_dur = tr.get("waveform_duration")
            if not isinstance(wf_dur, (int, float)) or float(wf_dur) <= 0:
                errors.append(f"Track '{vid}' has invalid waveform_duration={wf_dur!r}.")

        # Validate BPM & confidence
        bpm = tr.get("bpm")
        bpm_conf = tr.get("bpm_confidence")
        if bpm is not None:
            with_bpm += 1
            if not isinstance(bpm, (int, float)) or not (80.0 <= float(bpm) <= 175.0):
                errors.append(f"Track '{vid}' has bpm={bpm!r} outside [80, 175].")
            if bpm_conf not in ("high", "medium", "low", None):
                errors.append(f"Track '{vid}' has invalid bpm_confidence={bpm_conf!r}.")
            if bpm_conf == "low":
                low_conf_bpm += 1

        # Validate energy & cut
        energy = tr.get("energy")
        if not isinstance(energy, int) or not (1 <= energy <= 10):
            errors.append(f"Track '{vid}' has invalid energy={energy!r} (expected integer 1..10).")

        cut_obj = tr.get("cut")
        if not isinstance(cut_obj, dict):
            errors.append(f"Track '{vid}' cut is not an object.")
        else:
            c_in = cut_obj.get("in")
            c_out = cut_obj.get("out")
            if not isinstance(c_in, (int, float)) or not isinstance(c_out, (int, float)) or float(c_in) >= float(c_out):
                errors.append(f"Track '{vid}' has invalid cut in/out: in={c_in!r}, out={c_out!r}.")

    db_missing_wf = conn.execute(
        "SELECT COUNT(*) FROM tracks WHERE COALESCE(playable, 1) = 1 AND waveform_json IS NULL"
    ).fetchone()[0]
    playable_missing_wf = max(missing_waveform, int(db_missing_wf))

    print("=== Tamasha Library Validation (v2) ===")
    print(f"File                      : {library_path}")
    print(f"Schema Version            : {data.get('version') if isinstance(data, dict) else 'unknown'}")
    print(f"Total playable tracks     : {len(tracks)}")
    print(f"Tracks with waveform      : {with_waveform}")
    print(f"Tracks with BPM           : {with_bpm}")
    print(f"Low-confidence BPMs       : {low_conf_bpm}")
    print(f"Playable missing waveform : {playable_missing_wf}")

    if errors:
        print(f"\nVALIDATION FAILED with {len(errors)} error(s):")
        for e in errors[:20]:
            print(f"  - {e}")
        raise SystemExit(1)

    print("Status                    : VALID (all schema & 600-point waveform checks passed)")
    return {
        "valid": True,
        "total": len(tracks),
        "with_waveform": with_waveform,
        "with_bpm": with_bpm,
        "low_conf_bpm": low_conf_bpm,
        "missing_waveform": playable_missing_wf,
    }


def run_preview_stage(
    conn: sqlite3.Connection,
    video_id: str,
    out_dir: Path = OUT_DIR,
) -> Path:
    """Render a diagnostic preview PNG drawing the full-length 600-point waveform and cut markers."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    vid = video_id.strip()
    row = conn.execute("SELECT * FROM tracks WHERE video_id = ?", (vid,)).fetchone()
    if row is None:
        print(f"Error: Track '{vid}' not found in data\\tamasha.db.")
        raise SystemExit(1)

    wf_raw = safe_load_json_list(row["waveform_json"])
    if len(wf_raw) != WAVEFORM_EXPECTED_LEN:
        print(
            f"Error: Track '{vid}' does not have a 600-point waveform yet. "
            f"Run `python tamasha.py fetch-audio --id {vid}` first."
        )
        raise SystemExit(1)

    wf = np.array([float(x) for x in wf_raw], dtype=np.float64)
    dur = float(row["waveform_duration"] or row["duration_sec"] or 180.0)
    times = np.linspace(0.0, dur, len(wf))

    cut_in = float(row["cut_in"]) if row["cut_in"] is not None else 20.0
    cut_out = float(row["cut_out"]) if row["cut_out"] is not None else min(110.0, dur - 10.0)
    cut_src = row["cut_source"] or "default"
    cut_conf = row["cut_confidence"] or "low"
    bpm = row["bpm"]
    bpm_conf = row["bpm_confidence"] or "unknown"
    energy = row["energy"]
    title = row["clean_title"] or row["title_raw"] or vid
    artist = row["artist"] or row["channel"] or "Unknown"

    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"preview_{vid}.png"

    fig, ax = plt.subplots(figsize=(13, 4.5), facecolor="#0E0E11")
    ax.set_facecolor("#17171C")

    ax.fill_between(times, 0.0, wf, color="#2EC4B6", alpha=0.45, label="600-pt RMS Waveform (98th-pct clipped)")
    ax.plot(times, wf, color="#2EC4B6", linewidth=1.0)

    ax.axvspan(
        cut_in,
        cut_out,
        color="#FF9F1C",
        alpha=0.22,
        label=f"Cut Window: {cut_in:.1f}s – {cut_out:.1f}s ({cut_src}, {cut_conf})",
    )
    ax.axvline(cut_in, color="#FF9F1C", linestyle="--", linewidth=2.0, label=f"IN ({cut_in:.1f}s)")
    ax.axvline(cut_out, color="#FF5D73", linestyle="--", linewidth=2.0, label=f"OUT ({cut_out:.1f}s)")

    ax.set_xlim(0.0, dur)
    ax.set_ylim(0.0, 1.05)
    ax.set_xlabel("Time (seconds)", color="#F4F4F6")
    ax.set_ylabel("Normalized RMS (0..1)", color="#F4F4F6")
    ax.tick_params(colors="#9898A6")
    for spine in ax.spines.values():
        spine.set_color("#333340")

    bpm_str = f"{bpm} BPM ({bpm_conf})" if bpm is not None else "BPM: N/A"
    ax.set_title(
        f"{title} — {artist} [{vid}]  |  {bpm_str}  |  Energy {energy}/10  |  Span: {row['waveform_span'] or 'full'} ({dur:.1f}s)",
        color="#F4F4F6",
        fontsize=11,
        fontweight="bold",
    )
    legend = ax.legend(loc="upper right", facecolor="#1F1F26", edgecolor="#333340", fontsize=9)
    for text in legend.get_texts():
        text.set_color("#F4F4F6")

    fig.tight_layout()
    fig.savefig(out_path, dpi=150)
    plt.close(fig)

    print(f"Saved waveform preview plot to {out_path}")
    return out_path
