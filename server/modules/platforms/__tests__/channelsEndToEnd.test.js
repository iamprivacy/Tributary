/* eslint-env jest */
// Adding and listing a Rumble, Twitch and Kick channel through Youtarr's own
// modules, with the helper stubbed and the tables held in memory.

const mockFactories = require('../../channel/__tests__/mockFactories');

jest.mock('child_process');
jest.mock('../../../logger');
jest.mock('../../../db', () => mockFactories.mockDb());
jest.mock('../../messageEmitter.js');
jest.mock('../../configModule', () => mockFactories.mockConfigModule());
jest.mock('../../youtubeApi', () => mockFactories.mockYoutubeApi());
jest.mock('../../channel/tabVideoCounts', () => ({ refreshChannel: jest.fn() }));

jest.mock('../../../models/channel', () => {
  const rows = [];
  const matches = (row, where) => Object.entries(where).every(([key, value]) => row[key] === value);
  const Channel = {
    rows,
    findOne: jest.fn(async ({ where }) => rows.find((row) => matches(row, where)) || null),
    findAll: jest.fn(async () => rows.map((row) => ({ ...row }))),
    create: jest.fn(async (data) => {
      const row = {
        platform: 'youtube',
        platform_channel_id: null,
        auto_download_enabled_tabs: 'video',
        available_tabs: null,
        terminated_at: null,
        default_rating: null,
        ...data,
        update: jest.fn(async (fields) => Object.assign(row, fields)),
        save: jest.fn(async () => row),
        reload: jest.fn(async () => row),
      };
      rows.push(row);
      return row;
    }),
    update: jest.fn(async (fields, { where }) => {
      rows.filter((row) => matches(row, where)).forEach((row) => Object.assign(row, fields));
    }),
  };
  return Channel;
});

jest.mock('../../../models/channelvideo', () => {
  const rows = [];
  const ChannelVideo = {
    rows,
    findOrCreate: jest.fn(async ({ where, defaults }) => {
      const found = rows.find((row) => row.youtube_id === where.youtube_id && row.channel_id === where.channel_id);
      if (found) return [found, false];
      const row = { id: rows.length + 1, ...defaults, update: jest.fn(async (fields) => Object.assign(row, fields)) };
      rows.push(row);
      return [row, true];
    }),
    update: jest.fn(async (fields, { where }) => {
      rows.filter((row) => row.id === where.id).forEach((row) => Object.assign(row, fields));
    }),
  };
  return ChannelVideo;
});

// What helper/cli.py prints for each link, in its own key names.
const HELPER = {
  'https://rumble.com/c/SomeChannel': {
    channel: {
      name: 'Some Channel', url: 'https://rumble.com/c/SomeChannel', platform: 'rumble',
      channel_id: 'SomeChannel', handle: null, thumbnail: 'https://1a-1791.com/avatar.jpg',
    },
    videos: [
      {
        video_id: 'v7ab4m0', url: 'https://rumble.com/v7chsm8-a-clip.html', title: 'A clip', duration: 30,
        upload_date: '2026-11-29', published_at: '2026-11-29T20:08:12', thumbnail_url: 'https://1a-1791.com/t1.jpg',
        live_status: 'not_live', availability: 'public', content_type: 'video',
      },
      {
        video_id: 'v7aa111', url: 'https://rumble.com/v7chaa1-older.html', title: 'Older', duration: 600,
        upload_date: '2026-11-20', published_at: null, thumbnail_url: null,
      },
    ],
  },
  'https://www.twitch.tv/shroud': {
    channel: {
      name: 'shroud', url: 'https://www.twitch.tv/shroud', platform: 'twitch',
      channel_id: '37402112', handle: 'shroud', thumbnail: 'https://static-cdn.jtvnw.net/avatar.png',
    },
    videos: [
      {
        video_id: 'v2944495782', url: 'https://www.twitch.tv/videos/2944495782', title: 'Stream', duration: 3600,
        upload_date: '2026-11-28', published_at: '2026-11-28T18:00:00', thumbnail_url: 'https://static-cdn.jtvnw.net/t.jpg',
        content_type: 'video', expires_at: '2026-12-12T18:00:00',
      },
    ],
  },
  'https://kick.com/adinross': {
    channel: {
      name: 'adinross', url: 'https://kick.com/adinross', platform: 'kick',
      channel_id: '875396', handle: 'adinross', thumbnail: null,
    },
    videos: [
      {
        video_id: '0b4c3a1e-1111-2222-3333-444455556666',
        url: 'https://kick.com/adinross/videos/0b4c3a1e-1111-2222-3333-444455556666',
        title: 'Kick stream', duration: 7200, upload_date: '2026-11-27', published_at: '2026-11-27T10:00:00',
        thumbnail_url: 'https://images.kick.com/t.webp',
      },
    ],
  },
  // Tributary: one name on several platforms (folder name clash)
  'https://www.twitch.tv/xqc': {
    channel: { name: 'xQc', url: 'https://www.twitch.tv/xqc', platform: 'twitch', channel_id: '71092938', handle: 'xqc', thumbnail: null },
    videos: [],
  },
  'https://kick.com/xqc': {
    channel: { name: 'xQc', url: 'https://kick.com/xqc', platform: 'kick', channel_id: '668', handle: 'xqc', thumbnail: null },
    videos: [],
  },
  'https://rumble.com/c/XQC': {
    channel: { name: 'XQC', url: 'https://rumble.com/c/XQC', platform: 'rumble', channel_id: 'XQC', handle: null, thumbnail: null },
    videos: [],
  },
};

