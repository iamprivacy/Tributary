'use strict';

const { addColumnIfMissing, removeColumnIfExists } = require('./helpers');

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up (queryInterface, Sequelize) {
    // When the platform will delete the video (Twitch and Kick past
    // broadcasts). Channel runs and Download All queue these first.
    await addColumnIfMissing(queryInterface, 'channelvideos', 'expires_at', {
      type: Sequelize.DATE,
      allowNull: true,
      defaultValue: null
    });
  },

  async down (queryInterface) {
    await removeColumnIfExists(queryInterface, 'channelvideos', 'expires_at');
  }
};
