"""
Kick: channels and their past broadcasts, read from Kick's own web API.

The website's JSON API (the one yt-dlp's Kick extractors call) answers
without an account: one request names a channel, another lists every past
broadcast it still has, with start times and lengths. Kick's official
developer API needs app keys and lists no videos, so Tributary doesn't use
it. Downloads go through yt-dlp as for every other platform; live
streams are recorded with streamlink (app/live.py).
"""

import logging
import re
from datetime import timedelta
from typing import Optional
from urllib.parse import parse_qs, quote, urlparse

from curl_cffi import requests

from . import ytdlp
from .base import ListError, LiveCheckError, Provider, utc_time

logger = logging.getLogger(__name__)

API_URL = 'https://kick.com/api'
TIMEOUT_SECONDS = 20

# How long Kick keeps a past broadcast after the stream ends: 30 days on
# verified channels, 7 on the rest (Kick's help center, Oct 2026). Kick
# also caps how many it keeps (30 or 16), so busy channels lose them sooner.
KEEP_DAYS_VERIFIED = 30
KEEP_DAYS = 7

# kick.com paths that are pages of the site rather than a channel
NOT_CHANNELS = {
    'about', 'auth', 'browse', 'categories', 'category', 'community-guidelines', 'contact',
    'dashboard', 'dmca-policy', 'following', 'login', 'messages', 'privacy-policy', 'search',
    'settings', 'signup', 'subscriptions', 'terms-of-service', 'transactions', 'video', 'wallet',
}
SLUG = re.compile(r'[\w-]{1,64}')
UUID = re.compile(r'[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}')
CLIP = re.compile(r'clip_[\w-]+')


