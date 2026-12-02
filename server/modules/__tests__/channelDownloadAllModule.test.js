jest.mock('../membersAccess');
jest.mock('../../models/channelvideo', () => ({ findAll: jest.fn() }));
jest.mock('../../models', () => ({
  Video: { findAll: jest.fn() },
  Channel: { findOne: jest.fn() },
}));
jest.mock('../downloadModule', () => ({ doSpecificDownloads: jest.fn() }));
jest.mock('../goneVideoArchive', () => ({ heldIds: jest.fn() }));
jest.mock('../../logger', () => ({
  info: jest.fn(),
  debug: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

const ChannelVideo = require('../../models/channelvideo');
const { Video, Channel } = require('../../models');
const downloadModule = require('../downloadModule');
const goneVideoArchive = require('../goneVideoArchive');
const channelDownloadAllModule = require('../channelDownloadAllModule');

const CHANNEL_ID = 'UC123';
const channelRow = { channel_id: CHANNEL_ID, title: 'My Channel' };

function cv(youtubeId, overrides = {}) {
  return {
    youtube_id: youtubeId,
    duration: 60,
    availability: null,
    live_status: null,
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  ChannelVideo.findAll.mockResolvedValue([]);
  Video.findAll.mockResolvedValue([]);
  goneVideoArchive.heldIds.mockResolvedValue(new Set());
  Channel.findOne.mockResolvedValue(channelRow);
  downloadModule.doSpecificDownloads.mockImplementation(async ({ body }) => ({ queued: body.urls.length }));
});

describe('getDownloadableVideos', () => {
  it('queries only non-ignored, non-removed rows for the tab media type', async () => {
    await channelDownloadAllModule.getDownloadableVideos(CHANNEL_ID, 'videos');

    expect(ChannelVideo.findAll).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          channel_id: CHANNEL_ID,
          media_type: 'video',
          ignored: false,
          youtube_removed: false,
        },
      })
    );
  });

  it('maps the shorts tab to the short media type', async () => {
    await channelDownloadAllModule.getDownloadableVideos(CHANNEL_ID, 'shorts');

    expect(ChannelVideo.findAll).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ media_type: 'short' }),
      })
    );
  });

  it('excludes members-only, live, and upcoming videos', async () => {
    ChannelVideo.findAll.mockResolvedValue([
      cv('ok1'),
      cv('members', { availability: 'subscriber_only' }),
      cv('live', { live_status: 'is_live' }),
      cv('upcoming', { live_status: 'is_upcoming' }),
      cv('ok2', { live_status: 'was_live' }),
    ]);

    const result = await channelDownloadAllModule.getDownloadableVideos(CHANNEL_ID, 'videos');

    expect(result.map((v) => v.youtube_id)).toEqual(['ok1', 'ok2']);
  });

  it('includes members-only videos the configured cookies can open', async () => {
    const membersAccess = require('../membersAccess');
    membersAccess.getStates.mockResolvedValueOnce(new Map([['members', 'confirmed'], ['denied', 'denied']]));
    ChannelVideo.findAll.mockResolvedValue([
      cv('members', { availability: 'subscriber_only' }),
      cv('denied', { availability: 'subscriber_only' }),
    ]);

    const result = await channelDownloadAllModule.getDownloadableVideos(CHANNEL_ID, 'videos');

    expect(result.map((v) => v.youtube_id)).toEqual(['members']);
  });

  it('excludes videos with a file and counts deleted ones the archive no longer holds', async () => {
    ChannelVideo.findAll.mockResolvedValue([cv('a'), cv('b'), cv('c')]);
    Video.findAll.mockResolvedValue([
      { youtubeId: 'a', removed: false },
      { youtubeId: 'b', removed: true },
    ]);

    const result = await channelDownloadAllModule.getDownloadableVideos(CHANNEL_ID, 'videos');

    expect(result.map((v) => v.youtube_id)).toEqual(['b', 'c']);
    expect(Video.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ where: { youtubeId: ['a', 'b', 'c'] } })
    );
  });

  it('excludes videos yt-dlp will still skip as archived, with or without a row', async () => {
    ChannelVideo.findAll.mockResolvedValue([cv('a'), cv('b'), cv('c')]);
    Video.findAll.mockResolvedValue([{ youtubeId: 'a', removed: true }]);
    goneVideoArchive.heldIds.mockResolvedValue(new Set(['a', 'b']));

    const result = await channelDownloadAllModule.getDownloadableVideos(CHANNEL_ID, 'videos');

    expect(result.map((v) => v.youtube_id)).toEqual(['c']);
  });

  it('asks about the archive only for videos without a file', async () => {
    ChannelVideo.findAll.mockResolvedValue([cv('a'), cv('b')]);
    Video.findAll.mockResolvedValue([{ youtubeId: 'a', removed: false }]);

    await channelDownloadAllModule.getDownloadableVideos(CHANNEL_ID, 'videos');

    expect(goneVideoArchive.heldIds).toHaveBeenCalledWith(['b']);
  });

  it('does not query the videos table when no candidates exist', async () => {
    ChannelVideo.findAll.mockResolvedValue([]);

    const result = await channelDownloadAllModule.getDownloadableVideos(CHANNEL_ID, 'videos');

    expect(result).toEqual([]);
    expect(Video.findAll).not.toHaveBeenCalled();
  });
});

