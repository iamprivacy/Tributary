const { Model, DataTypes } = require('sequelize');
const { sequelize } = require('../db');

class Channel extends Model {}

Channel.init(
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
      allowNull: false,
    },
    channel_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    title: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    url: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    uploader: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    folder_name: {
      type: DataTypes.STRING(255),
      allowNull: true,
      defaultValue: null,
    },
    lastFetchedByTab: {
      type: DataTypes.TEXT,
      allowNull: true,
      defaultValue: null,
    },
    enabled: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    available_tabs: {
      type: DataTypes.TEXT,
      allowNull: true,
      defaultValue: null,
    },
    hidden_tabs: {
      type: DataTypes.TEXT,
      allowNull: true,
      defaultValue: null,
    },
    auto_download_enabled_tabs: {
      type: DataTypes.TEXT,
      allowNull: false,
      defaultValue: 'video',
    },
    sub_folder: {
      type: DataTypes.TEXT,
      allowNull: true,
      defaultValue: null,
    },
    video_quality: {
      type: DataTypes.TEXT,
      allowNull: true,
      defaultValue: null,
    },
    min_duration: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: null,
    },
    max_duration: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: null,
    },
    additional_tags: {
      type: DataTypes.TEXT,
      allowNull: true,
      defaultValue: null,
    },
    title_filter_regex: {
      type: DataTypes.TEXT,
      allowNull: true,
      defaultValue: null,
    },
    audio_format: {
      type: DataTypes.STRING(20),
      allowNull: true,
      defaultValue: null,
    },
    default_rating: {
      type: DataTypes.STRING(50),
      allowNull: true,
      defaultValue: null,
      comment: 'Default rating to apply to unrated videos in this channel',
    },
    skip_video_folder: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
      defaultValue: null,
      comment: 'When true, videos are stored directly in the channel folder without per-video subfolders',
    },
    m3u_enabled: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    m3u_sort_order: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'oldest_first',
    },
    auto_removal_protected: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      comment: 'When true, no videos from this channel are ever auto-removed',
    },
    auto_removal_keep_recent_count: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: null,
      comment: 'Auto-removal always keeps this many of the channel\'s most recent downloads (null = disabled)',
    },
    terminated_at: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
    tab_video_counts: {
      type: DataTypes.TEXT,
      allowNull: true,
      defaultValue: null,
    },
    tab_counts_attempted_at: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
    feed_checked_at: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
    // Tributary: the site the channel is on, and that site's own channel id
    platform: {
      type: DataTypes.STRING(16),
      allowNull: false,
      defaultValue: 'youtube',
    },
    platform_channel_id: {
      type: DataTypes.STRING,
      allowNull: true,
      defaultValue: null,
    },
    // Tributary: record this channel's live streams (Rumble, Twitch, Kick), and
    // whether the platform's later VOD is skipped ('skip') or downloaded too ('keep')
    record_live: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    live_vod: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'skip',
    },
    // Tributary: Plex shows the year seasons ('show') or one list, newest first ('hide')
    plex_seasons: {
      type: DataTypes.STRING(8),
      allowNull: false,
      defaultValue: 'show',
    },
    // Tributary: channel downloads fetch members-only videos too (off: skip them)
    download_members_only: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    // Tributary: list the channel's clips on a Clips tab (Twitch, Kick)
    include_clips: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    // Tributary: the creator this channel belongs to (creators.id; no foreign key)
    creator_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: null,
    },
  },
  {
    sequelize,
    modelName: 'Channel',
    timestamps: false,
    tableName: 'channels',
    underscored: true,
  }
);

module.exports = Channel;
