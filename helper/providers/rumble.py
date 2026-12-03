"""Rumble: a direct API extractor using the embedJS endpoint, and the provider.

Bypasses yt-dlp for Rumble metadata by calling Rumble's embed API directly.
This is faster and avoids Cloudflare blocks that affect yt-dlp on Rumble.
The channel page also marks a video that is live, and its HLS playlist is
what streamlink records (app/live.py).
"""

from html import unescape as html_unescape
import json
import logging
import re
from collections import Counter
from datetime import datetime, date, timezone
from typing import Optional
from urllib.parse import parse_qsl, urlencode, urljoin, urlparse, urlunparse

from curl_cffi import requests as curl_requests

from .base import NOT_YET, ListError, LiveCheckError, Provider

logger = logging.getLogger(__name__)

# Rumble embedJS API endpoint
EMBED_JS_URL = "https://rumble.com/embedJS/u3/?request=video&ver=2&v={video_id}"

# Timeout for HTTP requests (seconds)
REQUEST_TIMEOUT = 20

# Regex for matching Rumble video URLs in channel page HTML
# Matches href="/v<alphanum>-<slug>.html", ignoring any ?query/#fragment
# (Rumble appends tracking params like ?e9s=src_v1_cmp)
VIDEO_HREF_RE = re.compile(r'href="(/v[a-zA-Z0-9]+-[^"?#]+\.html)(?:[?#][^"]*)?"')

# Channel pages embed their video lists as JSON in these script tags
JSON_SCRIPT_RE = re.compile(
    r'<script type="application/json">\s*(.*?)\s*</script>', re.DOTALL
)

# Regex for extracting the video ID from a Rumble video path or URL
# Rumble video IDs look like: v73rzhm  (letter v + alphanumeric)
VIDEO_ID_RE = re.compile(r'/(v[a-zA-Z0-9]+)-')

# embedJS needs the embed ID (e.g. v7ehr8a), not the ID in the page URL
# (e.g. v7go45s). Video pages expose it in their embed URL.
EMBED_ID_RE = re.compile(r'rumble\.com/embed/(v[a-z0-9]+)')

# The channel page's livestream_status for a stream that is live
LIVESTREAM_LIVE = 2

# Channel pages paginate with ?page=N; this many pages at most are read
# for one listing, so a backfill of a huge channel ends
MAX_CHANNEL_PAGES = 50

# The page's own address, for a channel stored under a vanity URL
CANONICAL_RE = re.compile(
    r'<link[^>]+rel=["\']?canonical["\']?[^>]*?href=["\']?([^"\'\s>]+)'
    r'|<link[^>]+href=["\']?([^"\'\s>]+)["\']?[^>]*?rel=["\']?canonical',
    re.IGNORECASE,
)


