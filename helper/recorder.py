"""Live recording for the Node server: streamlink records a stream in numbered
parts, and ffmpeg joins them into one file.

usage:
  recorder.py record <work_dir> <url> <quality> [--preview]
      Record one part (partNNN, numbered after the last) of the live page at url,
      at the quality (a height such as 480, or '' / best) or the nearest below.
      Prints a JSON line every few seconds while streamlink runs:
        {"event": "progress", "part": "part001", "bytes": <size of all parts>}
      and a last line when it has exited:
        {"event": "exit", "code": <streamlink's>, "seconds": <part run time>,
         "bytes": N, "stopped": <true when SIGINT or SIGTERM asked>,
         "tail": [<streamlink's last log lines>]}
      With --preview a thread also builds a seekable HLS preview of the parts under
      <work_dir>/preview/ (see preview.py), and the exit line gains
      "preview": <seconds of preview, or null>; no flag, no such key. A preview that
      fails is logged to stderr and never changes the exit code.
      Twitch is asked for its HEVC and AV1 streams too (1440p comes only in
      those), signed in with the token in TRIBUTARY_TWITCH_AUTH when it is
      set: Twitch lists them only to a signed-in viewer. A token Twitch refuses
      ends the part at once ("authRefused": true on the exit line) and is not
      used again for the recording, whose next part records without it.
      YouTube at a quality above 1080p ('' included) is recorded by ytlive.py,
      which fetches the 1440p and 2160p formats YouTube's HLS lacks, with the
      yt-dlp options in TRIBUTARY_YTDLP_ARGS, and becomes streamlink itself
      when there are none. TRIBUTARY_YTLIVE=off records YouTube with
      streamlink alone.
      SIGINT or SIGTERM asks streamlink to close its file (killed after 10 s).
      Exits 0 once streamlink started; the caller decides whether a next part follows.
  recorder.py join <work_dir> <target> [--audio-only] [--metadata <json object>]
      Join the non-empty parts into target (MP4, or M4A for audio only) and print
      {"parts": n, "size": bytes, "duration": seconds}.

Logs go to stderr. On failure the exit status is 1 and stdout holds
{"error": "..."}. The work folder is never removed here: every part stays
until the caller deletes the folder.
"""
import glob
import json
import logging
import os
import re
import signal
import subprocess
import sys
import threading
import time
from typing import Optional

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import preview  # noqa: E402  (beside this file; helper/ is not a package when run as a script)

logger = logging.getLogger(__name__)

# Parts are numbered part001, part002, ... (recordings from before the
# third digit have part01, part02, ...)
PART_GLOBS = ('part[0-9][0-9]', 'part[0-9][0-9][0-9]')
PID_FILE = 'streamlink.pid'
LOG_FILE = 'streamlink.log'
# Streamlink options too private for its command line (Twitch's sign-in), and the
# marker left once Twitch refused that sign-in
CONFIG_FILE = 'streamlink.config'
AUTH_REFUSED_FILE = 'twitch-auth-refused'
TWITCH_AUTH_ENV = 'TRIBUTARY_TWITCH_AUTH'
# Twitch lists 1440p (Enhanced Broadcasting) only to a client that plays HEVC or AV1
TWITCH_CODECS = 'h264,h265,av1'
YTLIVE_SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'ytlive.py')
YTLIVE_ENV = 'TRIBUTARY_YTLIVE'
# YouTube's live HLS goes this high: above it ytlive.py records the adaptive formats
YOUTUBE_HLS_TOP = 1080
# How a refused Twitch sign-in shows in streamlink's log
AUTH_REFUSED = re.compile(r'unauthori[sz]ed|\b401\b|token is invalid|invalid oauth', re.IGNORECASE)
# A refused sign-in ends streamlink at once; a longer part had a working one
AUTH_REFUSED_SECONDS = 60

