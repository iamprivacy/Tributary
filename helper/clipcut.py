"""Cuts one clip from a video file, or from a live recording's preview, for the Node server.

usage:
  clipcut.py cut <source> <out> <start> <end> [--title T] [--exact] [--audio] [--hardware]
                 [--live <work_dir>] [--thumbnail <path>]
      Cut seconds start..end of source into out and print one JSON line:
        {"duration": s, "size": bytes, "thumbnail": <path or null>, "hardwareFallback": <error tail or null>}
      Instant (the default) copies without re-encoding: the clip starts at the
      keyframe at or before start (early, never late) and runs half a second past
      end. --exact re-encodes so it starts and ends on the frames marked (one
      ffmpeg; on the graphics chip with --hardware when that works, else libx264;
      a failed hardware encode is redone on the CPU in the same run and the answer
      says why in hardwareFallback). --audio makes an M4A and is always exact.
      With --live the work folder's preview (preview.py) is the source and <source>
      is ignored (pass '-').
      SIGINT or SIGTERM kills the running ffmpeg, removes out and the temporary
      files, and answers {"error": "Stopped"}.

  clipcut.py shrink <file> <height> [--hardware]
      Re-encode a whole MP4 down to height (same encoder choice and CPU fallback as an exact
      cut) when it is taller, replacing the file only when the new one is good. Prints
        {"changed": bool, "height": the file's height now, "size": bytes, "hardwareFallback": ...}

  clipcut.py scale <segment> <out.ts> <height> [--init <init.mp4>]
      Re-encode one segment of a live preview (preview.py) down to height for a
      player that asked for a lower quality, on the CPU, into H.264 MPEG-TS. A
      fragmented-MP4 segment (.m4s) is read after its part's init file. Its timestamps and its
      sound are kept as they are, so the scaled segments play end to end like the
      source ones. Written under a temporary name and put in place when done. Prints
        {"size": bytes}

  clipcut.py audio <file> <out.mp3>
      Make an MP3 (192k) of the file's sound at out, written beside it under a
      temporary name and put in place only when it plays. The file itself is
      left alone. Prints {"duration": s, "size": bytes}

  clipcut.py levels <source> [--live <work_dir>] [--from <seconds>]
      How loud the sound is, a fifth of a second at a time: one RMS level in dB
      (-60 to 0, silence is -60) for each step from start, for the left and the
      right channel (right is null when the sound is mono). Prints
        {"step": 0.2, "start": s, "left": [dB, ...], "right": [dB, ...] or null}
      With --live the work folder's preview is read from --from on (<source> is
      ignored, pass '-'), and only whole steps of it are given, so a later call
      from start + len(left) * step carries on where this one stopped. A file
      without sound gives no levels.

On failure the exit status is 1 and stdout holds {"error": "..."}; the error is
"preview-gone" when --live finds no preview segments for the range (the caller
cuts from the saved file instead). Logs go to stderr. Imports only its siblings by path, nothing from the helper package.
"""
import json
import logging
import os
import shutil
import signal
import subprocess
import sys
import tempfile
from typing import Optional

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hwencode  # noqa: E402  (beside this file; helper/ is not a package when run as a script)
import preview  # noqa: E402

logger = logging.getLogger(__name__)

# How far past the out point an instant cut runs, so its end never falls short
END_PAD_SECONDS = 0.5
MIN_CLIP_SECONDS = 0.5
# Copies are cheap; an encode of a long clip on a NAS without a hardware encoder takes a while
COPY_TIMEOUT_SECONDS = 30 * 60
ENCODE_TIMEOUT_SECONDS = 6 * 3600
# A preview segment is two seconds: a player is waiting for it
SCALE_TIMEOUT_SECONDS = 60
PREVIEW_GONE = 'preview-gone'
STOPPED = 'Stopped'
USAGE = ('usage: clipcut.py cut <source> <out> <start> <end> [--title T] [--exact] [--audio] [--hardware] '
         '[--live <work_dir>] [--thumbnail <path>] | clipcut.py shrink <file> <height> [--hardware] '
         '| clipcut.py scale <segment> <out.ts> <height> [--init <init.mp4>] | clipcut.py audio <file> <out.mp3> '
         '| clipcut.py levels <source> [--live <work_dir>] [--from <seconds>]')

# The ffmpeg now running and whether a stop was asked, for the signal handler
_state = {'process': None, 'stopped': False}


