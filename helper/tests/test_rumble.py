from helper.providers.rumble import RumbleProvider


class Channel:
    url = 'https://rumble.com/c/chan'


def stubbed(author_of):
    provider = RumbleProvider()
    extractor = provider.extractor
    fetched = []
    extractor._fetch_html = lambda url: '<html>'
    extractor._extract_video_paths = lambda html, url: [
        ('/v1aaaa-one.html', 'e1'), ('/v1bbbb-two.html', 'e2'), ('/v1cccc-three.html', 'e3')]

    def metadata(url, embed_id=None):
        fetched.append(url)
        video_id = extractor._extract_video_id(url)
        return {'video_id': video_id, 'title': video_id, 'url': url,
                'channel_url': author_of(video_id), 'live_status': None}
    extractor.get_video_metadata = metadata
    return provider, fetched


def test_known_videos_are_not_fetched():
    provider, fetched = stubbed(lambda video_id: 'https://rumble.com/c/chan')
    videos = provider.list_videos(Channel(), 50, {'v1bbbb'})
    assert [v['video_id'] for v in videos] == ['v1aaaa', 'v1cccc']
    assert fetched == ['https://rumble.com/v1aaaa-one.html', 'https://rumble.com/v1cccc-three.html']


def test_other_creators_videos_are_left_out():
    provider, _ = stubbed(lambda video_id: 'https://rumble.com/c/other' if video_id == 'v1cccc' else 'https://rumble.com/c/chan')
    videos = provider.list_videos(Channel(), 50, set())
    assert [v['video_id'] for v in videos] == ['v1aaaa', 'v1bbbb']


def test_an_unreachable_page_fails_the_check():
    import pytest
    from helper.providers.base import ListError
    provider = RumbleProvider()
    provider.extractor._fetch_html = lambda url: None
    with pytest.raises(ListError):
        provider.list_videos(Channel(), 50, set())


def test_videos_are_keyed_by_the_embed_id_yt_dlp_reports(monkeypatch):
    from helper.providers import rumble
    extractor = RumbleProvider().extractor
    monkeypatch.setattr(extractor, '_resolve_embed_id', lambda url: 'v7embed')

    class Response:
        def raise_for_status(self):
            pass

        def json(self):
            return {'title': 'T', 'duration': 5, 'author': {'name': 'Chan', 'url': '/c/chan'}}
    monkeypatch.setattr(rumble.curl_requests, 'get', lambda *a, **k: Response())
    video = extractor.get_video_metadata('https://rumble.com/v7page-title.html')
    assert (video['video_id'], video['page_id']) == ('v7embed', 'v7page')
    assert video['url'] == 'https://rumble.com/v7page-title.html'
    assert video['channel_id'] == 'chan'


def test_known_embed_ids_are_not_fetched():
    provider, fetched = stubbed(lambda video_id: 'https://rumble.com/c/chan')
    videos = provider.list_videos(Channel(), 50, {'e2', 'e3'})
    assert [v['video_id'] for v in videos] == ['v1aaaa']
    assert fetched == ['https://rumble.com/v1aaaa-one.html']
