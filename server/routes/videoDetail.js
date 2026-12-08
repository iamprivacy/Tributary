const express = require('express');
const fs = require('fs');
const { createRateLimiter } = require('../middleware/rateLimiter');

// Metadata endpoint rate limiter. The endpoint may spawn yt-dlp on cache miss
// (up to 60s per call), so we cap concurrent abuse. The limit is generous
// enough for a user rapidly clicking through a video list.
const metadataLimiter = createRateLimiter({
  max: 60, // 60 requests per minute per IP
  error: 'Too many metadata requests, please try again shortly',
});

// Single video lookup rate limiter. A lookup can start a YouTube existence
// check and a file check, so we cap the calls per IP.
const videoLookupLimiter = createRateLimiter({
  max: 60, // 60 requests per minute per IP
  error: 'Too many video requests, please try again shortly',
});

// Members-only access check limiter. Each check is one signed-in YouTube
// request on the user's account, so it is capped well below the metadata route.
const membersAccessCheckLimiter = createRateLimiter({
  max: 10, // 10 checks per minute per IP
  error: 'Too many access checks, please try again shortly',
});

// Watching a video that is not downloaded starts yt-dlp and ffmpeg, so a player
// may open a few a minute, not more.
const watchLimiter = createRateLimiter({
  max: 20, // 20 streams per minute per IP
  error: 'Too many streams started, please try again shortly',
});

/**
 * Creates video detail routes for a single video, its metadata and streaming
 * @param {Object} deps - Dependencies
 * @param {Function} deps.verifyToken - Token verification middleware
 * @param {Object} deps.videosModule - Videos module (single video lookup)
 * @param {Object} deps.videoMetadataModule - Video metadata module
 * @param {Object} deps.mediaServers - Media server aggregate (watchStatusQueries)
 * @param {Object} [deps.remoteStream] - Relays a video that is not downloaded (remoteStreamModule)
 * @returns {express.Router}
 */
