"""The providers' shared helpers, Twitch's video states and Rumble's live check."""

import json
from datetime import datetime

import pytest

from helper.providers import twitch
from helper.providers.base import NOT_YET, utc_time
from helper.providers.rumble import RumbleProvider


def test_utc_time_reads_every_platform_form():
    assert utc_time('2026-10-10T20:08:12Z') == datetime(2026, 10, 10, 20, 8, 12)
    assert utc_time('2026-10-10T15:08:12-05:00') == datetime(2026, 10, 10, 20, 8, 12)
    assert utc_time('2026-10-10 20:08:12') == datetime(2026, 10, 10, 20, 8, 12)
    assert utc_time(None) is None
    assert utc_time(1760000000) is None
    assert utc_time('soon') is None


def twitch_node(status):
    return {'id': '123', 'title': 't', 'status': status, 'broadcastType': 'ARCHIVE',
            'publishedAt': '2026-10-10T20:08:12Z', 'lengthSeconds': 60}


def test_twitch_video_states():
    assert twitch._video(twitch_node('RECORDED'))['live_status'] == 'was_live'
    assert twitch._video(twitch_node('RECORDING'))['live_status'] == 'is_live'
    for status in ('UNPROCESSED', 'PENDING_TRANSCODE', 'FAILED', None):
        assert twitch._video(twitch_node(status))['live_status'] == 'post_live'
        assert twitch._video(twitch_node(status))['live_status'] in NOT_YET


def test_twitch_lists_only_finished_videos(monkeypatch):
    edges = [{'cursor': str(i), 'node': twitch_node(status)}
             for i, status in enumerate(('RECORDED', 'RECORDING', 'PENDING_TRANSCODE'))]
    for i, edge in enumerate(edges):
        edge['node']['id'] = str(i)
    monkeypatch.setattr(twitch, '_gql', lambda query, variables: {
        'user': {'videos': {'edges': edges, 'pageInfo': {'hasNextPage': False}}}})

    class Channel:
        name, url, channel_id = 'Chan', 'https://www.twitch.tv/chan', 'chan'
    videos = twitch.TwitchProvider().list_videos(Channel(), 50, set())
    assert [v['video_id'] for v in videos] == ['v0']


class Response:
    def __init__(self, body):
        self.body = body

    def raise_for_status(self):
        pass

    def json(self):
        return self.body


def test_twitch_answers_with_errors_still_count_when_they_carry_data(monkeypatch):
    answers = [
        {'data': {'user': None}, 'errors': [{'message': 'no such login'}]},
        {'errors': [{'message': 'service unavailable'}]},
    ]
    monkeypatch.setattr(twitch.requests, 'post', lambda *a, **k: Response(answers.pop(0)))
    assert twitch._gql('q', {}) == {'user': None}
    assert twitch._gql('q', {}) is None


def test_twitch_gone_channel_is_offline_not_unknown(monkeypatch):
    monkeypatch.setattr(twitch, '_gql', lambda query, variables: {'user': None})

    class Channel:
        url, channel_id = 'https://www.twitch.tv/gone', 'gone'
    assert twitch.TwitchProvider().live_status(Channel()) is None


def rumble_page(items):
    return '<script type="application/json">' + json.dumps({'items': items}) + '</script>'


def live_item(owner, video_id):
    return {'object_type': 'video', 'livestream_status': 2, 'title': video_id,
            'by': {'relative_url': owner}, 'relative_url': f'/{video_id}-live.html',
            'videos': [{'type': 'hls', 'url': f'hls://{video_id}'}]}


@pytest.mark.parametrize('channel_url, expected', [
    ('https://rumble.com/c/chan', 'v1own'),
    ('https://rumble.com/c/Chan/videos', 'v1own'),
    ('https://rumble.com/chan', 'v1own'),
    ('https://rumble.com/', None),
])
def test_rumble_live_check_takes_only_the_channels_own_stream(channel_url, expected):
    provider = RumbleProvider()
    provider.extractor._fetch_html = lambda url: rumble_page([
        live_item('/c/featured', 'v1other'), live_item('/c/Chan', 'v1own')])

    class Channel:
        url = channel_url
    info = provider.live_status(Channel())
    assert (info['stream_id'] if info else None) == expected


