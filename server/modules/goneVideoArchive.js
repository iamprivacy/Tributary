// Tributary: the download archive (complete.list) marks a video as downloaded
// for good, so yt-dlp skips it in every channel check. Unless keepDownloadHistory
// is on, videos whose files are gone lose that mark and download again. Videos
// automatic cleanup removed keep it (or cleanup would loop), as do ignored videos
// (ignoring writes the line on purpose).
const { Op } = require('sequelize');
const configModule = require('./configModule');
const archiveModule = require('./archiveModule');
const { checkLibraryAvailable, libraryCheckCoversRows } = require('./libraryRootCheck');
const { REMOVAL_REASONS, REMOVAL_STATES, stateWhere } = require('./videoRemovalState');
const logger = require('../logger');

// Read at call time: loading the models index pulls in the database, which
// modules that only pass this along (downloadExecutor) must not do on require.
const models = () => require('../models');

function historyKept() {
  return (configModule.getConfig() || {}).keepDownloadHistory === true;
}

/** Whether a removed row's archive line goes when history is not kept. */
function isReleasableRemoval(reason) {
  return reason !== REMOVAL_REASONS.AUTO_REMOVAL;
}

async function withoutIgnored(youtubeIds) {
  const ignored = await ignoredAmong(youtubeIds);
  return youtubeIds.filter((id) => !ignored.has(id));
}

async function ignoredAmong(youtubeIds) {
  if (youtubeIds.length === 0) return new Set();
  const rows = await models().ChannelVideo.findAll({
    where: { ignored: true, youtube_id: youtubeIds },
    attributes: ['youtube_id'],
    raw: true,
  });
  return new Set(rows.map((row) => row.youtube_id));
}

/**
 * Of the archived ids, the removed videos whose lines go when history is not
 * kept: not auto-removed, not ignored, and not missing while the downloads
 * folder looks unmounted (a dropped mount must not free the whole library).
 * The library probe and the ignored lookup only run for lines that would go.
 * @param {Set<string>} archived - ids listed in the archive
 * @returns {Promise<Set<string>>}
 */
async function releasableIds(archived) {
  if (archived.size === 0) return new Set();
  const removedRows = await models().Video.findAll({
    where: {
      removed: true,
      [Op.or]: [{ removed_reason: null }, { removed_reason: { [Op.ne]: REMOVAL_REASONS.AUTO_REMOVAL } }],
    },
    attributes: ['youtubeId', 'removed_reason'],
    raw: true,
  });
  const rows = removedRows.filter((row) => archived.has(row.youtubeId));
  if (rows.length === 0) return new Set();

  let candidates = rows;
  if (rows.some((row) => row.removed_reason === REMOVAL_REASONS.NOT_FOUND)) {
    const check = await checkLibraryAvailable(configModule.directoryPath, models().Video);
    if (await libraryCheckCoversRows(check, models().Video, stateWhere(REMOVAL_STATES.MISSING))) {
      candidates = rows.filter((row) => row.removed_reason !== REMOVAL_REASONS.NOT_FOUND);
    }
  }
  const ids = candidates.map((row) => row.youtubeId);
  const ignored = await ignoredAmong(ids);
  return new Set(ids.filter((id) => !ignored.has(id)));
}

/**
 * Drop the archive lines of gone videos, unless history is kept. The caller
 * holds archiveAccess so no yt-dlp run is using the file.
 * shortcut: liveRecorder appends to the archive outside archiveAccess; a line it
 * writes during this rewrite can be lost. Rewrites only happen when a line goes.
 * @returns {Promise<number>} lines removed
 */
async function releaseGoneVideos() {
  if (historyKept()) return 0;
  const gone = [...(await releasableIds(archiveModule.readArchivedIds()))];
  if (gone.length === 0) return 0;
  const removed = await archiveModule.removeVideosFromArchive(gone);
  logger.info({ removed }, 'Released archive lines of videos whose files are gone');
  return removed;
}

/**
 * Of these ids, the ones yt-dlp will still skip at the next download: in the
 * archive and not released before it (see releaseGoneVideos).
 * @param {string[]} youtubeIds
 * @returns {Promise<Set<string>>}
 */
async function heldIds(youtubeIds) {
  const archived = archiveModule.filterArchivedVideoIds(youtubeIds);
  if (archived.size === 0 || historyKept()) return archived;
  for (const id of await releasableIds(archived)) archived.delete(id);
  return archived;
}

/**
 * Archive ids the user can forget: no file on record and not ignored.
 * @param {string[]|null} youtubeIds - limit to these; null for every line
 * @returns {Promise<string[]>}
 */
async function forgettableIds(youtubeIds = null) {
  const archived = archiveModule.readArchivedIds();
  let ids = youtubeIds ? [...new Set(youtubeIds)].filter((id) => archived.has(id)) : [...archived];
  if (ids.length === 0) return [];
  const present = await models().Video.findAll({
    where: { removed: false, ...(youtubeIds && { youtubeId: ids }) },
    attributes: ['youtubeId'],
    raw: true,
  });
  const presentIds = new Set(present.map((row) => row.youtubeId));
  ids = ids.filter((id) => !presentIds.has(id));
  const ignored = youtubeIds
    ? await ignoredAmong(ids)
    : new Set((await models().ChannelVideo.findAll({ where: { ignored: true }, attributes: ['youtube_id'], raw: true }))
      .map((row) => row.youtube_id));
  return ids.filter((id) => !ignored.has(id));
}

/**
 * How many lines yt-dlp will keep skipping although the video has no file:
 * what Forget download history is for. Lines the next download frees anyway
 * (history not kept) are left out.
 * @returns {Promise<number>}
 */
async function heldCount() {
  const ids = await forgettableIds();
  if (ids.length === 0 || historyKept()) return ids.length;
  const releasable = await releasableIds(new Set(ids));
  return ids.filter((id) => !releasable.has(id)).length;
}

/**
 * Explicit release, whatever the setting: cleanup-removed and row-less lines
 * go too. The caller holds the archiveAccess purge lock.
 * @param {{youtubeIds?: string[], all?: boolean}} options
 * @returns {Promise<number>} lines removed
 */
async function forget({ youtubeIds = null, all = false }) {
  const ids = await forgettableIds(all ? null : youtubeIds || []);
  if (ids.length === 0) return 0;
  return archiveModule.removeVideosFromArchive(ids);
}

module.exports = {
  historyKept,
  isReleasableRemoval,
  withoutIgnored,
  releasableIds,
  releaseGoneVideos,
  heldIds,
  heldCount,
  forgettableIds,
  forget,
};
