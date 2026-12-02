"""The yt-dlp plugin for Kick past broadcasts (helper/ytdlp_plugins), offline with faked Kick answers."""

import importlib.util
from pathlib import Path

import pytest
import yt_dlp.extractor.kick as kick_extractors
from yt_dlp import YoutubeDL
from yt_dlp.extractor.common import plugin_ies_overrides
from yt_dlp.extractor.kick import KickClipIE, KickVODIE
from yt_dlp.utils import ExtractorError

PLUGIN = Path(__file__).resolve().parents[1] / 'ytdlp_plugins/tributary/yt_dlp_plugins/extractor/tributary_kick.py'
UUID = 'f8c1bd14-b371-46a2-91a0-88f0065ccc6d'
URL = f'https://kick.com/tcftv/videos/{UUID}'
WEB_ID = '01a20d2c-0000-7000-8000-000000000001'
PLAYLIST = 'https://stream.kick.com/x/ivs/v1/1/A/2026/11/27/20/1/B/media/hls/master.m3u8'

ANSWERS = {
    'https://kick.com/api/v2/channels/tcftv/videos': [
        {'id': 1, 'start_time': '2026-11-27 19:00:00', 'video': {'uuid': 'other'}},
        {'id': 2, 'channel_id': 126939654, 'session_title': 'REACTION VIDEOS', 'start_time': '2026-11-27 20:01:58',
         'duration': 90000, 'views': 12, 'is_live': False, 'is_mature': False,
         'categories': [{'name': 'Just Chatting'}], 'thumbnail': {'src': 'https://web.kick.com/api/v1/channels/126939654/thumbnail.jpeg?height=720'},
         'video': {'uuid': UUID, 'created_at': '2026-11-27T20:02:03.000000Z'}},
    ],
    'https://web.kick.com/api/v1/channels/126939654/videos': {'data': [
        {'id': 'someother', 'start_time': '2026-11-27T19:00:00Z', 'recording_url': ''},
        {'id': WEB_ID, 'start_time': '2026-11-27T20:01:58Z', 'recording_url': ''},
    ]},
    f'https://web.kick.com/api/v1/channels/126939654/videos/{WEB_ID}': {'data': {'id': WEB_ID, 'recording_url': PLAYLIST}},
    'https://kick.com/api/v2/channels/tcftv': {'slug': 'tcftv', 'user_id': 99, 'user': {'username': 'TCFtv', 'bio': 'bio'}},
}


@pytest.fixture(scope='module')
def plugin():
    """The plugin module; loading it replaces kick:vod, which is put back afterwards."""
    original = kick_extractors.KickVODIE
    spec = importlib.util.spec_from_file_location('tributary_kick_plugin', PLUGIN)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    yield module
    kick_extractors.KickVODIE = original
    plugin_ies_overrides.value[original].clear()


def extract(plugin, answers):
    ie = plugin.TributaryKickVODIE(YoutubeDL({'quiet': True}))

    def answer(url, *args, **kwargs):
        if url not in answers:
            # What Kick says to yt-dlp's own kick:vod when it refuses it
            raise ExtractorError('HTTP Error 405: Method Not Allowed', expected=True)
        return answers[url]
    ie._download_json = answer
    ie._extract_m3u8_formats = lambda url, *args, **kwargs: [{'format_id': '360p', 'url': url, 'height': 360}]
    return ie, ie.extract(URL)


def test_takes_the_playlist_from_the_web_api_and_keeps_kick_vod_id_and_archive_key(plugin):
    ie, info = extract(plugin, ANSWERS)
    assert info['formats'] == [{'format_id': '360p', 'url': PLAYLIST, 'height': 360}]
    assert info['id'] == UUID
    assert info['title'] == 'REACTION VIDEOS'
    # The video's creation time, as the helper's listing gives it (episode numbers)
    assert info['timestamp'] == 1795809723
    assert info['duration'] == 90.0
    assert (info['channel'], info['channel_id'], info['uploader'], info['uploader_id']) == ('tcftv', '126939654', 'TCFtv', '99')
    assert info['thumbnails'] == [{'url': 'https://web.kick.com/api/v1/channels/126939654/thumbnail.jpeg?height=720', 'ext': 'jpg'}]
    assert ie.ie_key() == 'KickVOD'
    assert YoutubeDL._make_archive_id(None, {**info, 'extractor_key': ie.ie_key()}) == f'kickvod {UUID}'


def test_a_playlist_in_the_list_itself_is_used_without_asking_for_the_video(plugin):
    videos = [{'start_time': '2026-11-27T20:01:58Z', 'recording_url': PLAYLIST, 'id': WEB_ID}]
    assert plugin.recording_url({'start_time': '2026-11-27 20:01:58'}, videos, lambda _: pytest.fail('asked')) == PLAYLIST


def test_no_matching_broadcast_or_playlist_is_an_error(plugin):
    assert plugin.recording_url({'start_time': '2026-11-27 20:01:59'}, [{'start_time': '2026-11-27T20:01:58Z', 'id': 'x'}], dict) is None
    answers = {**ANSWERS, f'https://web.kick.com/api/v1/channels/126939654/videos/{WEB_ID}': {'data': {'recording_url': ''}}}
    with pytest.raises(Exception, match='no playlist'):
        extract(plugin, answers)
    with pytest.raises(Exception, match='no longer lists'):
        extract(plugin, {**ANSWERS, 'https://kick.com/api/v2/channels/tcftv/videos': []})


def test_clips_stay_with_yt_dlps_own_extractor(plugin):
    clip = 'https://kick.com/tcftv/clips/clip_01M8NPHJH9Y80QDMCGYEXT1C14'
    assert not plugin.TributaryKickVODIE.suitable(clip)
    assert KickClipIE.suitable(clip)
    assert plugin.TributaryKickVODIE.suitable(URL)


def test_yt_dlps_own_kick_vod_is_used_when_kick_answers_it(plugin, monkeypatch):
    own = {'id': UUID, 'title': 'own', 'channel_id': '668', 'formats': [],
           'thumbnails': [{'url': 'https://images.kick.com/video_thumbnails/x/720.jpeg'}]}
    monkeypatch.setattr(KickVODIE, '_real_extract', lambda self, url: own)
    ie, info = extract(plugin, {})
    assert (info['id'], info['title'], info['channel_id']) == (UUID, 'own', '668')
    assert info['thumbnails'] == [{'url': 'https://images.kick.com/video_thumbnails/x/720.jpeg', 'ext': 'jpg'}]
