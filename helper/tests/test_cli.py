"""The helper's command line contract: one JSON document on stdout, logs on
stderr, a non-zero exit with {"error": ...} on failure. Offline."""
import io
import json
import logging
import os
import subprocess
import sys
from datetime import date, datetime

import pytest

from helper import cli
from helper.providers import registry, ytdlp
from helper.providers.base import ListError

CLI = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'cli.py')


def call(monkeypatch, capsys, *argv, stdin=''):
    monkeypatch.setattr(sys, 'stdin', io.StringIO(stdin))
    code = cli.main(['cli.py', *argv])
    out = capsys.readouterr().out
    return code, json.loads(out)


def test_platform_names_the_platform_and_cleans_the_link(monkeypatch, capsys):
    code, out = call(monkeypatch, capsys, 'platform', 'https://rumble.com/c/chan/?utm_source=x#top')
    assert code == 0
    assert out == {'platform': 'rumble', 'url': 'https://rumble.com/c/chan', 'kind': 'channel'}
    # Query parts that carry the video id survive; tracking tags do not
    _, out = call(monkeypatch, capsys, 'platform', 'https://kick.com/xqc?clip=clip_01ABC&utm_source=x')
    assert out == {'platform': 'kick', 'url': 'https://kick.com/xqc/clips/clip_01ABC', 'kind': 'video'}
    _, out = call(monkeypatch, capsys, 'platform', 'https://clips.twitch.tv/SlugName?tt_medium=x')
    assert out == {'platform': 'twitch', 'url': 'https://clips.twitch.tv/SlugName', 'kind': 'video'}
    _, out = call(monkeypatch, capsys, 'platform', 'https://youtu.be/abcdefghijk')
    assert out['platform'] == 'youtube'
    _, out = call(monkeypatch, capsys, 'platform', 'https://example.org/x')
    assert out['platform'] == 'generic'


@pytest.mark.parametrize('argv', [
    ['platform', 'http://127.0.0.1:5000/'], ['channel', 'http://10.0.0.1/c'],
    ['video', 'ftp://rumble.com/v'], ['list', 'http://localhost/c', '5'],
])
def test_private_links_are_refused_before_anything_is_fetched(monkeypatch, capsys, argv):
    monkeypatch.setattr(ytdlp, 'extract', lambda *a, **k: pytest.fail('fetched'))
    code, out = call(monkeypatch, capsys, *argv)
    assert code == 1 and out['error']


@pytest.mark.parametrize('argv', [[], ['nope'], ['channel'], ['list', 'https://rumble.com/c/x'],
                                  ['list', 'https://rumble.com/c/x', '0'], ['list', 'https://rumble.com/c/x', 'many']])
def test_bad_usage_is_a_json_error(monkeypatch, capsys, argv):
    code, out = call(monkeypatch, capsys, *argv)
    assert code == 1 and 'error' in out


def test_channel_prints_the_resolved_channel(monkeypatch, capsys):
    info = {'name': 'Chan', 'url': 'https://rumble.com/c/chan', 'platform': 'rumble', 'channel_id': 'chan'}
    monkeypatch.setattr(registry, 'resolve_channel', lambda url: info)
    code, out = call(monkeypatch, capsys, 'channel', 'https://rumble.com/c/chan')
    assert (code, out) == (0, info)


def test_channel_that_cannot_be_read_is_an_error(monkeypatch, capsys):
    monkeypatch.setattr(registry, 'resolve_channel', lambda url: None)
    code, out = call(monkeypatch, capsys, 'channel', 'https://rumble.com/c/chan')
    assert code == 1 and 'Could not read' in out['error']


