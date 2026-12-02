const logger = require('../../logger');
const configModule = require('../configModule');
const serverRegistry = require('./serverRegistry');
const plexModule = require('../plexModule');
const { extractSubfolderFromAbsPath } = require('../filesystem/pathBuilder');

// Requires only serverRegistry, never the mediaServers index: downloadModule
// loads this file, and its tests cannot load the models index.

/**
 * Ask every connected media server to pick up the files a finished download
 * job added. Callers invoke this once per job, and only when the job
 * downloaded something. Never rejects: a refresh failure must not affect the
 * job, so it is logged as a warning instead.
 */
async function refreshAfterDownload() {
  let adapters;
  try {
    adapters = serverRegistry.getEnabledAdapters(configModule.getConfig());
  } catch (err) {
    logger.warn({ err }, 'Could not resolve media servers for the post-download library refresh');
    return;
  }

  await Promise.all(adapters.map(async (adapter) => {
    try {
      await adapter.refreshAfterDownload();
    } catch (err) {
      logger.warn({ err, serverType: adapter.serverType }, 'Post-download library refresh failed');
    }
  }));
}

// Tributary: refreshAfterFile is new.
/**
 * A clip or a live recording is saved outside a download job, so Plex (which
 * downloadCompletionEffects refreshes itself, not through an adapter) must be
 * asked here too, for the library its file belongs to. { force: true } makes Plex
 * rescan folders it thinks are unchanged (a clip in a show's Other folder needs it).
 * Never rejects.
 */
async function refreshAfterFile(filePath, options = {}) {
  try {
    const subfolder = extractSubfolderFromAbsPath(filePath, configModule.directoryPath);
    await plexModule.refreshLibrariesForSubfolders([subfolder], options);
  } catch (err) {
    logger.warn({ err }, 'Could not refresh Plex after a saved file');
  }
  await refreshAfterDownload();
}

module.exports = { refreshAfterDownload, refreshAfterFile };
