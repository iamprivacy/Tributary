const express = require('express');
const path = require('path');
const logger = require('../logger');

// Tributary: the Changelog page shows the CHANGELOG.md shipped in the image
// (the client may not fetch other sites: connect-src 'self').
const CHANGELOG_PATH = path.join(__dirname, '../../CHANGELOG.md');

function createChangelogRoutes({ verifyToken, filePath = CHANGELOG_PATH }) {
  const router = express.Router();

  router.get('/api/changelog', verifyToken, (req, res) => {
    res.type('text/plain; charset=utf-8').sendFile(filePath, (err) => {
      if (err && !res.headersSent) {
        logger.warn({ err: err.message }, 'Could not read CHANGELOG.md');
        res.status(404).json({ error: 'Changelog not found' });
      }
    });
  });

  return router;
}

module.exports = createChangelogRoutes;
