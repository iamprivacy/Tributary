/* eslint-env jest */
jest.mock('../../../logger');
jest.mock('../../../models', () => ({ Channel: {} }));
jest.mock('../../platforms', () => ({ runHelper: jest.fn() }));
jest.mock('../../channel/channelVideoFetcher', () => ({ fetchChannelVideos: jest.fn() }));
jest.mock('../../configModule', () => ({ getConfig: jest.fn() }));
jest.mock('../../live/liveRecorder', () => ({ LIVE_PLATFORMS: ['youtube', 'rumble', 'twitch', 'kick'] }));

const { Channel } = require('../../../models');
const platforms = require('../../platforms');
const channelVideoFetcher = require('../../channel/channelVideoFetcher');
const configModule = require('../../configModule');
const platformHealth = require('../platformHealth');

const tabs = (video, short) => JSON.stringify({ video, short });

beforeEach(() => {
  jest.resetAllMocks();
  Channel.findAll = jest.fn().mockResolvedValue([]);
  configModule.getConfig.mockReturnValue({});
});

describe('platforms', () => {
  test('shows the four main platforms even without channels', async () => {
    const rows = await platformHealth.platforms();
    expect(rows.map((row) => row.name)).toEqual(['youtube', 'rumble', 'twitch', 'kick']);
    expect(rows[0]).toEqual({
      name: 'youtube', channels: 0, recordsLive: true, listsClips: false, lastCheck: null, lastCheckChannel: null,
    });
    expect(rows[2]).toMatchObject({ recordsLive: true, listsClips: true });
    expect(rows[1]).toMatchObject({ recordsLive: true, listsClips: false });
  });

  test('takes the newest check of each platform and names its channel', async () => {
    Channel.findAll.mockResolvedValue([
      { platform: null, uploader: 'Old', lastFetchedByTab: tabs('2026-11-01T10:00:00.000Z', null) },
      { platform: 'youtube', uploader: 'New', lastFetchedByTab: tabs('2026-11-02T10:00:00.000Z', '2026-11-03T08:00:00.000Z') },
      { platform: 'rumble', uploader: 'Broken', lastFetchedByTab: 'not json' },
      { platform: 'rumble', uploader: 'Never', lastFetchedByTab: null },
    ]);
    const rows = await platformHealth.platforms();
    expect(Channel.findAll).toHaveBeenCalledWith({ where: { enabled: true }, attributes: ['platform', 'uploader', 'lastFetchedByTab'] });
    expect(rows[0]).toMatchObject({ channels: 2, lastCheck: '2026-11-03T08:00:00.000Z', lastCheckChannel: 'New' });
    expect(rows[1]).toMatchObject({ channels: 2, lastCheck: null, lastCheckChannel: null });
    expect(rows[3].channels).toBe(0);
  });

  test('adds any other platform with channels after the main ones, alphabetically', async () => {
    Channel.findAll.mockResolvedValue([
      { platform: 'odysee', uploader: 'O', lastFetchedByTab: tabs('2026-11-01T00:00:00.000Z') },
      { platform: 'bitchute', uploader: 'B', lastFetchedByTab: null },
    ]);
    const rows = await platformHealth.platforms();
    expect(rows.map((row) => row.name)).toEqual(['youtube', 'rumble', 'twitch', 'kick', 'bitchute', 'odysee']);
    expect(rows[5]).toMatchObject({ channels: 1, lastCheckChannel: 'O', recordsLive: false });
  });
});

