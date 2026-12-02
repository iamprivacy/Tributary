const express = require('express');
const logger = require('../logger');

/**
 * Creator routes (Tributary): the creators list the client uses for "Also on"
 * links and the creator filters. Creators are made and left through channel settings.
 */
function createCreatorRoutes({ verifyToken, creatorsModule: injected }) {
  const router = express.Router();
  const creators = () => injected || require('../modules/creators/creatorsModule');

  router.get('/api/creators', verifyToken, async (req, res) => {
    try {
      res.json(await creators().list());
    } catch (error) {
      logger.error({ err: error }, 'Failed to list creators');
      res.status(500).json({ error: error.message });
    }
  });

  return router;
}

module.exports = createCreatorRoutes;
