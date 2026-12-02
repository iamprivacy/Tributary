"""The seekable preview of a recording (helper/preview.py): built from parts as
streamlink writes them, timed across parts, and kept as one HLS index."""
import os
import shutil
import subprocess
import threading
import time

import pytest

from helper import preview
from helper.recorder import recorded_parts

needs_ffmpeg = pytest.mark.skipif(shutil.which('ffmpeg') is None, reason='needs ffmpeg')


def make_part(path, seconds=6, container='mpegts'):
    """A part as streamlink writes it: H.264 with a keyframe every 2 s, and AAC."""
    fmt = ['-f', 'mpegts'] if container == 'mpegts' else ['-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov']
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', f'testsrc=s=160x90:r=30:d={seconds}',
                    '-f', 'lavfi', '-i', f'sine=d={seconds}', '-c:v', 'libx264', '-g', '60', '-keyint_min', '60',
                    '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', *fmt, str(path)],
                   check=True, capture_output=True)
    return str(path)


@needs_ffmpeg
def test_parts_make_one_timeline_with_a_break_between_them(tmp_path):
    work = str(tmp_path)
    make_part(tmp_path / 'part001', 6)
    # Twitch's parts can be fragmented MP4
    make_part(tmp_path / 'part002', 4, container='mp4')
    preview.build_closed_parts(work, recorded_parts(work))

    timeline = preview.read_timeline(work)
    assert [s.part for s in timeline] == [1, 1, 1, 2, 2]
    assert preview.timeline_seconds(timeline) == pytest.approx(10, abs=0.1)
    # Each segment starts where the one before it ended, across the parts
    for before, after in zip(timeline, timeline[1:]):
        assert after.start == pytest.approx(before.start + before.duration)
    assert preview.part_done(work, 1) and preview.part_done(work, 2)

    text = preview.playlist_text(timeline, ended=False)
    assert '#EXT-X-PLAYLIST-TYPE:EVENT' in text and '#EXT-X-ENDLIST' not in text
    assert text.count('#EXT-X-DISCONTINUITY') == 1
    assert '#EXT-X-ENDLIST' in preview.playlist_text(timeline, ended=True)
    assert [s.name for s in preview.segments_between(timeline, 5.0, 7.0)] == ['p001_00002.ts', 'p002_00000.ts']
    # The index is the same timeline, written whole, never with an end
    index = (tmp_path / 'preview' / 'index.m3u8').read_text()
    assert index == text and not (tmp_path / 'preview' / 'index.m3u8.tmp').exists()


@needs_ffmpeg
def test_a_part_streamlink_is_still_writing_is_followed_to_its_end(tmp_path):
    work = str(tmp_path)
    data = open(make_part(tmp_path / 'source.ts', 8), 'rb').read()
    part = str(tmp_path / 'part001')
    open_now = [True]
    writing = threading.Event()

    def streamlink():
        with open(part, 'wb') as f:
            for i in range(0, len(data), 20000):
                f.write(data[i:i + 20000])
                f.flush()
                writing.set()
                time.sleep(0.02)
        open_now[0] = False

    writer = threading.Thread(target=streamlink)
    writer.start()
    writing.wait(5)
    error = preview.build_part(work, part, is_open=lambda: open_now[0])
    writer.join()
    assert error is None
    assert preview.part_done(work, 1)
    assert preview.timeline_seconds(preview.read_timeline(work)) == pytest.approx(8, abs=0.1)
    # The index holds the whole part, though the last segments came after the last tick
    assert (tmp_path / 'preview' / 'index.m3u8').read_text().count('#EXTINF') == 4


@needs_ffmpeg
def test_a_part_left_unfinished_is_built_again(tmp_path):
    work = str(tmp_path)
    make_part(tmp_path / 'part001', 4)
    folder = tmp_path / 'preview'
    folder.mkdir()
    # What a killed recorder leaves: a segment and a playlist, no marker
    (folder / 'p001_00000.ts').write_bytes(b'not a segment')
    (folder / 'p001_00007.ts').write_bytes(b'stale')
    (folder / 'p001.m3u8').write_text('#EXTM3U\n#EXTINF:2.0,\np001_00007.ts\n')
    preview.build_closed_parts(work, recorded_parts(work))
    assert not (folder / 'p001_00007.ts').exists()
    assert [s.name for s in preview.read_timeline(work)] == ['p001_00000.ts', 'p001_00001.ts']
    assert preview.part_done(work, 1)


