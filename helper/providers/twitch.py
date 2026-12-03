"""
Twitch: channels and their videos, read from Twitch's own web API.

The website's GraphQL API answers with the public client ID its web player
uses (the same one yt-dlp sends), so Twitch needs no developer keys. One
request lists a channel's past broadcasts, highlights and uploads with
their times, lengths and the day Twitch will delete them; downloads go
through yt-dlp as for every other platform. Live streams are recorded
with streamlink (app/live.py); the same API says when a channel is live.
"""

import logging
import re
import time
from typing import Optional
from urllib.parse import urlparse

from curl_cffi import requests

from . import ytdlp
from .base import ListError, LiveCheckError, Provider, utc_time

logger = logging.getLogger(__name__)

GQL_URL = 'https://gql.twitch.tv/gql'
# The Twitch website's own client ID, as yt-dlp's Twitch extractors send it
CLIENT_ID = 'ue6666qo983tsx6so1t0vnawi233wa'
TIMEOUT_SECONDS = 20
# The most videos Twitch returns in one page
PAGE_SIZE = 100

# twitch.tv paths that are pages of the site rather than a channel
NOT_CHANNELS = {
    'directory', 'downloads', 'drops', 'friends', 'inventory', 'jobs', 'login', 'messages',
    'moderator', 'p', 'payments', 'popout', 'prime', 'search', 'settings', 'signup',
    'store', 'subscriptions', 'turbo', 'u', 'wallet',
}
LOGIN = re.compile(r'\w{1,25}')

SEARCH_QUERY = '''query($query: String!, $first: Int) {
  searchUsers(userQuery: $query, first: $first) {
    edges { node { id login displayName profileImageURL(width: 300) followers { totalCount } } }
  }
}'''

USER_QUERY = '''query($login: String!) {
  user(login: $login) {
    id login displayName description
    profileImageURL(width: 600) bannerImageURL
  }
}'''

VIDEOS_QUERY = '''query($login: String!, $first: Int!, $after: Cursor) {
  user(login: $login) {
    videos(first: $first, after: $after, sort: TIME) {
      edges {
        cursor
        node {
          id title description broadcastType status publishedAt lengthSeconds viewCount deletedAt
          previewThumbnailURL(width: 1280, height: 720)
          resourceRestriction { type }
        }
      }
      pageInfo { hasNextPage }
    }
  }
}'''

CLIPS_QUERY = '''query($login: String!, $first: Int!, $after: Cursor, $period: ClipsPeriod) {
  user(login: $login) {
    clips(first: $first, after: $after, criteria: {period: $period}) {
      edges {
        cursor
        node { id slug title createdAt durationSeconds viewCount thumbnailURL }
      }
      pageInfo { hasNextPage }
    }
  }
}'''

LIVE_QUERY = '''query($login: String!) {
  user(login: $login) {
    login
    stream {
      id title type createdAt
      previewImageURL(width: 1280, height: 720)
      archiveVideo { id }
    }
  }
}'''

# Past broadcasts are stream recordings; highlights, uploads and past
# premieres are videos
CONTENT_TYPES = {'ARCHIVE': 'live'}
# A video's status as yt-dlp's live_status: RECORDING while the stream is
# still going, RECORDED once Twitch has made the video. Anything else
# (UNPROCESSED, PENDING_TRANSCODE, FAILED) is a video Twitch hasn't
# finished, or couldn't finish, making
LIVE_STATUSES = {'RECORDED': 'was_live', 'RECORDING': 'is_live'}


