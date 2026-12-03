"""Tributary's platform code as a command-line tool, for the Node server.

usage:
  cli.py platform <url>          which platform a link is on, and the cleaned link (no network)
  cli.py channel <url>           the channel a channel or video link belongs to
  cli.py list <url> <limit>      the channel's newest videos, newest first
  cli.py clips <url> <limit>     the channel's most viewed clips of the past week (Twitch, Kick)
  cli.py video <url>             one video's metadata and its channel
  cli.py live-status             which of the channels on stdin are live now
  cli.py tools                   the versions of the tools the helper runs (stdin {"hardware": bool})

live-status reads {"channels": [{"id", "platform", "url", "channel_id"}], "cookies"}
and prints {"live": {"<id>": LiveInfo or null}, "errors": {"<id>": "message"}}: a
channel whose check failed is in errors only, and never fails the others.

Each command prints one JSON document on stdout. Logs go to stderr. On failure
the exit status is not zero and stdout holds {"error": "..."}.

Standard input is optional JSON, an object (or a bare list, for `list`):
  known   video ids the caller already has, left out of `list` and `clips`
  cookies path of a Netscape cookies file for yt-dlp
"""
import importlib.metadata
import json
import logging
import os
import platform as platform_info
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import yt_dlp  # noqa: E402
from helper import hwencode  # noqa: E402
from helper.providers import registry, ytdlp  # noqa: E402
from helper.providers.base import ListError, LiveCheckError, public_url_error  # noqa: E402


class CliError(Exception):
    """A failure to report as JSON."""


def as_json(value):
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    raise TypeError(type(value))


def read_input() -> dict:
    """The JSON on stdin as an object; empty input is {}."""
    if sys.stdin is None or sys.stdin.isatty():
        return {}
    text = sys.stdin.read().strip()
    if not text:
        return {}
    try:
        data = json.loads(text)
    except ValueError as e:
        raise CliError(f'Standard input is not JSON: {e}')
    if isinstance(data, list):
        data = {'known': data}
    if not isinstance(data, dict):
        raise CliError('Standard input must be a JSON object or list')
    return data


def public_link(url: str) -> str:
    # Known sites skip the lookup: some home networks answer them with private addresses
    error = public_url_error(url, resolve=registry.provider_for_url(url) is registry.GENERIC)
    if error:
        raise CliError(error)
    return url


def platform(url):
    provider = registry.provider_for_url(public_link(url))
    cleaned = provider.clean_url(url)
    return {'platform': provider.name, 'url': cleaned, 'kind': provider.url_kind(cleaned)}


def channel(url, _options):
    info = registry.resolve_channel(public_link(url))
    if not info:
        raise CliError(f'Could not read a channel from {url}')
    return info


def _list_row(provider, url, options):
    """The channel row a provider lists from, its info, and the known ids."""
    url = provider.clean_url(url)
    info = registry.resolve_channel(url) or {}
    row = SimpleNamespace(url=info.get('url', url), channel_id=info.get('channel_id'),
                          name=info.get('name'), platform=provider.name)
    known = options.get('known') or []
    if not isinstance(known, list):
        raise CliError('known must be a list of video ids')
    return row, info, set(map(str, known))


def list_videos(url, options, limit):
    provider = registry.provider_for_url(public_link(url))
    if provider.name == 'youtube':
        raise CliError('YouTube is not listed by the helper')
    row, info, known = _list_row(provider, url, options)
    return {'channel': info, 'videos': provider.list_videos(row, limit, known)}


def list_clips(url, options, limit):
    provider = registry.provider_for_url(public_link(url))
    if not provider.lists_clips:
        raise CliError(f'{provider.label or provider.name} has no clips to list')
    row, info, known = _list_row(provider, url, options)
    return {'channel': info, 'videos': provider.list_clips(row, limit, known)}


def video(url, _options):
    provider = registry.provider_for_url(public_link(url))
    if provider.name == 'youtube':
        raise CliError('YouTube is not read by the helper')
    info = provider.video_info(provider.clean_url(url))
    if not info:
        raise CliError(f'Could not read a video from {url}')
    return info


MAX_SEARCH_QUERY = 200