class KickProvider(Provider):
    name = 'kick'
    label = 'Kick'
    hosts = ('kick.com',)
    extractors = ('kick',)
    records_live = True
    lists_clips = True

    def clean_url(self, url):
        """Pages on kick.com without query or fragment; a ?clip= link becomes the clip's own page."""
        parsed = urlparse(url)
        path = parsed.path.rstrip('/')
        clip = (parse_qs(parsed.query).get('clip') or [''])[0]
        if CLIP.fullmatch(clip) and _slug(url):
            return f'https://kick.com/{_slug(url)}/clips/{clip}'
        return f'https://kick.com{path}'

    def url_kind(self, url):
        parts = [part for part in urlparse(url).path.split('/') if part]
        if len(parts) == 3 and parts[1] == 'videos' and UUID.fullmatch(parts[2]):
            return 'video'
        if len(parts) == 3 and parts[1] == 'clips' and CLIP.fullmatch(parts[2]):
            return 'video'
        # The channel page or one of its tabs (/videos, /clips, /about)
        if len(parts) <= 2 and _slug(url):
            return 'channel'
        return None

    def video_info(self, url):
        """
        A past broadcast as the channel's list has it, so a pasted link and
        a channel check store the same video; clips and broadcasts no longer
        listed come from yt-dlp, with the channel the link names.
        """
        slug = _slug(url)
        parts = [part for part in urlparse(url).path.split('/') if part]
        channel = _channel(slug, error=None)
        if channel and len(parts) == 3 and parts[1] == 'videos':
            entry = next((e for e in _videos(channel['slug'], error=None) or [] if (e.get('video') or {}).get('uuid') == parts[2]), None)
            if entry:
                return {**_video(entry, channel), **_channel_fields(channel)}

        video = ytdlp.video_metadata(url)
        if video and slug:
            video.update(_channel_fields(channel) if channel else {
                'channel_id': slug, 'channel_url': f'https://kick.com/{slug}'})
        return video

    def channel_from_url(self, url):
        """A channel page's name, avatar, banner and bio, stored under its slug."""
        if self.url_kind(url) != 'channel':
            return None
        channel = _channel(_slug(url), error=None)
        if not channel:
            return None
        user = channel.get('user') or {}
        return {
            'name': user.get('username') or channel['slug'],
            'url': f'https://kick.com/{channel["slug"]}',
            'platform': self.name,
            'channel_id': str(channel['id']) if channel.get('id') else channel['slug'],
            'handle': channel['slug'],
            'thumbnail': user.get('profile_pic'),
            'banner': (channel.get('banner_image') or {}).get('url'),
            'description': user.get('bio') or None,
        }

    def search_channels(self, query, limit):
        answer = _get(f'search?searched_word={quote(query)}') or {}
        channels = answer.get('channels') if isinstance(answer, dict) else None
        return [_found_channel(c) for c in channels or [] if isinstance(c, dict) and c.get('slug')][:limit]

    def list_videos(self, channel, limit, known):
        """
        The channel's past broadcasts, newest first. A stream still going
        is left for a later check, and subscriber-only or removed videos are
        skipped: Tributary has no Kick account.
        """
        slug = _slug(channel.url) or _lower(channel.channel_id)
        if not slug:
            logger.warning(f'Could not read the Kick channel from {channel.url}')
            return []

        logger.info(f'Listing Kick videos for {channel.name}')
        info = _channel(slug)
        if not info:
            # A gone channel fails the check rather than finding nothing
            # new every time, so it gets noticed
            raise ListError(f'Kick has no channel with the slug {slug}')
        entries = _videos(info['slug'])
        if entries is None:
            raise ListError(f'Kick answered {slug}/videos with something other than a list')

        videos = []
        for entry in entries[:limit]:
            video = _video(entry, info)
            if not video['video_id'] or video['video_id'] in known:
                continue
            if video['live_status'] == 'is_live':
                logger.info(f'Skipping {video["video_id"]}: the stream is still live')
            elif video['availability'] != 'public':
                logger.info(f'Skipping {video["video_id"]}: not public ({video["availability"]})')
            else:
                videos.append(video)
        return videos

    def list_clips(self, channel, limit, known, all_time=False):
        """The channel's most viewed public clips of the past week, or of all time."""
        slug = _slug(channel.url) or _lower(channel.channel_id)
        info = _channel(slug)
        if not info:
            return []

        logger.info(f'Listing Kick clips for {channel.name}')
        clips, listed, seen, cursor = [], set(), 0, None
        while seen < limit:
            path = f'v2/channels/{info["slug"]}/clips?sort=view&time={"all" if all_time else "week"}'
            page = _get(f'{path}&cursor={quote(cursor)}' if cursor else path)
            entries = (page or {}).get('clips') or []
            for entry in entries[:limit - seen]:
                seen += 1
                clip = _clip(entry, info)
                if not clip['video_id'] or clip['video_id'] in known or clip['video_id'] in listed:
                    continue
                listed.add(clip['video_id'])
                if clip['availability'] != 'public':
                    logger.info(f'Skipping {clip["video_id"]}: not public ({clip["availability"]})')
                else:
                    clips.append(clip)
            cursor = (page or {}).get('nextCursor')
            if not entries or not cursor:
                break
        return clips

    def live_status(self, channel):
        """
        The channel's stream. Kick lists the past broadcast it is making of
        the stream among the channel's videos while it runs, under the
        stream's ID.
        """
        slug = _slug(channel.url) or _lower(channel.channel_id)
        if not slug:
            return None
        info = _channel(slug, error=LiveCheckError)
        stream = (info or {}).get('livestream')
        # Kick has no such channel any more, or it is offline
        if not stream or not stream.get('is_live') or not stream.get('id'):
            return None
        entry = next((e for e in _get(f'v2/channels/{info["slug"]}/videos', error=LiveCheckError) or []
                      if isinstance(e, dict) and e.get('id') == stream['id']), {})
        vod = (entry.get('video') or {}).get('uuid')
        return {
            'stream_id': str(stream['id']),
            'title': stream.get('session_title'),
            'started_at': utc_time(stream.get('start_time')) or utc_time(stream.get('created_at')),
            'thumbnail_url': (entry.get('thumbnail') or {}).get('src') or (stream.get('thumbnail') or {}).get('url'),
            'url': f'https://kick.com/{info["slug"]}',
            'vod_id': vod,
            'vod_url': f'https://kick.com/{info["slug"]}/videos/{vod}' if vod else None,
        }

    def channel_art(self, channel):
        """The avatar as poster and the channel banner as banner."""
        info = _channel(_slug(channel.url) or _lower(channel.channel_id), error=None)
        if not info:
            return None, None
        return (info.get('user') or {}).get('profile_pic'), (info.get('banner_image') or {}).get('url')


def _lower(slug) -> Optional[str]:
    return slug.lower() if slug else None


def _slug(url) -> Optional[str]:
    """The channel slug a kick.com URL starts with, or None."""
    parts = [part for part in urlparse(url).path.split('/') if part]
    if not parts or parts[0].lower() in NOT_CHANNELS or not SLUG.fullmatch(parts[0]):
        return None
    return parts[0].lower()


