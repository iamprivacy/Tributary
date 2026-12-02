const express = require('express');
const logger = require('../logger');

/**
 * Platform health routes (Tributary): tool versions, each platform's last
 * successful check, and a test that lists a few videos of one platform's channel.
 */
function createPlatformHealthRoutes({ verifyToken, getCachedYtDlpVersion, platformHealth: injected }) {
  const router = express.Router();
  const health = () => injected || require('../modules/health/platformHealth');

  router.get('/api/platform-health', verifyToken, async (req, res) => {
    try {
      const [tools, platforms] = await Promise.all([health().tools(getCachedYtDlpVersion), health().platforms()]);
      res.json({ tools, platforms });
    } catch (error) {
      logger.error({ err: error }, 'Failed to read platform health');
      res.status(500).json({ error: error.message });
    }
  });

  router.post('/api/platform-health/:platform/test', verifyToken, async (req, res) => {
    try {
      res.json(await health().test(req.params.platform));
    } catch (error) {
      if (error.status === 400) return res.status(400).json({ error: error.message });
      logger.error({ err: error }, 'Platform test failed');
      return res.status(500).json({ error: error.message });
    }
  });

  return router;
}

module.exports = createPlatformHealthRoutes;
