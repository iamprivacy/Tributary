/* eslint-env jest */

// Required once, into a `mock`-prefixed const; see mockFactories.js for the rules.
const mockFactories = require('./mockFactories');

jest.mock('../../../logger');
jest.mock('../../../models/channel', () => mockFactories.mockChannelModel());
jest.mock('../../../models/channelvideo', () => mockFactories.mockChannelVideoModel());
jest.mock('../../configModule', () => mockFactories.mockConfigModule());
jest.mock('../../../db', () => mockFactories.mockDb());
jest.mock('../../youtubeApi', () => mockFactories.mockYoutubeApi());

describe('channelVideoFetcher', () => {
  let channelVideoFetcher;
  let Channel;
  let youtubeApi;

  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();

    Channel = require('../../../models/channel');
    Channel.findOne.mockResolvedValue(null);

    youtubeApi = require('../../youtubeApi');
    youtubeApi.isAvailable.mockReturnValue(false);
    youtubeApi.getApiKey.mockReturnValue(null);

    channelVideoFetcher = require('../channelVideoFetcher');
  });

  describe('fetchChannelVideos - yt-dlp path', () => {
    beforeEach(() => {
      Channel.findOne.mockResolvedValue({
        channel_id: 'UCxxx',
        default_rating: null,
        url: 'https://www.youtube.com/@chan',
      });
    });

    test('uses yt-dlp even when YouTube API is available', async () => {
      youtubeApi.isAvailable.mockReturnValue(true);
      youtubeApi.getApiKey.mockReturnValue('key');
      const channelYtdlpExecutor = require('../channelYtdlpExecutor');
      jest.spyOn(channelYtdlpExecutor, 'executeYtDlpCommand').mockResolvedValue(JSON.stringify({
        entries: [{ id: 'v1id', title: 'V1', duration: 300, timestamp: 1714521600 }],
        uploader_url: 'https://www.youtube.com/@chan',
      }));

      const result = await channelVideoFetcher.fetchChannelVideos('UCxxx', null, 'videos');

      expect(result.videos).toHaveLength(1);
      expect(result.videos[0]).toMatchObject({
        youtube_id: 'v1id',
        title: 'V1',
        duration: 300,
        media_type: 'video',
      });
      expect(channelYtdlpExecutor.executeYtDlpCommand).toHaveBeenCalled();
    });

    // Tributary: YouTube's listing stays Youtarr's
    test('a YouTube channel lists through yt-dlp with the same arguments, never the helper', async () => {
      Channel.findOne.mockResolvedValue({
        channel_id: 'UCxxx', default_rating: null, url: 'https://www.youtube.com/@chan', platform: 'youtube',
      });
      const platforms = require('../../platforms');
      const listSpy = jest.spyOn(platforms, 'listVideos');
      const clipsSpy = jest.spyOn(platforms, 'listClips');
      const channelYtdlpExecutor = require('../channelYtdlpExecutor');
      jest.spyOn(channelYtdlpExecutor, 'executeYtDlpCommand').mockResolvedValue(JSON.stringify({
        entries: [{ id: 'v1id', title: 'V1', duration: 300, timestamp: 1714521600 }],
        uploader_url: 'https://www.youtube.com/@chan',
      }));

      const result = await channelVideoFetcher.fetchChannelVideos('UCxxx', null, 'videos');

      const YtdlpCommandBuilder = require('../../download/ytdlpCommandBuilder');
      expect(channelYtdlpExecutor.executeYtDlpCommand.mock.calls[0][0]).toEqual(
        YtdlpCommandBuilder.buildMetadataFetchArgs('https://www.youtube.com/channel/UCxxx/videos', {
          flatPlaylist: true,
          extractorArgs: 'youtubetab:approximate_date',
          playlistEnd: 50,
        })
      );
      expect(result.videos[0]).not.toHaveProperty('video_url');
      expect(result.currentChannelUrl).toBe('https://www.youtube.com/@chan');
      expect(listSpy).not.toHaveBeenCalled();
      expect(clipsSpy).not.toHaveBeenCalled();
    });

    // Tributary
    test('another platform lists through the helper with the same count rule, never yt-dlp', async () => {
      const channel = { channel_id: 'rumble-x', default_rating: null, url: 'https://rumble.com/c/x', platform: 'rumble' };
      Channel.findOne.mockResolvedValue(channel);
      const platforms = require('../../platforms');
      const listed = { videos: [{ youtube_id: 'v1', video_url: 'https://rumble.com/v1-a.html' }], currentChannelUrl: null };
      jest.spyOn(platforms, 'listVideos').mockResolvedValue(listed);
      const channelYtdlpExecutor = require('../channelYtdlpExecutor');
      const ytdlpSpy = jest.spyOn(channelYtdlpExecutor, 'executeYtDlpCommand');

      const recent = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
      await expect(channelVideoFetcher.fetchChannelVideos('rumble-x', recent, 'videos')).resolves.toBe(listed);

      expect(platforms.listVideos).toHaveBeenCalledWith(channel, 10);
      expect(ytdlpSpy).not.toHaveBeenCalled();
    });

    // Tributary
    test('a Twitch channel lists its clips tab through listClips with the count', async () => {
      const channel = { channel_id: 'twitch-1', default_rating: null, url: 'https://www.twitch.tv/x', platform: 'twitch', include_clips: true };
      Channel.findOne.mockResolvedValue(channel);
      const platforms = require('../../platforms');
      const listed = { videos: [{ youtube_id: '123', video_url: 'https://www.twitch.tv/x/clip/Slug' }], currentChannelUrl: null };
      jest.spyOn(platforms, 'listClips').mockResolvedValue(listed);
      const videosSpy = jest.spyOn(platforms, 'listVideos');

      await expect(channelVideoFetcher.fetchChannelVideos('twitch-1', null, 'clips')).resolves.toBe(listed);

      expect(platforms.listClips).toHaveBeenCalledWith(channel, 50);
      expect(videosSpy).not.toHaveBeenCalled();
    });

    test('reports no channel URL when yt-dlp returns one that is not YouTube', async () => {
      const channelYtdlpExecutor = require('../channelYtdlpExecutor');
      jest.spyOn(channelYtdlpExecutor, 'executeYtDlpCommand').mockResolvedValue(JSON.stringify({
        entries: [],
        uploader_url: 'http://127.0.0.1:9911/probe',
      }));

      const result = await channelVideoFetcher.fetchChannelVideos('UCxxx', null, 'videos');

      expect(result.currentChannelUrl).toBeNull();
    });
  });

  describe('fetchAndSaveVideosViaYtDlp - terminated_at clearing', () => {
    let sequelize;

    beforeEach(() => {
      ({ sequelize } = require('../../../db'));
      const channelVideoWriter = require('../channelVideoWriter');
      sequelize.query.mockResolvedValue([]);

      jest.spyOn(channelVideoFetcher, 'fetchChannelVideos').mockResolvedValue({
        videos: [],
        currentChannelUrl: 'https://www.youtube.com/@chan'
      });
      jest.spyOn(channelVideoWriter, 'insertVideosIntoDb').mockResolvedValue();
    });

    test('clears terminated_at when fetch succeeds on a previously terminated channel', async () => {
      const channel = {
        channel_id: 'UC123',
        title: 'Test',
        url: 'https://www.youtube.com/@chan',
        terminated_at: new Date('2026-03-01T00:00:00Z'),
        reload: jest.fn(),
        update: jest.fn().mockResolvedValue()
      };

      await channelVideoFetcher.fetchAndSaveVideosViaYtDlp(channel, 'UC123', 'videos', null);

      expect(channel.update).toHaveBeenCalledWith({ terminated_at: null });
    });

    test('does not touch terminated_at on a channel that was never terminated', async () => {
      const channel = {
        channel_id: 'UC123',
        title: 'Test',
        url: 'https://www.youtube.com/@chan',
        terminated_at: null,
        reload: jest.fn(),
        update: jest.fn().mockResolvedValue()
      };

      await channelVideoFetcher.fetchAndSaveVideosViaYtDlp(channel, 'UC123', 'videos', null);

      expect(channel.update).not.toHaveBeenCalled();
    });

    test('does not clear terminated_at when fetch throws (channel still unreachable)', async () => {
      channelVideoFetcher.fetchChannelVideos.mockRejectedValueOnce(new Error('yt-dlp failed: account terminated'));

      const channel = {
        channel_id: 'UC123',
        title: 'Test',
        url: 'https://www.youtube.com/@chan',
        terminated_at: new Date('2026-03-01T00:00:00Z'),
        reload: jest.fn(),
        update: jest.fn().mockResolvedValue()
      };

      await expect(
        channelVideoFetcher.fetchAndSaveVideosViaYtDlp(channel, 'UC123', 'videos', null)
      ).rejects.toThrow('yt-dlp failed');

      expect(channel.update).not.toHaveBeenCalled();
    });

    test('swallows clear failure so the page load is not broken by a stuck UPDATE', async () => {
      const channel = {
        channel_id: 'UC123',
        title: 'Test',
        url: 'https://www.youtube.com/@chan',
        terminated_at: new Date('2026-03-01T00:00:00Z'),
        reload: jest.fn(),
        update: jest.fn().mockRejectedValue(new Error('db down'))
      };

      // Fetch and timestamp update both succeed; only the clear fails.
      await expect(
        channelVideoFetcher.fetchAndSaveVideosViaYtDlp(channel, 'UC123', 'videos', null)
      ).resolves.toEqual({ newVideos: 0 });

      expect(channel.update).toHaveBeenCalledWith({ terminated_at: null });
      const logger = require('../../../logger');
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ channelId: 'UC123' }),
        'Failed to clear terminated_at after successful video fetch'
      );
    });
  });

  describe('fetchAndSaveVideosViaYtDlp - new video count', () => {
    const channel = () => ({
      channel_id: 'UC123',
      title: 'Test',
      url: 'https://www.youtube.com/@chan',
      terminated_at: null,
      reload: jest.fn(),
      update: jest.fn().mockResolvedValue(),
    });

    beforeEach(() => {
      const { sequelize } = require('../../../db');
      sequelize.query.mockResolvedValue([]);
    });

    test('resolves the number of new videos', async () => {
      const channelVideoWriter = require('../channelVideoWriter');
      jest.spyOn(channelVideoFetcher, 'fetchChannelVideos').mockResolvedValue({
        videos: [{ youtube_id: 'a' }, { youtube_id: 'b' }, { youtube_id: 'c' }],
        currentChannelUrl: 'https://www.youtube.com/@chan',
      });
      jest.spyOn(channelVideoWriter, 'insertVideosIntoDb').mockResolvedValue({ created: 2 });

      const result = await channelVideoFetcher.fetchAndSaveVideosViaYtDlp(channel(), 'UC123', 'videos', null);

      expect(result).toEqual({ newVideos: 2 });
    });

    // Tributary
    test('saves the clips tab rows as media type clip', async () => {
      const channelVideoWriter = require('../channelVideoWriter');
      const videos = [{ youtube_id: '123' }];
      jest.spyOn(channelVideoFetcher, 'fetchChannelVideos').mockResolvedValue({ videos, currentChannelUrl: null });
      jest.spyOn(channelVideoWriter, 'insertVideosIntoDb').mockResolvedValue({ created: 1 });

      await channelVideoFetcher.fetchAndSaveVideosViaYtDlp(channel(), 'twitch-1', 'clips', null);

      expect(channelVideoWriter.insertVideosIntoDb).toHaveBeenCalledWith(videos, 'twitch-1', 'clip');
    });

    test('resolves zero new videos when the tab lists nothing', async () => {
      jest.spyOn(channelVideoFetcher, 'fetchChannelVideos').mockResolvedValue({
        videos: [],
        currentChannelUrl: 'https://www.youtube.com/@chan',
      });

      const result = await channelVideoFetcher.fetchAndSaveVideosViaYtDlp(channel(), 'UC123', 'videos', null);

      expect(result).toEqual({ newVideos: 0 });
    });
  });

  describe('refreshTabTracked', () => {
    const KEY = 'UC123:videos';
    let fetchRegistry;
    let channel;

    beforeEach(() => {
      fetchRegistry = require('../fetchRegistry');
      const { sequelize } = require('../../../db');
      sequelize.query.mockResolvedValue([]);
      const channelVideoWriter = require('../channelVideoWriter');
      jest.spyOn(channelVideoWriter, 'insertVideosIntoDb').mockResolvedValue({ created: 2 });
      jest.spyOn(channelVideoFetcher, 'fetchChannelVideos').mockResolvedValue({
        videos: [{ youtube_id: 'a' }, { youtube_id: 'b' }],
        currentChannelUrl: 'https://www.youtube.com/@chan',
      });
      channel = {
        channel_id: 'UC123',
        title: 'Test',
        url: 'https://www.youtube.com/@chan',
        terminated_at: null,
        reload: jest.fn(),
        update: jest.fn().mockResolvedValue(),
      };
    });

    test('resolves the number of new videos', async () => {
      const result = await channelVideoFetcher.refreshTabTracked(channel, 'UC123', 'videos', { type: 'autoRefresh' });

      expect(result).toEqual({ skipped: false, newVideos: 2 });
    });

    test('records the finished result', async () => {
      await channelVideoFetcher.refreshTabTracked(channel, 'UC123', 'videos', { type: 'autoRefresh' });

      expect(fetchRegistry.has(KEY)).toBe(false);
      expect(fetchRegistry.getLastResult(KEY)).toEqual(
        expect.objectContaining({ type: 'autoRefresh', newVideos: 2, failed: false })
      );
    });

    test('registers the tab as being fetched while the listing runs', async () => {
      let finishListing;
      channelVideoFetcher.fetchChannelVideos.mockReturnValue(new Promise((resolve) => {
        finishListing = () => resolve({ videos: [], currentChannelUrl: 'https://www.youtube.com/@chan' });
      }));

      const refresh = channelVideoFetcher.refreshTabTracked(channel, 'UC123', 'videos', { type: 'feedCheck' });

      expect(fetchRegistry.get(KEY)).toEqual({
        startTime: expect.any(String),
        type: 'feedCheck',
        tabType: 'videos',
      });
      finishListing();
      await refresh;
    });

    test('skips a tab that is already being fetched', async () => {
      fetchRegistry.set(KEY, { startTime: 'x', type: 'fetchAll', tabType: 'videos' });

      const result = await channelVideoFetcher.refreshTabTracked(channel, 'UC123', 'videos', { type: 'autoRefresh' });

      expect(result).toEqual({ skipped: true });
      expect(channelVideoFetcher.fetchChannelVideos).not.toHaveBeenCalled();
      expect(fetchRegistry.get(KEY).type).toBe('fetchAll');
    });

    test('records a failure and rethrows', async () => {
      channelVideoFetcher.fetchChannelVideos.mockRejectedValue(new Error('yt-dlp failed'));

      await expect(
        channelVideoFetcher.refreshTabTracked(channel, 'UC123', 'videos', { type: 'autoRefresh' })
      ).rejects.toThrow('yt-dlp failed');

      expect(fetchRegistry.has(KEY)).toBe(false);
      expect(fetchRegistry.getLastResult(KEY)).toEqual(
        expect.objectContaining({ type: 'autoRefresh', newVideos: 0, failed: true })
      );
    });

    test('hands the newest known video date to the listing', async () => {
      const newest = new Date('2026-11-10T00:00:00Z');

      await channelVideoFetcher.refreshTabTracked(channel, 'UC123', 'videos', {
        type: 'autoRefresh',
        mostRecentVideoDate: newest,
      });

      expect(channelVideoFetcher.fetchChannelVideos).toHaveBeenCalledWith('UC123', newest, 'videos');
    });

    test('lists without a newest date when none is given', async () => {
      await channelVideoFetcher.refreshTabTracked(channel, 'UC123', 'videos', { type: 'feedCheck' });

      expect(channelVideoFetcher.fetchChannelVideos).toHaveBeenCalledWith('UC123', null, 'videos');
    });
  });
});