class TwitchProvider(Provider):
    name = 'twitch'
    label = 'Twitch'
    hosts = ('twitch.tv',)
    extractors = ('twitch',)
    records_live = True
    lists_clips = True

    def clean_url(self, url):
        """Channel and video pages on www.twitch.tv (also for m. and go. links), without query or fragment."""
        parsed = urlparse(url)
        path = parsed.path.rstrip('/')
        if parsed.netloc.endswith('clips.twitch.tv'):
            return f'https://clips.twitch.tv{path}'
        return f'https://www.twitch.tv{path}'

    def url_kind(self, url):
        parsed = urlparse(url)
        parts = [part for part in parsed.path.split('/') if part]
        if parsed.netloc.endswith('clips.twitch.tv'):
            return 'video' if len(parts) == 1 else None
        if len(parts) == 2 and parts[0] == 'videos' and parts[1].isdigit():
            return 'video'
        if len(parts) == 2 and parts[0] == 'collections':
            return 'playlist'
        if len(parts) == 3 and parts[1] == 'clip':
            return 'video'
        # The older video link, twitch.tv/<login>/v/<id> (or /video/<id>),
        # which yt-dlp reads like /videos/<id>
        if len(parts) == 3 and parts[1] in ('v', 'video') and parts[2].isdigit() and self._login(url):
            return 'video'
        if parts and self._login(url):
            return 'channel'
        return None

    def video_info(self, url):
        """
        yt-dlp's metadata, with the channel page its uploader ID names. A
        clip's channel ID is the broadcaster's number, so its channel is the
        login the link starts with, or else the broadcaster's display name.
        """
        video = ytdlp.video_metadata(url)
        if not video or video.get('channel_url'):
            return video
        raw_id = (video.get('channel_id') or '').lower()
        login = raw_id
        if video.get('content_type') == 'clip':
            name = (video.get('channel_name') or '').lower()
            login = self._login(url) or (name if LOGIN.fullmatch(name) else None)
        if login and not login.isdigit():
            # The channel's own number, like channel_from_url reports it
            user = self._user(login) or {}
            video['channel_id'] = user.get('id') or (raw_id if raw_id.isdigit() else login)
            video['handle'] = login
            video['channel_url'] = f'https://www.twitch.tv/{login}'
        return video

    def channel_from_url(self, url):
        """A channel page's name, avatar and banner, stored under its login."""
        if self.url_kind(url) != 'channel':
            return None
        login = self._login(url)
        user = self._user(login)
        if not user:
            return None
        return {
            'name': user.get('displayName') or user['login'],
            'url': f'https://www.twitch.tv/{user["login"]}',
            'platform': self.name,
            'channel_id': user.get('id') or user['login'],
            'handle': user['login'],
            'thumbnail': user.get('profileImageURL'),
            'banner': user.get('bannerImageURL'),
            'description': user.get('description') or None,
        }

    def search_channels(self, query, limit):
        data = _gql(SEARCH_QUERY, {'query': query, 'first': limit})
        if data is None:
            raise ListError('Could not reach Twitch')
        edges = (data.get('searchUsers') or {}).get('edges') or []
        nodes = [(edge or {}).get('node') or {} for edge in edges]
        return [_found_user(node) for node in nodes if node.get('login')][:limit]

    def list_videos(self, channel, limit, known):
        """
        The channel's past broadcasts, highlights and uploads, newest first.
        A broadcast still being streamed is left for a later check, and
        subscriber-only videos are skipped: Tributary has no Twitch account.

        Twitch answers with no user both for a channel it no longer has
        and, with errors alongside, when it couldn't resolve the channel
        just now. Either way the check fails rather than finding nothing
        new: a gone channel is worth noticing, and a passing trouble is
        tried again.
        """
        login = self._login(channel.url) or (channel.channel_id or '').lower()
        if not login:
            logger.warning(f'Could not read the Twitch login from {channel.url}')
            return []

        logger.info(f'Listing Twitch videos for {channel.name}')
        videos, seen, after = [], 0, None
        while seen < limit:
            data = _gql(VIDEOS_QUERY, {'login': login, 'first': min(PAGE_SIZE, limit - seen), 'after': after})
            if data is None:
                raise ListError(f'Could not list Twitch videos for {login}')
            user = data.get('user')
            if not user:
                errors = getattr(data, 'errors', None)
                if errors:
                    raise ListError(f'Twitch could not list the videos of {login}: {_error_text(errors)}')
                raise ListError(f'Twitch no longer has a channel named {login}')
            listing = user.get('videos')
            if not listing:
                # Twitch named the channel but failed to list its videos
                # ("service error"): a passing trouble, tried at the next check
                raise ListError(f'Twitch could not list the videos of {login}: '
                                f'{_error_text(getattr(data, "errors", None) or [])}')
            edges = listing.get('edges') or []
            for edge in edges:
                seen += 1
                after = edge.get('cursor')
                video = _video(edge['node'])
                if video['video_id'] in known:
                    continue
                if video['live_status'] == 'is_live':
                    logger.info(f'Skipping {video["video_id"]}: the broadcast is still live')
                elif video['live_status'] == 'post_live':
                    logger.info(f'Skipping {video["video_id"]}: Twitch has not finished making the video '
                                f'({edge["node"].get("status")})')
                elif video['availability'] == 'subscriber_only':
                    logger.info(f'Skipping {video["video_id"]}: subscribers only')
                else:
                    videos.append(video)
            if not edges or not (listing.get('pageInfo') or {}).get('hasNextPage'):
                break
        return videos

    def list_clips(self, channel, limit, known, all_time=False):
        """
        The channel's most viewed clips of the past week, or of all time:
        Twitch sorts a channel's clips by views only.
        """
        login = self._login(channel.url) or (channel.channel_id or '').lower()
        if not login:
            return []

        logger.info(f'Listing Twitch clips for {channel.name}')
        clips, listed, seen, after = [], set(), 0, None
        period = 'ALL_TIME' if all_time else 'LAST_WEEK'
        while seen < limit:
            data = _gql(CLIPS_QUERY, {'login': login, 'first': min(PAGE_SIZE, limit - seen),
                                      'after': after, 'period': period})
            if data is None:
                raise ListError(f'Could not list Twitch clips for {login}')
            if not data.get('user') and getattr(data, 'errors', None):
                raise ListError(f'Twitch could not list the clips of {login}: {_error_text(data.errors)}')
            found = (data.get('user') or {}).get('clips')
            if not found:
                if getattr(data, 'errors', None):
                    raise ListError(f'Twitch could not list the clips of {login}: {_error_text(data.errors)}')
                break
            for edge in found['edges'][:limit - seen]:
                seen += 1
                after = edge.get('cursor')
                clip = _clip(edge['node'], login)
                # Pages are offsets into a list sorted by views, so a clip
                # gaining views between requests can show up twice
                if clip['video_id'] not in known and clip['video_id'] not in listed:
                    listed.add(clip['video_id'])
                    clips.append(clip)
            if not found['edges'] or not found['pageInfo']['hasNextPage']:
                break
        return clips

    def channel_art(self, channel):
        """The avatar as poster and the profile banner as banner."""
        user = self._user(self._login(channel.url) or channel.channel_id)
        if not user:
            return None, None
        return user.get('profileImageURL'), user.get('bannerImageURL')

    def live_status(self, channel):
        """
        The channel's stream, with the past broadcast Twitch is already
        making of it (when the channel keeps them).
        """
        login = self._login(channel.url) or (channel.channel_id or '').lower()
        if not login:
            return None
        data = _gql(LIVE_QUERY, {'login': login})
        if data is None:
            raise LiveCheckError(f'Could not ask Twitch whether {login} is live')
        user = data.get('user')
        stream = (user or {}).get('stream')
        # Twitch has no such channel any more, or it is offline
        if not stream or stream.get('type') != 'live':
            return None
        archive = (stream.get('archiveVideo') or {}).get('id')
        return {
            'stream_id': stream['id'],
            'title': stream.get('title'),
            'started_at': utc_time(stream.get('createdAt')),
            'thumbnail_url': stream.get('previewImageURL'),
            'url': f'https://www.twitch.tv/{user["login"]}',
            'vod_id': f'v{archive}' if archive else None,
            'vod_url': f'https://www.twitch.tv/videos/{archive}' if archive else None,
        }

    @staticmethod
    def _login(url) -> Optional[str]:
        """The channel login a twitch.tv URL starts with, lowercased, or None."""
        parsed = urlparse(url)
        if parsed.netloc.endswith('clips.twitch.tv'):
            return None
        parts = [part for part in parsed.path.split('/') if part]
        if not parts or parts[0].lower() in NOT_CHANNELS | {'videos', 'collections'}:
            return None
        return parts[0].lower() if LOGIN.fullmatch(parts[0]) else None

    @staticmethod
    def _user(login) -> Optional[dict]:
        if not login:
            return None
        return ((_gql(USER_QUERY, {'login': login.lower()}) or {}).get('user'))