class CutError(Exception):
    """A failure to report as JSON."""


def _remove(path: Optional[str]):
    if path:
        try:
            os.remove(path)
        except OSError:
            pass


def probe_seconds(path: str) -> Optional[float]:
    try:
        result = subprocess.run(
            ['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
            capture_output=True, text=True, timeout=60)
        return float(result.stdout.strip())
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return None


def probe_height(path: str) -> Optional[int]:
    try:
        result = subprocess.run(
            ['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=height',
             '-of', 'csv=p=0', path], capture_output=True, text=True, timeout=60)
        return int(result.stdout.strip())
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return None


def video_lead(path: str) -> float:
    """
    How far into a file its video starts, after its earliest stream (the
    sound often starts a few frames sooner). A seek counts from the
    earliest stream, the preview's timeline from the video's first frame.
    """
    try:
        result = subprocess.run(
            ['ffprobe', '-v', 'error', '-show_entries', 'format=start_time:stream=codec_type,start_time',
             '-of', 'json', path], capture_output=True, text=True, timeout=60)
        info = json.loads(result.stdout)
        video = next(s for s in info['streams'] if s.get('codec_type') == 'video')
        return max(0.0, float(video['start_time']) - float(info['format']['start_time']))
    except (OSError, subprocess.TimeoutExpired, ValueError, KeyError, StopIteration, TypeError):
        return 0.0


def _copy_args(title: str) -> list:
    return ['-map', '0:v?', '-map', '0:a?', '-c', 'copy', '-avoid_negative_ts', 'make_zero',
            '-map_metadata', '-1', '-metadata', f'title={title}', '-movflags', '+faststart']


def _encode_args(audio: bool, title: Optional[str], height: Optional[int] = None) -> list:
    """An encode on the CPU."""
    scale = ['-vf', f'scale=-2:{height}'] if height else []
    video = ['-vn'] if audio else ['-map', '0:v?', *scale, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
                                   '-pix_fmt', 'yuv420p']
    return [*video, *_audio_args(title)]


def _audio_args(title: Optional[str]) -> list:
    # No title keeps the source's tags (a shrink replaces the file, and nothing writes them back)
    tags = ['-map_metadata', '0'] if title is None else ['-map_metadata', '-1', '-metadata', f'title={title}']
    return ['-map', '0:a?', '-c:a', 'aac', '-b:a', '160k', *tags, '-movflags', '+faststart']


def _ffmpeg(args: list, timeout: int):
    """Run one ffmpeg; raises CutError with its error (or 'Stopped')."""
    if _state['stopped']:
        raise CutError(STOPPED)
    try:
        process = subprocess.Popen(['ffmpeg', '-nostdin', '-y', '-loglevel', 'error', *args],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, start_new_session=True)
    except OSError as e:
        raise CutError(f'Could not start ffmpeg: {e}')
    _state['process'] = process
    if _state['stopped']:
        process.kill()
    try:
        _, stderr = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill()
        process.communicate()
        raise CutError(f'ffmpeg took longer than {timeout // 60} minutes')
    finally:
        _state['process'] = None
    if _state['stopped']:
        raise CutError(STOPPED)
    if process.returncode != 0:
        raise CutError((stderr or b'').decode(errors='replace').strip()[-500:]
                       or f'ffmpeg exited with {process.returncode}')


def _encode(source: str, seek: float, seconds: Optional[float], title: Optional[str], audio: bool, out: str,
            hardware: bool, info: dict, height: Optional[int] = None):
    """
    Re-encode seconds of source from seek (all of it when seconds is None), scaled down to
    height when given: on the graphics chip when hardware encoding works, else (or when
    that fails) on the CPU.
    """
    cut = ['-i', source] if seconds is None else ['-ss', f'{seek:.3f}', '-i', source, '-t', f'{seconds:.3f}']
    chip, why_cpu = (None, None) if audio else hwencode.encode_plan(hardware, height)
    if why_cpu:
        info['hardwareFallback'] = why_cpu[-300:]
        logger.warning(f'Hardware encoding is not used, encoding on the CPU instead: {why_cpu}')
    if chip:
        before, video = chip
        try:
            return _ffmpeg([*before, *cut, *video, *_audio_args(title), out], ENCODE_TIMEOUT_SECONDS)
        except CutError as e:
            if str(e) == STOPPED:
                raise
            info['hardwareFallback'] = str(e)[-300:]
            logger.warning(f'Hardware encoding failed, encoding on the CPU instead: {e}')
    _ffmpeg([*cut, *_encode_args(audio, title, height), out], ENCODE_TIMEOUT_SECONDS)


def _cut_file(source, start, end, title, exact, audio, out, hardware, info):
    if exact:
        return _encode(source, start, end - start, title, audio, out, hardware, info)
    _ffmpeg(['-ss', f'{start:.3f}', '-i', source, '-t', f'{end - start + END_PAD_SECONDS:.3f}',
             *_copy_args(title), out], COPY_TIMEOUT_SECONDS)


def _fragments_file(work: str, segments: list, out: str, sound_only: bool = False):
    """
    The fragmented-MP4 segments as one MP4 at out, its timestamps running on
    from 0 at the first segment's start across the parts: ffmpeg's HLS reader
    cannot seek in fragmented MP4, and its timestamps start again at each part.
    Each part's segments, after its init file, are one fragmented MP4; each is
    copied into an MP4 that starts at 0, and those are joined end to end.
    """
    folder = preview.preview_dir(work)
    groups = []
    for segment in segments:
        if groups and groups[-1][0] == segment.part:
            groups[-1][2].append(segment.name)
        else:
            groups.append((segment.part, segment.init, [segment.name]))
    streams = ['-map', '0:a:0?', '-vn'] if sound_only else ['-map', '0:v?', '-map', '0:a?']
    pieces = []
    listing = out + '.txt'
    try:
        for index, (_part, init, names) in enumerate(groups):
            raw = f'{out}.{index}.frag.mp4'
            piece = f'{out}.{index}.mp4'
            pieces += [raw, piece]
            with open(raw, 'wb') as joined:
                for name in ([init] if init else []) + names:
                    with open(os.path.join(folder, name), 'rb') as f:
                        shutil.copyfileobj(f, joined)
            _ffmpeg(['-i', raw, *streams, '-c', 'copy', '-avoid_negative_ts', 'make_zero', '-f', 'mp4', piece],
                    COPY_TIMEOUT_SECONDS)
            _remove(raw)
        with open(listing, 'w') as f:
            for piece in pieces[1::2]:
                quoted = os.path.abspath(piece).replace("'", "'\\''")
                f.write(f"file '{quoted}'\n")
        _ffmpeg(['-f', 'concat', '-safe', '0', '-i', listing, '-map', '0', '-c', 'copy',
                 '-avoid_negative_ts', 'make_zero', '-f', 'mp4', out], COPY_TIMEOUT_SECONDS)
    except FileNotFoundError:
        # The preview went while it was read
        raise CutError(PREVIEW_GONE)
    finally:
        for piece in pieces:
            _remove(piece)
        _remove(listing)


def _cut_live(work, start, end, title, exact, audio, out, hardware, info):
    segments = preview.segments_between(preview.read_timeline(work), start, end + END_PAD_SECONDS)
    if not segments:
        raise CutError(PREVIEW_GONE)
    if any(segment.init for segment in segments):
        return _cut_fragments(work, segments, start, end, title, exact, audio, out, hardware, info)
    # Beside the segments, which it names without a folder; read_timeline only
    # reads the parts' own playlists
    playlist = os.path.join(preview.preview_dir(work), f'clip-{os.getpid()}.m3u8')
    source = out + '.src.mp4'
    try:
        with open(playlist, 'w') as f:
            f.write(preview.playlist_text(segments, ended=True))
        offset = max(0.0, start - segments[0].start)
        if not exact:
            return _ffmpeg(['-ss', f'{offset:.3f}', '-i', playlist, '-t', f'{end - start + END_PAD_SECONDS:.3f}',
                            *_copy_args(title), out], COPY_TIMEOUT_SECONDS)
        # Whole segments out, from the first one's start, so the encode knows where
        # the in point falls in the copy. An MP4, whose timestamps run on across the
        # parts: in MPEG-TS they start again at each part, and a seek would land in
        # the wrong one
        _ffmpeg(['-i', playlist, '-t', f'{end + END_PAD_SECONDS - segments[0].start:.3f}',
                 '-map', '0:v?', '-map', '0:a?', '-c', 'copy', '-avoid_negative_ts', 'make_zero',
                 '-f', 'mp4', source], COPY_TIMEOUT_SECONDS)
        if not audio:
            offset += video_lead(source)
        _encode(source, offset, end - start, title, audio, out, hardware, info)
    finally:
        _remove(playlist)
        _remove(source)


def _cut_fragments(work, segments, start, end, title, exact, audio, out, hardware, info):
    """A cut from a preview in fragmented MP4: from one MP4 of the segments, which ffmpeg can seek in."""
    source = out + '.src.mp4'
    try:
        _fragments_file(work, segments, source)
        offset = max(0.0, start - segments[0].start)
        if not exact:
            return _ffmpeg(['-ss', f'{offset:.3f}', '-i', source, '-t', f'{end - start + END_PAD_SECONDS:.3f}',
                            *_copy_args(title), out], COPY_TIMEOUT_SECONDS)
        if not audio:
            offset += video_lead(source)
        _encode(source, offset, end - start, title, audio, out, hardware, info)
    finally:
        _remove(source)


def _thumbnail(out: str, seconds: float, path: str) -> Optional[str]:
    try:
        _ffmpeg(['-ss', f'{min(1.0, seconds / 2):.3f}', '-i', out, '-frames:v', '1', '-vf', 'scale=640:-2',
                 '-q:v', '3', path], 60)
    except CutError as e:
        if str(e) == STOPPED:
            raise
        _remove(path)
        return None
    return path if os.path.exists(path) else None


def cut(source: str, out: str, start: float, end: float, title: str = 'Clip', exact: bool = False,
        audio: bool = False, hardware: bool = False, live: Optional[str] = None,
        thumbnail: Optional[str] = None) -> dict:
    """Cut start..end of source (or the live preview in work folder live) into out; the answer."""
    if start != start or end != end or start < 0:
        raise CutError('start must be zero or more seconds')
    if end - start < MIN_CLIP_SECONDS:
        raise CutError('The out point must be after the in point')
    if live:
        live = os.path.abspath(live)
    elif not os.path.isfile(source):
        raise CutError('The video to clip is not there')
    exact = exact or audio
    info = {'hardwareFallback': None}
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    try:
        if live:
            _cut_live(live, start, end, title, exact, audio, out, hardware, info)
        else:
            _cut_file(source, start, end, title, exact, audio, out, hardware, info)
        seconds = probe_seconds(out)
        if not seconds:
            raise CutError('The cut came out empty')
        thumb = None if audio or not thumbnail else _thumbnail(out, seconds, thumbnail)
        if _state['stopped']:
            raise CutError(STOPPED)
    except BaseException:
        _remove(out)
        _remove(thumbnail)
        raise
    return {'duration': round(seconds, 3), 'size': os.path.getsize(out), 'thumbnail': thumb,
            'hardwareFallback': info['hardwareFallback']}


def shrink(source: str, height: int, hardware: bool = False) -> dict:
    """Re-encode the MP4 source down to height when it is taller; the answer. A failure, or a copy
    that is no smaller, keeps the file."""
    if not os.path.isfile(source) or not source.lower().endswith('.mp4'):
        raise CutError('The video to shrink is not there or is not an MP4')
    if height < 2:
        raise CutError('height must be a number of pixels')
    now = probe_height(source)
    if not now or now <= height:
        return {'changed': False, 'height': now, 'size': os.path.getsize(source), 'hardwareFallback': None}
    out = source + '.shrink.mp4'
    info = {'hardwareFallback': None}
    try:
        _encode(source, 0, None, None, False, out, hardware, info, height)
        if not probe_seconds(out):
            raise CutError('The smaller copy came out empty')
        if _state['stopped']:
            raise CutError(STOPPED)
        if os.path.getsize(out) >= os.path.getsize(source):
            # An already well-compressed file can grow when re-encoded; keep the original then
            _remove(out)
            return {'changed': False, 'larger': True, 'height': now, 'size': os.path.getsize(source),
                    'hardwareFallback': info['hardwareFallback']}
        os.replace(out, source)
    except BaseException:
        _remove(out)
        raise
    return {'changed': True, 'height': probe_height(source), 'size': os.path.getsize(source),
            'hardwareFallback': info['hardwareFallback']}


def scale(source: str, out: str, height: int, init: Optional[str] = None) -> dict:
    """
    Re-encode the preview segment source down to height (never up) into out; the answer.
    A fragmented-MP4 segment is read after init. A failure leaves no out.
    """
    if not os.path.isfile(source) or (init is not None and not os.path.isfile(init)):
        raise CutError('The preview segment is not there')
    if height < 2:
        raise CutError('height must be a number of pixels')
    part = out + '.part'
    whole = None
    try:
        if init is not None:
            # A fragment is only readable after its init file: the two, end to end, are an MP4
            whole = out + '.src.mp4'
            with open(whole, 'wb') as joined:
                for piece in (init, source):
                    with open(piece, 'rb') as f:
                        shutil.copyfileobj(f, joined)
            source = whole
        # -copyts and no mux delay keep the source's timestamps; each segment starts on a keyframe,
        # so each encode stands alone. Speed over size: a player is waiting.
        _ffmpeg(['-i', source, '-map', '0:v?', '-map', '0:a?', '-vf', f"scale=-2:'min({height},ih)'",
                 '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
                 '-c:a', 'copy', '-copyts', '-muxdelay', '0', '-muxpreload', '0', '-f', 'mpegts', part],
                SCALE_TIMEOUT_SECONDS)
        if not os.path.exists(part) or os.path.getsize(part) == 0:
            raise CutError('The scaled segment came out empty')
        os.replace(part, out)
    except BaseException:
        _remove(part)
        raise
    finally:
        if whole:
            _remove(whole)
    return {'size': os.path.getsize(out)}


def audio(source: str, out: str) -> dict:
    """Make an MP3 of source's sound at out (192k, as MP3 downloads are); the answer. A failure keeps out as it was."""
    if not os.path.isfile(source):
        raise CutError('The video to turn into audio is not there')
    if not out.lower().endswith('.mp3'):
        raise CutError('The audio file must end in .mp3')
    part = out + '.part.mp3'
    try:
        _ffmpeg(['-i', source, '-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', part],
                ENCODE_TIMEOUT_SECONDS)
        seconds = probe_seconds(part)
        if not seconds:
            raise CutError('The audio came out empty')
        os.replace(part, out)
    except BaseException:
        _remove(part)
        raise
    return {'duration': seconds, 'size': os.path.getsize(out)}


LEVEL_FLOOR = -60
# Fine enough to draw as a waveform; an 8 hour stream is 144000 levels
LEVEL_STEP = 0.2
LEVEL_RATE = 8000
LEVELS_TIMEOUT_SECONDS = 2 * 3600
LEVEL_PREFIX = 'lavfi.astats.'


def has_sound(path: str) -> bool:
    try:
        result = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index',
                                 '-of', 'csv=p=0', path], capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired):
        return True
    return bool(result.stdout.strip())


