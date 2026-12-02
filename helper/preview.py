"""A seekable copy of a live stream while it records, for watching and clipping
it in the browser. Used by recorder.py (--preview) and clipcut.py (--live).

Streamlink writes each part of a recording as one growing file, which a
browser cannot seek in. build_part tails a part into an ffmpeg that copies it,
without re-encoding, into two-second MPEG-TS segments and an HLS playlist per
part, under <work>/preview/. A part's playlist is finished, and a pNNN.done
marker written, once streamlink has closed the part and ffmpeg has read all of
it. A part with segments but no marker (the recorder was killed while it was
being built) is built again from the start.

Times in the preview are the recording's media time: the running sum of
segment lengths, part after part. ffmpeg closes up the timestamp jumps left
where Twitch's ads were cut out, so a minute in the preview is a minute of
stream. preview/index.m3u8 is the whole timeline as one EVENT playlist, kept
current while a part builds; whoever serves it adds #EXT-X-ENDLIST once the
recording is over (this module never writes it).

Imports nothing from the helper package.
"""
import logging
import os
import re
import subprocess
import time
from threading import Lock
from typing import Callable, NamedTuple, Optional

logger = logging.getLogger(__name__)

PREVIEW_DIR = 'preview'
INDEX_FILE = 'index.m3u8'
SEGMENT_SECONDS = 2
# A segment of part 3 is p003_00012.ts; the part's playlist is p003.m3u8
SEGMENT_RE = re.compile(r'^p(\d{3})_(\d{5})\.ts$')
PLAYLIST_RE = re.compile(r'^p(\d{3})\.m3u8$')
DONE_SUFFIX = '.done'
# A part ffmpeg could not copy is not tried again
FAILED_SUFFIX = '.failed'
# How long a tail waits for streamlink to write more
TAIL_WAIT_SECONDS = 0.25
READ_BYTES = 1 << 16
# How long ffmpeg gets to finish its playlist once its input has ended
FINISH_WAIT_SECONDS = 30
# The index is rewritten at most this often while a part builds
INDEX_SECONDS = 1.0
# How long a part's file may take to appear after streamlink started
PART_WAIT_SECONDS = 30


class Segment(NamedTuple):
    name: str
    start: float
    duration: float
    part: int


def preview_dir(work: str) -> str:
    return os.path.join(work, PREVIEW_DIR)


def part_number(part: str) -> int:
    return int(os.path.basename(part).rsplit('part', 1)[1])


def preview_command(number: int, folder: str) -> list:
    """The ffmpeg that copies a part, read from its stdin, into segments."""
    return [
        'ffmpeg', '-nostdin', '-loglevel', 'error', '-i', 'pipe:0',
        # Video and sound only: Kick and Twitch add a timed ID3 track
        '-map', '0:v?', '-map', '0:a?', '-c', 'copy',
        '-f', 'hls', '-hls_time', str(SEGMENT_SECONDS), '-hls_list_size', '0',
        '-hls_playlist_type', 'event', '-hls_flags', 'independent_segments+temp_file',
        '-hls_segment_filename', os.path.join(folder, f'p{number:03d}_%05d.ts'),
        os.path.join(folder, f'p{number:03d}.m3u8'),
    ]


def _parse_playlist(path: str, number: int, start: float) -> list[Segment]:
    segments = []
    duration = None
    try:
        with open(path) as f:
            lines = f.read().splitlines()
    except OSError:
        return []
    for line in lines:
        line = line.strip()
        if line.startswith('#EXTINF:'):
            try:
                duration = float(line[8:].split(',', 1)[0])
            except ValueError:
                duration = None
        elif line and not line.startswith('#'):
            if duration is not None and SEGMENT_RE.match(line):
                segments.append(Segment(line, start, duration, number))
                start += duration
            duration = None
    return segments


# {playlist path: ((mtime, size), segments relative to the part's start)}
_cache: dict = {}
_cache_lock = Lock()


