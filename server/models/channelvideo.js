const { Model, DataTypes } = require('sequelize');
const { sequelize } = require('../db');

class ChannelVideo extends Model {}

ChannelVideo.init(
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
      allowNull: false,
    },
    youtube_id: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    channel_id: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    title: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    thumbnail: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    duration: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    publishedAt: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    // Provenance of publishedAt: 'exact' (.info.json), 'approximate'
    // (yt-dlp flat-playlist date), 'estimated' (ordering-only placeholder,
    // never displayed). NULL = legacy row, treated like 'approximate'.
    published_at_source: {
      type: DataTypes.STRING,
      allowNull: true,
      defaultValue: null,
    },
    availability: {
      type: DataTypes.STRING,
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
    live_status: {
      type: DataTypes.STRING,
      allowNull: true,
      defaultValue: null,
    },
    ignored: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    ignored_at: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
    // Tributary: the video's real link (other platforms; YouTube leaves it empty)
    video_url: {
      type: DataTypes.STRING(512),
      allowNull: true,
      defaultValue: null,
    },
    // Tributary: the platform's view count when it was last listed (BIGINT reads back as a string)
    view_count: {
      type: DataTypes.BIGINT,
      allowNull: true,
      defaultValue: null,
    },
    // Tributary: when the platform will delete the video (Twitch, Kick)
    expires_at: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
  },
  {
    sequelize,
    modelName: 'ChannelVideo',
    tableName: 'channelvideos',
    timestamps: false,
    underscored: true,
  }
);

module.exports = ChannelVideo;
