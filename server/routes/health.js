const express = require('express');
const router = express.Router();
const logger = require('../logger');
const databaseHealth = require('../modules/databaseHealthModule');
const ytdlpModule = require('../modules/ytdlpModule');
const { getNewerRelease } = require('../modules/release/latestRelease'); // Tributary:

/**
 * Creates health routes
 * @param {Object} deps - Dependencies
 * @param {Function} deps.getCachedYtDlpVersion - Function to get cached yt-dlp version
 * @param {Function} deps.verifyToken - Authentication middleware
 * @param {Object} deps.configModule - Configuration module
 * @param {Object} deps.scheduledTaskRuns - Scheduled task run history
 * @param {Object} deps.ytdlpUpdateRunSummary - Maps yt-dlp update results to and from run records
 * @param {Object} deps.scheduledTaskManager - Starts and tracks scheduled task runs
 * @returns {express.Router}
 */
module.exports = function createHealthRoutes({
  getCachedYtDlpVersion, verifyToken, configModule, scheduledTaskRuns, ytdlpUpdateRunSummary, scheduledTaskManager,
}) {
  /**
   * @swagger
   * /api/health:
   *   get:
   *     summary: Health check endpoint
   *     description: Returns the health status of the server. Unauthenticated for Docker health checks.
   *     tags: [Health]
   *     security: []
   *     responses:
   *       200:
   *         description: Server is healthy
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 status:
   *                   type: string
   *                   example: healthy
   */
  router.get('/api/health', (req, res) => {
    res.status(200).json({ status: 'healthy' });
  });

  /**
   * @swagger
   * /api/db-status:
   *   get:
   *     summary: Database status endpoint
   *     description: Returns the database health status including connection and schema validity.
   *     tags: [Health]
   *     security: []
   *     responses:
   *       200:
   *         description: Database is healthy
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 status:
   *                   type: string
   *                   example: healthy
   *                 database:
   *                   type: object
   *                   properties:
   *                     connected:
   *                       type: boolean
   *                     schemaValid:
   *                       type: boolean
   *       503:
   *         description: Database is unhealthy
   */
  router.get('/api/db-status', (req, res) => {
    const health = databaseHealth.getStartupHealth();
    const isHealthy = health.database.connected && health.database.schemaValid;

    res.status(isHealthy ? 200 : 503).json({
      status: isHealthy ? 'healthy' : 'error',
      database: health.database
    });
  });

  /**
   * @swagger
   * /getCurrentReleaseVersion:
   *   get:
   *     summary: Get current release version
   *     description: Returns the newest Tributary release from GitHub when it is newer than this app (null otherwise) and the installed yt-dlp version.
   *     tags: [Health]
   *     security: []
   *     responses:
   *       200:
   *         description: Version information
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 version:
   *                   type: string
   *                   description: Newest Tributary release (for example v0.2.0) when newer than this app, else null
   *                 ytDlpVersion:
   *                   type: string
   *                   description: Installed yt-dlp version
   *       500:
   *         description: Failed to fetch version
   */
  // Tributary: asks GitHub for Tributary's newest release; version is null unless it is newer than this app.
  router.get('/getCurrentReleaseVersion', async (req, res) => {
    try {
      const release = await getNewerRelease();
      const response = { version: release ? release.version : null };
      if (release && release.url) response.releaseUrl = release.url;
      const ytDlpVersion = getCachedYtDlpVersion();
      if (ytDlpVersion) {
        response.ytDlpVersion = ytDlpVersion;
      }
      res.json(response);
    } catch (error) {
      logger.error({ err: error }, 'Failed to get the release version');
      res.status(500).json({ error: 'Failed to get the release version' });
    }
  });

  /**
   * @swagger
   * /api/ytdlp/latest-version:
   *   get:
   *     summary: Get yt-dlp version information
   *     description: Returns the current installed yt-dlp version and the latest available version from GitHub for the configured update channel (stable or nightly).
   *     tags: [Health]
   *     security:
   *       - bearerAuth: []
   *     responses:
   *       200:
   *         description: Version information
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 currentVersion:
   *                   type: string
   *                   description: Currently installed yt-dlp version
   *                 latestVersion:
   *                   type: string
   *                   description: Latest yt-dlp version from GitHub
   *                 updateAvailable:
   *                   type: boolean
   *                   description: Whether an update is available
   *                 channel:
   *                   type: string
   *                   enum: [stable, nightly]
   *                   description: Configured yt-dlp update channel
   *                 lastChecked:
   *                   type: string
   *                   format: date-time
   *                   nullable: true
   *                   description: When an update check (scheduled or manual) last ran
   *                 lastUpdated:
   *                   type: string
   *                   format: date-time
   *                   nullable: true
   *                   description: When a new version was last installed
   *                 lastResult:
   *                   type: object
   *                   nullable: true
   *                   description: Outcome of the most recent check ({ status, message?, version? })
   *       401:
   *         description: Unauthorized
   *       500:
   *         description: Failed to fetch version information
   */
  router.get('/api/ytdlp/latest-version', verifyToken, async (req, res) => {
    try {
      const channel = ytdlpModule.normalizeChannel(configModule.getConfig().ytdlpUpdateChannel);
      const currentVersion = getCachedYtDlpVersion();
      const latestVersion = await ytdlpModule.getLatestVersion(channel);
      const updateAvailable = ytdlpModule.isUpdateAvailable(currentVersion, latestVersion);
      const [lastRun, lastUpdate] = await Promise.all([
        scheduledTaskRuns.getLatestRun(ytdlpUpdateRunSummary.TASK_KEY, { statuses: ytdlpUpdateRunSummary.LAST_CHECK_STATUSES }),
        scheduledTaskRuns.getLatestRun(ytdlpUpdateRunSummary.TASK_KEY, { outcome: 'updated' }),
      ]);

      res.json({
        currentVersion,
        latestVersion,
        updateAvailable,
        channel,
        ...ytdlpUpdateRunSummary.toUpdateState({ lastRun, lastUpdate, config: configModule.getConfig() }),
      });
    } catch (error) {
      logger.error({ err: error }, 'Failed to get yt-dlp version information');
      res.status(500).json({ error: 'Failed to get version information' });
    }
  });

  /**
   * @swagger
   * /api/ytdlp/update:
   *   post:
   *     summary: Update yt-dlp
   *     description: Updates yt-dlp to the latest release of the configured update channel (stable or nightly) via --update-to.
   *     tags: [Health]
   *     security:
   *       - bearerAuth: []
   *     responses:
   *       200:
   *         description: Update result
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 success:
   *                   type: boolean
   *                   description: Whether the update succeeded
   *                 message:
   *                   type: string
   *                   description: Status message
   *                 newVersion:
   *                   type: string
   *                   description: New version after update (if applicable)
   *       401:
   *         description: Unauthorized
   *       403:
   *         description: yt-dlp is managed by the hosting platform
   *       409:
   *         description: An update is already running
   *       503:
   *         description: The task is not registered yet (server still starting or database unavailable)
   *       500:
   *         description: Update failed
   */
  router.post('/api/ytdlp/update', verifyToken, async (req, res) => {
    try {
      if (configModule.isElfhostedPlatform()) {
        return res.status(403).json({
          success: false,
          message: 'yt-dlp is managed by the platform and cannot be updated from Tributary.',
        });
      }

      const outcome = await scheduledTaskManager.runNow(ytdlpUpdateRunSummary.TASK_KEY, {
        trigger: 'manual',
        enforceEnabled: false,
        enforceCooldown: false,
      });
      if (!outcome.started) {
        const message = outcome.reason === 'running' ? 'An update is already in progress' : outcome.message;
        return res.status(outcome.reason === 'not-registered' ? 503 : 409).json({ success: false, message });
      }
      // The task records the run and refreshes the cached version itself.
      const record = await outcome.completion;
      return res.json({
        success: record.status === 'success',
        message: record.message,
        newVersion: record.details && record.details.version ? record.details.version : undefined,
      });
    } catch (error) {
      logger.error({ err: error }, 'Failed to update yt-dlp');
      res.status(500).json({
        success: false,
        message: 'Update failed due to an unexpected error',
      });
    }
  });

  return router;
};
