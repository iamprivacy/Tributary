"""
Channel listings that must fail rather than find nothing, Rumble's paged
channel pages and vanity URLs, the old Twitch video link and undated videos
from yt-dlp listings.
"""

import json

import pytest

from helper.providers import generic, kick, twitch, ytdlp
from helper.providers.base import ListError
from helper.providers.rumble import RumbleProvider


# ---------------------------------------------------------------- Rumble

def rumble_page(items, canonical=None):
    head = f'<link rel="canonical" href="{canonical}">' if canonical else ''
    return head + '<script type="application/json">' + json.dumps({'items': items}) + '</script>'


def rumble_item(owner, video_id, **extra):
    return {'object_type': 'video', 'title': video_id, 'by': {'relative_url': owner},
            'relative_url': f'/{video_id}-title.html', 'id': 100, **extra}


def rumble_provider(pages, owner_of):
    """
    A provider whose channel pages come from `pages` ({url: html}) and
    whose embedJS says each video is by owner_of(video_id). Returns the
    provider and the list of page URLs fetched.
    """
    provider = RumbleProvider()
    extractor = provider.extractor
    fetched = []

    def fetch(url):
        fetched.append(url)
        return pages.get(url)
    extractor._fetch_html = fetch

    def metadata(url, embed_id=None):
        video_id = extractor._extract_video_id(url)
        return {'video_id': video_id, 'title': video_id, 'url': url,
                'channel_url': f'https://rumble.com{owner_of(video_id)}', 'live_status': None}
    extractor.get_video_metadata = metadata
    return provider, fetched


class Channel:
    name, channel_id = 'Chan', 'chan'

    def __init__(self, url):
        self.url = url


def test_rumble_reads_more_pages_until_the_limit_is_reached():
    page1 = rumble_page([rumble_item('/c/chan', f'v1a{i}') for i in range(3)])
    page2 = rumble_page([rumble_item('/c/chan', f'v1b{i}') for i in range(3)])
    pages = {'https://rumble.com/c/chan': page1, 'https://rumble.com/c/chan?page=2': page2}
    provider, fetched = rumble_provider(pages, lambda video_id: '/c/chan')

    videos = provider.list_videos(Channel('https://rumble.com/c/chan'), 5, set())
    assert [v['video_id'] for v in videos] == ['v1a0', 'v1a1', 'v1a2', 'v1b0', 'v1b1']
    assert fetched == ['https://rumble.com/c/chan', 'https://rumble.com/c/chan?page=2']


def test_rumble_reads_one_page_when_the_limit_fits_on_it():
    page1 = rumble_page([rumble_item('/c/chan', f'v1a{i}') for i in range(3)])
    provider, fetched = rumble_provider({'https://rumble.com/c/chan': page1}, lambda video_id: '/c/chan')

    videos = provider.list_videos(Channel('https://rumble.com/c/chan'), 2, set())
    assert [v['video_id'] for v in videos] == ['v1a0', 'v1a1']
    assert fetched == ['https://rumble.com/c/chan']


def test_rumble_stops_at_a_page_that_adds_nothing():
    page1 = rumble_page([rumble_item('/c/chan', f'v1a{i}') for i in range(3)])
    # Past the last page Rumble shows the last one again
    pages = {'https://rumble.com/c/chan': page1, 'https://rumble.com/c/chan?page=2': page1,
             'https://rumble.com/c/chan?page=3': page1}
    provider, fetched = rumble_provider(pages, lambda video_id: '/c/chan')

    videos = provider.list_videos(Channel('https://rumble.com/c/chan'), 50, set())
    assert len(videos) == 3
    assert fetched == ['https://rumble.com/c/chan', 'https://rumble.com/c/chan?page=2']


def test_rumble_keeps_what_it_found_when_a_later_page_fails():
    page1 = rumble_page([rumble_item('/c/chan', f'v1a{i}') for i in range(3)])
    provider, fetched = rumble_provider({'https://rumble.com/c/chan': page1}, lambda video_id: '/c/chan')
    videos = provider.list_videos(Channel('https://rumble.com/c/chan'), 50, set())
    assert len(videos) == 3
    assert fetched == ['https://rumble.com/c/chan', 'https://rumble.com/c/chan?page=2']


def test_rumble_page_urls_keep_the_query_and_the_videos_tab():
    extractor = RumbleProvider().extractor
    assert extractor._page_url('https://rumble.com/c/chan', 2) == 'https://rumble.com/c/chan?page=2'
    assert extractor._page_url('https://rumble.com/c/chan/videos?x=1', 3) == 'https://rumble.com/c/chan/videos?x=1&page=3'
    assert extractor._page_url('https://rumble.com/c/chan?page=7', 2) == 'https://rumble.com/c/chan?page=2'


