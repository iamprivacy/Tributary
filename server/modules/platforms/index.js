// Channels and videos on sites other than YouTube (Rumble, Twitch, Kick,
// Odysee, BitChute). This module answers which site a link is on and is the
// only caller of the Python helper (helper/cli.py), which reads those sites.
// YouTube never comes here: its links and channels stay on Youtarr's own path.
const path = require('path');
const { execFile } = require('child_process');
const logger = require('../../logger');
const videoEntryParser = require('../channel/videoEntryParser');

// Hosts per platform, as in the helper's providers. A subdomain counts too.
const HOSTS = {
  rumble: ['rumble.com'],
  twitch: ['twitch.tv'],
  kick: ['kick.com'],
  odysee: ['odysee.com'],
  bitchute: ['bitchute.com'],
};

// Any other site yt-dlp reads: single videos only, no channels
const GENERIC = 'generic';

// The same characters Youtarr allows in a channel id: it is built into file
// paths and links.
const CHANNEL_ID_PATTERN = /^[\p{L}\p{M}\p{N}_@.·-]+$/u;

const HELPER_TIMEOUT_MS = 2 * 60 * 1000;
const HELPER_MAX_OUTPUT = 32 * 1024 * 1024;

// The image and the tests set TRIBUTARY_HELPER; the default is the repo's own copy.
function helperPath() {
  return process.env.TRIBUTARY_HELPER || path.resolve(__dirname, '../../../helper/cli.py');
}

// YouTube's links stay on Youtarr's own path
const YOUTUBE_HOSTS = ['youtube.com', 'youtu.be', 'youtube-nocookie.com'];

const onHost = (host, hosts) => hosts.some((h) => host === h || host.endsWith(`.${h}`));

/**
 * The platform a link is on: one of HOSTS, 'generic' for an http(s) link to
 * any other named site (yt-dlp reads it; the helper refuses local and private
 * addresses), or null for YouTube and anything that is not such a link.
 * @param {string} input - A link as the user typed it
 * @returns {string|null}
 */
