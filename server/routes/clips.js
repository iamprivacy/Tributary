const express = require('express');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Channel, Clip, Video } = require('../models');
const configModule = require('../modules/configModule');
const logger = require('../logger');

// A preview's segments: MPEG-TS, or fragmented MP4 after its part's init file
const SEGMENT_NAME = /^p\d{3}_(?:\d{5}\.(?:ts|m4s)|init\.mp4)$/;
// A lower quality's segments are always MPEG-TS
const SCALED_NAME = /^p\d{3}_\d{5}\.ts$/;
const SEGMENT_TYPES = { '.ts': 'video/mp2t', '.m4s': 'video/iso.segment', '.mp4': 'video/mp4' };
// A part's video codec (preview.py's pNNN.codec)
const CODEC_FILE = /^p\d{3}\.codec$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const NO_STORE = { 'Cache-Control': 'no-store' };

const positiveId = (value) => (/^\d+$/.test(String(value)) ? Number(value) : null);
const truthy = (value) => value === true || (typeof value === 'string' && ['1', 'true', 'yes'].includes(value.trim().toLowerCase()));

/**
 * Clip routes (Tributary): what the clip editor plays for a video, making,
 * listing, playing and deleting clips, and a recording's live preview (HLS).
 */
function createClipRoutes({ verifyToken, clipMaker: injectedMaker, liveRecorder: injectedRecorder, previewQuality: injectedQuality, soundLevels: injectedLevels }) {
  const router = express.Router();
  // Loaded on first request, like routes/live.js
  const maker = () => injectedMaker || require('../modules/clips/clipMaker');
  const recorder = () => injectedRecorder || require('../modules/live/liveRecorder');
  const quality = () => injectedQuality || require('../modules/live/previewQuality');
  const sound = () => injectedLevels || require('../modules/clips/soundLevels');
  // A lower quality the player may ask for (previewQuality.HEIGHTS), or null
  const qualityHeight = (value) => {
    const height = positiveId(value);
    return height && quality().HEIGHTS.includes(height) ? height : null;
  };

  // <video> and <img> cannot set headers: the client passes ?token= (as in videoDetail.js)
  const queryTokenToHeader = (req, res, next) => {
    if (req.query.token && !req.headers['x-access-token']) {
      req.headers['x-access-token'] = req.query.token;
    }
    next();
  };

  const findClip = async (req, res) => {
    const id = positiveId(req.params.id);
    const clip = id && await Clip.findByPk(id);
    if (!clip) res.status(404).json({ error: 'Clip not found' });
    return clip || null;
  };

  const sendOr404 = (res, file, options, message) => {
    res.sendFile(file, options, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: message });
    });
  };

  // The video codecs a recording's preview holds, other than H.264 (which every browser plays)
  const previewCodecs = async (videoId) => {
    const folder = path.join(recorder().workDir(videoId), 'preview');
    let names;
    try {
      names = await fs.promises.readdir(folder);
    } catch {
      return [];
    }
    const codecs = new Set();
    await Promise.all(names.filter((name) => CODEC_FILE.test(name)).map(async (name) => {
      try {
        const codec = (await fs.promises.readFile(path.join(folder, name), 'utf8')).trim();
        if (codec && codec !== 'h264') codecs.add(codec);
      } catch {
        // Being written
      }
    }));
    return [...codecs].sort();
  };

  router.get('/api/videos/:id/clip-source', verifyToken, async (req, res) => {
    try {
      const id = positiveId(req.params.id);
      const video = id && await Video.findByPk(id);
      if (!video) return res.status(404).json({ error: 'Video not found' });
      const channel = await Channel.findOne({ where: { channel_id: video.channel_id } });
      // The editor asks again every few seconds while it is open: a watch counts that as being looked at
      if (video.live_watch) recorder().seen(video.id);
      const source = await maker().sourceOf(video);
      const mode = source ? source.mode : null;
      let src = null;
      if (mode === 'file') src = `/api/videos/${video.youtubeId}/stream`;
      if (mode === 'live') src = `/api/live/${video.id}/preview/index.m3u8`;
      return res.json({
        video: {
          id: video.id,
          youtubeId: video.youtubeId,
          title: video.youTubeVideoName,
          channelId: video.channel_id,
          channelName: channel ? channel.uploader : video.youTubeChannelName,
          platform: channel ? channel.platform : null,
          url: video.video_url || null,
          liveState: video.live_state || null,
          duration: video.duration,
        },
        mode,
        seconds: source ? source.seconds : null,
        recording: video.live_state === 'recording',
        // Watched, not recorded: gone when the watch ends, unless it is kept
        watching: Boolean(video.live_watch),
        audioOnly: mode === 'file' && maker().isAudioFile(source.path),
        src,
        // Lower heights the preview can play at (src's q/<height>/index.m3u8), for the player's quality menu
        qualities: mode === 'live' ? quality().HEIGHTS : [],
        // The preview's video codecs besides H.264 (hevc, av1, vp9): a browser that can't play one plays a lower quality
        previewCodecs: mode === 'live' ? await previewCodecs(video.id) : [],
        livePreview: (configModule.getConfig() || {}).livePreview !== false,
      });
    } catch (error) {
      logger.error({ err: error }, 'Failed to read a clip source');
      return res.status(500).json({ error: 'Could not read what this video can be clipped from' });
    }
  });

  router.post('/api/videos/:id/clips', verifyToken, async (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'The request body must be a JSON object' });
    }
    try {
      const id = positiveId(req.params.id);
      const video = id && await Video.findByPk(id);
      if (!video) return res.status(404).json({ error: 'Video not found' });
      const clip = await maker().make(video, { start: body.start, end: body.end, title: body.title, exact: truthy(body.exact) });
      return res.status(202).json(await maker().toJson(clip));
    } catch (error) {
      if (error && error.name === 'ClipError') return res.status(error.status).json({ error: error.message });
      logger.error({ err: error }, 'Failed to make a clip');
      return res.status(500).json({ error: 'Could not make the clip' });
    }
  });

  // How loud each fifth of a second is, per channel ({step, left: [dB], right: [dB] or null when mono, making, complete}); ask again while making
  router.get('/api/videos/:id/sound-levels', verifyToken, async (req, res) => {
    try {
      const id = positiveId(req.params.id);
      const video = id && await Video.findByPk(id);
      if (!video) return res.status(404).json({ error: 'Video not found' });
      const source = await maker().sourceOf(video);
      const answer = await sound().get(video.id, source, video.live_state === 'recording');
      return res.set(NO_STORE).json(answer);
    } catch (err) {
      logger.error({ err }, 'Could not give the sound levels');
      return res.status(500).json({ error: 'Could not give the sound levels' });
    }
  });

  router.get('/api/clips', verifyToken, async (req, res) => {
    const { video_id: videoId, channel_id: channelId, limit = '50', offset = '0' } = req.query;
    if (videoId && positiveId(videoId) === null) return res.status(400).json({ error: 'video_id must be a number' });
    if (!/^\d+$/.test(String(limit)) || !/^\d+$/.test(String(offset))) {
      return res.status(400).json({ error: 'limit and offset must be numbers' });
    }
    try {
      return res.json(await maker().list({
        videoId: videoId ? Number(videoId) : null,
        channelId: channelId || null,
        limit: Number(limit),
        offset: Number(offset),
      }));
    } catch (error) {
      logger.error({ err: error }, 'Failed to list clips');
      return res.status(500).json({ error: 'Could not list the clips' });
    }
  });

  router.get('/api/clips/:id', verifyToken, async (req, res) => {
    try {
      const clip = await findClip(req, res);
      if (clip) res.json(await maker().toJson(clip));
    } catch (error) {
      logger.error({ err: error }, 'Failed to read a clip');
      res.status(500).json({ error: 'Could not read the clip' });
    }
  });

  router.delete('/api/clips/:id', verifyToken, async (req, res) => {
    try {
      const id = positiveId(req.params.id);
      if (!id || !(await maker().delete(id))) return res.status(404).json({ error: 'Clip not found' });
      return res.json({ message: 'Clip deleted' });
    } catch (error) {
      if (error && error.name === 'ClipError') return res.status(error.status).json({ error: error.message });
      logger.error({ err: error }, 'Failed to delete a clip');
      return res.status(500).json({ error: 'Could not delete the clip' });
    }
  });

  router.get('/api/clips/:id/play', queryTokenToHeader, verifyToken, async (req, res) => {
    try {
      const clip = await findClip(req, res);
      if (!clip) return;
      if (!clip.file_path || clip.status !== 'ready') return res.status(404).json({ error: 'This clip has no file yet' });
      const file = await maker().insideDownloads(clip.file_path);
      if (!file) return res.status(403).json({ error: 'Access denied' });
      if (truthy(req.query.download)) {
        return res.download(file, path.basename(file), { headers: NO_STORE }, (err) => {
          if (err && !res.headersSent) res.status(404).json({ error: 'The clip\'s file is gone' });
        });
      }
      // Range requests are answered by send (206)
      return sendOr404(res, file, { acceptRanges: true, cacheControl: false, headers: NO_STORE }, 'The clip\'s file is gone');
    } catch (error) {
      logger.error({ err: error }, 'Failed to play a clip');
      return res.status(500).json({ error: 'Could not play the clip' });
    }
  });

  router.get('/api/clips/:id/thumbnail', queryTokenToHeader, verifyToken, async (req, res) => {
    try {
      const clip = await findClip(req, res);
      if (!clip) return;
      if (!clip.file_path) return res.status(404).json({ error: 'This clip has no thumbnail' });
      const file = await maker().insideDownloads(maker().thumbnailPath(clip.file_path));
      if (!file) return res.status(403).json({ error: 'Access denied' });
      return sendOr404(res, file, { cacheControl: false, headers: NO_STORE }, 'This clip has no thumbnail');
    } catch (error) {
      logger.error({ err: error }, 'Failed to send a clip thumbnail');
      return res.status(500).json({ error: 'Could not send the thumbnail' });
    }
  });

  // The preview's playlist; under q/<height>/ the same one, whose segments are then that quality's
  const sendPlaylist = async (req, res) => {
    try {
      if (req.params.height !== undefined && !qualityHeight(req.params.height)) {
        return res.status(404).json({ error: 'No such quality' });
      }
      const id = positiveId(req.params.videoId);
      const video = id && await Video.findByPk(id);
      if (!video) return res.status(404).json({ error: 'Video not found' });
      let text;
      try {
        text = await fs.promises.readFile(path.join(recorder().workDir(id), 'preview', 'index.m3u8'), 'utf8');
      } catch {
        return res.status(404).json({ error: 'This recording has no preview yet' });
      }
      // A player reloads this every few seconds: a watch counts that as being looked at
      if (video.live_watch) recorder().seen(id);
      // A lower quality's segments are MPEG-TS, under the source's names: no init files
      if (req.params.height !== undefined) {
        text = text.replace(/^#EXT-X-MAP:.*\n/gm, '').replace(/^(p\d{3}_\d{5})\.m4s$/gm, '$1.ts');
      }
      // recorder.py never ends the playlist; it ends once the stream is no longer recording
      if (video.live_state !== 'recording') text += `${text.endsWith('\n') ? '' : '\n'}#EXT-X-ENDLIST\n`;
      // Safari's own player (iOS before 17.1) asks for segments without the page's token
      if (typeof req.query.token === 'string') {
        const token = `token=${encodeURIComponent(req.query.token)}`;
        const withToken = (uri) => `${uri}${uri.includes('?') ? '&' : '?'}${token}`;
        text = text.replace(/^(?!#)(\S+)$/gm, withToken)
          .replace(/^(#EXT-X-MAP:URI=")([^"]+)"/gm, (_line, tag, uri) => `${tag}${withToken(uri)}"`);
      }
      res.set({ 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-cache' });
      // An eight hour stream lists thousands of segments, reloaded every few seconds
      if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
        res.set({ 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
        return res.send(zlib.gzipSync(text));
      }
      return res.send(text);
    } catch (error) {
      logger.error({ err: error }, 'Failed to read a recording preview');
      return res.status(500).json({ error: 'Could not read the preview' });
    }
  };
  router.get('/api/live/:videoId/preview/index.m3u8', queryTokenToHeader, verifyToken, sendPlaylist);
  router.get('/api/live/:videoId/preview/q/:height/index.m3u8', queryTokenToHeader, verifyToken, sendPlaylist);

  router.get('/api/live/:videoId/preview/:name', queryTokenToHeader, verifyToken, (req, res) => {
    const id = positiveId(req.params.videoId);
    if (!id || !SEGMENT_NAME.test(req.params.name)) return res.status(404).json({ error: 'No such segment' });
    const file = path.join(recorder().workDir(id), 'preview', req.params.name);
    // A segment never changes once it is listed
    const type = SEGMENT_TYPES[path.extname(req.params.name)];
    return sendOr404(res, file, { maxAge: DAY_MS, headers: { 'Content-Type': type } }, 'No such segment');
  });

  // A segment at a lower quality, encoded the first time it is asked for
  router.get('/api/live/:videoId/preview/q/:height/:name', queryTokenToHeader, verifyToken, async (req, res) => {
    const id = positiveId(req.params.videoId);
    const height = qualityHeight(req.params.height);
    if (!id || !height || !SCALED_NAME.test(req.params.name)) return res.status(404).json({ error: 'No such segment' });
    // A player scrubbing away drops its requests; an encode still waiting for them is passed over
    const gone = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) gone.abort();
    });
    // Gone already, while its sign-in was checked: that close came before the listener
    if (res.destroyed) gone.abort();
    let file;
    try {
      file = await quality().segment(recorder().workDir(id), height, req.params.name, gone.signal);
    } catch {
      return res.status(500).json({ error: 'Could not make this quality' });
    }
    if (!file) return res.status(404).json({ error: 'No such segment' });
    return sendOr404(res, file, { maxAge: DAY_MS, headers: { 'Content-Type': 'video/mp2t' } }, 'No such segment');
  });

  return router;
}

module.exports = createClipRoutes;
