// Tributary: lower qualities of a live preview, for a player that asks for one.
// The preview (helper/preview.py) is a copy of the recording at the quality it
// records at. A player that picks a lower height gets the same playlist, with
// each segment re-encoded down to that height (H.264 in MPEG-TS) by clipcut.py
// scale when it is first asked for, and kept beside the preview under
// preview/h<height>/ until the work folder goes. Nothing is encoded unless
// someone watches that quality. A fragmented-MP4 segment (pNNN_NNNNN.m4s, after
// its part's pNNN_init.mp4) is listed at a lower quality as pNNN_NNNNN.ts.
const fs = require('fs');
const path = require('path');
const logger = require('../../logger');
const recorderProcess = require('./recorderProcess');

// What the player offers below the source; any other height is refused
const HEIGHTS = [1080, 720, 480, 360];
// Each encode keeps a core or two busy; a NAS has few
const MAX_RUNNING = 2;

const folderFor = (height) => `h${height}`;

function createPreviewQuality({ run } = {}) {
  // clipcut.py scale; resolves with its last JSON line, or rejects with its error
  const scale = run || (async (args) => {
    const { code, exit } = await recorderProcess.start(args, { script: 'clipcut.py' }).done;
    if (code === 0 && exit && !exit.error) return exit;
    throw new Error((exit && exit.error) || `clipcut.py scale exited with ${code}`);
  });
  const pending = new Map();
  const waiting = [];
  let running = 0;

  // Resolves true when an encode may start, or false when nobody wants it any more
  const slot = (wanted) => {
    if (running < MAX_RUNNING) {
      running += 1;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => waiting.push({ resolve, wanted }));
  };
  // Oldest first, so a second player is not starved by one scrubbing through many
  const release = () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      if (next.wanted()) return next.resolve(true);
      next.resolve(false);
    }
    running -= 1;
  };

  async function encode(source, target, height, init, wanted) {
    if (!(await slot(wanted))) return null;
    try {
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await scale(['scale', source, target, String(height), ...(init ? ['--init', init] : [])]);
      return target;
    } finally {
      release();
    }
  }

  /**
   * The segment name of a preview at height: its path, made now if need be, or
   * null when the preview has no such segment or every asker left before its
   * encode started. Rejects when the encode failed.
   * @param {string} work - The recording's work folder
   * @param {number} height - One of HEIGHTS
   * @param {string} name - A segment's file name, already checked
   * @param {AbortSignal} [signal] - Aborts when the asker goes away; without it, always wanted
   */
  async function segment(work, height, name, signal) {
    let source = path.join(work, 'preview', name);
    const target = path.join(work, 'preview', folderFor(height), name);
    let init = null;
    let sourceStat;
    try {
      sourceStat = await fs.promises.stat(source);
    } catch {
      // A fragmented-MP4 segment, listed here under its MPEG-TS name
      const fragment = /^(p\d{3})_\d{5}\.ts$/.exec(name);
      if (!fragment) return null;
      source = path.join(work, 'preview', name.replace(/\.ts$/, '.m4s'));
      init = path.join(work, 'preview', `${fragment[1]}_init.mp4`);
      try {
        sourceStat = await fs.promises.stat(source);
        await fs.promises.stat(init);
      } catch {
        return null;
      }
    }
    try {
      // A part built again after a crash reuses its names: an older copy is stale
      const made = await fs.promises.stat(target);
      if (made.mtimeMs >= sourceStat.mtimeMs) return target;
    } catch {
      // Not made yet
    }
    if (signal && signal.aborted) return null;
    let entry = pending.get(target);
    if (!entry) {
      entry = { askers: 0 };
      // A waiting encode every asker left is passed over (null); one already running finishes
      entry.job = encode(source, target, height, init, () => entry.askers > 0)
        .catch((err) => {
          logger.warn({ err, segment: name, height }, 'Could not make a lower quality of a preview segment');
          throw err;
        })
        // In the same turn as a pass-over, so the next ask starts a fresh encode
        .finally(() => pending.delete(target));
      pending.set(target, entry);
    }
    entry.askers += 1;
    if (signal) signal.addEventListener('abort', () => { entry.askers -= 1; }, { once: true });
    return entry.job;
  }

  return { segment, HEIGHTS };
}

module.exports = createPreviewQuality();
module.exports.createPreviewQuality = createPreviewQuality;
module.exports.HEIGHTS = HEIGHTS;
