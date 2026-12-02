"""Tamasha Library CLI: ingest, enrich, tag, cuts, fetch-audio, export, validate, preview, run-all, status, serve."""

from __future__ import annotations

import argparse
import functools
import http.server
import socketserver
import sys
import webbrowser
from pathlib import Path
from typing import List, Optional

from dotenv import load_dotenv

import cuts
import db
import export
import quota
import resolve
import tag
import youtube


def add_common_flags(parser: argparse.ArgumentParser) -> None:
    """Add global flags (--limit, --force, --dry-run, budgets, --analyzer-path, --fast) to a subparser."""
    parser.add_argument(
        "--limit",
        type=int,
        default=None,
        help="Process at most N songs in each stage (useful for test runs).",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Re-run the stage even for songs already marked done.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print what would happen without spending API quota or writing changes.",
    )
    parser.add_argument(
        "--search-budget",
        type=int,
        default=quota.DEFAULT_SEARCH_BUDGET,
        help=f"Max YouTube search.list calls per day (default: {quota.DEFAULT_SEARCH_BUDGET}).",
    )
    parser.add_argument(
        "--video-budget-hours",
        type=float,
        default=quota.DEFAULT_VIDEO_BUDGET_HOURS,
        help=f"Max Gemini YouTube video analysis hours per day (default: {quota.DEFAULT_VIDEO_BUDGET_HOURS}).",
    )
    parser.add_argument(
        "--analyzer-path",
        type=str,
        default=cuts.DEFAULT_ANALYZER_PATH,
        help=f"Path to sibling naux-analyzer folder (default: {cuts.DEFAULT_ANALYZER_PATH}).",
    )
    parser.add_argument(
        "--fast",
        action="store_true",
        help="Fast prototype mode: skip slow Gemini video/tag calls and build a playable set immediately.",
    )


def add_ingest_source_flags(parser: argparse.ArgumentParser) -> None:
    """Add ingest source flags (--playlist, --names, --folder) to a subparser."""
    parser.add_argument(
        "--playlist",
        action="append",
        dest="playlists",
        default=[],
        metavar="URL_OR_ID",
        help="YouTube playlist URL or playlist ID (can be passed multiple times).",
    )
    parser.add_argument(
        "--names",
        type=str,
        default=None,
        metavar="FILE",
        help="Path to text file with one song per line ('Title - Artist').",
    )
    parser.add_argument(
        "--folder",
        type=str,
        default=None,
        metavar="DIR",
        help="Path to local music folder to recursively scan (mp3/m4a/flac/wav).",
    )