def _part_segments(path: str, number: int) -> list[Segment]:
    """A part's segments, timed from 0; read again only when the file changes."""
    try:
        stat = os.stat(path)
    except OSError:
        return []
    key = (stat.st_mtime_ns, stat.st_size)
    with _cache_lock:
        cached = _cache.get(path)
        if cached and cached[0] == key:
            return cached[1]
    segments = _parse_playlist(path, number, 0.0)
    with _cache_lock:
        _cache[path] = (key, segments)
        if len(_cache) > 2000:
            _cache.clear()
    return segments


def read_timeline(work: str) -> list[Segment]:
    """Every segment of the preview so far, in order, timed from the start of the recording."""
    folder = preview_dir(work)
    try:
        names = os.listdir(folder)
    except OSError:
        return []
    numbers = sorted(int(m.group(1)) for m in map(PLAYLIST_RE.match, names) if m)
    timeline = []
    offset = 0.0
    for number in numbers:
        for segment in _part_segments(os.path.join(folder, f'p{number:03d}.m3u8'), number):
            timeline.append(segment._replace(start=segment.start + offset))
        if timeline:
            offset = timeline[-1].start + timeline[-1].duration
    return timeline


def timeline_seconds(timeline: list[Segment]) -> float:
    return timeline[-1].start + timeline[-1].duration if timeline else 0.0


def playlist_text(timeline: list[Segment], ended: bool, prefix: str = '') -> str:
    """
    The HLS playlist of the timeline: EVENT while the stream records (a
    player reloads it and may seek anywhere in it), with a discontinuity
    where one part ends and the next begins, and an end once nothing more
    will be added.
    """
    longest = max((s.duration for s in timeline), default=SEGMENT_SECONDS)
    lines = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        f'#EXT-X-TARGETDURATION:{max(1, round(longest + 0.49))}',
        '#EXT-X-MEDIA-SEQUENCE:0',
        f'#EXT-X-PLAYLIST-TYPE:{"VOD" if ended else "EVENT"}',
        '#EXT-X-INDEPENDENT-SEGMENTS',
    ]
    last_part = None
    for segment in timeline:
        if last_part is not None and segment.part != last_part:
            lines.append('#EXT-X-DISCONTINUITY')
        last_part = segment.part
        lines.append(f'#EXTINF:{segment.duration:.6f},')
        lines.append(prefix + segment.name)
    if ended:
        lines.append('#EXT-X-ENDLIST')
    return '\n'.join(lines) + '\n'


def segments_between(timeline: list[Segment], start: float, end: float) -> list[Segment]:
    """The segments that hold any of start to end."""
    return [s for s in timeline if s.start + s.duration > start and s.start < end]


def part_done(work: str, number: int) -> bool:
    return os.path.exists(os.path.join(preview_dir(work), f'p{number:03d}{DONE_SUFFIX}'))


def write_index(work: str):
    """Write preview/index.m3u8 for the timeline so far, atomically."""
    folder = preview_dir(work)
    path = os.path.join(folder, INDEX_FILE)
    os.makedirs(folder, exist_ok=True)
    with open(path + '.tmp', 'w') as f:
        f.write(playlist_text(read_timeline(work), ended=False))
    os.replace(path + '.tmp', path)


def _clear_part(folder: str, number: int):
    """Remove what an earlier, unfinished build of a part left."""
    prefix = f'p{number:03d}'
    try:
        names = os.listdir(folder)
    except OSError:
        return
    for name in names:
        if name.startswith(prefix + '_') or name.startswith(prefix + '.'):
            try:
                os.remove(os.path.join(folder, name))
            except OSError:
                pass


def _tail(path: str, limit: int = 500) -> str:
    try:
        with open(path, 'rb') as f:
            return f.read().decode(errors='replace').strip()[-limit:]
    except OSError:
        return ''


# The ffmpeg a build runs, so a caller that gave up waiting can end it; what it
# was building is then left without a marker, to be built again from the start
_running: Optional[subprocess.Popen] = None
_stopping = False