# How often a recording's size is reported
PROGRESS_SECONDS = 5
# How long streamlink gets to close its file when asked to stop
STOP_WAIT_SECONDS = 10
FFMPEG_TIMEOUT_SECONDS = 4 * 3600
# How many of streamlink's last lines a part's end is reported with
LOG_TAIL_LINES = 5

# Stream heights the platforms name their streams by (Twitch has 936p and
# 160p, YouTube 144p), and the frame rates they add to the name
STREAM_HEIGHTS = (2160, 1440, 1080, 936, 900, 720, 576, 540, 480, 432, 360, 288, 240, 160, 144)
STREAM_RATES = ('60', '50', '30', '')


class RecorderError(Exception):
    """A failure to report as JSON."""


def stream_choice(quality: str) -> str:
    """
    The streams streamlink tries, in order, for a channel's quality: each
    name at or below its height, highest first, then the best there is.
    Named streams rather than --stream-sorting-excludes, since plugins
    weigh frame rates differently (Twitch's 480p30 is above 480p, while
    YouTube's 1080p60 is in a group of its own).
    """
    if not quality or not quality.isdigit():
        return 'best'
    names = [f'{height}p{rate}' for height in STREAM_HEIGHTS if height <= int(quality) for rate in STREAM_RATES]
    return ','.join(names + ['best'])


def is_twitch(url: str) -> bool:
    return re.match(r'^https?://([a-z0-9-]+\.)*twitch\.tv/', url, re.IGNORECASE) is not None


def is_youtube(url: str) -> bool:
    return re.match(r'^https?://([a-z0-9-]+\.)*(youtube\.com|youtu\.be)/', url, re.IGNORECASE) is not None


def wants_ytlive(url: str, quality: str) -> bool:
    """Whether a YouTube stream at quality may be above what its HLS has."""
    if not is_youtube(url) or (os.environ.get(YTLIVE_ENV) or '').lower() in ('off', '0', 'false', 'no'):
        return False
    return not quality or not quality.isdigit() or int(quality) > YOUTUBE_HLS_TOP


def part_command(url: str, quality: str, output: str, config: Optional[str] = None) -> list:
    """The command that records one part: ytlive.py for YouTube above 1080p, else streamlink."""
    if wants_ytlive(url, quality):
        return [sys.executable, YTLIVE_SCRIPT, url, quality, output]
    return recorder_command(url, quality, output, config)


def recorder_command(url: str, quality: str, output: str, config: Optional[str] = None) -> list:
    """
    The streamlink command that records a live page to output, at the
    channel's quality or the nearest below it. Twitch's ads are always
    left out, and its HEVC and AV1 streams asked for. config is a streamlink
    config file to read options from (Twitch's sign-in).
    """
    # Rumble's HLS playlists (hls:// URLs) answer 403 to streamlink's browser-like
    # User-Agent and accept any plain one.
    agent = ['--http-header', 'User-Agent=Tributary'] if url.startswith('hls://') else []
    twitch = ['--twitch-supported-codecs', TWITCH_CODECS] if is_twitch(url) else []
    options = ['--config', config] if config else []
    return [
        sys.executable, '-m', 'streamlink', *options,
        '--loglevel', 'info', '--progress', 'no', '--force', '--output', output,
        '--retry-open', '3', '--stream-segment-attempts', '5', *agent, *twitch,
        url, stream_choice(quality),
    ]


def twitch_config(work: str, url: str) -> Optional[str]:
    """
    A streamlink config file signing in to Twitch with TRIBUTARY_TWITCH_AUTH
    (an OAuth token, readable by this user only), or None: not Twitch, no
    token, or Twitch refused it earlier in this recording.
    """
    token = (os.environ.get(TWITCH_AUTH_ENV) or '').strip()
    if token.lower().startswith('oauth '):
        token = token[6:].strip()
    path = os.path.join(work, CONFIG_FILE)
    if not token or not is_twitch(url) or os.path.exists(os.path.join(work, AUTH_REFUSED_FILE)) \
            or not re.fullmatch(r'[A-Za-z0-9]+', token):
        _remove_quietly(path)
        return None
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, 'w') as f:
        f.write(f'twitch-api-header=Authorization=OAuth {token}\n')
    return path


