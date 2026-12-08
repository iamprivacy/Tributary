// Tributary: watching a video that is not downloaded. yt-dlp finds the stream's
// addresses (the same run that reads its metadata, with the format a download
// would pick), and ffmpeg copies it into a fragmented MP4 that goes straight to
// the player. Nothing is written to disk. The addresses of a site such as
// YouTube only work for the address that asked for them, so the browser could
// not open them itself; the server relays the stream instead.
//
// The stream has no length, so a player cannot jump ahead in it; downloading the
// video gives that.
const { spawn } = require('child_process');
const logger = require('../logger');
const ChannelVideo = require('../models/channelvideo');
const ytDlpRunner = require('./ytDlpRunner');
const ytdlpCommandBuilder = require('./download/ytdlpCommandBuilder');
const platforms = require('./platforms');
const platformDownloads = require('./platforms/downloads');
const { VIDEO_ID_PATTERN, buildWatchUrl } = require('./constants/youtube');
const { BOT_CHECK_CODE } = require('./ytdlpBotCheck');

// What the player offers; any other height is refused
const HEIGHTS = [360, 480, 720, 1080];
const DEFAULT_HEIGHT = 720;
// Each open stream is an ffmpeg process and a connection to the site
const MAX_STREAMS = 3;
const RESOLVE_TIMEOUT_MS = 60 * 1000;
// Addresses stay good for hours; a few minutes covers a player asking again
const RESOLVED_TTL_MS = 5 * 60 * 1000;
const MAX_RESOLVED = 50;
// The stream must start sending within this long of ffmpeg starting
const FIRST_DATA_TIMEOUT_MS = 45 * 1000;

const resolved = new Map();
const open = new Set();

class StreamError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * The link yt-dlp opens for a video, and the other platform it is on.
 * @param {string} youtubeId - The video's id as the channel lists it
 * @returns {Promise<{url: string, platform: string|null}|null>} null when it is no listed video
 */
async function sourceFor(youtubeId) {
  const row = await ChannelVideo.findOne({ where: { youtube_id: youtubeId }, attributes: ['video_url'] });
  if (row && row.video_url) {
    const platform = platforms.platformForUrl(row.video_url);
    return platform ? { url: row.video_url, platform } : null;
  }
  return VIDEO_ID_PATTERN.test(youtubeId) ? { url: buildWatchUrl(youtubeId), platform: null } : null;
}

/**
 * yt-dlp's format choice for a player of this height: H.264 and AAC when the
 * site has them (every browser plays them), then any pair, then one combined
 * stream, then whatever there is.
 * @param {number} height
 * @returns {string}
 */
function formatSelector(height) {
  const cap = `[height<=${height}]`;
  return [
    `bv*${cap}[vcodec^=avc1]+ba[acodec^=mp4a]`,
    `bv*${cap}+ba`,
    `b${cap}`,
    'b',
  ].join('/');
}

function resolveArgs(url, platform, height) {
  const args = ytdlpCommandBuilder.buildMetadataFetchArgs(url, { skipSleepRequests: true });
  args.pop(); // the link goes last
  args.push('--no-playlist', '-f', formatSelector(height));
  if (platform) platformDownloads.adaptDownloadArgs(args, platform);
  args.push(url);
  return args;
}

const isWebAddress = (value) => typeof value === 'string' && /^https?:\/\//i.test(value);

/**
 * What ffmpeg opens, from yt-dlp's answer.
 * @param {Object} info - yt-dlp's JSON for the chosen formats
 * @returns {Array<{url: string, headers: Object, cookies: string|null, hasVideo: boolean, acodec: string|null}>}
 */
function inputsFrom(info) {
  const formats = Array.isArray(info.requested_formats) && info.requested_formats.length > 0
    ? info.requested_formats
    : [info];
  return formats.map((format) => ({
    url: format.url,
    headers: format.http_headers || info.http_headers || {},
    cookies: typeof format.cookies === 'string' && format.cookies ? format.cookies : null,
    hasVideo: Boolean(format.vcodec) && format.vcodec !== 'none',
    acodec: format.acodec && format.acodec !== 'none' ? String(format.acodec) : null,
  }));
}

function describeFailure(err) {
  const message = String((err && err.message) || '');
  if (err && err.code === BOT_CHECK_CODE) return new StreamError(502, message);
  if (ytDlpRunner.isMembersOnlyError(message)) {
    return new StreamError(403, 'This video is for channel members only. Add cookies from a member account in Settings.');
  }
  if (err && err.code === 'YTDLP_TIMEOUT') return new StreamError(504, 'The site took too long to answer');
  return new StreamError(502, 'Could not open this video\'s stream');
}

/**
 * The stream addresses of a video at a height, from yt-dlp (kept a few minutes).
 * @param {string} url
 * @param {string|null} platform
 * @param {number} height
 * @returns {Promise<Array>} the inputs ffmpeg opens
 * @throws {StreamError}
 */
async function resolveInputs(url, platform, height) {
  const key = `${height}|${url}`;
  const cached = resolved.get(key);
  if (cached && cached.expires > Date.now()) return cached.inputs;

  let info;
  try {
    info = JSON.parse(await ytDlpRunner.run(resolveArgs(url, platform, height), { timeoutMs: RESOLVE_TIMEOUT_MS }));
  } catch (err) {
    logger.warn({ err, url }, 'Could not resolve a stream to watch');
    throw describeFailure(err);
  }
  const inputs = inputsFrom(info || {});
  if (inputs.length > 2 || !inputs.every((input) => isWebAddress(input.url))) {
    throw new StreamError(502, 'This video has no stream that can be watched before it is downloaded');
  }
  if (inputs.length === 2 && !(inputs.filter((i) => i.hasVideo).length === 1 && inputs.some((i) => !i.hasVideo))) {
    throw new StreamError(502, 'This video has no stream that can be watched before it is downloaded');
  }

  if (resolved.size >= MAX_RESOLVED) resolved.delete(resolved.keys().next().value);
  resolved.set(key, { inputs, expires: Date.now() + RESOLVED_TTL_MS });
  return inputs;
}

