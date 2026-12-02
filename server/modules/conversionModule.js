// Converting downloaded videos after the fact: down to a lower resolution, or
// to audio only (MP3). The point is disk space, so the result replaces the
// original.
//
// A resolution is fetched again from the platform first (a normal manual
// download job, so it shows in the Download Manager), with overrideSettings.convert
// saying what it replaces. When that job ends, a video that came back still too
// tall, or did not come back at all (removed, private, a network error), is
// re-encoded here by helper/clipcut.py instead. Audio only is always made here.
// Conversions made here run one at a time: the NAS has no graphics chip, and a
// re-encode takes about as long as the video. Every conversion under way is a
// video_conversions row, so a restart picks it up again (resume).
const crypto = require('crypto');
const fs = require('fs').promises;
const path = require('path');
const logger = require('../logger');
const configModule = require('./configModule');
const messageEmitter = require('./messageEmitter');
const videoActivity = require('./download/videoActivity');
const recorderProcess = require('./live/recorderProcess');
const { probeVideoDimensions } = require('./resolutionTier');
const { FINAL_JOB_STATUSES } = require('./constants/jobStatuses');

const RESOLUTIONS = ['360', '480', '720', '1080', '1440', '2160'];
const AUDIO = 'audio';
const TARGETS = [...RESOLUTIONS, AUDIO];
// The owner of a video's activity entry while it waits for or runs a conversion here
const OWNER = 'convert';
const LIVE_STATES = ['recording', 'saving'];
const YOUTUBE_CHANNEL_ID = /^UC[a-zA-Z0-9_-]{22}$/;

function heightOf(row) {
  const match = /x(\d+)$/.exec(String(row.video_resolution || ''));
  return match && Number(match[1]) > 0 ? Number(match[1]) : null;
}

function videoUrl(row) {
  return row.video_url || `https://www.youtube.com/watch?v=${row.youtubeId}`;
}

/**
 * Why row cannot be converted to target, or null when it can.
 * @returns {null|'not-found'|'removed'|'no-video-file'|'busy'|'too-small'|'not-mp4'}
 */
function skipReason(row, target, { local = false } = {}) {
  if (!row) return 'not-found';
  if (row.removed) return 'removed';
  if (!row.filePath) return 'no-video-file';
  if (videoActivity.isActive(row.youtubeId) || LIVE_STATES.includes(row.live_state)) return 'busy';
  if (target === AUDIO) return null;
  const height = heightOf(row);
  if (height && height <= Number(target)) return 'too-small';
  // clipcut.py shrinks MP4s only; a re-fetch may still bring an MKV down as an MP4
  if (local && path.extname(row.filePath).toLowerCase() !== '.mp4') return 'not-mp4';
  return null;
}

/** What a conversion killed without warning (a hard stop) can leave beside the file; see clipcut.py. */
async function removeLeftovers(filePath) {
  const base = filePath.slice(0, -path.extname(filePath).length);
  await Promise.all([`${filePath}.shrink.mp4`, `${base}.mp3.part.mp3`].map((file) => fs.rm(file, { force: true })));
}

function emit(type, payload) {
  messageEmitter.emitMessage('broadcast', null, 'videos', type, payload);
}

class ConversionModule {
  constructor() {
    // Local conversions waiting here, in order: [{ id, youtubeId, target, oldSize }].
    // Each also has a video_conversions row, which is what survives a restart.
    this.queue = [];
    this.running = null;
    this.child = null;
    this.stopping = false;
    this.idle = Promise.resolve();
    // Settling re-fetches one at a time, so two jobs ending together never handle a video twice
    this.settling = Promise.resolve();
  }

  get Video() {
    return require('../models').Video;
  }

  get VideoConversion() {
    return require('../models').VideoConversion;
  }

