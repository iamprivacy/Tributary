import { cleanSharedUrl } from '../../../utils/cleanSharedUrl';
import { platformOfUrl } from '../../../platforms';

// Tributary: links from any platform. youtubeId keys the list: the video ID
// for YouTube links, the cleaned link itself for every other site.
export interface ParsedUrl {
  url: string;
  youtubeId: string;
}

export interface BulkParseResult {
  valid: ParsedUrl[];
  duplicates: string[];
  invalid: string[];
  playlistLines: string[];
}

export const VIDEO_ID_PATTERN = /^[a-zA-Z0-9_-]{11}$/;

function extractVideoId(raw: string): string | null {
  let trimmed = raw.trim();
  if (!trimmed) return null;

  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    trimmed = `https://${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const hostname = parsed.hostname.replace(/^www\./i, '').toLowerCase();
  const pathSegments = parsed.pathname.split('/').filter(Boolean);

  const isYoutubeDomain =
    hostname === 'youtube.com' ||
    hostname === 'm.youtube.com' ||
    hostname === 'music.youtube.com';

  if (hostname === 'youtu.be') {
    const candidate = pathSegments[0];
    if (candidate && VIDEO_ID_PATTERN.test(candidate)) {
      return candidate;
    }
    return null;
  }

  if (!isYoutubeDomain) return null;

  if (pathSegments[0] === 'watch') {
    const candidate = parsed.searchParams.get('v');
    if (candidate && VIDEO_ID_PATTERN.test(candidate)) {
      return candidate;
    }
  } else if (
    pathSegments[0] === 'shorts' ||
    pathSegments[0] === 'embed' ||
    pathSegments[0] === 'live'
  ) {
    const candidate = pathSegments[1];
    if (candidate && VIDEO_ID_PATTERN.test(candidate)) {
      return candidate;
    }
  }

  return null;
}

function isPlaylistUrl(line: string): boolean {
  return /[?&]list=|\/playlist\b/i.test(line);
}

// A cleaned http(s) link with a real host name, or null
function webLink(line: string): string | null {
  const cleaned = cleanSharedUrl(line);
  try {
    const url = new URL(/^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`);
    return url.hostname.includes('.') ? url.toString() : null;
  } catch {
    return null;
  }
}

export const isYoutubeLink = (line: string) => /(^|[/.])(youtube\.com|youtu\.be)\b/i.test(line);

// The link and its list key: YouTube video links become a plain watch link
// (no playlist or start time), other links are cleaned of tracking tags.
// Null when the line is not a video link Tributary can take.
export function parseVideoLink(line: string): ParsedUrl | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (isYoutubeLink(trimmed)) {
    const videoId = extractVideoId(trimmed);
    return videoId ? { url: `https://www.youtube.com/watch?v=${videoId}`, youtubeId: videoId } : null;
  }
  const url = webLink(trimmed);
  // Tributary: the platforms the server supports and any other site yt-dlp reads
  return url && platformOfUrl(url) ? { url, youtubeId: url } : null;
}

export function parseVideoUrls(
  text: string,
  existingIds: Set<string>
): BulkParseResult {
  const lines = text
    .split(/[\n\r]+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const valid: ParsedUrl[] = [];
  const duplicates: string[] = [];
  const invalid: string[] = [];
  const playlistLines: string[] = [];
  const seenIds = new Set<string>();

  for (const line of lines) {
    if (isYoutubeLink(line) && isPlaylistUrl(line) && !extractVideoId(line)) {
      playlistLines.push(line);
      continue;
    }

    const parsed = parseVideoLink(line);
    if (!parsed) {
      invalid.push(line);
      continue;
    }

    if (existingIds.has(parsed.youtubeId) || seenIds.has(parsed.youtubeId)) {
      duplicates.push(line);
      continue;
    }

    seenIds.add(parsed.youtubeId);
    valid.push(parsed);
  }

  return { valid, duplicates, invalid, playlistLines };
}