def test_list_takes_known_ids_on_stdin_and_dates_become_text(monkeypatch, capsys):
    info = {'name': 'Chan', 'url': 'https://rumble.com/c/chan', 'platform': 'rumble', 'channel_id': 'chan'}
    monkeypatch.setattr(registry, 'resolve_channel', lambda url: info)
    seen = {}

    def list_videos(self, channel, limit, known):
        seen.update(url=channel.url, limit=limit, known=known)
        return [{'video_id': 'e1', 'url': 'https://rumble.com/v1-a.html',
                 'upload_date': date(2026, 1, 2), 'published_at': datetime(2026, 1, 2, 3, 4)}]
    monkeypatch.setattr(registry.RumbleProvider, 'list_videos', list_videos)
    code, out = call(monkeypatch, capsys, 'list', 'https://rumble.com/c/chan', '7', stdin='["e0", "e9"]')
    assert code == 0
    assert seen == {'url': 'https://rumble.com/c/chan', 'limit': 7, 'known': {'e0', 'e9'}}
    assert out['channel'] == info
    assert out['videos'][0]['url'] == 'https://rumble.com/v1-a.html'
    assert out['videos'][0]['upload_date'] == '2026-01-02'
    assert out['videos'][0]['published_at'] == '2026-01-02T03:04:00'


def test_list_cookie_file_reaches_yt_dlp_and_known_may_be_an_object(monkeypatch, capsys):
    monkeypatch.setattr(registry, 'resolve_channel', lambda url: {})
    monkeypatch.setattr(ytdlp, 'COOKIE_FILE', None)
    monkeypatch.setattr(registry.GenericProvider, 'list_videos', lambda self, channel, limit, known: [])
    code, _ = call(monkeypatch, capsys, 'list', 'https://example.org/c', '3', stdin='{"cookies": "c.txt", "known": []}')
    assert code == 0 and ytdlp.COOKIE_FILE == 'c.txt'
    assert ytdlp.base_opts()['cookiefile'] == 'c.txt'


def test_clips_answers_with_the_providers_clips_and_reads_known_ids(monkeypatch, capsys):
    info = {'name': 'Chan', 'url': 'https://www.twitch.tv/chan', 'platform': 'twitch', 'channel_id': '42'}
    monkeypatch.setattr(registry, 'resolve_channel', lambda url: info)
    seen = {}

    def list_clips(self, channel, limit, known, all_time=False):
        seen.update(url=channel.url, limit=limit, known=known, all_time=all_time)
        return [{'video_id': '123', 'url': 'https://www.twitch.tv/chan/clip/Slug', 'content_type': 'clip'}]
    monkeypatch.setattr(registry.TwitchProvider, 'list_clips', list_clips)
    monkeypatch.setattr(registry.TwitchProvider, 'list_videos', lambda *a: pytest.fail('listed videos'))
    code, out = call(monkeypatch, capsys, 'clips', 'https://www.twitch.tv/chan', '4', stdin='{"known": ["9", 8]}')
    assert code == 0
    assert seen == {'url': 'https://www.twitch.tv/chan', 'limit': 4, 'known': {'9', '8'}, 'all_time': False}
    assert out == {'channel': info, 'videos': [{'video_id': '123', 'url': 'https://www.twitch.tv/chan/clip/Slug',
                                               'content_type': 'clip'}]}


@pytest.mark.parametrize('argv', [('clips', 'https://rumble.com/c/chan', '3'), ('clips', 'https://www.twitch.tv/chan', '0')])
def test_clips_of_a_platform_without_clips_or_a_bad_limit_is_an_error(monkeypatch, capsys, argv):
    monkeypatch.setattr(registry, 'resolve_channel', lambda url: pytest.fail('read the channel'))
    code, out = call(monkeypatch, capsys, *argv)
    assert code == 1
    assert out['error'] in ('Rumble has no clips to list', 'limit must be a positive number')


def test_a_failed_listing_is_a_json_error(monkeypatch, capsys):
    monkeypatch.setattr(registry, 'resolve_channel', lambda url: {})

    def fail(self, channel, limit, known):
        raise ListError('Could not fetch the page')
    monkeypatch.setattr(registry.RumbleProvider, 'list_videos', fail)
    code, out = call(monkeypatch, capsys, 'list', 'https://rumble.com/c/chan', '3')
    assert (code, out) == (1, {'error': 'Could not fetch the page'})


