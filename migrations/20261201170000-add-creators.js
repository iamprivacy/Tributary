'use strict';

const {
  createTableIfNotExists,
  addColumnIfMissing,
  addIndexIfMissing,
  removeColumnIfExists,
  dropTableIfExists,
} = require('./helpers');

module.exports = {
  async up(queryInterface, Sequelize) {
    // One person's channels across platforms (server/modules/creators). No foreign
    // key, like clips: the creators module deletes a creator its channels have left.
    await createTableIfNotExists(queryInterface, 'creators', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      name: { type: Sequelize.STRING(255), allowNull: false },
      created_at: { type: Sequelize.DATE, allowNull: true },
    }, { charset: 'utf8mb4', collate: 'utf8mb4_unicode_ci' });

    await addColumnIfMissing(queryInterface, 'channels', 'creator_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
      defaultValue: null,
    });
    await addIndexIfMissing(queryInterface, 'channels', ['creator_id'], { name: 'channels_creator_id_idx' });
  },

  async down(queryInterface) {
    await removeColumnIfExists(queryInterface, 'channels', 'creator_id');
    await dropTableIfExists(queryInterface, 'creators');
  },
};
