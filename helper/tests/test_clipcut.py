"""clipcut.py: instant and exact cuts from a file or from a recording's preview,
instant cuts never starting late or ending short, exact cuts on the frames
marked, and the hardware encode with its fall back. Real ffmpeg where it is on
PATH; the hardware tests fake ffmpeg."""
import json
import os
import shutil
import signal
import subprocess
import sys
import time

import pytest

from helper import clipcut, preview
from helper.recorder import recorded_parts

needs_ffmpeg = pytest.mark.skipif(shutil.which('ffmpeg') is None, reason='needs ffmpeg')
CLIPCUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'clipcut.py')

# Every frame's brightness says when it was shot: luma = tenths of a second x 2
FPS = 30


def make_timed(path, seconds, offset=0.0, container='mp4'):
    """H.264 with a keyframe every 2 s, and AAC, whose frames tell their time."""
    fmt = {'mp4': ['-movflags', '+faststart'], 'mpegts': ['-f', 'mpegts']}[container]
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi',
                    '-i', f"nullsrc=s=64x64:r={FPS}:d={seconds},geq=lum='floor((T+{offset})*10)*2':cb=128:cr=128",
                    '-f', 'lavfi', '-i', f'sine=d={seconds}', '-c:v', 'libx264', '-g', str(2 * FPS),
                    '-keyint_min', str(2 * FPS), '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
                    '-shortest', *fmt, str(path)], check=True, capture_output=True)
    return str(path)


def first_frame_time(path) -> float:
    """When the clip's first frame was shot, from its brightness."""
    out = subprocess.run(['ffmpeg', '-loglevel', 'info', '-i', str(path), '-vf', 'signalstats,metadata=print',
                          '-frames:v', '1', '-f', 'null', '-'], capture_output=True, text=True).stderr
    luma = float(out.split('lavfi.signalstats.YAVG=')[1].split()[0])
    return round(luma / 2) / 10


def length(path) -> float:
    return float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0',
                                 str(path)], capture_output=True, text=True).stdout)


def cut_main(monkeypatch, capsys, *argv):
    # Keep pytest's own signal handlers
    monkeypatch.setattr(clipcut.signal, 'signal', lambda *a: None)
    code = clipcut.main(['clipcut.py', 'cut', *argv])
    return code, json.loads(capsys.readouterr().out)


def live_work(tmp_path, ts=False):
    """
    A recording's preview of two parts: 6 s, then 4 s, one timeline of 10 s. In
    fragmented MP4, or with ts in MPEG-TS, as previews begun before it are.
    """
    work = str(tmp_path / 'work')
    os.makedirs(work)
    make_timed(os.path.join(work, 'part001'), 6, container='mpegts')
    make_timed(os.path.join(work, 'part002'), 4, offset=6, container='mpegts')
    real = preview.earlier_ts
    if ts:
        preview.earlier_ts = lambda folder, number: True
    try:
        preview.build_closed_parts(work, recorded_parts(work))
    finally:
        preview.earlier_ts = real
    return work


# ==================== From a file ====================

@needs_ffmpeg
def test_an_instant_clip_starts_early_rather_than_late(tmp_path, monkeypatch, capsys):
    source = make_timed(tmp_path / 'six.mp4', 6)
    out = tmp_path / 'out' / 'clip.mp4'
    code, answer = cut_main(monkeypatch, capsys, source, str(out), '3.0', '5.0', '--title', 'Funny bit',
                            '--thumbnail', str(tmp_path / 'out' / 'clip.jpg'))
    assert code == 0, answer
    # The keyframe at or before the in point (2 s here): early, never late
    start = first_frame_time(out)
    assert 3.0 - 2.05 <= start <= 3.0
    assert start + length(out) >= 5.0 - 0.05
    assert answer['duration'] == pytest.approx(length(out), abs=0.01)
    assert answer['size'] == out.stat().st_size
    assert answer['thumbnail'] == str(tmp_path / 'out' / 'clip.jpg') and os.path.getsize(answer['thumbnail']) > 0
    assert answer['hardwareFallback'] is None
    tags = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format_tags=title', '-of', 'csv=p=0', str(out)],
                          capture_output=True, text=True).stdout.strip()
    assert tags == 'Funny bit'


