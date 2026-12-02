"""
YouTube in the helper: its channels and videos are read by the Node server
(Youtarr's own code), so this names YouTube's links and answers one question
the server can't: whether a followed channel is live. The channel's /live page
plays its stream while it is on; the recorder records it with streamlink.
"""

import json
import logging
import re
from typing import Optional

from curl_cffi import requests

from .base import LiveCheckError, Provider, utc_time

logger = logging.getLogger(__name__)

CHANNEL_ID = re.compile(r'UC[\w-]{22}')
LIVE_TIMEOUT_SECONDS = 20
PLAYER_RESPONSE = 'var ytInitialPlayerResponse = '
START_TIMESTAMP = re.compile(r'"startTimestamp":"([^"]+)"')


class YouTubeProvider(Provider):
    name = 'youtube'
    label = 'YouTube'
    hosts = ('youtube.com', 'youtu.be')
    extractors = ('youtube',)
    records_live = True

    def list_videos(self, channel, limit, known):
        raise NotImplementedError('YouTube is not read by the helper')

    def live_status(self, channel):
        """
        The stream the channel's /live page plays, when it is live rather
        than upcoming. The stream's video id is also its past broadcast's,
        which the uploads playlist lists once the stream has ended.
        """
        channel_id = channel.channel_id if CHANNEL_ID.fullmatch(channel.channel_id or '') else None
        channel_id = channel_id or next(iter(CHANNEL_ID.findall(channel.url or '')), None)
        if not channel_id:
            raise LiveCheckError('The channel has no YouTube channel id (UC...)')
        try:
            response = requests.get(
                f'https://www.youtube.com/channel/{channel_id}/live', impersonate='chrome',
                timeout=LIVE_TIMEOUT_SECONDS,
                # Past the cookie consent page, in English
                headers={'Accept-Language': 'en-US,en;q=0.9'}, cookies={'SOCS': 'CAI'})
        except Exception as e:
            raise LiveCheckError(f'Could not reach YouTube: {e}') from e
        if response.status_code == 404:
            return None
        if response.status_code != 200:
            raise LiveCheckError(f'YouTube answered {response.status_code}')

        player = player_response(response.text)
        if player is None and 'ytInitialData' not in response.text:
            # Neither a player nor a channel page: a bot check, a consent
            # page or a layout change, not a stream that has ended
            raise LiveCheckError('YouTube answered with a page that is not the channel or its stream')
        details = (player or {}).get('videoDetails') or {}
        if not details.get('isLive') or details.get('isUpcoming') or not details.get('videoId'):
            return None
        if details.get('channelId') and details['channelId'] != channel_id:
            return None
        video_id = details['videoId']
        thumbnails = (details.get('thumbnail') or {}).get('thumbnails') or []
        broadcast = (((player.get('microformat') or {}).get('playerMicroformatRenderer') or {})
                     .get('liveBroadcastDetails') or {})
        started = broadcast.get('startTimestamp') or next(iter(START_TIMESTAMP.findall(response.text)), None)
        url = f'https://www.youtube.com/watch?v={video_id}'
        return {
            'stream_id': video_id,
            'title': details.get('title'),
            'started_at': utc_time(started),
            'thumbnail_url': thumbnails[-1]['url'] if thumbnails else None,
            'url': url,
            'vod_id': video_id,
            'vod_url': url,
        }


def player_response(html: str) -> Optional[dict]:
    """The player response a watch or /live page embeds, or None."""
    start = html.find(PLAYER_RESPONSE)
    if start < 0:
        return None
    try:
        player, _ = json.JSONDecoder().raw_decode(html, start + len(PLAYER_RESPONSE))
    except ValueError:
        return None
    return player if isinstance(player, dict) else None
