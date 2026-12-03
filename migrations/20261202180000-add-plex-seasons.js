'use strict';

const { addColumnIfMissing, removeColumnIfExists } = require('./helpers');

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up (queryInterface, Sequelize) {
    // How Plex shows the channel's show: 'show' its year seasons (Plex's
    // default) or 'hide' them, one list newest first.
    await addColumnIfMissing(queryInterface, 'channels', 'plex_seasons', {
      type: Sequelize.STRING(8),
      allowNull: false,
      defaultValue: 'show'
    });
  },

  async down (queryInterface) {
    await removeColumnIfExists(queryInterface, 'channels', 'plex_seasons');
  }
};
