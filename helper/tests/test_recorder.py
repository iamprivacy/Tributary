"""The live recorder: streamlink parts, the stray streamlink check, and the
ffmpeg join. Offline: streamlink and ffmpeg are faked."""
import io
import json
import os
import signal
import subprocess
import sys
import threading
import time

import pytest

from helper import recorder

RECORDER = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'recorder.py')

# Stands in for streamlink (python -m streamlink finds it first on PYTHONPATH):
# writes to its output until Ctrl-C, then exits as streamlink does
FAKE_STREAMLINK = '''
import sys, time
out = sys.argv[sys.argv.index('--output') + 1] if '--output' in sys.argv else sys.argv[1]
print('fake streamlink recording', flush=True)
try:
    with open(out, 'ab') as f:
        while True:
            f.write(b'x' * 1000)
            f.flush()
            time.sleep(0.2)
except KeyboardInterrupt:
    print('fake streamlink stopped', flush=True)
    sys.exit(130)
'''


def call(monkeypatch, capsys, *argv):
    monkeypatch.setattr(sys, 'stdin', io.StringIO(''))
    code = recorder.main(['recorder.py', *argv])
    return code, json.loads(capsys.readouterr().out)


def test_stream_choice_goes_down_from_the_quality_then_takes_the_best():
    choice = recorder.stream_choice('480').split(',')
    assert choice[:4] == ['480p60', '480p50', '480p30', '480p']
    assert '720p' not in choice and '360p30' in choice and choice[-1] == 'best'
    assert recorder.stream_choice('') == 'best'
    assert recorder.stream_choice('best') == 'best'


def test_recorder_command_runs_streamlink_from_this_python():
    command = recorder.recorder_command('https://www.twitch.tv/chan', '480', '/w/part001')
    assert command[:3] == [sys.executable, '-m', 'streamlink']
    assert command[command.index('--output') + 1] == '/w/part001'
    assert command[-2:] == ['https://www.twitch.tv/chan', recorder.stream_choice('480')]
    assert '--force' in command
    assert '--http-header' not in command


def test_recorder_command_sends_a_plain_user_agent_for_rumble_hls():
    command = recorder.recorder_command('hls://https://rumble.com/live-hls-dvr/x/playlist.m3u8', '480', '/w/part001')
    assert command[command.index('--http-header') + 1] == 'User-Agent=Tributary'
    assert command[-2] == 'hls://https://rumble.com/live-hls-dvr/x/playlist.m3u8'


def test_recorder_command_asks_twitch_for_hevc_and_av1_and_reads_a_config():
    command = recorder.recorder_command('https://www.twitch.tv/chan', '', '/w/part001', '/w/streamlink.config')
    assert command[command.index('--twitch-supported-codecs') + 1] == 'h264,h265,av1'
    assert command[command.index('--config') + 1] == '/w/streamlink.config'
    assert command[-2:] == ['https://www.twitch.tv/chan', 'best']
    for url in ('https://kick.com/chan', 'https://www.youtube.com/@x/live', 'https://twitch.tv.evil.example/x'):
        command = recorder.recorder_command(url, '', '/w/part001')
        assert '--twitch-supported-codecs' not in command and '--config' not in command


def test_the_twitch_sign_in_goes_into_a_private_config_file(tmp_path, monkeypatch):
    work = str(tmp_path)
    twitch = 'https://www.twitch.tv/chan'
    monkeypatch.delenv(recorder.TWITCH_AUTH_ENV, raising=False)
    assert recorder.twitch_config(work, twitch) is None

    monkeypatch.setenv(recorder.TWITCH_AUTH_ENV, 'OAuth abc123XYZ')
    path = recorder.twitch_config(work, twitch)
    assert path == str(tmp_path / 'streamlink.config')
    assert open(path).read() == 'twitch-api-header=Authorization=OAuth abc123XYZ\n'
    assert os.stat(path).st_mode & 0o777 == 0o600
    # Not for other sites, and never a token that could add options of its own
    assert recorder.twitch_config(work, 'https://kick.com/chan') is None and not os.path.exists(path)
    monkeypatch.setenv(recorder.TWITCH_AUTH_ENV, 'abc\nplayer=evil')
    assert recorder.twitch_config(work, twitch) is None
    # Once Twitch refused it, the recording goes on without it
    monkeypatch.setenv(recorder.TWITCH_AUTH_ENV, 'abc123')
    (tmp_path / 'twitch-auth-refused').write_text('')
    assert recorder.twitch_config(work, twitch) is None