@needs_ffmpeg
def test_an_instant_clip_marked_just_before_a_keyframe_is_not_late(tmp_path, monkeypatch, capsys):
    source = make_timed(tmp_path / 'six.mp4', 6)
    for mark in (1.97, 3.97):
        out = tmp_path / f'{mark}.mp4'
        code, answer = cut_main(monkeypatch, capsys, source, str(out), str(mark), str(mark + 1))
        assert code == 0, answer
        assert first_frame_time(out) <= mark


@needs_ffmpeg
def test_an_exact_clip_starts_and_ends_on_the_frames_marked(tmp_path, monkeypatch, capsys):
    source = make_timed(tmp_path / 'six.mp4', 6)
    out = tmp_path / 'clip.mp4'
    code, answer = cut_main(monkeypatch, capsys, source, str(out), '3.0', '5.0', '--exact')
    assert code == 0, answer
    assert first_frame_time(out) == pytest.approx(3.0, abs=0.05)
    assert length(out) == pytest.approx(2.0, abs=0.1)
    assert answer['hardwareFallback'] is None
    # --hardware with no graphics device is the CPU, and the answer says so
    out2 = tmp_path / 'clip2.mp4'
    code, answer = cut_main(monkeypatch, capsys, source, str(out2), '3.0', '5.0', '--exact', '--hardware')
    assert code == 0 and answer['hardwareFallback'].startswith('No graphics device')
    assert length(out2) == pytest.approx(2.0, abs=0.1)


@needs_ffmpeg
def test_audio_makes_an_m4a_without_video(tmp_path, monkeypatch, capsys):
    source = make_timed(tmp_path / 'six.mp4', 6)
    out = tmp_path / 'clip.m4a'
    code, answer = cut_main(monkeypatch, capsys, source, str(out), '1.0', '4.0', '--audio',
                            '--thumbnail', str(tmp_path / 'clip.jpg'))
    assert code == 0, answer
    assert answer['duration'] == pytest.approx(3.0, abs=0.15)
    assert answer['thumbnail'] is None and not (tmp_path / 'clip.jpg').exists()
    kinds = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0',
                            str(out)], capture_output=True, text=True).stdout.split()
    assert kinds == ['audio']


@needs_ffmpeg
def test_a_cut_past_the_end_of_the_video_comes_out_empty_and_leaves_nothing(tmp_path, monkeypatch, capsys):
    source = make_timed(tmp_path / 'six.mp4', 6)
    out = tmp_path / 'clip.mp4'
    code, answer = cut_main(monkeypatch, capsys, source, str(out), '20', '25', '--exact')
    assert code == 1 and 'error' in answer
    assert not out.exists()


# ==================== From a recording's preview ====================

@needs_ffmpeg
@pytest.mark.parametrize('ts', [False, True])
@pytest.mark.parametrize('exact', [False, True])
def test_a_clip_of_a_stream_while_it_records_spans_its_parts(tmp_path, monkeypatch, capsys, exact, ts):
    work = live_work(tmp_path, ts=ts)
    out = tmp_path / 'clips' / 'clip.mp4'
    args = ['-', str(out), '4.5', '7.5', '--live', work] + (['--exact'] if exact else [])
    code, answer = cut_main(monkeypatch, capsys, *args)
    assert code == 0, answer
    start, seconds = first_frame_time(out), length(out)
    if exact:
        assert start == pytest.approx(4.5, abs=0.05) and seconds == pytest.approx(3.0, abs=0.1)
    else:
        assert 4.5 - 2.05 <= start <= 4.5
        assert start + seconds >= 7.5 - 0.05
        # Part two starts at 6 s: the clip holds frames from both sides of it
        assert seconds > 6.0 - start
    # The cut's own playlist and copies are gone; the preview is as it was
    assert not [n for n in os.listdir(os.path.join(work, 'preview')) if n.startswith('clip-')]
    assert os.listdir(out.parent) == ['clip.mp4']


@needs_ffmpeg
def test_the_playlist_of_a_live_cut_names_both_segments_across_the_break(tmp_path, monkeypatch, capsys):
    work = live_work(tmp_path, ts=True)
    seen = []
    real = clipcut._ffmpeg

    def spy(args, timeout):
        playlist = args[args.index('-i') + 1]
        seen.append(open(playlist).read())
        return real(args, timeout)

    monkeypatch.setattr(clipcut, '_ffmpeg', spy)
    code, answer = cut_main(monkeypatch, capsys, '-', str(tmp_path / 'c.mp4'), '5.0', '7.0', '--live', work)
    assert code == 0, answer
    assert 'p001_00002.ts' in seen[0] and 'p002_00000.ts' in seen[0]
    assert seen[0].count('#EXT-X-DISCONTINUITY') == 1 and seen[0].rstrip().endswith('#EXT-X-ENDLIST')


