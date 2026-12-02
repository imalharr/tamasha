"""Song ingestion, search.list candidate resolution, and videos.list enrichment."""

from __future__ import annotations

import hashlib
import re
import sqlite3
import unicodedata
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import mutagen
from rapidfuzz import fuzz
from tqdm import tqdm

import db
import quota
import youtube

# Tunable constants for resolution and enrichment
ACCEPT_SCORE_THRESHOLD: float = 85.0
PREFER_MIN_DURATION_SEC: int = 120   # 2 minutes
PREFER_MAX_DURATION_SEC: int = 480   # 8 minutes
DURATION_BONUS_POINTS: float = 5.0
DURATION_OUTSIDE_PENALTY: float = 12.0
OFFICIAL_CHANNEL_BONUS: float = 10.0
TOPIC_CHANNEL_BONUS: float = 6.0
PENALTY_PER_BAD_WORD: float = 20.0
TOP_CANDIDATES_FOR_REVIEW: int = 3

PENALTY_KEYWORDS: Tuple[str, ...] = (
    "cover",
    "remix",
    "reaction",
    "slowed",
    "8d",
)

OFFICIAL_CHANNELS: Tuple[str, ...] = (
    "T-Series",
    "Zee Music Company",
    "Sony Music India",
    "Saregama",
    "Tips Official",
    "Speed Records",
    "Times Music",
    "Eros Now Music",
    "YRF",
    "Dharma Productions",
)

SUPPORTED_AUDIO_EXTS: Tuple[str, ...] = (".mp3", ".m4a", ".flac", ".wav")


def _clean_str(val: Optional[str]) -> str:
    """Normalize unicode and strip surrounding whitespace."""
    if not val:
        return ""
    return unicodedata.normalize("NFKC", str(val)).strip()


