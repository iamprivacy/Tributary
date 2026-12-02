// Adding a channel from another platform than YouTube. The helper reads the
// channel; the row is saved through Youtarr's own upsert. Such a channel has
// one tab (videos): no YouTube tab probes, tab counts or feeds.
const logger = require('../../logger');
const MessageEmitter = require('../messageEmitter.js');
const { GLOBAL_DEFAULT_SENTINEL, sanitizeNameLikeYtDlp } = require('../filesystem');
const channelThumbnails = require('../channel/channelThumbnails');
const platforms = require('./index');
const { chooseFolderName } = require('./folderNames');

async function saveAvatar(thumbnailUrl, channelId) {
  if (typeof thumbnailUrl !== 'string' || !/^https?:\/\//i.test(thumbnailUrl)) return;
  try {
    await channelThumbnails.downloadImageToFile(thumbnailUrl, `channelthumb-${channelId}.jpg`);
    await channelThumbnails.resizeChannelThumbnail(channelId);
  } catch (err) {
    logger.warn({ err, channelId }, 'Failed to download channel avatar');
  }
}

/**
 * Add (or refresh) another platform's channel.
 * @param {Object} provisioner - channelProvisioning (passed in, not required, to avoid a require cycle)
 * @param {string} url - The link the user gave
 * @param {string} platform - platforms.platformForUrl(url)
 * @param {boolean} enableChannel
 * @param {Object} initialSettings - Settings for a new row, as upsertChannel takes them
 * @param {boolean} emitMessage
 * @returns {Promise<Object>} The same shape getChannelInfo returns for YouTube, plus platform
 */
async function addPlatformChannel(provisioner, url, platform, enableChannel, initialSettings, emitMessage) {
  const info = await platforms.readChannel(url);
  const channelId = platforms.channelIdFor(platform, info.channel_id);
  if (!channelId || typeof info.url !== 'string' || platforms.platformForUrl(info.url) !== platform) {
    const error = new Error(`Could not read a ${platform} channel from ${url}`);
    error.code = 'CHANNEL_NOT_FOUND';
    throw error;
  }

  const name = info.name || info.handle || String(info.channel_id);
  const savedChannel = await provisioner.upsertChannel({
    id: channelId,
    title: name,
    description: null,
    uploader: name,
    url: info.url,
    folder_name: await chooseFolderName(sanitizeNameLikeYtDlp(name), platform, channelId),
  }, enableChannel, null, initialSettings);
  await savedChannel.update({
    platform,
    platform_channel_id: String(info.channel_id),
    available_tabs: 'videos',
  });

  await saveAvatar(info.thumbnail, channelId);

  if (emitMessage) {
    MessageEmitter.emitMessage('broadcast', null, 'channel', 'channelsUpdated', { text: 'Channel Updated' });
  }

  return {
    id: channelId,
    uploader: name,
    uploader_id: info.handle || String(info.channel_id),
    title: name,
    description: null,
    url: info.url,
    platform,
    platform_channel_id: String(info.channel_id),
    enabled: !!savedChannel.enabled,
    auto_download_enabled_tabs: savedChannel.auto_download_enabled_tabs ?? 'video',
    available_tabs: 'videos',
    sub_folder: GLOBAL_DEFAULT_SENTINEL,
    video_quality: null,
  };
}

module.exports = { addPlatformChannel };
