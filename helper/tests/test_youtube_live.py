"""YouTube's live check: the channel's /live page, read without the network."""

import json
from datetime import datetime

import pytest

from helper.providers import youtube
from helper.providers.base import LiveCheckError
from helper.providers.registry import provider_for_platform

CHANNEL_ID = 'UC4QobU6STFB0P71PMvOGN5A'


class Channel:
    url = f'https://www.youtube.com/channel/{CHANNEL_ID}'
    channel_id = CHANNEL_ID
    name = 'jawed'


class Response:
    def __init__(self, text='', status_code=200):
        self.text, self.status_code = text, status_code


def page(details, broadcast=None):
    player = {'videoDetails': details,
              'microformat': {'playerMicroformatRenderer': {'liveBroadcastDetails': broadcast or {}}}}
    return f'<script>var ytInitialPlayerResponse = {json.dumps(player)};var meta = {{}};</script>'


@pytest.fixture
def answer(monkeypatch):
    asked = []

    def serve(response):
        def get(url, **kwargs):
            asked.append(url)
            if isinstance(response, Exception):
                raise response
            return response
        monkeypatch.setattr(youtube.requests, 'get', get)
        return asked
    return serve


def test_youtube_records_live():
    assert provider_for_platform('youtube').records_live


def test_a_live_stream_is_its_own_vod(answer):
    asked = answer(Response(page(
        {'videoId': 'abcdefghijk', 'isLive': True, 'channelId': CHANNEL_ID, 'title': 'On air',
         'thumbnail': {'thumbnails': [{'url': 'small.jpg'}, {'url': 'big.jpg'}]}},
        {'startTimestamp': '2026-12-01T15:00:00+00:00'})))
    info = youtube.YouTubeProvider().live_status(Channel())
    assert asked == [f'https://www.youtube.com/channel/{CHANNEL_ID}/live']
    assert info == {
        'stream_id': 'abcdefghijk', 'title': 'On air', 'started_at': datetime(2026, 12, 1, 15, 0),
        'thumbnail_url': 'big.jpg', 'url': 'https://www.youtube.com/watch?v=abcdefghijk',
        'vod_id': 'abcdefghijk', 'vod_url': 'https://www.youtube.com/watch?v=abcdefghijk',
    }


@pytest.mark.parametrize('details', [
    {'videoId': 'abcdefghijk', 'isLive': True, 'isUpcoming': True, 'channelId': CHANNEL_ID},
    {'videoId': 'abcdefghijk', 'channelId': CHANNEL_ID},
    # /live can play another channel's stream (a raid or a featured one)
    {'videoId': 'abcdefghijk', 'isLive': True, 'channelId': 'UCxxxxxxxxxxxxxxxxxxxxxx'},
])
def test_upcoming_ended_or_foreign_streams_are_not_live(answer, details):
    answer(Response(page(details)))
    assert youtube.YouTubeProvider().live_status(Channel()) is None


def test_a_channel_page_without_a_player_is_not_live(answer):
    answer(Response('<script>var ytInitialData = {};</script>'))
    assert youtube.YouTubeProvider().live_status(Channel()) is None


@pytest.mark.parametrize('response', [
    Response('<html>Before you continue</html>'),
    Response('', status_code=429),
    OSError('timed out'),
])
def test_a_page_that_says_nothing_is_an_error_not_an_ended_stream(answer, response):
    answer(response)
    with pytest.raises(LiveCheckError):
        youtube.YouTubeProvider().live_status(Channel())


def test_the_channel_id_comes_from_the_link_when_not_stored(answer):
    asked = answer(Response('<script>var ytInitialData = {};</script>'))

    class Linked(Channel):
        channel_id = None
    youtube.YouTubeProvider().live_status(Linked())
    assert asked == [f'https://www.youtube.com/channel/{CHANNEL_ID}/live']


def test_no_channel_id_is_an_error(answer):
    answer(Response(''))

    class Handle(Channel):
        url, channel_id = 'https://www.youtube.com/@jawed', None
    with pytest.raises(LiveCheckError):
        youtube.YouTubeProvider().live_status(Handle())
