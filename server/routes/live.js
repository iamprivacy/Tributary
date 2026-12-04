const express = require('express');

/**
 * Live recording routes (Tributary): what is being recorded or watched and
 * which followed channels are live, a way to record or just watch a stream
 * now, to keep a watched stream as a recording, and to stop either (a
 * recording is saved, a watch is thrown away).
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
    // ?seen=1 (the Live page, at every fetch): the watched streams are still being looked at
    if (req.query.seen) recorder().seen();
    try {
      res.json(await recorder().status());
    } catch (error) {
      res.status(500).json({ error: 'Could not read the live status' });
    }
  });

  // Record a stream now, or only watch it, by its link or a followed channel's id
  const startNow = (watch) => async (req, res) => {
    const body = req.body || {};
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    const channelId = typeof body.channelId === 'string' ? body.channelId.trim() : '';
    if (!url && !channelId) return res.status(400).json({ error: 'A stream link or a channel is needed' });
    try {
      const row = await recorder().recordNow({ ...(channelId ? { channelId } : { url }), watch });
      return res.json({ videoId: row.id, title: row.youTubeVideoName });
    } catch (error) {
      // A refusal carries its status; a lookup that failed carries a code and its own wording
      if (error.status) return res.status(error.status).json({ error: error.message });
      if (error.code) return res.status(400).json({ error: error.message, errorCode: error.code });
      req.log?.error({ err: error }, 'Could not start a recording on request');
      return res.status(500).json({ error: watch ? 'Could not start watching' : 'Could not start the recording' });
    }
  };
  router.post('/api/live/record', verifyToken, startNow(false));
  router.post('/api/live/watch', verifyToken, startNow(true));

  // A watched stream becomes a recording, from where the watching began
  router.post('/api/live/:videoId/keep', verifyToken, async (req, res) => {
    try {
      const row = await recorder().keep(Number(req.params.videoId));
      return res.json({ videoId: row.id, title: row.youTubeVideoName });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      req.log?.error({ err: error }, 'Could not keep a watched stream');
      return res.status(500).json({ error: 'Could not keep this stream' });
    }
  });

  router.post('/api/live/:videoId/stop', verifyToken, (req, res) => {
    const stopped = recorder().stop(Number(req.params.videoId));
    if (stopped === 'watch') return res.json({ message: 'Stopped watching; nothing was saved' });
    if (stopped) return res.json({ message: 'Recording stopped; saving what was recorded' });
    return res.status(400).json({ error: 'Video is not being recorded' });
  });

  return router;
}

module.exports = createLiveRoutes;