  /**
   * Listen for the end of re-fetch jobs, and pick up the conversions a restart
   * interrupted once the jobs saved before it are back. Called once at startup.
   */
  start() {
    const jobModule = require('./jobModule');
    jobModule.onJobEnded((event) => {
      this.serially(() => this.handleJobEnded(event))
        .catch((err) => logger.error({ err, jobId: event && event.jobId }, 'Could not finish converting after a download job'));
    });
    Promise.resolve(typeof jobModule.whenReady === 'function' ? jobModule.whenReady() : null)
      .then(() => this.serially(() => this.resume()))
      .catch((err) => logger.error({ err }, 'Could not pick up the conversions under way before the restart'));
  }

  /** Stop converting here. The original is untouched until the very end, and the saved queue resumes at the next start. */
  shutdown() {
    this.stopping = true;
    this.queue = [];
    if (this.child) this.child.kill('SIGTERM');
  }

  serially(work) {
    const next = this.settling.then(work);
    this.settling = next.catch(() => {});
    return next;
  }

  /** The conversions saved before a restart: local ones queue again, re-fetches follow their (resumed) jobs. */
  async resume() {
    const saved = await this.VideoConversion.findAll({ order: [['queued_at', 'ASC'], ['id', 'ASC']] });
    const tokens = new Set();
    for (const conversion of saved) {
      videoActivity.set(OWNER, conversion.youtube_id, 'queued');
      if (conversion.state === 'fetching') {
        tokens.add(conversion.token);
      } else {
        this.queue.push({ id: conversion.video_id, youtubeId: conversion.youtube_id, target: conversion.target, oldSize: Number(conversion.old_size) || null });
      }
    }
    if (saved.length > 0) logger.info({ count: saved.length }, 'Picking up the conversions under way before the restart');
    this.pump();
    for (const token of tokens) await this.settle(token);
  }

  /**
   * Convert videos to target: a resolution ('720') or 'audio'.
   * @param {{ videoIds: number[], target: string, local?: boolean }} request
   * @returns {Promise<{ queued: number[], skipped: { id: number, reason: string }[] }>}
   */
  async convert({ videoIds, target, local = false }) {
    const rows = await this.Video.findAll({ where: { id: videoIds } });
    const underWay = new Set((await this.VideoConversion.findAll({ where: { video_id: videoIds }, attributes: ['video_id'] }))
      .map((conversion) => conversion.video_id));
    const byId = new Map(rows.map((row) => [row.id, row]));
    const here = local || target === AUDIO;
    const skipped = [];
    const eligible = [];
    for (const id of new Set(videoIds)) {
      const row = byId.get(id);
      const reason = row && underWay.has(id) ? 'busy' : skipReason(row, target, { local: here });
      if (reason) skipped.push({ id, reason });
      else eligible.push(row);
    }
    // A recorded stream's link may not lead back to the same video, so it is never fetched again
    const recorded = here ? eligible : eligible.filter((row) => row.origin === 'live');
    const fetchable = here ? [] : eligible.filter((row) => row.origin !== 'live');
    const queued = [];
    for (const row of recorded) {
      const reason = skipReason(row, target, { local: true });
      if (reason) {
        skipped.push({ id: row.id, reason });
      } else {
        await this.enqueueLocal(row, target);
        queued.push(row.id);
      }
    }
    if (fetchable.length > 0) {
      const busy = await this.refetch(fetchable, target);
      for (const row of fetchable) {
        if (busy.has(row.youtubeId)) skipped.push({ id: row.id, reason: 'busy' });
        else queued.push(row.id);
      }
    }
    return { queued, skipped };
  }