@needs_ffmpeg
def test_a_range_outside_the_preview_is_preview_gone(tmp_path, monkeypatch, capsys):
    work = live_work(tmp_path)
    out = tmp_path / 'clip.mp4'
    code, answer = cut_main(monkeypatch, capsys, '-', str(out), '30', '35', '--live', work)
    assert (code, answer) == (1, {'error': 'preview-gone'})
    assert not out.exists()
    # A recording with no preview yet is the same
    code, answer = cut_main(monkeypatch, capsys, '-', str(out), '0', '5', '--live', str(tmp_path / 'nowhere'))
    assert (code, answer) == (1, {'error': 'preview-gone'})


# ==================== Usage, stop ====================

@pytest.mark.parametrize('argv', [[], ['nope'], ['cut', 's', 'o', '1'], ['cut', 's', 'o', 'x', '5'],
                                  ['cut', 's', 'o', '1', 'nan'], ['cut', 's', 'o', '-1', '5'],
                                  ['cut', 's', 'o', '5', '5.2'], ['cut', 's', 'o', '5', '1'],
                                  ['cut', 's', 'o', '1', '5', '--bogus'], ['cut', 's', 'o', '1', '5', '--title'],
                                  ['cut', str('/no/such/file.mp4'), 'o', '1', '5']])
def test_bad_usage_is_a_json_error(monkeypatch, capsys, tmp_path, argv):
    monkeypatch.setattr(clipcut.signal, 'signal', lambda *a: None)
    monkeypatch.chdir(tmp_path)
    code = clipcut.main(['clipcut.py', *argv])
    assert code == 1 and 'error' in json.loads(capsys.readouterr().out)
    assert os.listdir(tmp_path) == []


def test_a_stop_signal_kills_ffmpeg_and_removes_what_it_wrote(tmp_path):
    bin_dir = tmp_path / 'bin'
    bin_dir.mkdir()
    fake = bin_dir / 'ffmpeg'
    fake.write_text(f'#!{sys.executable}\n'
                    'import os, sys, time\n'
                    f'open(os.path.join({str(tmp_path)!r}, "started"), "w").close()\n'
                    'open(sys.argv[-1], "w").write("partial")\n'
                    'time.sleep(60)\n')
    fake.chmod(0o755)
    source = tmp_path / 'long.mp4'
    source.write_bytes(b'x')
    out = tmp_path / 'clip.mp4'
    process = subprocess.Popen([sys.executable, CLIPCUT, 'cut', str(source), str(out), '0', '600', '--exact'],
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
                               env={**os.environ, 'PATH': f'{bin_dir}{os.pathsep}{os.environ["PATH"]}'})
    try:
        deadline = time.monotonic() + 20
        while not (tmp_path / 'started').exists() and time.monotonic() < deadline:
            time.sleep(0.05)
        assert (tmp_path / 'started').exists()
        process.send_signal(signal.SIGTERM)
        stdout, _ = process.communicate(timeout=20)
    finally:
        process.kill()
    assert process.returncode == 1
    assert json.loads(stdout) == {'error': 'Stopped'}
    assert not out.exists()


# ==================== Hardware encoding ====================

def fake_ffmpeg(monkeypatch, fail_hardware=False):
    """Stands in for ffmpeg and the probe: records each call and writes its output."""
    calls = []

    def run(args, timeout):
        calls.append(args)
        if fail_hardware and 'h264_vaapi' in args:
            raise clipcut.CutError('Failed to initialise VAAPI connection')
        with open(args[-1], 'wb') as f:
            f.write(b'mp4')

    monkeypatch.setattr(clipcut, '_ffmpeg', run)
    monkeypatch.setattr(clipcut, 'probe_seconds', lambda path: 2.0)
    return calls