class RumbleExtractor:
    """
    Fetches Rumble channel and video metadata directly via Rumble's embed API.

    All public methods return plain dicts with keys that match what the rest of
    the app expects (same shape as VideoDownloader output), or None on failure.
    """

    # ------------------------------------------------------------------ #
    # Public API                                                           #
    # ------------------------------------------------------------------ #

    def get_channel_videos(self, channel_url: str, max_videos: int = 50,
                           known: Optional[set] = None) -> list[dict]:
        """
        Scrape a Rumble channel's pages for video links, then fetch metadata
        for each video via the embedJS API.

        Args:
            channel_url: Full Rumble channel URL, e.g.
                         https://rumble.com/c/SomeChannel
            max_videos:  Maximum number of videos to return. The channel's
                         pages (?page=N) are read until this many links
                         are found, so a backfill reaches older videos.
            known:       Video IDs to leave out without fetching their
                         metadata (the ones Tributary has), so a check
                         asks Rumble only about new videos.

        Returns:
            List of dicts: {video_id, title, url, duration, upload_date,
                            thumbnail_url, ...} (see _parse_embed_response)
        Raises ListError when the channel page can't be fetched.
        """
        logger.info(f"Fetching channel page: {channel_url}")
        html = self._fetch_html(channel_url)
        if html is None:
            raise ListError(f"Could not fetch the Rumble channel page {channel_url}")

        # The channel's own author path, read from the page when the URL
        # is not a /c/ or /user/ one, so featured videos by other creators
        # can be told from the channel's
        channel_path = self._page_channel_path(html, channel_url)
        if not channel_path:
            logger.warning(f"Could not tell which channel {channel_url} is; "
                           f"videos the page features by other creators may be listed")

        # Deduplicate while preserving order, over as many pages as it
        # takes to collect max_videos links. The first page's size says
        # how long a full page is: a shorter one is the last
        first_seen: dict[str, Optional[str]] = {}
        page_size = None
        for page in range(1, MAX_CHANNEL_PAGES + 1):
            if page > 1:
                html = self._fetch_html(self._page_url(channel_url, page))
                if html is None:
                    logger.warning(f"Could not fetch page {page} of {channel_url}; listing what was found")
                    break
            video_paths = self._extract_video_paths(html, channel_url)
            added = 0
            for path, embed_id in video_paths:
                if path not in first_seen:
                    first_seen[path] = embed_id
                    added += 1
            if page_size is None:
                page_size = len(video_paths)
            if not added or len(first_seen) >= max_videos or len(video_paths) < page_size:
                break

        if not first_seen:
            logger.warning(f"No video links found on channel page: {channel_url}")
            return []
        unique_paths = list(first_seen.items())[:max_videos]
        logger.info(f"Found {len(unique_paths)} unique video links (capped at {max_videos})")

        # The page can also carry site-wide featured videos (the href
        # fallback above, or a layout change), so a video is kept only when
        # its embedJS names this channel as its author
        results: list[dict] = []
        for path, embed_id in unique_paths:
            if known and (embed_id in known or self._extract_video_id(path) in known):
                continue
            video_url = f"https://rumble.com{path}"
            metadata = self.get_video_metadata(video_url, embed_id=embed_id)
            if not metadata:
                continue
            author_path = self._channel_path(metadata.get("channel_url") or "")
            if channel_path and author_path and author_path != channel_path:
                logger.warning(f"Skipping {path}: it is by {author_path}, not {channel_path}")
                continue
            results.append(metadata)

        logger.info(f"Successfully fetched metadata for {len(results)} videos")
        return results

    def get_video_metadata(self, video_url: str,
                           embed_id: Optional[str] = None) -> Optional[dict]:
        """
        Fetch metadata for a single Rumble video via the embedJS API.

        Args:
            video_url: Full Rumble video URL, e.g.
                       https://rumble.com/v73rzhm-video-title.html
            embed_id:  The video's embed ID, if already known. When omitted
                       it is looked up from the video page.

        Returns:
            Dict with keys: {video_id, title, url, duration, upload_date,
                             thumbnail_url, ...} (see _parse_embed_response).
            video_id is the embed ID, the one yt-dlp reports; page_id is
            the ID in the page link. Returns None on failure.
        """
        video_id = self._extract_video_id(video_url)
        if not video_id:
            logger.error(f"Could not extract video ID from URL: {video_url}")
            return None

        embed_id = embed_id or self._resolve_embed_id(video_url)
        if not embed_id:
            logger.error(f"Could not find embed ID for video: {video_url}")
            return None

        api_url = EMBED_JS_URL.format(video_id=embed_id)
        logger.debug(f"Fetching embedJS for {video_id}: {api_url}")

        try:
            response = curl_requests.get(
                api_url,
                impersonate="chrome",
                timeout=REQUEST_TIMEOUT,
            )
            response.raise_for_status()
        except Exception as e:
            logger.error(f"Network error fetching embedJS for {video_id}: {e}")
            return None

        try:
            data = response.json()
        except (json.JSONDecodeError, ValueError) as e:
            logger.error(f"JSON parse error for embedJS response ({video_id}): {e}")
            return None

        # embedJS answers `false` for unknown IDs
        if not isinstance(data, dict):
            logger.error(f"embedJS returned no data for {video_id} (embed {embed_id})")
            return None

        # yt-dlp names the video by its embed ID, not the ID in the page link
        metadata = self._parse_embed_response(embed_id, video_url, data)
        if metadata:
            metadata["page_id"] = video_id
        return metadata

    def extract_channel_info(self, channel_url: str) -> Optional[dict]:
        """
        Fetch channel metadata from a Rumble channel page.

        Args:
            channel_url: Full Rumble channel URL, e.g.
                         https://rumble.com/c/SomeChannel

        Returns:
            Dict with keys: {name, url, platform, channel_id,
                             thumbnail, banner}
            thumbnail is the channel avatar; banner is the wide header image.
            Returns None on failure.
        """
        logger.info(f"Extracting channel info from: {channel_url}")
        html = self._fetch_html(channel_url)
        if html is None:
            logger.error(f"Failed to fetch channel page for info: {channel_url}")
            return None

        channel_id = self._extract_channel_id_from_url(channel_url)
        name = self._extract_channel_name(html) or channel_id
        # The avatar is only in the page's video JSON; og:image is the banner
        owner = self._find_channel_owner(html, channel_url)
        thumbnail = owner.get("thumb") if owner else None

        return {
            "name": name,
            "url": channel_url,
            "platform": "rumble",
            "channel_id": channel_id,
            "thumbnail": thumbnail,
            "banner": self._extract_og_image(html),
        }

    # ------------------------------------------------------------------ #
    # Private helpers - HTTP                                               #
    # ------------------------------------------------------------------ #

    def live_stream(self, channel_url: str) -> Optional[dict]:
        """
        The channel's video that is live now, as LiveInfo, or None. Raises
        LiveCheckError when the channel page can't be read.
        """
        html = self._fetch_html(channel_url)
        if html is None:
            raise LiveCheckError(f"Could not read {channel_url}")
        channel_path = self._channel_path(channel_url)
        # A channel stored under another URL form is known by its last
        # path part; a page with no path at all names no channel
        slug = urlparse(channel_url).path.strip("/").rsplit("/", 1)[-1].lower()
        for item in self._extract_json_video_items(html):
            if item.get("livestream_status") != LIVESTREAM_LIVE:
                continue
            # Only the channel's own stream: the page also carries the
            # site's featured streams by other creators
            owner = ((item.get("by") or {}).get("relative_url") or "").lower().rstrip("/")
            if channel_path:
                if owner != channel_path:
                    continue
            elif not slug or owner.rsplit("/", 1)[-1] != slug:
                continue
            playlist = next((v.get("url") for v in item.get("videos") or []
                             if v.get("type") == "hls" and v.get("url")), None)
            url = urljoin("https://rumble.com/", item.get("relative_url") or item.get("url") or "")
            video_id = self._extract_video_id(url) or item.get("permalink_id")
            if not playlist or not video_id:
                continue
            title = item.get("title")
            # Listing and downloads know the video by its embed ID (yt-dlp's);
            # the page ID stands in when the stream's page can't be read
            video_id = self._resolve_embed_id(url) or video_id
            return {
                "stream_id": video_id,
                "title": html_unescape(title) if title else None,
                "started_at": self._parse_pub_time(item.get("live_streamed_on") or item.get("upload_date")),
                "thumbnail_url": item.get("thumb"),
                # Streamlink has no Rumble plugin, but reads the playlist itself
                "url": f"hls://{playlist}",
                # The page stays the video's once the stream has ended
                "vod_id": video_id,
                "vod_url": url,
            }
        return None

    def _fetch_html(self, url: str) -> Optional[str]:
        """Fetch a page via curl_cffi and return the response text."""
        try:
            response = curl_requests.get(
                url,
                impersonate="chrome",
                timeout=REQUEST_TIMEOUT,
            )
            response.raise_for_status()
            return response.text
        except Exception as e:
            logger.error(f"Failed to fetch {url}: {e}")
            return None

    # ------------------------------------------------------------------ #
    # Private helpers - parsing                                            #
    # ------------------------------------------------------------------ #

    def _extract_video_paths(
        self, html: str, channel_url: str
    ) -> list[tuple[str, Optional[str]]]:
        """
        Find the channel's video paths in channel page HTML.

        Prefers the JSON video lists embedded in the page, keeping the items
        by the channel itself (the page also carries site-wide featured
        videos by other creators) with their numeric IDs (from which the
        embed ID is derived). Falls back to scanning href attributes, which
        can also pick up the featured videos and carry no embed ID; the
        caller drops videos by another author once their embedJS is read.

        Returns (path, embed_id) pairs like [('/v73rzhm-title.html', 'v6abc12')].
        """
        items = self._extract_json_video_items(html)
        channel_path = self._page_channel_path(html, channel_url)
        if channel_path:
            own = [it for it in items if self._owner_path(it) == channel_path]
        else:
            # No way to name the channel: leave out what the page itself
            # marks as featured, and keep the rest
            own = [it for it in items if not self._is_featured(it)]
        paths = [
            (it["relative_url"], self._embed_id_from_numeric(it.get("id")))
            for it in (own or items)
            if it.get("relative_url")
        ]
        if paths:
            return paths
        return [(path, None) for path in VIDEO_HREF_RE.findall(html)]

    @staticmethod
    def _page_url(channel_url: str, page: int) -> str:
        """The channel URL's Nth page: its ?page= parameter set to N."""
        parsed = urlparse(channel_url)
        query = [(k, v) for k, v in parse_qsl(parsed.query) if k != "page"]
        query.append(("page", str(page)))
        return urlunparse(parsed._replace(query=urlencode(query)))

    @staticmethod
    def _owner_path(item: dict) -> str:
        """The lowercase channel path of a page item's author, or ''."""
        return ((item.get("by") or {}).get("relative_url") or "").lower().rstrip("/")

    @staticmethod
    def _is_featured(item: dict) -> bool:
        """Whether the page marks an item as featured rather than the channel's own."""
        return any(bool(item.get(key)) for key in ("is_featured", "featured", "is_promoted"))

    def _page_channel_path(self, html: str, channel_url: str) -> Optional[str]:
        """
        The channel's own path (as _channel_path gives it), from the URL
        when it is a /c/ or /user/ one, else from the page: its canonical
        or og:url address, the author whose name is the URL's last part
        (a vanity URL), or the author of most of the page's videos. None
        when the page names no channel.
        """
        channel_path = self._channel_path(channel_url)
        if channel_path:
            return channel_path
        candidates = []
        match = CANONICAL_RE.search(html)
        if match:
            candidates.append(next(g for g in match.groups() if g))
        og_url = self._meta_property(html, "og:url")
        if og_url:
            candidates.append(og_url)
        for candidate in candidates:
            channel_path = self._channel_path(urljoin("https://rumble.com/", candidate.strip()))
            if channel_path:
                return channel_path
        owners = [self._owner_path(it) for it in self._extract_json_video_items(html)]
        slug = urlparse(channel_url).path.strip("/").rsplit("/", 1)[-1].lower()
        for owner in owners:
            if slug and owner.rsplit("/", 1)[-1] == slug and self._channel_path(owner):
                return self._channel_path(owner)
        counts = Counter(owner for owner in owners if self._channel_path(owner))
        if counts:
            owner, count = counts.most_common(1)[0]
            if count > len(owners) / 2:
                return self._channel_path(owner)
        return None

    @staticmethod
    def _embed_id_from_numeric(numeric_id) -> Optional[str]:
        """Embed IDs are 'v' + the numeric video ID in base 36."""
        if not isinstance(numeric_id, int) or numeric_id <= 0:
            return None
        digits = "0123456789abcdefghijklmnopqrstuvwxyz"
        out = ""
        while numeric_id:
            numeric_id, rem = divmod(numeric_id, 36)
            out = digits[rem] + out
        return "v" + out

    def _resolve_embed_id(self, video_url: str) -> Optional[str]:
        """Look up a video's embed ID from its page."""
        html = self._fetch_html(video_url)
        if html is None:
            return None
        match = EMBED_ID_RE.search(html)
        return match.group(1) if match else None

    def _extract_json_video_items(self, html: str) -> list[dict]:
        """Return video objects from the page's embedded JSON blocks."""
        items: list[dict] = []
        for block in JSON_SCRIPT_RE.findall(html):
            try:
                data = json.loads(block)
            except ValueError:
                continue
            if not isinstance(data, dict):
                continue
            for item in data.get("items") or []:
                if isinstance(item, dict) and item.get("object_type") == "video":
                    items.append(item)
        return items

    def _find_channel_owner(self, html: str, channel_url: str) -> Optional[dict]:
        """Return the channel ('by') object attached to the page's own videos."""
        channel_path = self._page_channel_path(html, channel_url)
        for item in self._extract_json_video_items(html):
            if channel_path and self._owner_path(item) == channel_path:
                return item.get("by") or {}
        return None

    def _channel_path(self, channel_url: str) -> Optional[str]:
        """Normalize a channel URL to its lowercase path, e.g. '/c/bongino'."""
        parts = urlparse(channel_url).path.strip("/").split("/")
        if len(parts) >= 2 and parts[0] in ("c", "user"):
            return f"/{parts[0]}/{parts[1]}".lower()
        return None

    def _extract_video_id(self, video_url: str) -> Optional[str]:
        """
        Extract the Rumble video ID from a video URL or path.

        Rumble video URLs:   https://rumble.com/v73rzhm-video-title.html
        Extracted ID:        v73rzhm
        """
        try:
            parsed = urlparse(video_url)
            path = parsed.path
            match = VIDEO_ID_RE.search(path)
            if match:
                return match.group(1)
            # Fallback: handle paths that end with .html but have no dash
            # e.g. /v73rzhm.html (unusual but guard against it)
            fallback = re.search(r'/(v[a-zA-Z0-9]+)(?:\.html)?$', path)
            if fallback:
                return fallback.group(1)
        except Exception as e:
            logger.error(f"Error extracting video ID from {video_url}: {e}")
        return None

    def _parse_embed_response(
        self, video_id: str, video_url: str, data: dict
    ) -> Optional[dict]:
        """
        Parse the embedJS API JSON response into our standard metadata dict.

        Expected input shape:
        {
            "title": "Video Title",
            "author": {"name": "ChannelName", "url": "/c/ChannelName"},
            "duration": 1234,
            "pubDate": "2024-01-15T12:00:00+00:00",
            "i": "https://thumbnail-url...",
            "ua": {
                "mp4": {
                    "360":  {"url": "https://..."},
                    "480":  {"url": "https://..."},
                    "720":  {"url": "https://..."},
                    "1080": {"url": "https://..."}
                }
            }
        }
        """
        title = data.get("title")
        if title:
            title = html_unescape(title)
        duration = data.get("duration")  # already in seconds
        thumbnail_url = data.get("i")
        pub_date_str = data.get("pubDate")

        upload_date = self._parse_pub_date(pub_date_str)
        published_at = self._parse_pub_time(pub_date_str)

        # As yt-dlp reads embedJS: 2 is live, 1 upcoming (or a finished
        # stream without a recording), 0 a video or past stream
        live = data.get("live")
        if live == 2:
            live_status = "is_live"
        elif live == 1:
            live_status = "is_upcoming" if data.get("livestream_has_dvr") else "was_live"
        elif live == 0:
            live_status = "not_live" if data.get("livestream_has_dvr") is None else "was_live"
        else:
            live_status = None
        if published_at:
            # The UTC day, matching yt-dlp's upload dates
            upload_date = published_at.date()

        # The channel the video is on; its URL can differ in case from the
        # channel page's own (/c/bongino for /c/Bongino)
        author = data.get("author") or {}
        channel_url = urljoin("https://rumble.com/", author["url"]) if author.get("url") else None

        return {
            "video_id": video_id,
            "title": title,
            # The page URL, not a direct MP4: downloading through yt-dlp's
            # Rumble extractor gives quality selection, title, date and
            # thumbnail, which a bare CDN file lacks
            "url": video_url,
            "duration": duration,
            "upload_date": upload_date,
            "published_at": published_at,
            "thumbnail_url": thumbnail_url,
            "live_status": live_status,
            "channel_name": html_unescape(author["name"]) if author.get("name") else None,
            "channel_url": channel_url,
            "channel_id": self._extract_channel_id_from_url(channel_url) if channel_url else None,
        }

    def _parse_pub_date(self, pub_date_str: Optional[str]) -> Optional[date]:
        """
        Parse an ISO 8601 pubDate string from the embedJS API into a date object.

        Examples:
            "2024-01-15T12:00:00+00:00"  -> date(2024, 1, 15)
            "2024-01-15"                 -> date(2024, 1, 15)
        """
        if not pub_date_str or not isinstance(pub_date_str, str):
            return None
        # Slice off the first 19 characters to get "YYYY-MM-DDTHH:MM:SS"
        # This strips any timezone suffix before strptime sees it.
        truncated = pub_date_str[:19]
        for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%d"):
            try:
                return datetime.strptime(truncated, fmt).date()
            except ValueError:
                continue
        # Generic fallback using fromisoformat for any other ISO 8601 variant
        try:
            return datetime.fromisoformat(pub_date_str).date()
        except ValueError:
            pass
        logger.warning(f"Could not parse pubDate: {pub_date_str!r}")
        return None

    def _parse_pub_time(self, pub_date_str: Optional[str]) -> Optional[datetime]:
        """
        The pubDate as a UTC time (naive, like the database's other times),
        or None when it has no time of day or no time zone.

            "2024-01-15T12:00:00-05:00"  -> datetime(2024, 1, 15, 17, 0)
        """
        if not isinstance(pub_date_str, str):
            return None
        try:
            parsed = datetime.fromisoformat(pub_date_str)
        except ValueError:
            return None
        if parsed.tzinfo is None:
            return None
        return parsed.astimezone(timezone.utc).replace(tzinfo=None)

    def _extract_channel_id_from_url(self, url: str) -> Optional[str]:
        """
        Extract channel identifier from a Rumble channel URL.

            https://rumble.com/c/ChannelName   -> ChannelName
            https://rumble.com/user/UserName   -> UserName
        """
        try:
            parsed = urlparse(url)
            path = parsed.path.strip("/")
            parts = path.split("/")
            if len(parts) >= 2 and parts[0] in ("c", "user"):
                return parts[1]
        except Exception as e:
            logger.error(f"Error extracting channel ID from {url}: {e}")
        return None

    def _extract_channel_name(self, html: str) -> Optional[str]:
        """
        Extract the channel display name from channel page HTML.

        Tries Open Graph title tag first, then falls back to <title>.
        OG title is preferred because it usually has the clean channel name
        without the " - Rumble" suffix.
        """
        og_title = self._meta_property(html, "og:title")
        if og_title:
            return html_unescape(og_title).strip()

        # Fall back to <title> tag, stripping common suffixes
        title_match = re.search(r'<title>([^<]+)</title>', html, re.IGNORECASE)
        if title_match:
            raw = title_match.group(1).strip()
            # Strip " - Rumble" or " | Rumble" suffixes
            name = re.sub(r'\s*[-|]\s*Rumble\s*$', '', raw, flags=re.IGNORECASE)
            return name.strip() or None

        return None

    def _extract_og_image(self, html: str) -> Optional[str]:
        """Extract og:image URL from channel page HTML (the channel banner)."""
        image = self._meta_property(html, "og:image")
        return image.strip() if image else None

    def _meta_property(self, html: str, prop: str) -> Optional[str]:
        """
        Return a <meta property=...> tag's content.

        Rumble writes some attributes unquoted, e.g.
        <meta property=og:image content=https://...png>
        """
        match = re.search(
            r'<meta[^>]+property=["\']?' + re.escape(prop) + r'["\']?[\s/][^>]*?'
            r'content=(?:"([^"]*)"|\'([^\']*)\'|([^\s>]+))',
            html,
            re.IGNORECASE,
        )
        if not match:
            return None
        return next(g for g in match.groups() if g is not None)


