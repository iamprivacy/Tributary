'use strict';

const migration = require('../20261201100000-widen-jobvideodownloads-youtube-id');

const Sequelize = { STRING: (length) => `VARCHAR(${length})` };

function tableInterface(type) {
  return {
    showAllTables: async () => ['jobvideodownloads'],
    describeTable: async () => ({ youtube_id: { type } }),
    changeColumn: jest.fn(),
  };
}

test('widens a 20-character id column so Kick and Odysee ids fit', async () => {
  const q = tableInterface('VARCHAR(20)');
  await migration.up(q, Sequelize);
  expect(q.changeColumn).toHaveBeenCalledWith('jobvideodownloads', 'youtube_id', { type: 'VARCHAR(64)', allowNull: false });
});

test('leaves a column that is already wide enough', async () => {
  const q = tableInterface('VARCHAR(64)');
  await migration.up(q, Sequelize);
  expect(q.changeColumn).not.toHaveBeenCalled();
});