def test_no_graphics_device_says_so(monkeypatch):
    monkeypatch.delenv('VAAPI_DEVICE', raising=False)
    monkeypatch.setattr(clipcut.hwencode.glob, 'glob', lambda pattern: [])
    state = clipcut.hwencode.status(True)
    assert state['working'] is False and state['problem'].startswith('No graphics device')
    assert clipcut.hwencode.encode_args(True) is None
    assert clipcut.hwencode.describe(True)['version'] == 'Not working'
    assert clipcut.hwencode.describe(False) == {'name': 'Hardware encoding', 'version': 'Off', 'problem': None}
    # Off means no probe at all
    monkeypatch.setattr(clipcut.hwencode, '_probe', lambda device: pytest.fail('probed'))
    assert clipcut.hwencode.encode_args(False) is None


def test_a_working_device_makes_the_cut_use_vaapi(tmp_path, monkeypatch, capsys):
    device = tmp_path / 'renderD128'
    device.write_text('')
    monkeypatch.setenv('VAAPI_DEVICE', str(device))
    monkeypatch.setattr(clipcut.hwencode, '_test_encode', lambda dev, low_power: None)
    calls = fake_ffmpeg(monkeypatch)
    (tmp_path / 'in.mp4').write_bytes(b'x')
    code, answer = cut_main(monkeypatch, capsys, str(tmp_path / 'in.mp4'), str(tmp_path / 'o.mp4'), '1', '3',
                            '--exact', '--hardware')
    assert code == 0 and answer['hardwareFallback'] is None
    assert len(calls) == 1
    assert calls[0][:2] == ['-vaapi_device', str(device)] and 'h264_vaapi' in calls[0] and 'libx264' not in calls[0]
    # Without the flag the same device is left alone
    calls.clear()
    cut_main(monkeypatch, capsys, str(tmp_path / 'in.mp4'), str(tmp_path / 'o2.mp4'), '1', '3', '--exact')
    assert 'h264_vaapi' not in calls[0] and 'libx264' in calls[0]
    # Audio is never encoded on the chip
    calls.clear()
    cut_main(monkeypatch, capsys, str(tmp_path / 'in.mp4'), str(tmp_path / 'o3.m4a'), '1', '3', '--audio', '--hardware')
    assert 'h264_vaapi' not in calls[0] and '-vn' in calls[0]


def test_a_failing_hardware_encode_falls_back_to_the_cpu_and_says_why(tmp_path, monkeypatch, capsys):
    device = tmp_path / 'renderD128'
    device.write_text('')
    monkeypatch.setenv('VAAPI_DEVICE', str(device))
    monkeypatch.setattr(clipcut.hwencode, '_test_encode', lambda dev, low_power: None)
    calls = fake_ffmpeg(monkeypatch, fail_hardware=True)
    (tmp_path / 'in.mp4').write_bytes(b'x')
    code, answer = cut_main(monkeypatch, capsys, str(tmp_path / 'in.mp4'), str(tmp_path / 'o.mp4'), '1', '3',
                            '--exact', '--hardware')
    assert code == 0
    assert answer['hardwareFallback'] == 'Failed to initialise VAAPI connection'
    assert len(calls) == 2 and 'h264_vaapi' in calls[0] and 'libx264' in calls[1]
    assert (tmp_path / 'o.mp4').exists()


def test_a_device_that_fails_the_test_encode_is_the_cpu(tmp_path, monkeypatch, capsys):
    device = tmp_path / 'renderD128'
    device.write_text('')
    monkeypatch.setenv('VAAPI_DEVICE', str(device))
    monkeypatch.setattr(clipcut.hwencode, '_test_encode', lambda dev, low_power: 'no encoder')
    calls = fake_ffmpeg(monkeypatch)
    (tmp_path / 'in.mp4').write_bytes(b'x')
    code, answer = cut_main(monkeypatch, capsys, str(tmp_path / 'in.mp4'), str(tmp_path / 'o.mp4'), '1', '3',
                            '--exact', '--hardware')
    assert code == 0 and answer['hardwareFallback'] == 'The test encode failed: no encoder'
    assert len(calls) == 1 and 'libx264' in calls[0]
    assert clipcut.hwencode.status(True)['problem'] == 'The test encode failed: no encoder'