# The channel search page: one <article> per channel, its avatar set in a
# style block by the class user-image--img--id-N
SEARCH_URL = "https://rumble.com/search/channel"
SEARCH_LINK_RE = re.compile(r'href="/(c|user)/([^"?/]+)')
SEARCH_NAME_RE = re.compile(r'<span class="block truncate">([^<]+)</span>')
SEARCH_IMAGE_ID_RE = re.compile(r"user-image--img--id-(\w+)")
SEARCH_FOLLOWERS_RE = re.compile(r"([\d,]+)(?:&nbsp;|\s)*Followers")
SEARCH_AVATAR_RE = re.compile(r"\.user-image--img--id-(\w+)\s*\{\s*background-image:\s*url\(([^)]+)\)")


def parse_channel_search(html: str) -> list[dict]:
    """The channels on a Rumble channel search page, in its order."""
    avatars = dict(SEARCH_AVATAR_RE.findall(html))
    found = []
    for chunk in re.split(r"<article\b", html)[1:]:
        chunk = chunk.split("</article>", 1)[0]
        link = SEARCH_LINK_RE.search(chunk)
        if not link:
            continue
        kind, slug = link.groups()
        name = SEARCH_NAME_RE.search(chunk)
        image = SEARCH_IMAGE_ID_RE.search(chunk)
        followers = SEARCH_FOLLOWERS_RE.search(chunk)
        found.append({
            "name": html_unescape(name.group(1)).strip() if name else slug,
            "url": f"https://rumble.com/{kind}/{slug}",
            "platform": "rumble",
            "channel_id": slug,
            "thumbnail": avatars.get(image.group(1)) if image else None,
            "followers": int(followers.group(1).replace(",", "")) if followers else None,
        })
    return found


