'use strict';

const { addColumnIfMissing, removeColumnIfExists } = require('./helpers');

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up (queryInterface, Sequelize) {
    // A recording asked for by hand goes on whatever the channel's
    // "record live" switch says, also after a restart.
    await addColumnIfMissing(queryInterface, 'videos', 'live_manual', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false
    });
  },

  async down (queryInterface) {
    await removeColumnIfExists(queryInterface, 'videos', 'live_manual');
  }
};