def test_asked_for_hardware_with_no_device_the_answer_carries_the_reason(tmp_path, monkeypatch, capsys):
    monkeypatch.delenv('VAAPI_DEVICE', raising=False)
    monkeypatch.setattr(clipcut.hwencode.glob, 'glob', lambda pattern: [])
    calls = fake_ffmpeg(monkeypatch)
    (tmp_path / 'in.mp4').write_bytes(b'x')
    code, answer = cut_main(monkeypatch, capsys, str(tmp_path / 'in.mp4'), str(tmp_path / 'o.mp4'), '1', '3',
                            '--exact', '--hardware')
    assert code == 0 and answer['hardwareFallback'].startswith('No graphics device')
    assert len(calls) == 1 and 'libx264' in calls[0]
    # not asked for: nothing to say
    code, answer = cut_main(monkeypatch, capsys, str(tmp_path / 'in.mp4'), str(tmp_path / 'o2.mp4'), '1', '3', '--exact')
    assert answer['hardwareFallback'] is None


# ==================== Shrinking a finished download ====================

def shrink_main(monkeypatch, capsys, *argv):
    monkeypatch.setattr(clipcut.signal, 'signal', lambda *a: None)
    code = clipcut.main(['clipcut.py', 'shrink', *argv])
    return code, json.loads(capsys.readouterr().out)


@needs_ffmpeg
def test_a_taller_video_is_re_encoded_to_the_height_and_a_smaller_one_is_left_alone(tmp_path, monkeypatch, capsys):
    # A busy picture at a high bitrate, so the smaller copy really is smaller
    path = str(tmp_path / 'v.mp4')
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=128x128:r=25:d=2',
                    '-c:v', 'libx264', '-crf', '5', '-pix_fmt', 'yuv420p', path], check=True, capture_output=True)
    code, answer = shrink_main(monkeypatch, capsys, path, '32')
    assert code == 0 and answer['changed'] is True and answer['height'] == 32
    assert clipcut.probe_height(path) == 32 and length(path) > 1.5
    assert os.listdir(tmp_path) == ['v.mp4']
    before = os.path.getsize(path)
    code, answer = shrink_main(monkeypatch, capsys, path, '32')
    assert code == 0 and answer['changed'] is False and answer['height'] == 32
    assert os.path.getsize(path) == before



@needs_ffmpeg
def test_a_shrink_keeps_the_videos_tags(tmp_path, monkeypatch, capsys):
    path = str(tmp_path / 'v.mp4')
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=128x128:r=25:d=1',
                    '-c:v', 'libx264', '-crf', '5', '-pix_fmt', 'yuv420p', '-metadata', 'title=Real title',
                    '-metadata', 'artist=A channel', '-metadata', 'date=2024', '-metadata', 'comment=Notes',
                    path], check=True, capture_output=True)
    code, answer = shrink_main(monkeypatch, capsys, path, '32')
    assert code == 0 and answer['changed'] is True
    tags = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format_tags', '-of', 'json', path],
                                     check=True, capture_output=True, text=True).stdout)['format']['tags']
    assert {k: tags.get(k) for k in ('title', 'artist', 'date', 'comment')} == {
        'title': 'Real title', 'artist': 'A channel', 'date': '2024', 'comment': 'Notes'}

def test_the_shrink_scales_before_the_chip_gets_the_picture_and_on_the_cpu_too(tmp_path, monkeypatch, capsys):
    device = tmp_path / 'renderD128'
    device.write_text('')
    monkeypatch.setenv('VAAPI_DEVICE', str(device))
    monkeypatch.setattr(clipcut.hwencode, '_test_encode', lambda dev, low_power: None)
    calls = fake_ffmpeg(monkeypatch, fail_hardware=True)
    monkeypatch.setattr(clipcut, 'probe_height', lambda path: 1080)
    path = tmp_path / 'v.mp4'
    path.write_bytes(b'original')
    code, answer = shrink_main(monkeypatch, capsys, str(path), '360', '--hardware')
    assert code == 0 and answer['changed'] is True
    assert answer['hardwareFallback'] == 'Failed to initialise VAAPI connection'
    chip, cpu = calls
    assert chip[chip.index('-vf') + 1] == 'scale=-2:360,format=nv12,hwupload' and chip.count('-vf') == 1
    assert cpu[cpu.index('-vf') + 1] == 'scale=-2:360' and 'libx264' in cpu
    # Whole file: no cut points; the new file took the old one's place
    assert '-ss' not in cpu and '-t' not in cpu
    assert path.read_bytes() == b'mp4' and os.listdir(tmp_path) == ['v.mp4', 'renderD128']


