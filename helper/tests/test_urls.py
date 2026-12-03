import socket

import pytest

from helper.providers.base import host_matches, public_url_error
from helper.providers.registry import detect_platform, provider_for_url


@pytest.mark.parametrize('url, platform', [
    ('https://rumble.com/c/x', 'rumble'),
    ('https://www.rumble.com/c/x', 'rumble'),
    ('https://youtu.be/abc', 'youtube'),
    ('https://rumble.com@10.0.0.5/c/x', 'generic'),
    ('https://evilrumble.com/c/x', 'generic'),
    ('https://10.0.0.5/?rumble.com', 'generic'),
    ('http://[::1]/rumble.com', 'generic'),
])
def test_only_the_host_picks_the_platform(url, platform):
    assert provider_for_url(url).name == platform
    assert detect_platform(url, None) == (platform if platform != 'generic' else 'unknown')


def test_host_matches_subdomains_only():
    assert host_matches('https://a.b.kick.com/x', ('kick.com',))
    assert not host_matches('https://notkick.com/x', ('kick.com',))
    assert not host_matches('not a url', ('kick.com',))


@pytest.mark.parametrize('url', [
    'http://localhost:5000/', 'http://127.0.0.1/', 'http://10.1.2.3/', 'http://[::1]/',
    'http://nas.local/', 'http://169.254.169.254/latest', 'ftp://rumble.com/', 'rumble.com/c/x', '',
])
def test_private_and_odd_links_are_refused(url):
    assert public_url_error(url)


@pytest.mark.parametrize('url', ['https://rumble.com/c/x', 'http://8.8.8.8/', 'https://www.youtube.com/@x'])
def test_public_links_pass(url):
    assert public_url_error(url) is None


@pytest.mark.parametrize('url,answer', [
    ('http://127.1/x', None),  # the system resolver expands the short form
    ('http://nas.lan/x', '192.168.1.5'),
    ('http://mixed.example/x', '203.0.113.9 10.0.0.2'),
])
def test_names_pointing_inside_are_refused(monkeypatch, url, answer):
    if answer:
        monkeypatch.setattr(socket, 'getaddrinfo', lambda host, port: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, '', (ip, 0)) for ip in answer.split()])
    assert public_url_error(url, resolve=True)


def test_names_pointing_outside_or_nowhere_pass(monkeypatch):
    monkeypatch.setattr(socket, 'getaddrinfo', lambda host, port: [
        (socket.AF_INET6, socket.SOCK_STREAM, 6, '', ('2606:4700::1', 0, 0, 0))])
    assert public_url_error('https://some.site/v/1', resolve=True) is None

    def fail(host, port):
        raise socket.gaierror('no such name')
    monkeypatch.setattr(socket, 'getaddrinfo', fail)
    assert public_url_error('https://gone.site/v/1', resolve=True) is None


def test_only_unknown_sites_are_looked_up(monkeypatch):
    from helper import cli
    monkeypatch.setattr(socket, 'getaddrinfo', lambda host, port: [
        (socket.AF_INET, socket.SOCK_STREAM, 6, '', ('100.64.0.7', 0))])
    assert cli.public_link('https://rumble.com/c/x') == 'https://rumble.com/c/x'
    with pytest.raises(cli.CliError):
        cli.public_link('https://other.site/v/1')


def test_ytdlp_leaves_the_generic_extractor_out():
    from helper.providers import ytdlp
    assert '-generic' in ytdlp.base_opts()['allowed_extractors']