const headerValue = (value) => String(value).replace(/[\r\n]+/g, ' ');

/**
 * ffmpeg's arguments: copy the chosen streams into fragmented MP4 on stdout.
 * Audio the browsers cannot all play (Opus, Vorbis) is made AAC, and AAC is made
 * fit for MP4 whatever container it came in.
 * @param {Array} inputs - From resolveInputs
 * @returns {string[]}
 */
function buildFfmpegArgs(inputs) {
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  for (const input of inputs) {
    const headers = { ...input.headers };
    let userAgent = null;
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === 'user-agent') {
        userAgent = headerValue(headers[name]);
        delete headers[name];
      }
    }
    const lines = Object.entries(headers).map(([name, value]) => `${headerValue(name)}: ${headerValue(value)}`);
    if (input.cookies) lines.push(`Cookie: ${headerValue(input.cookies)}`);
    args.push('-protocol_whitelist', 'http,https,tcp,tls,crypto');
    if (userAgent) args.push('-user_agent', userAgent);
    if (lines.length > 0) args.push('-headers', `${lines.join('\r\n')}\r\n`);
    args.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5', '-i', input.url);
  }

  const videoAt = inputs.findIndex((input) => input.hasVideo);
  const audioAt = inputs.length === 2 ? inputs.findIndex((input) => !input.hasVideo) : 0;
  const audio = inputs[audioAt];
  args.push('-map', `${Math.max(videoAt, 0)}:v:0?`, '-map', `${audioAt}:a:0?`, '-c:v', 'copy');
  if (audio.acodec && !/^mp4a/i.test(audio.acodec)) {
    args.push('-c:a', 'aac', '-b:a', '160k');
  } else if (audio.acodec) {
    // AAC from an HLS stream (Twitch, Kick) comes in ADTS frames, which MP4 does not take
    // as they are; the filter rewrites them, and leaves AAC already in MP4 form alone
    args.push('-c:a', 'copy', '-bsf:a', 'aac_adtstoasc');
  } else {
    args.push('-c:a', 'copy');
  }
  args.push('-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1');
  return args;
}

/**
 * Relays a video's stream to a response. Answers with a status and message when
 * the stream cannot start; once the first bytes are sent, an ended or failed
 * stream just ends the response.
 * @param {Object} params
 * @param {string} params.youtubeId
 * @param {number} [params.height]
 * @param {import('express').Response} params.res
 * @throws {StreamError} before anything is sent
 */
async function relay({ youtubeId, height, res }) {
  if (open.size >= MAX_STREAMS) {
    throw new StreamError(503, 'Too many videos are being watched at once. Close one and try again.');
  }
  const wanted = HEIGHTS.includes(height) ? height : DEFAULT_HEIGHT;
  // The slot is taken before the first await, and held while yt-dlp runs, so a burst cannot start many
  const slot = {};
  open.add(slot);
  let child = null;
  try {
    const source = await sourceFor(youtubeId);
    if (!source) throw new StreamError(404, 'Video not found');
    const inputs = await resolveInputs(source.url, source.platform, wanted);
    if (res.destroyed || res.writableEnded) return;

    await new Promise((resolve, reject) => {
      child = spawn('ffmpeg', buildFfmpegArgs(inputs), { stdio: ['ignore', 'pipe', 'pipe'] });
      let started = false;
      let errorText = '';
      const finish = () => { if (child && !child.killed) child.kill('SIGKILL'); };
      const timer = setTimeout(() => {
        if (!started) {
          finish();
          reject(new StreamError(504, 'The site took too long to start the stream'));
        }
      }, FIRST_DATA_TIMEOUT_MS);

      res.on('close', () => { clearTimeout(timer); finish(); resolve(); });
      child.stderr.on('data', (chunk) => { errorText = (errorText + chunk).slice(-2000); });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err.code === 'ENOENT' ? new StreamError(500, 'ffmpeg is not installed') : err);
      });
      child.stdout.once('data', (first) => {
        started = true;
        clearTimeout(timer);
        res.status(200).set({
          'Content-Type': 'video/mp4',
          'Cache-Control': 'no-store',
          'Accept-Ranges': 'none',
          'X-Content-Type-Options': 'nosniff',
        });
        res.write(first);
        child.stdout.pipe(res);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (started) {
          if (code !== 0 && code !== null) logger.warn({ youtubeId, code, errorText }, 'A stream to watch ended with an error');
          res.end();
          resolve();
        } else if (res.destroyed) {
          // The player went away before the first bytes; the address is still good
          resolve();
        } else {
          logger.warn({ youtubeId, code, errorText }, 'ffmpeg could not start a stream to watch');
          // A cached address that stopped working is not tried again
          resolved.delete(`${wanted}|${source.url}`);
          reject(new StreamError(502, 'Could not open this video\'s stream'));
        }
      });
    });
  } finally {
    open.delete(slot);
    if (child && !child.killed) child.kill('SIGKILL');
  }
}

module.exports = {
  HEIGHTS,
  DEFAULT_HEIGHT,
  MAX_STREAMS,
  StreamError,
  formatSelector,
  buildFfmpegArgs,
  inputsFrom,
  sourceFor,
  relay,
  _resetForTests: () => { resolved.clear(); open.clear(); },
};