@pytest.mark.parametrize('canonical, owner', [
    # The page's canonical link names the channel
    ('https://rumble.com/c/SomeVanity', '/c/SomeVanity'),
    # No canonical link: the author named like the URL's last part
    (None, '/c/somevanity'),
    # Neither: the author of most of the page's videos
    (None, '/c/Elsewhere'),
])
def test_rumble_vanity_urls_leave_out_featured_videos_by_others(canonical, owner):
    page = rumble_page([rumble_item('/c/featured', 'v1other'),
                        rumble_item(owner, 'v1own'), rumble_item(owner, 'v1more')], canonical)
    owners = {'v1other': '/c/featured', 'v1own': owner, 'v1more': owner}
    provider, _ = rumble_provider({'https://rumble.com/SomeVanity': page}, owners.__getitem__)

    videos = provider.list_videos(Channel('https://rumble.com/SomeVanity'), 50, set())
    assert [v['video_id'] for v in videos] == ['v1own', 'v1more']


def test_rumble_vanity_url_pages_still_drop_foreign_videos_by_their_embedjs():
    # The page's JSON names the channel, but a video the href scan adds
    # turns out to be another creator's once its embedJS is read
    page = rumble_page([rumble_item('/c/SomeVanity', 'v1own')], 'https://rumble.com/c/SomeVanity')
    page += '<a href="/v1other-featured.html">x</a>'
    provider, _ = rumble_provider({'https://rumble.com/SomeVanity': page},
                                  lambda video_id: '/c/featured' if video_id == 'v1other' else '/c/SomeVanity')
    provider.extractor._extract_video_paths = lambda html, url: [('/v1own-title.html', None), ('/v1other-featured.html', None)]
    videos = provider.list_videos(Channel('https://rumble.com/SomeVanity'), 50, set())
    assert [v['video_id'] for v in videos] == ['v1own']


def test_rumble_page_naming_no_channel_keeps_unfeatured_videos(caplog):
    page = rumble_page([rumble_item('/c/a', 'v1a', is_featured=True), rumble_item('/c/b', 'v1b'),
                        rumble_item('/c/c', 'v1c')])
    owners = {'v1a': '/c/a', 'v1b': '/c/b', 'v1c': '/c/c'}
    provider, _ = rumble_provider({'https://rumble.com/': page}, owners.__getitem__)
    with caplog.at_level('WARNING'):
        videos = provider.list_videos(Channel('https://rumble.com/'), 50, set())
    assert [v['video_id'] for v in videos] == ['v1b', 'v1c']
    assert any('Could not tell which channel' in r.message for r in caplog.records)


# --------------------------------------------------------------- Twitch

class TwitchChannel:
    name, url, channel_id = 'Chan', 'https://www.twitch.tv/chan', 'chan'


def test_twitch_answer_carries_its_errors(monkeypatch):
    class Response:
        def raise_for_status(self):
            pass

        def json(self):
            return {'data': {'user': None}, 'errors': [{'message': 'service timeout'}]}
    monkeypatch.setattr(twitch.requests, 'post', lambda *a, **k: Response())
    monkeypatch.setattr(twitch.time, 'sleep', lambda seconds: None)
    answer = twitch._gql('q', {})
    assert answer == {'user': None}
    assert answer.errors == [{'message': 'service timeout'}]


def test_twitch_no_user_with_errors_fails_the_check(monkeypatch):
    answer = twitch.Answer({'user': None})
    answer.errors = [{'message': 'service timeout'}]
    monkeypatch.setattr(twitch, '_gql', lambda query, variables: answer)
    with pytest.raises(ListError) as e:
        twitch.TwitchProvider().list_videos(TwitchChannel(), 50, set())
    assert 'service timeout' in str(e.value)


def test_twitch_passing_service_errors_are_asked_again(monkeypatch):
    """Twitch's "service error" for one field usually clears on the next
    request: asked up to three times; other errors are not asked again."""
    calls = []

    def answers(sequence):
        def once(query, variables):
            calls.append(1)
            data, errors = sequence[min(len(calls), len(sequence)) - 1]
            answer = twitch.Answer(data)
            answer.errors = errors
            return answer
        return once

    monkeypatch.setattr(twitch.time, 'sleep', lambda seconds: None)
    failing = ({'user': {'videos': None}}, [{'message': 'service error', 'path': ['user', 'videos']}])
    fine = ({'user': {'videos': {'edges': []}}}, [])
    monkeypatch.setattr(twitch, '_gql_once', answers([failing, fine]))
    assert twitch._gql('q', {}) == fine[0] and len(calls) == 2

    calls.clear()
    monkeypatch.setattr(twitch, '_gql_once', answers([failing]))
    assert twitch._gql('q', {}).errors == failing[1] and len(calls) == 3

    calls.clear()
    other = ({'user': None}, [{'message': 'something else'}])
    monkeypatch.setattr(twitch, '_gql_once', answers([other]))
    twitch._gql('q', {})
    assert len(calls) == 1


