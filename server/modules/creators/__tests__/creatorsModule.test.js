/* eslint-env jest */
const { Op } = require('sequelize');

jest.mock('../../../logger');
jest.mock('../../../models', () => ({ Channel: {}, Creator: {} }));

const { Channel, Creator } = require('../../../models');
const creatorsModule = require('../creatorsModule');

beforeEach(() => {
  Channel.findAll = jest.fn();
  Creator.findOne = jest.fn();
  Creator.findByPk = jest.fn();
  Creator.findAll = jest.fn();
  Creator.create = jest.fn();
  Creator.destroy = jest.fn();
});

describe('cleanName', () => {
  test('collapses spaces', () => {
    expect(creatorsModule.cleanName('  Some   One \n')).toBe('Some One');
  });

  test('rejects blank, long and non-text names', () => {
    expect(() => creatorsModule.cleanName('   ')).toThrow('name is required');
    expect(() => creatorsModule.cleanName('x'.repeat(256))).toThrow('name must be at most 255 characters');
    expect(() => creatorsModule.cleanName(7)).toThrow('creator must be a name');
  });
});

describe('creatorIdFor', () => {
  test('null, undefined and blank mean no creator', async () => {
    expect(await creatorsModule.creatorIdFor(null)).toBeNull();
    expect(await creatorsModule.creatorIdFor(undefined)).toBeNull();
    expect(await creatorsModule.creatorIdFor('  ')).toBeNull();
    expect(Creator.findOne).not.toHaveBeenCalled();
  });

  test('finds an existing creator by name, ignoring case', async () => {
    Creator.findOne.mockResolvedValue({ id: 4, name: 'Some One' });
    expect(await creatorsModule.creatorIdFor(' some  ONE ')).toBe(4);
    const { where } = Creator.findOne.mock.calls[0][0];
    expect(where.logic).toBe('some one');
    expect(Creator.create).not.toHaveBeenCalled();
  });

  test('makes a creator for a new name', async () => {
    Creator.findOne.mockResolvedValue(null);
    Creator.create.mockResolvedValue({ id: 9 });
    expect(await creatorsModule.creatorIdFor('New  Person')).toBe(9);
    expect(Creator.create).toHaveBeenCalledWith({ name: 'New Person', created_at: expect.any(Date) });
  });

  test('a number is not a name', async () => {
    await expect(creatorsModule.creatorIdFor(7)).rejects.toThrow('creator must be a name');
  });
});

describe('dropEmpty', () => {
  test('destroys only creators no channel uses', async () => {
    Channel.findAll.mockResolvedValue([{ creator_id: 2 }, { creator_id: 5 }]);
    await creatorsModule.dropEmpty();
    expect(Channel.findAll.mock.calls[0][0].where).toEqual({ creator_id: { [Op.ne]: null } });
    expect(Creator.destroy).toHaveBeenCalledWith({ where: { id: { [Op.notIn]: [2, 5] } } });
  });

  test('destroys every creator when no channel has one', async () => {
    Channel.findAll.mockResolvedValue([]);
    await creatorsModule.dropEmpty();
    expect(Creator.destroy).toHaveBeenCalledWith({ where: {} });
  });
});

describe('nameOf', () => {
  test('the name, or null', async () => {
    Creator.findByPk.mockResolvedValue({ id: 3, name: 'Guy' });
    expect(await creatorsModule.nameOf(3)).toBe('Guy');
    expect(await creatorsModule.nameOf(null)).toBeNull();
    Creator.findByPk.mockResolvedValue(null);
    expect(await creatorsModule.nameOf(8)).toBeNull();
  });
});

describe('list', () => {
  test('creators with their enabled channels, by lower-cased name', async () => {
    Creator.findAll.mockResolvedValue([
      { id: 1, name: 'zed' },
      { id: 2, name: 'Alpha' },
      { id: 3, name: 'beta' },
      { id: 4, name: 'Nobody Enabled' },
    ]);
    Channel.findAll.mockResolvedValue([
      { creator_id: 1, channel_id: 'UCz', uploader: 'Zed', platform: null },
      { creator_id: 2, channel_id: 'rumble-a', uploader: 'Alpha R', platform: 'rumble' },
      { creator_id: 2, channel_id: 'kick-a', uploader: 'Alpha K', platform: 'kick' },
      { creator_id: 3, channel_id: 'UCb', uploader: 'Beta', platform: 'youtube' },
    ]);

    const result = await creatorsModule.list();

    expect(Channel.findAll.mock.calls[0][0].where).toEqual({ enabled: true, creator_id: { [Op.ne]: null } });
    expect(result).toEqual([
      { id: 2, name: 'Alpha', channels: [
        { channel_id: 'kick-a', uploader: 'Alpha K', platform: 'kick' },
        { channel_id: 'rumble-a', uploader: 'Alpha R', platform: 'rumble' },
      ] },
      { id: 3, name: 'beta', channels: [{ channel_id: 'UCb', uploader: 'Beta', platform: 'youtube' }] },
      { id: 1, name: 'zed', channels: [{ channel_id: 'UCz', uploader: 'Zed', platform: 'youtube' }] },
    ]);
  });
});

describe('channelIdsOf', () => {
  test('the channel ids of the creator\'s enabled channels', async () => {
    Channel.findAll.mockResolvedValue([{ channel_id: 'UCa' }, { channel_id: 'rumble-a' }]);
    expect(await creatorsModule.channelIdsOf(2)).toEqual(['UCa', 'rumble-a']);
    expect(Channel.findAll.mock.calls[0][0].where).toEqual({ enabled: true, creator_id: 2 });
  });
});
