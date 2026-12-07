"""yt-dlp lookups shared by the providers."""

import logging
import threading
from datetime import date, datetime, timezone
from typing import Optional
from urllib.parse import urlparse

import yt_dlp
from yt_dlp.networking.impersonate import ImpersonateTarget

logger = logging.getLogger(__name__)

# The cookie file yt-dlp reads, set by cli.py from its input; None means no cookies
COOKIE_FILE: Optional[str] = None


class ListError(Exception):
    """
    A channel's videos couldn't be listed: the platform was unreachable or
    answered with something other than its listing. A check that gets
    this failed, which is not the same as finding no new videos.
    """


class YoutubeDL(yt_dlp.YoutubeDL):
    """
    yt-dlp that reads the cookie file but never writes it back: the file
    is the user's export, read by every check and download at once.
    """

    def save_cookies(self):
        pass


def base_opts() -> dict:
    """Base yt-dlp options with Cloudflare bypass, and the cookie file when one is set."""
    opts = {
        'quiet': True,
        'no_warnings': True,
        # Stdout carries the helper's one JSON document: yt-dlp logs go to stderr
        'logger': logging.getLogger('yt_dlp'),
        'extract_flat': False,
        # Only sites yt-dlp knows: its generic extractor would fetch any
        # address it is given, including ones on the local network
        'allowed_extractors': ['default', '-generic'],
        'impersonate': ImpersonateTarget.from_str('chrome'),
        # PO tokens are for YouTube, which the helper never reads
        'extractor_args': {'youtube': {'fetch_pot': ['never']}},
    }
    if COOKIE_FILE:
        opts['cookiefile'] = COOKIE_FILE
    return opts


def extract(url: str, timeout_seconds: int = 30, **extra_opts) -> Optional[dict]:
    """yt-dlp's info for a URL without downloading, or None on error or timeout."""
    opts = base_opts() | extra_opts
    opts['socket_timeout'] = timeout_seconds

    outcome = {}

    def _extract():
        try:
            with YoutubeDL(opts) as ydl:
                outcome['info'] = ydl.extract_info(url, download=False)
        except Exception as e:  # noqa: BLE001  (yt-dlp raises many kinds)
            outcome['error'] = e

    # A daemon thread, not a ThreadPoolExecutor: the interpreter joins executor
    # workers at exit, so a timed-out extraction would keep this process (and
    # Node, which waits for it to exit) alive until yt-dlp gave up on its own.
    thread = threading.Thread(target=_extract, daemon=True)
    thread.start()
    thread.join(timeout_seconds)
    if thread.is_alive():
        logger.warning(f'Timeout extracting channel info from {url}')
        return None
    if 'error' in outcome:
        logger.error(f'Error extracting channel info from {url}: {outcome["error"]}')
        return None
    return outcome.get('info')


def channel_info(url: str) -> Optional[dict]:
    """A channel or playlist's own info (name, IDs, artwork) without listing its videos, or None on error."""
    opts = base_opts() | {'extract_flat': True, 'playlist_items': '0'}
    try:
        with YoutubeDL(opts) as ydl:
            return ydl.extract_info(url, download=False)
    except Exception as e:
        logger.error(f'Error reading channel info from {url}: {e}')
        return None


def channel_id_from_url(url: str) -> Optional[str]:
    """Extract channel identifier from a channel URL.

    Works for both Rumble and YouTube channel URLs:
    - https://rumble.com/c/ChannelName -> ChannelName
    - https://rumble.com/user/UserName -> UserName
    - https://www.youtube.com/channel/UC... -> UC...
    - https://www.youtube.com/@handle -> @handle
    """
    if not url:
        return None
    try:
        parsed = urlparse(url)
        path = parsed.path.strip('/')
        parts = path.split('/')
        if len(parts) >= 2 and parts[0] in ('c', 'user', 'channel'):
            return parts[1]
        if parts and parts[-1].startswith('@'):
            return parts[-1]
    except Exception:
        pass
    return None


def seconds(value) -> Optional[int]:
    """A duration in whole seconds; yt-dlp gives fractions on some sites."""
    return None if value is None else round(value)


def parse_date(date_str: str) -> Optional[date]:
    """Parse yt-dlp date format (YYYYMMDD)."""
    if not date_str:
        return None
    try:
        return datetime.strptime(date_str, '%Y%m%d').date()
    except ValueError:
        return None


