/* eslint-env jest */

// A video the user ignored sits in the archive; pasting it must release it,
// on every platform.
jest.mock('../../../models/channelvideo', () => ({ findAll: jest.fn() }));

const { Op } = require('sequelize');
const ChannelVideo = require('../../../models/channelvideo');
const { ignoredIdsForLinks } = require('../archiveRelease');

describe('ignoredIdsForLinks', () => {
  beforeEach(() => {
    ChannelVideo.findAll.mockReset();
  });

  test('YouTube links match by id', async () => {
    ChannelVideo.findAll.mockResolvedValue([{ youtube_id: 'aaaaaaaaaaa' }]);
    const ids = await ignoredIdsForLinks(['https://youtu.be/aaaaaaaaaaa', 'https://www.youtube.com/watch?v=bbbbbbbbbbb']);
    expect(ids).toEqual(['aaaaaaaaaaa']);
    expect(ChannelVideo.findAll.mock.calls[0][0].where).toEqual({
      ignored: true, [Op.or]: [{ youtube_id: ['aaaaaaaaaaa', 'bbbbbbbbbbb'] }],
    });
  });

  test('a Rumble link matches the video_url stored with the row', async () => {
    ChannelVideo.findAll.mockResolvedValue([{ youtube_id: 'v7ab4m0' }]);
    const link = 'https://rumble.com/v7ab4m0-title.html';
    expect(await ignoredIdsForLinks([link])).toEqual(['v7ab4m0']);
    expect(ChannelVideo.findAll.mock.calls[0][0].where).toEqual({ ignored: true, [Op.or]: [{ video_url: [link] }] });
  });

  test('a mixed run asks for both kinds at once', async () => {
    ChannelVideo.findAll.mockResolvedValue([]);
    await ignoredIdsForLinks(['https://youtu.be/aaaaaaaaaaa', 'https://kick.com/a/clips/clip_01']);
    expect(ChannelVideo.findAll.mock.calls[0][0].where[Op.or]).toEqual([
      { youtube_id: ['aaaaaaaaaaa'] }, { video_url: ['https://kick.com/a/clips/clip_01'] },
    ]);
  });

  test('an unknown link gives nothing and asks nothing', async () => {
    expect(await ignoredIdsForLinks(['https://example.com/video/1'])).toEqual([]);
    expect(ChannelVideo.findAll).not.toHaveBeenCalled();
  });
});
