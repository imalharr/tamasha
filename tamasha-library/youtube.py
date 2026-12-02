"""YouTube Data API v3 wrapper with quota accounting and error handling."""

from __future__ import annotations

import os
import re
import sqlite3
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qs, urlparse

import isodate
from dotenv import load_dotenv
from googleapiclient.discovery import Resource, build
from googleapiclient.errors import HttpError

import quota

# YouTube API constants
YOUTUBE_API_SERVICE_NAME: str = "youtube"
YOUTUBE_API_VERSION: str = "v3"
PLAYLIST_PAGE_SIZE: int = 50
VIDEOS_BATCH_SIZE: int = 50
SEARCH_MAX_RESULTS: int = 5
SEARCH_CATEGORY_MUSIC: str = "10"
SEARCH_REGION_CODE: str = "IN"

VIDEO_ID_REGEX = re.compile(r"^[A-Za-z0-9_-]{11}$")
PLAYLIST_ID_REGEX = re.compile(r"^[A-Za-z0-9_-]{13,64}$")


class QuotaExceededError(Exception):
    """Raised when the YouTube API returns quotaExceeded or dailyLimitExceeded."""


def get_youtube_client(api_key: Optional[str] = None) -> Resource:
    """Build and return a YouTube Data API v3 client using YOUTUBE_API_KEY."""
    load_dotenv()
    key = api_key or os.getenv("YOUTUBE_API_KEY", "").strip()
    if not key:
        raise RuntimeError(
            "YOUTUBE_API_KEY is missing. Set it in your .env file (see .env.example)."
        )
    return build(
        YOUTUBE_API_SERVICE_NAME,
        YOUTUBE_API_VERSION,
        developerKey=key,
        cache_discovery=False,
    )


def is_quota_exceeded_error(exc: BaseException) -> bool:
    """Return True if an HttpError indicates YouTube quota exhaustion."""
    if isinstance(exc, QuotaExceededError):
        return True
    if isinstance(exc, HttpError):
        content_str = exc.content.decode("utf-8", errors="ignore") if exc.content else str(exc)
        if "quotaExceeded" in content_str or "dailyLimitExceeded" in content_str:
            return True
    return False


def extract_playlist_id(url_or_id: str) -> str:
    """Extract a YouTube playlist ID from a full URL or raw playlist ID string."""
    s = url_or_id.strip().strip("<>\"'")
    if "://" in s or "youtube.com" in s or "youtu.be" in s:
        parsed = urlparse(s)
        qs = parse_qs(parsed.query)
        if "list" in qs and qs["list"]:
            return qs["list"][0].strip().strip("<>\"'")
    if "list=" in s:
        after = s.split("list=", 1)[1]
        return after.split("&", 1)[0].strip().strip("<>\"'")
    return s


def extract_video_id(url_or_id: str) -> Optional[str]:
    """Extract an 11-character YouTube video ID from a URL or ID string."""
    s = url_or_id.strip().strip("<>\"'")
    if VIDEO_ID_REGEX.match(s):
        return s
    if "://" in s or "youtube.com" in s or "youtu.be" in s:
        parsed = urlparse(s)
        if parsed.hostname and "youtu.be" in parsed.hostname:
            cand = parsed.path.lstrip("/").split("/")[0]
            if VIDEO_ID_REGEX.match(cand):
                return cand
        qs = parse_qs(parsed.query)
        if "v" in qs and qs["v"]:
            cand = qs["v"][0].strip()
            if VIDEO_ID_REGEX.match(cand):
                return cand
    return None


def parse_iso_duration(iso_str: Optional[str]) -> int:
    """Parse an ISO 8601 duration (e.g. 'PT3M42S') into integer seconds."""
    if not iso_str:
        return 0
    try:
        dur = isodate.parse_duration(iso_str)
        return int(round(dur.total_seconds()))
    except Exception:
        return 0


def fetch_playlist_items(
    youtube: Resource,
    conn: sqlite3.Connection,
    playlist_url_or_id: str,
    limit: Optional[int] = None,
) -> List[Dict[str, str]]:
    """Read all items from a playlist via playlistItems.list (50 per page).

    Returns a list of dicts: {'video_id': ..., 'title_raw': ..., 'channel': ...}.
    """
    playlist_id = extract_playlist_id(playlist_url_or_id)
    items_out: List[Dict[str, str]] = []
    page_token: Optional[str] = None

    while True:
        try:
            req = youtube.playlistItems().list(
                part="snippet,contentDetails",
                playlistId=playlist_id,
                maxResults=PLAYLIST_PAGE_SIZE,
                pageToken=page_token,
            )
            resp = req.execute()
            quota.record_playlist_call(conn)
        except HttpError as exc:
            if is_quota_exceeded_error(exc):
                raise QuotaExceededError(str(exc)) from exc
            raise

        for item in resp.get("items", []):
            snippet = item.get("snippet", {}) or {}
            content_details = item.get("contentDetails", {}) or {}
            vid = content_details.get("videoId") or (
                snippet.get("resourceId", {}) or {}
            ).get("videoId")
            if not vid or not VIDEO_ID_REGEX.match(str(vid)):
                continue

            title = str(snippet.get("title", "")).strip()
            # Skip deleted or private placeholder titles if obvious, though enrich also checks
            channel = str(
                snippet.get("videoOwnerChannelTitle")
                or snippet.get("channelTitle")
                or ""
            ).strip()

            items_out.append(
                {
                    "video_id": str(vid),
                    "title_raw": title,
                    "channel": channel,
                }
            )
            if limit is not None and limit > 0 and len(items_out) >= limit:
                return items_out

        page_token = resp.get("nextPageToken")
        if not page_token:
            break

    return items_out


