const { Op } = require('sequelize');
const ChannelVideo = require('../../models/channelvideo');
const { platformForUrl, GENERIC } = require('./index');

const YOUTUBE_ID_IN_LINK = /(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/;

/**
 * The ids of ignored channel videos that the pasted links point at, so their
 * archive lines can be released for a manual download. YouTube links match by
 * id; another platform's cleaned link matches the video_url stored with the row.
 * @param {string[]} urls - Links of one manual download
 * @returns {Promise<string[]>} youtube_id values
 */
async function ignoredIdsForLinks(urls) {
  const ids = urls.map((url) => (url.match(YOUTUBE_ID_IN_LINK) || [])[1]).filter(Boolean);
  // Other sites have no channels, so no channel video rows to release
  const links = urls.filter((url) => ![null, GENERIC].includes(platformForUrl(url)));
  const either = [];
  if (ids.length > 0) either.push({ youtube_id: ids });
  if (links.length > 0) either.push({ video_url: links });
  if (either.length === 0) return [];

  const rows = await ChannelVideo.findAll({
    where: { ignored: true, [Op.or]: either },
    attributes: ['youtube_id'],
  });
  return rows.map((row) => row.youtube_id);
}

module.exports = { ignoredIdsForLinks };
