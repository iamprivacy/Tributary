'use strict';

const { addColumnIfMissing, removeColumnIfExists } = require('./helpers');

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up (queryInterface, Sequelize) {
    // The Plex TV show episode (S2026E100501) a video was first saved as,
    // reused by every re-download so the file name and Plex watch state stay.
    await addColumnIfMissing(queryInterface, 'videos', 'plex_episode', {
      type: Sequelize.STRING(16),
      allowNull: true,
      defaultValue: null
    });
  },

  async down (queryInterface) {
    await removeColumnIfExists(queryInterface, 'videos', 'plex_episode');
  }
};
