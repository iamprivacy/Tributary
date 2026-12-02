// The folder a new channel gets. Folder names stay plain; only when another
// channel already uses the same name does the new one's folder carry its
// platform, for example "xQc (Kick)". The name is chosen once, when the channel
// is added, and stored in channels.folder_name; nothing ever renames a folder.
const LABELS = {
  youtube: 'YouTube',
  rumble: 'Rumble',
  twitch: 'Twitch',
  kick: 'Kick',
  odysee: 'Odysee',
  bitchute: 'BitChute',
};

// A NAS compares names with case, a Mac without: a case-only difference
// counts as the same folder.
const sameKey = (name) => String(name || '').normalize('NFC').toLowerCase();

const withPlatform = (name, platform) => `${name} (${LABELS[platform] || platform})`;

/**
 * The folder name for a new channel, given the other channel rows.
 * Rows of the same creator share a folder. A YouTube channel clashes only with
 * another platform's channel: two YouTube channels behave as in Youtarr.
 * shortcut: a second clash on the suffixed name is not resolved; add the
 * platform's channel id if two same-named channels on one platform ever appear.
 * @param {string} name - The plain folder name (already sanitized)
 * @param {string} platform - 'youtube', 'rumble', ...
 * @param {Array<Object>} others - Rows with folder_name, uploader, platform, creator_id
 * @param {number|null} creatorId - The new channel's creator, if any
 * @returns {string}
 */
function pickFolderName(name, platform, others, creatorId = null) {
  const clash = others.some((row) => {
    const rowPlatform = row.platform || 'youtube';
    if (platform === 'youtube' && rowPlatform === 'youtube') return false;
    if (creatorId != null && row.creator_id === creatorId) return false;
    return sameKey(row.folder_name || row.uploader) === sameKey(name);
  });
  return clash ? withPlatform(name, platform) : name;
}

/**
 * The folder name for a channel being added, read against every other channel
 * row (disabled ones too: their files stay on disk).
 * @param {string} name - The plain folder name (already sanitized)
 * @param {string} platform
 * @param {string} channelId - The new row's channel_id (left out of the compare)
 * @param {number|null} creatorId
 * @returns {Promise<string>}
 */
async function chooseFolderName(name, platform, channelId, creatorId = null) {
  if (!name) return name;
  const Channel = require('../../models/channel'); // lazy: post-processing loads this file for isYoutubeClashFolder alone
  const rows = await Channel.findAll({
    attributes: ['channel_id', 'folder_name', 'uploader', 'platform', 'creator_id'],
    raw: true,
  });
  return pickFolderName(name, platform, rows.filter((row) => row.channel_id !== channelId), creatorId);
}

/**
 * Whether a YouTube channel's stored folder is the one chosen at add time for a
 * clash: yt-dlp's own folder name plus " (YouTube)".
 * @param {string|null} folderName - channels.folder_name
 * @param {string} downloadedFolderName - The folder yt-dlp wrote to
 * @returns {boolean}
 */
function isYoutubeClashFolder(folderName, downloadedFolderName) {
  return Boolean(folderName && downloadedFolderName) && folderName === withPlatform(downloadedFolderName, 'youtube');
}

module.exports = { pickFolderName, chooseFolderName, isYoutubeClashFolder, withPlatform };
