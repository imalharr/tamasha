"""Daily API quota and Gemini video duration budget tracking."""

from __future__ import annotations

import sqlite3
from datetime import date
from typing import Dict

# Quota constants
DEFAULT_SEARCH_BUDGET: int = 90  # searches per day (100 units each = 9,000 units)
YOUTUBE_DAILY_QUOTA_UNITS: int = 10000
COST_SEARCH_LIST: int = 100
COST_PLAYLIST_ITEMS_LIST: int = 1
COST_VIDEOS_LIST: int = 1

DEFAULT_VIDEO_BUDGET_HOURS: float = 7.5  # Gemini free tier allows ~8h/day

KIND_YOUTUBE_UNITS: str = "youtube_units"
KIND_YOUTUBE_SEARCHES: str = "youtube_searches"
KIND_YOUTUBE_PLAYLIST_CALLS: str = "youtube_playlist_calls"
KIND_YOUTUBE_VIDEOS_CALLS: str = "youtube_videos_calls"
KIND_GEMINI_TAG_CALLS: str = "gemini_tag_calls"
KIND_GEMINI_VIDEO_CALLS: str = "gemini_video_calls"
KIND_GEMINI_VIDEO_SEC: str = "gemini_video_sec"

SEARCH_BUDGET_MSG: str = "Search budget used for today, run again tomorrow"


def today_str() -> str:
    """Return today's local date in YYYY-MM-DD format."""
    return date.today().isoformat()


def get_usage(conn: sqlite3.Connection, kind: str, day: str | None = None) -> float:
    """Return the recorded usage amount for a given day and kind."""
    target_day = day or today_str()
    row = conn.execute(
        "SELECT amount FROM usage WHERE day = ? AND kind = ?",
        (target_day, kind),
    ).fetchone()
    return float(row["amount"]) if row else 0.0


def add_usage(
    conn: sqlite3.Connection,
    kind: str,
    amount: float,
    day: str | None = None,
) -> float:
    """Increment usage amount for a given day and kind, returning the new total."""
    target_day = day or today_str()
    with conn:
        conn.execute(
            """
            INSERT INTO usage (day, kind, amount)
            VALUES (?, ?, ?)
            ON CONFLICT(day, kind) DO UPDATE SET
                amount = usage.amount + excluded.amount
            """,
            (target_day, kind, float(amount)),
        )
    return get_usage(conn, kind, target_day)


def set_usage(
    conn: sqlite3.Connection,
    kind: str,
    amount: float,
    day: str | None = None,
) -> None:
    """Set usage amount for a given day and kind to a specific value."""
    target_day = day or today_str()
    with conn:
        conn.execute(
            """
            INSERT INTO usage (day, kind, amount)
            VALUES (?, ?, ?)
            ON CONFLICT(day, kind) DO UPDATE SET
                amount = excluded.amount
            """,
            (target_day, kind, float(amount)),
        )


def can_spend_search(conn: sqlite3.Connection, search_budget: int = DEFAULT_SEARCH_BUDGET) -> bool:
    """Return True if today's search count is strictly below search_budget."""
    used_searches = get_usage(conn, KIND_YOUTUBE_SEARCHES)
    return used_searches < search_budget


def record_search_call(conn: sqlite3.Connection) -> None:
    """Record 1 YouTube search.list call (100 quota units)."""
    add_usage(conn, KIND_YOUTUBE_SEARCHES, 1.0)
    add_usage(conn, KIND_YOUTUBE_UNITS, float(COST_SEARCH_LIST))


def mark_search_quota_exhausted(
    conn: sqlite3.Connection, search_budget: int = DEFAULT_SEARCH_BUDGET
) -> None:
    """Mark today's search budget as exhausted when quotaExceeded is returned."""
    used = get_usage(conn, KIND_YOUTUBE_SEARCHES)
    if used < search_budget:
        set_usage(conn, KIND_YOUTUBE_SEARCHES, float(search_budget))


def record_playlist_call(conn: sqlite3.Connection) -> None:
    """Record 1 YouTube playlistItems.list call (1 quota unit)."""
    add_usage(conn, KIND_YOUTUBE_PLAYLIST_CALLS, 1.0)
    add_usage(conn, KIND_YOUTUBE_UNITS, float(COST_PLAYLIST_ITEMS_LIST))


def record_videos_call(conn: sqlite3.Connection) -> None:
    """Record 1 YouTube videos.list call (1 quota unit)."""
    add_usage(conn, KIND_YOUTUBE_VIDEOS_CALLS, 1.0)
    add_usage(conn, KIND_YOUTUBE_UNITS, float(COST_VIDEOS_LIST))


def record_gemini_tag_call(conn: sqlite3.Connection) -> None:
    """Record 1 Gemini text tagging batch request."""
    add_usage(conn, KIND_GEMINI_TAG_CALLS, 1.0)


def can_spend_video_seconds(
    conn: sqlite3.Connection,
    duration_sec: int | float,
    video_budget_hours: float = DEFAULT_VIDEO_BUDGET_HOURS,
) -> bool:
    """Return True if adding duration_sec stays within video_budget_hours for today."""
    used_sec = get_usage(conn, KIND_GEMINI_VIDEO_SEC)
    budget_sec = float(video_budget_hours) * 3600.0
    return (used_sec + float(duration_sec)) <= budget_sec


def record_gemini_video_call(conn: sqlite3.Connection, duration_sec: int | float) -> None:
    """Record 1 Gemini YouTube video analysis request and its video duration in seconds."""
    add_usage(conn, KIND_GEMINI_VIDEO_CALLS, 1.0)
    add_usage(conn, KIND_GEMINI_VIDEO_SEC, float(duration_sec))


def get_today_summary(conn: sqlite3.Connection) -> Dict[str, float]:
    """Return a dictionary summarizing all quota usage metrics for today."""
    day = today_str()
    rows = conn.execute("SELECT kind, amount FROM usage WHERE day = ?", (day,)).fetchall()
    data = {
        KIND_YOUTUBE_UNITS: 0.0,
        KIND_YOUTUBE_SEARCHES: 0.0,
        KIND_YOUTUBE_PLAYLIST_CALLS: 0.0,
        KIND_YOUTUBE_VIDEOS_CALLS: 0.0,
        KIND_GEMINI_TAG_CALLS: 0.0,
        KIND_GEMINI_VIDEO_CALLS: 0.0,
        KIND_GEMINI_VIDEO_SEC: 0.0,
    }
    for r in rows:
        data[r["kind"]] = float(r["amount"])
    return data
