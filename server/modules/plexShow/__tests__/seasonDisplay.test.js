jest.mock('axios');
jest.mock('../../../logger');
jest.mock('../../configModule', () => ({ getConfig: jest.fn() }));
jest.mock('../../../models', () => ({ Channel: { findAll: jest.fn() }, Video: { findOne: jest.fn() } }));
jest.mock('../../mediaServers/adapters/plexAdapter', () => jest.fn().mockImplementation((config) => ({
  url: config.plexUrl,
  token: config.plexApiKey,
  resolveItemIdByFilepath: jest.fn().mockResolvedValue('55'),
})));

const axios = require('axios');
const configModule = require('../../configModule');
const { Channel, Video } = require('../../../models');
const seasonDisplay = require('../seasonDisplay');

const PLEX = { fileNamingMode: 'plexShow', plexUrl: 'http://plex', plexApiKey: 'tok' };

describe('seasonDisplay.apply', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    configModule.getConfig.mockReturnValue(PLEX);
    Video.findOne.mockResolvedValue({ filePath: '/yt/Chan/Season 2026/ep.mp4' });
    axios.get.mockResolvedValue({ data: { MediaContainer: { Metadata: [{ grandparentRatingKey: 9 }] } } });
    axios.put.mockResolvedValue({});
  });

  test('hides the seasons of the episode\'s show, newest first', async () => {
    Channel.findAll.mockResolvedValue([{ channel_id: 'C1', plex_seasons: 'hide' }]);
    await seasonDisplay.apply(['C1']);
    expect(axios.get.mock.calls[0][0]).toBe('http://plex/library/metadata/55');
    expect(axios.put).toHaveBeenCalledWith('http://plex/library/metadata/9/prefs', null,
      expect.objectContaining({ params: { flattenSeasons: 1, episodeSort: 1, 'X-Plex-Token': 'tok' } }));
  });

  test('showing seasons again goes back to the library default', async () => {
    Channel.findAll.mockResolvedValue([{ channel_id: 'C1', plex_seasons: 'show' }]);
    await seasonDisplay.apply(['C1']);
    expect(axios.put.mock.calls[0][2].params).toMatchObject({ flattenSeasons: -1, episodeSort: -1 });
  });

  test('after a download only hidden channels are touched', async () => {
    Channel.findAll.mockResolvedValue([{ channel_id: 'C1', plex_seasons: 'show' }]);
    await seasonDisplay.apply(['C1'], { onlyHidden: true });
    expect(axios.put).not.toHaveBeenCalled();
  });

  test('does nothing outside Plex TV show naming and never rejects', async () => {
    configModule.getConfig.mockReturnValue({ ...PLEX, fileNamingMode: 'youtarr' });
    await seasonDisplay.apply(['C1']);
    expect(Channel.findAll).not.toHaveBeenCalled();

    configModule.getConfig.mockReturnValue(PLEX);
    Channel.findAll.mockResolvedValue([{ channel_id: 'C1', plex_seasons: 'hide' }]);
    axios.put.mockRejectedValue(new Error('down'));
    await expect(seasonDisplay.apply(['C1'])).resolves.toBeUndefined();
  });
});
