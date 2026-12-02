const { DataTypes, Model } = require('sequelize');
const { sequelize } = require('../db');

// A conversion of a downloaded video still under way (modules/conversionModule).
class VideoConversion extends Model {}

VideoConversion.init({
  id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
  video_id: { type: DataTypes.INTEGER, allowNull: false },
  youtube_id: { type: DataTypes.STRING(255), allowNull: false },
  target: { type: DataTypes.STRING(10), allowNull: false },
  state: { type: DataTypes.STRING(20), allowNull: false },
  token: { type: DataTypes.STRING(36), allowNull: true },
  old_path: { type: DataTypes.STRING(1024), allowNull: true },
  old_size: { type: DataTypes.BIGINT, allowNull: true },
  queued_at: { type: DataTypes.DATE, allowNull: false },
}, {
  sequelize,
  modelName: 'VideoConversion',
  tableName: 'video_conversions',
  timestamps: false,
});

module.exports = VideoConversion;
