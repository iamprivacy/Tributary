"""YouTube live above 1080p, for recorder.py: records a live stream's tallest
video from now on into one growing Matroska file, as streamlink would.

usage:
  ytlive.py <url> <quality> <output>
      quality is a height such as 1440, or '' for the tallest there is.

YouTube's live HLS stops at 1080p H.264; its 1440p and 2160p (VP9, sometimes
AV1) exist only as adaptive formats fetched a segment at a time (&sq=N on the
format's URL), which yt-dlp lists with --live-from-start. yt-dlp is asked for
the formats only (yt-dlp -J, the YouTube binary with its JavaScript runtime);
the segments are fetched here, from the live edge (the X-Head-Seqnum header)
on, video and sound side by side, and an ffmpeg joins the two into Matroska
without re-encoding. The URLs are looked up again when they run out (403) and
every few hours. The stream's end (yt-dlp says it is no longer live, or can no
longer look it up) ends the run with 0; a format that is no longer listed while
the stream is live ends it with 1, so the next part chooses again.

When yt-dlp lists nothing above 1080p (or within quality), or cannot be read,
this process becomes streamlink with recorder.py's command (os.execv), which
records YouTube's HLS as before.

Each segment is a file of its own (its own WebM or MP4 header); before they
are joined into one stream, a WebM segment after the first keeps only its
clusters, and an MP4 one only its fragments (moof, mdat).

SIGINT or SIGTERM ends the fetching; ffmpeg then closes the file. Exit 130
then, as streamlink does. Logs go to stdout and stderr (recorder.py's
streamlink.log). Imports nothing from the helper package.
"""
import json
import logging
import os
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Callable, Optional

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

logger = logging.getLogger('ytlive')

# Above this, YouTube's live HLS has nothing: below it, streamlink records as before
HLS_TOP = 1080
LOOKUP_TIMEOUT_SECONDS = 180
# The URLs are signed for about six hours: looked up again well before
REFRESH_SECONDS = 4 * 3600
HTTP_TIMEOUT_SECONDS = 30
# How long to wait for the next segment before asking again
WAIT_SECONDS = 1.0
# No new segment for this long: ask yt-dlp whether the stream is still live
STALL_SECONDS = 60
# Tries of a segment that keeps failing (not one still to come) before skipping it
SEGMENT_ATTEMPTS = 10
# Lookups in a row that fail (the page gone, private) before the stream counts as ended
STALL_LOOKUPS = 5
# Looked up again at most this often, however many streams ask
LOOKUP_GAP_SECONDS = 5
# The video codecs taken, best first at one height: VP9 plays in every browser
# that plays more than H.264, and is cheaper than AV1 to scale down
VIDEO_CODECS = ('vp09', 'vp9', 'av01', 'avc1')
STOPPED_CODE = 130
FALLBACK_CODE = 3
USER_AGENT = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
              '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')

EBML_ID = b'\x1a\x45\xdf\xa3'
SEGMENT_ID = b'\x18\x53\x80\x67'
CLUSTER_ID = b'\x1f\x43\xb6\x75'
# Elements that point at byte positions in a file of their own: wrong in the joined stream
SEEKHEAD_ID = b'\x11\x4d\x9b\x74'
CUES_ID = b'\x1c\x53\xbb\x6b'
UNKNOWN_SIZE = b'\x01\xff\xff\xff\xff\xff\xff\xff'
MP4_KEEP = (b'moof', b'mdat')


ARGS_ENV = 'TRIBUTARY_YTDLP_ARGS'


class LiveError(Exception):
    """The stream could not be recorded this way."""


# ==================== The network ====================

def ytdlp_args() -> list:
    """
    The server's yt-dlp options (IP family, proxy, cache folder), as a JSON
    list in TRIBUTARY_YTDLP_ARGS: in the environment, since a proxy's address
    can hold a password and a process list shows arguments.
    """
    try:
        value = json.loads(os.environ.get(ARGS_ENV) or '[]')
    except ValueError:
        return []
    return [str(item) for item in value] if isinstance(value, list) else []


def ytdlp_env() -> dict:
    """
    The environment for the YouTube yt-dlp: the server's, without the
    helper's own packages (TRIBUTARY_HELPER_PYTHONPATH, put first on
    PYTHONPATH for the helper), which are kept apart from it.
    """
    env = dict(os.environ)
    own = [path for path in (env.get('TRIBUTARY_HELPER_PYTHONPATH') or '').split(os.pathsep) if path]
    if own and env.get('PYTHONPATH'):
        rest = [path for path in env['PYTHONPATH'].split(os.pathsep) if path and path not in own]
        if rest:
            env['PYTHONPATH'] = os.pathsep.join(rest)
        else:
            del env['PYTHONPATH']
    return env


