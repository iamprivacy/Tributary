// Tributary: lower qualities of a live preview, for a player that asks for one.
// The preview (helper/preview.py) is a copy of the recording at the quality it
// records at. A player that picks a lower height gets the same playlist, with
// each segment re-encoded down to that height by clipcut.py scale when it is
// first asked for, and kept beside the preview under preview/h<height>/ until
// the work folder goes. Nothing is encoded unless someone watches that quality.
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

  const slot = () => {
    if (running < MAX_RUNNING) {
      running += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => waiting.push(resolve));
  };
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  };

  async function encode(source, target, height) {
    await slot();
    try {
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await scale(['scale', source, target, String(height)]);
      return target;
    } finally {
      release();
    }
  }

  /**
   * The segment name of a preview at height: its path, made now if need be, or
   * null when the preview has no such segment. Rejects when the encode failed.
   * @param {string} work - The recording's work folder
   * @param {number} height - One of HEIGHTS
   * @param {string} name - A segment's file name, already checked
   */
  async function segment(work, height, name) {
    const source = path.join(work, 'preview', name);
    const target = path.join(work, 'preview', folderFor(height), name);
    let sourceStat;
    try {
      sourceStat = await fs.promises.stat(source);
    } catch {
      return null;
    }
    try {
      // A part built again after a crash reuses its names: an older copy is stale
      const made = await fs.promises.stat(target);
      if (made.mtimeMs >= sourceStat.mtimeMs) return target;
    } catch {
      // Not made yet
    }
    if (!pending.has(target)) {
      const job = encode(source, target, height)
        .catch((err) => {
          logger.warn({ err, segment: name, height }, 'Could not make a lower quality of a preview segment');
          throw err;
        })
        .finally(() => pending.delete(target));
      pending.set(target, job);
    }
    return pending.get(target);
  }

  return { segment, HEIGHTS };
}

module.exports = createPreviewQuality();
module.exports.createPreviewQuality = createPreviewQuality;
module.exports.HEIGHTS = HEIGHTS;