def test_a_shrink_that_comes_out_bigger_keeps_the_original(tmp_path, monkeypatch, capsys):
    fake_ffmpeg(monkeypatch)  # writes b'mp4', 3 bytes
    monkeypatch.setattr(clipcut, 'probe_height', lambda path: 480)
    path = tmp_path / 'v.mp4'
    path.write_bytes(b'mp')
    code, answer = shrink_main(monkeypatch, capsys, str(path), '360')
    assert code == 0 and answer['changed'] is False and answer['larger'] is True
    assert answer['height'] == 480 and answer['size'] == 2
    assert path.read_bytes() == b'mp' and os.listdir(tmp_path) == ['v.mp4']
    # The same size is no saving either
    path.write_bytes(b'mp4')
    code, answer = shrink_main(monkeypatch, capsys, str(path), '360')
    assert answer['larger'] is True and os.listdir(tmp_path) == ['v.mp4']


def test_a_failed_shrink_keeps_the_original_and_leaves_nothing(tmp_path, monkeypatch, capsys):
    def broken(args, timeout):
        with open(args[-1], 'wb') as f:
            f.write(b'half')
        raise clipcut.CutError('Conversion failed')

    monkeypatch.setattr(clipcut, '_ffmpeg', broken)
    monkeypatch.setattr(clipcut, 'probe_height', lambda path: 1080)
    path = tmp_path / 'v.mp4'
    path.write_bytes(b'original')
    code, answer = shrink_main(monkeypatch, capsys, str(path), '360')
    assert code == 1 and answer == {'error': 'Conversion failed'}
    assert path.read_bytes() == b'original' and os.listdir(tmp_path) == ['v.mp4']


@pytest.mark.parametrize('argv', [['x'], ['x', 'tall'], ['x', '360', '--bogus'], ['x', '1']])
def test_a_bad_shrink_is_a_json_error(monkeypatch, capsys, tmp_path, argv):
    (tmp_path / 'x').write_bytes(b'x')
    monkeypatch.chdir(tmp_path)
    code, answer = shrink_main(monkeypatch, capsys, *argv)
    assert code == 1 and 'error' in answer and sorted(os.listdir(tmp_path)) == ['x']


# ==================== Turning a download into audio only ====================

def audio_main(monkeypatch, capsys, *argv):
    monkeypatch.setattr(clipcut.signal, 'signal', lambda *a: None)
    code = clipcut.main(['clipcut.py', 'audio', *argv])
    return code, json.loads(capsys.readouterr().out)


@needs_ffmpeg
def test_audio_makes_an_mp3_beside_the_video_and_keeps_the_video(tmp_path, monkeypatch, capsys):
    path = make_timed(tmp_path / 'v.mp4', 2)
    out = str(tmp_path / 'v.mp3')
    code, answer = audio_main(monkeypatch, capsys, path, out)
    assert code == 0 and answer['duration'] > 1.5 and answer['size'] == os.path.getsize(out)
    assert clipcut.probe_height(out) is None
    assert sorted(os.listdir(tmp_path)) == ['v.mp3', 'v.mp4']


@needs_ffmpeg
def test_audio_replaces_an_mp3_already_there(tmp_path, monkeypatch, capsys):
    path = make_timed(tmp_path / 'v.mp4', 2)
    out = tmp_path / 'v.mp3'
    out.write_bytes(b'old')
    code, answer = audio_main(monkeypatch, capsys, path, str(out))
    assert code == 0 and out.read_bytes() != b'old' and length(out) > 1.5


def test_a_failed_audio_leaves_nothing_and_keeps_an_older_mp3(tmp_path, monkeypatch, capsys):
    def broken(args, timeout):
        with open(args[-1], 'wb') as f:
            f.write(b'half')
        raise clipcut.CutError('Conversion failed')

    monkeypatch.setattr(clipcut, '_ffmpeg', broken)
    path = tmp_path / 'v.mp4'
    path.write_bytes(b'video')
    out = tmp_path / 'v.mp3'
    out.write_bytes(b'old')
    code, answer = audio_main(monkeypatch, capsys, str(path), str(out))
    assert code == 1 and answer == {'error': 'Conversion failed'}
    assert out.read_bytes() == b'old' and sorted(os.listdir(tmp_path)) == ['v.mp3', 'v.mp4']