def network(args: list) -> tuple[Optional[int], Optional[str]]:
    """(the address family yt-dlp was held to, its proxy) from its options."""
    family = None
    proxy = None
    for position, arg in enumerate(args):
        if arg in ('-4', '--force-ipv4'):
            family = socket.AF_INET
        elif arg in ('-6', '--force-ipv6'):
            family = socket.AF_INET6
        elif arg == '--proxy' and position + 1 < len(args):
            proxy = args[position + 1].strip() or None
    return family, proxy


def use_network(family: Optional[int], proxy: Optional[str]):
    """
    Fetch the segments as yt-dlp looked them up: YouTube signs a format's URL
    for the address that asked, so the same family and proxy. Raises
    LiveError for a proxy urllib can't use (SOCKS).
    """
    handlers = []
    if proxy:
        scheme = urllib.parse.urlsplit(proxy).scheme.lower()
        if scheme not in ('http', 'https'):
            raise LiveError(f'a {scheme or "schemeless"} proxy is not one the segment fetcher can use')
        handlers.append(urllib.request.ProxyHandler({'http': proxy, 'https': proxy}))
    urllib.request.install_opener(urllib.request.build_opener(*handlers))
    if family is not None:
        resolve = socket.getaddrinfo

        def held(host, port, *rest, **named):
            named.pop('family', None)
            return resolve(host, port, family, *rest[1:], **named)
        socket.getaddrinfo = held


# ==================== The formats ====================

def lookup(url: str) -> dict:
    """yt-dlp's answer for the live page, with its from-start (adaptive) formats."""
    command = [os.environ.get('TRIBUTARY_YTDLP') or 'yt-dlp', '-J', '--live-from-start', '--no-playlist',
               '--no-warnings', '--ignore-config', *ytdlp_args()]
    clients = os.environ.get('TRIBUTARY_YTLIVE_CLIENTS')
    if clients:
        command += ['--extractor-args', f'youtube:player_client={clients}']
    try:
        done = subprocess.run([*command, url], capture_output=True, text=True, timeout=LOOKUP_TIMEOUT_SECONDS,
                              stdin=subprocess.DEVNULL, env=ytdlp_env())
    except (OSError, subprocess.TimeoutExpired) as e:
        raise LiveError(f'yt-dlp could not be run: {e}')
    if done.returncode != 0:
        raise LiveError(f'yt-dlp: {(done.stderr or "").strip()[-300:]}')
    try:
        return json.loads(done.stdout)
    except ValueError:
        raise LiveError('yt-dlp answered with something other than JSON')


def _codec_rank(codec: Optional[str]) -> int:
    codec = (codec or '').lower()
    for rank, prefix in enumerate(VIDEO_CODECS):
        if codec.startswith(prefix):
            return len(VIDEO_CODECS) - rank
    return 0


def _adaptive(format_: dict) -> bool:
    return bool(format_.get('url')) and format_.get('protocol') in ('http_dash_segments_generator', 'http_dash_segments')


def choose(info: dict, quality: str) -> Optional[tuple[dict, dict]]:
    """
    The (video, sound) formats to record: the tallest video within quality
    (then the highest frame rate, then VP9 over AV1 over H.264), and the best
    AAC sound (MP4 holds it everywhere), else the best sound there is. None
    when the tallest is no taller than YouTube's HLS, which streamlink records.
    """
    formats = [f for f in info.get('formats') or [] if _adaptive(f)]
    cap = int(quality) if quality and quality.isdigit() else None
    videos = [f for f in formats if f.get('vcodec') not in (None, 'none') and f.get('height')
              and (cap is None or f['height'] <= cap)]
    sounds = [f for f in formats if f.get('vcodec') in (None, 'none') and f.get('acodec') not in (None, 'none')]
    if not videos or not sounds:
        return None
    video = max(videos, key=lambda f: (f['height'], f.get('fps') or 0, _codec_rank(f.get('vcodec')),
                                       f.get('tbr') or 0))
    if video['height'] <= HLS_TOP:
        return None
    sound = max(sounds, key=lambda f: ((f.get('acodec') or '').startswith('mp4a'), f.get('abr') or f.get('tbr') or 0))
    return video, sound


# ==================== Segments ====================