def build_parser() -> argparse.ArgumentParser:
    """Build the top-level CLI argument parser."""
    parser = argparse.ArgumentParser(
        prog="tamasha.py",
        description="Tamasha Library Builder — ingest, enrich, tag, cut, fetch-audio, validate, and export party DJ tracks.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    # ingest
    p_ingest = subparsers.add_parser(
        "ingest",
        help="Ingest songs from YouTube playlists, a names text file, or a local audio folder.",
    )
    add_ingest_source_flags(p_ingest)
    add_common_flags(p_ingest)

    # enrich
    p_enrich = subparsers.add_parser(
        "enrich",
        help="Fetch duration, channel, embeddable, privacy, and region restrictions via videos.list.",
    )
    add_common_flags(p_enrich)

    # tag
    p_tag = subparsers.add_parser(
        "tag",
        help="Classify playable tracks with Gemini 2.5 Flash (title, artist, language, kind, energy, vibes).",
    )
    add_common_flags(p_tag)

    # cuts
    p_cuts = subparsers.add_parser(
        "cuts",
        help="Choose IN and OUT cut points per track (manual -> local audio -> Gemini video -> default).",
    )
    add_common_flags(p_cuts)

    # fetch-audio
    p_fetch_audio = subparsers.add_parser(
        "fetch-audio",
        help="Download audio with yt-dlp, compute 600-pt full waveform, BPM + confidence, and rank-normalized energy.",
    )
    p_fetch_audio.add_argument(
        "--limit",
        type=int,
        default=None,
        help="Process at most N songs.",
    )
    p_fetch_audio.add_argument(
        "--id",
        dest="video_id",
        type=str,
        default=None,
        metavar="VIDEO_ID",
        help="Target a single specific YouTube video ID.",
    )
    p_fetch_audio.add_argument(
        "--force",
        action="store_true",
        help="Re-analyse tracks even if already marked done.",
    )
    p_fetch_audio.add_argument(
        "--keep-audio",
        action="store_true",
        help="Keep mono 22050 Hz WAV files in data\\audio_cache\\{video_id}.wav after analysis.",
    )
    p_fetch_audio.add_argument(
        "--recut",
        action="store_true",
        help="Recompute IN/OUT cuts using local audio analyzer for tracks whose cut source is 'gemini' or 'default' (and not high confidence / manual).",
    )
    p_fetch_audio.add_argument(
        "--dry-run",
        action="store_true",
        help="Print how many tracks would be analysed without downloading.",
    )
    p_fetch_audio.add_argument(
        "--analyzer-path",
        type=str,
        default=cuts.DEFAULT_ANALYZER_PATH,
        help=f"Path to sibling naux-analyzer folder (default: {cuts.DEFAULT_ANALYZER_PATH}).",
    )

    # export
    p_export = subparsers.add_parser(
        "export",
        help="Write out/library.json (v2), out/report.md, out/needs_review.csv, and out/index.html.",
    )
    add_common_flags(p_export)

    # validate
    p_validate = subparsers.add_parser(
        "validate",
        help="Validate out/library.json against v2 schema and print waveform/BPM coverage summary.",
    )
    p_validate.add_argument(
        "--file",
        type=str,
        default=str(export.LIBRARY_JSON_PATH),
        help=f"Path to library.json to validate (default: {export.LIBRARY_JSON_PATH}).",
    )

    # preview
    p_preview = subparsers.add_parser(
        "preview",
        help="Render a diagnostic PNG waveform + cut preview plot for a track (out/preview_<id>.png).",
    )
    p_preview.add_argument(
        "--id",
        dest="video_id",
        type=str,
        required=True,
        metavar="VIDEO_ID",
        help="YouTube video ID to render.",
    )

    # run-all
    p_run_all = subparsers.add_parser(
        "run-all",
        help="Optionally ingest sources, then run enrich, tag, cuts, and export in order.",
    )
    add_ingest_source_flags(p_run_all)
    add_common_flags(p_run_all)

    # status
    p_status = subparsers.add_parser(
        "status",
        help="Print counts per stage, today's quota usage, and how many songs are waiting.",
    )
    add_common_flags(p_status)

    # serve
    p_serve = subparsers.add_parser(
        "serve",
        help="Export and launch the Tamasha Party DJ Mixing Desk web app in your browser on localhost.",
    )
    p_serve.add_argument(
        "--port",
        type=int,
        default=8080,
        help="Local HTTP port to serve out/ on (default: 8080; YouTube embeds require http://localhost).",
    )
    add_ingest_source_flags(p_serve)
    add_common_flags(p_serve)

    return parser


def execute_ingest(conn, args: argparse.Namespace, require_source: bool = True) -> int:
    """Execute the ingest stage for any provided sources (--playlist, --names, --folder)."""
    playlists: List[str] = args.playlists or []
    names_path: Optional[Path] = Path(args.names) if args.names else None
    folder_path: Optional[Path] = Path(args.folder) if args.folder else None

    pending_unresolved = db.get_pending_unresolved(conn)
    if not playlists and not names_path and not folder_path:
        if require_source and not pending_unresolved:
            print(
                "Error: 'ingest' requires at least one source (--playlist, --names, or --folder).",
                file=sys.stderr,
            )
            sys.exit(1)
        if not pending_unresolved:
            return 0

    total_ingested = 0
    remaining_limit = args.limit

    if playlists:
        count = resolve.ingest_playlists(
            conn=conn,
            playlists=playlists,
            limit=remaining_limit,
            force=args.force,
            dry_run=args.dry_run,
        )
        total_ingested += count
        if remaining_limit is not None:
            remaining_limit = max(0, remaining_limit - count)

    if names_path:
        resolve.queue_names_file(conn, names_path, force=args.force)

    if folder_path:
        resolve.queue_audio_folder(conn, folder_path, force=args.force)

    if names_path or folder_path or pending_unresolved:
        if remaining_limit is None or remaining_limit > 0:
            accepted, _ = resolve.resolve_pending_items(
                conn=conn,
                limit=remaining_limit,
                search_budget=args.search_budget,
                force=args.force,
                dry_run=args.dry_run,
            )
            total_ingested += accepted

    if not args.dry_run:
        print(f"Ingest stage complete: {total_ingested} track(s) processed.")
    return total_ingested


def execute_enrich(conn, args: argparse.Namespace) -> int:
    """Execute the enrich stage."""
    count = resolve.run_enrich_stage(
        conn=conn,
        limit=args.limit,
        force=args.force,
        dry_run=args.dry_run,
    )
    if count > 0 and not args.dry_run:
        print(f"Enrich stage complete: {count} track(s) enriched.")
    return count


def execute_tag(conn, args: argparse.Namespace) -> int:
    """Execute the tag stage."""
    count = tag.run_tag_stage(
        conn=conn,
        limit=args.limit,
        force=args.force,
        dry_run=args.dry_run,
        fast=getattr(args, "fast", False),
    )
    if count > 0 and not args.dry_run:
        print(f"Tag stage complete: {count} track(s) tagged.")
    return count


def execute_cuts(conn, args: argparse.Namespace) -> int:
    """Execute the cuts stage."""
    count = cuts.run_cuts_stage(
        conn=conn,
        limit=args.limit,
        force=args.force,
        dry_run=args.dry_run,
        video_budget_hours=args.video_budget_hours,
        analyzer_path=args.analyzer_path,
        fast=getattr(args, "fast", False),
    )
    if count > 0 and not args.dry_run:
        print(f"Cuts stage complete: {count} track(s) cut.")
    return count


def execute_fetch_audio(conn, args: argparse.Namespace) -> None:
    """Execute the fetch-audio stage."""
    clean_vid = youtube.extract_video_id(args.video_id) if args.video_id else None
    cuts.run_fetch_audio_stage(
        conn=conn,
        limit=args.limit,
        video_id=clean_vid or args.video_id,
        force=args.force,
        keep_audio=args.keep_audio,
        recut=args.recut,
        dry_run=args.dry_run,
        analyzer_path=args.analyzer_path,
    )


def execute_export(conn, args: argparse.Namespace) -> None:
    """Execute the export stage."""
    export.run_export_stage(conn=conn, dry_run=args.dry_run)


def print_status(conn, args: argparse.Namespace) -> None:
    """Print counts per stage, today's quota usage, and how many songs are waiting."""
    counts = db.get_stage_counts(conn)
    usage = quota.get_today_summary(conn)

    yt_units = int(usage.get(quota.KIND_YOUTUBE_UNITS, 0))
    yt_searches = int(usage.get(quota.KIND_YOUTUBE_SEARCHES, 0))
    yt_playlist = int(usage.get(quota.KIND_YOUTUBE_PLAYLIST_CALLS, 0))
    yt_videos = int(usage.get(quota.KIND_YOUTUBE_VIDEOS_CALLS, 0))
    gem_tags = int(usage.get(quota.KIND_GEMINI_TAG_CALLS, 0))
    gem_vid_sec = float(usage.get(quota.KIND_GEMINI_VIDEO_SEC, 0.0))
    gem_vid_hours = gem_vid_sec / 3600.0
    rem_searches = max(0, int(args.search_budget) - yt_searches)
    rem_vid_hours = max(0.0, float(args.video_budget_hours) - gem_vid_hours)

    print("=== Tamasha Library Status ===")
    print(f"Database             : {db.DB_PATH}")
    print(f"Total tracks         : {counts['total']}")
    print(f"  Playable           : {counts['playable']}")
    print(f"  Unplayable         : {counts['unplayable']}")
    print(f"  With local file    : {counts['with_local']}")
    print(f"  Flagged for review : {counts['review_tracks']} track(s) ({counts['review_items']} reason(s))")
    print(f"  Unresolved queue   : {counts['unresolved']['pending']} waiting | {counts['unresolved']['done']} done | {counts['unresolved']['failed']} failed")
    print()
    print("=== Stage Progress ===")
    print(
        f"  Enrich stage       : {counts['enrich']['done']:4d} done | "
        f"{counts['enrich']['pending']:4d} waiting | {counts['enrich']['failed']:4d} failed"
    )
    print(
        f"  Tag stage          : {counts['tag']['done']:4d} done | "
        f"{counts['tag']['pending']:4d} waiting | {counts['tag']['failed']:4d} failed"
    )
    print(
        f"  Cuts stage         : {counts['cuts']['done']:4d} done | "
        f"{counts['cuts']['pending']:4d} waiting | {counts['cuts']['failed']:4d} failed"
    )
    print(
        f"  Audio stage        : {counts['audio']['done']:4d} done | "
        f"{counts['audio']['pending']:4d} waiting | {counts['audio']['failed']:4d} failed "
        f"(missing waveform: {counts['audio']['missing_waveform']})"
    )
    print()
    print(f"=== Today's Quota Usage ({quota.today_str()}) ===")
    print(
        f"  YouTube search.list: {yt_searches} / {args.search_budget} searches "
        f"({rem_searches} remaining; ~{yt_searches * quota.COST_SEARCH_LIST} units)"
    )
    print(f"  YouTube playlist   : {yt_playlist} call(s) ({yt_playlist} units)")
    print(f"  YouTube videos.list: {yt_videos} call(s) ({yt_videos} units)")
    print(f"  YouTube total units: {yt_units} / {quota.YOUTUBE_DAILY_QUOTA_UNITS} units")
    print(f"  Gemini tag batches : {gem_tags} call(s)")
    print(
        f"  Gemini video cuts  : {gem_vid_hours:.2f}h / {args.video_budget_hours:.2f}h "
        f"({rem_vid_hours:.2f}h remaining)"
    )


def execute_serve(conn, args: argparse.Namespace) -> None:
    """Optionally ingest/process in fast mode, export out/index.html, and serve on http://localhost:<port>."""
    if args.playlists or args.names or args.folder:
        args.fast = True
        execute_ingest(conn, args, require_source=False)
        execute_enrich(conn, args)
        execute_tag(conn, args)
        execute_cuts(conn, args)

    export.run_export_stage(conn=conn, dry_run=False)

    port = int(args.port)
    out_dir = str(export.OUT_DIR.resolve())
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=out_dir)

    url = f"http://localhost:{port}/index.html"
    print(f"\nTamasha Party DJ Mixing Desk is live at: {url}")
    print("Press Ctrl+C to stop the server.\n")
    try:
        webbrowser.open(url)
    except Exception:
        pass

    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(("127.0.0.1", port), handler) as httpd:
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nShutting down Tamasha server.")