def search(query, limit):
    """Every other site's channels for a name, searched at once; a site that fails is named in errors."""
    query = query.strip()
    if not query or len(query) > MAX_SEARCH_QUERY:
        raise CliError(f'query must be 1 to {MAX_SEARCH_QUERY} characters')
    providers = [p for p in registry.PROVIDERS if p.name != 'youtube']
    results, errors = {}, {}
    with ThreadPoolExecutor(len(providers)) as pool:
        futures = {p.name: pool.submit(p.search_channels, query, limit) for p in providers}
        for name, future in futures.items():
            try:
                results[name] = future.result()
            except Exception as e:
                logging.getLogger(__name__).warning(f'{name} channel search failed: {e}')
                errors[name] = str(e)
    return {'results': results, 'errors': errors}


LIVE_CHECK_WORKERS = 4


def live_status(options):
    channels = options.get('channels')
    if not isinstance(channels, list) or not all(isinstance(c, dict) for c in channels):
        raise CliError('live-status needs {"channels": [{"id", "platform", "url", "channel_id"}]} on stdin')
    live, errors = {}, {}

    def check(channel):
        key = str(channel.get('id'))
        provider = registry.provider_for_platform(channel.get('platform'))
        if not provider.records_live:
            live[key] = None
            return
        row = SimpleNamespace(url=channel.get('url'), channel_id=channel.get('channel_id'),
                              platform=provider.name, name=channel.get('name'))
        try:
            live[key] = provider.live_status(row)
        except LiveCheckError as e:
            errors[key] = str(e)
        except Exception as e:
            logging.getLogger(__name__).exception(f'live check of channel {key} failed')
            errors[key] = f'{type(e).__name__}: {e}'

    # A few at a time, so one slow site can't run the whole check past its time limit
    with ThreadPoolExecutor(max_workers=LIVE_CHECK_WORKERS) as pool:
        list(pool.map(check, channels))
    return {'live': live, 'errors': errors}


def _package(name):
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return None


def _command_version(command, word):
    """The given word of a command's first output line, or None when it doesn't run."""
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return None
    words = (result.stdout or '').split('\n', 1)[0].split()
    return words[word] if result.returncode == 0 and len(words) > word else None


def tools(options):
    """The tools the helper runs, with their versions (None when missing)."""
    rows = [
        ('yt-dlp (platform helper)', yt_dlp.version.__version__, 'Lists and downloads videos on the other platforms'),
        ('streamlink', _package('streamlink'), 'Records live streams'),
        ('curl_cffi', _package('curl_cffi'), "Reads Rumble, Twitch and Kick's sites as a browser does"),
        ('ffmpeg', _command_version(['ffmpeg', '-version'], 2), 'Joins and converts downloads and recordings'),
        ('Platform helper', f'Python {platform_info.python_version()}', 'Reads Rumble, Twitch, Kick, Odysee and BitChute'),
    ]
    result = [{'name': name, 'version': version, 'purpose': purpose,
               'problem': None if version else 'Not found'} for name, version, purpose in rows]
    result.append({**hwencode.describe(options.get('hardware') is True), 'purpose': 'Encodes exact clip cuts on the GPU'})
    return result


def run(argv) -> dict:
    command, args = (argv[1], argv[2:]) if len(argv) > 1 else (None, [])
    handlers = {'platform': (platform, 1), 'channel': (channel, 1), 'video': (video, 1), 'list': (list_videos, 2),
                'clips': (list_clips, 2), 'search': (search, 2),
                'live-status': (live_status, 0), 'tools': (tools, 0)}
    if command not in handlers or len(args) != handlers[command][1]:
        raise CliError('usage: cli.py platform|channel|video <url> | list|clips <url> <limit> | search <query> <limit> | live-status')
    handler = handlers[command][0]
    if command == 'platform':
        return handler(args[0])
    if command == 'search':
        if not args[1].isdigit() or not 1 <= int(args[1]) <= 50:
            raise CliError('limit must be a number from 1 to 50')
        return handler(args[0], int(args[1]))
    options = read_input()
    ytdlp.COOKIE_FILE = options.get('cookies') or None
    if command in ('live-status', 'tools'):
        return handler(options)
    if command in ('list', 'clips'):
        if not args[1].isdigit() or int(args[1]) < 1:
            raise CliError('limit must be a positive number')
        return handler(args[0], options, int(args[1]))
    return handler(args[0], options)


def main(argv) -> int:
    logging.basicConfig(stream=sys.stderr, level=logging.INFO)
    try:
        result = run(argv)
        output = json.dumps(result, default=as_json)
    except (CliError, ListError) as e:
        print(json.dumps({'error': str(e)}))
        return 1
    except Exception as e:
        logging.getLogger(__name__).exception('helper failed')
        print(json.dumps({'error': f'{type(e).__name__}: {e}'}))
        return 1
    print(output)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