describe('tools', () => {
  test('the YouTube row first, then the helper rows', async () => {
    const helperRows = [{ name: 'streamlink', version: '7', purpose: 'p', problem: null }];
    platforms.runHelper.mockResolvedValue(helperRows);
    configModule.getConfig.mockReturnValue({ hardwareEncoding: true });
    const rows = await platformHealth.tools(() => '2026.11.1');
    expect(rows).toEqual([
      { name: 'yt-dlp (YouTube)', version: '2026.11.1', purpose: 'Downloads YouTube videos', problem: null },
      ...helperRows,
    ]);
    expect(platforms.runHelper).toHaveBeenCalledWith(['tools'], { input: { hardware: true }, timeoutMs: 30000 });
  });

  test('a failing helper becomes one problem row; a missing yt-dlp is not found', async () => {
    platforms.runHelper.mockRejectedValue(new Error('python3 not found'));
    const rows = await platformHealth.tools(() => undefined);
    expect(rows[0]).toMatchObject({ version: null, problem: 'Not found' });
    expect(rows[1]).toEqual({
      name: 'Platform helper', version: null, purpose: 'Reads Rumble, Twitch, Kick, Odysee and BitChute', problem: 'python3 not found',
    });
    expect(platforms.runHelper).toHaveBeenCalledWith(['tools'], { input: { hardware: false }, timeoutMs: 30000 });
  });
});

describe('test', () => {
  const channels = [
    { channel_id: 'UCold', platform: null, uploader: 'Old', lastFetchedByTab: tabs('2026-11-01T00:00:00.000Z') },
    { channel_id: 'UCnew', platform: 'youtube', uploader: 'New', lastFetchedByTab: tabs('2026-11-05T00:00:00.000Z') },
    { channel_id: 'UCnever', platform: 'youtube', uploader: 'Never', lastFetchedByTab: null },
    { channel_id: 'rumble-1', platform: 'rumble', uploader: 'R', lastFetchedByTab: null },
  ];

  beforeEach(() => {
    Channel.findAll.mockResolvedValue(channels);
  });

  test('lists the most recently checked channel of the platform', async () => {
    channelVideoFetcher.fetchChannelVideos.mockResolvedValue({ videos: [{}, {}, {}] });
    const answer = await platformHealth.test('youtube');
    expect(channelVideoFetcher.fetchChannelVideos).toHaveBeenCalledWith('UCnew', expect.any(String), 'videos');
    expect(answer).toMatchObject({ ok: true, channel: { channelId: 'UCnew', uploader: 'New' }, videos: 3 });
    expect(answer.message).toMatch(/^Listed 3 videos in [\d.]+ s$/);
  });

  test('falls back to a never checked channel and says "video" for one', async () => {
    channelVideoFetcher.fetchChannelVideos.mockResolvedValue({ videos: [{}] });
    const answer = await platformHealth.test('rumble');
    expect(channelVideoFetcher.fetchChannelVideos).toHaveBeenCalledWith('rumble-1', expect.any(String), 'videos');
    expect(answer.message).toMatch(/^Listed 1 video in /);
  });

  test('a platform without channels asks for one', async () => {
    expect(await platformHealth.test('kick')).toEqual({
      ok: false, channel: null, videos: 0, seconds: 0, message: 'Add a channel from this platform to test it',
    });
    expect(channelVideoFetcher.fetchChannelVideos).not.toHaveBeenCalled();
  });

  test('an empty listing is a failure', async () => {
    channelVideoFetcher.fetchChannelVideos.mockResolvedValue({ videos: [] });
    expect(await platformHealth.test('youtube')).toMatchObject({
      ok: false, videos: 0, message: 'Listed no videos: the platform may be unreachable, or the channel has none it can download',
    });
  });

  test('a thrown error is the message', async () => {
    channelVideoFetcher.fetchChannelVideos.mockRejectedValue(new Error('Sign in to confirm'));
    expect(await platformHealth.test('youtube')).toMatchObject({ ok: false, videos: 0, message: 'Sign in to confirm' });
  });

  test('no answer in 90 seconds ends the test; a late result is ignored', async () => {
    jest.useFakeTimers();
    try {
      let finish;
      channelVideoFetcher.fetchChannelVideos.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      const pending = platformHealth.test('youtube');
      await jest.advanceTimersByTimeAsync(90 * 1000);
      expect(await pending).toMatchObject({ ok: false, videos: 0, message: 'No answer in 90 seconds' });
      finish({ videos: [{}] });
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test('an unknown platform name is a 400', async () => {
    await expect(platformHealth.test('You Tube')).rejects.toMatchObject({ status: 400 });
    await expect(platformHealth.test('../x')).rejects.toMatchObject({ status: 400 });
    expect(Channel.findAll).not.toHaveBeenCalled();
  });
});
