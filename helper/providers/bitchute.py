"""BitChute: channel URLs are read directly; listing goes through yt-dlp."""

import logging
from urllib.parse import urlparse

from curl_cffi import requests

from .base import ListError
from .generic import GenericProvider

SEARCH_URL = 'https://api.bitchute.com/api/beta/search/channels'
CHANNEL_URL = 'https://api.bitchute.com/api/beta/channel'
TIMEOUT_SECONDS = 20

logger = logging.getLogger(__name__)


def _channel_details(channel_id: str) -> dict:
    """The channel's name and avatar from BitChute's API, or {} when it can't say."""
    try:
        response = requests.post(CHANNEL_URL, json={'channel_id': channel_id}, headers={'Accept': 'application/json'},
                                 impersonate='chrome', timeout=TIMEOUT_SECONDS)
        response.raise_for_status()
        answer = response.json()
    except Exception as e:
        logger.warning(f'BitChute channel {channel_id} could not be read: {e}')
        return {}
    return answer if isinstance(answer, dict) else {}


class BitChuteProvider(GenericProvider):
    name = 'bitchute'
    label = 'BitChute'
    hosts = ('bitchute.com',)
    extractors = ('bitchute',)

    def search_channels(self, query, limit):
        try:
            response = requests.post(
                SEARCH_URL, json={'offset': 0, 'limit': limit, 'query': query, 'sensitivity_id': 'normal'},
                headers={'Accept': 'application/json'}, impersonate='chrome', timeout=TIMEOUT_SECONDS)
            response.raise_for_status()
            answer = response.json()
        except Exception as e:
            raise ListError(f'Could not reach BitChute: {e}') from e
        channels = answer.get('channels') if isinstance(answer, dict) else None
        return [{
            'name': (channel.get('channel_name') or channel['channel_id']).lstrip('@'),
            'url': f'https://www.bitchute.com/channel/{channel["channel_id"]}/',
            'platform': self.name,
            'channel_id': channel['channel_id'],
            'thumbnail': channel.get('thumbnail_url'),
            'followers': channel.get('subscriber_count'),
        } for channel in channels or [] if isinstance(channel, dict) and channel.get('channel_id')][:limit]

    def channel_from_url(self, url):
        """
        BitChute URL formats:
        - Channel: https://www.bitchute.com/channel/channelname/
        - Profile: https://www.bitchute.com/profile/channelname/
        """
        parts = urlparse(url).path.strip('/').split('/')
        if len(parts) >= 2 and parts[0] in ('channel', 'profile'):
            channel_name = parts[1]
            # The link holds an opaque id (ldVrtT5BwSJ0); the API has the name the folder takes
            details = _channel_details(channel_name)
            return {
                'name': (details.get('channel_name') or channel_name).lstrip('@'),
                'url': f'https://www.bitchute.com/channel/{channel_name}/',
                'platform': self.name,
                'channel_id': channel_name,
                'thumbnail': details.get('thumbnail_url'),
                'video_title': None,
                'video_id': None,
            }
        return None
