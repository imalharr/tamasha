"""SQLite working store, schema migrations, and error logging for Tamasha Library."""

from __future__ import annotations

import json
import sqlite3
import traceback
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

DATA_DIR: Path = Path("data")
DB_PATH: Path = DATA_DIR / "tamasha.db"
ERROR_LOG_PATH: Path = DATA_DIR / "errors.log"
OVERRIDES_PATH: Path = Path("overrides.json")

STATUS_PENDING: str = "pending"
STATUS_DONE: str = "done"
STATUS_FAILED: str = "failed"
STATUS_SKIPPED: str = "skipped"

SCHEMA_SQL: str = """
CREATE TABLE IF NOT EXISTS tracks (
    video_id TEXT PRIMARY KEY,
    title_raw TEXT,
    channel TEXT,
    duration_sec INTEGER,
    source TEXT,
    local_file TEXT,
    enrich_status TEXT DEFAULT 'pending',
    tag_status TEXT DEFAULT 'pending',
    cuts_status TEXT DEFAULT 'pending',
    audio_status TEXT DEFAULT 'pending',
    audio_error TEXT,
    analyzed_at TEXT,
    playable INTEGER DEFAULT 1,
    playable_reason TEXT,
    clean_title TEXT,
    artist TEXT,
    language TEXT,
    kind TEXT,
    energy INTEGER,
    bpm REAL,
    bpm_raw REAL,
    bpm_confidence TEXT,
    vibes_json TEXT,
    cut_in REAL,
    cut_out REAL,
    cut_source TEXT,
    cut_confidence TEXT,
    waveform_json TEXT,
    waveform_span TEXT,
    waveform_duration REAL,
    lufs REAL,
    onset_density REAL,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS usage (
    day TEXT,
    kind TEXT,
    amount REAL,
    PRIMARY KEY(day, kind)
);

CREATE TABLE IF NOT EXISTS review (
    video_id TEXT,
    reason TEXT,
    title TEXT,
    candidates TEXT,
    PRIMARY KEY(video_id, reason)
);

CREATE TABLE IF NOT EXISTS unresolved_queue (
    item_key TEXT PRIMARY KEY,
    query_title TEXT,
    query_artist TEXT,
    source TEXT,
    local_file TEXT,
    status TEXT DEFAULT 'pending'
);
"""

MIGRATION_COLUMNS: List[Tuple[str, str]] = [
    ("bpm_raw", "REAL"),
    ("bpm_confidence", "TEXT"),
    ("waveform_span", "TEXT"),
    ("waveform_duration", "REAL"),
    ("audio_status", "TEXT DEFAULT 'pending'"),
    ("audio_error", "TEXT"),
    ("analyzed_at", "TEXT"),
]


def utc_now_iso() -> str:
    """Return current UTC timestamp in ISO-8601 format."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def ensure_data_dir() -> None:
    """Ensure the data/ directory exists."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)


def migrate_db(conn: sqlite3.Connection) -> None:
    """Add any new v2 columns to tracks if they do not exist yet."""
    rows = conn.execute("PRAGMA table_info(tracks)").fetchall()
    existing = {str(r["name"] if isinstance(r, sqlite3.Row) else r[1]) for r in rows}
    altered = False
    for col_name, col_type in MIGRATION_COLUMNS:
        if col_name not in existing:
            conn.execute(f"ALTER TABLE tracks ADD COLUMN {col_name} {col_type}")
            altered = True
    if altered:
        conn.commit()


def init_db(conn: sqlite3.Connection) -> None:
    """Initialize all SQLite tables and run column migrations."""
    conn.executescript(SCHEMA_SQL)
    conn.commit()
    migrate_db(conn)


def get_connection(db_path: Path = DB_PATH) -> sqlite3.Connection:
    """Open a SQLite connection to data/tamasha.db with Row factory and WAL mode."""
    ensure_data_dir()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    init_db(conn)
    return conn