def test_an_unexpected_crash_is_a_json_error(monkeypatch, capsys):
    def boom(url):
        raise RuntimeError('boom')
    monkeypatch.setattr(registry, 'resolve_channel', boom)
    code, out = call(monkeypatch, capsys, 'channel', 'https://rumble.com/c/chan')
    assert code == 1 and 'boom' in out['error']


def test_video_prints_the_video_with_its_real_link(monkeypatch, capsys):
    video = {'video_id': 'e1', 'url': 'https://rumble.com/v1-a.html', 'channel_id': 'chan'}
    monkeypatch.setattr(registry.RumbleProvider, 'video_info', lambda self, url: video)
    code, out = call(monkeypatch, capsys, 'video', 'https://rumble.com/v1-a.html?utm_source=x')
    assert (code, out) == (0, video)


def test_video_that_cannot_be_read_is_an_error(monkeypatch, capsys):
    monkeypatch.setattr(registry.GenericProvider, 'video_info', lambda self, url: None)
    code, out = call(monkeypatch, capsys, 'video', 'https://example.org/v')
    assert code == 1 and 'Could not read' in out['error']


def test_youtube_is_left_to_the_server(monkeypatch, capsys):
    for command in (['video', 'https://www.youtube.com/watch?v=jNQXAC9IVRw'],
                    ['list', 'https://www.youtube.com/@jawed', '3']):
        code, out = call(monkeypatch, capsys, *command)
        assert code == 1 and 'YouTube' in out['error']


def test_stdin_that_is_not_json_is_an_error(monkeypatch, capsys):
    code, out = call(monkeypatch, capsys, 'video', 'https://example.org/v', stdin='{nope')
    assert code == 1 and 'not JSON' in out['error']


def test_yt_dlp_logs_go_to_stderr_not_stdout():
    assert ytdlp.base_opts()['logger'] is logging.getLogger('yt_dlp')


def test_script_prints_only_the_json_document():
    """Run as the server does: python3 helper/cli.py, from another folder, no network needed."""
    done = subprocess.run([sys.executable, '-I', CLI, 'platform', 'https://kick.com/x?a=b'],
                          capture_output=True, text=True, cwd=os.path.dirname(CLI), stdin=subprocess.DEVNULL)
    assert done.returncode == 0
    assert json.loads(done.stdout) == {'platform': 'kick', 'url': 'https://kick.com/x', 'kind': 'channel'}
    failed = subprocess.run([sys.executable, '-I', CLI, 'platform', 'http://127.0.0.1/'],
                            capture_output=True, text=True, stdin=subprocess.DEVNULL)
    assert failed.returncode == 1 and 'error' in json.loads(failed.stdout)


def test_live_status_answers_per_channel(monkeypatch, capsys):
    from helper.providers.base import LiveCheckError
    rumble, twitch, kick = (registry.provider_for_platform(name) for name in ('rumble', 'twitch', 'kick'))
    seen = []

    def live(channel):
        seen.append(channel)
        return {'stream_id': 's1', 'url': 'https://www.twitch.tv/chan', 'started_at': datetime(2026, 12, 1, 9, 30)}

    def broken(channel):
        raise LiveCheckError('Could not reach Kick: timeout')
    monkeypatch.setattr(twitch, 'live_status', live)
    monkeypatch.setattr(rumble, 'live_status', lambda channel: None)
    monkeypatch.setattr(kick, 'live_status', broken)
    channels = [
        {'id': 1, 'platform': 'twitch', 'url': 'https://www.twitch.tv/chan', 'channel_id': '123'},
        {'id': 2, 'platform': 'rumble', 'url': 'https://rumble.com/c/chan', 'channel_id': 'chan'},
        {'id': 3, 'platform': 'kick', 'url': 'https://kick.com/chan', 'channel_id': '9'},
        {'id': 4, 'platform': 'odysee', 'url': 'https://odysee.com/@chan', 'channel_id': 'x'},
        {'id': 5, 'platform': 'nope', 'url': 'https://example.org/chan', 'channel_id': 'y'},
    ]
    code, out = call(monkeypatch, capsys, 'live-status', stdin=json.dumps({'channels': channels, 'cookies': None}))
    assert code == 0
    assert out == {
        'live': {'1': {'stream_id': 's1', 'url': 'https://www.twitch.tv/chan', 'started_at': '2026-12-01T09:30:00'},
                 '2': None, '4': None, '5': None},
        'errors': {'3': 'Could not reach Kick: timeout'},
    }
    assert (seen[0].url, seen[0].channel_id, seen[0].platform) == ('https://www.twitch.tv/chan', '123', 'twitch')