class RumbleProvider(Provider):
    name = "rumble"
    label = "Rumble"
    hosts = ("rumble.com",)
    extractors = ("rumble",)
    records_live = True

    def __init__(self):
        self.extractor = RumbleExtractor()

    def search_channels(self, query, limit):
        html = self.extractor._fetch_html(f"{SEARCH_URL}?{urlencode({'q': query})}")
        if html is None:
            raise ListError("Could not reach Rumble")
        return parse_channel_search(html)[:limit]

    def channel_from_url(self, url):
        """
        Rumble URL formats:
        - Channel: https://rumble.com/c/channelname or https://rumble.com/c/channelname/videos
        - User: https://rumble.com/user/username
        - Video: https://rumble.com/v123abc-video-title.html (None: yt-dlp finds its channel)
        """
        parts = urlparse(url).path.strip("/").split("/")
        if len(parts) < 2 or parts[0] not in ("c", "user"):
            return None

        slug = parts[1]
        info = {
            "name": slug,
            "url": f"https://rumble.com/{parts[0]}/{slug}",
            "platform": self.name,
            "channel_id": slug,
            "thumbnail": None,
            "banner": None,
            "video_title": None,
            "video_id": None,
        }
        # The URL only gives the slug (e.g. "Bongino"); the channel page has
        # the display name used for the Plex show, the avatar and the banner
        page_info = self.extractor.extract_channel_info(info["url"])
        if page_info:
            info["name"] = page_info.get("name") or info["name"]
            info["thumbnail"] = page_info.get("thumbnail")
            info["banner"] = page_info.get("banner")
        return info

    def url_kind(self, url):
        parts = urlparse(url).path.strip("/").split("/")
        if len(parts) >= 2 and parts[0] in ("c", "user"):
            return "channel"
        if len(parts) == 1 and VIDEO_ID_RE.match("/" + parts[0]) and parts[0].endswith(".html"):
            return "video"
        return None

    def video_info(self, url):
        """The video's embedJS, which also names its channel."""
        return self.extractor.get_video_metadata(url)

    def list_videos(self, channel, limit, known):
        """
        Read the channel page and each video's embedJS (faster, bypasses
        Cloudflare). A stream that is live or yet to start is left for a
        later check, once it is a finished video.
        """
        videos = []
        for video in self.extractor.get_channel_videos(channel.url, max_videos=limit, known=known):
            if video.get("live_status") in NOT_YET:
                logger.info(f"Skipping {video['video_id']}: the stream is {video['live_status'].replace('is_', '')}")
            else:
                videos.append(video)
        return videos

    def live_status(self, channel):
        """The channel's live video, from the channel page."""
        return self.extractor.live_stream(channel.url)

    def channel_art(self, channel):
        """The avatar as poster and the page header as banner."""
        info = self.extractor.extract_channel_info(channel.url)
        if not info:
            return None, None
        return info.get("thumbnail"), info.get("banner")