def log_error(
    context: str,
    exc: Optional[BaseException] = None,
    extra: Optional[str] = None,
) -> None:
    """Append an error entry to data/errors.log without crashing the pipeline."""
    ensure_data_dir()
    ts = utc_now_iso()
    parts = [f"[{ts}] {context}"]
    if extra:
        parts.append(f" | {extra}")
    if exc is not None:
        parts.append(f" | {type(exc).__name__}: {exc}")
    header = "".join(parts) + "\n"
    tb_str = ""
    if exc is not None and exc.__traceback__ is not None:
        tb_str = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
    try:
        with ERROR_LOG_PATH.open("a", encoding="utf-8") as f:
            f.write(header)
            if tb_str:
                f.write(tb_str + "\n")
    except OSError:
        pass


def upsert_track_ingest(
    conn: sqlite3.Connection,
    video_id: str,
    title_raw: Optional[str] = None,
    channel: Optional[str] = None,
    duration_sec: Optional[int] = None,
    source: str = "playlist",
    local_file: Optional[str] = None,
    force: bool = False,
) -> None:
    """Insert or update an ingested track in the tracks table."""
    now = utc_now_iso()
    existing = conn.execute(
        "SELECT * FROM tracks WHERE video_id = ?", (video_id,)
    ).fetchone()

    if existing is None:
        with conn:
            conn.execute(
                """
                INSERT INTO tracks (
                    video_id, title_raw, channel, duration_sec, source, local_file,
                    enrich_status, tag_status, cuts_status, audio_status, playable, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 'pending', 'pending', 'pending', 1, ?)
                """,
                (video_id, title_raw, channel, duration_sec, source, local_file, now),
            )
        return

    new_local = local_file or existing["local_file"]
    new_title = title_raw or existing["title_raw"]
    new_channel = channel or existing["channel"]
    new_dur = duration_sec if duration_sec is not None else existing["duration_sec"]

    if force:
        with conn:
            conn.execute(
                """
                UPDATE tracks
                   SET title_raw = ?,
                       channel = ?,
                       duration_sec = ?,
                       source = ?,
                       local_file = ?,
                       enrich_status = 'pending',
                       tag_status = 'pending',
                       cuts_status = 'pending',
                       audio_status = 'pending',
                       updated_at = ?
                 WHERE video_id = ?
                """,
                (new_title, new_channel, new_dur, source, new_local, now, video_id),
            )
    else:
        cuts_st = existing["cuts_status"]
        audio_st = existing["audio_status"]
        if local_file and not existing["local_file"]:
            cuts_st = STATUS_PENDING
            audio_st = STATUS_PENDING
        with conn:
            conn.execute(
                """
                UPDATE tracks
                   SET title_raw = COALESCE(title_raw, ?),
                       channel = COALESCE(channel, ?),
                       duration_sec = COALESCE(duration_sec, ?),
                       local_file = ?,
                       cuts_status = ?,
                       audio_status = ?,
                       updated_at = ?
                 WHERE video_id = ?
                """,
                (new_title, new_channel, new_dur, new_local, cuts_st, audio_st, now, video_id),
            )


def enqueue_unresolved_item(
    conn: sqlite3.Connection,
    item_key: str,
    query_title: str,
    query_artist: str,
    source: str,
    local_file: Optional[str] = None,
    force: bool = False,
) -> None:
    """Queue a song name or local audio file for search.list resolution."""
    existing = conn.execute(
        "SELECT status FROM unresolved_queue WHERE item_key = ?", (item_key,)
    ).fetchone()
    if existing is None:
        with conn:
            conn.execute(
                """
                INSERT INTO unresolved_queue (
                    item_key, query_title, query_artist, source, local_file, status
                ) VALUES (?, ?, ?, ?, ?, 'pending')
                """,
                (item_key, query_title, query_artist, source, local_file),
            )
    elif force:
        with conn:
            conn.execute(
                """
                UPDATE unresolved_queue
                   SET query_title = ?,
                       query_artist = ?,
                       source = ?,
                       local_file = ?,
                       status = 'pending'
                 WHERE item_key = ?
                """,
                (query_title, query_artist, source, local_file, item_key),
            )


def get_pending_unresolved(
    conn: sqlite3.Connection,
    source: Optional[str] = None,
    limit: Optional[int] = None,
) -> List[sqlite3.Row]:
    """Fetch unresolved queue items that still need search.list resolution."""
    sql = "SELECT * FROM unresolved_queue WHERE status = 'pending'"
    params: List[Any] = []
    if source:
        sql += " AND source = ?"
        params.append(source)
    sql += " ORDER BY item_key"
    if limit is not None and limit > 0:
        sql += " LIMIT ?"
        params.append(limit)
    return conn.execute(sql, params).fetchall()