  /** Queue the download jobs that fetch rows again at target; the ids already being downloaded. */
  async refetch(rows, target) {
    const downloadModule = require('./downloadModule');
    const busy = new Set();
    const token = crypto.randomUUID();
    // A re-download into the same folder replaces the whole folder, so a row that
    // also has an MP3 asks for it again ("Video + MP3"); the rest stay video only.
    const withMp3 = rows.filter((row) => row.audioFilePath);
    const videoOnly = rows.filter((row) => !row.audioFilePath);
    const groups = [[videoOnly, null], [withMp3, 'video_mp3']].filter(([group]) => group.length > 0);
    try {
      for (const [group, audioFormat] of groups) {
        const queuedAt = new Date();
        // As the Videos page's own re-download: the channel each YouTube video belongs to, so it lands in its folder
        const videoChannelMap = Object.fromEntries(group
          .filter((row) => !row.video_url && YOUTUBE_CHANNEL_ID.test(row.channel_id || ''))
          .map((row) => [row.youtubeId, row.channel_id]));
        const admission = await downloadModule.doGroupedManualDownloads({
          body: {
            urls: group.map(videoUrl),
            ...(Object.keys(videoChannelMap).length > 0 ? { videoChannelMap } : {}),
            overrideSettings: { resolution: target, allowRedownload: true, audioFormat, convert: { token, target } },
          },
        });
        for (const id of (admission && admission.alreadyActiveIds) || []) busy.add(id);
        for (const row of group) {
          if (busy.has(row.youtubeId)) continue;
          await this.VideoConversion.create({
            video_id: row.id, youtube_id: row.youtubeId, target, state: 'fetching', token,
            old_path: row.filePath, old_size: Number(row.fileSize) || null, queued_at: queuedAt,
          });
          // Other platforms' downloads are not tracked as activity; this keeps the video busy until it settles
          videoActivity.set(OWNER, row.youtubeId, 'queued');
        }
      }
    } finally {
      // Nothing was queued (every job refused) or a later group failed: settling hands what has no job to the local queue
      if (this.liveJobsFor(token).size === 0) await this.serially(() => this.settle(token));
    }
    return busy;
  }

  /**
   * The ids of the download jobs, queued or running, that carry token: the first
   * ones, a retry made from one, or the rest of one queued again after a restart.
   * A job that ended can keep its data (an Error does), so it is not counted.
   */
  liveJobsFor(token) {
    const downloadModule = require('./downloadModule');
    const jobs = require('./jobModule').getAllJobs() || {};
    const ids = new Set();
    for (const [jobId, job] of Object.entries(jobs)) {
      if (FINAL_JOB_STATUSES.has(job.status)) continue;
      const convert = downloadModule.getOverrideSettings(job).convert;
      if (convert && convert.token === token) ids.add(jobId);
    }
    return ids;
  }

  /** jobModule.onJobEnded listener: settle every re-fetch, since the ended job no longer says which it served. */
  async handleJobEnded() {
    const fetching = await this.VideoConversion.findAll({ where: { state: 'fetching' }, attributes: ['token'] });
    for (const token of new Set(fetching.map((conversion) => conversion.token))) await this.settle(token);
  }

  /**
   * Finish every video of a re-fetch whose new file has arrived. Once no job of
   * the request is left, what never arrived is converted here from the untouched original.
   */
  async settle(token) {
    const entries = await this.VideoConversion.findAll({ where: { token, state: 'fetching' } });
    const waiting = [];
    for (const entry of entries) {
      const row = await this.Video.findByPk(entry.video_id);
      // Both times are stored to the second: a download that ended in the second the
      // conversion was queued is the one before it, so only a later one counts
      const fetched = row && row.filePath && row.last_downloaded_at
        && new Date(row.last_downloaded_at).getTime() > new Date(entry.queued_at).getTime();
      if (!row) await this.done(entry);
      else if (fetched) await this.settleFetched(row, entry);
      else waiting.push([entry, row]);
    }
    if (waiting.length === 0 || this.liveJobsFor(token).size > 0) return;
    for (const [entry, row] of waiting) {
      videoActivity.finish(OWNER, entry.youtube_id);
      if (skipReason(row, entry.target, { local: true }) === null) {
        logger.info({ videoId: row.id }, 'The smaller version could not be downloaded; converting the file here instead');
        await this.enqueueLocal(row, entry.target, { oldSize: Number(entry.old_size) || null });
      } else {
        await this.done(entry);
        this.report(row, entry.target, { error: 'The smaller version could not be downloaded, and this file cannot be converted here' });
      }
    }
  }