def test_audio_with_nothing_heard_is_an_error(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(clipcut, '_ffmpeg', lambda args, timeout: open(args[-1], 'wb').close())
    monkeypatch.setattr(clipcut, 'probe_seconds', lambda path: None)
    path = tmp_path / 'v.mp4'
    path.write_bytes(b'video')
    code, answer = audio_main(monkeypatch, capsys, str(path), str(tmp_path / 'v.mp3'))
    assert code == 1 and 'error' in answer and os.listdir(tmp_path) == ['v.mp4']


@pytest.mark.parametrize('argv', [['x'], ['missing.mp4', 'x.mp3'], ['x', 'x.mp3', '--bogus'], ['x', 'x.wav']])
def test_a_bad_audio_is_a_json_error(monkeypatch, capsys, tmp_path, argv):
    (tmp_path / 'x').write_bytes(b'x')
    monkeypatch.chdir(tmp_path)
    code, answer = audio_main(monkeypatch, capsys, *argv)
    assert code == 1 and 'error' in answer and sorted(os.listdir(tmp_path)) == ['x']


# ==================== Scaling a preview segment for a lower quality ====================

def scale_main(monkeypatch, capsys, *argv):
    monkeypatch.setattr(clipcut.signal, 'signal', lambda *a: None)
    code = clipcut.main(['clipcut.py', 'scale', *argv])
    return code, json.loads(capsys.readouterr().out)


def streams(path) -> list:
    """An MPEG-TS file's streams, without its programs (they repeat them)."""
    out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_type,height,start_time',
                          '-of', 'json', str(path)], capture_output=True, text=True).stdout
    return json.loads(out)['streams']


def ts_height(path) -> int:
    return next(s['height'] for s in streams(path) if s['codec_type'] == 'video')


def start_times(path) -> list:
    return sorted(float(s['start_time']) for s in streams(path))


@needs_ffmpeg
def test_a_preview_segment_is_scaled_down_with_its_times_and_sound_kept(tmp_path, monkeypatch, capsys):
    work = live_work(tmp_path, ts=True)
    folder = os.path.join(work, 'preview')
    source = os.path.join(folder, sorted(n for n in os.listdir(folder) if n.endswith('.ts'))[1])
    out = str(tmp_path / 'scaled.ts')
    code, answer = scale_main(monkeypatch, capsys, source, out, '32')
    assert code == 0 and answer['size'] == os.path.getsize(out) > 0
    assert ts_height(out) == 32
    # Played after the segments before it: same start, same length, sound and picture
    assert start_times(out) == pytest.approx(start_times(source), abs=0.05)
    assert len(start_times(out)) == 2
    assert length(out) == pytest.approx(length(source), abs=0.1)
    assert sorted(os.listdir(tmp_path)) == ['scaled.ts', 'work']


@needs_ffmpeg
def test_a_segment_is_never_scaled_up(tmp_path, monkeypatch, capsys):
    source = make_timed(tmp_path / 's.ts', 2, container='mpegts')
    code, _ = scale_main(monkeypatch, capsys, source, str(tmp_path / 'o.ts'), '720')
    assert code == 0 and ts_height(tmp_path / 'o.ts') == 64


@needs_ffmpeg
def test_a_fragmented_mp4_segment_is_scaled_after_its_init_file(tmp_path, monkeypatch, capsys):
    # A Twitch 1440p part: HEVC in fragmented MP4, built into .m4s segments
    work = tmp_path / 'work'
    work.mkdir()
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=128x64:r=30:d=6',
                    '-f', 'lavfi', '-i', 'sine=d=6', '-c:v', 'libx265', '-x265-params', 'log-level=error', '-g', '60',
                    '-keyint_min', '60', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
                    '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov', str(work / 'part001')],
                   check=True, capture_output=True)
    preview.build_closed_parts(str(work), [str(work / 'part001')])
    folder = work / 'preview'
    source = str(folder / 'p001_00001.m4s')
    out = str(tmp_path / 'scaled.ts')
    code, answer = scale_main(monkeypatch, capsys, source, out, '32', '--init', str(folder / 'p001_init.mp4'))
    assert code == 0 and answer['size'] > 0
    assert ts_height(out) == 32 and len(start_times(out)) == 2
    # Played where the source segment plays: two seconds in
    assert min(start_times(out)) == pytest.approx(2.0, abs=0.1)
    assert sorted(os.listdir(tmp_path)) == ['scaled.ts', 'work']


@pytest.mark.parametrize('argv', [['/no/such.ts', 'o.ts', '480'], ['s.ts', 'o.ts', 'tall'], ['s.ts', 'o.ts'],
                                  ['s.m4s', 'o.ts', '480', '--init'], ['s.m4s', 'o.ts', '480', '--other', 'i.mp4']])
