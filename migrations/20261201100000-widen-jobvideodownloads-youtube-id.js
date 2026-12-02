'use strict';

const { tableExists } = require('./helpers');

// Progress rows name the video by yt-dlp's id. YouTube's has 11 characters;
// Kick's (36 for a VOD, 31 for a clip) and Odysee's (40) do not fit the
// original 20, and the insert fails quietly. The table name is lowercase: MariaDB on Linux is case sensitive.
/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up (queryInterface, Sequelize) {
    if (!(await tableExists(queryInterface, 'jobvideodownloads'))) return;
    const columns = await queryInterface.describeTable('jobvideodownloads');
    const length = Number((/\((\d+)\)/.exec(columns.youtube_id?.type || '') || [])[1]);
    if (!columns.youtube_id || length >= 64) return;
    await queryInterface.changeColumn('jobvideodownloads', 'youtube_id', {
      type: Sequelize.STRING(64),
      allowNull: false,
    });
  },

  // Narrowing could cut stored ids, so the wider column stays.
  async down () {},
};