def test_rumble_dates_that_are_not_text_are_ignored():
    extractor = RumbleProvider().extractor
    assert extractor._parse_pub_date(1760000000) is None
    assert extractor._parse_pub_time({'date': 'x'}) is None
    assert extractor._parse_pub_time('2024-01-15T12:00:00-05:00') == datetime(2024, 1, 15, 17, 0)


def test_rumble_channel_keeps_the_banner_it_read():
    provider = RumbleProvider()
    provider.extractor.extract_channel_info = lambda url: {
        'name': 'Chan', 'thumbnail': 'https://img/avatar', 'banner': 'https://img/banner'}
    info = provider.channel_from_url('https://rumble.com/c/chan')
    assert info['name'] == 'Chan'
    assert info['banner'] == 'https://img/banner'


def test_twitch_and_kick_channels_carry_the_platforms_own_id(monkeypatch):
    from helper.providers import kick
    from helper.providers.twitch import TwitchProvider
    from helper.providers.kick import KickProvider
    monkeypatch.setattr(TwitchProvider, '_user', staticmethod(
        lambda login: {'id': '37402112', 'login': 'shroud', 'displayName': 'shroud'}))
    twitch_channel = TwitchProvider().channel_from_url('https://www.twitch.tv/shroud')
    assert (twitch_channel['channel_id'], twitch_channel['handle']) == ('37402112', 'shroud')
    monkeypatch.setattr(kick, '_channel', lambda slug, error=None: {'id': 668, 'slug': 'adin-ross', 'user': {}})
    kick_channel = KickProvider().channel_from_url('https://kick.com/adin-ross')
    assert (kick_channel['channel_id'], kick_channel['handle']) == ('668', 'adin-ross')
    video = kick._channel_fields({'id': 668, 'slug': 'adin-ross'})
    assert video['channel_id'] == '668' and video['channel_url'] == 'https://kick.com/adin-ross'


def test_twitch_videos_name_their_channel_by_the_platforms_own_id(monkeypatch):
    from helper.providers import ytdlp
    from helper.providers.twitch import TwitchProvider
    monkeypatch.setattr(TwitchProvider, '_user', staticmethod(lambda login: {'id': '37402112', 'login': login}))
    # A past broadcast: yt-dlp names only the login
    monkeypatch.setattr(ytdlp, 'video_metadata', lambda url: {
        'video_id': 'v1', 'channel_id': 'shroud', 'channel_url': None, 'content_type': None})
    vod = TwitchProvider().video_info('https://www.twitch.tv/videos/1')
    assert (vod['channel_id'], vod['handle'], vod['channel_url']) == ('37402112', 'shroud', 'https://www.twitch.tv/shroud')
    # A clip: yt-dlp gives the broadcaster's number, the link the login
    monkeypatch.setattr(ytdlp, 'video_metadata', lambda url: {
        'video_id': '9', 'channel_id': '37402112', 'channel_url': None, 'content_type': 'clip'})
    clip = TwitchProvider().video_info('https://www.twitch.tv/shroud/clip/Slug')
    assert (clip['channel_id'], clip['handle']) == ('37402112', 'shroud')
    # Twitch not answering still leaves the number or the login yt-dlp gave
    monkeypatch.setattr(TwitchProvider, '_user', staticmethod(lambda login: None))
    assert TwitchProvider().video_info('https://www.twitch.tv/shroud/clip/Slug')['channel_id'] == '37402112'


def test_rumble_live_stream_is_known_by_its_embed_id(monkeypatch):
    provider = RumbleProvider()
    channel_page = rumble_page([live_item('/c/Chan', 'v7go45s')])
    video_page = ('<script type="application/ld+json">[{"@type":"VideoObject","name":"Live",'
                  '"embedUrl":"https://rumble.com/embed/v7ehr8a/","url":"https://rumble.com/v7go45s-live.html"}]</script>')
    fetched = []

    def fetch(url):
        fetched.append(url)
        return channel_page if url == 'https://rumble.com/c/chan' else video_page
    provider.extractor._fetch_html = fetch

    class Channel:
        url = 'https://rumble.com/c/chan'
    info = provider.live_status(Channel())
    assert (info['stream_id'], info['vod_id']) == ('v7ehr8a', 'v7ehr8a')
    assert info['vod_url'] == 'https://rumble.com/v7go45s-live.html'
    assert fetched == ['https://rumble.com/c/chan', 'https://rumble.com/v7go45s-live.html']
    # The stream's page can't be read: the page id stands in
    provider.extractor._fetch_html = lambda url: channel_page if url == 'https://rumble.com/c/chan' else None
    assert provider.live_status(Channel())['stream_id'] == 'v7go45s'


