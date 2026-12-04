const { Model, DataTypes } = require('sequelize');
const { sequelize } = require('../db');

class Video extends Model {}

Video.init(
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
      allowNull: false,
    },
    youtubeId: {
      type: DataTypes.STRING,
      allowNull: false,
      unique: true,
    },
    youTubeChannelName: {
      type: DataTypes.STRING,
      allowNull: false,
      field: 'youtube_channel_name',
    },
    youTubeVideoName: {
      type: DataTypes.STRING,
      allowNull: false,
      field: 'youtube_video_name',
    },
    duration: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    originalDate: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    channel_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    filePath: {
      type: DataTypes.STRING(500),
      allowNull: true,
    },
    fileSize: {
      type: DataTypes.BIGINT,
      allowNull: true,
    },
    audioFilePath: {
      type: DataTypes.STRING(500),
      allowNull: true,
    },
    audioFileSize: {
      type: DataTypes.BIGINT,
      allowNull: true,
    },
    removed: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    // See modules/videoRemovalState.js: why a removed row has no file.
    // NULL on a removed row = removed before the reason was recorded.
    removed_reason: {
      type: DataTypes.STRING(32),
      allowNull: true,
      defaultValue: null,
    },
    removed_at: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
    removed_detail: {
      type: DataTypes.STRING(255),
      allowNull: true,
      defaultValue: null,
    },
    media_type: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'video',
    },
    youtube_removed: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    youtube_removed_checked_at: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
    last_downloaded_at: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
    content_rating: {
      type: DataTypes.JSON,
      allowNull: true,
      comment: 'Raw content rating object from YouTube/yt-dlp',
    },
    age_limit: {
      type: DataTypes.INTEGER,
      allowNull: true,
      comment: 'Age limit from yt-dlp',
    },
    normalized_rating: {
      type: DataTypes.STRING(50),
      allowNull: true,
      comment: 'Normalized rating for Plex/Kodi (e.g., "R", "PG-13", "TV-14")',
    },
    rating_source: {
      type: DataTypes.STRING(100),
      allowNull: true,
      comment: 'Source of the rating',
    },
    protected: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    video_resolution: {
      type: DataTypes.STRING(20),
      allowNull: true,
      defaultValue: null,
      comment: 'Actual downloaded pixel dimensions, e.g. "1920x1080"; "0x0" = probe failed',
    },
    // Tributary: the video's real link (other platforms; YouTube leaves it empty)
    video_url: {
      type: DataTypes.STRING(512),
      allowNull: true,
      defaultValue: null,
    },
    // Tributary: the Plex TV show episode (S2026E11271230), kept on re-download
    plex_episode: {
      type: DataTypes.STRING(16),
      allowNull: true,
      defaultValue: null,
    },
    // Tributary: a recorded live stream has origin 'live' (null = downloaded),
    // its stream id, its VOD id once known and live_state recording, saving,
    // completed or failed
    origin: {
      type: DataTypes.STRING(16),
      allowNull: true,
      defaultValue: null,
    },
    stream_id: {
      type: DataTypes.STRING(64),
      allowNull: true,
      defaultValue: null,
    },
    vod_id: {
      type: DataTypes.STRING(255),
      allowNull: true,
      defaultValue: null,
    },
    live_state: {
      type: DataTypes.STRING(16),
      allowNull: true,
      defaultValue: null,
    },
    // Tributary: recorded on request, so it goes on without the channel's switch
    live_manual: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    // Tributary: watched, not recorded. The row is deleted when the watch ends,
    // unless it was kept (the flag is then cleared). Library lists leave it out.
    live_watch: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
  },
  {
    sequelize,
    modelName: 'Video',
    tableName: 'videos',
    timestamps: false,
    underscored: true,
  }
);

module.exports = Video;
