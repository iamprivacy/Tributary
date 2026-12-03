// Live recording (YouTube, Rumble, Twitch, Kick). Every liveCheckMinutes the helper is
// asked which followed channels with "record live" on are live; each new stream
// becomes a videos row (origin 'live') at once and helper/recorder.py records
// it in numbered parts under <downloads>/.recordings/<row id>/. A part that
// ends while the stream is still live is followed by the next one; after a
// restart or a kill the next check resumes the row, or saves it when the
// stream has ended. Saving joins the parts into the channel's show folder,
// named like any other episode. This module owns every bit of state (rows and
// the in-memory recordings); the helper only writes files.
const fs = require('fs');
const https = require('https');
const path = require('path');
const { Channel, Video } = require('../../models');
const configModule = require('../configModule');
const storageGuard = require('../storageGuard');
const archiveModule = require('../archiveModule');
const nfoGenerator = require('../nfoGenerator');
const libraryRefresh = require('../mediaServers/libraryRefresh');
const videoPersistence = require('../videoPersistence');
const MessageEmitter = require('../messageEmitter');
const { buildChannelPath, resolveEffectiveSubfolder } = require('../filesystem/pathBuilder');
const { sanitizeNameLikeYtDlp } = require('../filesystem/sanitizer');
const plexEpisodes = require('../plexShow/episodeNumbers');
const episodeLookup = require('../plexShow/episodeLookup');
const { isPlexShowMode } = require('../plexShow/layout');
const { runHelper } = require('../platforms');
const recorderProcess = require('./recorderProcess');
const logger = require('../../logger');

const LIVE_PLATFORMS = ['youtube', 'rumble', 'twitch', 'kick'];
// The prefix yt-dlp writes the platform's VOD under in the download archive
// (its extractor key, lower-cased: Youtube, RumbleEmbed, TwitchVod, KickVOD).
// A YouTube stream's video id is its VOD's, so Youtarr's channel run skips it.
const VOD_ARCHIVE_PREFIX = { youtube: 'youtube', rumble: 'rumbleembed', twitch: 'twitchvod', kick: 'kickvod' };
const WORK_DIR = '.recordings';
const THUMBNAIL = 'thumbnail.jpg';
// Each Rumble channel costs two page fetches: the helper's 2-minute default is too short
const LIVE_STATUS_TIMEOUT_MS = 10 * 60 * 1000;
// A part that ends this soon while the stream is live is a failed start;
// after MAX_QUICK_RESTARTS in a row the next check tries again
const QUICK_PART_MS = 60 * 1000;
const MAX_QUICK_RESTARTS = 3;
const SHUTDOWN_WAIT_MS = 10 * 1000;
const THUMBNAIL_TIMEOUT_MS = 20 * 1000;
const UNFINISHED_STATES = ['recording', 'saving'];
// How long a save waits for clips still cutting from the preview, and how often it looks
const CLIP_WAIT_MS = 60 * 1000;
const CLIP_POLL_MS = 1000;

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