# Stands in for streamlink signing in to Twitch: a config file means a token, which it refuses
FAKE_REFUSING_STREAMLINK = '''
import sys
if '--config' in sys.argv:
    print('error: Unable to open URL: https://gql.twitch.tv/gql (401 Client Error: Unauthorized)', flush=True)
    sys.exit(1)
print('recording without a token', flush=True)
out = sys.argv[sys.argv.index('--output') + 1]
open(out, 'ab').write(b'x' * 100)
'''


def test_a_refused_twitch_token_ends_the_part_and_the_next_records_without_it(tmp_path):
    (tmp_path / 'streamlink.py').write_text(FAKE_REFUSING_STREAMLINK)
    work = tmp_path / 'work'
    env = {**os.environ, 'PYTHONPATH': str(tmp_path), recorder.TWITCH_AUTH_ENV: 'abc123'}

    def run():
        done = subprocess.run([sys.executable, RECORDER, 'record', str(work), 'https://www.twitch.tv/chan', ''],
                              capture_output=True, text=True, env=env, timeout=60)
        return json.loads(done.stdout.splitlines()[-1])

    first = run()
    assert first['code'] == 1 and first['authRefused'] is True
    assert (work / 'twitch-auth-refused').exists() and not (work / 'streamlink.config').exists()
    second = run()
    assert second['code'] == 0 and 'authRefused' not in second
    assert second['tail'][-1] == 'recording without a token'
    # The token never reaches the log
    assert 'abc123' not in (work / 'streamlink.log').read_text()


def test_recording_parts_count_past_ninety_nine(tmp_path):
    work = str(tmp_path)
    assert recorder.next_part(work) == os.path.join(work, 'part001')
    for name in ('part01', 'part99', 'part100', 'part002', 'partx', 'parts.txt', 'part002.mp4'):
        (tmp_path / name).write_text('x')
    assert [os.path.basename(p) for p in recorder.recorded_parts(work)] == ['part01', 'part002', 'part99', 'part100']
    assert recorder.next_part(work) == os.path.join(work, 'part101')


def fake_ffmpeg(monkeypatch, fail=()):
    """ffmpeg that writes its last argument, or fails on an input named in fail."""
    calls = []

    def run(args):
        calls.append(args)
        if any(os.path.basename(a) in fail for a in args):
            return 'Invalid data found when processing input'
        with open(args[-1], 'wb') as f:
            f.write(b'mp4')
        return None
    monkeypatch.setattr(recorder, '_ffmpeg', run)
    monkeypatch.setattr(recorder, 'media_duration', lambda path: 42)
    return calls


def test_join_of_one_part_remuxes_it_into_the_target(tmp_path, monkeypatch, capsys):
    calls = fake_ffmpeg(monkeypatch)
    work = tmp_path / 'work'
    work.mkdir()
    (work / 'part001').write_bytes(b'ts')
    (work / 'part002').write_bytes(b'')  # a part streamlink opened but never wrote
    target = tmp_path / 'Show' / 'Season 2026' / 'ep.mp4'
    code, out = call(monkeypatch, capsys, 'join', str(work), str(target))
    assert code == 0 and out == {'parts': 1, 'size': 3, 'duration': 42}
    assert target.read_bytes() == b'mp4'
    # Straight from the part: no MP4 piece in between
    assert len(calls) == 1 and calls[0][:2] == ['-i', str(work / 'part001')]
    assert '-metadata' not in calls[0] and calls[0][-3:-1] == ['-movflags', '+faststart']
    assert (work / 'part001').exists()  # the work folder is the caller's to remove


def test_join_tags_hevc_video_hvc1_for_apple_and_plex(tmp_path, monkeypatch, capsys):
    calls = fake_ffmpeg(monkeypatch)
    monkeypatch.setattr(recorder, 'video_codec', lambda path: 'hevc')
    work = tmp_path / 'work'
    work.mkdir()
    (work / 'part001').write_bytes(b'mp4')
    code, _ = call(monkeypatch, capsys, 'join', str(work), str(tmp_path / 'ep.mp4'))
    assert code == 0
    assert calls[0][calls[0].index('-tag:v') + 1] == 'hvc1'


