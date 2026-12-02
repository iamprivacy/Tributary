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


def test_ytdlp_leaves_the_generic_extractor_out():
    from helper.providers import ytdlp
    assert '-generic' in ytdlp.base_opts()['allowed_extractors']