def normalize_for_dedupe(text: Optional[str]) -> str:
    """Normalize a title or artist string for near-duplicate comparison."""
    s = _clean_str(text).lower()
    # Strip bracketed suffixes like (Official Video), [Full Song], etc.
    s = re.sub(
        r"[\(\[\{][^\)\]\}]*\b(official|video|audio|lyric|lyrics|full\s+song|hd|4k|8k|remastered|mv)\b[^\)\]\}]*[\)\]\}]",
        " ",
        s,
        flags=re.IGNORECASE,
    )
    s = re.sub(r"[^a-z0-9\u0900-\u097f\u0a00-\u0a7f]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def is_official_channel(channel_name: Optional[str]) -> bool:
    """Return True if channel_name matches one of the known official music labels."""
    if not channel_name:
        return False
    ch_low = channel_name.lower()
    for official in OFFICIAL_CHANNELS:
        if official.lower() in ch_low:
            return True
    return False


def channel_officialness_rank(channel_name: Optional[str]) -> int:
    """Score how official a channel looks for near-duplicate tie-breaking."""
    if not channel_name:
        return 0
    ch_low = channel_name.lower()
    for idx, official in enumerate(OFFICIAL_CHANNELS):
        if official.lower() in ch_low:
            return 100 - idx
    if "vevo" in ch_low or "- topic" in ch_low or "official" in ch_low:
        return 50
    return 10


def score_candidate(
    wanted_title: str,
    wanted_artist: str,
    candidate: Dict[str, Any],
) -> float:
    """Score a YouTube search result candidate on a 0..100 scale.

    Uses rapidfuzz similarity against wanted title and artist, prefers duration 2..8 min,
    penalizes 'cover', 'remix', 'reaction', 'slowed', '8D' unless wanted title contains them,
    and prefers known official channels.
    """
    cand_title = _clean_str(candidate.get("title", ""))
    cand_channel = _clean_str(candidate.get("channel", ""))
    cand_dur = int(candidate.get("duration_sec") or 0)

    w_title_low = wanted_title.lower().strip()
    w_artist_low = wanted_artist.lower().strip()
    c_title_low = cand_title.lower()
    c_channel_low = cand_channel.lower()
    c_combined_low = f"{c_title_low} {c_channel_low}".strip()

    # Title similarity (token_set_ratio handles extra YouTube noise well; blend with partial_ratio)
    title_sim_set = float(fuzz.token_set_ratio(w_title_low, c_title_low))
    title_sim_part = float(fuzz.partial_ratio(w_title_low, c_title_low))
    title_sim = 0.65 * title_sim_set + 0.35 * title_sim_part

    if w_artist_low:
        artist_sim = float(
            max(
                fuzz.token_set_ratio(w_artist_low, c_combined_low),
                fuzz.partial_ratio(w_artist_low, c_combined_low),
            )
        )
        base_score = 0.72 * title_sim + 0.28 * artist_sim
    else:
        base_score = title_sim

    score = base_score

    # Duration preference: 2 to 8 minutes (120s to 480s)
    if cand_dur > 0:
        if PREFER_MIN_DURATION_SEC <= cand_dur <= PREFER_MAX_DURATION_SEC:
            score += DURATION_BONUS_POINTS
        else:
            score -= DURATION_OUTSIDE_PENALTY

    # Known official channel preference
    if is_official_channel(cand_channel):
        score += OFFICIAL_CHANNEL_BONUS
    elif "vevo" in c_channel_low or "- topic" in c_channel_low or "official" in c_channel_low:
        score += TOPIC_CHANNEL_BONUS

    # Penalize unwanted modifier words unless present in wanted title (or artist)
    wanted_full_low = f"{w_title_low} {w_artist_low}"
    for kw in PENALTY_KEYWORDS:
        pattern = rf"\b{re.escape(kw)}\b"
        if re.search(pattern, c_title_low, flags=re.IGNORECASE):
            if not re.search(pattern, wanted_full_low, flags=re.IGNORECASE):
                score -= PENALTY_PER_BAD_WORD

    return round(max(0.0, min(100.0, score)), 2)


def parse_name_line(line: str) -> Optional[Tuple[str, str]]:
    """Parse a line from songs.txt formatted as 'Title - Artist'."""
    cleaned = _clean_str(line)
    if not cleaned or cleaned.startswith("#"):
        return None
    if " - " in cleaned:
        title_part, artist_part = cleaned.split(" - ", 1)
        return _clean_str(title_part), _clean_str(artist_part)
    if "-" in cleaned:
        title_part, artist_part = cleaned.split("-", 1)
        return _clean_str(title_part), _clean_str(artist_part)
    return cleaned, ""


def extract_audio_file_query(file_path: Path) -> Tuple[str, str]:
    """Read title and artist tags with mutagen, falling back to 'Artist - Title' in filename."""
    title = ""
    artist = ""
    try:
        audio = mutagen.File(str(file_path), easy=True)
        if audio is not None:
            if "title" in audio and audio["title"]:
                title = _clean_str(str(audio["title"][0]))
            if "artist" in audio and audio["artist"]:
                artist = _clean_str(str(audio["artist"][0]))
    except Exception as exc:
        db.log_error(f"Mutagen tag read error for {file_path}", exc)

    if artist.lower() in ("unknown", "unknown artist"):
        artist = ""

    stem = _clean_str(file_path.stem)
    if not title or not artist:
        if " - " in stem:
             guessed_artist, guessed_title = stem.split(" - ", 1)
             if not artist:
                 artist = _clean_str(guessed_artist)
             if not title:
                 title = _clean_str(guessed_title)
        elif "-" in stem:
            guessed_artist, guessed_title = stem.split("-", 1)
            if not artist:
                artist = _clean_str(guessed_artist)
            if not title:
                title = _clean_str(guessed_title)
        else:
            if not title:
                title = stem

    return title, artist


def evaluate_playability(
    embeddable: bool,
    privacy_status: str,
    region_restriction: Optional[Dict[str, Any]],
) -> Tuple[bool, Optional[str]]:
    """Evaluate if a YouTube video is playable in Tamasha (IN region, public, embeddable).

    Returns (playable, reason).
    """
    reasons: List[str] = []
    if not embeddable:
        reasons.append("embedding disabled")

    priv = (privacy_status or "public").lower().strip()
    if priv != "public":
        reasons.append(f"privacyStatus is {priv}")

    if isinstance(region_restriction, dict):
        blocked = region_restriction.get("blocked")
        allowed = region_restriction.get("allowed")
        if isinstance(blocked, list) and "IN" in [str(c).upper() for c in blocked]:
            reasons.append("blocked in IN")
        if isinstance(allowed, list) and "IN" not in [str(c).upper() for c in allowed]:
            reasons.append("not allowed in IN")

    if reasons:
        return False, "; ".join(reasons)
    return True, None


def ingest_playlists(
    conn: sqlite3.Connection,
    playlists: List[str],
    limit: Optional[int] = None,
    force: bool = False,
    dry_run: bool = False,
) -> int:
    """Ingest tracks from one or more YouTube playlist URLs or IDs."""
    if not playlists:
        return 0

    if dry_run:
        for pl in playlists:
            pid = youtube.extract_playlist_id(pl)
            print(
                f"[DRY-RUN] Would read playlist '{pid}' via playlistItems.list "
                f"(limit={limit if limit else 'all'}, force={force})."
            )
        return 0

    yt = youtube.get_youtube_client()
    total_ingested = 0
    remaining = limit

    for pl in playlists:
        pid = youtube.extract_playlist_id(pl)
        try:
            items = youtube.fetch_playlist_items(yt, conn, pid, limit=remaining)
        except youtube.QuotaExceededError:
            print(quota.SEARCH_BUDGET_MSG)
            break
        except Exception as exc:
            db.log_error(f"Failed to ingest playlist {pl}", exc)
            print(f"Error reading playlist {pl}: {exc}")
            continue

        for item in tqdm(items, desc=f"Ingesting playlist {pid[:12]}", unit="song"):
            try:
                db.upsert_track_ingest(
                    conn,
                    video_id=item["video_id"],
                    title_raw=item["title_raw"],
                    channel=item["channel"],
                    source=f"playlist:{pid}",
                    force=force,
                )
                total_ingested += 1
            except Exception as exc:
                db.log_error(f"Failed saving track {item.get('video_id')}", exc)

        if remaining is not None:
            remaining -= len(items)
            if remaining <= 0:
                break

    return total_ingested


def queue_names_file(
    conn: sqlite3.Connection,
    names_path: Path,
    force: bool = False,
) -> int:
    """Read songs from a text file ('Title - Artist' per line) into unresolved_queue."""
    if not names_path.is_file():
        raise FileNotFoundError(f"Names file not found: {names_path}")

    lines = names_path.read_text(encoding="utf-8", errors="replace").splitlines()
    queued = 0
    for line in lines:
        parsed = parse_name_line(line)
        if not parsed:
            continue
        title, artist = parsed
        key_raw = f"names:{title.lower()}|{artist.lower()}"
        item_key = "names_" + hashlib.sha1(key_raw.encode("utf-8")).hexdigest()[:12]
        db.enqueue_unresolved_item(
            conn,
            item_key=item_key,
            query_title=title,
            query_artist=artist,
            source="names",
            local_file=None,
            force=force,
        )
        queued += 1
    return queued


def queue_audio_folder(
    conn: sqlite3.Connection,
    folder_path: Path,
    force: bool = False,
) -> int:
    """Recursively scan folder for mp3/m4a/flac/wav and add to unresolved_queue."""
    if not folder_path.is_dir():
        raise FileNotFoundError(f"Audio folder not found: {folder_path}")

    audio_files: List[Path] = []
    for p in sorted(folder_path.rglob("*")):
        if p.is_file() and p.suffix.lower() in SUPPORTED_AUDIO_EXTS:
            audio_files.append(p.resolve())

    queued = 0
    for abs_path in tqdm(audio_files, desc="Scanning local audio files", unit="file"):
        try:
            title, artist = extract_audio_file_query(abs_path)
            abs_str = str(abs_path)
            item_key = "file_" + hashlib.sha1(abs_str.lower().encode("utf-8")).hexdigest()[:12]
            db.enqueue_unresolved_item(
                conn,
                item_key=item_key,
                query_title=title,
                query_artist=artist,
                source="folder",
                local_file=abs_str,
                force=force,
            )
            queued += 1
        except Exception as exc:
            db.log_error(f"Failed scanning local file {abs_path}", exc)

    return queued


def resolve_pending_items(
    conn: sqlite3.Connection,
    source_filter: Optional[str] = None,
    limit: Optional[int] = None,
    search_budget: int = quota.DEFAULT_SEARCH_BUDGET,
    force: bool = False,
    dry_run: bool = False,
) -> Tuple[int, int]:
    """Resolve queued names/files to YouTube video IDs via search.list.

    Respects --search-budget (default 90/day). Returns (accepted_count, review_count).
    """
    pending = db.get_pending_unresolved(conn, source=source_filter, limit=limit)
    if not pending:
        return 0, 0

    if dry_run:
        used_searches = int(quota.get_usage(conn, quota.KIND_YOUTUBE_SEARCHES))
        avail = max(0, search_budget - used_searches)
        would_run = min(len(pending), avail)
        print(
            f"[DRY-RUN] Would resolve {would_run} of {len(pending)} queued item(s) via search.list "
            f"(search budget used today: {used_searches}/{search_budget})."
        )
        for row in pending[: min(10, len(pending))]:
            q_str = f"{row['query_title']} {row['query_artist']} official".strip()
            print(f"  - Query: '{q_str}' (source={row['source']})")
        if len(pending) > 10:
            print(f"  ... and {len(pending) - 10} more.")
        return 0, 0

    yt = youtube.get_youtube_client()
    accepted_count = 0
    review_count = 0

    with tqdm(total=len(pending), desc="Resolving songs via search.list", unit="song") as pbar:
        for row in pending:
            if not quota.can_spend_search(conn, search_budget=search_budget):
                print(quota.SEARCH_BUDGET_MSG)
                break

            item_key = row["item_key"]
            w_title = _clean_str(row["query_title"])
            w_artist = _clean_str(row["query_artist"])
            source = row["source"]
            local_file = row["local_file"]

            query = re.sub(r"\s+", " ", f"{w_title} {w_artist} official").strip()
            display_label = f"{w_title} - {w_artist}" if w_artist else w_title

            try:
                candidates = youtube.search_candidate_videos(yt, conn, query=query)
            except youtube.QuotaExceededError:
                quota.mark_search_quota_exhausted(conn, search_budget=search_budget)
                print(quota.SEARCH_BUDGET_MSG)
                break
            except Exception as exc:
                db.log_error(f"search.list failed for '{display_label}'", exc)
                pbar.update(1)
                continue

            if not candidates:
                db.add_review_item(
                    conn,
                    video_id=f"UNRESOLVED:{item_key}",
                    reason="No search results found",
                    title=display_label,
                    candidates="",
                )
                db.mark_unresolved_status(conn, item_key, db.STATUS_FAILED)
                review_count += 1
                pbar.update(1)
                continue

            for cand in candidates:
                cand["score"] = score_candidate(w_title, w_artist, cand)

            candidates.sort(key=lambda c: c["score"], reverse=True)
            best = candidates[0]

            if best["score"] >= ACCEPT_SCORE_THRESHOLD:
                vid = best["video_id"]
                db.upsert_track_ingest(
                    conn,
                    video_id=vid,
                    title_raw=best["title"],
                    channel=best["channel"],
                    duration_sec=best["duration_sec"] or None,
                    source=source,
                    local_file=local_file,
                    force=force,
                )
                # Since search_candidate_videos already called videos.list on the top 5,
                # we also have embeddable/privacy/regionRestriction right away!
                playable, reason = evaluate_playability(
                    best.get("embeddable", True),
                    best.get("privacy_status", "public"),
                    best.get("region_restriction"),
                )
                now = datetime.utcnow().isoformat()
                with conn:
                    conn.execute(
                        """
                        UPDATE tracks
                           SET duration_sec = ?,
                               playable = ?,
                               playable_reason = ?,
                               enrich_status = 'done',
                               updated_at = ?
                         WHERE video_id = ?
                        """,
                        (
                            int(best.get("duration_sec") or 0),
                            1 if playable else 0,
                            reason,
                            now,
                            vid,
                        ),
                    )
                if not playable and reason:
                    db.add_review_item(
                        conn,
                        video_id=vid,
                        reason=f"Unplayable: {reason}",
                        title=best["title"],
                        candidates=f"https://www.youtube.com/watch?v={vid}",
                    )
                db.mark_unresolved_status(conn, item_key, db.STATUS_DONE)
                accepted_count += 1
            else:
                top3 = candidates[:TOP_CANDIDATES_FOR_REVIEW]
                cand_links = " | ".join(
                    f"https://www.youtube.com/watch?v={c['video_id']} ({c['score']:.0f}: {c['title']})"
                    for c in top3
                )
                db.add_review_item(
                    conn,
                    video_id=f"UNRESOLVED:{item_key}",
                    reason=f"Low match score ({best['score']:.1f} < {ACCEPT_SCORE_THRESHOLD:.0f})",
                    title=display_label,
                    candidates=cand_links,
                )
                db.mark_unresolved_status(conn, item_key, db.STATUS_FAILED)
                review_count += 1

            pbar.update(1)

    return accepted_count, review_count


def split_raw_title_artist(title_raw: str, channel: str) -> Tuple[str, str]:
    """Heuristic extraction of (title, artist) from raw YouTube title for pre-tag deduplication."""
    cleaned = normalize_for_dedupe(title_raw)
    if " - " in (title_raw or ""):
        parts = title_raw.split(" - ", 1)
        return normalize_for_dedupe(parts[0]), normalize_for_dedupe(parts[1])
    return cleaned, normalize_for_dedupe(channel)


def dedupe_near_duplicates(conn: sqlite3.Connection) -> int:
    """Flag near-duplicate tracks (same normalized title & artist), keeping the most official channel."""
    rows = db.get_all_tracks(conn)
    groups: Dict[Tuple[str, str], List[sqlite3.Row]] = {}

    for r in rows:
        # Skip tracks already marked unplayable for reasons other than duplicate
        if r["playable"] == 0 and r["playable_reason"] and not str(r["playable_reason"]).startswith("duplicate of"):
            continue

        c_title = normalize_for_dedupe(r["clean_title"]) if r["clean_title"] else ""
        c_artist = normalize_for_dedupe(r["artist"]) if r["artist"] else ""
        if not c_title:
            c_title, c_artist = split_raw_title_artist(r["title_raw"] or "", r["channel"] or "")
        if not c_title:
            continue

        key = (c_title, c_artist)
        groups.setdefault(key, []).append(r)

    flagged = 0
    now = datetime.utcnow().isoformat()
    for _, group in groups.items():
        if len(group) <= 1:
            continue
        # Sort so highest officialness channel wins; prefer local_file presence as secondary tie-breaker
        sorted_group = sorted(
            group,
            key=lambda tr: (
                channel_officialness_rank(tr["channel"]),
                1 if tr["local_file"] else 0,
                int(tr["duration_sec"] or 0),
            ),
            reverse=True,
        )
        winner = sorted_group[0]
        for dup in sorted_group[1:]:
            reason = f"duplicate of {winner['video_id']}"
            with conn:
                conn.execute(
                    """
                    UPDATE tracks
                       SET playable = 0,
                           playable_reason = ?,
                           updated_at = ?
                     WHERE video_id = ?
                    """,
                    (reason, now, dup["video_id"]),
                )
            db.add_review_item(
                conn,
                video_id=dup["video_id"],
                reason=f"Unplayable: {reason}",
                title=dup["clean_title"] or dup["title_raw"] or dup["video_id"],
                candidates=f"https://www.youtube.com/watch?v={winner['video_id']}",
            )
            flagged += 1

    return flagged


def run_enrich_stage(
    conn: sqlite3.Connection,
    limit: Optional[int] = None,
    force: bool = False,
    dry_run: bool = False,
) -> int:
    """Enrich tracks via videos.list in batches of 50 and mark unplayable or duplicate tracks."""
    tracks = db.get_tracks_for_stage(conn, "enrich_status", force=force, limit=limit)
    if not tracks:
        print("Enrich: no tracks waiting.")
        return 0

    if dry_run:
        num_batches = (len(tracks) + youtube.VIDEOS_BATCH_SIZE - 1) // youtube.VIDEOS_BATCH_SIZE
        print(
            f"[DRY-RUN] Would enrich {len(tracks)} track(s) in {num_batches} videos.list batch(es) "
            f"({num_batches} quota unit(s))."
        )
        return 0

    yt = youtube.get_youtube_client()
    video_ids = [r["video_id"] for r in tracks]
    enriched_count = 0

    for start in tqdm(
        range(0, len(video_ids), youtube.VIDEOS_BATCH_SIZE),
        desc="Enriching via videos.list",
        unit="batch",
    ):
        batch_ids = video_ids[start : start + youtube.VIDEOS_BATCH_SIZE]
        try:
            details_map = youtube.fetch_videos_details(yt, conn, batch_ids)
        except youtube.QuotaExceededError:
            print(quota.SEARCH_BUDGET_MSG)
            break
        except Exception as exc:
            db.log_error(f"videos.list failed for batch starting at {start}", exc)
            continue

        now = datetime.utcnow().isoformat()
        for vid in batch_ids:
            try:
                det = details_map.get(vid)
                if det is None:
                    reason = "video unavailable or private/deleted"
                    with conn:
                        conn.execute(
                            """
                            UPDATE tracks
                               SET playable = 0,
                                   playable_reason = ?,
                                   enrich_status = 'done',
                                   updated_at = ?
                             WHERE video_id = ?
                            """,
                            (reason, now, vid),
                        )
                    db.add_review_item(
                        conn,
                        video_id=vid,
                        reason=f"Unplayable: {reason}",
                        title=vid,
                        candidates=f"https://www.youtube.com/watch?v={vid}",
                    )
                    enriched_count += 1
                    continue

                playable, reason = evaluate_playability(
                    det["embeddable"],
                    det["privacy_status"],
                    det["region_restriction"],
                )
                with conn:
                    conn.execute(
                        """
                        UPDATE tracks
                           SET title_raw = COALESCE(NULLIF(?, ''), title_raw),
                               channel = COALESCE(NULLIF(?, ''), channel),
                               duration_sec = ?,
                               playable = ?,
                               playable_reason = ?,
                               enrich_status = 'done',
                               updated_at = ?
                         WHERE video_id = ?
                        """,
                        (
                            det["title_raw"],
                            det["channel"],
                            det["duration_sec"],
                            1 if playable else 0,
                            reason,
                            now,
                            vid,
                        ),
                    )
                db.remove_review_by_prefix(conn, vid, "Unplayable:")
                if not playable and reason:
                    db.add_review_item(
                        conn,
                        video_id=vid,
                        reason=f"Unplayable: {reason}",
                        title=det["title_raw"] or vid,
                        candidates=f"https://www.youtube.com/watch?v={vid}",
                    )
                enriched_count += 1
            except Exception as exc:
                db.log_error(f"Failed enriching track {vid}", exc)

    dedupe_near_duplicates(conn)
    return enriched_count