def published_at(info: dict) -> Optional[datetime]:
    """
    When a video went public, in UTC (naive, like the database's other
    times), or None when yt-dlp has no time of day for it. A premiere or
    past live stream's start time wins over its page's upload time, which
    can be the day it was scheduled.
    """
    stamp = info.get('release_timestamp') or info.get('timestamp')
    if not stamp:
        return None
    try:
        return datetime.fromtimestamp(stamp, timezone.utc).replace(tzinfo=None)
    except (OverflowError, OSError, ValueError):
        return None


def video_metadata(url: str) -> Optional[dict]:
    """Get metadata for a single video without downloading."""
    opts = base_opts()

    try:
        with YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=False)
            return video_from_info(info, url) if info else None
    except Exception as e:
        logger.error(f'Error getting video metadata for {url}: {e}')
        return None


# yt-dlp extractors whose videos are platform clips (content type clip)
CLIP_EXTRACTORS = {'TwitchClips', 'KickClip'}


def video_from_info(info: dict, url: str) -> dict:
    """A video's metadata, and the channel it is on, from yt-dlp's info for it."""
    channel_url = info.get('channel_url') or info.get('uploader_url')
    return {
        'video_id': info.get('id'),
        'title': info.get('title'),
        'url': info.get('webpage_url') or url,
        'duration': seconds(info.get('duration')),
        'upload_date': parse_date(info.get('upload_date')),
        'published_at': published_at(info),
        'thumbnail_url': info.get('thumbnail'),
        'live_status': info.get('live_status'),
        'availability': info.get('availability'),
        'view_count': info.get('view_count'),
        'description': info.get('description'),
        'content_type': 'clip' if info.get('extractor_key') in CLIP_EXTRACTORS else None,
        'channel_name': info.get('channel') or info.get('uploader'),
        'channel_url': channel_url,
        'channel_id': (
            info.get('channel_id')
            or info.get('uploader_id')
            or channel_id_from_url(channel_url or '')
        ),
    }


def _flat_listing(url: str, max_items: int) -> dict:
    """A channel or playlist page's entries without a request per entry. Raises ListError."""
    opts = base_opts()
    opts['extract_flat'] = True
    opts['playlist_items'] = f'1-{max_items}'

    try:
        with YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=False)
    except Exception as e:
        raise ListError(f'yt-dlp could not list {url}: {e}') from e
    if not info:
        raise ListError(f'yt-dlp returned nothing for {url}')
    return info


def playlist_entries(url: str, max_videos: int) -> list:
    """A playlist's videos in the playlist's order. Raises ListError."""
    videos = []
    for entry in _flat_listing(url, max_videos).get('entries', []):
        if entry and entry.get('id') and entry.get('_type') != 'playlist':
            thumbnails = entry.get('thumbnails') or []
            videos.append({
                'video_id': entry['id'],
                'title': entry.get('title'),
                'url': entry.get('url') or entry.get('webpage_url'),
                'duration': seconds(entry.get('duration')),
                'thumbnail': thumbnails[-1].get('url') if thumbnails else entry.get('thumbnail'),
                'channel_name': entry.get('channel') or entry.get('uploader'),
            })
    return videos


def channel_playlists(playlists_url: str, max_playlists: int = 200) -> list:
    """The playlists on a channel's playlists page. Raises ListError."""
    playlists = []
    for entry in _flat_listing(playlists_url, max_playlists).get('entries', []):
        if entry and entry.get('id') and entry.get('url'):
            thumbnails = entry.get('thumbnails') or []
            playlists.append({
                'playlist_id': entry['id'],
                'title': entry.get('title'),
                'url': entry['url'],
                'thumbnail': thumbnails[-1].get('url') if thumbnails else None,
            })
    return playlists


def channel_videos(channel_url: str, max_videos: int = 50) -> list:
    """Get list of videos from a channel."""
    info = _flat_listing(channel_url, max_videos)

    videos = []
    for entry in info.get('entries', []):
        # Channel pages can list their tabs or playlists, which aren't videos
        if entry and entry.get('_type') != 'playlist':
            video_url = entry.get('url') or entry.get('webpage_url')
            videos.append({
                'video_id': entry.get('id'),
                'title': entry.get('title'),
                'url': video_url,
                'duration': seconds(entry.get('duration')),
                'thumbnail_url': entry.get('thumbnail'),
                'upload_date': parse_date(entry.get('upload_date')),
                'published_at': published_at(entry),
                'live_status': entry.get('live_status'),
                'availability': entry.get('availability'),
                'view_count': entry.get('view_count'),
            })
    return videos

