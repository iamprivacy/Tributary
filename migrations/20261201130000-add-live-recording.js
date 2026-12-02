'use strict';

const { addColumnIfMissing, removeColumnIfExists } = require('./helpers');

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up (queryInterface, Sequelize) {
    // Live recording: per channel on/off and what happens to the platform's
    // later VOD ('skip' or 'keep').
    await addColumnIfMissing(queryInterface, 'channels', 'record_live', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false
    });
    await addColumnIfMissing(queryInterface, 'channels', 'live_vod', {
      type: Sequelize.STRING(20),
      allowNull: false,
      defaultValue: 'skip'
    });
    // A recorded stream is a videos row: origin 'live' (null = downloaded),
    // the platform's stream id, its VOD id once known, and its state
    // (recording, saving, completed, failed).
    await addColumnIfMissing(queryInterface, 'videos', 'origin', {
      type: Sequelize.STRING(16),
      allowNull: true,
      defaultValue: null
    });
    await addColumnIfMissing(queryInterface, 'videos', 'stream_id', {
      type: Sequelize.STRING(64),
      allowNull: true,
      defaultValue: null
    });
    await addColumnIfMissing(queryInterface, 'videos', 'vod_id', {
      type: Sequelize.STRING(255),
      allowNull: true,
      defaultValue: null
    });
    await addColumnIfMissing(queryInterface, 'videos', 'live_state', {
      type: Sequelize.STRING(16),
      allowNull: true,
      defaultValue: null
    });
  },

  async down (queryInterface) {
    await removeColumnIfExists(queryInterface, 'videos', 'live_state');
    await removeColumnIfExists(queryInterface, 'videos', 'vod_id');
    await removeColumnIfExists(queryInterface, 'videos', 'stream_id');
    await removeColumnIfExists(queryInterface, 'videos', 'origin');
    await removeColumnIfExists(queryInterface, 'channels', 'live_vod');
    await removeColumnIfExists(queryInterface, 'channels', 'record_live');
  }
};
