// Live recording (YouTube, Rumble, Twitch, Kick). Every liveCheckMinutes the helper is
// asked which followed channels with "record live" on are live (and, in a pass
// of its own that records nothing, which of the other followed channels are,
// for the Live page); each new stream
// becomes a videos row (origin 'live') at once and helper/recorder.py records
// it in numbered parts under <downloads>/.recordings/<row id>/. A part that
// ends while the stream is still live is followed by the next one; after a
// restart or a kill the next check resumes the row, or saves it when the
// stream has ended. Saving joins the parts into the channel's show folder,
// named like any other episode. This module owns every bit of state (rows and
// the in-memory recordings); the helper only writes files.
//
// A stream can also be watched without being recorded: the same row, parts and
// preview, marked live_watch, under an id no listing knows. When the watch
// ends (Stop, nobody looking for a while, a restart) the row and its work
// folder are deleted and nothing is joined; Keep clears the mark and it is a
// recording from where the watching began.
const fs = require('fs');
const https = require('https');
const path = require('path');
const { Channel, Clip, Video } = require('../../models');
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
const { runHelper, platformForUrl, GENERIC } = require('../platforms');
const recorderProcess = require('./recorderProcess');
const fromStart = require('./fromStart');
const ytdlpCommandBuilder = require('../download/ytdlpCommandBuilder');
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
// Capture from the start: "late" recordings began this far into the stream
const LATE_START_MS = 5 * 60 * 1000;
const FROM_START_MODES = ['off', 'manual', 'late', 'all'];
const YOUTUBE_WATCH = /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/;
const STREAM_PAGE_TIMEOUT_MS = 20 * 1000;
// The Live page asks for a fresh check when it opens: at most this often
const REFRESH_MS = 30 * 1000;
// A stream page now and then comes without its start: asked again at this many checks
const START_TRIES = 5;
// A capture still catching up when its stream ends is given this long to finish;
// one asked to stop this long to merge what it has
const CAPTURE_FINISH_MS = 60 * 60 * 1000;
const CAPTURE_MERGE_MS = 5 * 60 * 1000;
// Where clips go: Plex lists the show's Other folder as its extras
const EXTRAS_FOLDER = 'Other';
// A watch no page has asked about for this long stops by itself; looked at this often
const WATCH_IDLE_MS = 10 * 60 * 1000;
const WATCH_TICK_MS = 60 * 1000;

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

// A refusal the route answers with as it is worded
function refuse(status, message) {
  return Object.assign(new Error(message), { status });
}