const CASES = [
  { platform: 'rumble', url: 'https://rumble.com/c/SomeChannel', id: 'rumble-SomeChannel', platformId: 'SomeChannel', name: 'Some Channel' },
  { platform: 'twitch', url: 'https://www.twitch.tv/shroud', id: 'twitch-37402112', platformId: '37402112', name: 'shroud' },
  { platform: 'kick', url: 'https://kick.com/adinross', id: 'kick-875396', platformId: '875396', name: 'adinross' },
];

describe('another platform channel, added and listed end to end', () => {
  let childProcess;
  let Channel;
  let ChannelVideo;
  let channelProvisioning;
  let channelVideoFetcher;
  let tabManager;
  let channelThumbnails;
  let helperCalls;

  beforeAll(() => {
    childProcess = require('child_process');
    helperCalls = [];
    childProcess.execFile.mockImplementation((cmd, args, options, callback) => {
      const [, command, url, limit] = args;
      const stdin = { on: jest.fn(), end: jest.fn() };
      helperCalls.push({ cmd, command, url, limit, stdin });
      const fixture = HELPER[url];
      let stdout;
      if (!fixture) stdout = JSON.stringify({ error: `Could not read a channel from ${url}` });
      else if (command === 'channel') stdout = JSON.stringify(fixture.channel);
      else stdout = JSON.stringify({ channel: fixture.channel, videos: fixture.videos.slice(0, Number(limit)) });
      const err = fixture ? null : Object.assign(new Error('Command failed'), { code: 1 });
      setImmediate(() => callback(err, stdout, ''));
      return { stdin };
    });
    childProcess.spawn = jest.fn(() => {
      throw new Error('yt-dlp must not run for another platform');
    });

    Channel = require('../../../models/channel');
    ChannelVideo = require('../../../models/channelvideo');
    channelThumbnails = require('../../channel/channelThumbnails');
    jest.spyOn(channelThumbnails, 'downloadImageToFile').mockResolvedValue();
    jest.spyOn(channelThumbnails, 'resizeChannelThumbnail').mockResolvedValue();
    channelProvisioning = require('../../channel/channelProvisioning');
    channelVideoFetcher = require('../../channel/channelVideoFetcher');
    tabManager = require('../../channel/tabManager');
  });

  describe.each(CASES)('$platform', ({ platform, url, id, platformId, name }) => {
    test('adds the channel with its platform, its own id, one tab and the avatar', async () => {
      const info = await channelProvisioning.getChannelInfo(url, false, true);

      expect(info).toMatchObject({
        id, platform, platform_channel_id: platformId, url, title: name,
        enabled: true, available_tabs: 'videos', auto_download_enabled_tabs: 'video',
      });
      const row = Channel.rows.find((r) => r.channel_id === id);
      expect(row).toMatchObject({
        platform, platform_channel_id: platformId, url, title: name, uploader: name,
        folder_name: name, enabled: true, available_tabs: 'videos',
      });
      const avatar = HELPER[url].channel.thumbnail;
      if (avatar) {
        expect(channelThumbnails.downloadImageToFile).toHaveBeenCalledWith(avatar, `channelthumb-${id}.jpg`);
        expect(channelThumbnails.resizeChannelThumbnail).toHaveBeenCalledWith(id);
      }
      const call = helperCalls.find((c) => c.command === 'channel' && c.url === url);
      expect(call.cmd).toBe('python3');
      expect(call.stdin.end).toHaveBeenCalled();
    });

    test('adding the same link again finds the stored channel', async () => {
      const before = helperCalls.length;
      const info = await channelProvisioning.getChannelInfo(url, false, true);
      expect(info).toMatchObject({ existing: true });
      expect(helperCalls.length).toBe(before);
      expect(Channel.rows.filter((r) => r.channel_id === id)).toHaveLength(1);
    });

    test('has one tab and is never probed, counted or fed as a YouTube channel', async () => {
      await expect(tabManager.getChannelAvailableTabs(id)).resolves.toEqual({ availableTabs: ['videos'] });
      const redetected = await tabManager.redetectChannelTabs(id);
      expect(redetected.detectedTabs).toEqual(['videos']);
      // Tab counts and feed checks only take ids of this shape
      const { CHANNEL_ID_PATTERN } = jest.requireActual('../../youtubeApi/constants');
      expect(CHANNEL_ID_PATTERN.test(id)).toBe(false);
    });

    test('lists the channel through the helper and saves each row with its real link', async () => {
      const row = Channel.rows.find((r) => r.channel_id === id);
      const result = await channelVideoFetcher.fetchAndSaveVideosViaYtDlp(row, id, 'videos');

      const listed = HELPER[url].videos;
      expect(result).toEqual({ newVideos: listed.length });
      const call = helperCalls.find((c) => c.command === 'list' && c.url === url);
      expect(call.limit).toBe('50');
      for (const video of listed) {
        const saved = ChannelVideo.rows.find((r) => r.youtube_id === video.video_id);
        expect(saved).toMatchObject({
          channel_id: id,
          title: video.title,
          duration: video.duration,
          media_type: 'video',
          video_url: video.url,
          thumbnail: video.thumbnail_url || null,
        });
      }
      expect(row.url).toBe(url);
    });

    test('a second listing updates the rows instead of adding them', async () => {
      const row = Channel.rows.find((r) => r.channel_id === id);
      const count = ChannelVideo.rows.length;
      await expect(channelVideoFetcher.fetchAndSaveVideosViaYtDlp(row, id, 'videos')).resolves.toEqual({ newVideos: 0 });
      expect(ChannelVideo.rows.length).toBe(count);
    });
  });

  test('yt-dlp never ran', () => {
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  test('a link the helper cannot read is reported as not found and saves nothing', async () => {
    const before = Channel.rows.length;
    await expect(channelProvisioning.getChannelInfo('https://kick.com/nobody', false, true))
      .rejects.toMatchObject({ code: 'CHANNEL_NOT_FOUND' });
    expect(Channel.rows.length).toBe(before);
  });
  // Tributary: folder names stay plain until another channel has the name
  describe('folder name clash', () => {
    const folderOf = (id) => Channel.rows.find((r) => r.channel_id === id).folder_name;

    test('the first channel of a name keeps the plain folder', async () => {
      await channelProvisioning.getChannelInfo('https://www.twitch.tv/xqc', false, true);
      expect(folderOf('twitch-71092938')).toBe('xQc');
    });

    test('the same name on another platform gets the platform in its folder', async () => {
      await channelProvisioning.getChannelInfo('https://kick.com/xqc', false, true);
      expect(folderOf('kick-668')).toBe('xQc (Kick)');
    });

    test('a name differing only in case counts as the same folder', async () => {
      await channelProvisioning.getChannelInfo('https://rumble.com/c/XQC', false, true);
      expect(folderOf('rumble-XQC')).toBe('XQC (Rumble)');
    });

    test('existing channels keep their folders', () => {
      expect(folderOf('twitch-71092938')).toBe('xQc');
      expect(folderOf('kick-668')).toBe('xQc (Kick)');
      expect(Channel.rows.filter((r) => /^(Some Channel|shroud|adinross)$/.test(r.folder_name))).toHaveLength(3);
      expect(Channel.update.mock.calls.filter(([fields]) => 'folder_name' in fields)).toHaveLength(0);
    });
  });
});