def kill_running():
    global _stopping
    _stopping = True
    process = _running
    if process is not None and process.poll() is None:
        try:
            process.kill()
        except OSError:
            pass


def _safe_index(work: str):
    try:
        write_index(work)
    except OSError as e:
        logger.warning(f'Could not write the preview index: {e}')


def _failed(folder: str, number: int, error: str) -> str:
    logger.warning(f'Could not build the preview of part {number}: {error}')
    try:
        with open(os.path.join(folder, f'p{number:03d}{FAILED_SUFFIX}'), 'w') as f:
            f.write(error)
    except OSError:
        pass
    return error


def _feed(work: str, part: str, process: subprocess.Popen, is_open: Callable[[], bool]):
    """
    Copy the part into ffmpeg as streamlink writes it, until streamlink has
    closed it and all of it was read. Keeps the index current meanwhile.
    """
    indexed = 0.0
    with open(part, 'rb') as f:
        while True:
            if time.monotonic() - indexed >= INDEX_SECONDS:
                _safe_index(work)
                indexed = time.monotonic()
            chunk = f.read(READ_BYTES)
            if chunk:
                try:
                    process.stdin.write(chunk)
                except (BrokenPipeError, OSError, ValueError):
                    # ffmpeg gave up: its exit code says why
                    return
                continue
            if not is_open():
                # Closed while this read reached its end: one more read
                # takes whatever came between the two
                rest = f.read()
                if rest:
                    try:
                        process.stdin.write(rest)
                    except (BrokenPipeError, OSError, ValueError):
                        pass
                return
            time.sleep(TAIL_WAIT_SECONDS)


def build_part(work: str, part: str, is_open: Callable[[], bool]) -> Optional[str]:
    """
    Build the preview of one part, following it while is_open() says streamlink
    may still write to it. Writes pNNN.done on success, pNNN.failed (with the
    end of ffmpeg's log) on failure. The error, or None.
    """
    global _running
    folder = preview_dir(work)
    os.makedirs(folder, exist_ok=True)
    number = part_number(part)
    _clear_part(folder, number)
    waited = time.monotonic()
    while not os.path.exists(part):
        # Streamlink creates its file a moment after it starts
        if not is_open() or time.monotonic() - waited > PART_WAIT_SECONDS:
            return _failed(folder, number, 'the part was never written')
        time.sleep(TAIL_WAIT_SECONDS)
    log_path = os.path.join(folder, f'p{number:03d}.log')
    with open(log_path, 'wb') as log:
        try:
            process = subprocess.Popen(preview_command(number, folder), stdin=subprocess.PIPE,
                                       stdout=subprocess.DEVNULL, stderr=log, start_new_session=True)
        except OSError as e:
            return _failed(folder, number, f'could not start ffmpeg: {e}')
        _running = process
        try:
            _feed(work, part, process, is_open)
        finally:
            try:
                process.stdin.close()
            except (OSError, ValueError):
                pass
        try:
            code = process.wait(FINISH_WAIT_SECONDS)
        except subprocess.TimeoutExpired:
            process.kill()
            code = process.wait()
        _running = None
    error = None
    if _stopping:
        pass
    elif code != 0:
        error = _failed(folder, number, _tail(log_path) or f'ffmpeg exited with {code}')
    else:
        with open(os.path.join(folder, f'p{number:03d}{DONE_SUFFIX}'), 'w'):
            pass
        try:
            os.remove(log_path)
        except OSError:
            pass
    # ffmpeg flushed its last segments when its input closed
    _safe_index(work)
    return error


def build_closed_parts(work: str, parts: list):
    """
    Build every part that was neither finished nor given up on, at disk speed.
    Parts a killed run left half built are built again from the start.
    """
    folder = preview_dir(work)
    for part in parts:
        if _stopping:
            return
        number = part_number(part)
        if part_done(work, number) or os.path.exists(os.path.join(folder, f'p{number:03d}{FAILED_SUFFIX}')):
            continue
        build_part(work, part, lambda: False)
