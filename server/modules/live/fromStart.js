// Captures a live stream from its start with yt-dlp (--live-from-start), beside
// its live recording and in that recording's work folder. Never through the
// download queue: that runs one yt-dlp at a time in a shared temp folder.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const configModule = require('../configModule');
const ytdlpCommandBuilder = require('../download/ytdlpCommandBuilder');
const { spawnYtDlp } = require('../ytdlpProcess');
const logger = require('../../logger');

const FOLDER = 'fromstart';
// The stream's start, written beside the capture so a save after a restart can judge it
const START_FILE = 'stream-start';
// yt-dlp can start a live stream from its beginning on these sites only (Twitch
// when the channel keeps its past broadcasts)
const PLATFORMS = ['youtube', 'twitch'];
// Parallel fragments while catching up: measured to leave the live recording's pace alone
const FRAGMENTS = 4;
const TAIL_LINES = 20;

const folder = (work) => path.join(work, FOLDER);

// With no resolution (a live recording's default): the tallest video there is,
// whatever its codec (YouTube's 1440p and 2160p live are VP9 only), with M4A
// sound when there is some, then the best combined format (Twitch's).
// With one: the downloads' choice of separate video and audio, then the best
// combined one up to the resolution, never above it
function format(resolution, codec) {
  if (!resolution) return 'bestvideo+bestaudio[ext=m4a]/bestvideo+bestaudio/best';
  const res = resolution;
  const separate = ytdlpCommandBuilder.buildFormatString(res, codec).split('/').filter((choice) => choice.startsWith('bestvideo'));
  return [...separate, `best[height<=${res}]`, 'worst'].join('/');
}

function args(dir, url, resolution) {
  const config = configModule.getConfig() || {};
  return [
    // shortcut: no cookies and no cookie retry, so a members-only stream gets no capture; add the cookie retry if asked for
    ...ytdlpCommandBuilder.buildCommonArgs(config, { skipSleepRequests: true, cookiesEnabled: false, rateLimitConnections: FRAGMENTS }),
    // After the common temp path: yt-dlp takes the last one, so nothing leaves the work folder
    '--paths', dir, '--paths', `temp:${dir}`,
    '-f', format(resolution, config.videoCodec),
    ...ytdlpCommandBuilder.buildFormatSortArgs(),
    '--live-from-start', '-N', String(FRAGMENTS), '--no-playlist', '--newline',
    '-o', 'capture.%(ext)s',
    url,
  ];
}

/**
 * Start capturing url from its start (streamStartedAt, a Date) into <work>/fromstart.
 * @returns {{child: import('child_process').ChildProcess, done: Promise<{code: number|null, tail: string[]}>}}
 */
function start(work, url, resolution, streamStartedAt) {
  const dir = folder(work);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, START_FILE), String(Math.floor(streamStartedAt.getTime() / 1000)));
  const child = spawnYtDlp(args(dir, url, resolution), { stdio: ['ignore', 'pipe', 'pipe'] });
  const tail = [];
  const keep = (line) => {
    tail.push(line);
    if (tail.length > TAIL_LINES) tail.shift();
  };
  // Drained so yt-dlp never stalls on a full pipe; the tail says why a capture failed
  readline.createInterface({ input: child.stdout }).on('line', keep);
  readline.createInterface({ input: child.stderr }).on('line', keep);
  const done = new Promise((resolve) => {
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      resolve({ code, tail });
    };
    child.on('error', (err) => {
      logger.error({ err }, 'Could not run yt-dlp to capture a stream from its start');
      finish(null);
    });
    child.on('close', (code) => finish(code));
  });
  return { child, done };
}

/** Ask a capture to stop: yt-dlp then merges what it has. */
function stop(child, signal = 'SIGINT') {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill(signal);
  } catch (err) {
    logger.warn({ err }, 'Could not stop a capture from the start');
  }
}

/**
 * The capture's file, or null: the merged file, else the one file yt-dlp was
 * still writing (Twitch's, which ffmpeg keeps readable). A capture cut off
 * by a crash leaves only fragments, which are not a file.
 */
function captureFile(work) {
  let names;
  try {
    names = fs.readdirSync(folder(work));
  } catch {
    return null;
  }
  const whole = names.filter((name) => name.startsWith('capture.') && !/-Frag\d+$/.test(name) && !/\.f\d+\./.test(name)
    && !/\.(ytdl|temp\..*)$/.test(name));
  const pick = whole.find((name) => !name.endsWith('.part')) || whole.find((name) => name.endsWith('.part'));
  return pick ? path.join(folder(work), pick) : null;
}

/** When the captured stream began (Unix seconds), as written at its start, or null. */
function streamStart(work) {
  try {
    const seconds = Number(fs.readFileSync(path.join(folder(work), START_FILE), 'utf8'));
    return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
  } catch {
    return null;
  }
}

/** Remove what a capture left, before a fresh one. */
function clear(work) {
  fs.rmSync(folder(work), { recursive: true, force: true });
}

module.exports = { PLATFORMS, start, stop, captureFile, streamStart, clear, args, format };