def _level(text: str) -> int:
    try:
        value = float(text)
    except ValueError:
        value = float('-inf')
    return LEVEL_FLOOR if value != value else int(round(min(0.0, max(LEVEL_FLOOR, value))))


def _read_levels(source: str) -> tuple:
    """
    The left and right channels' RMS level each step of source's first sound
    track, read by ffmpeg: (left, right), right None when the sound is mono, and
    ([], None) when there is no sound. Past two channels only the first two count.
    """
    if not has_sound(source):
        return [], None
    handle, path = tempfile.mkstemp(prefix='levels-', suffix='.txt')
    os.close(handle)
    try:
        # 8 kHz is plenty for loudness; a frame of so many samples is one step
        # whatever the timestamps say, so the parts of a preview count on
        _ffmpeg(['-i', source, '-map', '0:a:0?', '-vn', '-af',
                 f'aresample={LEVEL_RATE},asetnsamples=n={int(LEVEL_RATE * LEVEL_STEP)}:p=0,'
                 'astats=metadata=1:reset=1:measure_perchannel=RMS_level:measure_overall=none,'
                 f'ametadata=mode=print:file={path}', '-f', 'null', '-'],
                LEVELS_TIMEOUT_SECONDS)
        with open(path) as f:
            lines = f.read().splitlines()
    finally:
        _remove(path)
    frames = []
    for line in lines:
        if line.startswith('frame:'):
            frames.append({})
        elif frames and line.startswith(LEVEL_PREFIX):
            key, _, value = line.partition('=')
            channel = key[len(LEVEL_PREFIX):].split('.', 1)[0]
            if channel in ('1', '2'):
                frames[-1][channel] = _level(value)
    left = [frame.get('1', LEVEL_FLOOR) for frame in frames]
    stereo = any('2' in frame for frame in frames)
    right = [frame.get('2', LEVEL_FLOOR) for frame in frames] if stereo else None
    return left, right