  async settleFetched(row, entry) {
    if (row.filePath !== entry.old_path) await this.removeOldFiles(row, entry.old_path);
    const height = heightOf(row);
    const oldSize = Number(entry.old_size) || null;
    // The platform had nothing smaller and sent the same size again
    if (height && height > Number(entry.target)) {
      await this.enqueueLocal(row, entry.target, { oldSize });
    } else {
      await this.done(entry);
      this.report(row, entry.target, { oldSize });
    }
  }

  /** A conversion has ended: its saved row and its activity go. */
  async done({ video_id: videoId, youtube_id: youtubeId }) {
    videoActivity.finish(OWNER, youtubeId);
    await this.VideoConversion.destroy({ where: { video_id: videoId } });
  }

  /**
   * Remove what a re-fetch left behind at oldPath when it landed elsewhere: the
   * old video and its same-named sidecars, and the old video's own folder once
   * it holds nothing the row still uses.
   */
  async removeOldFiles(row, oldPath) {
    if (!oldPath || !oldPath.includes(row.youtubeId)) {
      logger.warn({ videoId: row.id, oldPath }, 'Not removing the old file: its path does not name the video');
      return;
    }
    // Loaded here, like the other modules, so requiring this one at startup stays light
    const { isFileForVideo, isVideoDirectoryFor, removeDirectoryResilient } = require('./filesystem');
    const oldDir = path.dirname(oldPath);
    const stem = path.basename(oldPath, path.extname(oldPath));
    const keep = new Set([row.filePath, row.audioFilePath].filter(Boolean));
    const keepsSomething = [...keep].some((file) => path.dirname(file) === oldDir);
    try {
      if (!keepsSomething && isVideoDirectoryFor(oldDir, row.youtubeId, configModule.directoryPath)) {
        await removeDirectoryResilient(oldDir);
        return;
      }
      const files = await fs.readdir(oldDir);
      for (const file of files) {
        const full = path.join(oldDir, file);
        if (!keep.has(full) && file.startsWith(`${stem}.`) && isFileForVideo(file, row.youtubeId)) {
          await fs.rm(full, { force: true });
        }
      }
    } catch (err) {
      if (err.code !== 'ENOENT') logger.warn({ err, videoId: row.id, oldPath }, 'Could not remove the old file after converting');
    }
  }

  /** Queue a conversion here, saved first so a restart keeps it. */
  async enqueueLocal(row, target, { oldSize = Number(row.fileSize) || null } = {}) {
    if (this.running && this.running.id === row.id) return;
    if (this.queue.some((item) => item.id === row.id)) return;
    const fields = { youtube_id: row.youtubeId, target, state: 'queued', token: null, old_size: oldSize, queued_at: new Date() };
    const [saved] = await this.VideoConversion.findOrCreate({ where: { video_id: row.id }, defaults: { ...fields, old_path: row.filePath } });
    if (saved.state !== 'queued' || saved.target !== target) await saved.update(fields);
    this.queue.push({ id: row.id, youtubeId: row.youtubeId, target, oldSize });
    videoActivity.set(OWNER, row.youtubeId, 'queued');
    this.pump();
  }

  pump() {
    if (this.running || this.stopping || this.queue.length === 0) return;
    const item = this.queue.shift();
    this.running = item;
    videoActivity.set(OWNER, item.youtubeId, 'converting');
    this.idle = this.runLocal(item)
      .catch((err) => logger.error({ err, videoId: item.id }, 'Converting a video failed'))
      .finally(() => {
        this.running = null;
        this.pump();
      });
  }

