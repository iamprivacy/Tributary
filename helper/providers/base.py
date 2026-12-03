"""The interface every platform provider implements."""

from datetime import date, datetime, timezone
from typing import Literal, Optional, TypedDict
import ipaddress
import socket
from urllib.parse import urlparse

from . import ytdlp
from .ytdlp import ListError  # noqa: F401  (providers and callers import it from here)

# What a pasted link points at
UrlKind = Literal['channel', 'video', 'playlist']

# Streams that haven't started, are still running, or whose recording the
# platform is still making: picked up by a later check once they're a
# finished video (yt-dlp's live_status values)
NOT_YET = {'is_upcoming', 'is_live', 'post_live'}
# Videos a guest can't watch, so their metadata can't be read either
NO_ACCESS = {'subscriber_only', 'premium_only', 'needs_auth'}


class ChannelInfo(TypedDict, total=False):
    """A channel resolved from a URL, as the add and discover routes use it."""
    name: Optional[str]
    url: str
    platform: str
    channel_id: Optional[str]  # the platform's own id (Twitch and Kick: the number)
    handle: Optional[str]  # the login or slug the channel's link uses, when that differs from channel_id
    thumbnail: Optional[str]  # avatar
    banner: Optional[str]
    followers: Optional[int]  # from a channel search, when the site gives it
    # Set when the URL was a video rather than the channel itself
    video_title: Optional[str]
    video_id: Optional[str]


class VideoInfo(TypedDict, total=False):
    """A video found on a channel, before it is recorded."""
    video_id: str
    title: Optional[str]
    url: str
    duration: Optional[int]  # seconds
    upload_date: Optional[date]
    published_at: Optional[datetime]  # UTC, when the platform gives a time of day
    thumbnail_url: Optional[str]
    live_status: Optional[str]  # yt-dlp's: is_upcoming, is_live, was_live, ...
    availability: Optional[str]  # yt-dlp's: public, unlisted, subscriber_only, ...
    description: Optional[str]
    content_type: Optional[str]  # video (the default), short, live or clip
    expires_at: Optional[datetime]  # UTC, when the platform will delete it (Twitch and Kick past broadcasts)
    stream_id: Optional[str]  # the broadcast a past broadcast is the video of, when the platform says (Kick)
    # The channel the video is on, from a single video's metadata
    channel_name: Optional[str]
    channel_url: Optional[str]
    channel_id: Optional[str]


class LiveInfo(TypedDict, total=False):
    """A stream a channel is broadcasting now."""
    stream_id: str  # the platform's ID for this broadcast
    title: Optional[str]
    started_at: Optional[datetime]  # UTC
    thumbnail_url: Optional[str]
    url: str  # the page the recorder opens
    # The video ID and page of the broadcast's past broadcast (Twitch and
    # Kick make one while the stream runs), so a channel check can match it
    vod_id: Optional[str]
    vod_url: Optional[str]


def utc_time(value) -> Optional[datetime]:
    """
    A platform's ISO 8601 timestamp ('2026-10-10T20:08:12Z', with an
    offset, or Kick's '2026-10-10 20:08:12') as naive UTC, like the
    database's other times; None when it is missing or unreadable.
    """
    if not value or not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        return None
    return parsed.astimezone(timezone.utc).replace(tzinfo=None) if parsed.tzinfo else parsed


def host_matches(url: str, hosts: tuple) -> bool:
    """
    Whether the URL's host is one of hosts or a subdomain of one. Only the
    host counts: "rumble.com" in the user part or the path of a URL to
    another server doesn't make it a Rumble URL.
    """
    try:
        hostname = (urlparse(url).hostname or '').lower()
    except ValueError:
        return False
    return any(hostname == host or hostname.endswith('.' + host) for host in hosts)