function createVideoDetailRoutes({ verifyToken, videosModule, videoMetadataModule, mediaServers, remoteStream: remoteStreamDep }) {
  const router = express.Router();

  /**
   * Middleware to support token via query parameter.
   * HTML <video> elements cannot set custom headers, so the frontend
   * passes the auth token as ?token=... in the src URL.
   * This copies it to the x-access-token header before verifyToken runs.
   */
  const queryTokenToHeader = (req, res, next) => {
    if (req.query.token && !req.headers['x-access-token']) {
      req.headers['x-access-token'] = req.query.token;
    }
    next();
  };

  /**
   * @swagger
   * /api/videos/{youtubeId}:
   *   get:
   *     summary: Get one video by YouTube ID
   *     description: Returns the video row in the same shape as a row of GET /getVideos. A video that automatic removal or the user deleted is still returned, with its removal fields set, until the trash is emptied.
   *     tags: [Videos]
   *     parameters:
   *       - in: path
   *         name: youtubeId
   *         required: true
   *         schema:
   *           type: string
   *         description: YouTube video ID
   *     responses:
   *       200:
   *         description: The video
   *       400:
   *         description: Invalid YouTube ID
   *       404:
   *         description: No video with this YouTube ID
   *       500:
   *         description: Internal server error
   */
  router.get('/api/videos/:youtubeId', videoLookupLimiter, verifyToken, async (req, res) => {
    const { youtubeId } = req.params;

    if (!youtubeId || !/^[A-Za-z0-9_-]{6,20}$/.test(youtubeId)) {
      return res.status(400).json({ error: 'Invalid YouTube ID' });
    }

    try {
      const video = await videosModule.getVideoByYoutubeId(youtubeId);
      if (!video) {
        return res.status(404).json({ error: 'Video not found' });
      }
      res.json(video);
    } catch (err) {
      req.log.error({ err, youtubeId }, 'Failed to get video');
      res.status(500).json({ error: 'Failed to retrieve video' });
    }
  });

  /**
   * @swagger
   * /api/videos/{youtubeId}/metadata:
   *   get:
   *     summary: Get extended video metadata
   *     description: Returns curated metadata from the cached .info.json file, or fetches it via yt-dlp if not cached.
   *     tags: [Videos]
   *     parameters:
   *       - in: path
   *         name: youtubeId
   *         required: true
   *         schema:
   *           type: string
   *         description: YouTube video ID
   *     responses:
   *       200:
   *         description: Video metadata
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 availability:
   *                   type: string
   *                   nullable: true
   *                   description: YouTube availability; `subscriber_only` marks a members-only video
   *                 membersAccess:
   *                   type: string
   *                   nullable: true
   *                   enum: [no_cookies, unchecked, confirmed, denied, null]
   *                   description: Whether the configured cookies can open a members-only video; null when the video is not members-only
   *       400:
   *         description: Invalid YouTube ID
   *       500:
   *         description: Internal server error
   */
  router.get('/api/videos/:youtubeId/metadata', metadataLimiter, verifyToken, async (req, res) => {
    const { youtubeId } = req.params;

    if (!youtubeId || !/^[A-Za-z0-9_-]{6,20}$/.test(youtubeId)) {
      return res.status(400).json({ error: 'Invalid YouTube ID' });
    }

    try {
      const metadata = await videoMetadataModule.getVideoMetadata(youtubeId);
      res.json(metadata);
    } catch (err) {
      req.log.error({ err, youtubeId }, 'Failed to get video metadata');
      res.status(500).json({ error: 'Failed to retrieve video metadata' });
    }
  });

  /**
   * @swagger
   * /api/videos/{youtubeId}/members-access/check:
   *   post:
   *     summary: Check whether the configured cookies can open a members-only video
   *     description: Asks YouTube with the configured cookies, records the answer for 24 hours, and returns the video's members-only access state. Downloads and listings use the recorded answer.
   *     tags: [Videos]
   *     parameters:
   *       - in: path
   *         name: youtubeId
   *         required: true
   *         schema:
   *           type: string
   *         description: YouTube video ID
   *     responses:
   *       200:
   *         description: The access state after the check
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 membersAccess:
   *                   type: string
   *                   nullable: true
   *                   enum: [no_cookies, unchecked, confirmed, denied]
   *                   description: null when the video is not members-only
   *       400:
   *         description: Invalid YouTube ID
   *       429:
   *         description: Too many checks
   *       503:
   *         description: YouTube could not be asked (timeout, network or bot check); nothing was recorded
   *       500:
   *         description: Internal server error
   */
  router.post('/api/videos/:youtubeId/members-access/check', membersAccessCheckLimiter, verifyToken, async (req, res) => {
    const { youtubeId } = req.params;

    if (!youtubeId || !/^[A-Za-z0-9_-]{6,20}$/.test(youtubeId)) {
      return res.status(400).json({ error: 'Invalid YouTube ID' });
    }

    try {
      const result = await videoMetadataModule.checkMembersAccess(youtubeId);
      if (!result.checked) {
        return res.status(503).json({ error: 'YouTube could not be reached to check access. Try again later.' });
      }
      res.json({ membersAccess: result.membersAccess });
    } catch (err) {
      req.log.error({ err, youtubeId }, 'Failed to check members-only access');
      res.status(500).json({ error: 'Failed to check members-only access' });
    }
  });

  /**
   * @swagger
   * /api/videos/{youtubeId}/watch-status:
   *   get:
   *     summary: Get per-media-server watch status for a video
   *     tags: [Videos]
   *     parameters:
   *       - in: path
   *         name: youtubeId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: Watch status rows, one per (media server, user) that has synced this video, with resolved user names
   *       400:
   *         description: Invalid YouTube ID
   */
  router.get('/api/videos/:youtubeId/watch-status', verifyToken, async (req, res) => {
    const { youtubeId } = req.params;
    if (!youtubeId || !/^[A-Za-z0-9_-]{6,20}$/.test(youtubeId)) {
      return res.status(400).json({ error: 'Invalid YouTube ID' });
    }
    try {
      const statuses = await mediaServers.watchStatusQueries.getStatusesForVideo(youtubeId);
      res.json({ statuses });
    } catch (err) {
      req.log.error({ err, youtubeId }, 'Failed to get video watch status');
      res.status(500).json({ error: 'Failed to retrieve watch status' });
    }
  });

  /**
   * @swagger
   * /api/videos/{youtubeId}/stream:
   *   get:
   *     summary: Stream a downloaded video file
   *     description: Serves the downloaded video or audio file with HTTP Range support for seeking. Auth token must be passed as a query parameter since <video> elements cannot set custom headers.
   *     tags: [Videos]
   *     parameters:
   *       - in: path
   *         name: youtubeId
   *         required: true
   *         schema:
   *           type: string
   *         description: YouTube video ID
   *       - in: query
   *         name: type
   *         schema:
   *           type: string
   *           enum: [video, audio]
   *           default: video
   *         description: Whether to stream the video or audio file
   *       - in: query
   *         name: token
   *         schema:
   *           type: string
   *         description: Authentication token (required for video element src)
   *     responses:
   *       200:
   *         description: Full file response
   *       206:
   *         description: Partial content (range request)
   *       400:
   *         description: Invalid YouTube ID
   *       404:
   *         description: Video or file not found
   *       416:
   *         description: Range not satisfiable
   *       500:
   *         description: Internal server error
   */
  router.get('/api/videos/:youtubeId/stream', queryTokenToHeader, verifyToken, async (req, res) => {
    const { youtubeId } = req.params;
    const type = req.query.type || 'video';

    // Tributary: up to 64 characters (Kick uuids and live-<id> recordings are longer; YouTube ids are 11)
    if (!youtubeId || !/^[A-Za-z0-9_-]{6,64}$/.test(youtubeId)) {
      return res.status(400).json({ error: 'Invalid YouTube ID' });
    }

    if (type !== 'video' && type !== 'audio') {
      return res.status(400).json({ error: 'Invalid type parameter. Must be "video" or "audio"' });
    }

    try {
      const streamInfo = await videoMetadataModule.getVideoStreamInfo(youtubeId, type);

      if (streamInfo.error === 'not_found') {
        return res.status(404).json({ error: streamInfo.message });
      }
      if (streamInfo.error === 'no_file') {
        return res.status(404).json({ error: streamInfo.message });
      }
      if (streamInfo.error === 'file_missing') {
        return res.status(404).json({ error: streamInfo.message });
      }

      const { filePath, contentType, fileSize } = streamInfo;
      const range = req.headers.range;

      // Prevent caching of token-bearing stream URLs
      const cacheHeaders = {
        'Cache-Control': 'no-store',
        'Pragma': 'no-cache',
      };

      if (range) {
        // Parse Range header
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

        if (isNaN(start) || isNaN(end) || start < 0) {
          res.status(416).set('Content-Range', `bytes */${fileSize}`);
          return res.end();
        }

        if (start >= fileSize || end >= fileSize || start > end) {
          res.status(416).set('Content-Range', `bytes */${fileSize}`);
          return res.end();
        }

        const chunkSize = end - start + 1;

        res.status(206).set({
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunkSize,
          'Content-Type': contentType,
          ...cacheHeaders,
        });

        const stream = fs.createReadStream(filePath, { start, end });
        stream.on('error', (err) => {
          req.log.error({ err, youtubeId }, 'Stream read error');
          if (!res.headersSent) {
            res.status(500).json({ error: 'Error reading file' });
          } else {
            res.destroy();
          }
        });
        stream.pipe(res);
      } else {
        // No range - serve entire file
        res.set({
          'Content-Length': fileSize,
          'Content-Type': contentType,
          'Accept-Ranges': 'bytes',
          ...cacheHeaders,
        });

        const stream = fs.createReadStream(filePath);
        stream.on('error', (err) => {
          req.log.error({ err, youtubeId }, 'Stream read error');
          if (!res.headersSent) {
            res.status(500).json({ error: 'Error reading file' });
          } else {
            res.destroy();
          }
        });
        stream.pipe(res);
      }
    } catch (err) {
      req.log.error({ err, youtubeId }, 'Failed to stream video');
      res.status(500).json({ error: 'Failed to stream video' });
    }
  });

  /**
   * @swagger
   * /api/videos/{youtubeId}/watch:
   *   get:
   *     summary: Watch a video that is not downloaded
   *     description: Relays the video from its site as a fragmented MP4 (yt-dlp finds the stream, ffmpeg copies it). Nothing is saved. The stream has no length, so it cannot be skipped through. Auth token must be passed as a query parameter since <video> elements cannot set custom headers.
   *     tags: [Videos]
   *     parameters:
   *       - in: path
   *         name: youtubeId
   *         required: true
   *         schema:
   *           type: string
   *         description: The video's ID as its channel lists it
   *       - in: query
   *         name: height
   *         schema:
   *           type: integer
   *           enum: [360, 480, 720, 1080]
   *           default: 720
   *         description: The tallest picture to stream
   *       - in: query
   *         name: token
   *         schema:
   *           type: string
   *         description: Authentication token (required for video element src)
   *     responses:
   *       200:
   *         description: The video as fragmented MP4
   *       400:
   *         description: Invalid video ID or height
   *       403:
   *         description: The video is for channel members only
   *       404:
   *         description: Video not found
   *       502:
   *         description: The site's stream could not be opened
   *       503:
   *         description: Too many streams are open
   */
  router.get('/api/videos/:youtubeId/watch', queryTokenToHeader, verifyToken, watchLimiter, async (req, res) => {
    const { youtubeId } = req.params;
    // Loaded on first use: it brings in the database models and the download tools
    const remoteStream = remoteStreamDep || require('../modules/remoteStreamModule');
    if (!youtubeId || !/^[A-Za-z0-9_-]{6,64}$/.test(youtubeId)) {
      return res.status(400).json({ error: 'Invalid video ID' });
    }
    let height;
    if (req.query.height !== undefined) {
      height = Number(req.query.height);
      if (!remoteStream.HEIGHTS.includes(height)) {
        return res.status(400).json({ error: `height must be one of ${remoteStream.HEIGHTS.join(', ')}` });
      }
    }

    try {
      await remoteStream.relay({ youtubeId, height, res });
    } catch (err) {
      if (err instanceof remoteStream.StreamError) {
        if (!res.headersSent) return res.status(err.status).json({ error: err.message });
        return res.end();
      }
      req.log.error({ err, youtubeId }, 'Failed to relay a video to watch');
      if (!res.headersSent) return res.status(500).json({ error: 'Failed to stream video' });
      res.end();
    }
  });

  /**
   * @swagger
   * /api/videos/{youtubeId}/watch-failure:
   *   get:
   *     summary: Why watching a video last failed to start
   *     description: A video element is only told that its request failed, so the player asks here for the reason to show. The reason is kept for two minutes.
   *     tags: [Videos]
   *     parameters:
   *       - in: path
   *         name: youtubeId
   *         required: true
   *         schema:
   *           type: string
   *         description: The video's ID as its channel lists it
   *       - in: query
   *         name: height
   *         schema:
   *           type: integer
   *           enum: [360, 480, 720, 1080]
   *           default: 720
   *         description: The height the stream was asked for
   *     responses:
   *       200:
   *         description: The reason, or null when the stream did not fail lately
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 failure:
   *                   type: object
   *                   nullable: true
   *                   properties:
   *                     message:
   *                       type: string
   *                     code:
   *                       type: string
   *                       nullable: true
   *       400:
   *         description: Invalid video ID
   */
  router.get('/api/videos/:youtubeId/watch-failure', verifyToken, (req, res) => {
    const { youtubeId } = req.params;
    if (!youtubeId || !/^[A-Za-z0-9_-]{6,64}$/.test(youtubeId)) {
      return res.status(400).json({ error: 'Invalid video ID' });
    }
    const remoteStream = remoteStreamDep || require('../modules/remoteStreamModule');
    res.json({ failure: remoteStream.lastFailure(youtubeId, Number(req.query.height)) });
  });

  return router;
}

module.exports = createVideoDetailRoutes;
