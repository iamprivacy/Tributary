"""YouTube live above 1080p: the format choice, joining a format's segments,
and a whole recording against a local stand-in for YouTube's segment server."""
import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.parse

import pytest

from helper import preview, recorder, ytlive

needs_ffmpeg = pytest.mark.skipif(shutil.which('ffmpeg') is None, reason='needs ffmpeg')
SEGMENTS = 6


def fmt(format_id, height=None, vcodec='none', acodec='none', fps=30, tbr=1000, abr=None, protocol='http_dash_segments_generator'):
    return {'format_id': format_id, 'height': height, 'vcodec': vcodec, 'acodec': acodec, 'fps': fps, 'tbr': tbr,
            'abr': abr, 'protocol': protocol, 'url': f'https://rr.example/{format_id}?x=1'}


LIVE = {
    'is_live': True,
    'formats': [
        fmt('95', 720, 'avc1.4d401f', 'mp4a.40.2', protocol='m3u8_native'),
        fmt('96', 1080, 'avc1.640028', 'mp4a.40.2', protocol='m3u8_native'),
        fmt('299', 1080, 'avc1.64002a', fps=60),
        fmt('303', 1080, 'vp09.00.41.08', fps=60),
        fmt('400', 1440, 'av01.0.12M.08', fps=60),
        fmt('308', 1440, 'vp09.00.50.08', fps=60),
        fmt('315', 2160, 'vp09.00.51.08', fps=60),
        fmt('140', acodec='mp4a.40.2', abr=128),
        fmt('251', acodec='opus', abr=160),
    ],
}


# ==================== The choice ====================

def test_the_tallest_video_is_taken_with_aac_sound():
    video, sound = ytlive.choose(LIVE, '')
    assert video['format_id'] == '315' and sound['format_id'] == '140'


def test_the_quality_caps_the_height_and_vp9_wins_a_tie():
    video, _ = ytlive.choose(LIVE, '1440')
    assert video['format_id'] == '308'
    without_vp9 = {'formats': [f for f in LIVE['formats'] if f['format_id'] not in ('308', '315')]}
    assert ytlive.choose(without_vp9, '')[0]['format_id'] == '400'


def test_nothing_above_1080p_or_no_sound_is_left_to_streamlink():
    assert ytlive.choose(LIVE, '1080') is None
    assert ytlive.choose({'formats': [f for f in LIVE['formats'] if (f['height'] or 0) <= 1080]}, '') is None
    assert ytlive.choose({'formats': [f for f in LIVE['formats'] if f['vcodec'] != 'none']}, '') is None
    assert ytlive.choose({}, '') is None


def test_opus_is_taken_when_there_is_no_aac():
    _, sound = ytlive.choose({'formats': [f for f in LIVE['formats'] if f['format_id'] != '140']}, '')
    assert sound['format_id'] == '251'


# ==================== The network ====================

def test_the_ip_family_and_proxy_come_from_the_servers_ytdlp_options(monkeypatch):
    monkeypatch.setenv(ytlive.ARGS_ENV, json.dumps(['-4', '--proxy', 'http://p:8080', '--cache-dir', '/c']))
    assert ytlive.network(ytlive.ytdlp_args()) == (socket.AF_INET, 'http://p:8080')
    assert ytlive.network(['-6']) == (socket.AF_INET6, None)
    monkeypatch.setenv(ytlive.ARGS_ENV, 'not json')
    assert ytlive.ytdlp_args() == []


def test_the_lookup_passes_the_servers_options_to_ytdlp(monkeypatch):
    monkeypatch.setenv(ytlive.ARGS_ENV, json.dumps(['-4']))
    seen = []

    def run(command, **_):
        seen.append(command)
        return subprocess.CompletedProcess(command, 0, json.dumps(LIVE), '')
    monkeypatch.setattr(ytlive.subprocess, 'run', run)
    assert ytlive.lookup('https://www.youtube.com/watch?v=x')['is_live']
    assert seen[0][-2:] == ['-4', 'https://www.youtube.com/watch?v=x'] and '--live-from-start' in seen[0]


def test_the_youtube_ytdlp_runs_without_the_helpers_own_packages(monkeypatch):
    monkeypatch.setenv('TRIBUTARY_HELPER_PYTHONPATH', '/opt/helper-py')
    monkeypatch.setenv('PYTHONPATH', '/opt/helper-py:/opt/apprise:/opt/curl_cffi')
    assert ytlive.ytdlp_env()['PYTHONPATH'] == '/opt/apprise:/opt/curl_cffi'
    monkeypatch.setenv('PYTHONPATH', '/opt/helper-py')
    assert 'PYTHONPATH' not in ytlive.ytdlp_env()
    monkeypatch.delenv('TRIBUTARY_HELPER_PYTHONPATH')
    assert ytlive.ytdlp_env()['PYTHONPATH'] == '/opt/helper-py'


