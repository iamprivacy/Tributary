"""
Kick past broadcasts for yt-dlp, loaded with --plugin-dirs on Kick runs only.

yt-dlp's kick:vod asks kick.com/api/v1/video/<uuid>, which Kick no longer
answers (405). The channel's video list still names the broadcast under the
same UUID, and Kick's newer web API (web.kick.com, the one its own player
uses) gives the broadcast's HLS playlist under another id; the two are
matched by start time. The extractor keeps kick:vod's key, so the video's
id, file name and archive line (`kickvod <uuid>`) stay the same.

yt-dlp's own kick:vod is tried first: newer yt-dlp versions reach Kick
again, and Kick has since stopped listing some broadcasts in the channel's
video list this fallback reads.
"""

from yt_dlp.extractor.kick import KickVODIE
from yt_dlp.utils import ExtractorError, determine_ext, float_or_none, int_or_none, parse_iso8601, str_or_none, url_or_none
from yt_dlp.utils.traversal import traverse_obj

WEB_API = 'https://web.kick.com/api/v1'


def _start(value):
    """A start time as either API writes it ('2026-11-30 21:42:54' or '2026-11-30T21:42:54Z'), in seconds."""
    return parse_iso8601(value.replace(' ', 'T')) if isinstance(value, str) else None


def recording_url(entry, web_videos, read_video):
    """
    The HLS playlist of a broadcast listed as `entry` (kick.com's v2 list),
    found in the web API's list of the same channel by its start time;
    `read_video(id)` answers the web API's page of one video.
    """
    start = _start(entry.get('start_time'))
    match = next((v for v in web_videos if start and _start(v.get('start_time')) == start), None)
    if not match:
        return None
    return url_or_none(match.get('recording_url')) or url_or_none(
        traverse_obj(read_video(match['id']), ('data', 'recording_url')))


def jpg_thumbnails(thumbnails):
    """Thumbnails named .jpg when Kick serves .jpeg: yt-dlp keeps the .jpeg name and Youtarr looks for <video>.jpg (same format)."""
    return [{**t, **({'ext': 'jpg'} if determine_ext(t.get('url')) == 'jpeg' else {})} for t in thumbnails or [] if t.get('url')] or None


class TributaryKickVODIE(KickVODIE, plugin_name='tributary'):
    def _real_extract(self, url):
        try:
            info = super()._real_extract(url)
        except ExtractorError as err:
            self.write_debug(f'kick:vod failed ({err}); trying the web API')
            return self._extract_from_web_api(url)
        return {**info, 'thumbnails': jpg_thumbnails(info.get('thumbnails'))}

    def _extract_from_web_api(self, url):
        video_id = self._match_id(url)
        slug = self._search_regex(r'kick\.com/([\w-]+)/videos/', url, 'channel')
        entry = next((e for e in self._call_api(f'v2/channels/{slug}/videos', video_id) or []
                      if traverse_obj(e, ('video', 'uuid')) == video_id), None)
        if not entry:
            raise ExtractorError('Kick no longer lists this video', expected=True)
        channel_id = entry.get('channel_id')
        web_videos = traverse_obj(self._download_json(
            f'{WEB_API}/channels/{channel_id}/videos', video_id, 'Downloading web video list',
            impersonate=True), ('data', ..., {dict}))
        source = recording_url(entry, web_videos, lambda web_id: self._download_json(
            f'{WEB_API}/channels/{channel_id}/videos/{web_id}', video_id, 'Downloading playlist link',
            impersonate=True))
        if not source:
            raise ExtractorError('Kick gives no playlist for this video', expected=True)
        channel = self._call_api(f'v2/channels/{slug}', video_id, note='Downloading channel') or {}
        thumbnail = traverse_obj(entry, ('thumbnail', 'src', {url_or_none}))

        return {
            'id': video_id,
            'formats': self._extract_m3u8_formats(source, video_id, 'mp4'),
            **traverse_obj(entry, {
                'title': (('session_title', 'slug'), {str}, any),
                'timestamp': ('video', 'created_at', {parse_iso8601}),
                'duration': ('duration', {float_or_none(scale=1000)}),
                'categories': ('categories', ..., 'name', {str}),
                'view_count': ('views', {int_or_none}),
                'age_limit': ('is_mature', {bool}, {lambda x: 18 if x else 0}),
                'is_live': ('is_live', {bool}),
            }),
            'thumbnails': jpg_thumbnails([{'url': thumbnail}] if thumbnail else None),
            'channel_id': str_or_none(channel_id),
            **traverse_obj(channel, {
                'channel': ('slug', {str}),
                'description': ('user', 'bio', {str}),
                'uploader': ('user', 'username', {str}),
                'uploader_id': ('user_id', {int}, {str_or_none}),
            }),
        }