def levels(source: str, live: Optional[str] = None, start: float = 0.0) -> dict:
    """How loud each step of each channel is, from start (on the grid of steps) on; the answer."""
    index = max(0, int(start / LEVEL_STEP + 1e-6))
    start = round(index * LEVEL_STEP, 3)

    def answer(left, right=None, keep=slice(None)):
        return {'step': LEVEL_STEP, 'start': start, 'left': left[keep],
                'right': right[keep] if right is not None else None}

    if not live:
        if not os.path.isfile(source):
            raise CutError('The video to read the sound of is not there')
        start = 0
        return answer(*_read_levels(source))
    timeline = preview.read_timeline(live)
    segments = preview.segments_between(timeline, start, float('inf'))
    if not segments:
        return answer([])
    playlist = os.path.join(preview.preview_dir(live), f'levels-{os.getpid()}.m3u8')
    if any(segment.init for segment in segments):
        # Fragmented MP4: its sound, from one file whose timestamps run on across the parts
        playlist = os.path.join(preview.preview_dir(live), f'levels-{os.getpid()}.mp4')
    try:
        if playlist.endswith('.mp4'):
            _fragments_file(live, segments, playlist, sound_only=True)
        else:
            with open(playlist, 'w') as f:
                f.write(preview.playlist_text(segments, ended=True))
        left, right = _read_levels(playlist)
    finally:
        _remove(playlist)
    # Level i is at segments[0].start + i steps; give from start to the last whole step
    first = segments[0].start
    skip = max(0, int(round((start - first) / LEVEL_STEP)))
    whole = int((preview.timeline_seconds(timeline) - first) / LEVEL_STEP + 1e-6)
    return answer(left, right, slice(skip, whole))