def test_a_socks_proxy_cannot_fetch_segments():
    with pytest.raises(ytlive.LiveError):
        ytlive.use_network(None, 'socks5://p:1080')


# ==================== Segments ====================

def segments(folder, kind):
    """
    SEGMENTS one-second files, each a whole file of its own (its own header)
    with the stream's running timestamps, as YouTube serves a format's segments.
    """
    os.makedirs(folder, exist_ok=True)
    if kind == 'webm':
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30',
                        '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-g', '30',
                        '-t', str(SEGMENTS), '-f', 'segment', '-segment_time', '1', '-segment_format', 'webm',
                        os.path.join(folder, '%03d.webm')], check=True)
        names = sorted(os.listdir(folder))
        assert len(names) == SEGMENTS
        return [open(os.path.join(folder, name), 'rb').read() for name in names]
    # The mp4 muxer starts each file of its own at 0: DASH's fragments go on from the last,
    # each given the header to be a file of its own. AAC's frames don't end on the second: a hair less.
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=440:r=48000', '-c:a', 'aac',
                    '-t', str(SEGMENTS - 0.03), '-f', 'dash', '-seg_duration', '1', '-use_template', '1',
                    '-use_timeline', '0', '-init_seg_name', 'init.m4s', '-media_seg_name', 'c$Number%03d$.m4s',
                    os.path.join(folder, 'm.mpd')], check=True)
    names = sorted(name for name in os.listdir(folder) if name.startswith('c'))
    assert len(names) == SEGMENTS
    init = open(os.path.join(folder, 'init.m4s'), 'rb').read()
    return [init + open(os.path.join(folder, name), 'rb').read() for name in names]


def packets(path, stream):
    out = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', stream, '-count_packets', '-show_entries',
                          'stream=nb_read_packets', '-of', 'csv=p=0', path], capture_output=True, text=True)
    return int(out.stdout.strip() or 0)


@needs_ffmpeg
def test_webm_segments_are_joined_into_one_stream(tmp_path):
    parts = segments(str(tmp_path / 'v'), 'webm')
    raw = tmp_path / 'raw.webm'
    raw.write_bytes(b''.join(parts))
    joined = tmp_path / 'joined.webm'
    joined.write_bytes(b''.join(ytlive.segment_body(data, i == 0) for i, data in enumerate(parts)))
    # Joined as they come, ffmpeg reads the first file only
    assert packets(str(raw), 'v:0') < SEGMENTS * 30
    assert packets(str(joined), 'v:0') == SEGMENTS * 30


@needs_ffmpeg
def test_a_webm_segment_of_clusters_only_is_kept(tmp_path):
    parts = segments(str(tmp_path / 'v'), 'webm')
    later = ytlive.webm_body(parts[1], first=False)
    assert later[:4] == ytlive.CLUSTER_ID
    assert ytlive.segment_body(later, first=False) == later


@needs_ffmpeg
def test_mp4_segments_are_joined_into_one_stream(tmp_path):
    parts = segments(str(tmp_path / 'a'), 'mp4')
    joined = tmp_path / 'joined.mp4'
    joined.write_bytes(b''.join(ytlive.segment_body(data, i == 0) for i, data in enumerate(parts)))
    duration = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0',
                                     str(joined)], capture_output=True, text=True).stdout)
    assert abs(duration - SEGMENTS) < 0.2
    assert all(b'moov' not in ytlive.mp4_body(data, first=False)[:8] for data in parts[1:])


def test_a_segment_that_is_not_media_is_refused():
    with pytest.raises((ValueError, IndexError)):
        ytlive.segment_body(ytlive.EBML_ID + b'\x00', first=True)


# ==================== A recording ====================

