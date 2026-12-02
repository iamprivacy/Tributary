'use strict';

const { addColumnIfMissing, removeColumnIfExists } = require('./helpers');

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up (queryInterface, Sequelize) {
    // Which site a channel is on. Existing rows are YouTube channels.
    await addColumnIfMissing(queryInterface, 'channels', 'platform', {
      type: Sequelize.STRING(16),
      allowNull: false,
      defaultValue: 'youtube'
    });
    // The platform's own channel id (Twitch and Kick: the number), used to
    // match downloads and clips to the channel. channel_id stays unique
    // across platforms; this one may not be.
    await addColumnIfMissing(queryInterface, 'channels', 'platform_channel_id', {
      type: Sequelize.STRING,
      allowNull: true,
      defaultValue: null
    });
    // The video's real link. Other platforms' links cannot be rebuilt from
    // the id the way a YouTube link can; YouTube rows leave it empty.
    await addColumnIfMissing(queryInterface, 'channelvideos', 'video_url', {
      type: Sequelize.STRING(512),
      allowNull: true,
      defaultValue: null
    });
    await addColumnIfMissing(queryInterface, 'videos', 'video_url', {
      type: Sequelize.STRING(512),
      allowNull: true,
      defaultValue: null
    });
  },

  async down (queryInterface) {
    await removeColumnIfExists(queryInterface, 'videos', 'video_url');
    await removeColumnIfExists(queryInterface, 'channelvideos', 'video_url');
    await removeColumnIfExists(queryInterface, 'channels', 'platform_channel_id');
    await removeColumnIfExists(queryInterface, 'channels', 'platform');
  }
};
