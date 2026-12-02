// The link check for a pasted video from a site other than YouTube, in the
// shape Youtarr's videoValidationModule answers, read through the helper.
// Youtarr's validation module is not required here: its YouTube module tree
// stays out of the platform layer.
const logger = require('../../logger');
const archiveModule = require('../archiveModule');
const platforms = require('./index');
const downloads = require('./downloads');

const LIVE_STATUSES = new Set(['is_live', 'is_upcoming']);
const LIVE_ERROR = 'This is a live stream, not a saved video. Live recording is a separate feature.';

async function isDownloaded(videoId) {
  try {
    return await archiveModule.isVideoInArchive(videoId);
  } catch (err) {
    logger.warn({ err, videoId }, 'Error checking archive, assuming video is not duplicate');
    return false;
  }
}

/**
 * Validate another platform's video link.
 * @param {string} url - The link as pasted
 * @returns {Promise<Object>} validation response (isValidUrl, metadata or error/errorCode)
 */
async function validateVideo(url) {
  let cleanedUrl;
  try {
    cleanedUrl = await downloads.cleanVideoLink(url);
  } catch (error) {
    // The module's own refusals (a channel or playlist link) carry no code.
    return { isValidUrl: false, error: error.message, errorCode: error.code || 'NOT_A_VIDEO' };
  }

  let answer;
  try {
    answer = await platforms.runHelper(['video', cleanedUrl]);
  } catch (error) {
    return { isValidUrl: false, error: error.message, errorCode: error.code || 'YT_DLP_ERROR' };
  }

  // yt-dlp would record an open-ended stream.
  if (LIVE_STATUSES.has(answer.live_status)) {
    return { isValidUrl: false, error: LIVE_ERROR, errorCode: 'LIVE_STREAM' };
  }

  const video = platforms.toChannelVideo(answer, null);
  const channel = await downloads.matchDownloadedChannel({
    webpage_url: cleanedUrl,
    channel_id: answer.channel_id,
    channel_url: answer.channel_url,
  });
  const publishedMs = video.publishedAt ? Date.parse(video.publishedAt) : NaN;

  return {
    isValidUrl: true,
    isAlreadyDownloaded: await isDownloaded(answer.video_id),
    isMembersOnly: false,
    membersAccess: null,
    metadata: {
      youtubeId: answer.video_id,
      url: cleanedUrl,
      thumbnailUrl: answer.thumbnail_url || null,
      channelName: answer.channel_name || 'Unknown',
      channelId: channel ? channel.channel_id : null,
      videoTitle: answer.title || 'Unknown',
      duration: answer.duration || 0,
      publishedAt: Number.isFinite(publishedMs) ? Math.floor(publishedMs / 1000) : null,
      availability: video.availability || 'public',
      media_type: video.media_type,
    },
  };
}

module.exports = { validateVideo };