def fetch_videos_details(
    youtube: Resource,
    conn: sqlite3.Connection,
    video_ids: List[str],
) -> Dict[str, Dict[str, Any]]:
    """Fetch video details via videos.list in batches of 50.

    Retrieves title, channel, duration_sec, embeddable, privacyStatus, and regionRestriction.
    Returns a dict keyed by video_id.
    """
    result: Dict[str, Dict[str, Any]] = {}
    for start in range(0, len(video_ids), VIDEOS_BATCH_SIZE):
        batch = video_ids[start : start + VIDEOS_BATCH_SIZE]
        if not batch:
            continue
        try:
            req = youtube.videos().list(
                part="snippet,contentDetails,status",
                id=",".join(batch),
                maxResults=VIDEOS_BATCH_SIZE,
            )
            resp = req.execute()
            quota.record_videos_call(conn)
        except HttpError as exc:
            if is_quota_exceeded_error(exc):
                raise QuotaExceededError(str(exc)) from exc
            raise

        for item in resp.get("items", []):
            vid = str(item.get("id", "")).strip()
            if not vid:
                continue
            snippet = item.get("snippet", {}) or {}
            content_details = item.get("contentDetails", {}) or {}
            status = item.get("status", {}) or {}
            region_restriction = content_details.get("regionRestriction")

            result[vid] = {
                "video_id": vid,
                "title_raw": str(snippet.get("title", "")).strip(),
                "channel": str(snippet.get("channelTitle", "")).strip(),
                "duration_sec": parse_iso_duration(content_details.get("duration")),
                "embeddable": bool(status.get("embeddable", True)),
                "privacy_status": str(status.get("privacyStatus", "public")).strip(),
                "region_restriction": region_restriction
                if isinstance(region_restriction, dict)
                else None,
            }

    return result


def search_candidate_videos(
    youtube: Resource,
    conn: sqlite3.Connection,
    query: str,
    max_results: int = SEARCH_MAX_RESULTS,
) -> List[Dict[str, Any]]:
    """Search YouTube via search.list (100 units) and enrich candidates via videos.list (1 unit).

    Uses q=query, type='video', videoCategoryId='10', videoEmbeddable='true',
    regionCode='IN', maxResults=5.
    """
    try:
        req = youtube.search().list(
            part="snippet",
            q=query,
            type="video",
            videoCategoryId=SEARCH_CATEGORY_MUSIC,
            videoEmbeddable="true",
            regionCode=SEARCH_REGION_CODE,
            maxResults=max_results,
        )
        resp = req.execute()
        quota.record_search_call(conn)
    except HttpError as exc:
        if is_quota_exceeded_error(exc):
            raise QuotaExceededError(str(exc)) from exc
        raise

    candidates: List[Dict[str, Any]] = []
    candidate_ids: List[str] = []

    for item in resp.get("items", []):
        id_obj = item.get("id", {}) or {}
        vid = str(id_obj.get("videoId", "")).strip()
        if not vid or not VIDEO_ID_REGEX.match(vid):
            continue
        snippet = item.get("snippet", {}) or {}
        candidates.append(
            {
                "video_id": vid,
                "title": str(snippet.get("title", "")).strip(),
                "channel": str(snippet.get("channelTitle", "")).strip(),
                "duration_sec": 0,
                "embeddable": True,
                "privacy_status": "public",
                "region_restriction": None,
            }
        )
        candidate_ids.append(vid)

    if candidate_ids:
        details_map = fetch_videos_details(youtube, conn, candidate_ids)
        for cand in candidates:
            vid = cand["video_id"]
            if vid in details_map:
                det = details_map[vid]
                cand["title"] = det["title_raw"] or cand["title"]
                cand["channel"] = det["channel"] or cand["channel"]
                cand["duration_sec"] = det["duration_sec"]
                cand["embeddable"] = det["embeddable"]
                cand["privacy_status"] = det["privacy_status"]
                cand["region_restriction"] = det["region_restriction"]

    return candidates
