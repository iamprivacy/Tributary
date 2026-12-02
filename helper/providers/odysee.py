"""Odysee: channel URLs are read directly; listing goes through yt-dlp."""

from urllib.parse import urlparse

from .generic import GenericProvider


class OdyseeProvider(GenericProvider):
    name = 'odysee'
    label = 'Odysee'
    hosts = ('odysee.com',)
    extractors = ('odysee', 'lbry')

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