def test_twitch_failing_to_list_a_named_channel_fails_with_its_error(monkeypatch):
    """Twitch names the channel but answers "service error" for its videos
    or clips: the check fails with that error, not with a crash message
    or as nothing new."""
    for field, method in (('videos', 'list_videos'), ('clips', 'list_clips')):
        answer = twitch.Answer({'user': {'id': '1', field: None}})
        answer.errors = [{'message': 'service error', 'path': ['user', field]}]
        monkeypatch.setattr(twitch, '_gql', lambda query, variables, answer=answer: answer)
        with pytest.raises(ListError) as e:
            getattr(twitch.TwitchProvider(), method)(TwitchChannel(), 20, set())
        assert f'Twitch could not list the {field} of chan: service error' in str(e.value)


def test_twitch_gone_channel_fails_the_check(monkeypatch):
    monkeypatch.setattr(twitch, '_gql', lambda query, variables: {'user': None})
    with pytest.raises(ListError) as e:
        twitch.TwitchProvider().list_videos(TwitchChannel(), 50, set())
    assert 'no longer has a channel named chan' in str(e.value)
    # The live check still reads it as offline
    assert twitch.TwitchProvider().live_status(TwitchChannel()) is None


def test_twitch_old_video_links_are_videos():
    provider = twitch.TwitchProvider()
    assert provider.url_kind('https://www.twitch.tv/chan/v/123456') == 'video'
    assert provider.url_kind('https://www.twitch.tv/chan/video/123456') == 'video'
    assert provider.url_kind('https://www.twitch.tv/chan') == 'channel'
    assert provider.url_kind('https://www.twitch.tv/chan/clip/SomeSlug') == 'video'
    assert provider.url_kind('https://www.twitch.tv/videos/123456') == 'video'


# ----------------------------------------------------------------- Kick

def test_kick_gone_channel_fails_the_check(monkeypatch):
    monkeypatch.setattr(kick, '_get', lambda path, error=ListError: None)

    class Channel:
        name, url, channel_id = 'Chan', 'https://kick.com/chan', 'chan'
    with pytest.raises(ListError) as e:
        kick.KickProvider().list_videos(Channel(), 50, set())
    assert 'chan' in str(e.value)


# -------------------------------------------------------------- Generic

def test_generic_fetches_metadata_for_videos_listed_without_a_date(monkeypatch):
    from datetime import date
    listed = [{'video_id': 'a', 'title': 'a', 'url': 'https://example.com/a', 'duration': 60,
               'upload_date': None, 'published_at': None, 'live_status': None, 'availability': None},
              {'video_id': 'b', 'title': 'b', 'url': 'https://example.com/b', 'duration': 60,
               'upload_date': date(2026, 1, 2), 'published_at': None, 'live_status': None, 'availability': None}]
    fetched = []

    def metadata(url):
        fetched.append(url)
        return {'duration': 61, 'upload_date': date(2026, 3, 4), 'published_at': None, 'live_status': 'not_live'}
    monkeypatch.setattr(ytdlp, 'channel_videos', lambda url, max_videos: listed)
    monkeypatch.setattr(ytdlp, 'video_metadata', metadata)

    class Channel:
        name, url = 'Chan', 'https://example.com/chan'
    videos = generic.GenericProvider().list_videos(Channel(), 20, set())
    assert fetched == ['https://example.com/a']
    assert [v['upload_date'] for v in videos] == [date(2026, 3, 4), date(2026, 1, 2)]


def test_channel_videos_keeps_the_thumbnail_the_listing_gives(monkeypatch):
    # Odysee's listing carries each video's thumbnail; without it the channel page had none
    entries = [{'id': 'abc', 'title': 'a', 'url': 'https://odysee.com/@c:1/a:b', 'duration': 60,
                'thumbnail': 'https://thumbnails.lbry.com/AijilgbND1c', 'timestamp': 1796106695},
               {'id': 'def', 'title': 'b', 'url': 'https://odysee.com/@c:1/b:c', 'duration': 61}]
    monkeypatch.setattr(ytdlp, '_flat_listing', lambda url, limit: {'entries': entries})
    videos = ytdlp.channel_videos('https://odysee.com/@c', 10)
    assert [v['thumbnail_url'] for v in videos] == ['https://thumbnails.lbry.com/AijilgbND1c', None]
    assert [v['video_id'] for v in videos] == ['abc', 'def']


def test_channel_videos_keeps_the_view_count_the_listing_gives(monkeypatch):
    entries = [{'id': 'abc', 'title': 'a', 'url': 'https://rumble.com/a', 'view_count': 1234},
               {'id': 'def', 'title': 'b', 'url': 'https://rumble.com/b'}]
    monkeypatch.setattr(ytdlp, '_flat_listing', lambda url, limit: {'entries': entries})
    videos = ytdlp.channel_videos('https://rumble.com/c/x', 10)
    assert [v['view_count'] for v in videos] == [1234, None]
