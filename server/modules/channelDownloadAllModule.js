const ChannelVideo = require('../models/channelvideo');
const { Video, Channel } = require('../models');
const downloadModule = require('./downloadModule');
const { channelDownloadAllJobLabel } = require('./download/jobTypes');
const { MEDIA_TAB_TYPE_MAP } = require('./tabsUtils');
const logger = require('../logger');
const videoActivity = require('./download/videoActivity');
const goneVideoArchive = require('./goneVideoArchive'); // Tributary
const membersAccess = require('./membersAccess');
const { buildWatchUrl } = require('./constants/youtube');
const platforms = require('./platforms'); // Tributary

// "Download all videos for a channel" (one tab at a time). Assumes the caller
// already ran the fetch-all ("Load More") flow, so channelvideos is complete.
class ChannelDownloadAllModule {
  // Tributary: channel (optional) tells another platform's channel apart
  async getDownloadableVideos(channelId, tabType, channel = null) {
    const mediaType = MEDIA_TAB_TYPE_MAP[tabType] || 'video';

    const rows = await ChannelVideo.findAll({
      where: {
        channel_id: channelId,
        media_type: mediaType,
        ignored: false,
        youtube_removed: false,
      },
      attributes: ['youtube_id', 'duration', 'availability', 'live_status', 'video_url', 'expires_at'], // Tributary: video_url, expires_at
      // Tributary: another platform's videos with no expiry keep the order of the listing, newest first (YouTube keeps Youtarr's)
      ...(platforms.isOtherPlatform(channel) && { order: [['publishedAt', 'DESC']] }),
    });

    // Mirror the yt-dlp match filter (members-only rule from
    // membersAccess.buildDownloadFilter, !is_live, live_status!=is_upcoming)
    // so the preview count matches what yt-dlp will accept: members-only
    // videos count only when cookies are set and have not been denied them.
    // Tributary: members-only access is YouTube's; yt-dlp's filter decides elsewhere
    const membersOnlyIds = platforms.isOtherPlatform(channel) ? [] : rows
      .filter((row) => row.availability === 'subscriber_only')
      .map((row) => row.youtube_id);
    const membersStates = membersOnlyIds.length > 0
      ? await membersAccess.getStates(membersOnlyIds, { knownMembersOnly: new Set(membersOnlyIds) })
      : new Map();
    const candidates = rows.filter(
      (row) =>
        !membersAccess.isBlockedState(membersStates.get(row.youtube_id)) &&
        row.live_status !== 'is_live' &&
        row.live_status !== 'is_upcoming'
    );

    if (candidates.length === 0) {
      return [];
    }

    const ids = candidates.map((row) => row.youtube_id);
    const existing = await Video.findAll({
      where: { youtubeId: ids },
      attributes: ['youtubeId', 'removed'],
    });
    // Tributary: videos with a file are excluded, and so is anything yt-dlp
    // will still skip as archived: deleted videos when download history is
    // kept, cleanup-removed ones, and archive lines with no row. Deleted
    // videos whose line is released before the run (goneVideoArchive) count.
    const present = new Set(existing.filter((video) => !video.removed).map((video) => video.youtubeId));
    const held = await goneVideoArchive.heldIds(ids.filter((id) => !present.has(id)));

    return candidates
      .filter((row) => !present.has(row.youtube_id) && !held.has(row.youtube_id) && !videoActivity.isActive(row.youtube_id))
      .map((row) => ({
        youtube_id: row.youtube_id,
        duration: row.duration,
        // Tributary: other platforms' real link and expiry (YouTube rows have none)
        ...(row.video_url && { video_url: row.video_url, expires_at: row.expires_at }),
      }));
  }

  async getPreview(channelId, tabType) {
    const channel = await this.findChannelOrThrow(channelId);
    const videos = await this.getDownloadableVideos(channelId, tabType, channel); // Tributary: channel

    let totalDurationSeconds = 0;
    let missingDurations = 0;
    for (const video of videos) {
      if (video.duration == null) {
        missingDurations += 1;
      } else {
        totalDurationSeconds += video.duration;
      }
    }

    return { count: videos.length, totalDurationSeconds, missingDurations };
  }

  async startDownloadAll(channelId, tabType, overrideSettings = {}) {
    const channel = await this.findChannelOrThrow(channelId);
    const videos = await this.getDownloadableVideos(channelId, tabType, channel); // Tributary: channel

    if (videos.length === 0) {
      return { queued: 0 };
    }

    // The selection already excludes downloaded videos, so allowRedownload is dropped.
    const settings = { ...overrideSettings };
    delete settings.allowRedownload;

    // Tributary: another platform's videos go by their own link, expiring first
    const urls = platforms.isOtherPlatform(channel)
      ? platforms.expiringFirst(videos).map((video) => video.video_url).filter(Boolean)
      : videos.map((video) => buildWatchUrl(video.youtube_id));
    const admission = await downloadModule.doSpecificDownloads({
      body: {
        urls,
        overrideSettings: settings,
        channelId,
        jobLabel: channelDownloadAllJobLabel(channel),
      },
    });

    logger.info(
      { channelId, tabType, count: urls.length },
      'Queued channel download-all job'
    );

    return { queued: admission.queued };
  }

  async findChannelOrThrow(channelId) {
    const channel = await Channel.findOne({ where: { channel_id: channelId } });
    if (!channel) {
      throw new Error('CHANNEL_NOT_FOUND');
    }
    return channel;
  }
}

module.exports = new ChannelDownloadAllModule();