def mark_unresolved_status(conn: sqlite3.Connection, item_key: str, status: str) -> None:
    """Update the status of an item in unresolved_queue."""
    with conn:
        conn.execute(
            "UPDATE unresolved_queue SET status = ? WHERE item_key = ?",
            (status, item_key),
        )


def add_review_item(
    conn: sqlite3.Connection,
    video_id: str,
    reason: str,
    title: str = "",
    candidates: str = "",
) -> None:
    """Insert or update a row in the review table."""
    with conn:
        conn.execute(
            """
            INSERT INTO review (video_id, reason, title, candidates)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(video_id, reason) DO UPDATE SET
                title = excluded.title,
                candidates = excluded.candidates
            """,
            (video_id, reason, title, candidates),
        )


def remove_review_by_prefix(conn: sqlite3.Connection, video_id: str, reason_prefix: str) -> None:
    """Remove review entries for a video_id whose reason starts with reason_prefix."""
    with conn:
        conn.execute(
            "DELETE FROM review WHERE video_id = ? AND reason LIKE ?",
            (video_id, f"{reason_prefix}%"),
        )


def get_tracks_for_stage(
    conn: sqlite3.Connection,
    stage_col: str,
    force: bool = False,
    limit: Optional[int] = None,
    only_playable: bool = True,
) -> List[sqlite3.Row]:
    """Return tracks waiting for a given stage column ('enrich_status', 'tag_status', 'cuts_status')."""
    if stage_col not in ("enrich_status", "tag_status", "cuts_status", "audio_status"):
        raise ValueError(f"Invalid stage column: {stage_col}")

    clauses: List[str] = []
    params: List[Any] = []

    if not force:
        clauses.append(f"COALESCE({stage_col}, 'pending') != 'done'")

    if only_playable and stage_col != "enrich_status":
        clauses.append("COALESCE(playable, 1) = 1")

    where_sql = ("WHERE " + " AND ".join(clauses)) if clauses else ""
    sql = f"SELECT * FROM tracks {where_sql} ORDER BY video_id"
    if limit is not None and limit > 0:
        sql += " LIMIT ?"
        params.append(limit)
    return conn.execute(sql, params).fetchall()


def get_tracks_for_fetch_audio(
    conn: sqlite3.Connection,
    video_id: Optional[str] = None,
    force: bool = False,
    limit: Optional[int] = None,
) -> List[sqlite3.Row]:
    """Fetch playable tracks targeted by fetch-audio.

    Targets playable tracks that have no local_file, or whose waveform is null,
    or whose bpm is null (or a specific video_id if --id is given).
    """
    if video_id:
        return conn.execute(
            "SELECT * FROM tracks WHERE video_id = ?",
            (video_id.strip(),),
        ).fetchall()

    sql = """
        SELECT * FROM tracks
         WHERE COALESCE(playable, 1) = 1
           AND (
               local_file IS NULL
               OR TRIM(local_file) = ''
               OR waveform_json IS NULL
               OR bpm IS NULL
               OR COALESCE(audio_status, 'pending') != 'done'
           )
         ORDER BY COALESCE(energy, 5) DESC, video_id ASC
    """
    rows = conn.execute(sql).fetchall()
    if limit is not None and limit > 0 and force:
        return rows[: int(limit)]
    return rows


def get_all_tracks(conn: sqlite3.Connection) -> List[sqlite3.Row]:
    """Return all tracks ordered by video_id."""
    return conn.execute("SELECT * FROM tracks ORDER BY video_id").fetchall()


def get_all_reviews(conn: sqlite3.Connection) -> List[sqlite3.Row]:
    """Return all rows from the review table."""
    return conn.execute("SELECT * FROM review ORDER BY video_id, reason").fetchall()


