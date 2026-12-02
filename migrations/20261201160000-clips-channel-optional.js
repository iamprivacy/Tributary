'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    // A download of a channel that is not subscribed has no channels row, so its clips have no channel id
    await queryInterface.changeColumn('clips', 'channel_id', { type: Sequelize.STRING(255), allowNull: true });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.changeColumn('clips', 'channel_id', { type: Sequelize.STRING(255), allowNull: false });
  },
};
