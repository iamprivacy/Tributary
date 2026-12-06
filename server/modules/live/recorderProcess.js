// Runs helper/recorder.py (step: live recording) as a child process. A part of
// a stream can run for hours, so there is no timeout and no output buffer:
// stdout is read line by line as JSON. Never use platforms.runHelper here.
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const logger = require('../../logger');
const { helperPath, helperEnv } = require('../platforms');

function recorderPath(script = 'recorder.py') {
  return path.join(path.dirname(helperPath()), script);
}

/**
 * Start recorder.py with args.
 * @param {string[]} args
 * @param {Object} [options]
 * @param {function(Object): void} [options.onLine] - Called with every JSON line
 * @param {string} [options.script] - A helper script beside cli.py (clips run clipcut.py)
 * @returns {{child: import('child_process').ChildProcess, done: Promise<{code: number|null, exit: Object|null}>}}
 *   done resolves when the child has closed: its exit code and its last JSON
 *   line, or exit null when it died without one (SIGKILL, OOM, python3 missing)
 */
function start(args, { onLine, script = 'recorder.py', env = {} } = {}) {
  const child = spawn('python3', [recorderPath(script), ...args], {
    env: { ...helperEnv(), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let last = null;
  const lines = readline.createInterface({ input: child.stdout });
  lines.on('line', (text) => {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    last = parsed;
    if (!onLine) return;
    try {
      onLine(parsed);
    } catch (err) {
      logger.warn({ err }, 'Live recorder line handler failed');
    }
  });
  // Drained so the child never stalls on a full pipe; recorder.py logs there.
  child.stderr.on('data', (chunk) => logger.debug({ recorder: String(chunk).trim().slice(-500) }, 'Live recorder log'));

  const done = new Promise((resolve) => {
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      resolve({ code, exit: last });
    };
    child.on('error', (err) => {
      logger.error({ err }, 'Could not run the live recorder');
      finish(null);
    });
    // close comes after stdout has ended, so every line has been read
    child.on('close', (code) => finish(code));
  });
  return { child, done };
}

/** Ask a running recorder.py to close its part and print its exit line. */
function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill('SIGINT');
  } catch (err) {
    logger.warn({ err }, 'Could not stop the live recorder');
  }
}

/**
 * Record one part. The last line is {event: 'exit', code, seconds, bytes, stopped, tail, authRefused?}.
 * With preview, recorder.py also builds the seekable preview under <work>/preview/.
 * twitchAuth is a Twitch sign-in token, for its 1440p streams. ytdlpArgs are
 * the yt-dlp options (IP family, proxy) YouTube's 1440p and 2160p are looked up with.
 * @returns {{child, done}} See start
 */
function record(work, url, quality, onProgress, { preview = false, twitchAuth = null, ytdlpArgs = null } = {}) {
  const args = ['record', work, url, quality || ''];
  if (preview) args.push('--preview');
  const { child, done } = start(args, {
    // In the environment, not the arguments: a process list shows those
    env: {
      ...(twitchAuth ? { TRIBUTARY_TWITCH_AUTH: twitchAuth } : {}),
      ...(ytdlpArgs ? { TRIBUTARY_YTDLP_ARGS: JSON.stringify(ytdlpArgs) } : {}),
    },
    onLine: (line) => {
      if (line.event === 'progress' && onProgress) onProgress(line);
    },
  });
  // A recorder killed after a progress line has no exit line either
  return { child, done: done.then(({ code, exit }) => ({ code, exit: exit && exit.event === 'exit' ? exit : null })) };
}

/**
 * Join the parts into target, or copy prefer (a capture from the stream's
 * start) there when it is as long. Resolves with recorder.py's answer:
 * {parts, size, duration, source?, offset?, shifts?, preferReadable?} or {error}.
 */
async function join(work, target, { audioOnly = false, metadata = null, prefer = null, preferStart = null } = {}) {
  const args = ['join', work, target];
  if (audioOnly) args.push('--audio-only');
  if (metadata) args.push('--metadata', JSON.stringify(metadata));
  if (prefer) args.push('--prefer', prefer);
  // When the stream began (Unix seconds): the capture must reach where the recording ended
  if (prefer && Number.isFinite(preferStart)) args.push('--prefer-start', String(preferStart));
  const { code, exit } = await start(args).done;
  if (code === 0 && exit && !exit.error) return exit;
  return { error: (exit && exit.error) || `recorder.py join exited with ${code}` };
}

module.exports = { start, stop, record, join, recorderPath };