function platformForUrl(input) {
  if (typeof input !== 'string' || !input.trim()) return null;
  const trimmed = input.trim();
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  let host;
  try {
    host = new URL(hasScheme ? trimmed : `https://${trimmed}`).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
  for (const [platform, hosts] of Object.entries(HOSTS)) {
    if (onHost(host, hosts)) return platform;
  }
  if (onHost(host, YOUTUBE_HOSTS)) return null;
  // Only a full web link counts: a bare word or video id is YouTube's to read
  return /^https?:\/\//i.test(trimmed) && host.includes('.') ? GENERIC : null;
}

/**
 * Whether a channel row belongs to another platform than YouTube.
 * @param {Object|null} channel - Channel record
 * @returns {boolean}
 */
function isOtherPlatform(channel) {
  return Boolean(channel && channel.platform && channel.platform !== 'youtube');
}

/**
 * The channel_id Tributary stores for another platform's channel. Prefixed,
 * because Twitch and Kick both number their channels; the raw id goes into
 * platform_channel_id.
 * @param {string} platform
 * @param {string} platformChannelId
 * @returns {string|null} null when the id cannot be stored
 */
function channelIdFor(platform, platformChannelId) {
  if (!platform || platformChannelId == null || platformChannelId === '') return null;
  const id = `${platform}-${platformChannelId}`;
  return CHANNEL_ID_PATTERN.test(id) ? id : null;
}

function helperError(command, message, code, stderr) {
  const error = new Error(message);
  error.code = code;
  if (stderr) error.stderr = stderr.slice(-2000);
  logger.warn({ command, code, message }, 'Platform helper failed');
  return error;
}

/**
 * Run one helper command and return its JSON answer. Failures carry the
 * codes Youtarr's routes already map: CHANNEL_NOT_FOUND when the helper could
 * not read the link, YT_DLP_TIMEOUT, else YT_DLP_ERROR with the helper's text.
 * @param {string[]} args - Command and its arguments
 * @param {Object} [options]
 * @param {Object} [options.input] - JSON written to the helper's stdin
 * @param {number} [options.timeoutMs]
 * @returns {Promise<Object>}
 */
// The helper's own Python packages (yt-dlp, curl_cffi 0.16) come first for this
// process only: the YouTube yt-dlp binary keeps the image's PYTHONPATH.
function helperEnv() {
  const own = process.env.TRIBUTARY_HELPER_PYTHONPATH;
  if (!own) return process.env;
  return { ...process.env, PYTHONPATH: [own, process.env.PYTHONPATH].filter(Boolean).join(':') };
}

function runHelper(args, { input = {}, timeoutMs = HELPER_TIMEOUT_MS, signal } = {}) {
  const command = args[0];
  return new Promise((resolve, reject) => {
    const child = execFile('python3', [helperPath(), ...args], {
      timeout: timeoutMs,
      signal,
      maxBuffer: HELPER_MAX_OUTPUT,
      env: helperEnv(),
    },(err, stdout, stderr) => {
      let answer = null;
      try {
        answer = JSON.parse(stdout);
      } catch {
        answer = null;
      }
      if (!err && answer && typeof answer === 'object' && !answer.error) {
        return resolve(answer);
      }
      if (err && err.name === 'AbortError') {
        return reject(helperError(command, `Platform helper ${command} was cancelled`, 'ABORTED', stderr));
      }
      if (err && err.killed) {
        return reject(helperError(command, `Platform helper ${command} timed out after ${timeoutMs}ms`, 'YT_DLP_TIMEOUT', stderr));
      }
      const message = (answer && answer.error) || (stderr || (err && err.message) || 'no answer').trim().slice(-600);
      const code = /^Could not read a (channel|video)/.test(message) ? 'CHANNEL_NOT_FOUND' : 'YT_DLP_ERROR';
      return reject(helperError(command, message, code, stderr));
    });
    // The helper reads stdin to its end: always close it.
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

/**
 * The channel a link belongs to, as the helper reads it.
 * @param {string} url
 * @returns {Promise<Object>} {name, url, platform, channel_id, handle, thumbnail, ...}
 */
function readChannel(url) {
  return runHelper(['channel', url]);
}

// The helper's published_at is naive UTC ("2026-11-30T20:08:12").
function toTimestamp(value) {
  if (typeof value !== 'string' || !value) return NaN;
  const ms = Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(value) ? value : `${value}Z`);
  return ms / 1000;
}

/**
 * One listed video in the shape channelVideoWriter saves, with its real link.
 * @param {Object} video - A helper VideoInfo
 * @param {string|null} defaultRating - Channel's default rating
 * @returns {Object}
 */
function toChannelVideo(video, defaultRating) {
  const entry = {
    id: video.video_id,
    title: video.title,
    duration: video.duration,
    availability: video.availability,
    live_status: video.live_status,
    view_count: video.view_count,
  };
  const timestamp = toTimestamp(video.published_at);
  if (Number.isFinite(timestamp)) {
    entry.timestamp = timestamp;
  } else if (video.upload_date) {
    entry.upload_date = String(video.upload_date).replace(/-/g, '');
  }
  const expires = toTimestamp(video.expires_at);
  return {
    ...videoEntryParser.parseVideoMetadata(entry, defaultRating),
    // Never the YouTube thumbnail link the parser builds from an id
    thumbnail: video.thumbnail_url || null,
    video_url: video.url,
    expires_at: Number.isFinite(expires) ? new Date(expires * 1000) : null,
  };
}

/**
 * A channel's newest videos through the helper, newest first, in the form
 * channelVideoFetcher.fetchChannelVideos returns.
 * @param {Object} channel - Channel record (url, default_rating)
 * @param {number} limit - How many videos at most
 * @param {Object} [options]
 * @param {number} [options.timeoutMs]
 * @returns {Promise<{videos: Array<Object>, currentChannelUrl: null}>}
 */
function listVideos(channel, limit, options) {
  return listThrough('list', channel, limit, options);
}

/**
 * A Twitch or Kick channel's most viewed clips of the past week, in the form
 * listVideos returns.
 * @param {Object} channel - Channel record (url, default_rating)
 * @param {number} limit - How many clips at most
 * @param {Object} [options]
 * @param {number} [options.timeoutMs]
 * @returns {Promise<{videos: Array<Object>, currentChannelUrl: null}>}
 */
function listClips(channel, limit, options) {
  return listThrough('clips', channel, limit, options);
}

async function listThrough(command, channel, limit, { timeoutMs, signal } = {}) {
  const count = Math.max(1, Math.floor(Number(limit)) || 1);
  const answer = await runHelper([command, channel.url, String(count)], { timeoutMs, signal });
  const listed = Array.isArray(answer.videos) ? answer.videos : [];
  const videos = listed
    .filter((video) => video && video.video_id && video.url)
    .map((video) => toChannelVideo(video, channel.default_rating));
  // The stored channel link is kept: the helper reads the channel from it.
  return { videos, currentChannelUrl: null };
}

const CLIP_PLATFORMS = new Set(['twitch', 'kick']);

/**
 * The tabs another platform's channel has: videos, and clips on Twitch and
 * Kick when the channel includes clips.
 * @param {Object} channel - Channel record (platform, include_clips)
 * @returns {string[]}
 */
function platformTabs(channel) {
  return channel && channel.include_clips && CLIP_PLATFORMS.has(channel.platform) ? ['videos', 'clips'] : ['videos'];
}

/**
 * Videos the platform will delete first (soonest first), the rest in their
 * order: Tributary's rule for Twitch and Kick past broadcasts.
 * @param {Array<{expires_at: ?Date}>} rows
 * @returns {Array} a new array
 */
function expiringFirst(rows) {
  const expiry = (row) => (row.expires_at ? new Date(row.expires_at).getTime() : Infinity);
  return [...rows].sort((a, b) => expiry(a) - expiry(b));
}

module.exports = {
  expiringFirst,
  CHANNEL_ID_PATTERN,
  platformForUrl,
  GENERIC,
  isOtherPlatform,
  channelIdFor,
  runHelper,
  helperPath, // Tributary: the live recorder starts recorder.py beside cli.py
  helperEnv,
  readChannel,
  listVideos,
  listClips,
  platformTabs,
  toChannelVideo,
};