class FakeYouTube:
    """
    Serves /video and /sound segments by &sq=N, the newest (X-Head-Seqnum) one
    more every tick. Each format's URL carries a token; the first token stops
    working (403) from segment 2 on, as a signed URL does when it runs out.
    """

    def __init__(self, video, sound, tick=0.15):
        self.media = {'video': video, 'sound': sound}
        self.tick = tick
        self.started = time.monotonic()
        self.lookups = 0
        self.live = True
        self.headers = {'User-Agent': 'Fake TV'}
        fake = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def answer(self, body: bool):
                url = urllib.parse.urlsplit(self.path)
                query = urllib.parse.parse_qs(url.query)
                kind = url.path.strip('/')
                head = fake.head()
                sq = int(query['sq'][0]) if 'sq' in query else None
                if self.headers.get('User-Agent') != 'Fake TV':
                    # Signed for the client that looked it up
                    self.send_response(400)
                    self.end_headers()
                    return
                if query.get('t') == ['old'] and (sq or head) >= 2:
                    self.send_response(403)
                    self.end_headers()
                    return
                if sq is None or sq > head or kind not in fake.media:
                    # The bare URL: an error with the header still there, as YouTube's tv client gets
                    self.send_response(500 if sq is None else 404)
                    self.send_header('X-Head-Seqnum', str(head))
                    self.end_headers()
                    return
                data = fake.media[kind][sq]
                self.send_response(200)
                self.send_header('X-Head-Seqnum', str(head))
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                if body:
                    self.wfile.write(data)

            def do_GET(self):
                self.answer(True)

            def do_HEAD(self):
                self.answer(False)

        self.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f'http://127.0.0.1:{self.server.server_address[1]}'

    def head(self):
        return min(len(self.media['video']) - 1, int((time.monotonic() - self.started) / self.tick))

    def info(self, token):
        return {'is_live': self.live, 'formats': [
            fmt('308', 1440, 'vp09.00.50.08') | {'url': f'{self.base}/video?t={token}', 'http_headers': self.headers},
            fmt('140', acodec='mp4a.40.2', abr=128) | {'url': f'{self.base}/sound?t={token}', 'http_headers': self.headers},
        ]}

    def lookup(self, _url):
        self.lookups += 1
        # Every segment served: the stream has ended
        self.live = self.head() < len(self.media['video']) - 1
        return self.info('new')

    def close(self):
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def youtube(tmp_path, monkeypatch):
    monkeypatch.setattr(ytlive, 'WAIT_SECONDS', 0.05)
    monkeypatch.setattr(ytlive, 'STALL_SECONDS', 0.5)
    monkeypatch.setattr(ytlive, 'LOOKUP_GAP_SECONDS', 0)
    fake = FakeYouTube(segments(str(tmp_path / 'v'), 'webm'), segments(str(tmp_path / 'a'), 'mp4'))
    yield fake
    fake.close()


def probe(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_name:format=duration', '-of', 'json',
                          path], capture_output=True, text=True)
    return json.loads(out.stdout or '{}')


@needs_ffmpeg
def test_a_recording_runs_from_the_live_edge_to_the_streams_end(youtube, tmp_path):
    info = youtube.info('old')
    output = str(tmp_path / 'part001')
    rec = ytlive.Recorder('https://www.youtube.com/watch?v=x', '', output, info, ytlive.choose(info, ''),
                          lookup_fn=youtube.lookup)
    assert rec.run() == 0
    answer = probe(output)
    assert sorted(s['codec_name'] for s in answer['streams']) == ['aac', 'vp9']
    # From the newest segment when it started (the first) to the last, the 403 looked up again on the way
    assert abs(float(answer['format']['duration']) - SEGMENTS) < 0.5
    assert packets(output, 'v:0') == SEGMENTS * 30
    assert youtube.lookups >= 2 and rec.base('video')[0].endswith('t=new')
    # The part is one recorder.py's preview and join take as they take streamlink's
    preview.build_part(str(tmp_path), output, lambda: False)
    assert open(tmp_path / 'preview' / 'p001.codec').read() == 'vp9'
    assert '#EXT-X-MAP:URI="p001_init.mp4"' in open(tmp_path / 'preview' / 'p001.m3u8').read()
    assert recorder.media_duration(output) == SEGMENTS


@needs_ffmpeg
def test_a_stop_closes_a_readable_file_and_exits_130(youtube, tmp_path):
    youtube.tick = 0.5
    info = youtube.info('new')
    output = str(tmp_path / 'part001')
    rec = ytlive.Recorder('https://www.youtube.com/watch?v=x', '', output, info, ytlive.choose(info, ''),
                          lookup_fn=youtube.lookup)
    threading.Timer(1.6, rec.ask_stop).start()
    started = time.monotonic()
    assert rec.run() == ytlive.STOPPED_CODE
    assert time.monotonic() - started < 5
    assert packets(output, 'v:0') > 0