def test_a_bad_scale_is_a_json_error_and_leaves_nothing(monkeypatch, capsys, tmp_path, argv):
    monkeypatch.chdir(tmp_path)
    code, answer = scale_main(monkeypatch, capsys, *argv)
    assert code == 1 and 'error' in answer
    assert os.listdir(tmp_path) == []


# ==================== Sound levels ====================

def levels_main(monkeypatch, capsys, *argv):
    monkeypatch.setattr(clipcut.signal, 'signal', lambda *a: None)
    code = clipcut.main(['clipcut.py', 'levels', *argv])
    return code, json.loads(capsys.readouterr().out)


@needs_ffmpeg
def test_levels_give_one_level_a_second_loud_then_quiet(tmp_path, monkeypatch, capsys):
    source = str(tmp_path / 'tone.m4a')
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=d=3', '-f', 'lavfi',
                    '-i', 'anullsrc=d=2', '-filter_complex', '[0][1]concat=n=2:v=0:a=1', source],
                   check=True, capture_output=True)
    code, answer = levels_main(monkeypatch, capsys, source)
    assert code == 0, answer
    assert answer['step'] == 0.2 and answer['start'] == 0
    # The tone is mono: one channel, no right
    assert answer['right'] is None
    levels = answer['left']
    assert 25 <= len(levels) <= 27
    assert all(-25 <= v <= -15 for v in levels[:15])
    assert all(v == -60 for v in levels[16:25])


@needs_ffmpeg
def test_levels_give_the_left_and_right_channels_apart(tmp_path, monkeypatch, capsys):
    source = str(tmp_path / 'left.m4a')
    # A tone on the left only, silence on the right
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=300:d=2', '-f', 'lavfi',
                    '-i', 'anullsrc=cl=mono:d=2', '-filter_complex', '[0][1]join=inputs=2:channel_layout=stereo',
                    source], check=True, capture_output=True)
    code, answer = levels_main(monkeypatch, capsys, source)
    assert code == 0, answer
    assert len(answer['left']) == len(answer['right']) >= 10
    assert all(-25 <= v <= -15 for v in answer['left'][:9])
    assert all(v == -60 for v in answer['right'])


@needs_ffmpeg
def test_levels_of_a_video_without_sound_are_empty(tmp_path, monkeypatch, capsys):
    source = str(tmp_path / 'mute.mp4')
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=d=2:s=64x64',
                    '-pix_fmt', 'yuv420p', source], check=True, capture_output=True)
    code, answer = levels_main(monkeypatch, capsys, source)
    assert code == 0, answer
    assert answer['left'] == [] and answer['right'] is None


@needs_ffmpeg
@pytest.mark.parametrize('ts', [False, True])
def test_live_levels_run_across_the_parts_and_carry_on_from_where_they_stopped(tmp_path, monkeypatch, capsys, ts):
    work = live_work(tmp_path, ts=ts)
    code, whole = levels_main(monkeypatch, capsys, '-', '--live', work)
    assert code == 0, whole
    assert whole['start'] == 0 and len(whole['left']) == 50
    assert all(-25 <= v <= -15 for v in whole['left'])
    code, later = levels_main(monkeypatch, capsys, '-', '--live', work, '--from', '7.2')
    assert code == 0, later
    assert later['start'] == 7.2 and len(later['left']) == 14
    assert later['left'] == whole['left'][36:]
    assert not os.listdir(os.path.join(work, 'preview')) or not any(
        n.startswith('levels-') for n in os.listdir(os.path.join(work, 'preview')))


def test_live_levels_without_a_preview_are_empty(tmp_path, monkeypatch, capsys):
    code, answer = levels_main(monkeypatch, capsys, '-', '--live', str(tmp_path), '--from', '4')
    assert code == 0 and answer == {'step': 0.2, 'start': 4, 'left': [], 'right': None}


@pytest.mark.parametrize('argv', [['levels', 'x', '--from'], ['levels', 'x', '--loud']])
def test_bad_levels_are_a_json_error(monkeypatch, capsys, argv):
    monkeypatch.setattr(clipcut.signal, 'signal', lambda *a: None)
    assert clipcut.main(['clipcut.py', *argv]) == 1
    assert json.loads(capsys.readouterr().out)['error'].startswith('usage')