def test_join_of_several_hevc_parts_tags_each_piece_and_the_episode(tmp_path, monkeypatch, capsys):
    calls = fake_ffmpeg(monkeypatch)
    monkeypatch.setattr(recorder, 'video_codec', lambda path: 'hevc')
    work = tmp_path / 'work'
    work.mkdir()
    for name in ('part001', 'part002'):
        (work / name).write_bytes(b'mp4')
    code, _ = call(monkeypatch, capsys, 'join', str(work), str(tmp_path / 'ep.mp4'))
    assert code == 0 and len(calls) == 3
    assert all(['-tag:v', 'hvc1'] == c[c.index('-tag:v'):c.index('-tag:v') + 2] for c in calls)


@pytest.mark.parametrize('codec', ['h264', 'vp9', 'av1', None])
def test_other_video_keeps_its_tag(monkeypatch, codec):
    monkeypatch.setattr(recorder, 'video_codec', lambda path: codec)
    assert recorder.video_tag('x') == []


def test_video_codec_of_an_unreadable_file_is_none(tmp_path):
    bad = tmp_path / 'part001'
    bad.write_bytes(b'not media')
    assert recorder.video_codec(str(bad)) is None


def test_join_of_three_parts_lists_them_quoted_with_tags(tmp_path, monkeypatch, capsys):
    calls = fake_ffmpeg(monkeypatch)
    work = tmp_path / "it's"
    work.mkdir()
    for name in ('part001', 'part002', 'part003'):
        (work / name).write_bytes(b'ts')
    target = tmp_path / 'ep.m4a'
    code, out = call(monkeypatch, capsys, 'join', str(work), str(target), '--audio-only',
                     '--metadata', json.dumps({'title': 'Stream', 'show': 'Chan', 'date': None}))
    assert code == 0 and out['parts'] == 3
    assert calls[0] == ['-i', str(work / 'part001'), '-vn', '-c', 'copy', str(work / 'part001.m4a')]
    quoted = str(work).replace("'", "'\\''")
    assert (work / 'parts.txt').read_text().splitlines() == [
        f"file '{quoted}/part00{n}.m4a'" for n in (1, 2, 3)]
    final = calls[-1]
    assert final[:6] == ['-f', 'concat', '-safe', '0', '-i', str(work / 'parts.txt')]
    assert ['-metadata', 'title=Stream', '-metadata', 'show=Chan'] == final[final.index('-metadata'):final.index('-movflags')]
    assert target.exists()


def test_an_unreadable_part_fails_the_join_and_keeps_every_part(tmp_path, monkeypatch, capsys):
    fake_ffmpeg(monkeypatch, fail=('part002',))
    for name in ('part001', 'part002', 'part003'):
        (tmp_path / name).write_bytes(b'ts')
    target = tmp_path / 'out' / 'ep.mp4'
    code, out = call(monkeypatch, capsys, 'join', str(tmp_path), str(target))
    assert code == 1
    assert out == {'error': 'ffmpeg could not read 1 of 3 recorded parts (part002); every part is kept'}
    assert not target.exists()
    assert all((tmp_path / name).exists() for name in ('part001', 'part002', 'part003'))


def capture_case(tmp_path, monkeypatch, lengths, fail=()):
    """Two parts and a capture from the start, each as long as lengths says (None: unreadable)."""
    calls = fake_ffmpeg(monkeypatch, fail=fail)
    monkeypatch.setattr(recorder, 'media_duration', lambda path: lengths.get(os.path.basename(path), 7))
    work = tmp_path / 'work'
    (work / 'fromstart').mkdir(parents=True)
    for name in ('part001', 'part002'):
        (work / name).write_bytes(b'ts')
    (work / 'fromstart' / 'capture.mkv').write_bytes(b'mkv')
    return calls, work, tmp_path / 'ep.mp4'


def test_a_capture_from_the_start_as_long_as_the_parts_becomes_the_episode(tmp_path, monkeypatch, capsys):
    calls, work, target = capture_case(tmp_path, monkeypatch, {'part001': 600, 'part002': 300, 'capture.mkv': 4100})
    prefer = str(work / 'fromstart' / 'capture.mkv')
    code, out = call(monkeypatch, capsys, 'join', str(work), str(target), '--prefer', prefer)
    assert code == 0
    assert out['source'] == 'from-start' and out['offset'] == 3200 and out['parts'] == 2
    # Copied once, straight from the capture: the parts are never joined
    assert len(calls) == 1 and calls[0][:2] == ['-i', prefer]
    assert target.read_bytes() == b'mp4'


