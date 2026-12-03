// Tributary: a channel's Plex show lists its year seasons (Plex's default) or,
// with plex_seasons 'hide', all its episodes in one list, newest first. Plex
// keeps both as prefs of the show itself, so every Plex app follows them, and
// they can only be set once Plex has scanned the show's first episode.
const axios = require('axios');
const { Op } = require('sequelize');
const logger = require('../../logger');
const configModule = require('../configModule');
const { isPlexShowMode } = require('./layout');
const PlexAdapter = require('../mediaServers/adapters/plexAdapter');
const { REQUEST_TIMEOUT_MS, describeHttpError } = require('../mediaServers/adapters/baseAdapter');

// -1 is "library default" for both, so showing seasons again leaves nothing of Tributary's behind.
const PREFS = {
  hide: { flattenSeasons: 1, episodeSort: 1 },
  show: { flattenSeasons: -1, episodeSort: -1 },
};
// After a download Plex is still scanning, so the new episode can take a while to appear.
const SCAN_WAITS_MS = [15000, 30000, 60000, 120000];

const modeOf = (channel) => (channel.plex_seasons === 'hide' ? 'hide' : 'show');

// The Plex show holding filePath, or null when Plex has not listed the file (yet)
// or it is not an episode (a movie library).
async function showKey(adapter, filePath, waitsMs) {
  let episode = await adapter.resolveItemIdByFilepath(filePath);
  for (const wait of waitsMs) {
    if (episode) break;
    await new Promise((resolve) => setTimeout(resolve, wait));
    episode = await adapter.resolveItemIdByFilepath(filePath);
  }
  if (!episode) return null;
  const res = await axios.get(`${adapter.url}/library/metadata/${episode}`, {
    params: { 'X-Plex-Token': adapter.token }, timeout: REQUEST_TIMEOUT_MS,
  });
  const meta = (res.data?.MediaContainer?.Metadata || [])[0];
  return meta?.grandparentRatingKey ? String(meta.grandparentRatingKey) : null;
}

/**
 * Sets each channel's Plex show to its plex_seasons choice. onlyHidden skips
 * channels left at 'show', so a show the user changed in Plex by hand is kept.
 * Never rejects: Plex being away or the show not scanned yet is only logged.
 */
async function apply(channelIds, { onlyHidden = false, waitsMs = [] } = {}) {
  try {
    const config = configModule.getConfig();
    if (!isPlexShowMode(config) || !config.plexUrl || !config.plexApiKey || !channelIds.length) return;
    const { Channel, Video } = require('../../models');
    const channels = await Channel.findAll({ where: { channel_id: channelIds } });
    const adapter = new PlexAdapter(config);
    for (const channel of channels) {
      const mode = modeOf(channel);
      if (onlyHidden && mode !== 'hide') continue;
      const video = await Video.findOne({
        where: { channel_id: channel.channel_id, removed: false, filePath: { [Op.ne]: null } },
        // The oldest file: the newest is often the download Plex hasn't scanned yet
        order: [['id', 'ASC']],
        attributes: ['filePath'],
      });
      if (!video) continue;
      try {
        const show = await showKey(adapter, video.filePath, waitsMs);
        if (!show) {
          logger.info({ channelId: channel.channel_id }, 'Plex has no show for this channel yet; its seasons setting waits for the next download');
          continue;
        }
        await axios.put(`${adapter.url}/library/metadata/${show}/prefs`, null, {
          params: { ...PREFS[mode], 'X-Plex-Token': adapter.token }, timeout: REQUEST_TIMEOUT_MS,
        });
        logger.info({ channelId: channel.channel_id, mode }, 'Set the Plex show seasons display');
      } catch (err) {
        logger.warn({ ...describeHttpError(err), channelId: channel.channel_id }, 'Could not set the Plex show seasons display');
      }
    }
  } catch (err) {
    logger.warn({ err: err.message }, 'Could not set Plex show seasons display');
  }
}

// shortcut: re-applies after every download of a hidden channel (a section
// listing per try) instead of remembering it is done; fine until libraries get huge.
const afterDownload = (channelIds) => apply(channelIds, { onlyHidden: true, waitsMs: SCAN_WAITS_MS });

module.exports = { apply, afterDownload, PREFS };