def test_twitch_live_vod_id_is_the_listings_video_id(monkeypatch):
    answers = {
        twitch.LIVE_QUERY: {'user': {'login': 'chan', 'stream': {
            'id': '555', 'type': 'live', 'title': 'Live', 'archiveVideo': {'id': '2301'}}}},
        twitch.VIDEOS_QUERY: {'user': {'videos': {'edges': [{'cursor': 'c', 'node': {
            'id': '2301', 'status': 'RECORDED', 'broadcastType': 'ARCHIVE'}}], 'pageInfo': {'hasNextPage': False}}}},
    }
    monkeypatch.setattr(twitch, '_gql', lambda query, variables: answers[query])

    class Channel:
        name, url, channel_id = 'Chan', 'https://www.twitch.tv/chan', '123'
    provider = twitch.TwitchProvider()
    vod_id = provider.live_status(Channel())['vod_id']
    assert vod_id == 'v2301'
    assert [v['video_id'] for v in provider.list_videos(Channel(), 10, set())] == [vod_id]


def test_kick_live_vod_id_is_the_listings_video_id(monkeypatch):
    from helper.providers import kick
    answers = {
        'v2/channels/chan': {'id': 9, 'slug': 'chan', 'livestream': {'id': 77, 'is_live': True}},
        # The listing reads it once the stream has ended
        'v2/channels/chan/videos': [{'id': 77, 'is_live': False, 'session_title': 'Live',
                                     'video': {'uuid': '0f1e2d3c-uuid'}}],
    }
    monkeypatch.setattr(kick, '_get', lambda path, error=None: answers[path])

    class Channel:
        name, url, channel_id = 'Chan', 'https://kick.com/chan', '9'
    provider = kick.KickProvider()
    vod_id = provider.live_status(Channel())['vod_id']
    assert vod_id == '0f1e2d3c-uuid'
    assert [v['video_id'] for v in provider.list_videos(Channel(), 10, set())] == [vod_id]


def test_twitch_expiry_is_the_delete_date_in_utc():
    node = twitch_node('RECORDED')
    assert twitch._video(node)['expires_at'] is None
    node['deletedAt'] = '2026-11-09T15:08:12-05:00'
    assert twitch._video(node)['expires_at'] == datetime(2026, 11, 9, 20, 8, 12)


def kick_entry(**video):
    return {'id': 5, 'duration': 3600000, 'is_live': False, 'session_title': 's',
            'video': {'uuid': 'u', 'created_at': '2026-10-10 20:00:00', **video}}


def test_kick_expiry_is_published_plus_length_plus_keep_days():
    from datetime import timedelta
    from helper.providers import kick
    plain = kick._video(kick_entry(), {'slug': 'c'})['expires_at']
    assert plain == datetime(2026, 10, 10, 21, 0, 0) + timedelta(days=kick.KEEP_DAYS)
    verified = kick._video(kick_entry(), {'slug': 'c', 'verified': True})['expires_at']
    assert verified == datetime(2026, 10, 10, 21, 0, 0) + timedelta(days=kick.KEEP_DAYS_VERIFIED)


@pytest.mark.parametrize('video', [{'deleted_at': '2026-10-12 00:00:00'}, {'is_pruned': True}])
def test_kick_removed_video_has_no_expiry(video):
    from helper.providers import kick
    got = kick._video(kick_entry(**video), {'slug': 'c'})
    assert got['availability'] == 'removed'
    assert got['expires_at'] is None


def test_kick_expiry_needs_a_length_and_a_finished_stream():
    from helper.providers import kick
    no_length = {**kick_entry(), 'duration': None}
    live = {**kick_entry(), 'is_live': True}
    assert kick._video(no_length, {'slug': 'c'})['expires_at'] is None
    assert kick._video(live, {'slug': 'c'})['expires_at'] is None
