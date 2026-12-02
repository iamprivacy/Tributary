"""extract(): a lookup that outlives its timeout must not keep the process alive.

The helper is a one-shot command; Node waits for it to exit. Offline."""
import threading
import time

from helper.providers import ytdlp


class SlowDL:
    """Stands in for yt-dlp: the lookup takes far longer than the timeout."""

    def __init__(self, opts):
        self.opts = opts

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def extract_info(self, url, download=False):
        time.sleep(2)
        return {'id': 'late'}


class FailingDL(SlowDL):
    def extract_info(self, url, download=False):
        raise RuntimeError('no such page')


def test_a_timed_out_lookup_returns_none_and_leaves_only_a_daemon_thread(monkeypatch):
    monkeypatch.setattr(ytdlp, 'YoutubeDL', SlowDL)
    before = time.monotonic()
    assert ytdlp.extract('https://rumble.com/c/x', timeout_seconds=0.2) is None
    assert time.monotonic() - before < 1.5
    leftover = [t for t in threading.enumerate() if t is not threading.main_thread()]
    assert leftover and all(t.daemon for t in leftover)


def test_a_failed_lookup_returns_none(monkeypatch):
    monkeypatch.setattr(ytdlp, 'YoutubeDL', FailingDL)
    assert ytdlp.extract('https://rumble.com/c/x', timeout_seconds=1) is None


def test_a_lookup_in_time_returns_its_info(monkeypatch):
    class QuickDL(SlowDL):
        def extract_info(self, url, download=False):
            return {'id': 'quick', 'socket_timeout': self.opts['socket_timeout']}

    monkeypatch.setattr(ytdlp, 'YoutubeDL', QuickDL)
    assert ytdlp.extract('https://rumble.com/c/x', timeout_seconds=1) == {'id': 'quick', 'socket_timeout': 1}
