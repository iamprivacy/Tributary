"""Picks the provider for a URL or channel, and resolves channel URLs."""

import logging
from typing import Optional, TypedDict

from . import ytdlp
from .base import NO_ACCESS, NOT_YET, ChannelInfo, Provider, UrlKind, VideoInfo
from .bitchute import BitChuteProvider
from .generic import GenericProvider
from .kick import KickProvider
from .odysee import OdyseeProvider
from .rumble import RumbleProvider
from .twitch import TwitchProvider
from .youtube import YouTubeProvider

logger = logging.getLogger(__name__)


# Checked in this order; anything unmatched falls back to GENERIC
PROVIDERS: list[Provider] = [
    YouTubeProvider(),
    RumbleProvider(),
    TwitchProvider(),
    KickProvider(),
    BitChuteProvider(),
    OdyseeProvider(),
]
GENERIC = GenericProvider()

_BY_NAME = {p.name: p for p in PROVIDERS}


def provider_for_url(url: str) -> Provider:
    """The provider whose host the URL is on."""
    return next((p for p in PROVIDERS if p.matches(url)), GENERIC)


def provider_for_platform(platform: Optional[str]) -> Provider:
    """The provider for a Channel.platform value (unknown values use yt-dlp)."""
    return _BY_NAME.get(platform, GENERIC)


def detect_platform(url: str, extractor: str) -> str:
    """Platform name from the URL or yt-dlp's extractor name."""
    extractor = (extractor or '').lower()
    # Whole names only: 'kicker' is not Kick, 'web.archive:youtube' not YouTube
    base = extractor.split(':')[0]
    for p in PROVIDERS:
        if p.matches(url) or any(base in (e, e + 'embed', e + 'channel') for e in p.extractors):
            return p.name
    # yt-dlp names extractors per page type (twitch:vod, kick:clips)
    return extractor.split(':')[0] or 'unknown'


def resolve_channel(url: str) -> Optional[ChannelInfo]:
    """Channel info for a channel or video URL, or None if it can't be resolved."""
    provider = provider_for_url(url)
    url = provider.clean_url(url)

    # Channel URLs a provider can read directly (faster, avoids timeouts)
    info = provider.channel_from_url(url)
    if info:
        logger.info(f"Parsed {provider.label} channel URL directly: {info['name']}")
        return info

    # Video URLs and everything else: ask yt-dlp. A channel or playlist is
    # read without listing it (one flat entry), which on a large channel
    # would take minutes
    raw = ytdlp.extract(url, extract_flat='in_playlist', playlist_items='1')
    if not raw:
        return None

    platform = detect_platform(url, raw.get('extractor'))
    # Rumble's yt-dlp extractor doesn't set channel_id/uploader_id,
    # so fall back to extracting from channel_url or uploader_url
    channel_id = raw.get('channel_id') or raw.get('uploader_id')
    channel_url = raw.get('channel_url') or raw.get('uploader_url')
    if not channel_id and channel_url:
        channel_id = ytdlp.channel_id_from_url(channel_url)

    return {
        'name': raw.get('channel') or raw.get('uploader'),
        'url': channel_url or url,
        'platform': platform,
        'channel_id': channel_id,
        'thumbnail': raw.get('thumbnail'),
        # If this was a video URL, include video info
        'video_title': raw.get('title') if raw.get('id') and raw.get('_type') != 'playlist' else None,
        'video_id': raw.get('id') if raw.get('_type') != 'playlist' else None,
    }


class Link(TypedDict, total=False):
    """A pasted link, cleaned and read: a channel, a video or a playlist."""
    kind: UrlKind
    url: str  # cleaned
    platform: str
    provider: Provider
    # Set for channels; for videos only what the video's own metadata says
    channel: ChannelInfo
    video: VideoInfo
    playlist: dict


def link_kind(url: str) -> Optional[UrlKind]:
    """What a link points at, from its shape alone (no network), or None when only yt-dlp can tell."""
    provider = provider_for_url(url)
    return provider.url_kind(provider.clean_url(url))


def resolve_link(url: str) -> Optional[Link]:
    """
    What a pasted link points at, with a preview of it, or None if it can't
    be read. The link is cleaned before anything is fetched, so tracking and
    share tags never leave Tributary.
    """
    provider = provider_for_url(url)
    url = provider.clean_url(url)
    kind = provider.url_kind(url)
    link: Link = {'kind': kind, 'url': url, 'platform': provider.name, 'provider': provider}

    if kind == 'channel':
        channel = provider.channel_from_url(url) or resolve_channel(url)
        return {**link, 'channel': channel} if channel else None

    if kind == 'video':
        video = provider.video_info(url)
        return {**link, 'video': video, 'channel': _video_channel(video, link['platform'])} if video else None

    # A playlist, or a site only yt-dlp knows: one quick read without
    # listing videos tells channels and playlists from single videos
    info = ytdlp.channel_info(url)
    if not info:
        return None
    if provider is GENERIC:
        link['platform'] = detect_platform(url, info.get('extractor'))

    if info.get('_type') != 'playlist':
        video = ytdlp.video_from_info(info, url)
        return {**link, 'kind': 'video', 'video': video, 'channel': _video_channel(video, link['platform'])}

    channel_url = info.get('channel_url') or info.get('uploader_url')
    page_url = (info.get('webpage_url') or url).rstrip('/')
    is_channel = kind != 'playlist' and (
        (info.get('channel_id') and info.get('id') == info.get('channel_id'))
        or (channel_url and channel_url.rstrip('/') == page_url))
    if is_channel:
        return {**link, 'kind': 'channel', 'channel': {
            'name': info.get('channel') or info.get('uploader') or info.get('title'),
            'url': channel_url or page_url,
            'platform': link['platform'],
            'channel_id': info.get('channel_id') or info.get('uploader_id') or info.get('id'),
                'thumbnail': _thumbnail(info),
        }}

    return {**link, 'kind': 'playlist', 'playlist': {
        'playlist_id': info.get('id'),
        'title': info.get('title'),
        'url': page_url,
        'video_count': info.get('playlist_count'),
        'thumbnail': _thumbnail(info),
    }, 'channel': {
        'name': info.get('channel') or info.get('uploader'),
        'url': channel_url,
        'platform': link['platform'],
        'channel_id': info.get('channel_id') or info.get('uploader_id'),
    }}


def unavailable_reason(video: VideoInfo) -> Optional[str]:
    """Why a video can't be downloaded now, or None if it can."""
    if video.get('live_status') in NOT_YET:
        return 'Live and upcoming streams can be downloaded once they have ended.'
    if video.get('availability') in NO_ACCESS:
        return 'This video needs a signed-in account, which Tributary does not have yet.'
    return None


def _video_channel(video: VideoInfo, platform: str) -> ChannelInfo:
    """The channel a video is on, as far as the video's own metadata tells."""
    return {
        'name': video.get('channel_name'),
        'url': video.get('channel_url'),
        'platform': platform,
        'channel_id': video.get('channel_id'),
    }


def _thumbnail(info: dict) -> Optional[str]:
    """yt-dlp's preferred image for a channel or playlist (it lists the best last)."""
    thumbnails = [t['url'] for t in info.get('thumbnails') or [] if t.get('url')]
    return info.get('thumbnail') or (thumbnails[-1] if thumbnails else None)