def public_url_error(url: str, resolve: bool = False) -> Optional[str]:
    """
    Why a pasted link may not be fetched, or None: it must be an http(s)
    address of a named host, not of this machine or a private network.
    With resolve, a name is looked up too (for sites no provider knows).
    """
    try:
        parsed = urlparse(url)
    except ValueError:
        return 'This is not a valid link'
    if parsed.scheme not in ('http', 'https') or not parsed.hostname:
        return 'Links must start with http:// or https://'
    hostname = parsed.hostname.lower()
    if hostname == 'localhost' or hostname.endswith(('.localhost', '.local', '.internal', '.home.arpa')):
        return 'Links to this machine or the local network are not fetched'
    try:
        addresses = [ipaddress.ip_address(hostname)]
    except ValueError:
        if not resolve:
            return None
        # A name, or a short form like 127.1: check where it points. A name
        # that does not resolve is left to yt-dlp, which fails on it too.
        # shortcut: a name that changes its answer before yt-dlp asks again
        # gets through; pin the address in yt-dlp if links come from others.
        try:
            infos = socket.getaddrinfo(hostname, None)
        except (OSError, UnicodeError):
            return None
        addresses = [ipaddress.ip_address(info[4][0]) for info in infos]
    if not all(address.is_global for address in addresses):
        return 'Links to this machine or the local network are not fetched'
    return None


class LiveCheckError(Exception):
    """The platform couldn't be asked whether a channel is live."""


class Provider:
    """
    One video platform: how to read its channel URLs and find new videos.

    `name` is the value stored in Channel.platform. `hosts` are matched
    against a URL's host and `extractors` against yt-dlp extractor names.
    """

    name = ''
    label = ''
    hosts: tuple[str, ...] = ()
    extractors: tuple[str, ...] = ()
    # Whether Tributary can record the platform's live streams
    records_live = False
    # Whether channel checks can take the platform's clips (list_clips)
    lists_clips = False
    # Whether the platform's channels have playlists Tributary can list (list_playlists)
    lists_playlists = False

    def matches(self, url: str) -> bool:
        """Whether a URL's host is one of the platform's or under it."""
        return host_matches(url, self.hosts)

    def clean_url(self, url: str) -> str:
        """The URL without its query, fragment or trailing slashes."""
        parsed = urlparse(url)
        return f'{parsed.scheme}://{parsed.netloc}{parsed.path}'.rstrip('/')

    def url_kind(self, url: str) -> Optional[UrlKind]:
        """
        What a cleaned URL points at, read from its shape alone, or None
        when only yt-dlp can tell.
        """
        return None

    def video_info(self, url: str) -> Optional[VideoInfo]:
        """One video's metadata and its channel, or None if it can't be read."""
        return ytdlp.video_metadata(url)

    def channel_from_url(self, url: str) -> Optional[ChannelInfo]:
        """Channel info read from a channel URL without yt-dlp, or None."""
        return None

    def search_channels(self, query: str, limit: int) -> list[ChannelInfo]:
        """
        Channels the site finds for a name, best match first, at most
        `limit`. Raises ListError when the site can't be searched.
        """
        return []

    def list_videos(self, channel, limit: int, known: set[str]) -> list[VideoInfo]:
        """
        The channel's latest videos, newest first, at most `limit`.

        `known` holds the video IDs already recorded for the channel, so a
        provider can skip them before fetching per-video metadata. Videos
        returned anyway are dropped when they are recorded.

        Raises ListError when the platform can't be reached or doesn't
        answer with its listing, so the check counts as failed rather than
        as a channel with nothing new.
        """
        raise NotImplementedError

    def list_clips(self, channel, limit: int, known: set[str], all_time: bool = False) -> list[VideoInfo]:
        """
        The channel's most viewed clips of the past week, or of all time,
        at most `limit`, with content type clip.
        """
        return []

    def list_playlists(self, channel) -> list[dict]:
        """
        The channel's own playlists: {playlist_id, title, url, thumbnail}.
        Raises ListError when the platform can't be reached.
        """
        return []

    def channel_art(self, channel) -> tuple[Optional[str], Optional[str]]:
        """(poster, banner) image URLs for the channel's Plex show folder."""
        return None, None

    def live_status(self, channel) -> Optional[LiveInfo]:
        """
        The stream the channel is broadcasting now, or None when it isn't
        live. Raises LiveCheckError when the platform can't be reached, so
        a recording isn't ended over a network blip.
        """
        return None
