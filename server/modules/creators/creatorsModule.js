const { Op, fn, col, where } = require('sequelize');
const { Channel, Creator } = require('../../models');
const logger = require('../../logger');

const MAX_NAME = 255;

/**
 * Creators (Tributary): one person's channels across platforms. A channel joins
 * or leaves a creator through the `creator` name in its settings; a creator with
 * no channel row left is deleted (dropEmpty).
 */
const creatorsModule = {
  /** A creator name with its spaces tidied. Throws an Error with the message to show. */
  cleanName(value) {
    if (typeof value !== 'string') throw new Error('creator must be a name');
    const name = value.split(/\s+/).filter(Boolean).join(' ');
    if (!name) throw new Error('name is required');
    if (name.length > MAX_NAME) throw new Error(`name must be at most ${MAX_NAME} characters`);
    return name;
  },

  /** The creator with this name, ignoring case. */
  findByName(name) {
    return Creator.findOne({ where: where(fn('LOWER', col('name')), name.toLowerCase()) });
  },

  /** The creator id for a settings value: null for none, else the named creator (made when missing). */
  async creatorIdFor(value) {
    if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return null;
    const name = this.cleanName(value);
    const found = await this.findByName(name);
    if (found) return found.id;
    const created = await Creator.create({ name, created_at: new Date() });
    logger.info({ creatorId: created.id, name }, 'Created creator');
    return created.id;
  },

  /** Delete every creator no channel row (enabled or not) points at. */
  async dropEmpty() {
    const rows = await Channel.findAll({
      attributes: ['creator_id'],
      where: { creator_id: { [Op.ne]: null } },
      group: ['creator_id'],
      raw: true,
    });
    const ids = rows.map((row) => row.creator_id);
    await Creator.destroy({ where: ids.length ? { id: { [Op.notIn]: ids } } : {} });
  },

  async nameOf(creatorId) {
    if (creatorId === null || creatorId === undefined) return null;
    const creator = await Creator.findByPk(creatorId);
    return creator ? creator.name : null;
  },

  /** [{id, name, channels: [{channel_id, uploader, platform}]}] for creators with an enabled channel. */
  async list() {
    const [creators, channels] = await Promise.all([
      Creator.findAll({ attributes: ['id', 'name'], raw: true }),
      Channel.findAll({
        attributes: ['creator_id', 'channel_id', 'uploader', 'platform'],
        where: { enabled: true, creator_id: { [Op.ne]: null } },
        raw: true,
      }),
    ]);
    const byCreator = new Map();
    for (const channel of channels) {
      if (!byCreator.has(channel.creator_id)) byCreator.set(channel.creator_id, []);
      byCreator.get(channel.creator_id).push({
        channel_id: channel.channel_id,
        uploader: channel.uploader,
        platform: channel.platform || 'youtube',
      });
    }
    const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    return creators
      .filter((creator) => byCreator.has(creator.id))
      .sort((a, b) => byText(a.name.toLowerCase(), b.name.toLowerCase()) || a.id - b.id)
      .map((creator) => ({
        id: creator.id,
        name: creator.name,
        channels: byCreator.get(creator.id).sort((a, b) =>
          byText(a.platform, b.platform) || byText((a.uploader || '').toLowerCase(), (b.uploader || '').toLowerCase())),
      }));
  },

  /** The channel_id strings of the creator's enabled channels. */
  async channelIdsOf(creatorId) {
    const rows = await Channel.findAll({
      attributes: ['channel_id'],
      where: { enabled: true, creator_id: creatorId },
      raw: true,
    });
    return rows.map((row) => row.channel_id);
  },
};

module.exports = creatorsModule;
