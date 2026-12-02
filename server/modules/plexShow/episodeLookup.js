// A new Plex TV show episode for a video, numbered against the episodes
// already stored in its Season folder (rows in the database and files on
// disk). Used by the download post-processor and the live recorder.
const path = require('path');
const { Op } = require('sequelize');
const { Video } = require('../../models');
const logger = require('../../logger');
const plexEpisodes = require('./episodeNumbers');

/**
 * @param {Object} video
 * @param {string} video.id - The video id (youtubeId)
 * @param {number} [video.timestamp] - Unix seconds of the upload (or stream start)
 * @param {string} [video.upload_date] - YYYYMMDD, used when there is no timestamp
 * @param {string} video.showFolder - The channel folder
 * @returns {Promise<string>} The episode, e.g. S2026E11271230
 */
async function assignForVideo({ id, timestamp, upload_date: uploadDate, showFolder }) {
  const day = plexEpisodes.dayOf({ timestamp, upload_date: uploadDate });
  const seasonDir = path.join(showFolder, plexEpisodes.seasonFolder(plexEpisodes.prefixFor(day)));
  let takenFromDb = [];
  try {
    const under = { [Op.like]: `${`${seasonDir}${path.sep}`.replace(/[\\%_]/g, '\\$&')}%` };
    const rows = await Video.findAll({
      where: { [Op.or]: [{ filePath: under }, { audioFilePath: under }] },
      attributes: ['plex_episode', 'filePath', 'audioFilePath'],
      raw: true,
    });
    takenFromDb = rows.map((r) => r.plex_episode
      || (plexEpisodes.EPISODE_IN_NAME.exec(path.basename(r.filePath || r.audioFilePath || '')) || [])[1]);
  } catch (err) {
    logger.warn({ err, id }, 'Post-process: episode numbers in use could not be read; numbering from the files on disk');
  }
  return plexEpisodes.assignEpisode({ id, timestamp, upload_date: uploadDate, seasonDir, takenFromDb });
}

module.exports = { assignForVideo };