  async helper(args) {
    const { child, done } = recorderProcess.start(args, { script: 'clipcut.py' });
    this.child = child;
    try {
      const { code, exit } = await done;
      if (code !== 0 || !exit || exit.error) throw new Error((exit && exit.error) || `clipcut.py exited with ${code}`);
      return exit;
    } finally {
      this.child = null;
    }
  }

  async runLocal({ id, youtubeId, target, oldSize }) {
    const conversion = { video_id: id, youtube_id: youtubeId };
    await this.VideoConversion.update({ state: 'converting' }, { where: { video_id: id } });
    const row = await this.Video.findByPk(id);
    if (!row || !row.filePath) return this.done(conversion);
    try {
      await removeLeftovers(row.filePath);
      if (target === AUDIO) await this.toAudio(row);
      else {
        const answer = await this.shrink(row, target);
        if (!answer.changed) {
          await this.done(conversion);
          return this.report(row, target, { unchanged: true, larger: answer.larger === true });
        }
      }
      await this.done(conversion);
      this.report(row, target, { oldSize });
    } catch (err) {
      // Stopped for a restart: the saved row picks it up again at the next start
      if (this.stopping) return;
      logger.warn({ err, videoId: id, target }, 'Could not convert a video; the original is kept');
      await this.done(conversion);
      this.report(row, target, { error: err.message });
    }
  }

  async shrink(row, target) {
    const hardware = (configModule.getConfig() || {}).hardwareEncoding === true;
    const answer = await this.helper(['shrink', row.filePath, target, ...(hardware ? ['--hardware'] : [])]);
    if (answer.hardwareFallback) logger.warn({ videoId: row.id, error: String(answer.hardwareFallback).slice(-300) }, 'Hardware encoding was not used; converted on the CPU');
    if (answer.changed) await row.update({ fileSize: answer.size, video_resolution: await probeVideoDimensions(row.filePath) });
    return answer;
  }

  async toAudio(row) {
    const videoPath = row.filePath;
    const mp3 = row.audioFilePath && await fs.stat(row.audioFilePath).catch(() => null);
    // A row can name an MP3 that is gone; the video is never removed without one on disk
    if (!mp3 || mp3.size === 0) {
      const out = videoPath.slice(0, -path.extname(videoPath).length) + '.mp3';
      const answer = await this.helper(['audio', videoPath, out]);
      await row.update({ audioFilePath: out, audioFileSize: answer.size });
    }
    // The row stops naming the video before it goes, so a failed delete leaves a stray file, never a missing one
    await row.update({ filePath: null, fileSize: null, video_resolution: null });
    await fs.rm(videoPath, { force: true });
  }

  report(row, target, { oldSize = null, error = null, unchanged = false, larger = false }) {
    emit('videosUpdated', { source: 'convert', updated: 1 });
    emit('videoConversionFinished', {
      videoId: row.id,
      title: row.youTubeVideoName,
      target,
      oldSize,
      newSize: target === AUDIO ? Number(row.audioFileSize) || null : Number(row.fileSize) || null,
      error,
      unchanged,
      larger,
    });
    if (!error) this.refreshMediaServers(row);
  }

  refreshMediaServers(row) {
    const file = row.filePath || row.audioFilePath;
    if (!file) return;
    const subfolder = require('./filesystem').extractSubfolderFromAbsPath(file, configModule.directoryPath);
    require('./plexModule').refreshLibrariesForSubfolders([subfolder])
      .catch((err) => logger.error({ err }, 'Failed to refresh Plex libraries'));
    require('./mediaServers/libraryRefresh').refreshAfterDownload()
      .catch((err) => logger.error({ err }, 'Failed to refresh Jellyfin/Emby libraries'));
  }
}

module.exports = new ConversionModule();
module.exports.ConversionModule = ConversionModule;
module.exports.TARGETS = TARGETS;
module.exports.skipReason = skipReason;