def _vint(data: bytes, pos: int, keep_marker: bool) -> tuple[int, int]:
    """An EBML variable-length number at pos: (value, its length in bytes)."""
    first = data[pos]
    length = 1
    mask = 0x80
    while length <= 8 and not first & mask:
        mask >>= 1
        length += 1
    if length > 8 or pos + length > len(data):
        raise ValueError('not an EBML number')
    value = first if keep_marker else first & (mask - 1)
    for byte in data[pos + 1:pos + length]:
        value = (value << 8) | byte
    return value, length


def _ebml_elements(data: bytes, pos: int, end: int):
    """(id bytes, start, data start, end or None for an unknown size) of each element from pos to end."""
    while pos < end:
        _id, id_length = _vint(data, pos, keep_marker=True)
        size, size_length = _vint(data, pos + id_length, keep_marker=False)
        start = pos + id_length + size_length
        unknown = size == (1 << (7 * size_length)) - 1
        element_end = None if unknown else start + size
        yield data[pos:pos + id_length], pos, start, element_end
        if element_end is None:
            return
        pos = element_end


def webm_body(data: bytes, first: bool) -> bytes:
    """
    One WebM segment, ready to append: the first keeps its header with the
    Segment's size made unknown (more clusters follow) and without the
    elements that point at byte positions; a later one keeps only its clusters.
    """
    out = bytearray()
    for element, start, body, end in _ebml_elements(data, 0, len(data)):
        if element == EBML_ID:
            if first:
                out += data[start:end]
            continue
        if element == CLUSTER_ID:
            # A segment that is clusters only (no header of its own)
            out += data[start:] if end is None else data[start:end]
            if end is None:
                break
            continue
        if element != SEGMENT_ID:
            continue
        if first:
            out += SEGMENT_ID + UNKNOWN_SIZE
        for child, child_start, _child_body, child_end in _ebml_elements(data, body, end or len(data)):
            if child_end is None:
                # A child of unknown size runs to the end
                if first or child == CLUSTER_ID:
                    out += data[child_start:]
                break
            if child == CLUSTER_ID or (first and child not in (SEEKHEAD_ID, CUES_ID)):
                out += data[child_start:child_end]
    return bytes(out)


def mp4_body(data: bytes, first: bool) -> bytes:
    """One MP4 segment, ready to append: the first whole, a later one only its fragments (moof, mdat)."""
    if first:
        return data
    out = bytearray()
    pos = 0
    while pos + 8 <= len(data):
        size = int.from_bytes(data[pos:pos + 4], 'big')
        kind = data[pos + 4:pos + 8]
        header = 8
        if size == 1 and pos + 16 <= len(data):
            size = int.from_bytes(data[pos + 8:pos + 16], 'big')
            header = 16
        elif size == 0:
            size = len(data) - pos
        if size < header:
            break
        if kind in MP4_KEEP:
            out += data[pos:pos + size]
        pos += size
    return bytes(out)


def segment_body(data: bytes, first: bool) -> bytes:
    """One segment, ready to append (raises ValueError when it can't be read)."""
    if data[:4] in (EBML_ID, SEGMENT_ID, CLUSTER_ID):
        return webm_body(data, first)
    return mp4_body(data, first)


# ==================== Fetching ====================

class Gone(Exception):
    """The format's URL no longer works (signed URL expired): look it up again."""


def _open(url: str, method: str = 'GET', headers: Optional[dict] = None):
    """The format's headers (yt-dlp's http_headers: the client's User-Agent, which the URL was signed for)."""
    request = urllib.request.Request(url, method=method, headers=headers or {'User-Agent': USER_AGENT})
    return urllib.request.urlopen(request, timeout=HTTP_TIMEOUT_SECONDS)


def head_seq(base_url: str, headers: Optional[dict] = None) -> Optional[int]:
    """The newest segment's number (X-Head-Seqnum), or None. Some clients answer 500 with the header still there."""
    try:
        with _open(base_url, 'HEAD', headers) as response:
            value = response.headers.get('X-Head-Seqnum')
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise Gone(f'HTTP {e.code}')
        value = e.headers.get('X-Head-Seqnum') if e.headers else None
    except (urllib.error.URLError, OSError):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def fetch_segment(base_url: str, number: int, headers: Optional[dict] = None) -> Optional[bytes]:
    """Segment number of the format, or None when it is not there yet."""
    separator = '&' if '?' in base_url else '?'
    try:
        with _open(f'{base_url}{separator}sq={number}', 'GET', headers) as response:
            data = response.read()
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise Gone(f'HTTP {e.code}')
        return None
    except (urllib.error.URLError, OSError):
        return None
    return data or None