def _remove_quietly(path: str):
    try:
        os.remove(path)
    except OSError:
        pass


def _ffmpeg(args: list) -> Optional[str]:
    """Run ffmpeg; its error, or None when it worked."""
    try:
        result = subprocess.run(['ffmpeg', '-nostdin', '-y', '-loglevel', 'error', *args],
                                capture_output=True, text=True, timeout=FFMPEG_TIMEOUT_SECONDS)
    except (OSError, subprocess.TimeoutExpired) as e:
        return str(e)
    if result.returncode != 0:
        return (result.stderr or '').strip()[-500:] or f'ffmpeg exited with {result.returncode}'
    return None


def media_duration(path: str) -> Optional[int]:
    """A media file's length in whole seconds, or None when ffprobe can't tell."""
    try:
        result = subprocess.run(
            ['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
            capture_output=True, text=True, timeout=60)
        return round(float(result.stdout.strip()))
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return None


def video_codec(path: str) -> Optional[str]:
    """The codec of a media file's first video stream (h264, hevc, vp9, av1...), or None."""
    try:
        result = subprocess.run(
            ['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name',
             '-of', 'csv=p=0', path],
            capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return result.stdout.strip().splitlines()[0] if result.stdout.strip() else None


def video_tag(path: str) -> list:
    """
    ffmpeg's options to tag a file's video for MP4: HEVC as hvc1, which Apple
    devices and Plex need to play it (ffmpeg's default hev1 is refused there).
    """
    return ['-tag:v', 'hvc1'] if video_codec(path) == 'hevc' else []


def recorded_parts(work: str) -> list[str]:
    """The recording's parts in the work folder, in order."""
    parts = set()
    for pattern in PART_GLOBS:
        parts.update(glob.glob(os.path.join(work, pattern)))
    return sorted(parts, key=lambda part: int(part.rsplit('part', 1)[1]))


def next_part(work: str) -> str:
    """The path of the recording's next part, numbered after the last."""
    existing = recorded_parts(work)
    number = int(existing[-1].rsplit('part', 1)[1]) + 1 if existing else 1
    return os.path.join(work, f'part{number:03d}')


def join_parts(parts: list, target: str, work: str, audio_only: bool = False,
               metadata: Optional[dict] = None) -> Optional[str]:
    """
    Remux recorded parts into one file at target (MP4, or M4A for audio
    only); the problem, or None when it worked. Each part is remuxed on
    its own first, since parts can differ in container (a stream's
    format can change between parts), then the pieces are joined.
    """
    ext = 'm4a' if audio_only else 'mp4'
    streams = ['-vn'] if audio_only else []
    tags = []
    for key, value in (metadata or {}).items():
        if value:
            tags += ['-metadata', f'{key}={value}']
    joined = os.path.join(work, f'joined.{ext}')
    if len(parts) == 1:
        # One part goes straight to the episode: no piece in between, so the save needs half the free space
        tag = [] if audio_only else video_tag(parts[0])
        error = _ffmpeg(['-i', parts[0], *streams, '-c', 'copy', *tag, *tags, '-movflags', '+faststart', joined])
        if error or not os.path.exists(joined) or os.path.getsize(joined) == 0:
            return f'ffmpeg could not read the recorded part ({os.path.basename(parts[0])}): {error}; it is kept'
        os.makedirs(os.path.dirname(target), exist_ok=True)
        os.replace(joined, target)
        return None
    pieces = []
    unreadable = []
    for part in parts:
        piece = f'{part}.{ext}'
        error = _ffmpeg(['-i', part, *streams, '-c', 'copy', *([] if audio_only else video_tag(part)), piece])
        if error or not os.path.exists(piece) or os.path.getsize(piece) == 0:
            logger.warning(f'Could not read recording part {part}: {error}')
            unreadable.append(os.path.basename(part))
            continue
        pieces.append(piece)
    if unreadable:
        # A part with footage in it is never left out of the episode and
        # deleted with the work folder: the save fails and every part stays
        # on disk, to be repaired and joined by hand
        return (f'ffmpeg could not read {len(unreadable)} of {len(parts)} recorded parts '
                f'({", ".join(unreadable)}); every part is kept')

    listing = os.path.join(work, 'parts.txt')
    with open(listing, 'w') as f:
        for piece in pieces:
            quoted = os.path.abspath(piece).replace("'", "'\\''")
            f.write(f"file '{quoted}'\n")
    source = ['-f', 'concat', '-safe', '0', '-i', listing]
    tag = [] if audio_only else video_tag(pieces[0])
    error = _ffmpeg([*source, '-map', '0', '-c', 'copy', *tag, *tags, '-movflags', '+faststart', joined])
    if error:
        return error
    os.makedirs(os.path.dirname(target), exist_ok=True)
    os.replace(joined, target)
    return None


def _log_tail(path: str, lines: int = LOG_TAIL_LINES) -> list[str]:
    """The last lines streamlink wrote to its log, or none when it can't be read."""
    try:
        with open(path, 'rb') as f:
            f.seek(0, os.SEEK_END)
            f.seek(max(0, f.tell() - 8192))
            text = f.read().decode(errors='replace')
    except OSError:
        return []
    return [line.strip() for line in text.splitlines() if line.strip()][-lines:]


def _auth_refused(log_path: str, start: int) -> bool:
    """Whether streamlink's log, from start on (this part's run), says Twitch refused the sign-in."""
    try:
        with open(log_path, 'rb') as f:
            f.seek(start)
            text = f.read(65536).decode(errors='replace')
    except OSError:
        return False
    return AUTH_REFUSED.search(text) is not None


def _command_line(pid: int) -> str:
    """A process's command line, or '' when it can't be read."""
    try:
        with open(f'/proc/{pid}/cmdline', 'rb') as f:
            return f.read().replace(b'\0', b' ').decode(errors='replace')
    except OSError:
        pass
    try:
        result = subprocess.run(['ps', '-o', 'command=', '-p', str(pid)], capture_output=True, text=True, timeout=10)
        return result.stdout
    except (OSError, subprocess.TimeoutExpired):
        return ''


def _end_stray(work: str):
    """
    End a streamlink still writing to a recording's folder though no
    recorder watches it, as when the server was killed rather than stopped,
    so the recording isn't written twice. Only a process whose command line
    names the folder is touched.
    """
    try:
        with open(os.path.join(work, PID_FILE)) as f:
            pid = int(f.read().strip())
    except (OSError, ValueError):
        return
    # A new container reuses low pids: the number a killed run left can be this very recorder's
    if pid <= 0 or pid == os.getpid() or work not in _command_line(pid):
        return
    logger.info(f'Ending the streamlink a previous run left recording in {work}')
    try:
        os.kill(pid, signal.SIGINT)
        deadline = time.monotonic() + STOP_WAIT_SECONDS
        while time.monotonic() < deadline:
            time.sleep(0.25)
            os.kill(pid, 0)
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    except OSError as e:
        logger.warning(f'Could not end streamlink {pid}: {e}')


def _interrupt(process, wait: bool = True):
    """Ask streamlink to close its file and exit, as Ctrl-C would."""
    if process.poll() is not None:
        return
    try:
        process.send_signal(signal.SIGINT)
    except OSError:
        return
    if wait:
        try:
            process.wait(STOP_WAIT_SECONDS)
        except subprocess.TimeoutExpired:
            process.kill()


def _recorded_bytes(work: str) -> int:
    total = 0
    for part in recorded_parts(work):
        try:
            total += os.path.getsize(part)
        except OSError:
            pass
    return total


def _line(value: dict):
    print(json.dumps(value), flush=True)


def _build_preview(work: str, earlier: list, part: str, process):
    """The preview thread: the parts already closed, then this one as it grows."""
    try:
        preview.build_closed_parts(work, earlier)
        preview.build_part(work, part, is_open=lambda: process.poll() is None)
    except Exception:
        logger.exception('building the preview failed')


def record(work: str, url: str, quality: str, with_preview: bool = False) -> dict:
    """Record one part; the exit line."""
    # Absolute, so the stray check finds it in streamlink's command line
    work = os.path.abspath(work)
    os.makedirs(work, exist_ok=True)
    _end_stray(work)
    earlier = recorded_parts(work)
    part = next_part(work)
    state = {'process': None, 'stop': None}

    def ask_stop(_signum, _frame):
        if state['stop'] is None:
            state['stop'] = time.monotonic()
        if state['process'] is not None:
            _interrupt(state['process'], wait=False)

    signal.signal(signal.SIGINT, ask_stop)
    signal.signal(signal.SIGTERM, ask_stop)
    log_path = os.path.join(work, LOG_FILE)
    config = twitch_config(work, url)
    log_start = os.path.getsize(log_path) if os.path.exists(log_path) else 0
    with open(log_path, 'ab') as log:
        try:
            process = subprocess.Popen(
                part_command(url, quality, part, config), stdin=subprocess.DEVNULL,
                stdout=log, stderr=subprocess.STDOUT,
                # Its own session: a signal meant for the server doesn't cut it off mid-write
                start_new_session=True)
        except OSError as e:
            raise RecorderError(f'Could not start streamlink: {e}')
    state['process'] = process
    started = time.monotonic()
    with open(os.path.join(work, PID_FILE), 'w') as f:
        f.write(str(process.pid))
    if state['stop'] is not None:
        # The signal came before streamlink was there to pass it on to
        _interrupt(process, wait=False)
    builder = None
    if with_preview:
        builder = threading.Thread(target=_build_preview, args=(work, earlier, part, process),
                                   daemon=True, name='preview')
        builder.start()
    while True:
        try:
            process.wait(PROGRESS_SECONDS)
            break
        except subprocess.TimeoutExpired:
            if state['stop'] is not None and time.monotonic() - state['stop'] > STOP_WAIT_SECONDS:
                process.kill()
            _line({'event': 'progress', 'part': os.path.basename(part), 'bytes': _recorded_bytes(work)})
    seconds = round(time.monotonic() - started)
    end = {'event': 'exit', 'code': process.returncode, 'seconds': seconds,
           'bytes': _recorded_bytes(work), 'stopped': state['stop'] is not None, 'tail': _log_tail(log_path)}
    if config:
        _remove_quietly(config)
        if process.returncode != 0 and seconds < AUTH_REFUSED_SECONDS and _auth_refused(log_path, log_start):
            # The next part records without the sign-in, at the quality Twitch gives anyone
            logger.warning('Twitch refused the sign-in token; recording without it')
            with open(os.path.join(work, AUTH_REFUSED_FILE), 'w'):
                pass
            end['authRefused'] = True
    if builder is not None:
        builder.join(preview.FINISH_WAIT_SECONDS + 5)
        if builder.is_alive():
            # Its ffmpeg would go on writing under the next run's feet
            preview.kill_running()
            builder.join(5)
        end['preview'] = round(preview.timeline_seconds(preview.read_timeline(work)), 3) or None
    return end


# A capture from the start may end a little before the recording does and still be the whole stream
PREFER_SLACK_SECONDS = 30


def part_shifts(parts: list, lengths: list, stream_start: float) -> list:
    """
    For each part, [where it starts on the preview (the parts end to end),
    how far later it starts in the stream]. Gaps between parts (a restart)
    make the later ones start later still. A part's last write is its end.
    """
    shifts = []
    on_preview = 0
    for part, length in zip(parts, lengths):
        in_stream = os.path.getmtime(part) - length - stream_start
        shifts.append([on_preview, max(0, round(in_stream - on_preview))])
        on_preview += length
    return shifts


def join(work: str, target: str, audio_only: bool = False, metadata: Optional[dict] = None,
         prefer: Optional[str] = None, prefer_start: Optional[float] = None) -> dict:
    """
    Join the non-empty parts into target; what was saved. With prefer (a
    capture of the stream from its start), that file becomes target instead
    when it is readable and reaches as far as the parts do: from prefer_start
    (the stream's start, Unix time) to the last part's last write, or without
    it, as long as the parts. Then offset is how much longer it is at the front.
    """
    work = os.path.abspath(work)
    # A streamlink a killed server left writing here would be joined mid-write
    _end_stray(work)
    parts = [part for part in recorded_parts(work) if os.path.getsize(part) > 0]
    choice = {}
    if prefer:
        lengths = [media_duration(part) or 0 for part in parts]
        recorded = sum(lengths)
        captured = media_duration(prefer) if os.path.isfile(prefer) else None
        # A capture still catching up when it was stopped holds the start but not the end
        needed = recorded
        if prefer_start is not None and parts:
            needed = max(recorded, max(os.path.getmtime(part) for part in parts) - prefer_start)
        choice = {'source': 'parts', 'preferReadable': captured is not None}
        if captured is not None and captured >= needed - PREFER_SLACK_SECONDS:
            error = join_parts([prefer], target, work, audio_only=audio_only, metadata=metadata)
            if not error:
                saved = {'parts': len(parts), 'size': os.path.getsize(target), 'duration': media_duration(target),
                         'source': 'from-start', 'offset': max(0, captured - recorded)}
                if prefer_start is not None:
                    saved['shifts'] = part_shifts(parts, lengths, prefer_start)
                return saved
            logger.warning(f'Could not save the capture from the start, saving the recording: {error}')
            choice['preferReadable'] = False
    if not parts:
        raise RecorderError('Nothing was recorded')
    error = join_parts(parts, target, work, audio_only=audio_only, metadata=metadata)
    if error:
        raise RecorderError(error)
    return {'parts': len(parts), 'size': os.path.getsize(target), 'duration': media_duration(target), **choice}


USAGE = 'usage: recorder.py record <work_dir> <url> <quality> [--preview] | join <work_dir> <target> [--audio-only] [--metadata <json>] [--prefer <file> [--prefer-start <unix time>]]'


def run(argv) -> dict:
    command, args = (argv[1], argv[2:]) if len(argv) > 1 else (None, [])
    if command == 'record' and (len(args) == 3 or (len(args) == 4 and args[3] == '--preview')):
        return record(*args[:3], with_preview=len(args) == 4)
    if command != 'join' or len(args) < 2:
        raise RecorderError(USAGE)
    work, target, rest = args[0], args[1], args[2:]
    audio_only, metadata, prefer, prefer_start = False, None, None, None
    while rest:
        option = rest.pop(0)
        if option == '--audio-only':
            audio_only = True
        elif option == '--metadata' and rest:
            try:
                metadata = json.loads(rest.pop(0))
            except ValueError as e:
                raise RecorderError(f'--metadata is not JSON: {e}')
            if not isinstance(metadata, dict):
                raise RecorderError('--metadata must be a JSON object')
        elif option == '--prefer' and rest:
            prefer = rest.pop(0)
        elif option == '--prefer-start' and rest:
            try:
                prefer_start = float(rest.pop(0))
            except ValueError:
                raise RecorderError(USAGE)
        else:
            raise RecorderError(USAGE)
    return join(work, target, audio_only, metadata, prefer, prefer_start)


def main(argv) -> int:
    logging.basicConfig(stream=sys.stderr, level=logging.INFO)
    try:
        result = run(argv)
    except RecorderError as e:
        _line({'error': str(e)})
        return 1
    except Exception as e:
        logger.exception('recorder failed')
        _line({'error': f'{type(e).__name__}: {e}'})
        return 1
    _line(result)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
