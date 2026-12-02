const { DataTypes, Model } = require('sequelize');
const { sequelize } = require('../db');

// A range of a video saved as its own file in the show's Other folder (modules/clips).
class Clip extends Model {}

Clip.init({
  id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
  channel_id: { type: DataTypes.STRING(255), allowNull: true },
  video_id: { type: DataTypes.INTEGER, allowNull: true },
  title: { type: DataTypes.STRING(512), allowNull: false },
  start_seconds: { type: DataTypes.FLOAT, allowNull: false },
  end_seconds: { type: DataTypes.FLOAT, allowNull: false },
  duration: { type: DataTypes.FLOAT, allowNull: true },
  exact: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'making' },
  file_path: { type: DataTypes.STRING(1024), allowNull: true },
  file_size: { type: DataTypes.BIGINT, allowNull: true },
  error_message: { type: DataTypes.TEXT, allowNull: true },
  created_at: { type: DataTypes.DATE, allowNull: true },
  finished_at: { type: DataTypes.DATE, allowNull: true },
}, {
  sequelize,
  modelName: 'Clip',
  tableName: 'clips',
  timestamps: false,
});

module.exports = Clip;