class Recorder:
    """Fetches the two formats from the live edge into ffmpeg, which writes the output."""

    def __init__(self, url: str, quality: str, output: str, info: dict, formats: tuple[dict, dict],
                 lookup_fn: Callable[[str], dict] = lookup, now: Callable[[], float] = time.monotonic):
        self.url = url
        self.quality = quality
        self.output = output
        self.lookup = lookup_fn
        self.now = now
        self.video, self.sound = formats
        self.bases = {'video': self.video['url'], 'sound': self.sound['url']}
        self.looked_up = now()
        self.lock = threading.Lock()
        self.stop = threading.Event()
        self.ended = threading.Event()
        self.failure: Optional[str] = None
        self.last_new = now()
        self.failed_lookups = 0
        self.live = bool(info.get('is_live', True))
        self.process: Optional[subprocess.Popen] = None

    def base(self, kind: str) -> tuple[str, Optional[dict]]:
        """kind's URL and headers, as last looked up."""
        with self.lock:
            format_ = self.video if kind == 'video' else self.sound
            return self.bases[kind], format_.get('http_headers')

    def refresh(self, reason: str):
        """Look the formats up again: new signed URLs, and whether the stream is still live."""
        with self.lock:
            if self.now() - self.looked_up < LOOKUP_GAP_SECONDS:
                return
            print(f'[ytlive][info] Looking up the formats again ({reason})', flush=True)
            try:
                info = self.lookup(self.url)
            except LiveError as e:
                print(f'[ytlive][warning] {e}', flush=True)
                self.looked_up = self.now()
                # Whatever asked: a 403's lookup resets the gap, so a stall's own lookup may never run
                self.failed_lookups += 1
                if self.failed_lookups >= STALL_LOOKUPS:
                    print('[ytlive][info] The stream can no longer be looked up: taking it as ended', flush=True)
                    self.ended.set()
                return
            self.looked_up = self.now()
            self.failed_lookups = 0
            self.live = bool(info.get('is_live'))
            by_id = {f.get('format_id'): f for f in info.get('formats') or [] if _adaptive(f)}
            for kind, current in (('video', self.video), ('sound', self.sound)):
                fresh = by_id.get(current.get('format_id'))
                if fresh:
                    self.bases[kind] = fresh['url']
                    if fresh.get('http_headers'):
                        current['http_headers'] = fresh['http_headers']
                elif self.live:
                    # The stream's formats changed (a lower height, say): this part ends, the next one chooses again
                    self.failure = f'{kind}: format {current.get("format_id")} is no longer listed'
                    self.ended.set()
            if not self.live:
                print('[ytlive][info] The stream is no longer live', flush=True)
                self.ended.set()

    def start_number(self) -> int:
        """The segment to start at: the newest one there is."""
        for _ in range(SEGMENT_ATTEMPTS):
            try:
                number = head_seq(*self.base('video'))
            except Gone as e:
                self.refresh(str(e))
                continue
            if number is not None:
                return number
            time.sleep(WAIT_SECONDS)
        raise LiveError('YouTube did not say which segment is the newest (X-Head-Seqnum)')

    def pump(self, kind: str, number: int, sink):
        """Fetch kind's segments from number on into sink until a stop, the stream's end or a failure."""
        first = True
        failures = 0
        try:
            while not self.stop.is_set():
                if self.now() - self.looked_up > REFRESH_SECONDS:
                    self.refresh('the URLs are getting old')
                try:
                    base, headers = self.base(kind)
                    data = fetch_segment(base, number, headers)
                except Gone as e:
                    self.refresh(str(e))
                    failures += 1
                    data = None
                if data:
                    try:
                        body = segment_body(data, first)
                    except (ValueError, IndexError) as e:
                        print(f'[ytlive][warning] Skipping {kind} segment {number}, which could not be read: {e}',
                              flush=True)
                        body = b''
                    if body:
                        sink.write(body)
                        sink.flush()
                        first = False
                    number += 1
                    failures = 0
                    with self.lock:
                        self.last_new = self.now()
                    continue
                if self.ended.is_set():
                    return
                try:
                    head = head_seq(*self.base(kind))
                except Gone as e:
                    self.refresh(str(e))
                    head = None
                if head is not None and head >= number:
                    # It should be there: a failure, not a wait
                    failures += 1
                    if failures >= SEGMENT_ATTEMPTS:
                        # Gone from YouTube's window: skip it rather than stop
                        print(f'[ytlive][warning] Skipping {kind} segment {number}', flush=True)
                        number += 1
                        failures = 0
                elif self.now() - self.last_new > STALL_SECONDS:
                    self.refresh('stalled')
                    with self.lock:
                        self.last_new = self.now()
                    if self.ended.is_set():
                        return
                time.sleep(WAIT_SECONDS)
        except (BrokenPipeError, ValueError, OSError) as e:
            # ffmpeg went away: its exit says why
            if not self.stop.is_set():
                self.failure = f'{kind}: {e}'
        finally:
            self.ended.set()
            try:
                sink.close()
            except OSError:
                pass

    def mux_command(self, video_fd: int, sound_fd: int) -> list:
        # Into the file itself: once the stream ends, ffmpeg goes back to write its length
        return [
            'ffmpeg', '-nostdin', '-loglevel', 'error', '-y',
            '-i', f'pipe:{video_fd}', '-i', f'pipe:{sound_fd}',
            '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-f', 'matroska', self.output,
        ]

    def run(self) -> int:
        number = self.start_number()
        print(f'[ytlive][info] Recording {self.video.get("format_id")} ({self.video.get("height")}p '
              f'{self.video.get("vcodec")}) and {self.sound.get("format_id")} ({self.sound.get("acodec")}) '
              f'from segment {number}', flush=True)
        video_read, video_write = os.pipe()
        sound_read, sound_write = os.pipe()
        try:
            process = subprocess.Popen(self.mux_command(video_read, sound_read), stdin=subprocess.DEVNULL,
                                       pass_fds=(video_read, sound_read))
        except OSError as e:
            os.close(video_write)
            os.close(sound_write)
            raise LiveError(f'ffmpeg could not be run: {e}')
        finally:
            os.close(video_read)
            os.close(sound_read)
        self.process = process
        if self.stopped:
            self._interrupt_mux()
        pumps = [
            threading.Thread(target=self.pump, args=('video', number, os.fdopen(video_write, 'wb')), daemon=True),
            threading.Thread(target=self.pump, args=('sound', number, os.fdopen(sound_write, 'wb')), daemon=True),
        ]
        for pump in pumps:
            pump.start()
        code = process.wait()
        self.stop.set()
        for pump in pumps:
            pump.join(HTTP_TIMEOUT_SECONDS + 5)
        if self.stopped:
            return STOPPED_CODE
        if code != 0:
            print(f'[ytlive][error] ffmpeg exited with {code}', flush=True)
            return 1
        if self.failure:
            print(f'[ytlive][error] {self.failure}', flush=True)
            return 1
        print('[ytlive][info] Stream ended', flush=True)
        return 0

    stopped = False

    def ask_stop(self, *_):
        """Stop fetching, and have ffmpeg close the file now rather than after a fetch in progress."""
        self.stopped = True
        self.stop.set()
        self._interrupt_mux()

    def _interrupt_mux(self):
        if self.process is not None and self.process.poll() is None:
            try:
                self.process.send_signal(signal.SIGINT)
            except OSError:
                pass


