// Youtarr's channel run for channels on other platforms. yt-dlp cannot list
// these channels usefully (Rumble walks every page, Twitch and Kick list
// nothing), so the run refreshes the listing through the helper and hands
// yt-dlp the chosen videos' own links. The choice follows Youtarr's: the
// newest N listed videos, then the ones already downloaded, ignored or
// filtered out are dropped. It never reaches further back to make up the
// count; only Download All goes through the back catalogue.
const Channel = require('../../models/channel');
const ChannelVideo = require('../../models/channelvideo');
const Video = require('../../models/video');
const goneVideoArchive = require('../goneVideoArchive');
const videoActivity = require('../download/videoActivity');
const playlistFilters = require('../playlistFilters');
const logger = require('../../logger');
const platforms = require('./index');

const { MEDIA_TAB_TYPE_MAP } = require('../tabsUtils');

const { expiringFirst } = platforms;
const RUN_TABS = ['videos', 'clips'];

/**
 * Splits each download group by platform, since one yt-dlp run holds one
 * platform's links. A group of YouTube channels only is returned unchanged
 * (the same object); other platforms' channels move into a group of their
 * own carrying `platform`.
 * @param {Array<Object>} groups - channelDownloadGrouper groups
 * @returns {Array<Object>}
 */
function splitGroupsByPlatform(groups) {
  const result = [];
  for (const group of groups) {
    const byPlatform = new Map();
    const youtube = [];
    for (const channel of group.channels) {
      if (!platforms.isOtherPlatform(channel)) {
        youtube.push(channel);
        continue;
      }
      if (!byPlatform.has(channel.platform)) byPlatform.set(channel.platform, []);
      byPlatform.get(channel.platform).push(channel);
    }
    if (byPlatform.size === 0) {
      result.push(group);
      continue;
    }
    if (youtube.length) result.push({ ...group, channels: youtube });
    for (const [platform, channels] of byPlatform) result.push({ ...group, platform, channels });
  }
  return result;
}

// The listing tabs whose media type the channel auto-downloads ('video' ->
// videos, 'clip' -> clips). Whether the channel has the clips tab at all is
// checked in selectRunVideos, on the full row.
function enabledRunTabs(channel) {
  const enabled = (channel.auto_download_enabled_tabs ?? '').split(',').map((tab) => tab.trim());
  return RUN_TABS.filter((tab) => enabled.includes(MEDIA_TAB_TYPE_MAP[tab]));
}

/**
 * Drops rows the channel's duration and title filters leave out, the way
 * the run's yt-dlp match filter will: the maximum covers its whole final
 * minute (ytdlpCommandBuilder), and an unknown length passes, because the
 * platform run's filter is `duration <=? N` (adaptDownloadArgs).
 */
async function dropFiltered(channel, rows) {
  const min = channel.min_duration ?? null;
  const max = channel.max_duration != null ? channel.max_duration + 59 : null;
  const kept = rows.filter((row) => row.duration == null ||
    ((min == null || row.duration >= min) && (max == null || row.duration <= max)));
  const { filteredIds } = await playlistFilters.findFilteredIds(
    { title_filter_regex: channel.title_filter_regex, min_duration: null, max_duration: null },
    kept
  );
  return kept.filter((row) => !filteredIds.has(row.youtube_id));
}

/**
 * The videos one channel run downloads from one tab of a channel: the listing
 * is refreshed first (a failed refresh leaves the stored rows), then the newest
 * `count` videos are taken and the unwanted ones dropped.
 * shortcut: the refresh lists 50 at most; with count above 50 the older
 * part of the window comes from rows stored by earlier listings.
 * @param {Object} channel - Channel row (channel_id is enough)
 * @param {number} count - Youtarr's videos per channel run
 * @param {Object} [options]
 * @param {boolean} [options.allowRedownload] - keep videos already downloaded
 * @param {string} [options.tabType] - 'videos' (default) or 'clips'
 * @returns {Promise<Array<Object>>} ChannelVideo rows, expiring first
 */
async function selectRunVideos(channel, count, { allowRedownload = false, tabType = 'videos' } = {}) {
  const channelId = channel.channel_id;
  const full = await Channel.findOne({ where: { channel_id: channelId } });
  if (!full || !platforms.platformTabs(full).includes(tabType)) return [];
  try {
    const channelVideoFetcher = require('../channel/channelVideoFetcher');
    await channelVideoFetcher.fetchAndSaveVideosViaYtDlp(full, channelId, tabType);
  } catch (err) {
    logger.warn({ err, channelId }, 'Channel listing refresh failed; choosing from the stored listing');
  }

  // Newest N first, filters after: a downloaded or skipped video still holds
  // its place, so a later run never steps back to older videos.
  const newest = await ChannelVideo.findAll({
    where: { channel_id: channelId, media_type: MEDIA_TAB_TYPE_MAP[tabType] },
    order: [['publishedAt', 'DESC']],
    limit: Math.max(1, Math.floor(Number(count)) || 1),
    attributes: ['youtube_id', 'title', 'duration', 'live_status', 'ignored', 'youtube_removed', 'video_url', 'expires_at'],
  });

  let rows = newest.filter((row) => row.video_url && !row.ignored && !row.youtube_removed &&
    row.live_status !== 'is_live' && row.live_status !== 'is_upcoming');
  if (!allowRedownload && rows.length) {
    const ids = rows.map((row) => row.youtube_id);
    const existing = await Video.findAll({ where: { youtubeId: ids }, attributes: ['youtubeId', 'removed'] });
    // As in Download All: a deleted video counts only while its archive line is held.
    const present = new Set(existing.filter((video) => !video.removed).map((video) => video.youtubeId));
    const held = await goneVideoArchive.heldIds(ids.filter((id) => !present.has(id)));
    rows = rows.filter((row) => !present.has(row.youtube_id) && !held.has(row.youtube_id));
  }
  rows = rows.filter((row) => !videoActivity.isActive(row.youtube_id));
  return expiringFirst(await dropFiltered(full, rows));
}

/**
 * The video links a channel run hands yt-dlp for one platform group.
 * @param {Array<Object>} channels - The group's channels (one platform)
 * @param {number} count - Youtarr's videos per channel run
 * @param {Object} [options] - see selectRunVideos
 * @returns {Promise<string[]>}
 */
async function runLinks(channels, count, options = {}) {
  const rows = [];
  for (const channel of channels) {
    for (const tabType of enabledRunTabs(channel)) {
      rows.push(...await selectRunVideos(channel, count, { ...options, tabType }));
    }
  }
  return expiringFirst(rows).map((row) => row.video_url);
}

/**
 * Whether any enabled channel on another platform takes part in channel runs.
 * @returns {Promise<boolean>}
 */
async function hasRunChannels() {
  const channels = await Channel.findAll({
    where: { enabled: true },
    attributes: ['platform', 'auto_download_enabled_tabs'],
  });
  return channels.some((channel) => platforms.isOtherPlatform(channel) && enabledRunTabs(channel).length > 0);
}

module.exports = { splitGroupsByPlatform, expiringFirst, selectRunVideos, runLinks, hasRunChannels };