def test_live_status_puts_an_unexpected_failure_in_errors(monkeypatch, capsys):
    twitch = registry.provider_for_platform('twitch')
    monkeypatch.setattr(twitch, 'live_status', lambda channel: {}['stream'])
    code, out = call(monkeypatch, capsys, 'live-status', stdin=json.dumps(
        {'channels': [{'id': 7, 'platform': 'twitch', 'url': 'https://www.twitch.tv/x', 'channel_id': '1'}]}))
    assert code == 0 and out == {'live': {}, 'errors': {'7': "KeyError: 'stream'"}}



def test_live_status_checks_channels_side_by_side(monkeypatch, capsys):
    # Each check waits for the others to start: one at a time it would time out
    import threading
    started = threading.Barrier(3, timeout=5)
    twitch = registry.provider_for_platform('twitch')
    monkeypatch.setattr(twitch, 'live_status', lambda channel: (started.wait(), None)[1])
    channels = [{'id': i, 'platform': 'twitch', 'url': f'https://www.twitch.tv/c{i}', 'channel_id': str(i)}
                for i in range(3)]
    code, out = call(monkeypatch, capsys, 'live-status', stdin=json.dumps({'channels': channels}))
    assert code == 0 and out == {'live': {'0': None, '1': None, '2': None}, 'errors': {}}

@pytest.mark.parametrize('stdin', ['', '{"cookies": null}', '{"channels": "x"}', '[1, 2]', '{"channels": [1]}'])
def test_live_status_needs_a_channel_list(monkeypatch, capsys, stdin):
    code, out = call(monkeypatch, capsys, 'live-status', stdin=stdin)
    assert code == 1 and 'channels' in out['error']


def test_tools_lists_versions_in_order_and_marks_what_is_missing(monkeypatch, capsys):
    import importlib.metadata
    asked = []

    def version(name):
        if name == 'curl_cffi':
            raise importlib.metadata.PackageNotFoundError(name)
        return '9.9'

    class Done:
        returncode = 0
        stdout = 'ffmpeg version 7.1.2 Copyright\nbuilt with gcc\n'

    monkeypatch.setattr(importlib.metadata, 'version', version)
    monkeypatch.setattr(subprocess, 'run', lambda *a, **k: Done())
    monkeypatch.setattr(cli.hwencode, 'describe', lambda enabled: asked.append(enabled) or
                        {'name': 'Hardware encoding', 'version': 'Off', 'problem': None})
    code, out = call(monkeypatch, capsys, 'tools', stdin='{"hardware": true}')
    assert code == 0 and asked == [True]
    assert [row['name'] for row in out] == ['yt-dlp (platform helper)', 'streamlink', 'curl_cffi', 'ffmpeg',
                                            'Platform helper', 'Hardware encoding']
    rows = {row['name']: row for row in out}
    assert rows['streamlink']['version'] == '9.9' and rows['streamlink']['problem'] is None
    assert rows['ffmpeg']['version'] == '7.1.2'
    assert rows['curl_cffi']['version'] is None and rows['curl_cffi']['problem'] == 'Not found'
    assert rows['Platform helper']['version'].startswith('Python ')
    assert rows['Hardware encoding']['purpose'] == 'Encodes exact clip cuts on the GPU'
    call(monkeypatch, capsys, 'tools')
    assert asked == [True, False]
