"""Any site yt-dlp supports, for channels no dedicated provider handles."""

import logging
from urllib.parse import urljoin, urlparse

from . import ytdlp
from .base import NOT_YET, Provider

logger = logging.getLogger(__name__)


class GenericProvider(Provider):
    name = 'generic'
    label = 'yt-dlp'

    def list_videos(self, channel, limit, known):
        """
        List the channel through yt-dlp, fetching full metadata for new
        videos the listing gives no duration or no date for: a video
        without a date would be filed under the day it was found.
        """
        logger.info(f'Fetching videos from {channel.url} via yt-dlp...')
        parsed = urlparse(channel.url)
        site = f'{parsed.scheme}://{parsed.netloc}/'

        videos = []
        for video in ytdlp.channel_videos(channel.url, max_videos=limit):
            video_id = video.get('video_id')
            # A stream that is live or yet to start is left for a later
            # check, when its recording is complete: downloaded now, the
            # partial file would stand in for the video for good
            if not video_id or video_id in known or video.get('live_status') in NOT_YET:
                continue

            # Listings can give site-relative video URLs
            url = video.get('url')
            if url and not url.startswith('http'):
                url = video['url'] = urljoin(site, url)

            undated = not video.get('upload_date') and not video.get('published_at')
            if (not video.get('duration') or undated) and url:
                metadata = ytdlp.video_metadata(url)
                if metadata:
                    if metadata.get('live_status') in NOT_YET:
                        continue
                    video = {**video, **metadata, 'video_id': video_id, 'url': url}
            videos.append(video)
        return videos