class Answer(dict):
    """
    One query's data, with the errors Twitch reported alongside it (an
    empty list when there were none), so a caller can tell a user Twitch
    doesn't have from one it couldn't resolve just now.
    """
    errors: list = []


def _error_text(errors: list) -> str:
    """The errors' messages, as one line."""
    return '; '.join(str(e.get('message') if isinstance(e, dict) else e) for e in errors) or 'no reason given'


# Twitch's own passing failures ("service error", "service timeout"),
# which it reports for one field while the rest of the answer is fine
TRANSIENT_ERRORS = ('service error', 'service timeout', 'service unavailable')
GQL_ATTEMPTS = 3


def _transient(errors: list) -> bool:
    return any(isinstance(e, dict) and str(e.get('message', '')).lower() in TRANSIENT_ERRORS for e in errors)


def _gql(query: str, variables: dict) -> Optional[Answer]:
    """One GraphQL query (see _gql_once), asked again up to twice when
    Twitch reports one of its passing service errors."""
    for attempt in range(GQL_ATTEMPTS):
        answer = _gql_once(query, variables)
        if answer is None or not _transient(answer.errors) or attempt == GQL_ATTEMPTS - 1:
            return answer
        time.sleep(1 + attempt)
    return answer


def _gql_once(query: str, variables: dict) -> Optional[Answer]:
    """
    The data of one GraphQL query, or None when Twitch couldn't be
    reached or answered without data. An answer that reports errors but
    still carries data (a field Twitch wouldn't resolve) counts: a
    channel it won't name is offline or gone, not unreachable. The
    errors come along as the answer's `errors`.
    """
    try:
        response = requests.post(
            GQL_URL, json={'query': query, 'variables': variables},
            headers={'Client-ID': CLIENT_ID}, impersonate='chrome', timeout=TIMEOUT_SECONDS)
        response.raise_for_status()
        body = response.json()
    except Exception as e:
        logger.error(f'Twitch API request failed: {e}')
        return None
    data = body.get('data')
    errors = body.get('errors') or []
    if errors:
        logger.error(f'Twitch API error: {errors}')
    if not isinstance(data, dict):
        return None
    answer = Answer(data)
    answer.errors = list(errors) if isinstance(errors, list) else [errors]
    return answer



