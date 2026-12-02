'use strict';

const { createTableIfNotExists, addIndexIfMissing, dropTableIfExists } = require('./helpers');

module.exports = {
  async up(queryInterface, Sequelize) {
    // Conversions of downloaded videos still under way (server/modules/conversionModule),
    // so a restart picks them up again. A row goes once its conversion ends.
    await createTableIfNotExists(queryInterface, 'video_conversions', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      // videos.id; one conversion per video at a time
      video_id: { type: Sequelize.INTEGER, allowNull: false },
      youtube_id: { type: Sequelize.STRING(255), allowNull: false },
      // A height ('720') or 'audio'
      target: { type: Sequelize.STRING(10), allowNull: false },
      // fetching (a download job brings the smaller version) | queued | converting (here)
      state: { type: Sequelize.STRING(20), allowNull: false },
      // Carried by the download jobs of a re-fetch (overrideSettings.convert.token)
      token: { type: Sequelize.STRING(36), allowNull: true },
      // The file before converting, to tidy up after a re-fetch that lands elsewhere
      old_path: { type: Sequelize.STRING(1024), allowNull: true },
      old_size: { type: Sequelize.BIGINT, allowNull: true },
      queued_at: { type: Sequelize.DATE, allowNull: false },
    }, { charset: 'utf8mb4', collate: 'utf8mb4_unicode_ci' });

    await addIndexIfMissing(queryInterface, 'video_conversions', ['video_id'], { name: 'video_conversions_video_id_unique', unique: true });
    await addIndexIfMissing(queryInterface, 'video_conversions', ['token'], { name: 'video_conversions_token_idx' });
  },

  async down(queryInterface) {
    await dropTableIfExists(queryInterface, 'video_conversions');
  },
};
