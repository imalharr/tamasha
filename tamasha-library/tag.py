"""Gemini text tagging (batch of 25 songs per request) with schema validation and backoff."""

from __future__ import annotations

import json
import os
import sqlite3
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from dotenv import load_dotenv
from google import genai
from google.genai import types
from pydantic import BaseModel, Field
from tqdm import tqdm

import db
import quota
import resolve

# Tunable constants for tagging
GEMINI_TEXT_MODEL: str = "gemini-2.5-flash"
GEMINI_FALLBACK_MODEL: str = "gemini-3.8-flash"
TAG_BATCH_SIZE: int = 25
TAXONOMY_PATH: Path = Path("taxonomy.json")

MAX_API_RETRIES: int = 4
INITIAL_BACKOFF_SEC: float = 2.0
BACKOFF_MULTIPLIER: float = 2.0

ENERGY_MIN: int = 1
ENERGY_MAX: int = 10

ALLOWED_VIBES_DEFAULT: Tuple[str, ...] = (
    "dance",
    "wedding",
    "sangeet",
    "pregame",
    "romantic",
    "sing-along",
    "nostalgic",
    "workout",
    "chill",
)


class TaggedSongItem(BaseModel):
    """Structured schema for a single song's Gemini tag output."""

    video_id: str = Field(description="The exact 11-character YouTube video_id from the input.")
    clean_title: str = Field(
        description="Clean song title without film name, '(Official Video)', 'Full Song', 'Lyrical', etc."
    )
    artist: str = Field(
        description="Primary artist(s) or singer(s), comma-separated if multiple."
    )
    language: str = Field(description="Song language chosen strictly from the taxonomy languages list.")
    kind: str = Field(
        description="Song genre/kind chosen strictly from the taxonomy kinds list for that language."
    )
    energy: int = Field(
        description="Integer 1 to 10 indicating how hard the track hits on a party dance floor."
    )
    vibes: List[str] = Field(
        description="1 to 4 applicable party vibes chosen from the allowed vibes list."
    )


class TaggedSongBatch(BaseModel):
    """Wrapper schema for a batch of tagged songs."""

    songs: List[TaggedSongItem]


def load_taxonomy(taxonomy_path: Path = TAXONOMY_PATH) -> Dict[str, Any]:
    """Load taxonomy.json and ensure languages, kinds, and vibes keys exist."""
    if not taxonomy_path.is_file():
        raise FileNotFoundError(f"taxonomy.json not found at {taxonomy_path}")
    data = json.loads(taxonomy_path.read_text(encoding="utf-8"))
    if "vibes" not in data:
        data["vibes"] = list(ALLOWED_VIBES_DEFAULT)
    return data


def get_gemini_client(api_key: Optional[str] = None) -> genai.Client:
    """Create and return a google-genai Client using GEMINI_API_KEY."""
    load_dotenv()
    key = api_key or os.getenv("GEMINI_API_KEY", "").strip()
    if not key:
        raise RuntimeError(
            "GEMINI_API_KEY is missing. Set it in your .env file (see .env.example)."
        )
    return genai.Client(api_key=key)


def _is_retryable_api_error(exc: BaseException) -> bool:
    """Return True if an exception represents HTTP 429 or 5xx transient failure."""
    msg = str(exc).lower()
    for code in ("429", "500", "502", "503", "504", "resource_exhausted", "rate limit", "overloaded", "unavailable"):
        if code in msg:
            return True
    status_code = getattr(exc, "code", None) or getattr(exc, "status_code", None)
    if isinstance(status_code, int) and (status_code == 429 or 500 <= status_code < 600):
        return True
    return False


def call_gemini_with_backoff(
    client: genai.Client,
    model: str,
    contents: Any,
    config: types.GenerateContentConfig,
) -> Any:
    """Call client.models.generate_content with exponential backoff on 429/5xx and model fallback on 404."""
    active_model = model
    delay = INITIAL_BACKOFF_SEC
    for attempt in range(1, MAX_API_RETRIES + 1):
        try:
            return client.models.generate_content(
                model=active_model,
                contents=contents,
                config=config,
            )
        except Exception as exc:
            err_str = str(exc)
            if "404" in err_str and "is no longer available" in err_str and active_model != GEMINI_FALLBACK_MODEL:
                active_model = GEMINI_FALLBACK_MODEL
                continue
            if attempt < MAX_API_RETRIES and _is_retryable_api_error(exc):
                time.sleep(delay)
                delay *= BACKOFF_MULTIPLIER
                continue
            raise