def test_a_finished_part_is_not_built_again(tmp_path, monkeypatch):
    (tmp_path / 'part001').write_bytes(b'x')
    (tmp_path / 'part002').write_bytes(b'x')
    (tmp_path / 'preview').mkdir()
    (tmp_path / 'preview' / 'p001.done').write_text('')
    (tmp_path / 'preview' / 'p002.failed').write_text('broken')
    built = []
    monkeypatch.setattr(preview, 'build_part', lambda *a: built.append(a))
    preview.build_closed_parts(str(tmp_path), recorded_parts(str(tmp_path)))
    assert built == []


def test_the_playlist_skips_lines_that_are_not_segments(tmp_path):
    folder = tmp_path / 'preview'
    folder.mkdir()
    (folder / 'p001.m3u8').write_text(
        '#EXTM3U\n#EXTINF:2.0,\np001_00000.ts\n#EXTINF:2.0,\n../../etc/passwd\n#EXTINF:1.5,\np001_00001.ts\n')
    timeline = preview.read_timeline(str(tmp_path))
    assert [(s.name, s.start) for s in timeline] == [('p001_00000.ts', 0.0), ('p001_00001.ts', 2.0)]


def test_segments_between_picks_the_segments_that_hold_the_range():
    timeline = [preview.Segment(f'p001_{i:05d}.ts', 2.0 * i, 2.0, 1) for i in range(4)]
    names = lambda a, b: [s.name for s in preview.segments_between(timeline, a, b)]
    assert names(2.5, 3.5) == ['p001_00001.ts']
    assert names(1.9, 4.1) == ['p001_00000.ts', 'p001_00001.ts', 'p001_00002.ts']
    # A range that starts where a segment ends takes nothing of it
    assert names(2.0, 3.0) == ['p001_00001.ts']
    assert names(8.0, 9.0) == []


def test_a_failing_ffmpeg_leaves_a_failed_marker_with_its_message(tmp_path, monkeypatch):
    work = str(tmp_path)
    (tmp_path / 'part001').write_bytes(b'garbage' * 100)
    script = 'import sys; sys.stdin.buffer.read(); sys.stderr.write("Invalid data found"); sys.exit(1)'
    monkeypatch.setattr(preview, 'preview_command', lambda number, folder: [shutil.which('python3') or 'python3', '-c', script])
    error = preview.build_part(work, str(tmp_path / 'part001'), is_open=lambda: False)
    assert error == 'Invalid data found'
    assert (tmp_path / 'preview' / 'p001.failed').read_text() == 'Invalid data found'
    assert not preview.part_done(work, 1)
    # Not tried again by the closed-parts pass
    built = []
    monkeypatch.setattr(preview, 'build_part', lambda *a: built.append(a))
    preview.build_closed_parts(work, [str(tmp_path / 'part001')])
    assert built == []


def test_a_part_that_was_never_written_fails_instead_of_waiting(tmp_path):
    error = preview.build_part(str(tmp_path), str(tmp_path / 'part001'), is_open=lambda: False)
    assert error == 'the part was never written'
    assert (tmp_path / 'preview' / 'p001.failed').exists()


def test_a_build_ended_by_kill_running_leaves_no_marker(tmp_path, monkeypatch):
    work = str(tmp_path)
    (tmp_path / 'part001').write_bytes(b'x' * 1000)
    script = 'import sys, time; sys.stdin.buffer.read(); time.sleep(60)'
    monkeypatch.setattr(preview, 'preview_command', lambda number, folder: [shutil.which('python3') or 'python3', '-c', script])
    monkeypatch.setattr(preview, '_stopping', False)
    result = []
    builder = threading.Thread(target=lambda: result.append(preview.build_part(work, str(tmp_path / 'part001'), lambda: False)))
    builder.start()
    deadline = time.monotonic() + 10
    while preview._running is None and time.monotonic() < deadline:
        time.sleep(0.05)
    preview.kill_running()
    builder.join(20)
    assert not builder.is_alive() and result == [None]
    folder = tmp_path / 'preview'
    assert not (folder / 'p001.done').exists() and not (folder / 'p001.failed').exists()
    # Nothing more is started once the recorder has stopped the preview
    built = []
    monkeypatch.setattr(preview, 'build_part', lambda *a: built.append(a))
    preview.build_closed_parts(work, [str(tmp_path / 'part001')])
    assert built == []
