// Tributary: how loud a video is, a fifth of a second at a time, for the clip editor's tape.
// clipcut.py levels reads it with ffmpeg: a saved file once (kept under the
// data folder's sound-levels/, until the file changes), a recording's preview
// a little at a time as it grows (kept beside the preview, which goes with the
// work folder). One read runs at a time; a read that fails is not tried again
// for a while, so an editor that keeps asking does not keep a NAS busy.
const fs = require('fs');
const path = require('path');
const logger = require('../../logger');

const CACHE_DIR = 'sound-levels';
const LIVE_FILE = 'levels.json';
// Read a recording again once this much more of it is there
const LIVE_STEP_SECONDS = 6;
const RETRY_MS = 10 * 60 * 1000;
// clipcut.py levels gives a level this often, in seconds, for each channel; kept levels at another step, or
// from before the channels were read apart, are read again
const STEP = 0.2;
const EMPTY = { step: STEP, left: [], right: null, making: false, complete: false };

function createSoundLevels({ run, cacheDir, now = () => Date.now() } = {}) {
  // clipcut.py levels; resolves with its last JSON line, or rejects with its error
  const levels = run || (async (args) => {
    const recorderProcess = require('../live/recorderProcess');
    const { code, exit } = await recorderProcess.start(args, { script: 'clipcut.py' }).done;
    if (code === 0 && exit && !exit.error) return exit;
    throw new Error((exit && exit.error) || `clipcut.py levels exited with ${code}`);
  });
  const folder = () => cacheDir || path.join(require('../configModule').directoryPath, CACHE_DIR);
  const pending = new Map();
  const failed = new Map();
  // Live levels read so far, by video: { work, levels }
  const live = new Map();
  let queue = Promise.resolve();

  const readJson = async (file) => {
    try {
      return JSON.parse(await fs.promises.readFile(file, 'utf8'));
    } catch {
      return null;
    }
  };
  const writeJson = async (file, value) => {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const part = `${file}.part`;
    await fs.promises.writeFile(part, JSON.stringify(value));
    await fs.promises.rename(part, file);
  };

  // One at a time, after whatever is already running
  const start = (id, job) => {
    if (pending.has(id)) return;
    if (failed.has(id) && now() - failed.get(id) < RETRY_MS) return;
    const next = queue.then(job).then(
      () => failed.delete(id),
      (err) => {
        failed.set(id, now());
        logger.warn({ err, videoId: id }, 'Could not read the sound levels of a video');
      },
    ).finally(() => pending.delete(id));
    queue = next;
    pending.set(id, next);
  };

  // A kept read is used only when it has both channels at this step
  const usable = (kept) => kept && kept.step === STEP && Array.isArray(kept.left)
    && (kept.right === null || Array.isArray(kept.right));
  const asAnswer = (left, right) => ({ step: STEP, left, right: right ?? null });

  async function ofFile(id, source) {
    const cache = path.join(folder(), `${id}.json`);
    let stat;
    try {
      stat = await fs.promises.stat(source.path);
    } catch {
      return EMPTY;
    }
    const key = { path: source.path, size: stat.size, mtimeMs: stat.mtimeMs };
    const kept = await readJson(cache);
    if (usable(kept) && kept.path === key.path && kept.size === key.size && kept.mtimeMs === key.mtimeMs) {
      return { ...asAnswer(kept.left, kept.right), making: false, complete: true };
    }
    start(id, async () => {
      const answer = await levels(['levels', source.path]);
      await writeJson(cache, { ...key, ...asAnswer(answer.left || [], answer.right) });
    });
    return { ...EMPTY, making: pending.has(id) };
  }

  // Each read's levels from step at on, the earlier ones kept; a recording that turns stereo keeps its mono start on both sides
  const placed = (old, got, at) => {
    const out = old.slice(0, at);
    while (out.length < at) out.push(-60);
    return out.concat(got);
  };

  async function ofLive(id, source, recording) {
    const file = path.join(source.work, 'preview', LIVE_FILE);
    let known = live.get(id);
    if (!known || known.work !== source.work) {
      const kept = await readJson(file);
      known = usable(kept)
        ? { work: source.work, left: kept.left, right: kept.right }
        : { work: source.work, left: [], right: null };
      live.set(id, known);
      // Only the newest stay in memory; an older one is read back from its levels.json
      if (live.size > 20) live.delete(live.keys().next().value);
    }
    const seconds = source.seconds || 0;
    const behind = seconds - known.left.length * STEP;
    const step = recording ? LIVE_STEP_SECONDS : 1;
    // A preview without sound gives nothing: read it again only once it has grown
    if (behind >= step && seconds - (known.asked || 0) >= step) {
      start(id, async () => {
        known.asked = seconds;
        const from = known.left.length;
        const answer = await levels(['levels', '-', '--live', source.work, '--from', (from * STEP).toFixed(3)]);
        const left = Array.isArray(answer.left) ? answer.left : [];
        const right = Array.isArray(answer.right) ? answer.right : null;
        const at = typeof answer.start === 'number' ? Math.round(answer.start / STEP) : from;
        if (right || known.right) known.right = placed(known.right || known.left, right || left, at);
        known.left = placed(known.left, left, at);
        await writeJson(file, asAnswer(known.left, known.right));
      });
    }
    return {
      ...asAnswer(known.left, known.right),
      making: pending.has(id),
      complete: !recording && !pending.has(id) && behind < 1,
    };
  }

  /**
   * The levels known now of a video's sound, and whether more are being read.
   * Asking starts a read when one is due; ask again while making is true.
   * @param {number} id - The video's id
   * @param {object|null} source - clipMaker.sourceOf(video)
   * @param {boolean} recording - Whether the recording is still going on
   */
  async function get(id, source, recording = false) {
    if (!source) return EMPTY;
    if (source.mode === 'file') return ofFile(id, source);
    return ofLive(id, source, recording);
  }

  return { get };
}

module.exports = createSoundLevels();
module.exports.createSoundLevels = createSoundLevels;
module.exports.STEP = STEP;