def load_overrides(overrides_path: Path = OVERRIDES_PATH) -> Dict[str, Any]:
    """Load manual overrides from overrides.json if it exists."""
    if not overrides_path.is_file():
        return {}
    try:
        data = json.loads(overrides_path.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            if "tracks" in data and isinstance(data["tracks"], dict):
                return data["tracks"]
            return {k: v for k, v in data.items() if not k.startswith("_") and isinstance(v, dict)}
    except Exception as exc:
        log_error("Failed to parse overrides.json", exc)
    return {}


def get_stage_counts(conn: sqlite3.Connection) -> Dict[str, Any]:
    """Compute counts per stage and waiting queues for the status command."""
    total_tracks = conn.execute("SELECT COUNT(*) FROM tracks").fetchone()[0]
    playable_tracks = conn.execute(
        "SELECT COUNT(*) FROM tracks WHERE COALESCE(playable, 1) = 1"
    ).fetchone()[0]
    unplayable_tracks = conn.execute(
        "SELECT COUNT(*) FROM tracks WHERE COALESCE(playable, 1) = 0"
    ).fetchone()[0]
    with_local = conn.execute(
        "SELECT COUNT(*) FROM tracks WHERE local_file IS NOT NULL AND TRIM(local_file) != ''"
    ).fetchone()[0]

    def _count_stage(col: str, only_playable: bool = True) -> Dict[str, int]:
        play_clause = "AND COALESCE(playable, 1) = 1" if only_playable else ""
        done = conn.execute(
            f"SELECT COUNT(*) FROM tracks WHERE {col} = 'done' {play_clause}"
        ).fetchone()[0]
        pending = conn.execute(
            f"SELECT COUNT(*) FROM tracks WHERE COALESCE({col}, 'pending') = 'pending' {play_clause}"
        ).fetchone()[0]
        failed = conn.execute(
            f"SELECT COUNT(*) FROM tracks WHERE {col} = 'failed' {play_clause}"
        ).fetchone()[0]
        return {"done": int(done), "pending": int(pending), "failed": int(failed)}

    audio_done = conn.execute(
        """
        SELECT COUNT(*) FROM tracks
         WHERE COALESCE(playable, 1) = 1
           AND (audio_status = 'done' OR (waveform_json IS NOT NULL AND bpm IS NOT NULL))
        """
    ).fetchone()[0]
    audio_failed = conn.execute(
        "SELECT COUNT(*) FROM tracks WHERE COALESCE(playable, 1) = 1 AND audio_status = 'failed'"
    ).fetchone()[0]
    audio_pending = conn.execute(
        """
        SELECT COUNT(*) FROM tracks
         WHERE COALESCE(playable, 1) = 1
           AND COALESCE(audio_status, 'pending') != 'done'
           AND COALESCE(audio_status, 'pending') != 'failed'
           AND (waveform_json IS NULL OR bpm IS NULL)
        """
    ).fetchone()[0]
    missing_waveform = conn.execute(
        "SELECT COUNT(*) FROM tracks WHERE COALESCE(playable, 1) = 1 AND waveform_json IS NULL"
    ).fetchone()[0]

    unresolved_pending = conn.execute(
        "SELECT COUNT(*) FROM unresolved_queue WHERE status = 'pending'"
    ).fetchone()[0]
    unresolved_done = conn.execute(
        "SELECT COUNT(*) FROM unresolved_queue WHERE status = 'done'"
    ).fetchone()[0]
    unresolved_failed = conn.execute(
        "SELECT COUNT(*) FROM unresolved_queue WHERE status = 'failed'"
    ).fetchone()[0]

    review_count = conn.execute("SELECT COUNT(*) FROM review").fetchone()[0]
    review_tracks = conn.execute("SELECT COUNT(DISTINCT video_id) FROM review").fetchone()[0]

    return {
        "total": int(total_tracks),
        "total_tracks": int(total_tracks),
        "playable": int(playable_tracks),
        "playable_tracks": int(playable_tracks),
        "unplayable": int(unplayable_tracks),
        "unplayable_tracks": int(unplayable_tracks),
        "with_local": int(with_local),
        "enrich": _count_stage("enrich_status", only_playable=False),
        "tag": _count_stage("tag_status", only_playable=True),
        "cuts": _count_stage("cuts_status", only_playable=True),
        "audio": {
            "done": int(audio_done),
            "pending": int(audio_pending),
            "failed": int(audio_failed),
            "missing_waveform": int(missing_waveform),
        },
        "unresolved": {
            "pending": int(unresolved_pending),
            "done": int(unresolved_done),
            "failed": int(unresolved_failed),
        },
        "review_count": int(review_count),
        "review_items": int(review_count),
        "review_tracks": int(review_tracks),
    }