def build_tag_prompt(batch_inputs: List[Dict[str, str]], taxonomy: Dict[str, Any]) -> str:
    """Build the system/user prompt for batch song metadata tagging."""
    languages = taxonomy.get("languages", [])
    kinds_map = taxonomy.get("kinds", {})
    vibes = taxonomy.get("vibes", list(ALLOWED_VIBES_DEFAULT))

    return (
        "You are an expert Indian & international party DJ music librarian.\n"
        "For every input song (given by video_id, raw YouTube title, and channel name), "
        "return clean metadata and party tags.\n\n"
        "STRICT TAXONOMY RULES:\n"
        f"1. `language` MUST be one of: {json.dumps(languages)}\n"
        f"2. `kind` MUST be valid for the chosen `language` according to this map:\n"
        f"   {json.dumps(kinds_map)}\n"
        "   (For any language other than Hindi, Punjabi, or English, `kind` MUST be \"general\".)\n"
        "3. `energy` MUST be an integer from 1 to 10 (how hard it hits on a dance floor; "
        "1 = slow ballad, 5 = mid-tempo groove, 8-10 = peak-hour floor banger).\n"
        f"4. `vibes` MUST be a list of 1 to 4 strings chosen ONLY from: {json.dumps(vibes)}\n"
        "5. `clean_title`: strip movie names, labels, '(Official Video)', 'Full Video', 'Lyrical', "
        "featured artist clutter, and pipe '|' segments. Keep only the true song title.\n"
        "6. `artist`: primary singer(s)/artist(s) (do not put record labels like T-Series or Zee Music Company as artist).\n\n"
        "INPUT SONGS JSON:\n"
        f"{json.dumps(batch_inputs, ensure_ascii=False, indent=2)}\n"
    )


def validate_tag_item(
    item: Dict[str, Any],
    taxonomy: Dict[str, Any],
) -> Tuple[bool, Optional[str], Dict[str, Any]]:
    """Validate a single song tag result against taxonomy.json and energy bounds.

    Returns (is_valid, error_reason, normalized_item).
    """
    languages: List[str] = taxonomy.get("languages", [])
    kinds_map: Dict[str, List[str]] = taxonomy.get("kinds", {})
    allowed_vibes: List[str] = taxonomy.get("vibes", list(ALLOWED_VIBES_DEFAULT))

    clean_title = str(item.get("clean_title") or "").strip()
    artist = str(item.get("artist") or "").strip()
    language = str(item.get("language") or "").strip()
    kind = str(item.get("kind") or "").strip().lower()
    energy_raw = item.get("energy")
    vibes_raw = item.get("vibes") or []

    if not clean_title:
        return False, "missing clean_title", item

    # Case-insensitive match against taxonomy languages
    lang_match = next((l for l in languages if l.lower() == language.lower()), None)
    if not lang_match:
        return False, f"invalid language '{language}'", item
    language = lang_match

    allowed_kinds = kinds_map.get(language, ["general"])
    kind_match = next((k for k in allowed_kinds if k.lower() == kind), None)
    if not kind_match:
        return False, f"invalid kind '{kind}' for language '{language}'", item
    kind = kind_match

    if isinstance(energy_raw, bool) or not isinstance(energy_raw, (int, float)):
        return False, f"non-integer energy '{energy_raw}'", item
    energy_int = int(round(float(energy_raw)))
    if not (ENERGY_MIN <= energy_int <= ENERGY_MAX):
        return False, f"energy {energy_int} out of range 1..10", item

    if not isinstance(vibes_raw, list):
        vibes_raw = []
    valid_vibes = [
        v_match
        for v in vibes_raw
        for v_match in allowed_vibes
        if str(v).strip().lower() == v_match.lower()
    ]
    # Deduplicate preserving order
    dedup_vibes: List[str] = []
    for v in valid_vibes:
        if v not in dedup_vibes:
            dedup_vibes.append(v)

    normalized = {
        "video_id": str(item.get("video_id") or "").strip(),
        "clean_title": clean_title,
        "artist": artist or "Unknown Artist",
        "language": language,
        "kind": kind,
        "energy": energy_int,
        "vibes": dedup_vibes,
    }
    return True, None, normalized