def test_a_capture_that_ended_early_loses_to_the_parts_and_is_reported_readable(tmp_path, monkeypatch, capsys):
    _, work, target = capture_case(tmp_path, monkeypatch, {'part001': 600, 'part002': 300, 'capture.mkv': 860})
    code, out = call(monkeypatch, capsys, 'join', str(work), str(target), '--prefer', str(work / 'fromstart' / 'capture.mkv'))
    assert code == 0 and out['source'] == 'parts' and out['preferReadable'] is True and 'offset' not in out
    # Within the slack it would have won
    _, work, target = capture_case(tmp_path / 'b', monkeypatch, {'part001': 600, 'part002': 300, 'capture.mkv': 875})
    code, out = call(monkeypatch, capsys, 'join', str(work), str(target), '--prefer', str(work / 'fromstart' / 'capture.mkv'))
    assert out['source'] == 'from-start' and out['offset'] == 0


def test_a_capture_must_reach_where_the_recording_ended_from_the_stream_start(tmp_path, monkeypatch, capsys):
    # The stream began 99 minutes before the last part was written; one minute was recorded
    _, work, target = capture_case(tmp_path, monkeypatch, {'part001': 40, 'part002': 20, 'capture.mkv': 2220})
    ended = os.path.getmtime(work / 'part002')
    start = str(ended - 99 * 60)
    prefer = str(work / 'fromstart' / 'capture.mkv')
    code, out = call(monkeypatch, capsys, 'join', str(work), str(target), '--prefer', prefer, '--prefer-start', start)
    # 37 minutes is far longer than the minute recorded, but stops an hour short of its end
    assert code == 0 and out['source'] == 'parts' and out['preferReadable'] is True
    _, work, target = capture_case(tmp_path / 'b', monkeypatch, {'part001': 40, 'part002': 20, 'capture.mkv': 99 * 60 - 10})
    start = str(os.path.getmtime(work / 'part002') - 99 * 60)
    code, out = call(monkeypatch, capsys, 'join', str(work), str(target), '--prefer', str(work / 'fromstart' / 'capture.mkv'),
                     '--prefer-start', start)
    assert out['source'] == 'from-start' and out['offset'] == 99 * 60 - 10 - 60


def test_each_part_says_how_far_later_it_starts_in_the_stream_gaps_included(tmp_path, monkeypatch, capsys):
    # 30 minutes of stream before part001 (20 minutes), then a 10-minute gap before part002 (5 minutes)
    _, work, target = capture_case(tmp_path, monkeypatch, {'part001': 1200, 'part002': 300, 'capture.mkv': 3900})
    start = 1_800_000_000
    os.utime(work / 'part001', (start + 3000, start + 3000))
    os.utime(work / 'part002', (start + 3900, start + 3900))
    code, out = call(monkeypatch, capsys, 'join', str(work), str(target), '--prefer', str(work / 'fromstart' / 'capture.mkv'),
                     '--prefer-start', str(start))
    assert code == 0 and out['source'] == 'from-start'
    # A clip in part001 moves 30 minutes, one in part002 40: the gap is only behind part002
    assert out['shifts'] == [[0, 1800], [1200, 2400]]


def test_an_unreadable_or_missing_capture_leaves_the_join_as_it_was(tmp_path, monkeypatch, capsys):
    _, work, target = capture_case(tmp_path, monkeypatch, {'part001': 600, 'part002': 300, 'capture.mkv': None})
    code, out = call(monkeypatch, capsys, 'join', str(work), str(target), '--prefer', str(work / 'fromstart' / 'capture.mkv'))
    assert code == 0 and out['source'] == 'parts' and out['preferReadable'] is False
    code, out = call(monkeypatch, capsys, 'join', str(work), str(target), '--prefer', str(work / 'nothing.mkv'))
    assert code == 0 and out['source'] == 'parts' and out['preferReadable'] is False


def test_a_capture_ffmpeg_cannot_copy_falls_back_to_the_parts(tmp_path, monkeypatch, capsys):
    calls, work, target = capture_case(tmp_path, monkeypatch, {'part001': 600, 'part002': 300, 'capture.mkv': 4100},
                                       fail=('capture.mkv',))
    code, out = call(monkeypatch, capsys, 'join', str(work), str(target), '--prefer', str(work / 'fromstart' / 'capture.mkv'))
    assert code == 0 and out['source'] == 'parts' and out['preferReadable'] is False
    assert calls[-1][:2] == ['-f', 'concat']