def main(argv: Optional[List[str]] = None) -> int:
    """Main entry point for tamasha.py."""
    load_dotenv()
    parser = build_parser()
    args = parser.parse_args(argv)

    conn = db.get_connection()
    try:
        if args.command == "ingest":
            execute_ingest(conn, args, require_source=True)
        elif args.command == "enrich":
            execute_enrich(conn, args)
        elif args.command == "tag":
            execute_tag(conn, args)
        elif args.command == "cuts":
            execute_cuts(conn, args)
        elif args.command == "fetch-audio":
            execute_fetch_audio(conn, args)
        elif args.command == "export":
            execute_export(conn, args)
        elif args.command == "validate":
            export.run_validate_stage(conn, library_path=Path(args.file))
        elif args.command == "preview":
            clean_vid = youtube.extract_video_id(args.video_id) or args.video_id
            export.run_preview_stage(conn, video_id=clean_vid)
        elif args.command == "run-all":
            execute_ingest(conn, args, require_source=False)
            execute_enrich(conn, args)
            execute_tag(conn, args)
            execute_cuts(conn, args)
            execute_export(conn, args)
        elif args.command == "status":
            print_status(conn, args)
        elif args.command == "serve":
            execute_serve(conn, args)
        else:
            parser.print_help()
            return 1
    finally:
        conn.close()

    return 0


if __name__ == "__main__":
    sys.exit(main())
