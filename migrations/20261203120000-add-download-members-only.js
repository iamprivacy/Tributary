'use strict';

const { addColumnIfMissing, removeColumnIfExists } = require('./helpers');

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up (queryInterface, Sequelize) {
    // Whether channel downloads fetch the channel's members-only videos
    // (with cookies). Off skips them, as most people have no membership.
    await addColumnIfMissing(queryInterface, 'channels', 'download_members_only', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false
    });
  },

  async down (queryInterface) {
    await removeColumnIfExists(queryInterface, 'channels', 'download_members_only');
  }
};