// Whether a recording should go on: one asked for by hand and a watch always
// do, the rest follow the channel's "record live" switch
function wanted(row, channel) {
  return Boolean(row.live_manual || row.live_watch || (channel && channel.enabled && channel.record_live));
}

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
    // {videoId: {state, child, done, bytes, recordingSince, partStarted,
    //  quickRestarts, channel, thumbnailUrl, streamStartedAt}}. state is
    // 'recording' or 'saving'; a watch can also be 'ended' (its stream is over,
    // held until it is kept or stopped) or 'stopping' (being thrown away)
    this.active = new Map();
    // {videoId: {seenAt, info}}: the streams watched, not recorded, in this run.
    // A watch row that is not here was left by a restart and is thrown away.
    this.watches = new Map();
    this.watchIdleMs = WATCH_IDLE_MS;
    this.watchTimer = null;
    // Recordings stop() was asked to end; outlives a part's entry, so a stop
    // that lands while one part has ended and the next is being decided holds
    this.stopAsked = new Set();
    // Stream ids already logged as waiting for a slot or for the storage guard
    this.waiting = new Set();
    // Recordings whose streamlink keeps exiting at once, already logged
    this.startFailed = new Set();
    // Channel ids a recording is being started for, so a request and the
    // check cannot both begin the same stream
    this.starting = new Set();
    // {channel_id: {channel, info}} from the last check: channels with "record
    // live" on, and the other followed channels
    this.live = new Map();
    this.liveOthers = new Map();
    this.lastCheck = null;
    this.checkStartedAt = null;
    this.checking = false;
    this.checkingOthers = false;
    // The live channel ids last broadcast
    this.liveAnnounced = '';
    this.stopping = false;
    this.timer = null;
    this.intervalMinutes = null;
    this.shutdownPromise = null;
    this.clipWaitMs = CLIP_WAIT_MS;
    this.clipPollMs = CLIP_POLL_MS;
    // {videoId: {state: 'capturing'|'done'|'failed', child, done, stopping}}: the
    // stream captured from its start, beside the recording's parts
    this.captures = new Map();
    // {videoId: tries} for recordings whose stream start could not be read yet
    this.startUnknown = new Map();
    this.captureFinishMs = CAPTURE_FINISH_MS;
    this.captureMergeMs = CAPTURE_MERGE_MS;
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
      fromStart: FROM_START_MODES.includes(config.liveFromStart) ? config.liveFromStart : 'manual',
      fromStartHours: clamp(config.liveFromStartHours, 1, 120, 12),
    };
  }

  // A watch takes no slot from the recordings
  recordingCount() {
    return [...this.active].filter(([videoId, entry]) => entry.state === 'recording' && !this.watches.has(videoId)).length;
  }

  // The channel's own quality when it has one, else the best the stream offers
  // ('' = best). The default resolution for downloads does not cap a live recording.
  quality(channel) {
    return (channel && channel.video_quality) || '';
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

  async liveStatus(channels, { cookies = configModule.getCookiesPath() || null } = {}) {
    return runHelper(['live-status'], {
      input: { channels: channels.map(helperChannel), cookies },
      timeoutMs: LIVE_STATUS_TIMEOUT_MS,
    });
  }

  // ==================== Checking for live streams ====================

  // Two passes side by side, each skipped while its last run is still going:
  // a long look at every followed channel never delays the recordings
  async check() {
    this.checkStartedAt = Date.now();
    await Promise.all([
      this.pass('checking', () => this._check()),
      this.pass('checkingOthers', () => this._checkOthers()),
    ]);
  }

  /** A check for the Live page opening, unless one began in the last REFRESH_MS. */
  checkSoon() {
    if (this.checkStartedAt && Date.now() - this.checkStartedAt < REFRESH_MS) return null;
    return this.check();
  }

  async pass(flag, run) {
    if (this.stopping || this[flag]) return;
    this[flag] = true;
    try {
      await run();
    } catch (err) {
      logger.error({ err }, 'Live check failed');
    } finally {
      this[flag] = false;
    }
    // The Live page and its count follow who is live; said once per change,
    // whichever pass saw it
    const now = this.liveChannelIds();
    if (now !== this.liveAnnounced) {
      this.liveAnnounced = now;
      this.emitUpdated();
    }
  }

  liveChannelIds() {
    return [...new Set([...this.live.keys(), ...this.liveOthers.keys()])].sort().join('\n');
  }

  // Followed channels that are not recorded: asked only so the Live page can
  // show them. Nothing here starts, resumes or saves a recording.
  // shortcut: asked at the same rhythm as the recorded channels; slow this pass down when a site starts refusing the requests
  async _checkOthers() {
    const channels = await Channel.findAll({ where: { enabled: true, record_live: false, platform: LIVE_PLATFORMS } });
    if (channels.length === 0) {
      this.liveOthers = new Map();
      return;
    }
    let answer;
    try {
      // Without cookies: looking needs no account
      answer = await this.liveStatus(channels, { cookies: null });
    } catch (err) {
      logger.warn({ err }, 'Could not check which other followed channels are live');
      return;
    }
    const next = new Map();
    for (const channel of channels) {
      const key = String(channel.id);
      if (answer.errors && answer.errors[key]) {
        // Not known this time: shown as it was
        const previous = this.liveOthers.get(channel.channel_id);
        if (previous) next.set(channel.channel_id, previous);
        continue;
      }
      const info = answer.live && answer.live[key];
      if (info && info.stream_id) next.set(channel.channel_id, { channel, info });
    }
    this.liveOthers = next;
  }

  async _check() {
    const channels = await Channel.findAll({ where: { enabled: true, record_live: true, platform: LIVE_PLATFORMS } });
    const rows = await Video.findAll({ where: { origin: 'live', live_state: UNFINISHED_STATES } });
    // A 'saving' row with nobody saving it was cut off mid-join: the join runs again
    const orphans = rows.filter((row) => !this.active.has(row.id));
    await this.captureStorageCheck();
    await this.retryUnknownStarts();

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
      // A watch left by a restart: nobody is looking at it any more
      if (row.live_watch && !this.watches.has(row.id)) {
        this.saveSoon(row.id, channel);
        continue;
      }
      const info = liveNow.get(row.channel_id);
      const resume = row.live_state === 'recording' && info && String(info.stream_id) === row.stream_id
        && channel && LIVE_PLATFORMS.includes(channel.platform) && wanted(row, channel);
      if (resume) {
        logger.info({ videoId: row.id, channel: channel.uploader }, 'Resuming a live recording');
        this.startPart(row.id, { channel, info });
        this.reachBackSoon(row, channel, info);
      } else {
        this.saveSoon(row.id, channel);
      }
    }

    const { maxRecordings } = this.settings();
    for (const channel of channels) {
      const info = liveNow.get(channel.channel_id);
      if (!info) continue;
      const streamId = String(info.stream_id);
      const known = await Video.findOne({
        where: { channel_id: channel.channel_id, stream_id: streamId }, attributes: ['id', 'live_watch'],
      });
      if (known) {
        // Watched when "record live" was switched on: it is a recording from here on
        if (known.live_watch && this.watches.has(known.id)) {
          await this.keep(known.id, { manual: false, live: { channel, info } })
            .catch((err) => logger.warn({ err, videoId: known.id }, 'Could not keep a watched stream as a recording'));
        }
        continue;
      }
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
      // A request is starting this channel's stream right now
      if (this.starting.has(channel.channel_id)) continue;
      this.starting.add(channel.channel_id);
      try {
        await this.begin(channel, info);
        this.waiting.delete(streamId);
      } catch (err) {
        logger.error({ err, channel: channel.uploader, streamId }, 'Could not start a live recording');
      } finally {
        this.starting.delete(channel.channel_id);
      }
    }
  }

  // ==================== Recording on request ====================

  /**
   * The channel a pasted link belongs to, as a row: a followed channel's own,
   * or one made unfollowed the way a single video's channel is. A YouTube
   * stream's own link also gives the stream itself: a channel with several
   * streams shows one of them, or none, on its live page.
   * @param {string} url - a stream's or a channel's link
   * @returns {Promise<{channel: Object|null, pasted: Object|null}>}
   */
  async channelForLink(url) {
    // Loaded here: these reach most of the app, which the recorder's own start does not need
    const channelModule = require('../channelModule');
    const platform = platformForUrl(url);
    if (platform === GENERIC) throw refuse(400, 'Live recording works on YouTube, Rumble, Twitch and Kick.');
    let channelLink = url;
    let pasted = null;
    if (platform) {
      const answer = await runHelper(['platform', url]);
      channelLink = answer.url;
      if (answer.kind !== 'channel') channelLink = (await runHelper(['video', answer.url])).channel_url;
    } else {
      const { normalizeUrlToVideoId } = require('../youtubeUrlParser');
      let video = null;
      try {
        video = normalizeUrlToVideoId(url);
      } catch {
        // Not a video link: read as the channel's, without the /live page it may end in
        channelLink = url.trim().replace(/\/live\/?(\?.*)?$/i, '');
      }
      if (video) {
        let metadata;
        try {
          metadata = await require('../videoValidationModule').fetchVideoMetadata(video.canonicalUrl);
        } catch (err) {
          // A coded failure (a bot check) is already worded for the user
          if (err.code) throw err;
          throw refuse(502, 'YouTube did not return this stream. It may have ended; the server log has the reason.');
        }
        if (metadata.live_status !== 'is_live' && metadata.is_live !== true) throw refuse(409, 'This link is not a stream that is on air.');
        channelLink = metadata.channel_id;
        const startedAt = Number(metadata.release_timestamp || metadata.timestamp);
        pasted = {
          stream_id: video.id,
          title: metadata.title || null,
          started_at: Number.isFinite(startedAt) && startedAt > 0 ? new Date(startedAt * 1000).toISOString() : null,
          thumbnail_url: metadata.thumbnail || null,
          url: video.canonicalUrl,
          vod_id: video.id,
          vod_url: video.canonicalUrl,
        };
      }
    }
    if (!channelLink) throw refuse(400, 'Could not tell which channel this link belongs to.');
    const found = await channelModule.getChannelInfo(channelLink, false, false, {}, { skipTabDetection: true });
    return { channel: await Channel.findOne({ where: { channel_id: found.id } }), pasted };
  }

  /**
   * Record a stream now, whatever else is downloading or recording: asked for
   * by link or by a followed channel's id. The recording slots do not hold it
   * back; the storage guard does. With `watch` the stream is only watched:
   * recorded the same way, and thrown away when the watch ends unless it is kept.
   * @param {{url?: string, channelId?: string, watch?: boolean}} request
   * @returns {Promise<Object>} the recording's videos row
   * @throws an error with a status for a refusal worded for the user
   */
  async recordNow({ url, channelId, watch = false }) {
    const { channel, pasted } = channelId
      ? { channel: await Channel.findOne({ where: { channel_id: channelId } }), pasted: null }
      : await this.channelForLink(url);
    if (!channel) throw refuse(404, 'Channel not found.');
    if (!LIVE_PLATFORMS.includes(channel.platform)) {
      throw refuse(400, 'Live recording works on YouTube, Rumble, Twitch and Kick.');
    }
    if (this.starting.has(channel.channel_id)) throw refuse(409, `${channel.uploader} is already starting.`);
    this.starting.add(channel.channel_id);
    try {
      // shortcut: when a part of a pasted stream ends, the channel's live page decides whether it goes on; a stream that page does not show is saved there. Upgrade by asking about the stream by its own id.
      let info = pasted;
      if (!info) {
        const answer = await this.liveStatus([channel]);
        const error = answer.errors && answer.errors[String(channel.id)];
        if (error) throw refuse(502, `Could not check whether ${channel.uploader} is live: ${error}`);
        info = answer.live && answer.live[String(channel.id)];
      }
      if (!info || !info.stream_id) throw refuse(409, `${channel.uploader} is not live right now.`);

      const streamId = String(info.stream_id);
      const stream = { channel_id: channel.channel_id, stream_id: streamId };
      let known = await Video.findOne({ where: { ...stream, live_state: UNFINISHED_STATES } });
      if (known && known.live_watch && !this.watches.has(known.id)) {
        // A watch left by a restart, not thrown away yet: done here, and the stream starts afresh
        await this.saveSoon(known.id, channel);
        known = null;
      }
      if (known) {
        const state = (this.active.get(known.id) || {}).state;
        if (known.live_watch) {
          // Record on a watched stream keeps it
          if (!watch) return this.keep(known.id, { live: { channel, info } });
          // Held as ended, or left without a recorder by a failed check, and on air after all: the watch goes on
          if (!state || state === 'ended') {
            await known.update({ live_state: 'recording' });
            this.startPart(known.id, { channel, info });
          }
          return known;
        }
        // Watch on a stream that is being recorded opens the recording
        if (!watch && !known.live_manual) await known.update({ live_manual: true });
        // Left without a recorder (a restart): picked up here instead of at the next check
        if (!this.active.has(known.id) && known.live_state === 'recording') {
          this.startPart(known.id, { channel, info });
          this.reachBackSoon(known, channel, info);
        }
        return known;
      }
      // Stopped or ended earlier and still on air: recorded again, as an episode of its own
      const again = Boolean(await Video.findOne({ where: stream, attributes: ['id'] }));
      try {
        await storageGuard.assertDownloadsAllowed();
      } catch (err) {
        if (storageGuard.isPausedError(err)) {
          throw refuse(409, `Downloads are paused for storage. Free up space to ${watch ? 'watch' : 'record'}.`);
        }
        throw err;
      }
      const row = await this.begin(channel, info, watch ? { watch: true } : { manual: true, again });
      // Shown as live at once, in the pass that asks about this channel
      (channel.enabled && channel.record_live ? this.live : this.liveOthers).set(channel.channel_id, { channel, info });
      return row;
    } finally {
      this.starting.delete(channel.channel_id);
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

  // The id a recording is saved under: its VOD's, so the platform's own video
  // is not downloaded as well, unless the channel keeps both
  recordingId(channel, streamId, vodId) {
    return (channel.live_vod !== 'keep' && vodId) || `live-${streamId}`;
  }

  episodeFor(channel, youtubeId, started) {
    return episodeLookup.assignForVideo({
      id: youtubeId,
      timestamp: Math.floor(started.getTime() / 1000),
      showFolder: this.showFolder(channel, { youTubeChannelName: channel.uploader }),
    });
  }

  async begin(channel, info, { manual = false, again = false, watch = false } = {}) {
    const streamId = String(info.stream_id);
    // A second recording of one stream starts now and cannot share the first one's id
    const started = (!again && parseUtc(info.started_at)) || new Date();
    const stamp = Date.now().toString(36);
    // A watch has an id no listing knows, and no episode number, until it is kept
    let youtubeId = this.recordingId(channel, streamId, info.vod_id);
    if (again) youtubeId = `live-${streamId}-${stamp}`;
    if (watch) youtubeId = `watch-${streamId}-${stamp}`;
    const title = (info.title || `${channel.uploader} live`).slice(0, 255);
    const plexEpisode = watch ? null : await this.episodeFor(channel, youtubeId, started);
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
      live_manual: manual,
      live_watch: watch,
      removed: false,
      media_type: 'video',
      plex_episode: plexEpisode,
    }, true));
    if (watch) this.watches.set(row.id, { seenAt: Date.now(), info });
    logger.info({ videoId: row.id, channel: channel.uploader, title }, watch ? 'Watching a live stream' : 'Recording a live stream');
    const work = this.workDir(row.id);
    fs.mkdirSync(work, { recursive: true });
    // The live preview changes as the stream goes on: keep the first
    await downloadThumbnail(info.thumbnail_url, path.join(work, THUMBNAIL));
    this.startPart(row.id, { channel, info });
    this.reachBackSoon(row, channel, info);
    return row;
  }

  // ==================== Capturing from the start ====================

  reachBackSoon(row, channel, info) {
    this.reachBack(row, channel, info).catch((err) => logger.error({ err, videoId: row.id }, 'Could not start capturing a stream from its start'));
  }

  // When the stream started: the live check's answer, else (a YouTube channel's
  // live page often leaves it out) the stream's own watch page, read as a
  // browser would: yt-dlp's metadata request meets bot checks far more often
  async streamStart(channel, info) {
    const known = parseUtc(info.started_at);
    if (known || channel.platform !== 'youtube' || !YOUTUBE_WATCH.test(info.url || '')) return known;
    try {
      const response = await fetch(info.url, {
        headers: { 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'SOCS=CAI' },
        signal: AbortSignal.timeout(STREAM_PAGE_TIMEOUT_MS),
      });
      const match = response.ok ? /"startTimestamp":"([^"]+)"/.exec(await response.text()) : null;
      return match ? parseUtc(match[1]) : null;
    } catch (err) {
      logger.warn({ err, channel: channel.uploader }, 'Could not read when a live stream started');
      return null;
    }
  }

  /**
   * Download the stream from its start beside the recording, as the settings
   * allow: which recordings (liveFromStart), and how far back (liveFromStartHours).
   * The recording goes on whatever the capture does.
   */
  async reachBack(row, channel, info) {
    // A watch is not kept, so its start is not fetched either; keeping it asks again
    if (this.watches.has(row.id)) return;
    if (this.captures.has(row.id) || this.stopping || !fromStart.PLATFORMS.includes(channel.platform)) return;
    const { fromStart: mode, fromStartHours } = this.settings();
    if (mode === 'off' || (mode === 'manual' && !row.live_manual)) return;
    const started = await this.streamStart(channel, info);
    const behind = started ? Date.now() - started.getTime() : null;
    // Before the late test: an unknown start cannot tell whether the recording began late
    if (behind === null) this.startUnknown.set(row.id, (this.startUnknown.get(row.id) || 0) + 1);
    else this.startUnknown.delete(row.id);
    if (mode === 'late' && !row.live_manual && behind !== null && behind <= LATE_START_MS) return;
    if (behind === null || behind > fromStartHours * 3600 * 1000) {
      logger.info({ videoId: row.id, channel: channel.uploader, startedAt: started },
        `Recording from now only: the stream's start is unknown or more than ${fromStartHours} hours ago`);
      return;
    }
    try {
      await storageGuard.assertDownloadsAllowed();
    } catch {
      return;
    }
    // The recording may have ended or been stopped while the start was looked up
    if (this.captures.has(row.id) || this.stopping || this.stopAsked.has(row.id) || !this.active.has(row.id)) return;
    const work = this.workDir(row.id);
    // Anything left there is an earlier capture cut off by a restart: it starts over
    fromStart.clear(work);
    const { child, done } = fromStart.start(work, info.url, this.quality(channel), started);
    const capture = { state: 'capturing', child, done, stopping: false };
    this.captures.set(row.id, capture);
    logger.info({ videoId: row.id, channel: channel.uploader, minutesBack: Math.round(behind / 60000) }, 'Capturing a live stream from its start');
    this.emitUpdated();
    done.then(({ code, tail }) => {
      if (this.captures.get(row.id) !== capture) return;
      capture.child = null;
      if (code === 0 || capture.stopping) {
        capture.state = capture.state === 'failed' ? 'failed' : 'done';
        return;
      }
      capture.state = 'failed';
      logger.warn({ videoId: row.id, channel: channel.uploader, code, tail: tail.slice(-5) },
        'Capturing a stream from its start failed; the live recording goes on');
      this.emitUpdated();
    });
  }

  // Recordings whose stream start was not readable ask again, a few times
  async retryUnknownStarts() {
    for (const [videoId, tries] of this.startUnknown) {
      const entry = this.active.get(videoId);
      if (tries >= START_TRIES || !entry || entry.state !== 'recording' || this.captures.has(videoId)) {
        this.startUnknown.delete(videoId);
        continue;
      }
      const row = await Video.findByPk(videoId);
      const channel = row && await Channel.findOne({ where: { channel_id: row.channel_id } });
      if (channel) this.reachBackSoon(row, channel, { url: row.video_url, started_at: null });
    }
  }

  // Captures stop when downloads are paused for storage; what they hold is dropped
  async captureStorageCheck() {
    const running = [...this.captures.entries()].filter(([, capture]) => capture.child);
    if (running.length === 0) return;
    try {
      await storageGuard.assertDownloadsAllowed();
    } catch {
      for (const [videoId, capture] of running) {
        logger.warn({ videoId }, 'Downloads are paused for storage: stopping a capture from the start');
        capture.state = 'failed';
        capture.stopping = true;
        fromStart.stop(capture.child, 'SIGKILL');
        capture.done.then(() => fromStart.clear(this.workDir(videoId)));
      }
      this.emitUpdated();
    }
  }

  // Before a save: a capture of an ended stream is given time to finish; one
  // stopped by hand, or still going past that, is asked to merge what it has
  async endCapture(videoId, interrupt) {
    const capture = this.captures.get(videoId);
    if (!capture || !capture.child) return;
    const finished = (ms) => new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), ms);
      if (timer.unref) timer.unref();
      capture.done.then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
    if (!interrupt && await finished(this.captureFinishMs)) return;
    // Once only: a second interrupt makes yt-dlp drop the merge and leave its pieces
    if (!capture.stopping) {
      capture.stopping = true;
      fromStart.stop(capture.child);
    }
    if (await finished(this.captureMergeMs)) return;
    logger.warn({ videoId }, 'A capture from the start did not stop in time; saving the recording without it');
    fromStart.stop(capture.child, 'SIGKILL');
    await finished(5000);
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
    // A watch is its preview, whatever the setting says
    const preview = this.watches.has(videoId) || (configModule.getConfig() || {}).livePreview !== false;
    // Twitch lists 1440p only to a signed-in viewer
    const twitchAuth = channel.platform === 'twitch' ? (configModule.getConfig() || {}).twitchAuthToken || null : null;
    // YouTube above 1080p is looked up with yt-dlp, through the same network settings as downloads
    const ytdlpArgs = (channel.platform || 'youtube') === 'youtube'
      ? ytdlpCommandBuilder.buildCommonArgs(configModule.getConfig() || {}, { skipSleepRequests: true, cookiesEnabled: false })
      : null;
    const { child, done } = recorderProcess.record(work, info.url, this.quality(channel), (line) => {
      entry.bytes = line.bytes || entry.bytes;
      this.emitProgress(videoId, entry);
    }, { preview, twitchAuth, ytdlpArgs });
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
    if (exit && exit.authRefused) {
      logger.warn({ videoId }, 'Twitch refused the sign-in token in Settings; this recording goes on without it, at up to 1080p');
    }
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
        return this.later(videoId);
      }
    }
    if (this.stopping) return;
    // A stop asked for during the live check ends the recording here
    if (this.stopAsked.has(videoId)) return this.save(videoId);
    const stillLive = info && String(info.stream_id) === row.stream_id && wanted(row, channel);
    if (!stillLive) {
      // "Not live" can be a page that loaded without its live item (Rumble): the next check resumes or saves it
      const askAgain = !info && channel && wanted(row, channel);
      return askAgain ? this.later(videoId) : this.save(videoId);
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
      return this.later(videoId);
    }
    logger.info({ videoId, channel: channel.uploader }, 'A recording part ended while the stream is live; recording the next part');
    return this.startPart(videoId, { channel, info }, restarts);
  }

  forget(videoId) {
    this.active.delete(videoId);
    this.stopAsked.delete(videoId);
    this.emitUpdated();
  }

  // Left for the next check to resume or save. A watch stays on the page
  // instead, held as ended: pressing Watch again goes on with it.
  later(videoId) {
    return this.watches.has(videoId) ? this.save(videoId) : this.forget(videoId);
  }

  // ==================== Saving ====================

  saveSoon(videoId, channel) {
    if (this.active.has(videoId)) return null;
    this.active.set(videoId, { state: 'saving', bytes: 0, recordingSince: null, channel: channelSummary(channel) });
    return this.save(videoId);
  }

  async save(videoId) {
    const entry = this.active.get(videoId) || { bytes: 0, recordingSince: null };
    // A watch whose stream ended by itself is held; one stopped (by hand, or left alone) is thrown away
    const hold = this.watches.has(videoId) && !this.stopAsked.has(videoId) && !this.stopping;
    entry.state = this.watches.has(videoId) ? (hold ? 'ended' : 'stopping') : 'saving';
    entry.child = null;
    this.active.set(videoId, entry);
    this.emitUpdated();
    this.startFailed.delete(videoId);
    const work = this.workDir(videoId);
    try {
      if (await this.endWatch(videoId, hold)) return;
    } catch (err) {
      // Its row stays: the next check, or the next start, ends it again
      logger.error({ err, videoId, folder: work }, 'Ending a watch failed');
      this.forget(videoId);
      return;
    }
    if (entry.state !== 'saving') {
      // Kept while it was being ended: saved like any recording
      entry.state = 'saving';
      this.emitUpdated();
    }
    try {
      // Marked before the capture is waited for: a restart meanwhile saves the row instead of resuming it
      await Video.update({ live_state: 'saving' }, { where: { id: videoId, live_state: 'recording' } });
      await this.endCapture(videoId, this.stopAsked.has(videoId) || this.stopping);
      await this.saveRow(videoId, entry, work);
    } catch (err) {
      logger.error({ err, videoId, folder: work }, 'Saving a live recording failed; its parts are kept');
      try {
        await Video.update({ live_state: 'failed' }, { where: { id: videoId } });
      } catch (updateErr) {
        logger.warn({ err: updateErr, videoId }, 'Could not mark a live recording failed');
      }
    } finally {
      this.captures.delete(videoId);
      this.forget(videoId);
    }
  }

  /**
   * The end of a watch: held open (`hold`) for a last look, clips or Keep, or
   * thrown away, row and work folder, once the clips cutting from its preview
   * are done (they cannot be cut from a saved file, as a recording's can).
   * @returns {Promise<boolean>} false for a row that is to be saved instead: a
   *   recording, or a watch that was kept in the meantime
   */
  async endWatch(videoId, hold) {
    const row = await Video.findByPk(videoId, { attributes: ['id', 'live_watch'] });
    if (!row || !row.live_watch) return false;
    // Not recording any more: the preview ends where the watch did
    await Video.update({ live_state: 'saving' }, { where: { id: videoId, live_state: 'recording' } });
    if (hold) {
      logger.info({ videoId }, 'A watched stream ended; held until it is kept or stopped');
      this.emitUpdated();
      return true;
    }
    const clipMaker = require('../clips/clipMaker');
    while (clipMaker.cuttingFromPreview(videoId)) await new Promise((resolve) => setTimeout(resolve, this.clipPollMs));
    // Keep may have been pressed while the clips were cut: a kept watch is never deleted
    if (await Video.destroy({ where: { id: videoId, live_watch: true } }) === 0) return false;
    await Clip.update({ video_id: null }, { where: { video_id: videoId } });
    await fs.promises.rm(this.workDir(videoId), { recursive: true, force: true });
    this.watches.delete(videoId);
    this.forget(videoId);
    logger.info({ videoId }, 'Stopped watching a live stream; nothing was saved');
    return true;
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
    const capture = fromStart.captureFile(work);
    // Without the stream's start a capture cannot show it reaches the recording's end: it is only kept aside
    const streamStart = capture ? fromStart.streamStart(work) : null;
    const result = await recorderProcess.join(work, target, {
      metadata: { title: row.youTubeVideoName, show: (channel && channel.uploader) || row.youTubeChannelName, date },
      ...(streamStart ? { prefer: capture, preferStart: streamStart } : {}),
    });
    if (result.error) {
      await row.update({ live_state: 'failed' });
      logger.error({ videoId, folder: work, error: result.error }, 'Could not save a live recording; its parts are kept');
      entry.state = 'failed';
      this.emitProgress(videoId, entry);
      return;
    }
    if (result.source === 'from-start') {
      await this.shiftClips(videoId, result.shifts || []);
      logger.info({ videoId, seconds: result.offset }, 'Saved a recording from the start of its stream');
    }
    if (capture && (!streamStart || (result.source === 'parts' && result.preferReadable))) {
      // It did not cover the whole recording but may hold what came before it
      const kept = path.join(showFolder, EXTRAS_FOLDER,
        `${stem} (from the start, incomplete)${path.extname(capture.replace(/\.part$/, ''))}`);
      try {
        await fs.promises.mkdir(path.dirname(kept), { recursive: true });
        await fs.promises.rename(capture, kept);
        logger.info({ videoId, file: kept }, 'Kept an incomplete capture from the start beside the episode');
      } catch (err) {
        logger.warn({ err, videoId }, 'Could not keep an incomplete capture from the start');
      }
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

  /**
   * Clips were marked on the preview, the parts end to end; the saved capture
   * is the stream from its start. Each clip moves by how much later its part
   * starts in the stream (gaps between parts included).
   * shortcut: a part's start comes from its last write minus its length, so a mark can be a second or two off; use stream timestamps if marks must be exact
   * @param {Array<[number, number]>} shifts - per part: [start on the preview, seconds later in the stream]
   */
  async shiftClips(videoId, shifts) {
    if (shifts.length === 0) return;
    for (const clip of await Clip.findAll({ where: { video_id: videoId } })) {
      const [, by] = shifts.filter(([from]) => from <= clip.start_seconds).at(-1) || shifts[0];
      if (by > 0) await clip.update({ start_seconds: clip.start_seconds + by, end_seconds: clip.end_seconds + by });
    }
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

  /**
   * Turn a watch into a recording that starts where the watching began. One
   * held after its stream ended is saved now, or goes on when `live` says the
   * stream is on air after all.
   * @param {number} videoId
   * @param {{manual?: boolean, live?: {channel: Object, info: Object}}} [options]
   * @returns {Promise<Object>} the videos row
   * @throws a 409 refusal when the stream is not being watched (any more)
   */
  async keep(videoId, { manual = true, live = null } = {}) {
    const gone = () => refuse(409, 'This stream is not being watched any more.');
    const row = await Video.findByPk(videoId);
    if (!row || !row.live_watch) throw gone();
    const channel = (live && live.channel) || await Channel.findOne({ where: { channel_id: row.channel_id } });
    if (!channel) throw gone();
    const entry = this.active.get(videoId) || {};
    const watch = this.watches.get(videoId) || {};
    let youtubeId = this.recordingId(channel, row.stream_id, row.vod_id);
    // Recorded once already (stopped, and on air again): an episode of its own
    if (await Video.findOne({ where: { youtubeId }, attributes: ['id'] })) youtubeId = `live-${row.stream_id}-${Date.now().toString(36)}`;
    const started = entry.streamStartedAt || entry.recordingSince || new Date();
    const changes = {
      live_watch: false, live_manual: manual, youtubeId, plex_episode: await this.episodeFor(channel, youtubeId, started),
    };
    // Only a row that is still a watch: one being thrown away right now is gone
    const [changed] = await Video.update(changes, { where: { id: videoId, live_watch: true } });
    if (!changed) throw gone();
    Object.assign(row, changes);
    this.watches.delete(videoId);
    logger.info({ videoId, channel: channel.uploader }, 'Keeping a watched stream as a recording');
    const info = (live && live.info) || watch.info || { url: row.video_url, started_at: null };
    if ((entry.state === 'ended' || !entry.state) && live) {
      // On air after all: it goes on, as the recording it now is
      await row.update({ live_state: 'recording' });
      this.startPart(videoId, live);
      this.reachBackSoon(row, channel, info);
    } else if (entry.state === 'ended') {
      // Not waited for: the join of a long watch takes a while
      this.save(videoId);
    } else if (entry.state === 'recording') {
      this.reachBackSoon(row, channel, info);
    }
    // 'stopping': the save that was throwing it away finds it kept and saves it.
    // No recorder and no word that it is live: the next check resumes or saves it.
    this.emitUpdated();
    return row;
  }

  /**
   * A page is showing this stream (the editor, a player), or every watched one
   * (no id: the Live page): a watch nobody has asked about for watchIdleMs stops.
   */
  seen(videoId) {
    for (const [id, watch] of this.watches) {
      if (videoId === undefined || id === Number(videoId)) watch.seenAt = Date.now();
    }
  }

  stopIdleWatches() {
    for (const [videoId, watch] of this.watches) {
      if (Date.now() - watch.seenAt < this.watchIdleMs) continue;
      if (this.stop(videoId)) logger.info({ videoId }, 'Nobody is watching this stream any more; stopping the watch');
    }
  }

  /**
   * Stop a recording and save what it has, or stop a watch and throw away what
   * it has.
   * @returns {boolean|'watch'} false when it is neither recording nor a watch held as ended
   */
  stop(videoId) {
    const entry = this.active.get(videoId);
    const stopped = this.watches.has(videoId) ? 'watch' : true;
    if (entry && entry.state === 'ended' && this.watches.has(videoId)) {
      this.stopAsked.add(videoId);
      this.save(videoId);
      return stopped;
    }
    if (!entry || entry.state !== 'recording') return false;
    this.stopAsked.add(videoId);
    // The exit path saves; between parts there is no child and startPart saves
    recorderProcess.stop(entry.child);
    // Stopped at the same moment, so both end where the recording does
    const capture = this.captures.get(videoId);
    if (capture && capture.child && !capture.stopping) {
      capture.stopping = true;
      fromStart.stop(capture.child);
    }
    return stopped;
  }

  /** Let every part close its file; rows stay recording for the next start to resume. */
  shutdown() {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    if (this.watchTimer) clearInterval(this.watchTimer);
    // Not waited for: a capture cut off here starts over when its recording resumes
    // One already stopping is merging: a second interrupt would make yt-dlp drop the merge
    for (const capture of this.captures.values()) {
      if (!capture.stopping) fromStart.stop(capture.child);
    }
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
        // Watched, not recorded: nothing of it is saved unless it is kept
        watch: Boolean(row.live_watch),
        previewSeconds: await this.previewSeconds(row.id),
        fromStart: (this.captures.get(row.id) || {}).state || null,
      };
    }));
    const recordingChannels = new Set(recordings.filter((r) => r.state === 'recording').map((r) => r.channel.id));
    const everyone = new Map([...this.liveOthers, ...this.live]);
    const live = [...everyone.values()].filter(({ channel }) => channel).map(({ channel, info }) => {
      const startedAt = parseUtc(info.started_at);
      return {
        channel: channelSummary(channel),
        title: info.title || null,
        startedAt: startedAt ? startedAt.toISOString() : null,
        url: info.url,
        thumbnailUrl: info.thumbnail_url || null,
        recording: recordingChannels.has(channel.channel_id),
        waiting: this.waiting.has(String(info.stream_id)),
      };
    });
    return {
      recordings,
      live,
      recordingCount: recordings.filter((r) => r.state === 'recording' && !r.watch).length,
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
    this.watchTimer = setInterval(() => this.stopIdleWatches(), WATCH_TICK_MS);
    this.watchTimer.unref();
    this.check();
  }
}

module.exports = new LiveRecorder();
module.exports.LiveRecorder = LiveRecorder;
module.exports.VOD_ARCHIVE_PREFIX = VOD_ARCHIVE_PREFIX;
module.exports.LIVE_PLATFORMS = LIVE_PLATFORMS;
