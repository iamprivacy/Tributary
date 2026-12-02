'use strict';

const { addColumnIfMissing, removeColumnIfExists } = require('./helpers');

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up (queryInterface, Sequelize) {
    // Twitch and Kick channels can list their clips on a Clips tab.
    await addColumnIfMissing(queryInterface, 'channels', 'include_clips', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false
    });
  },

  async down (queryInterface) {
    await removeColumnIfExists(queryInterface, 'channels', 'include_clips');
  }
};
