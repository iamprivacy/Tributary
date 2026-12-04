// Clips: a range of a downloaded video, or of a stream while it records or is
// being saved, cut into a file of its own in the show's Other folder, with a
// thumbnail beside it. helper/clipcut.py does the cutting as a child process
// (an exact cut can run for hours, so never platforms.runHelper); this module
// owns the clips rows, the order cuts run in and where the files go.
//
// Instant cuts (the default) copy the range and may start up to a keyframe
// early, never late; exact cuts re-encode it. A clip of a recording is cut from
// its preview (recorder.py --preview), so the save waits a while for it before
// the work folder goes (liveRecorder.waitForLiveCuts); when the preview is gone
// all the same, the clip is cut from the saved file instead.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { Channel, Clip, Video } = require('../../models');
const configModule = require('../configModule');
const storageGuard = require('../storageGuard');
const libraryRefresh = require('../mediaServers/libraryRefresh');
const MessageEmitter = require('../messageEmitter');
const { sanitizeNameLikeYtDlp } = require('../filesystem/sanitizer');
const { cutBytes, MAX_TITLE_BYTES } = require('../plexShow/episodeNumbers');
const recorderProcess = require('../live/recorderProcess');
const logger = require('../../logger');

// Plex lists every file in a show's Other folder as an extra, whatever its name.
const CLIPS_FOLDER = 'Other';
const TEMP_DIR = path.join('.recordings', 'clips');
const MIN_CLIP_SECONDS = 0.5;
// Copies are cheap; an encode takes the CPU (or the graphics chip) for itself
const COPIES_AT_ONCE = 3;
const ENCODES_AT_ONCE = 1;
const AUDIO_EXTENSIONS = ['.mp3', '.m4a', '.aac', '.opus', '.ogg', '.flac', '.wav'];
const LIVE_STATES = ['recording', 'saving'];
const RESTARTED = 'Tributary restarted while this clip was being made';
const PREVIEW_GONE = 'The preview no longer holds this part of the stream';
// The saved file's timeline runs a little behind the preview's after each
// part: a clip marked on the preview but cut from the file runs this much further
const FALLBACK_PAD_SECONDS = 2.0;
const PROBE_TIMEOUT_MS = 60 * 1000;
const PAGE_LIMIT = 200;

/** A clip that cannot be made, with the HTTP status that says why. */
class ClipError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ClipError';
    this.status = status;
  }
}

// The live recorder requires this module too: loaded on use
const recorder = () => require('../live/liveRecorder');

function formatTime(total) {
  const seconds = Math.floor(total);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** <show folder>/Other/<title> [clip-<id>].<ext>: Plex shows the name as the extra's title. */
function clipPath(showFolder, title, id, ext) {
  const name = cutBytes(sanitizeNameLikeYtDlp(title || '') || 'Clip', MAX_TITLE_BYTES).trim() || 'Clip';
  return path.join(showFolder, CLIPS_FOLDER, `${name} [clip-${id}].${ext}`);
}

const thumbnailPath = (file) => `${file.slice(0, file.length - path.extname(file).length)}.jpg`;
const isAudioFile = (file) => Boolean(file) && AUDIO_EXTENSIONS.includes(path.extname(file).toLowerCase());
const round3 = (n) => (Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null);
const iso = (date) => (date ? new Date(date).toISOString() : null);

async function exists(file) {
  try {
    await fs.promises.access(file);
    return true;
  } catch {
    return false;
  }
}

function probeSeconds(file) {
  return new Promise((resolve) => {
    execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
      { timeout: PROBE_TIMEOUT_MS }, (err, stdout) => {
        const seconds = err ? NaN : parseFloat(String(stdout).trim());
        resolve(Number.isFinite(seconds) && seconds > 0 ? seconds : null);
      });
  });
}

