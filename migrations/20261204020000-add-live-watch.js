'use strict';

const { addColumnIfMissing, removeColumnIfExists } = require('./helpers');

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up (queryInterface, Sequelize) {
    // A stream watched without being recorded: thrown away when the watch ends,
    // unless it is kept (the flag is then cleared and it is a recording).
    await addColumnIfMissing(queryInterface, 'videos', 'live_watch', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false
    });
  },

  async down (queryInterface) {
    await removeColumnIfExists(queryInterface, 'videos', 'live_watch');
  }
};