def test_a_capture_saves_a_stream_whose_recording_wrote_nothing(tmp_path, monkeypatch, capsys):
    _, work, target = capture_case(tmp_path, monkeypatch, {'capture.mkv': 50})
    for name in ('part001', 'part002'):
        (work / name).write_bytes(b'')
    code, out = call(monkeypatch, capsys, 'join', str(work), str(target), '--prefer', str(work / 'fromstart' / 'capture.mkv'))
    assert code == 0 and out['source'] == 'from-start' and out['parts'] == 0


def test_join_with_nothing_recorded_is_an_error(tmp_path, monkeypatch, capsys):
    fake_ffmpeg(monkeypatch)
    (tmp_path / 'part001').write_bytes(b'')
    code, out = call(monkeypatch, capsys, 'join', str(tmp_path), str(tmp_path / 'ep.mp4'))
    assert (code, out) == (1, {'error': 'Nothing was recorded'})


@pytest.mark.parametrize('argv', [[], ['nope'], ['record', 'w', 'u'], ['record', 'w', 'u', 'q', '--other'], ['record', 'w', 'u', 'q', '--preview', 'x'],
                                  ['join', 'w'],
                                  ['join', 'w', 't', '--metadata'], ['join', 'w', 't', '--metadata', '[1]'],
                                  ['join', 'w', 't', '--other']])
def test_bad_usage_is_a_json_error(monkeypatch, capsys, argv):
    code, out = call(monkeypatch, capsys, *argv)
    assert code == 1 and 'error' in out


