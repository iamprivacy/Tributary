"""BitChute: channel URLs are read directly; listing goes through yt-dlp."""

from urllib.parse import urlparse

from .generic import GenericProvider


class BitChuteProvider(GenericProvider):
    name = 'bitchute'
    label = 'BitChute'
    hosts = ('bitchute.com',)
    extractors = ('bitchute',)

    def channel_from_url(self, url):
        """
        BitChute URL formats:
        - Channel: https://www.bitchute.com/channel/channelname/
        - Profile: https://www.bitchute.com/profile/channelname/
        """
        parts = urlparse(url).path.strip('/').split('/')
        if len(parts) >= 2 and parts[0] in ('channel', 'profile'):
            channel_name = parts[1]
            return {
                'name': channel_name,
                'url': f'https://www.bitchute.com/channel/{channel_name}/',
                'platform': self.name,
                'channel_id': channel_name,
                'thumbnail': None,
                'video_title': None,
                'video_id': None,
            }
        return None
