"""Channel search on each site, from saved sample answers. Offline."""
import io
import json
import sys

import pytest

from helper import cli
from helper.providers import bitchute, kick, odysee, registry, twitch
from helper.providers.base import ListError
from helper.providers.rumble import RumbleProvider, parse_channel_search


class Response:
    def __init__(self, body):
        self.body = body

    def raise_for_status(self):
        pass

    def json(self):
        return self.body


RUMBLE_PAGE = """
<style>.user-image--img--id-0 {
	background-image: url(https://cdn.example/a.jpeg);
}</style>
<article class="flex">
  <a href="/c/TimcastIRL?e9s=x" class="flex-none"><i class='user-image user-image--img user-image--img--id-0'></i></a>
  <a href="/c/TimcastIRL?e9s=x"><h3><span class="block truncate">Timcast &amp; IRL</span></h3>
  <span class="text-sm">651,046&nbsp;
      Followers</span></a>
</article>
<article class="flex">
  <a href="/user/NoPic"><i class='user-image user-image--letter'></i></a>
  <a href="/user/NoPic"><h3><span class="block truncate">NoPic</span></h3></a>
</article>
<article class="other"><a href="/v123-video.html">not a channel</a></article>
"""


def test_rumble_search_page_gives_each_channel_with_avatar_and_followers():
    assert parse_channel_search(RUMBLE_PAGE) == [
        {'name': 'Timcast & IRL', 'url': 'https://rumble.com/c/TimcastIRL', 'platform': 'rumble',
         'channel_id': 'TimcastIRL', 'thumbnail': 'https://cdn.example/a.jpeg', 'followers': 651046},
        {'name': 'NoPic', 'url': 'https://rumble.com/user/NoPic', 'platform': 'rumble',
         'channel_id': 'NoPic', 'thumbnail': None, 'followers': None},
    ]


def test_rumble_unreachable_is_an_error(monkeypatch):
    provider = RumbleProvider()
    monkeypatch.setattr(provider.extractor, '_fetch_html', lambda url: None)
    with pytest.raises(ListError):
        provider.search_channels('x', 5)


def test_twitch_search_keeps_the_login_and_id(monkeypatch):
    monkeypatch.setattr(twitch, '_gql', lambda query, variables: {'searchUsers': {'edges': [
        {'node': {'id': '27758469', 'login': 'timcast', 'displayName': 'Timcast',
                  'profileImageURL': 'https://img/t.jpg', 'followers': {'totalCount': 154}}},
        {'node': None},
    ]}})
    assert twitch.TwitchProvider().search_channels('timcast', 5) == [{
        'name': 'Timcast', 'url': 'https://www.twitch.tv/timcast', 'platform': 'twitch',
        'channel_id': '27758469', 'handle': 'timcast', 'thumbnail': 'https://img/t.jpg', 'followers': 154}]
    monkeypatch.setattr(twitch, '_gql', lambda query, variables: None)
    with pytest.raises(ListError):
        twitch.TwitchProvider().search_channels('timcast', 5)


def test_kick_search_uses_the_slug_and_number(monkeypatch):
    asked = []

    def get(path, error=ListError):
        asked.append(path)
        return {'channels': [{'id': 68107008, 'slug': 'timcastirl', 'followers_count': 77,
                              'user': {'username': 'TimcastIRL', 'profilePic': 'https://img/k.webp'}}]}
    monkeypatch.setattr(kick, '_get', get)
    assert kick.KickProvider().search_channels('tim cast', 5) == [{
        'name': 'TimcastIRL', 'url': 'https://kick.com/timcastirl', 'platform': 'kick',
        'channel_id': '68107008', 'handle': 'timcastirl', 'thumbnail': 'https://img/k.webp', 'followers': 77}]
    assert asked == ['search?searched_word=tim%20cast']


def test_odysee_search_stores_the_handle_without_claim_id(monkeypatch):
    monkeypatch.setattr(odysee.requests, 'get', lambda *a, **k: Response(
        [{'name': '@TimcastIRL', 'claimId': 'abc'}, {'name': 'not-a-channel'}]))
    assert odysee.OdyseeProvider().search_channels('timcast', 5) == [{
        'name': 'TimcastIRL', 'url': 'https://odysee.com/@TimcastIRL', 'platform': 'odysee',
        'channel_id': '@TimcastIRL', 'thumbnail': None}]


def test_bitchute_search_uses_the_channel_id(monkeypatch):
    monkeypatch.setattr(bitchute.requests, 'post', lambda *a, **k: Response({'channels': [
        {'channel_id': 'ldVrtT5BwSJ0', 'channel_name': '@Timcast', 'thumbnail_url': 'https://img/b.jpg',
         'subscriber_count': 69269}]}))
    assert bitchute.BitChuteProvider().search_channels('timcast', 5) == [{
        'name': 'Timcast', 'url': 'https://www.bitchute.com/channel/ldVrtT5BwSJ0/', 'platform': 'bitchute',
        'channel_id': 'ldVrtT5BwSJ0', 'thumbnail': 'https://img/b.jpg', 'followers': 69269}]


def test_cli_search_answers_for_every_site_and_names_the_ones_that_failed(monkeypatch, capsys):
    def fail(query, limit):
        raise ListError('Could not reach Kick')
    for provider in registry.PROVIDERS:
        if provider.name == 'kick':
            monkeypatch.setattr(provider, 'search_channels', fail)
        else:
            monkeypatch.setattr(provider, 'search_channels',
                                lambda query, limit, name=provider.name: [{'name': name, 'q': query, 'n': limit}])
    monkeypatch.setattr(sys, 'stdin', io.StringIO(''))
    code = cli.main(['cli.py', 'search', ' tim ', '3'])
    out = json.loads(capsys.readouterr().out)
    assert code == 0
    assert out['errors'] == {'kick': 'Could not reach Kick'}
    assert sorted(out['results']) == ['bitchute', 'odysee', 'rumble', 'twitch']
    assert out['results']['rumble'] == [{'name': 'rumble', 'q': 'tim', 'n': 3}]


@pytest.mark.parametrize('argv', [['search', 'x', '0'], ['search', 'x', '51'], ['search', '  ', '3'], ['search', 'x']])
def test_cli_search_refuses_bad_arguments(monkeypatch, capsys, argv):
    monkeypatch.setattr(sys, 'stdin', io.StringIO(''))
    code = cli.main(['cli.py', *argv])
    assert code == 1
    assert 'error' in json.loads(capsys.readouterr().out)


def test_bitchute_channel_link_takes_its_name_from_the_api(monkeypatch):
    monkeypatch.setattr(bitchute.requests, 'post', lambda *a, **k: Response(
        {'channel_id': 'ldVrtT5BwSJ0', 'channel_name': '@Timcast', 'thumbnail_url': 'https://img/b.jpg'}))
    info = bitchute.BitChuteProvider().channel_from_url('https://www.bitchute.com/channel/ldVrtT5BwSJ0/')
    assert (info['name'], info['channel_id'], info['thumbnail']) == ('Timcast', 'ldVrtT5BwSJ0', 'https://img/b.jpg')


def test_bitchute_channel_link_keeps_the_id_as_name_when_the_api_fails(monkeypatch):
    def fail(*a, **k):
        raise OSError('offline')
    monkeypatch.setattr(bitchute.requests, 'post', fail)
    info = bitchute.BitChuteProvider().channel_from_url('https://www.bitchute.com/channel/ldVrtT5BwSJ0/')
    assert (info['name'], info['channel_id'], info['thumbnail']) == ('ldVrtT5BwSJ0', 'ldVrtT5BwSJ0', None)