describe('getPreview', () => {
  it('returns count, total duration, and missing-duration count', async () => {
    ChannelVideo.findAll.mockResolvedValue([
      cv('a', { duration: 120 }),
      cv('b', { duration: 30 }),
      cv('c', { duration: null }),
    ]);

    const preview = await channelDownloadAllModule.getPreview(CHANNEL_ID, 'videos');

    expect(preview).toEqual({
      count: 3,
      totalDurationSeconds: 150,
      missingDurations: 1,
    });
  });

  it('throws CHANNEL_NOT_FOUND for an unknown channel', async () => {
    Channel.findOne.mockResolvedValue(null);

    await expect(
      channelDownloadAllModule.getPreview('UCmissing', 'videos')
    ).rejects.toThrow('CHANNEL_NOT_FOUND');
  });
});

describe('startDownloadAll', () => {
  it('queues a specific-downloads job with watch URLs, channel id, and job label', async () => {
    ChannelVideo.findAll.mockResolvedValue([cv('a'), cv('b')]);

    const result = await channelDownloadAllModule.startDownloadAll(CHANNEL_ID, 'videos', {
      resolution: '720',
    });

    expect(result).toEqual({ queued: 2 });
    expect(downloadModule.doSpecificDownloads).toHaveBeenCalledWith({
      body: {
        urls: [
          'https://www.youtube.com/watch?v=a',
          'https://www.youtube.com/watch?v=b',
        ],
        overrideSettings: { resolution: '720' },
        channelId: CHANNEL_ID,
        jobLabel: 'Channel Download All: My Channel',
      },
    });
  });

  it('queues another platform\'s listed videos by their own links, expiring first (Tributary)', async () => {
    const membersAccess = require('../membersAccess');
    Channel.findOne.mockResolvedValue({ channel_id: 'twitch-1', title: 'Streamer', platform: 'twitch' });
    ChannelVideo.findAll.mockResolvedValue([
      cv('v1', { video_url: 'https://www.twitch.tv/videos/1', expires_at: null }),
      cv('v2', { video_url: 'https://www.twitch.tv/videos/2', expires_at: new Date('2026-12-10T00:00:00Z') }),
      cv('v3', { video_url: 'https://www.twitch.tv/videos/3', availability: 'subscriber_only', expires_at: null }),
    ]);
    Video.findAll.mockResolvedValue([{ youtubeId: 'v1', removed: false }]);

    await channelDownloadAllModule.startDownloadAll('twitch-1', 'videos', {});

    expect(membersAccess.getStates).not.toHaveBeenCalled();
    expect(downloadModule.doSpecificDownloads).toHaveBeenCalledWith({
      body: expect.objectContaining({
        urls: ['https://www.twitch.tv/videos/2', 'https://www.twitch.tv/videos/3'],
        channelId: 'twitch-1',
      }),
    });
  });

  it('asks for another platform\'s videos newest first, so videos with no expiry queue newest first (Tributary)', async () => {
    Channel.findOne.mockResolvedValue({ channel_id: 'kick-1', title: 'Streamer', platform: 'kick' });
    await channelDownloadAllModule.startDownloadAll('kick-1', 'videos', {});
    expect(ChannelVideo.findAll).toHaveBeenCalledWith(expect.objectContaining({ order: [['publishedAt', 'DESC']] }));
  });

  it('leaves the order of a YouTube channel\'s query as Youtarr has it (Tributary)', async () => {
    await channelDownloadAllModule.startDownloadAll(CHANNEL_ID, 'videos', {});
    expect(ChannelVideo.findAll.mock.calls[0][0]).not.toHaveProperty('order');
  });

  it('strips allowRedownload from override settings before queueing', async () => {
    ChannelVideo.findAll.mockResolvedValue([cv('a')]);

    await channelDownloadAllModule.startDownloadAll(CHANNEL_ID, 'videos', {
      resolution: '720',
      allowRedownload: true,
    });

    expect(downloadModule.doSpecificDownloads).toHaveBeenCalledWith({
      body: expect.objectContaining({
        overrideSettings: { resolution: '720' },
      }),
    });
  });

  it('does not queue a job when there is nothing to download', async () => {
    ChannelVideo.findAll.mockResolvedValue([]);

    const result = await channelDownloadAllModule.startDownloadAll(CHANNEL_ID, 'videos', {});

    expect(result).toEqual({ queued: 0 });
    expect(downloadModule.doSpecificDownloads).not.toHaveBeenCalled();
  });

  it('throws CHANNEL_NOT_FOUND for an unknown channel', async () => {
    Channel.findOne.mockResolvedValue(null);

    await expect(
      channelDownloadAllModule.startDownloadAll('UCmissing', 'videos', {})
    ).rejects.toThrow('CHANNEL_NOT_FOUND');
  });
});