def test_a_streamlink_that_cannot_start_is_an_error(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(recorder.signal, 'signal', lambda *a: None)  # keep pytest's own handlers
    monkeypatch.setattr(recorder, 'recorder_command', lambda *a: [str(tmp_path / 'no-such-program')])
    code, out = call(monkeypatch, capsys, 'record', str(tmp_path / 'work'), 'https://x/live', '480')
    assert code == 1 and out['error'].startswith('Could not start streamlink')


def test_record_reports_progress_then_stops_on_a_signal(tmp_path):
    (tmp_path / 'streamlink.py').write_text(FAKE_STREAMLINK)
    work = tmp_path / 'work'
    work.mkdir()
    (work / 'part001').write_bytes(b'old')
    process = subprocess.Popen(
        [sys.executable, RECORDER, 'record', str(work), 'https://x/live', '480'],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, text=True,
        env={**os.environ, 'PYTHONPATH': str(tmp_path)})
    try:
        progress = json.loads(process.stdout.readline())
        process.send_signal(signal.SIGTERM)
        rest, _ = process.communicate(timeout=30)
    finally:
        process.kill()
    assert process.returncode == 0
    assert progress['event'] == 'progress' and progress['part'] == 'part002' and progress['bytes'] > 3
    lines = [json.loads(line) for line in rest.splitlines()]
    end = lines[-1]
    assert all(line['event'] == 'progress' for line in lines[:-1])
    assert end['event'] == 'exit' and end['stopped'] is True and end['code'] == 130
    assert end['bytes'] == os.path.getsize(work / 'part001') + os.path.getsize(work / 'part002')
    assert end['seconds'] >= 4
    assert end['tail'][-2:] == ['fake streamlink recording', 'fake streamlink stopped']
    assert int((work / 'streamlink.pid').read_text()) > 0


def test_a_stray_pid_of_a_finished_process_is_left_alone(tmp_path):
    done = subprocess.Popen([sys.executable, '-c', 'pass'])
    done.wait()
    (tmp_path / 'streamlink.pid').write_text(str(done.pid))
    recorder._end_stray(str(tmp_path))


def test_a_stray_pid_that_is_now_the_recorder_itself_is_left_alone(tmp_path, monkeypatch):
    # After a kill the new container hands out the old pid again, here to the recorder (its command line names the folder)
    (tmp_path / 'streamlink.pid').write_text(str(os.getpid()))
    monkeypatch.setattr(recorder, '_command_line', lambda pid: f'python3 recorder.py join {tmp_path}')
    monkeypatch.setattr(recorder.os, 'kill', lambda *args: pytest.fail('the recorder signalled itself'))
    recorder._end_stray(str(tmp_path))


def test_a_stray_streamlink_writing_to_the_folder_is_ended(tmp_path, monkeypatch):
    fake = tmp_path / 'streamlink.py'
    fake.write_text(FAKE_STREAMLINK)
    stray = subprocess.Popen([sys.executable, str(fake), str(tmp_path / 'part001')],
                             stdout=subprocess.DEVNULL, start_new_session=True)
    # Reaped as it ends, as init reaps the orphan a killed server leaves
    threading.Thread(target=stray.wait, daemon=True).start()
    try:
        deadline = time.monotonic() + 10
        while not (tmp_path / 'part001').exists() and time.monotonic() < deadline:
            time.sleep(0.1)
        (tmp_path / 'streamlink.pid').write_text(str(stray.pid))
        started = time.monotonic()
        recorder._end_stray(str(tmp_path))
        assert time.monotonic() - started < recorder.STOP_WAIT_SECONDS
        assert stray.wait(5) == 130  # ended by SIGINT, so its file was closed
    finally:
        stray.kill()


def test_join_ends_a_stray_streamlink_before_reading_the_parts(tmp_path, monkeypatch, capsys):
    fake_ffmpeg(monkeypatch)
    work = tmp_path / 'work'
    work.mkdir()
    fake = tmp_path / 'streamlink.py'
    fake.write_text(FAKE_STREAMLINK)
    stray = subprocess.Popen([sys.executable, str(fake), str(work / 'part001')],
                             stdout=subprocess.DEVNULL, start_new_session=True)
    threading.Thread(target=stray.wait, daemon=True).start()
    try:
        deadline = time.monotonic() + 10
        while not (work / 'part001').exists() and time.monotonic() < deadline:
            time.sleep(0.1)
        (work / 'streamlink.pid').write_text(str(stray.pid))
        code, out = call(monkeypatch, capsys, 'join', str(work), str(tmp_path / 'ep.mp4'))
        assert code == 0 and out['parts'] == 1
        assert stray.wait(5) == 130  # ended by SIGINT before the remux, so its file was closed
    finally:
        stray.kill()


def short_recording(monkeypatch, tmp_path):
    """A streamlink stand-in that exits by itself, and no signal handlers over pytest's."""
    monkeypatch.setattr(recorder.signal, 'signal', lambda *a: None)
    monkeypatch.setattr(recorder, 'recorder_command',
                        lambda *a: [sys.executable, '-c', 'import time; time.sleep(0.3)'])
    return str(tmp_path / 'work')


def test_record_with_preview_builds_the_preview_in_a_thread(tmp_path, monkeypatch, capsys):
    work = short_recording(monkeypatch, tmp_path)
    os.makedirs(work)
    open(os.path.join(work, 'part001'), 'wb').close()
    calls = []

    def build_part(w, part, is_open):
        calls.append(('part', w, os.path.basename(part), is_open(), threading.current_thread().name))
        folder = os.path.join(w, 'preview')
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, 'p002.m3u8'), 'w') as f:
            f.write('#EXTM3U\n#EXTINF:2.0,\np002_00000.ts\n')

    # The recorder holds the top-level `preview`, not helper.preview
    monkeypatch.setattr(recorder.preview, 'build_closed_parts', lambda w, parts: calls.append(('closed', [os.path.basename(p) for p in parts])))
    monkeypatch.setattr(recorder.preview, 'build_part', build_part)
    code, out = call(monkeypatch, capsys, 'record', work, 'https://x/live', '480', '--preview')
    assert code == 0 and out['event'] == 'exit' and out['code'] == 0
    assert out['preview'] == 2.0
    assert calls[0] == ('closed', ['part001'])
    # While streamlink was running, on the preview thread
    assert calls[1] == ('part', os.path.abspath(work), 'part002', True, 'preview')


def test_record_with_preview_but_nothing_built_says_null_and_keeps_the_exit_code(tmp_path, monkeypatch, capsys):
    work = short_recording(monkeypatch, tmp_path)

    def broken(*args):
        raise RuntimeError('no ffmpeg')

    monkeypatch.setattr(recorder.preview, 'build_closed_parts', broken)
    code, out = call(monkeypatch, capsys, 'record', work, 'https://x/live', '480', '--preview')
    assert code == 0 and out['event'] == 'exit' and out['code'] == 0 and out['preview'] is None


def test_record_without_the_flag_never_builds_a_preview(tmp_path, monkeypatch, capsys):
    work = short_recording(monkeypatch, tmp_path)
    called = []
    monkeypatch.setattr(recorder.preview, 'build_closed_parts', lambda *a: called.append(a))
    monkeypatch.setattr(recorder.preview, 'build_part', lambda *a: called.append(a))
    code, out = call(monkeypatch, capsys, 'record', work, 'https://x/live', '480')
    assert code == 0 and called == []
    assert out['event'] == 'exit' and 'preview' not in out
    assert not os.path.exists(os.path.join(work, 'preview'))
