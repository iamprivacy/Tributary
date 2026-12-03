"""Odysee: channel URLs are read directly; listing goes through yt-dlp."""

from urllib.parse import urlparse

from curl_cffi import requests

from .base import ListError
from .generic import GenericProvider

# Odysee's own search service; it answers with names and claim ids only
LIGHTHOUSE_URL = 'https://lighthouse.odysee.tv/search'
TIMEOUT_SECONDS = 20


class OdyseeProvider(GenericProvider):
    name = 'odysee'
    label = 'Odysee'
    hosts = ('odysee.com',)
    extractors = ('odysee', 'lbry')

    def search_channels(self, query, limit):
        try:
            response = requests.get(LIGHTHOUSE_URL, params={'s': query, 'size': limit, 'claimType': 'channel'},
                                    timeout=TIMEOUT_SECONDS)
            response.raise_for_status()
            hits = response.json()
        except Exception as e:
            raise ListError(f'Could not reach Odysee: {e}') from e
        names = [hit.get('name') for hit in hits if isinstance(hit, dict)] if isinstance(hits, list) else []
        # The same form channel_from_url stores: the handle without its claim id
        return [{
            'name': name.lstrip('@'),
            'url': f'https://odysee.com/{name}',
            'platform': self.name,
            'channel_id': name,
            'thumbnail': None,
        } for name in names if isinstance(name, str) and name.startswith('@')][:limit]

    def channel_from_url(self, url):
        """
        Odysee URL formats:
        - Channel: https://odysee.com/@channelname:hash
        - Channel (no hash): https://odysee.com/@channelname
        """
        parts = urlparse(url).path.strip('/').split('/')
        if parts and parts[0].startswith('@'):
            # Strip the claim ID hash if present (e.g. @name:abc123 -> @name)
            channel_handle = parts[0].split(':')[0]
            return {
                'name': channel_handle.lstrip('@'),
                'url': f'https://odysee.com/{channel_handle}',
                'platform': self.name,
                'channel_id': channel_handle,
                'thumbnail': None,
                'video_title': None,
                'video_id': None,
            }
        return None
