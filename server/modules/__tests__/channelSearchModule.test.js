jest.mock('../ytDlpRunner', () => ({ run: jest.fn() }));
jest.mock('../download/ytdlpCommandBuilder', () => ({
  buildChannelSearchArgs: jest.fn((q, c) => ['--flat-playlist', '--dump-json', `url:${q}:${c}`]),
}));
jest.mock('../../models', () => ({
  Channel: { findAll: jest.fn().mockResolvedValue([]) },
}));
jest.mock('../../logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
  child: jest.fn(() => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() })),
}));
jest.mock('../youtubeApi', () => ({
  isAvailable: jest.fn(() => false),
  getApiKey: jest.fn(() => null),
  client: {
    searchChannels: jest.fn(),
  },
  YoutubeApiErrorCode: { QUOTA_EXCEEDED: 'QUOTA_EXCEEDED', CANCELED: 'CANCELED' },
}));

jest.mock('../platforms', () => {
  const actual = jest.requireActual('../platforms');
  return { runHelper: jest.fn(), channelIdFor: actual.channelIdFor, platformForUrl: actual.platformForUrl };
});

describe('channelSearchModule', () => {
  let channelSearchModule;
  let ytDlpRunner;
  let ytdlpCommandBuilder;
  let youtubeApi;
  let Channel;

  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    channelSearchModule = require('../channelSearchModule');
    ytDlpRunner = require('../ytDlpRunner');
    ytdlpCommandBuilder = require('../download/ytdlpCommandBuilder');
    youtubeApi = require('../youtubeApi');
    Channel = require('../../models').Channel;
  });

  const ndjsonEntry = (overrides = {}) => JSON.stringify({
    _type: 'url',
    id: 'UCaaaaaaaaaaaaaaaaaaaaaa',
    channel_id: 'UCaaaaaaaaaaaaaaaaaaaaaa',
    channel: 'Alpha Channel',
    title: 'Alpha Channel',
    uploader: 'Alpha Channel',
    uploader_id: '@alpha',
    channel_follower_count: 2420000,
    description: 'A channel about alpha things',
    thumbnails: [
      { url: '//yt3.ggpht.com/small=s88', height: 88, width: 88 },
      { url: '//yt3.ggpht.com/large=s176', height: 176, width: 176 },
    ],
    playlist_count: null,
    ...overrides,
  });

  test('parses NDJSON into normalized results with url and https-prefixed thumbnail', async () => {
    ytDlpRunner.run.mockResolvedValueOnce(ndjsonEntry() + '\n');

    const results = await channelSearchModule.searchChannels('alpha', 25, {});

    expect(results).toEqual([{
      channelId: 'UCaaaaaaaaaaaaaaaaaaaaaa',
      name: 'Alpha Channel',
      handle: '@alpha',
      url: 'https://www.youtube.com/channel/UCaaaaaaaaaaaaaaaaaaaaaa',
      thumbnailUrl: 'https://yt3.ggpht.com/large=s176',
      subscriberCount: 2420000,
      videoCount: null,
      description: 'A channel about alpha things',
      subscribed: false,
      platform: 'youtube',
    }]);
  });

  test('calls buildChannelSearchArgs with query and count', async () => {
    ytDlpRunner.run.mockResolvedValueOnce('');

    await channelSearchModule.searchChannels('hello "world"', 10, {});

    expect(ytdlpCommandBuilder.buildChannelSearchArgs).toHaveBeenCalledWith('hello "world"', 10);
  });

  test('rejects counts outside ALLOWED_COUNTS', async () => {
    await expect(channelSearchModule.searchChannels('x', 7, {})).rejects.toThrow(/count must be one of/);
    expect(ytDlpRunner.run).not.toHaveBeenCalled();
  });

  test('skips blank lines, unparseable lines, and entries without a channelId; dedupes', async () => {
    const stdout = '\nnot-json\n'
      + ndjsonEntry() + '\n'
      + ndjsonEntry() + '\n'
      + JSON.stringify({ title: 'No id here' }) + '\n';
    ytDlpRunner.run.mockResolvedValueOnce(stdout);

    const results = await channelSearchModule.searchChannels('alpha', 10, {});

    expect(results).toHaveLength(1);
  });

  test('non-@ uploader_id and non-numeric follower count normalize to null', async () => {
    ytDlpRunner.run.mockResolvedValueOnce(ndjsonEntry({
      uploader_id: 'legacyName',
      channel_follower_count: null,
    }) + '\n');

    const results = await channelSearchModule.searchChannels('alpha', 10, {});

    expect(results[0].handle).toBeNull();
    expect(results[0].subscriberCount).toBeNull();
  });

  test('throws SearchCanceledError when ytDlpRunner rejects with AbortError', async () => {
    const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
    ytDlpRunner.run.mockRejectedValueOnce(abortErr);

    await expect(
      channelSearchModule.searchChannels('x', 10, {})
    ).rejects.toBeInstanceOf(channelSearchModule.SearchCanceledError);
  });

  test('throws SearchTimeoutError when ytDlpRunner rejects with YTDLP_TIMEOUT', async () => {
    const timeoutErr = Object.assign(new Error('timed out'), { code: 'YTDLP_TIMEOUT' });
    ytDlpRunner.run.mockRejectedValueOnce(timeoutErr);

    await expect(
      channelSearchModule.searchChannels('x', 10, {})
    ).rejects.toBeInstanceOf(channelSearchModule.SearchTimeoutError);
  });

  test('stamps subscribed=true only for enabled Channel rows', async () => {
    Channel.findAll.mockResolvedValueOnce([{ channel_id: 'UCaaaaaaaaaaaaaaaaaaaaaa' }]);
    ytDlpRunner.run.mockResolvedValueOnce(
      ndjsonEntry() + '\n' + ndjsonEntry({ id: 'UCbbbbbbbbbbbbbbbbbbbbbb', channel_id: 'UCbbbbbbbbbbbbbbbbbbbbbb' }) + '\n'
    );

    const results = await channelSearchModule.searchChannels('alpha', 10, {});

    expect(Channel.findAll).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ enabled: true }),
    }));
    expect(results.find((r) => r.channelId === 'UCaaaaaaaaaaaaaaaaaaaaaa').subscribed).toBe(true);
    expect(results.find((r) => r.channelId === 'UCbbbbbbbbbbbbbbbbbbbbbb').subscribed).toBe(false);
  });

  describe('YouTube API path', () => {
    test('uses client.searchChannels when the API is available', async () => {
      youtubeApi.isAvailable.mockReturnValue(true);
      youtubeApi.getApiKey.mockReturnValue('key');
      youtubeApi.client.searchChannels.mockResolvedValueOnce([{
        channelId: 'UCapi',
        name: 'Api Channel',
        handle: '@api',
        thumbnailUrl: 'https://yt3.ggpht.com/api',
        description: 'from api',
        subscriberCount: 10,
        videoCount: 2,
      }]);

      const results = await channelSearchModule.searchChannels('api', 10, {});

      expect(ytDlpRunner.run).not.toHaveBeenCalled();
      expect(results[0]).toMatchObject({
        channelId: 'UCapi',
        url: 'https://www.youtube.com/channel/UCapi',
        videoCount: 2,
        subscribed: false,
      });
    });

    test('falls back to yt-dlp when the API call fails', async () => {
      youtubeApi.isAvailable.mockReturnValue(true);
      youtubeApi.getApiKey.mockReturnValue('key');
      youtubeApi.client.searchChannels.mockRejectedValueOnce(
        Object.assign(new Error('quota'), { code: 'QUOTA_EXCEEDED' })
      );
      ytDlpRunner.run.mockResolvedValueOnce(ndjsonEntry() + '\n');

      const results = await channelSearchModule.searchChannels('alpha', 10, {});

      expect(ytDlpRunner.run).toHaveBeenCalled();
      expect(results).toHaveLength(1);
    });

    test('propagates cancel from the API path as SearchCanceledError', async () => {
      youtubeApi.isAvailable.mockReturnValue(true);
      youtubeApi.getApiKey.mockReturnValue('key');
      youtubeApi.client.searchChannels.mockRejectedValueOnce(
        Object.assign(new Error('canceled'), { code: 'CANCELED' })
      );

      await expect(
        channelSearchModule.searchChannels('alpha', 10, {})
      ).rejects.toBeInstanceOf(channelSearchModule.SearchCanceledError);
      expect(ytDlpRunner.run).not.toHaveBeenCalled();
    });
  });

  describe('searchAllSites', () => {
    let platforms;
    beforeEach(() => {
      platforms = require('../platforms');
    });

    const twitchEntry = {
      name: 'Timcast', url: 'https://www.twitch.tv/timcast', platform: 'twitch', channel_id: '27758469',
      handle: 'timcast', thumbnail: 'https://img/t.jpg', followers: 154,
    };

    test('YouTube first, then the other sites in order, each marked with its site', async () => {
      ytDlpRunner.run.mockResolvedValueOnce(ndjsonEntry() + '\n');
      platforms.runHelper.mockResolvedValueOnce({
        results: {
          kick: [{ name: 'K', url: 'https://kick.com/k', channel_id: '9', handle: 'k', thumbnail: null }],
          twitch: [twitchEntry],
          rumble: [{ name: 'Elsewhere', url: 'https://evil.example/c/x', channel_id: 'x' }],
        },
        errors: { odysee: 'Could not reach Odysee' },
      });
      Channel.findAll.mockResolvedValueOnce([]).mockResolvedValueOnce([{ channel_id: 'twitch-27758469' }]);

      const { results, errors } = await channelSearchModule.searchAllSites('tim', 25, {});

      expect(platforms.runHelper).toHaveBeenCalledWith(['search', 'tim', '10'], expect.objectContaining({ timeoutMs: 45000 }));
      expect(results.map((r) => [r.platform, r.channelId])).toEqual([
        ['youtube', 'UCaaaaaaaaaaaaaaaaaaaaaa'],
        ['twitch', 'twitch-27758469'],
        ['kick', 'kick-9'],
      ]);
      expect(results[1]).toEqual(expect.objectContaining({
        name: 'Timcast', handle: 'timcast', url: 'https://www.twitch.tv/timcast',
        thumbnailUrl: 'https://img/t.jpg', subscriberCount: 154, subscribed: true,
      }));
      expect(results[2].subscribed).toBe(false);
      expect(errors).toEqual({ odysee: 'Could not reach Odysee' });
    });

    test('mixes the sites: exact name or handle matches first, then each site\'s best, then each site\'s second', async () => {
      const yt2 = ndjsonEntry({ id: 'UCbbbbbbbbbbbbbbbbbbbbbb', channel_id: 'UCbbbbbbbbbbbbbbbbbbbbbb', channel: 'Beta', title: 'Beta', uploader: 'Beta', uploader_id: '@beta' });
      ytDlpRunner.run.mockResolvedValueOnce(ndjsonEntry() + '\n' + yt2 + '\n');
      const kick = (id, name, handle) => ({ name, url: `https://kick.com/${handle}`, channel_id: id, handle, thumbnail: null });
      platforms.runHelper.mockResolvedValueOnce({
        results: { kick: [kick('1', 'Someone', 'someone'), kick('2', 'Other', 'other'), kick('3', 'Ka', 'beta')] },
        errors: {},
      });
      Channel.findAll.mockResolvedValue([]);

      const { results } = await channelSearchModule.searchAllSites('Beta', 25, {});

      expect(results.map((r) => r.channelId)).toEqual([
        'UCbbbbbbbbbbbbbbbbbbbbbb', 'kick-3', // exact name, exact handle
        'UCaaaaaaaaaaaaaaaaaaaaaa', 'kick-1', // each site's best
        'kick-2',
      ]);
    });

    test('a failed YouTube search still answers with the other sites', async () => {
      ytDlpRunner.run.mockRejectedValueOnce(Object.assign(new Error('t'), { code: 'YTDLP_TIMEOUT' }));
      platforms.runHelper.mockResolvedValueOnce({ results: { twitch: [twitchEntry] }, errors: {} });

      const { results, errors } = await channelSearchModule.searchAllSites('tim', 10, {});

      expect(results.map((r) => r.platform)).toEqual(['twitch']);
      expect(errors).toEqual({ youtube: 'Search timed out' });
    });

    test('a failed helper still answers with YouTube and names every other site', async () => {
      ytDlpRunner.run.mockResolvedValueOnce(ndjsonEntry() + '\n');
      platforms.runHelper.mockRejectedValueOnce(new Error('no python'));

      const { results, errors } = await channelSearchModule.searchAllSites('tim', 10, {});

      expect(results).toHaveLength(1);
      expect(Object.keys(errors)).toEqual(['rumble', 'twitch', 'kick', 'odysee', 'bitchute']);
    });

    test('fails with YouTube\'s error when every site fails', async () => {
      ytDlpRunner.run.mockRejectedValueOnce(Object.assign(new Error('t'), { code: 'YTDLP_TIMEOUT' }));
      platforms.runHelper.mockRejectedValueOnce(new Error('no python'));

      await expect(channelSearchModule.searchAllSites('tim', 10, {}))
        .rejects.toBeInstanceOf(channelSearchModule.SearchTimeoutError);
    });

    test('a cancelled search is a SearchCanceledError', async () => {
      const controller = new AbortController();
      controller.abort();
      ytDlpRunner.run.mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      platforms.runHelper.mockRejectedValueOnce(Object.assign(new Error('cancelled'), { code: 'ABORTED' }));

      await expect(channelSearchModule.searchAllSites('tim', 10, { signal: controller.signal }))
        .rejects.toBeInstanceOf(channelSearchModule.SearchCanceledError);
    });
  });
});
