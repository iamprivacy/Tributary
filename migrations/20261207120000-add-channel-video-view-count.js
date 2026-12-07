'use strict';

const { addColumnIfMissing, removeColumnIfExists } = require('./helpers');

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up (queryInterface, Sequelize) {
    // How many times the platform says the video was watched, as of the last
    // listing or download that carried it. NULL: the platform did not say.
    await addColumnIfMissing(queryInterface, 'channelvideos', 'view_count', {
      type: Sequelize.BIGINT,
      allowNull: true,
      defaultValue: null
    });
  },

  async down (queryInterface) {
    await removeColumnIfExists(queryInterface, 'channelvideos', 'view_count');
  }
};