def tag_batch_with_gemini(
    client: genai.Client,
    conn: sqlite3.Connection,
    batch_rows: List[Dict[str, str]],
    taxonomy: Dict[str, Any],
) -> Dict[str, Dict[str, Any]]:
    """Send a batch of up to 25 songs to Gemini and return a map of video_id -> raw tag dict."""
    prompt = build_tag_prompt(batch_rows, taxonomy)
    config = types.GenerateContentConfig(
        response_mime_type="application/json",
        response_schema=TaggedSongBatch,
        temperature=0.1,
    )
    resp = call_gemini_with_backoff(
        client=client,
        model=GEMINI_TEXT_MODEL,
        contents=prompt,
        config=config,
    )
    quota.record_gemini_tag_call(conn)

    raw_text = resp.text or "{}"
    parsed = json.loads(raw_text)
    songs_list = parsed.get("songs", []) if isinstance(parsed, dict) else []
    out: Dict[str, Dict[str, Any]] = {}
    for entry in songs_list:
        if isinstance(entry, dict) and entry.get("video_id"):
            out[str(entry["video_id"]).strip()] = entry
    return out


def heuristic_tag_track(title_raw: str, channel: str) -> Dict[str, Any]:
    """Instant offline/heuristic tagger used when --fast is passed."""
    raw = (title_raw or "").strip()
    ch = (channel or "").strip()

    # Clean common YouTube title noise
    clean = raw
    for sep in ("|", " - ", " – ", " — "):
        if sep in clean:
            parts = [p.strip() for p in clean.split(sep) if p.strip()]
            if parts:
                # Remove parts that look like "Full Video", "Official Video", "Lyrical"
                filtered = [
                    p
                    for p in parts
                    if not any(
                        w in p.lower()
                        for w in ("full video", "official video", "lyrical", "full song", "audio song", "video song")
                    )
                ]
                clean = filtered[0] if filtered else parts[0]
            break

    # Remove parenthetical/bracketed suffixes like (Official Video)
    import re
    clean = re.sub(
        r"[\(\[\{][^\)\]\}]*\b(official|video|audio|lyric|lyrics|full|hd|4k|song)\b[^\)\]\}]*[\)\]\}]",
        "",
        clean,
        flags=re.IGNORECASE,
    ).strip(" -–—|:")

    if not clean:
        clean = raw or "Untitled"

    artist = ch
    for suffix in (" - Topic", "VEVO", " Official"):
        if artist.endswith(suffix):
            artist = artist[: -len(suffix)].strip()

    combined_low = f"{raw} {ch}".lower()
    if any(w in combined_low for w in ("punjabi", "speed records", "diljit", "ap dhillon", "karan aujla", "gurdas", "sidhu")):
        language = "Punjabi"
        kind = "dance"
    elif any(w in combined_low for w in ("t-series", "zee music", "yrf", "sony music india", "saregama", "tips", "dharma", "eros", "bollywood", "hindi")):
        language = "Hindi"
        kind = "dance"
    else:
        language = "Hindi"
        kind = "dance"

    return {
        "clean_title": clean,
        "artist": artist or "Unknown Artist",
        "language": language,
        "kind": kind,
        "energy": 8,
        "vibes": ["dance", "wedding", "sangeet"],
    }