// The helper's times are naive UTC ISO ("2026-12-01T18:00:00")
function parseUtc(value) {
  if (!value || typeof value !== 'string') return null;
  const date = new Date(/(Z|[+-]\d\d:?\d\d)$/i.test(value) ? value : `${value}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

const yyyymmdd = (date) => date.toISOString().slice(0, 10).replace(/-/g, '');

function channelSummary(channel) {
  return channel ? { id: channel.channel_id, name: channel.uploader, platform: channel.platform } : null;
}

function helperChannel(channel) {
  // A YouTube channel's own id is its UC... id; other platforms keep theirs in platform_channel_id
  const channelId = channel.platform === 'youtube' ? channel.channel_id : channel.platform_channel_id;
  return { id: channel.id, platform: channel.platform, url: channel.url, channel_id: channelId };
}

// shortcut: saved as the platform serves it (jpg or webp) under .jpg, no redirects; convert when a player refuses one
function downloadThumbnail(url, dest) {
  return new Promise((resolve) => {
    if (!/^https:\/\//i.test(url || '')) return resolve(false);
    const fail = () => {
      fs.rm(dest, { force: true }, () => resolve(false));
    };
    const request = https.get(url, { timeout: THUMBNAIL_TIMEOUT_MS }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return resolve(false);
      }
      const out = fs.createWriteStream(dest);
      res.on('error', fail);
      out.on('error', fail);
      out.on('finish', () => resolve(true));
      res.pipe(out);
    });
    const timer = setTimeout(() => request.destroy(new Error('timeout')), THUMBNAIL_TIMEOUT_MS);
    timer.unref();
    request.on('close', () => clearTimeout(timer));
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', fail);
  });
}

class LiveRecorder {
  constructor() {
    // {videoId: {state: 'recording'|'saving', child, done, bytes, recordingSince,
    //  partStarted, quickRestarts, channel, thumbnailUrl, streamStartedAt}}
    this.active = new Map();
    // Recordings stop() was asked to end; outlives a part's entry, so a stop
    // that lands while one part has ended and the next is being decided holds
    this.stopAsked = new Set();
    // Stream ids already logged as waiting for a slot or for the storage guard
    this.waiting = new Set();
    // Recordings whose streamlink keeps exiting at once, already logged
    this.startFailed = new Set();
    // {channel_id: {channel, info}} from the last check
    this.live = new Map();
    this.lastCheck = null;
    this.checking = false;
    this.stopping = false;
    this.timer = null;
    this.intervalMinutes = null;
    this.shutdownPromise = null;
    this.clipWaitMs = CLIP_WAIT_MS;
    this.clipPollMs = CLIP_POLL_MS;
  }

  workDir(videoId) {
    return path.join(configModule.directoryPath, WORK_DIR, String(videoId));
  }

  /** Seconds the recording's preview holds so far (its EXTINF total), or null without one. */
  async previewSeconds(videoId) {
    let text;
    try {
      text = await fs.promises.readFile(path.join(this.workDir(videoId), 'preview', 'index.m3u8'), 'utf8');
    } catch {
      return null;
    }
    let total = 0;
    for (const match of text.matchAll(/^#EXTINF:([\d.]+)/gm)) total += Number(match[1]);
    return Math.round(total * 1000) / 1000;
  }

  settings() {
    const config = configModule.getConfig() || {};
    return {
      checkMinutes: clamp(config.liveCheckMinutes, 1, 60, 2),
      maxRecordings: clamp(config.liveMaxRecordings, 1, 10, 3),
    };
  }

  recordingCount() {
    return [...this.active.values()].filter((entry) => entry.state === 'recording').length;
  }

  quality(channel) {
    return (channel && channel.video_quality) || (configModule.getConfig() || {}).preferredResolution || '';
  }

  emitProgress(videoId, entry) {
    MessageEmitter.emitMessage('broadcast', null, 'live', 'recordingProgress', {
      videoId,
      state: entry.state,
      bytes: entry.bytes || 0,
      recordingSince: entry.recordingSince ? entry.recordingSince.toISOString() : null,
    });
  }

  // The activity panel refetches the status on this
  emitUpdated() {
    MessageEmitter.emitMessage('broadcast', null, 'live', 'recordingsUpdated', {});
  }

  async liveStatus(channels) {
    return runHelper(['live-status'], {
      input: { channels: channels.map(helperChannel), cookies: configModule.getCookiesPath() || null },
      timeoutMs: LIVE_STATUS_TIMEOUT_MS,
    });
  }

  // ==================== Checking for live streams ====================

  async check() {
    if (this.stopping || this.checking) return;
    this.checking = true;
    try {
      await this._check();
    } catch (err) {
      logger.error({ err }, 'Live check failed');
    } finally {
      this.checking = false;
    }
  }

  async _check() {
    const channels = await Channel.findAll({ where: { enabled: true, record_live: true, platform: LIVE_PLATFORMS } });
    const rows = await Video.findAll({ where: { origin: 'live', live_state: UNFINISHED_STATES } });
    // A 'saving' row with nobody saving it was cut off mid-join: the join runs again
    const orphans = rows.filter((row) => !this.active.has(row.id));

    const byChannelId = new Map(channels.map((channel) => [channel.channel_id, channel]));
    const orphanChannelIds = [...new Set(orphans.map((row) => row.channel_id))].filter((id) => !byChannelId.has(id));
    if (orphanChannelIds.length > 0) {
      for (const channel of await Channel.findAll({ where: { channel_id: orphanChannelIds } })) {
        byChannelId.set(channel.channel_id, channel);
      }
    }
    const toAsk = [...byChannelId.values()].filter((channel) => LIVE_PLATFORMS.includes(channel.platform));
    let answer = { live: {}, errors: {} };
    if (toAsk.length > 0) {
      try {
        answer = await this.liveStatus(toAsk);
      } catch (err) {
        logger.warn({ err }, 'Could not check which channels are live');
        return;
      }
    }
    const liveNow = new Map();
    const unknown = new Set();
    for (const channel of toAsk) {
      const key = String(channel.id);
      if (answer.errors && answer.errors[key]) {
        logger.warn({ channel: channel.uploader, error: answer.errors[key] }, 'Could not check whether a channel is live');
        unknown.add(channel.channel_id);
        continue;
      }
      const info = answer.live && answer.live[key];
      if (info && info.stream_id) liveNow.set(channel.channel_id, info);
    }
    this.live = new Map([...liveNow].map(([channelId, info]) => [channelId, { channel: byChannelId.get(channelId), info }]));
    this.lastCheck = new Date();

    // The VOD can show up after the stream started (Kick)
    for (const row of rows) {
      if (row.live_state !== 'recording' || row.vod_id) continue;
      const info = liveNow.get(row.channel_id);
      if (!info || String(info.stream_id) !== row.stream_id || !info.vod_id) continue;
      await this.learnVod(row, info, byChannelId.get(row.channel_id));
    }

    for (const row of orphans) {
      if (this.stopping) return;
      if (unknown.has(row.channel_id) || this.active.has(row.id)) continue;
      const channel = byChannelId.get(row.channel_id);
      const info = liveNow.get(row.channel_id);
      const resume = row.live_state === 'recording' && info && String(info.stream_id) === row.stream_id
        && channel && channel.enabled && channel.record_live && LIVE_PLATFORMS.includes(channel.platform);
      if (resume) {
        logger.info({ videoId: row.id, channel: channel.uploader }, 'Resuming a live recording');
        this.startPart(row.id, { channel, info });
      } else {
        this.saveSoon(row.id, channel);
      }
    }

    const { maxRecordings } = this.settings();
    for (const channel of channels) {
      const info = liveNow.get(channel.channel_id);
      if (!info) continue;
      const streamId = String(info.stream_id);
      const known = await Video.findOne({ where: { channel_id: channel.channel_id, stream_id: streamId }, attributes: ['id'] });
      if (known) continue;
      if (this.recordingCount() >= maxRecordings) {
        this.wait(channel, streamId, 'every recording slot is in use');
        continue;
      }
      try {
        await storageGuard.assertDownloadsAllowed();
      } catch (err) {
        this.wait(channel, streamId, storageGuard.isPausedError(err) ? 'downloads are paused for storage' : err.message);
        continue;
      }
      if (this.stopping) return;
      try {
        await this.begin(channel, info);
        this.waiting.delete(streamId);
      } catch (err) {
        logger.error({ err, channel: channel.uploader, streamId }, 'Could not start a live recording');
      }
    }
  }

  // Leave a live stream for a later check, saying why once
  wait(channel, streamId, reason) {
    if (this.waiting.has(streamId)) return;
    this.waiting.add(streamId);
    logger.info({ channel: channel.uploader, streamId, reason }, 'Not recording a live stream yet');
  }

  async learnVod(row, info, channel) {
    const changes = { vod_id: info.vod_id };
    if (info.vod_url) changes.video_url = info.vod_url;
    // With 'keep' the VOD is downloaded as a row of its own: the id stays free for it
    const keep = channel && channel.live_vod === 'keep';
    if (!keep && row.youtubeId === `live-${row.stream_id}`) changes.youtubeId = info.vod_id;
    try {
      await row.update(changes);
    } catch (err) {
      // The VOD has a row of its own already: keep the recording's id
      logger.warn({ err, videoId: row.id }, 'Could not give a recording its VOD id');
      delete changes.youtubeId;
      await row.update(changes);
    }
  }

  showFolder(channel, row) {
    const name = (channel && channel.folder_name)
      || sanitizeNameLikeYtDlp((channel && channel.uploader) || row.youTubeChannelName || 'Live');
    const subfolder = resolveEffectiveSubfolder(channel ? channel.sub_folder : null, configModule.getDefaultSubfolder());
    return buildChannelPath(configModule.directoryPath, subfolder, name);
  }

  async begin(channel, info) {
    const streamId = String(info.stream_id);
    const started = parseUtc(info.started_at) || new Date();
    const keep = channel.live_vod === 'keep';
    const youtubeId = (!keep && info.vod_id) || `live-${streamId}`;
    const title = (info.title || `${channel.uploader} live`).slice(0, 255);
    const plexEpisode = await episodeLookup.assignForVideo({
      id: youtubeId,
      timestamp: Math.floor(started.getTime() / 1000),
      showFolder: this.showFolder(channel, { youTubeChannelName: channel.uploader }),
    });
    const row = await Video.create(videoPersistence.prepareVideoDataForSave({
      youtubeId,
      youTubeChannelName: channel.uploader,
      youTubeVideoName: title,
      originalDate: yyyymmdd(started),
      channel_id: channel.channel_id,
      video_url: info.vod_url || info.url,
      origin: 'live',
      stream_id: streamId,
      vod_id: info.vod_id || null,
      live_state: 'recording',
      removed: false,
      media_type: 'video',
      plex_episode: plexEpisode,
    }, true));
    logger.info({ videoId: row.id, channel: channel.uploader, title }, 'Recording a live stream');
    const work = this.workDir(row.id);
    fs.mkdirSync(work, { recursive: true });
    // The live preview changes as the stream goes on: keep the first
    await downloadThumbnail(info.thumbnail_url, path.join(work, THUMBNAIL));
    this.startPart(row.id, { channel, info });
    return row;
  }

  // ==================== Running parts ====================

  startPart(videoId, { channel, info }, quickRestarts = 0) {
    if (this.stopAsked.has(videoId)) return this.save(videoId);
    const work = this.workDir(videoId);
    fs.mkdirSync(work, { recursive: true });
    const previous = this.active.get(videoId) || {};
    const entry = {
      state: 'recording',
      bytes: previous.bytes || 0,
      recordingSince: previous.recordingSince || new Date(),
      partStarted: Date.now(),
      quickRestarts,
      channel: channelSummary(channel),
      thumbnailUrl: info.thumbnail_url || previous.thumbnailUrl || null,
      streamStartedAt: parseUtc(info.started_at) || previous.streamStartedAt || null,
    };
    this.active.set(videoId, entry);
    this.emitUpdated();
    const preview = (configModule.getConfig() || {}).livePreview !== false;
    const { child, done } = recorderProcess.record(work, info.url, this.quality(channel), (line) => {
      entry.bytes = line.bytes || entry.bytes;
      this.emitProgress(videoId, entry);
    }, { preview });
    entry.child = child;
    entry.done = done;
    entry.finished = done
      .then((result) => this.afterPart(videoId, entry, result))
      .catch((err) => {
        // Not left as recording with nobody watching: the next check resumes or saves it
        logger.error({ err, videoId }, 'Watching a live recording failed');
        this.forget(videoId);
      });
    return entry.finished;
  }

  async afterPart(videoId, entry, { exit }) {
    entry.child = null;
    if (exit && Number.isFinite(exit.bytes)) entry.bytes = exit.bytes;
    // Left as recording: the next start resumes or saves it
    if (this.stopping) return;
    if (this.stopAsked.has(videoId)) return this.save(videoId);

    // The part ended on its own (or the recorder died without an exit line):
    // the stream is over, or the connection dropped
    const row = await Video.findByPk(videoId);
    if (!row) return this.forget(videoId);
    const channel = await Channel.findOne({ where: { channel_id: row.channel_id } });
    let info = null;
    if (channel && LIVE_PLATFORMS.includes(channel.platform)) {
      try {
        const answer = await this.liveStatus([channel]);
        const error = answer.errors && answer.errors[String(channel.id)];
        if (error) throw new Error(error);
        info = (answer.live && answer.live[String(channel.id)]) || null;
      } catch (err) {
        logger.warn({ err, videoId }, 'Could not check whether a recorded channel is still live');
        if (this.stopAsked.has(videoId)) return this.save(videoId);
        // The next check resumes or saves it
        return this.forget(videoId);
      }
    }
    if (this.stopping) return;
    // A stop asked for during the live check ends the recording here
    if (this.stopAsked.has(videoId)) return this.save(videoId);
    const stillLive = info && String(info.stream_id) === row.stream_id
      && channel.enabled && channel.record_live;
    if (!stillLive) {
      // "Not live" can be a page that loaded without its live item (Rumble): the next check resumes or saves it
      const askAgain = !info && channel && channel.enabled && channel.record_live;
      return askAgain ? this.forget(videoId) : this.save(videoId);
    }

    const quick = Date.now() - entry.partStarted < QUICK_PART_MS;
    const restarts = quick ? entry.quickRestarts + 1 : 0;
    if (!quick) this.startFailed.delete(videoId);
    if (restarts >= MAX_QUICK_RESTARTS) {
      if (!this.startFailed.has(videoId)) {
        this.startFailed.add(videoId);
        logger.warn({ videoId, channel: channel.uploader, tail: (exit && exit.tail) || [] },
          `Streamlink stopped ${MAX_QUICK_RESTARTS} times in a row right after starting; trying again at the next check`);
      }
      return this.forget(videoId);
    }
    logger.info({ videoId, channel: channel.uploader }, 'A recording part ended while the stream is live; recording the next part');
    return this.startPart(videoId, { channel, info }, restarts);
  }

  forget(videoId) {
    this.active.delete(videoId);
    this.stopAsked.delete(videoId);
    this.emitUpdated();
  }

  // ==================== Saving ====================

  saveSoon(videoId, channel) {
    if (this.active.has(videoId)) return null;
    this.active.set(videoId, { state: 'saving', bytes: 0, recordingSince: null, channel: channelSummary(channel) });
    return this.save(videoId);
  }

  async save(videoId) {
    const entry = this.active.get(videoId) || { bytes: 0, recordingSince: null };
    entry.state = 'saving';
    entry.child = null;
    this.active.set(videoId, entry);
    this.emitUpdated();
    this.startFailed.delete(videoId);
    const work = this.workDir(videoId);
    try {
      await this.saveRow(videoId, entry, work);
    } catch (err) {
      logger.error({ err, videoId, folder: work }, 'Saving a live recording failed; its parts are kept');
      try {
        await Video.update({ live_state: 'failed' }, { where: { id: videoId } });
      } catch (updateErr) {
        logger.warn({ err: updateErr, videoId }, 'Could not mark a live recording failed');
      }
    } finally {
      this.forget(videoId);
    }
  }

  async saveRow(videoId, entry, work) {
    const row = await Video.findByPk(videoId);
    if (!row) {
      await fs.promises.rm(work, { recursive: true, force: true });
      return;
    }
    await row.update({ live_state: 'saving' });
    this.emitProgress(videoId, entry);
    const channel = await Channel.findOne({ where: { channel_id: row.channel_id } });
    const config = configModule.getConfig() || {};
    const showFolder = this.showFolder(channel, row);
    const stem = plexEpisodes.episodeStem(path.basename(showFolder), row.plex_episode, row.youTubeVideoName, row.youtubeId);
    // shortcut: recordings always use the episode stem; Youtarr's mode only drops the Season folder, upgrade when a recording must follow the filename template
    const folder = isPlexShowMode(config) ? path.join(showFolder, plexEpisodes.seasonFolder(row.plex_episode)) : showFolder;
    const target = path.join(folder, `${stem}.mp4`);
    const date = row.originalDate && /^\d{8}$/.test(row.originalDate)
      ? `${row.originalDate.slice(0, 4)}-${row.originalDate.slice(4, 6)}-${row.originalDate.slice(6, 8)}`
      : null;
    await this.waitForLiveCuts(videoId);
    const result = await recorderProcess.join(work, target, {
      metadata: { title: row.youTubeVideoName, show: (channel && channel.uploader) || row.youTubeChannelName, date },
    });
    if (result.error) {
      await row.update({ live_state: 'failed' });
      logger.error({ videoId, folder: work, error: result.error }, 'Could not save a live recording; its parts are kept');
      entry.state = 'failed';
      this.emitProgress(videoId, entry);
      return;
    }
    const changes = { filePath: target, fileSize: result.size, live_state: 'completed' };
    if (Number.isFinite(result.duration)) changes.duration = Math.round(result.duration);
    await row.update(videoPersistence.prepareVideoDataForSave(changes, false));

    try {
      await fs.promises.rename(path.join(work, THUMBNAIL), path.join(folder, `${stem}.jpg`));
    } catch (err) {
      if (err.code !== 'ENOENT') logger.warn({ err, videoId }, 'Could not move a recording thumbnail');
    }
    if (config.writeVideoNfoFiles) {
      const uploader = (channel && channel.uploader) || row.youTubeChannelName;
      nfoGenerator.writeVideoNfoFile(target, {
        id: row.youtubeId,
        title: row.youTubeVideoName,
        upload_date: row.originalDate,
        uploader,
        channel: uploader,
        webpage_url: row.video_url,
        duration: changes.duration,
      });
    }
    const prefix = channel && VOD_ARCHIVE_PREFIX[channel.platform];
    if (prefix && channel.live_vod !== 'keep' && !row.youtubeId.startsWith('live-')) {
      await archiveModule.addVideoToArchive(row.youtubeId, prefix);
    }
    await libraryRefresh.refreshAfterFile(target);
    await fs.promises.rm(work, { recursive: true, force: true });
    logger.info({ videoId, target }, 'Saved a live recording');
    entry.state = 'completed';
    this.emitProgress(videoId, entry);
  }

  // Clips marked on the preview are cut from it (the saved file's timeline can
  // run a little behind it); one still cutting after the bound is cut from the file
  async waitForLiveCuts(videoId) {
    const clipMaker = require('../clips/clipMaker');
    const deadline = Date.now() + this.clipWaitMs;
    let logged = false;
    while (clipMaker.cuttingFromPreview(videoId) && Date.now() < deadline) {
      if (!logged) {
        logger.info({ videoId }, 'Waiting for clips cut from the preview before saving a recording');
        logged = true;
      }
      await new Promise((resolve) => setTimeout(resolve, this.clipPollMs));
    }
  }

  // ==================== Control ====================

  /** Stop a recording and save what it has; false when it is not recording. */
  stop(videoId) {
    const entry = this.active.get(videoId);
    if (!entry || entry.state !== 'recording') return false;
    this.stopAsked.add(videoId);
    // The exit path saves; between parts there is no child and startPart saves
    recorderProcess.stop(entry.child);
    return true;
  }

  /** Let every part close its file; rows stay recording for the next start to resume. */
  shutdown() {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    const waits = [];
    for (const entry of this.active.values()) {
      if (entry.state === 'recording' && entry.child) {
        recorderProcess.stop(entry.child);
        waits.push(entry.done);
      }
    }
    let timer;
    const bound = new Promise((resolve) => {
      timer = setTimeout(resolve, SHUTDOWN_WAIT_MS);
      timer.unref();
    });
    this.shutdownPromise = Promise.race([Promise.allSettled(waits), bound]).then(() => clearTimeout(timer));
    return this.shutdownPromise;
  }

  async status() {
    const ids = [...this.active.keys()];
    const rows = ids.length > 0 ? await Video.findAll({ where: { id: ids }, raw: true }) : [];
    const recordings = await Promise.all(rows.map(async (row) => {
      const entry = this.active.get(row.id) || {};
      return {
        videoId: row.id,
        title: row.youTubeVideoName,
        url: row.video_url,
        thumbnailUrl: entry.thumbnailUrl || null,
        channel: entry.channel || { id: row.channel_id, name: row.youTubeChannelName, platform: null },
        state: entry.state,
        streamStartedAt: entry.streamStartedAt ? entry.streamStartedAt.toISOString() : null,
        recordingSince: entry.recordingSince ? entry.recordingSince.toISOString() : null,
        bytes: entry.bytes || 0,
        plexEpisode: row.plex_episode,
        previewSeconds: await this.previewSeconds(row.id),
      };
    }));
    const recordingChannels = new Set(recordings.filter((r) => r.state === 'recording').map((r) => r.channel.id));
    const live = [...this.live.values()].filter(({ channel }) => channel).map(({ channel, info }) => {
      const startedAt = parseUtc(info.started_at);
      return {
        channel: channelSummary(channel),
        title: info.title || null,
        startedAt: startedAt ? startedAt.toISOString() : null,
        url: info.url,
        recording: recordingChannels.has(channel.channel_id),
        waiting: this.waiting.has(String(info.stream_id)),
      };
    });
    return {
      recordings,
      live,
      recordingCount: recordings.filter((r) => r.state === 'recording').length,
      maxRecordings: this.settings().maxRecordings,
      lastCheck: this.lastCheck ? this.lastCheck.toISOString() : null,
    };
  }

  /** Check now, then every liveCheckMinutes (re-read when the config changes). */
  start() {
    if (this.timer || this.stopping) return;
    const schedule = () => {
      const { checkMinutes } = this.settings();
      if (this.stopping || checkMinutes === this.intervalMinutes) return;
      if (this.timer) clearInterval(this.timer);
      this.intervalMinutes = checkMinutes;
      this.timer = setInterval(() => this.check(), checkMinutes * 60 * 1000);
      this.timer.unref();
    };
    schedule();
    configModule.onConfigChange(schedule);
    this.check();
  }
}

module.exports = new LiveRecorder();
module.exports.LiveRecorder = LiveRecorder;
module.exports.VOD_ARCHIVE_PREFIX = VOD_ARCHIVE_PREFIX;
module.exports.LIVE_PLATFORMS = LIVE_PLATFORMS;