def _stop(_signum, _frame):
    _state['stopped'] = True
    process = _state['process']
    if process is not None and process.poll() is None:
        try:
            process.kill()
        except OSError:
            pass


def _number(text: str) -> float:
    try:
        value = float(text)
    except ValueError:
        raise CutError('start and end must be numbers of seconds')
    if value != value or value in (float('inf'), float('-inf')):
        raise CutError('start and end must be numbers of seconds')
    return value


def run(argv) -> dict:
    if len(argv) == 4 and argv[1] == 'audio':
        return audio(argv[2], argv[3])
    if argv[1:2] == ['scale'] and (len(argv) == 5 or (len(argv) == 7 and argv[5] == '--init')):
        if not argv[4].isdigit():
            raise CutError(USAGE)
        return scale(argv[2], argv[3], int(argv[4]), init=argv[6] if len(argv) == 7 else None)
    if len(argv) >= 3 and argv[1] == 'levels':
        rest, options = list(argv[3:]), {}
        while rest:
            option = rest.pop(0)
            if option in ('--live', '--from') and rest:
                options[option[2:]] = rest.pop(0)
            else:
                raise CutError(USAGE)
        return levels(argv[2], live=options.get('live'), start=_number(options.get('from', '0')))
    if len(argv) >= 4 and argv[1] == 'shrink':
        if argv[4:] not in ([], ['--hardware']) or not argv[3].isdigit():
            raise CutError(USAGE)
        return shrink(argv[2], int(argv[3]), hardware=argv[4:] == ['--hardware'])
    if len(argv) < 6 or argv[1] != 'cut':
        raise CutError(USAGE)
    source, out, start, end = argv[2], argv[3], _number(argv[4]), _number(argv[5])
    options = {}
    rest = list(argv[6:])
    while rest:
        option = rest.pop(0)
        if option in ('--exact', '--audio', '--hardware'):
            options[option[2:]] = True
        elif option in ('--title', '--live', '--thumbnail') and rest:
            options[option[2:]] = rest.pop(0)
        else:
            raise CutError(USAGE)
    return cut(source, out, start, end, title=options.get('title', 'Clip'), exact='exact' in options,
               audio='audio' in options, hardware='hardware' in options, live=options.get('live'),
               thumbnail=options.get('thumbnail'))


def _line(value: dict):
    print(json.dumps(value), flush=True)


def main(argv) -> int:
    logging.basicConfig(stream=sys.stderr, level=logging.INFO)
    _state.update(process=None, stopped=False)
    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)
    try:
        result = run(argv)
    except CutError as e:
        _line({'error': str(e)})
        return 1
    except Exception as e:
        logger.exception('clipcut failed')
        _line({'error': f'{type(e).__name__}: {e}'})
        return 1
    _line(result)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
