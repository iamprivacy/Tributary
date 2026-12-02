const express = require('express');

/**
 * Live recording routes (Tributary): what is being recorded and which followed
 * channels are live, and a way to stop a recording and keep what it has.
 */
function createLiveRoutes({ verifyToken, liveRecorder: injected }) {
  const router = express.Router();
  // Loaded on first request so that registering routes does not pull in the
  // recorder's whole dependency tree (the route tests stub parts of it).
  const recorder = () => injected || require('../modules/live/liveRecorder');

  router.get('/api/live', verifyToken, async (req, res) => {
    try {
      res.json(await recorder().status());
    } catch (error) {
      res.status(500).json({ error: 'Could not read the live status' });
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