def _found_user(node: dict) -> dict:
    """A channel from a search, in the form channel_from_url gives."""
    return {
        'name': node.get('displayName') or node['login'],
        'url': f'https://www.twitch.tv/{node["login"]}',
        'platform': 'twitch',
        'channel_id': node.get('id') or node['login'],
        'handle': node['login'],
        'thumbnail': node.get('profileImageURL'),
        'followers': (node.get('followers') or {}).get('totalCount'),
    }


def _video(node: dict) -> dict:
    """A video from the API, under the ID yt-dlp gives it (v plus the number)."""
    published = utc_time(node.get('publishedAt'))
    restricted = (node.get('resourceRestriction') or {}).get('type')
    return {
        'video_id': f'v{node["id"]}',
        'title': node.get('title'),
        'url': f'https://www.twitch.tv/videos/{node["id"]}',
        'duration': node.get('lengthSeconds'),
        'upload_date': published.date() if published else None,
        'published_at': published,
        'thumbnail_url': node.get('previewThumbnailURL'),
        'description': node.get('description') or None,
        'view_count': node.get('viewCount'),
        'content_type': CONTENT_TYPES.get(node.get('broadcastType'), 'video'),
        'live_status': LIVE_STATUSES.get(node.get('status'), 'post_live'),
        'availability': 'subscriber_only' if restricted else 'public',
        'expires_at': utc_time(node.get('deletedAt')),
    }


def _clip(node: dict, login: str) -> dict:
    """A clip, under the ID yt-dlp gives it (the clip's number, not its slug)."""
    published = utc_time(node.get('createdAt'))
    return {
        'video_id': node['id'],
        'title': node.get('title') or node.get('slug'),
        'url': f'https://www.twitch.tv/{login}/clip/{node.get("slug")}',
        'duration': node.get('durationSeconds'),
        'upload_date': published.date() if published else None,
        'published_at': published,
        'thumbnail_url': node.get('thumbnailURL'),
        'description': None,
        'view_count': node.get('viewCount'),
        'content_type': 'clip',
        'live_status': 'not_live',
        'availability': 'public',
    }
