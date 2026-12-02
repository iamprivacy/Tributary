const { DataTypes, Model } = require('sequelize');
const { sequelize } = require('../db');

// One person's channels across platforms (modules/creators); channels.creator_id points here.
class Creator extends Model {}

Creator.init({
  id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
  name: { type: DataTypes.STRING(255), allowNull: false },
  created_at: { type: DataTypes.DATE, allowNull: true },
}, {
  sequelize,
  modelName: 'Creator',
  tableName: 'creators',
  timestamps: false,
});

module.exports = Creator;