@needs_ffmpeg
def test_the_script_records_and_stops_on_sigint(youtube, tmp_path):
    """ytlive.py as recorder.py runs it, with a yt-dlp stand-in answering the lookup."""
    youtube.tick = 0.3
    fake_ytdlp = tmp_path / 'yt-dlp'
    fake_ytdlp.write_text(f'#!{sys.executable}\nprint({json.dumps(json.dumps(youtube.info("new")))})\n')
    fake_ytdlp.chmod(0o755)
    output = str(tmp_path / 'part001')
    env = {**os.environ, 'TRIBUTARY_YTDLP': str(fake_ytdlp)}
    process = subprocess.Popen([sys.executable, ytlive.__file__, 'https://www.youtube.com/watch?v=x', '', output],
                               env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    time.sleep(1.2)
    process.send_signal(2)
    out, _ = process.communicate(timeout=15)
    assert process.returncode == 130, out
    assert 'Recording 308' in out
    assert sorted(s['codec_name'] for s in probe(output)['streams']) == ['aac', 'vp9']


# ==================== Links that stop working ====================

def stuck_recorder(monkeypatch, lookup):
    """A recorder whose every segment answers 403, on a clock that each wait and lookup moves on."""
    clock = [0.0]

    def looked_up(url):
        clock[0] += 10
        return lookup(url)

    def gone(*_args, **_kwargs):
        raise ytlive.Gone('HTTP 403')

    def sleep(seconds):
        clock[0] += seconds
        if clock[0] > 3600:
            rec.stop.set()
    monkeypatch.setattr(ytlive, 'fetch_segment', gone)
    monkeypatch.setattr(ytlive, 'head_seq', gone)
    monkeypatch.setattr(ytlive.time, 'sleep', sleep)
    info = {'is_live': True, 'formats': LIVE['formats']}
    rec = ytlive.Recorder('https://www.youtube.com/watch?v=x', '', '/w/part001', info, ytlive.choose(info, ''),
                          lookup_fn=looked_up, now=lambda: clock[0])
    return rec


def test_links_that_403_while_lookups_fail_end_the_stream(monkeypatch):
    def lookup(_url):
        raise ytlive.LiveError('Private video')
    rec = stuck_recorder(monkeypatch, lookup)
    rec.pump('video', 100, open(os.devnull, 'wb'))
    # Ended by the failed lookups, not left to run (and look up) until stopped
    assert not rec.stop.is_set()
    assert rec.failed_lookups == ytlive.STALL_LOOKUPS
    assert rec.failure is None


def test_a_format_no_longer_listed_ends_the_part_as_a_failure(monkeypatch):
    # The stream went down to 1080p: 315 (2160p) is gone from the lookup
    rec = stuck_recorder(monkeypatch, lambda _url: {'is_live': True, 'formats': LIVE['formats'][:5] + LIVE['formats'][7:]})
    rec.pump('video', 100, open(os.devnull, 'wb'))
    assert not rec.stop.is_set()
    assert rec.failure == 'video: format 315 is no longer listed'


# ==================== Falling back to streamlink ====================

@pytest.mark.parametrize('lookup_answer', [ytlive.LiveError('no'), {'is_live': True, 'formats': LIVE['formats'][:2]}])
def test_without_formats_above_1080p_it_becomes_streamlink(monkeypatch, lookup_answer):
    def lookup(_url):
        if isinstance(lookup_answer, Exception):
            raise lookup_answer
        return lookup_answer
    calls = []
    monkeypatch.setattr(ytlive, 'lookup', lookup)
    monkeypatch.setattr(ytlive, 'use_network', lambda *a: None)
    monkeypatch.setattr(ytlive.os, 'execv', lambda program, command: calls.append(command))
    ytlive.main(['ytlive.py', 'https://www.youtube.com/watch?v=x', '', '/w/part001'])
    assert calls == [recorder.recorder_command('https://www.youtube.com/watch?v=x', '', '/w/part001')]


def test_bad_usage_exits_2(capsys):
    assert ytlive.main(['ytlive.py']) == 2


# ==================== recorder.py's choice ====================

@pytest.mark.parametrize('url,quality,wanted', [
    ('https://www.youtube.com/watch?v=x', '', True),
    ('https://youtube.com/@x/live', '2160', True),
    ('https://www.youtube.com/watch?v=x', '1440', True),
    ('https://www.youtube.com/watch?v=x', '1080', False),
    ('https://www.youtube.com/watch?v=x', '480', False),
    ('https://www.twitch.tv/x', '', False),
    ('https://youtube.com.evil.example/x', '', False),
])
def test_recorder_runs_ytlive_for_youtube_above_1080p(url, quality, wanted, monkeypatch):
    monkeypatch.delenv(recorder.YTLIVE_ENV, raising=False)
    command = recorder.part_command(url, quality, '/w/part001')
    assert (command[1] == recorder.YTLIVE_SCRIPT) is wanted
    if wanted:
        assert command == [sys.executable, recorder.YTLIVE_SCRIPT, url, quality, '/w/part001']
    else:
        assert command[1:3] == ['-m', 'streamlink']


def test_ytlive_can_be_turned_off(monkeypatch):
    monkeypatch.setenv(recorder.YTLIVE_ENV, 'off')
    assert recorder.part_command('https://www.youtube.com/watch?v=x', '', '/w/part001')[1:3] == ['-m', 'streamlink']