def _get(path: str, error=ListError):
    """
    One API answer, or None when Kick has no such page. When Kick can't be
    reached, `error` (an exception class) is raised, or with None the
    answer is None as well.
    """
    try:
        response = requests.get(f'{API_URL}/{path}', impersonate='chrome', timeout=TIMEOUT_SECONDS)
        if response.status_code == 404:
            logger.warning(f'Kick has no {path}')
            return None
        response.raise_for_status()
        return response.json()
    except Exception as e:
        logger.error(f'Kick API request failed: {e}')
        if error:
            raise error(f'Could not reach Kick: {e}') from e
        return None


def _channel(slug, error=ListError) -> Optional[dict]:
    """
    A channel's details. Its slug is the username in lowercase, but older
    channels have hyphens where the username has underscores, so a slug
    Kick doesn't know is tried that way too. Callers take the slug Kick
    answers with from here on.
    """
    if not slug:
        return None
    channel = _get(f'v2/channels/{slug}', error)
    if channel is None and '_' in slug:
        channel = _get(f'v2/channels/{slug.replace("_", "-")}', error)
    return channel


def _videos(slug, error=ListError) -> Optional[list]:
    """Every past broadcast the channel still has, newest first."""
    entries = _get(f'v2/channels/{slug}/videos', error)
    return entries if isinstance(entries, list) else None


def _found_channel(channel: dict) -> dict:
    """A channel from a search, in the form channel_from_url gives."""
    user = channel.get('user') or {}
    return {
        'name': user.get('username') or channel['slug'],
        'url': f'https://kick.com/{channel["slug"]}',
        'platform': 'kick',
        'channel_id': str(channel['id']) if channel.get('id') else channel['slug'],
        'handle': channel['slug'],
        'thumbnail': user.get('profilePic') or user.get('profile_pic'),
        'followers': channel.get('followers_count'),
    }


def _channel_fields(channel: dict) -> dict:
    """The channel a video is on, for a pasted link."""
    return {
        'channel_name': (channel.get('user') or {}).get('username') or channel['slug'],
        'channel_url': f'https://kick.com/{channel["slug"]}',
        'channel_id': str(channel['id']) if channel.get('id') else channel['slug'],
        'handle': channel['slug'],
    }



def _video(entry: dict, channel: dict) -> dict:
    """
    A past broadcast from the channel's list, under the ID yt-dlp gives it
    (the video's UUID). Its time is the video's creation time, as yt-dlp
    reports it, so episode numbers match for pasted links.
    """
    video = entry.get('video') or {}
    published = utc_time(video.get('created_at')) or utc_time(entry.get('start_time'))
    seconds = round(entry['duration'] / 1000) if entry.get('duration') else None
    live = bool(entry.get('is_live'))
    expires = None
    gone = bool(video.get('deleted_at') or video.get('is_pruned'))
    if published and seconds and not live and not gone:
        keep = KEEP_DAYS_VERIFIED if channel.get('verified') else KEEP_DAYS
        expires = published + timedelta(seconds=seconds, days=keep)
    if gone:
        availability = 'removed'
    elif video.get('is_private'):
        availability = 'private'
    elif (video.get('status') or 'public') != 'public':
        availability = 'subscriber_only'
    else:
        availability = 'public'
    return {
        'video_id': video.get('uuid'),
        'title': entry.get('session_title') or entry.get('slug'),
        'url': f'https://kick.com/{channel["slug"]}/videos/{video.get("uuid")}',
        'duration': seconds,
        'upload_date': published.date() if published else None,
        'published_at': published,
        'thumbnail_url': (entry.get('thumbnail') or {}).get('src'),
        'description': None,
        'view_count': entry.get('views'),
        'content_type': 'live',
        'live_status': 'is_live' if live else 'was_live',
        'availability': availability,
        'expires_at': expires,
        'stream_id': str(entry['id']) if entry.get('id') else None,
    }


def _clip(entry: dict, channel: dict) -> dict:
    """
    A clip from the channel's clip list, under the ID yt-dlp gives it, at
    the whole second yt-dlp reports for a pasted link.
    """
    published = utc_time(entry.get('created_at'))
    published = published.replace(microsecond=0) if published else None
    return {
        'video_id': entry.get('id'),
        'title': entry.get('title') or entry.get('id'),
        'url': f'https://kick.com/{channel["slug"]}/clips/{entry.get("id")}',
        'duration': entry.get('duration'),
        'upload_date': published.date() if published else None,
        'published_at': published,
        'thumbnail_url': entry.get('thumbnail_url'),
        'description': None,
        'view_count': entry.get('view_count') or entry.get('views'),
        'content_type': 'clip',
        'live_status': 'not_live',
        'availability': entry.get('privacy') or 'public',
    }
