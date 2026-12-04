const express = require('express');

/**
 * Live recording routes (Tributary): what is being recorded and which followed
 * channels are live, a way to record a stream now, and a way to stop a
 * recording and keep what it has.
 */
function createLiveRoutes({ verifyToken, liveRecorder: injected }) {
  const router = express.Router();
  // Loaded on first request so that registering routes does not pull in the
  // recorder's whole dependency tree (the route tests stub parts of it).
  const recorder = () => injected || require('../modules/live/liveRecorder');

  router.get('/api/live', verifyToken, async (req, res) => {
    // ?refresh=1 (the Live page opening) starts a check unless one began moments
    // ago; the answer is what is known now, and an update is broadcast when it changes
    if (req.query.refresh) void recorder().checkSoon();
    try {
      res.json(await recorder().status());
    } catch (error) {
      res.status(500).json({ error: 'Could not read the live status' });
    }
  });

  // Record a stream now, by its link or a followed channel's id
  router.post('/api/live/record', verifyToken, async (req, res) => {
    const body = req.body || {};
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    const channelId = typeof body.channelId === 'string' ? body.channelId.trim() : '';
    if (!url && !channelId) return res.status(400).json({ error: 'A stream link or a channel is needed' });
    try {
      const row = await recorder().recordNow(channelId ? { channelId } : { url });
      return res.json({ videoId: row.id, title: row.youTubeVideoName });
    } catch (error) {
      // A refusal carries its status; a lookup that failed carries a code and its own wording
      if (error.status) return res.status(error.status).json({ error: error.message });
      if (error.code) return res.status(400).json({ error: error.message, errorCode: error.code });
      req.log?.error({ err: error }, 'Could not start a recording on request');
      return res.status(500).json({ error: 'Could not start the recording' });
    }
  });

  router.post('/api/live/:videoId/stop', verifyToken, (req, res) => {
    if (recorder().stop(Number(req.params.videoId))) {
      return res.json({ message: 'Recording stopped; saving what was recorded' });
    }
    return res.status(400).json({ error: 'Video is not being recorded' });
  });

  return router;
}

module.exports = createLiveRoutes;
