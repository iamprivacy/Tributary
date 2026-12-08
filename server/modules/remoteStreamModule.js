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
// YouTube now and then answers one lookup with its bot check and the next one
// normally, so a refused lookup is run again after each of these waits. The
// last run leaves the cookies out when the refused one had them: cookies that
// went stale are a usual cause, and most videos play without any.
const BOT_CHECK_RETRY_DELAYS_MS = [1000, 2500];
// Why a stream last failed to start is kept this long for the player to ask:
// a <video> element is only told that its request failed, never why
const FAILURE_TTL_MS = 2 * 60 * 1000;
const MAX_FAILURES = 50;

const resolved = new Map();
const pending = new Map();
const failures = new Map();
const open = new Set();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

function resolveArgs(url, platform, height, { cookiesEnabled = true } = {}) {
  const args = ytdlpCommandBuilder.buildMetadataFetchArgs(url, { skipSleepRequests: true, cookiesEnabled });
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
  if (err && err.code === BOT_CHECK_CODE) {
    const failure = new StreamError(502, message);
    failure.code = BOT_CHECK_CODE;
    return failure;
  }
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

  // Two players asking for the same video at once share one lookup
  const running = pending.get(key);
  if (running) return running;
  const lookup = lookUpInputs(key, url, platform, height).finally(() => pending.delete(key));
  pending.set(key, lookup);
  return lookup;
}

/**
 * yt-dlp's answer for a video, asked again when YouTube's bot check refused it.
 * @returns {Promise<Object>} yt-dlp's JSON
 * @throws {StreamError}
 */
async function askYtDlp(url, platform, height) {
  let cookiesEnabled = true;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const args = resolveArgs(url, platform, height, { cookiesEnabled });
      return JSON.parse(await ytDlpRunner.run(args, { timeoutMs: RESOLVE_TIMEOUT_MS }));
    } catch (err) {
      const refused = Boolean(err) && err.code === BOT_CHECK_CODE;
      if (!refused || attempt >= BOT_CHECK_RETRY_DELAYS_MS.length) {
        logger.warn({ err, url, attempts: attempt + 1 }, 'Could not resolve a stream to watch');
        throw describeFailure(err);
      }
      logger.info({ url, attempt: attempt + 1 }, 'A lookup for a stream to watch met the bot check; asking again');
      await wait(BOT_CHECK_RETRY_DELAYS_MS[attempt]);
      if (attempt + 1 === BOT_CHECK_RETRY_DELAYS_MS.length && err.usedCookies) cookiesEnabled = false;
    }
  }
}

async function lookUpInputs(key, url, platform, height) {
  const info = await askYtDlp(url, platform, height);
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
 * Starts ffmpeg on the found addresses and sends what it writes to the response.
 * Settles when the stream ends or the player goes away.
 * @param {Object} params
 * @param {Array} params.inputs - From resolveInputs
 * @param {import('express').Response} params.res
 * @param {string} params.youtubeId
 * @param {Function} params.onChild - Told the ffmpeg process, so the caller can end it
 * @throws {StreamError} before anything is sent; `addressFailed` marks addresses ffmpeg could not open
 */
function pipeStream({ inputs, res, youtubeId, onChild }) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', buildFfmpegArgs(inputs), { stdio: ['ignore', 'pipe', 'pipe'] });
    onChild(child);
    let started = false;
    let errorText = '';
    const finish = () => { if (!child.killed) child.kill('SIGKILL'); };
    const timer = setTimeout(() => {
      if (!started) {
        finish();
        reject(new StreamError(504, 'The site took too long to start the stream'));
      }
    }, FIRST_DATA_TIMEOUT_MS);

    const onClose = () => { clearTimeout(timer); finish(); resolve(); };
    res.on('close', onClose);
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
        // The next try gets its own listener; this one must not end it
        res.off('close', onClose);
        logger.warn({ youtubeId, code, errorText }, 'ffmpeg could not start a stream to watch');
        const failure = new StreamError(502, 'Could not open this video\'s stream');
        failure.addressFailed = true;
        reject(failure);
      }
    });
  });
}

const failureKey = (youtubeId, height) => `${HEIGHTS.includes(height) ? height : DEFAULT_HEIGHT}|${youtubeId}`;

/**
 * Why a video's stream last failed to start, for the player to show.
 * @param {string} youtubeId
 * @param {number} [height]
 * @returns {{message: string, code: string|null}|null} null when it did not fail lately
 */
function lastFailure(youtubeId, height) {
  const key = failureKey(youtubeId, height);
  const failure = failures.get(key);
  if (!failure) return null;
  if (failure.expires <= Date.now()) {
    failures.delete(key);
    return null;
  }
  return { message: failure.message, code: failure.code };
}

function rememberFailure(youtubeId, height, err) {
  const key = failureKey(youtubeId, height);
  failures.delete(key);
  if (failures.size >= MAX_FAILURES) failures.delete(failures.keys().next().value);
  failures.set(key, { message: err.message, code: err.code || null, expires: Date.now() + FAILURE_TTL_MS });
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
  const wanted = HEIGHTS.includes(height) ? height : DEFAULT_HEIGHT;
  // A new try starts clean: what the last one failed on is not this one's reason
  failures.delete(failureKey(youtubeId, wanted));
  if (open.size >= MAX_STREAMS) {
    const full = new StreamError(503, 'Too many videos are being watched at once. Close one and try again.');
    rememberFailure(youtubeId, wanted, full);
    throw full;
  }
  // The slot is taken before the first await, and held while yt-dlp runs, so a burst cannot start many
  const slot = {};
  open.add(slot);
  let child = null;
  try {
    const source = await sourceFor(youtubeId);
    if (!source) throw new StreamError(404, 'Video not found');
    for (let attempt = 0; ; attempt += 1) {
      const inputs = await resolveInputs(source.url, source.platform, wanted);
      if (res.destroyed || res.writableEnded) return;
      try {
        await pipeStream({ inputs, res, youtubeId, onChild: (started) => { child = started; } });
        return;
      } catch (err) {
        if (!err.addressFailed) throw err;
        // Addresses that did not open are not used again: kept ones may have gone stale, and
        // a site can hand out one that fails. A fresh lookup gets one more try before giving up.
        resolved.delete(`${wanted}|${source.url}`);
        if (attempt > 0 || res.destroyed || res.writableEnded) throw err;
        logger.info({ youtubeId }, 'Looking a stream to watch up again after its addresses did not open');
      }
    }
  } catch (err) {
    if (err instanceof StreamError) rememberFailure(youtubeId, wanted, err);
    throw err;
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
  lastFailure,
  BOT_CHECK_RETRY_DELAYS_MS,
  _resetForTests: () => { resolved.clear(); pending.clear(); failures.clear(); open.clear(); },
};