/** The real path of file when it lies inside the downloads folder, else null. */
async function insideDownloads(file) {
  if (!file || !configModule.directoryPath) return null;
  const real = (p) => fs.promises.realpath(p).catch(() => null);
  const root = (await real(configModule.directoryPath)) || path.resolve(configModule.directoryPath);
  const dir = await real(path.dirname(file));
  const target = (await real(file)) || (dir ? path.join(dir, path.basename(file)) : path.resolve(file));
  return target.startsWith(root + path.sep) ? target : null;
}

async function removeIfThere(file) {
  try {
    await fs.promises.unlink(file);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

/** Run at most size jobs at once; the rest wait in the order they asked. */
class Slots {
  constructor(size) {
    this.free = size;
    this.waiters = [];
  }

  /** Resolves true with a slot, or false when drop(id) took the waiter out. */
  take(id) {
    if (this.free > 0) {
      this.free -= 1;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => this.waiters.push({ id, resolve }));
  }

  give() {
    const next = this.waiters.shift();
    if (next) next.resolve(true);
    else this.free += 1;
  }

  drop(id) {
    const index = this.waiters.findIndex((waiter) => waiter.id === id);
    if (index >= 0) this.waiters.splice(index, 1)[0].resolve(false);
  }
}

class ClipMaker {
  constructor() {
    this.copies = new Slots(COPIES_AT_ONCE);
    this.encodes = new Slots(ENCODES_AT_ONCE);
    // {clip id: run promise} for every clip being made
    this.runs = new Map();
    // {clip id: the clipcut.py child cutting it}
    this.children = new Map();
    this.cancelled = new Set();
    // {clip id: video id} for clips cut from a recording's preview; the save waits for them
    this.live = new Map();
    this.stopping = false;
    // The start's sweep; a clip asked for meanwhile waits for it
    this.swept = Promise.resolve();
  }

  get tempDir() {
    return path.join(configModule.directoryPath, TEMP_DIR);
  }

  /**
   * What a clip of video is cut from: the saved file ({mode: 'file', path,
   * seconds}), a recording's preview ({mode: 'live', work, seconds}), or null.
   */
  async sourceOf(video) {
    if (!video) return null;
    const state = video.live_state;
    if (video.filePath && (state == null || state === 'completed') && await exists(video.filePath)) {
      // The file's own length: a download of a section is shorter than the video
      const seconds = (await probeSeconds(video.filePath)) || video.duration || null;
      return { mode: 'file', path: video.filePath, seconds };
    }
    if (LIVE_STATES.includes(state)) {
      const seconds = await recorder().previewSeconds(video.id);
      if (seconds) return { mode: 'live', work: recorder().workDir(video.id), seconds };
    }
    return null;
  }

  /** Start making a clip; resolves with the new row (status 'making'). Throws ClipError. */
  async make(video, { start, end, title, exact } = {}) {
    const number = (v) => ((typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) ? Number(v) : NaN);
    const from = number(start);
    let to = number(end);
    if (Number.isNaN(from) || Number.isNaN(to)) throw new ClipError('start and end must be numbers of seconds');
    if (from < 0) throw new ClipError('start must be zero or more seconds');
    if (to - from < MIN_CLIP_SECONDS) throw new ClipError('The out point must be after the in point');
    if (title != null && typeof title !== 'string') throw new ClipError('title must be text');

    const source = await this.sourceOf(video);
    if (!source) {
      if (LIVE_STATES.includes(video.live_state)) {
        throw new ClipError('This stream has no preview to clip yet. It can be clipped once it is saved, '
          + 'or once its preview has its first seconds', 409);
      }
      throw new ClipError('This video has no file to clip', 409);
    }
    if (source.seconds) {
      if (from >= source.seconds) throw new ClipError(`The in point is past the end of the video (${formatTime(source.seconds)})`);
      to = Math.min(to, source.seconds);
      if (to - from < MIN_CLIP_SECONDS) throw new ClipError('The clip is too short');
    }
    try {
      await storageGuard.assertDownloadsAllowed();
    } catch (err) {
      if (storageGuard.isPausedError(err)) throw new ClipError(err.message, 409);
      throw err;
    }

    await this.swept.catch(() => {});
    const audio = source.mode === 'file' && isAudioFile(source.path);
    const name = ((title || '').trim() || `${video.youTubeVideoName || video.youtubeId} at ${formatTime(from)}`).slice(0, 512);
    const clip = await Clip.create({
      channel_id: video.channel_id,
      video_id: video.id,
      title: name,
      start_seconds: round3(from),
      end_seconds: round3(to),
      duration: round3(to - from),
      exact: Boolean(exact) || audio,
      status: 'making',
      created_at: new Date(),
    });
    if (source.mode === 'live') this.live.set(clip.id, video.id);
    this.runs.set(clip.id, this.run(clip.id).finally(() => this.runs.delete(clip.id)));
    return clip;
  }

  /** Whether a clip still waits for or reads the video's preview. */
  cuttingFromPreview(videoId) {
    return [...this.live.values()].includes(videoId);
  }

  // ==================== Cutting ====================

  async run(clipId) {
    const live = this.live.has(clipId);
    try {
      const clip = await Clip.findByPk(clipId);
      if (!clip) return;
      const video = clip.video_id ? await Video.findByPk(clip.video_id) : null;
      if (!video) {
        await this.fail(clipId, 'The video this clip was cut from is gone');
        return;
      }
      const audio = !live && isAudioFile(video.filePath);
      const ext = audio ? 'm4a' : 'mp4';
      await fs.promises.mkdir(this.tempDir, { recursive: true });
      const out = path.join(this.tempDir, `${clipId}.${ext}`);
      const exact = clip.exact || audio;
      const hardware = exact && !audio && (configModule.getConfig() || {}).hardwareEncoding === true;
      const args = (source, end) => [
        'cut', source, out, String(clip.start_seconds), String(end),
        '--title', clip.title, '--thumbnail', path.join(this.tempDir, `${clipId}.jpg`),
        ...(exact ? ['--exact'] : []), ...(audio ? ['--audio'] : []), ...(hardware ? ['--hardware'] : []),
      ];

      let answer;
      if (live) {
        answer = await this.cut(clipId, [...args('-', clip.end_seconds), '--live', recorder().workDir(video.id)], exact);
        this.live.delete(clipId);
        if (answer.error === 'preview-gone' && !this.cancelled.has(clipId)) {
          // Saved, and its preview removed, before this clip had its turn
          const saved = await Video.findByPk(video.id);
          const file = saved && saved.live_state === 'completed' && saved.filePath;
          // Its times were moved if the saved file starts earlier (a capture from the start)
          const fresh = file && await Clip.findByPk(clipId);
          if (fresh) Object.assign(clip, { start_seconds: fresh.start_seconds, end_seconds: fresh.end_seconds });
          if (file && await exists(file)) answer = await this.cut(clipId, args(file, clip.end_seconds + FALLBACK_PAD_SECONDS), exact);
        }
      } else {
        answer = await this.cut(clipId, args(video.filePath, clip.end_seconds), exact);
      }
      if (this.cancelled.has(clipId)) return;
      if (answer.error) {
        await this.fail(clipId, answer.error === 'preview-gone' ? PREVIEW_GONE : answer.error);
        return;
      }
      if (answer.hardwareFallback) {
        logger.warn({ clipId, error: String(answer.hardwareFallback).slice(-300) },
          'Hardware encoding was asked for but not used; the clip was encoded on the CPU instead');
      }
      await this.finish(clip, video, answer, out, ext);
    } catch (err) {
      logger.error({ err, clipId }, 'Making a clip failed');
      await this.fail(clipId, err.message).catch((failErr) => logger.warn({ err: failErr, clipId }, 'Could not mark a clip failed'));
    } finally {
      this.live.delete(clipId);
      this.children.delete(clipId);
      this.cancelled.delete(clipId);
      const names = await fs.promises.readdir(this.tempDir).catch(() => []);
      await Promise.all(names.filter((name) => name.startsWith(`${clipId}.`))
        .map((name) => fs.promises.rm(path.join(this.tempDir, name), { force: true }).catch(() => {})));
    }
  }

  /** One clipcut.py run in its slot: its answer, or {error}. */
  async cut(clipId, args, exact) {
    const slots = exact ? this.encodes : this.copies;
    // Checked and queued with no await between: a cancel either sees the waiter or is seen here
    if (this.cancelled.has(clipId)) return { error: 'Stopped' };
    const granted = await slots.take(clipId);
    try {
      if (!granted || this.cancelled.has(clipId)) return { error: 'Stopped' };
      if (this.stopping) return { error: RESTARTED };
      const { child, done } = recorderProcess.start(args, { script: 'clipcut.py' });
      this.children.set(clipId, child);
      const { code, exit } = await done;
      this.children.delete(clipId);
      if (this.stopping) return { error: RESTARTED };
      if (code === 0 && exit && !exit.error) return exit;
      return { error: (exit && exit.error) || `clipcut.py exited with ${code}` };
    } finally {
      if (granted) slots.give();
    }
  }

  async finish(clip, video, answer, out, ext) {
    const channel = await Channel.findOne({ where: { channel_id: clip.channel_id } });
    const target = clipPath(recorder().showFolder(channel, video), clip.title, clip.id, ext);
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    // A clip deleted while it was being made never reaches the library
    if (this.cancelled.has(clip.id)) return;
    await fs.promises.rename(out, target);
    if (answer.thumbnail) {
      try {
        await fs.promises.rename(answer.thumbnail, thumbnailPath(target));
      } catch (err) {
        logger.warn({ err, clipId: clip.id }, 'Could not save the thumbnail of a clip');
      }
    }
    try {
      const size = Number.isFinite(answer.size) ? answer.size : (await fs.promises.stat(target)).size;
      await clip.update({
        status: 'ready', file_path: target, file_size: size, duration: round3(answer.duration),
        error_message: null, finished_at: new Date(),
      });
    } catch (err) {
      await Promise.all([target, thumbnailPath(target)].map((file) => removeIfThere(file).catch(() => {})));
      throw err;
    }
    logger.info({ clipId: clip.id, target }, 'Saved a clip');
    try {
      await libraryRefresh.refreshAfterFile(target, { force: true });
    } catch (err) {
      logger.warn({ err, clipId: clip.id }, 'Could not refresh the media server after a clip');
    }
    this.emit(clip.id, 'ready');
  }

  async fail(clipId, message) {
    const clip = await Clip.findByPk(clipId);
    if (!clip) return;
    await clip.update({ status: 'failed', error_message: String(message).slice(-500), finished_at: new Date() });
    logger.warn({ clipId, error: message }, 'A clip failed');
    this.emit(clipId, 'failed');
  }

  emit(clipId, status) {
    MessageEmitter.emitMessage('broadcast', null, 'clips', 'clipsUpdated', { clipId, status });
  }

  // ==================== Removing, restarts ====================

  /** Stop making a clip; false when it is not being made. */
  cancel(clipId) {
    if (!this.runs.has(clipId)) return false;
    this.cancelled.add(clipId);
    // One still waiting for a slot gives up its place at once
    this.copies.drop(clipId);
    this.encodes.drop(clipId);
    const child = this.children.get(clipId);
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    return true;
  }

  /** Delete a clip, its file and thumbnail; false when there is no such clip. Throws ClipError 403. */
  async delete(clipId) {
    let clip = await Clip.findByPk(clipId);
    if (!clip) return false;
    if (this.cancel(clipId)) {
      await this.runs.get(clipId);
      // It may have been saved just now
      clip = await Clip.findByPk(clipId);
      if (!clip) return true;
    }
    if (clip.file_path) {
      if (!(await insideDownloads(clip.file_path))) throw new ClipError('Access denied', 403);
      await removeIfThere(thumbnailPath(clip.file_path));
      await removeIfThere(clip.file_path);
    }
    await clip.destroy();
    return true;
  }

  /** After a start: clips the last stop left 'making' are failed, their leftovers removed. */
  sweep() {
    this.swept = (async () => {
      const [count] = await Clip.update(
        { status: 'failed', error_message: RESTARTED, finished_at: new Date() },
        { where: { status: 'making' } },
      );
      if (count) logger.info({ count }, 'Clips the last stop interrupted are marked failed');
      await fs.promises.rm(this.tempDir, { recursive: true, force: true });
    })();
    return this.swept;
  }

  /** End every cut; their rows are failed by the next start's sweep. */
  shutdown() {
    this.stopping = true;
    for (const child of this.children.values()) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    }
  }

  // ==================== Reading ====================

  /** Clips newest first, narrowed by video or channel: {clips, total}. */
  async list({ videoId, channelId, limit = 50, offset = 0 } = {}) {
    const where = {};
    if (videoId != null) where.video_id = videoId;
    if (channelId != null) where.channel_id = channelId;
    const { rows, count } = await Clip.findAndCountAll({
      where,
      order: [['created_at', 'DESC'], ['id', 'DESC']],
      limit: Math.min(PAGE_LIMIT, Math.max(1, Math.floor(limit) || 1)),
      offset: Math.max(0, Math.floor(offset) || 0),
    });
    return { clips: await this.toJson(rows), total: count };
  }

  /** A clip row (or a list of them) as the API answers it. */
  async toJson(rowOrRows) {
    const rows = Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows];
    const channelIds = [...new Set(rows.map((row) => row.channel_id))];
    const videoIds = [...new Set(rows.map((row) => row.video_id).filter((id) => id != null))];
    const channels = channelIds.length ? await Channel.findAll({ where: { channel_id: channelIds } }) : [];
    const videos = videoIds.length ? await Video.findAll({ where: { id: videoIds } }) : [];
    const channelById = new Map(channels.map((c) => [c.channel_id, c]));
    const videoById = new Map(videos.map((v) => [v.id, v]));
    // A clip outlives the video it was cut from
    const gone = videoIds.filter((id) => !videoById.has(id));
    if (gone.length) await Clip.update({ video_id: null }, { where: { video_id: gone } });
    const json = rows.map((row) => {
      const channel = channelById.get(row.channel_id);
      const video = videoById.get(row.video_id);
      return {
        id: row.id,
        channelId: row.channel_id,
        channelName: channel ? channel.uploader : null,
        videoId: video ? row.video_id : null,
        videoTitle: video ? video.youTubeVideoName : null,
        title: row.title,
        startSeconds: row.start_seconds,
        endSeconds: row.end_seconds,
        duration: row.duration,
        exact: Boolean(row.exact),
        status: row.status,
        filePath: row.file_path,
        fileSize: row.file_size == null ? null : Number(row.file_size),
        errorMessage: row.error_message,
        createdAt: iso(row.created_at),
        finishedAt: iso(row.finished_at),
      };
    });
    return Array.isArray(rowOrRows) ? json : json[0];
  }
}

module.exports = new ClipMaker();
module.exports.ClipMaker = ClipMaker;
module.exports.ClipError = ClipError;
module.exports.clipPath = clipPath;
module.exports.thumbnailPath = thumbnailPath;
module.exports.insideDownloads = insideDownloads;
module.exports.isAudioFile = isAudioFile;
module.exports.FALLBACK_PAD_SECONDS = FALLBACK_PAD_SECONDS;
module.exports.RESTARTED = RESTARTED;
