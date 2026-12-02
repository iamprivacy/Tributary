'use strict';

const { createTableIfNotExists, addIndexIfMissing, dropTableIfExists } = require('./helpers');

module.exports = {
  async up(queryInterface, Sequelize) {
    // Clips cut by Tributary from a download or a recording (server/modules/clips),
    // apart from platform clips (videos rows with media_type 'clip'). A clip keeps
    // its file when the video it was cut from goes: video_id has no foreign key
    // and the clips module sets it to null once the row is gone.
    await createTableIfNotExists(queryInterface, 'clips', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      // channels.channel_id (a string)
      channel_id: { type: Sequelize.STRING(255), allowNull: false },
      // videos.id
      video_id: { type: Sequelize.INTEGER, allowNull: true },
      title: { type: Sequelize.STRING(512), allowNull: false },
      // Seconds of the video's timeline, as marked
      start_seconds: { type: Sequelize.FLOAT, allowNull: false },
      end_seconds: { type: Sequelize.FLOAT, allowNull: false },
      // The saved file's length once made (an instant cut runs a little longer)
      duration: { type: Sequelize.FLOAT, allowNull: true },
      exact: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      // making | ready | failed
      status: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'making' },
      file_path: { type: Sequelize.STRING(1024), allowNull: true },
      file_size: { type: Sequelize.BIGINT, allowNull: true },
      error_message: { type: Sequelize.TEXT, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: true },
      finished_at: { type: Sequelize.DATE, allowNull: true },
    }, { charset: 'utf8mb4', collate: 'utf8mb4_unicode_ci' });

    await addIndexIfMissing(queryInterface, 'clips', ['channel_id'], { name: 'clips_channel_id_idx' });
    await addIndexIfMissing(queryInterface, 'clips', ['video_id'], { name: 'clips_video_id_idx' });
    await addIndexIfMissing(queryInterface, 'clips', ['status'], { name: 'clips_status_idx' });
    await addIndexIfMissing(queryInterface, 'clips', ['created_at'], { name: 'clips_created_at_idx' });
  },

  async down(queryInterface) {
    await dropTableIfExists(queryInterface, 'clips');
  },
};