def run_tag_stage(
    conn: sqlite3.Connection,
    limit: Optional[int] = None,
    force: bool = False,
    dry_run: bool = False,
    taxonomy_path: Path = TAXONOMY_PATH,
    fast: bool = False,
) -> int:
    """Tag pending tracks in batches of 25 using Gemini text model (or heuristic if fast=True).

    Validates against taxonomy.json; retries failed items once, then marks for review.
    """
    taxonomy = load_taxonomy(taxonomy_path)
    tracks = db.get_tracks_for_stage(conn, "tag_status", force=force, limit=limit)
    if not tracks:
        print("Tag: no tracks waiting.")
        return 0

    if fast:
        if dry_run:
            print(f"[DRY-RUN] Would heuristic-tag {len(tracks)} track(s) instantly (--fast).")
            return 0
        now = datetime.utcnow().isoformat()
        for r in tqdm(tracks, desc="Fast-tagging tracks", unit="song"):
            vid = str(r["video_id"])
            h = heuristic_tag_track(str(r["title_raw"] or vid), str(r["channel"] or ""))
            with conn:
                conn.execute(
                    """
                    UPDATE tracks
                       SET clean_title = ?,
                           artist = ?,
                           language = ?,
                           kind = ?,
                           energy = COALESCE(energy, ?),
                           vibes_json = ?,
                           tag_status = 'done',
                           updated_at = ?
                     WHERE video_id = ?
                    """,
                    (
                        h["clean_title"],
                        h["artist"],
                        h["language"],
                        h["kind"],
                        h["energy"],
                        json.dumps(h["vibes"]),
                        now,
                        vid,
                    ),
                )
        resolve.dedupe_near_duplicates(conn)
        return len(tracks)

    num_batches = (len(tracks) + TAG_BATCH_SIZE - 1) // TAG_BATCH_SIZE
    if dry_run:
        print(
            f"[DRY-RUN] Would tag {len(tracks)} track(s) in {num_batches} Gemini batch(es) "
            f"(model={GEMINI_TEXT_MODEL}, batch_size={TAG_BATCH_SIZE})."
        )
        return 0

    client = get_gemini_client()
    tagged_count = 0

    for start in tqdm(
        range(0, len(tracks), TAG_BATCH_SIZE),
        desc="Tagging via Gemini",
        unit="batch",
    ):
        batch = tracks[start : start + TAG_BATCH_SIZE]
        batch_inputs = [
            {
                "video_id": str(r["video_id"]),
                "title_raw": str(r["title_raw"] or ""),
                "channel": str(r["channel"] or ""),
            }
            for r in batch
        ]

        try:
            results_map = tag_batch_with_gemini(client, conn, batch_inputs, taxonomy)
        except Exception as exc:
            db.log_error(f"Gemini tag batch failed at index {start}", exc)
            results_map = {}

        retry_inputs: List[Dict[str, str]] = []
        validated_map: Dict[str, Dict[str, Any]] = {}
        failure_reasons: Dict[str, str] = {}

        for inp in batch_inputs:
            vid = inp["video_id"]
            cand = results_map.get(vid)
            if cand is None:
                retry_inputs.append(inp)
                failure_reasons[vid] = "missing from Gemini batch response"
                continue
            ok, reason, norm = validate_tag_item(cand, taxonomy)
            if ok:
                validated_map[vid] = norm
            else:
                retry_inputs.append(inp)
                failure_reasons[vid] = reason or "validation failed"

        # Retry once for any tracks that failed validation or were omitted
        if retry_inputs:
            try:
                retry_map = tag_batch_with_gemini(client, conn, retry_inputs, taxonomy)
                for inp in retry_inputs:
                    vid = inp["video_id"]
                    cand = retry_map.get(vid)
                    if cand is None:
                        failure_reasons[vid] = "missing from Gemini retry response"
                        continue
                    ok, reason, norm = validate_tag_item(cand, taxonomy)
                    if ok:
                        validated_map[vid] = norm
                        failure_reasons.pop(vid, None)
                    else:
                        failure_reasons[vid] = reason or "validation failed on retry"
            except Exception as exc:
                db.log_error(f"Gemini tag retry failed at index {start}", exc)

        now = datetime.utcnow().isoformat()
        for r in batch:
            vid = str(r["video_id"])
            if vid in validated_map:
                norm = validated_map[vid]
                # Preserve locally-computed energy if already rank-normalized from local_file
                with conn:
                    conn.execute(
                        """
                        UPDATE tracks
                           SET clean_title = ?,
                               artist = ?,
                               language = ?,
                               kind = ?,
                               energy = COALESCE(
                                   CASE WHEN cut_source = 'local_file' THEN energy ELSE NULL END,
                                   ?
                               ),
                               vibes_json = ?,
                               tag_status = 'done',
                               updated_at = ?
                         WHERE video_id = ?
                        """,
                        (
                            norm["clean_title"],
                            norm["artist"],
                            norm["language"],
                            norm["kind"],
                            norm["energy"],
                            json.dumps(norm["vibes"]),
                            now,
                            vid,
                        ),
                    )
                db.remove_review_by_prefix(conn, vid, "Tag failure:")
                tagged_count += 1
            else:
                err_reason = failure_reasons.get(vid, "unknown validation error")
                fallback_title = str(r["title_raw"] or vid)
                with conn:
                    conn.execute(
                        """
                        UPDATE tracks
                           SET clean_title = COALESCE(clean_title, ?),
                               artist = COALESCE(artist, ?),
                               language = COALESCE(language, 'Other'),
                               kind = COALESCE(kind, 'general'),
                               energy = COALESCE(energy, 5),
                               vibes_json = COALESCE(vibes_json, '[]'),
                               tag_status = 'failed',
                               updated_at = ?
                         WHERE video_id = ?
                        """,
                        (fallback_title, str(r["channel"] or "Unknown"), now, vid),
                    )
                db.add_review_item(
                    conn,
                    video_id=vid,
                    reason=f"Tag failure: {err_reason}",
                    title=fallback_title,
                    candidates=f"https://www.youtube.com/watch?v={vid}",
                )

    # Re-run near-duplicate check now that clean_title and artist are populated
    resolve.dedupe_near_duplicates(conn)
    return tagged_count