def become_streamlink(url: str, quality: str, output: str, why: str):
    """Record YouTube's HLS with streamlink instead, in this very process."""
    import recorder  # beside this file
    print(f'[ytlive][info] {why}: recording YouTube\'s HLS with streamlink', flush=True)
    command = recorder.recorder_command(url, quality, output)
    os.execv(command[0], command)


def main(argv: list) -> int:
    if len(argv) != 4:
        print('usage: ytlive.py <url> <quality> <output>', file=sys.stderr)
        return 2
    url, quality, output = argv[1:]
    try:
        use_network(*network(ytdlp_args()))
        info = lookup(url)
    except LiveError as e:
        become_streamlink(url, quality, output, f'No adaptive formats ({e})')
        return FALLBACK_CODE
    formats = choose(info, quality)
    if formats is None:
        become_streamlink(url, quality, output, 'Nothing above 1080p')
        return FALLBACK_CODE
    recorder_ = Recorder(url, quality, output, info, formats)
    signal.signal(signal.SIGINT, recorder_.ask_stop)
    signal.signal(signal.SIGTERM, recorder_.ask_stop)
    try:
        return recorder_.run()
    except LiveError as e:
        print(f'[ytlive][error] {e}', flush=True)
        return 1


if __name__ == '__main__':
    logging.basicConfig(level=logging.INFO, stream=sys.stderr)
    sys.exit(main(sys.argv))
