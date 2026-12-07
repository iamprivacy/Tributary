/* eslint-env jest */

jest.mock('child_process');
jest.mock('../../../logger');

const path = require('path');
const childProcess = require('child_process');
const platforms = require('..');

// Answers execFile the way the helper would: (err, stdout, stderr).
function helperAnswers(err, stdout, stderr = '') {
  const stdin = { on: jest.fn(), end: jest.fn() };
  childProcess.execFile.mockImplementation((cmd, args, options, callback) => {
    setImmediate(() => callback(err, stdout, stderr));
    return { stdin };
  });
  return stdin;
}

describe('platforms', () => {
  const savedHelper = process.env.TRIBUTARY_HELPER;

  afterEach(() => {
    jest.clearAllMocks();
    if (savedHelper === undefined) delete process.env.TRIBUTARY_HELPER;
    else process.env.TRIBUTARY_HELPER = savedHelper;
  });

  describe('platformForUrl', () => {
    test.each([
      ['https://rumble.com/c/SomeChannel', 'rumble'],
      ['rumble.com/user/someone', 'rumble'],
      ['https://www.twitch.tv/shroud/videos', 'twitch'],
      ['https://m.twitch.tv/shroud', 'twitch'],
      ['https://kick.com/adinross', 'kick'],
      ['https://odysee.com/@someone:1', 'odysee'],
      ['https://www.bitchute.com/channel/abc/', 'bitchute'],
      ['HTTPS://KICK.COM./x', 'kick'],
    ])('%s is %s', (url, platform) => {
      expect(platforms.platformForUrl(url)).toBe(platform);
    });

    test.each([
      'https://www.youtube.com/@jawed',
      'https://youtu.be/jNQXAC9IVRw',
      'https://www.youtube-nocookie.com/embed/jNQXAC9IVRw',
      'https://music.youtube.com/watch?v=jNQXAC9IVRw',
      'UC4QobU6STFB0P71PMvOGN5A',
      'jNQXAC9IVRw',
      'vimeo.com/76979871',
      'ftp://example.org/video.mp4',
      'https://localhost/video',
      '',
      null,
      'http://',
    ])('%s is not another platform', (url) => {
      expect(platforms.platformForUrl(url)).toBeNull();
    });

    // A look-alike host is another site, never the platform it imitates
    test.each([
      'https://vimeo.com/76979871',
      'http://www.dailymotion.com/video/x8abc',
      'https://rumble.com.example.org/c/x',
      'https://rumble.com@example.org/c/x',
      'https://example.org/rumble.com/c/x',
      'https://notkick.com/x',
      'https://youtube.com.example.org/watch?v=jNQXAC9IVRw',
    ])('%s is another site, read by yt-dlp', (url) => {
      expect(platforms.platformForUrl(url)).toBe(platforms.GENERIC);
    });
  });

  describe('isOtherPlatform', () => {
    test('only a channel with a platform other than youtube', () => {
      expect(platforms.isOtherPlatform({ platform: 'rumble' })).toBe(true);
      expect(platforms.isOtherPlatform({ platform: 'youtube' })).toBe(false);
      expect(platforms.isOtherPlatform({})).toBe(false);
      expect(platforms.isOtherPlatform(null)).toBe(false);
    });
  });

  describe('channelIdFor', () => {
    test('prefixes the platform so Twitch and Kick numbers cannot collide', () => {
      expect(platforms.channelIdFor('twitch', '37402112')).toBe('twitch-37402112');
      expect(platforms.channelIdFor('kick', 37402112)).toBe('kick-37402112');
      expect(platforms.channelIdFor('rumble', 'SomeChannel')).toBe('rumble-SomeChannel');
    });

    test('refuses ids that cannot go into paths and links', () => {
      expect(platforms.channelIdFor('rumble', '../x')).toBeNull();
      expect(platforms.channelIdFor('rumble', 'a b')).toBeNull();
      expect(platforms.channelIdFor('rumble', '')).toBeNull();
      expect(platforms.channelIdFor('rumble', null)).toBeNull();
    });
  });

  describe('runHelper', () => {
    test('runs python3 on the configured helper, closes stdin with JSON and parses stdout', async () => {
      process.env.TRIBUTARY_HELPER = '/opt/helper/cli.py';
      const stdin = helperAnswers(null, '{"name":"X"}\n');
      await expect(platforms.runHelper(['channel', 'https://kick.com/x'], { input: { cookies: '/c.txt' } }))
        .resolves.toEqual({ name: 'X' });
      const [cmd, args, options] = childProcess.execFile.mock.calls[0];
      expect(cmd).toBe('python3');
      expect(args).toEqual(['/opt/helper/cli.py', 'channel', 'https://kick.com/x']);
      expect(options.timeout).toBeGreaterThan(0);
      expect(stdin.end).toHaveBeenCalledWith('{"cookies":"/c.txt"}');
    });

    test('puts the helper packages first on PYTHONPATH for the helper process only', async () => {
      const saved = { own: process.env.TRIBUTARY_HELPER_PYTHONPATH, py: process.env.PYTHONPATH };
      process.env.TRIBUTARY_HELPER_PYTHONPATH = '/opt/helper-py';
      process.env.PYTHONPATH = '/opt/curl_cffi';
      try {
        helperAnswers(null, '{}');
        await platforms.runHelper(['platform', 'https://kick.com/x']);
        expect(childProcess.execFile.mock.calls[0][2].env.PYTHONPATH).toBe('/opt/helper-py:/opt/curl_cffi');
        expect(process.env.PYTHONPATH).toBe('/opt/curl_cffi');
      } finally {
        for (const [key, value] of [['TRIBUTARY_HELPER_PYTHONPATH', saved.own], ['PYTHONPATH', saved.py]]) {
          if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
      }
    });

    test('defaults to the repo helper', async () => {
      delete process.env.TRIBUTARY_HELPER;
      helperAnswers(null, '{}');
      await platforms.runHelper(['platform', 'https://kick.com/x']);
      expect(childProcess.execFile.mock.calls[0][1][0])
        .toBe(path.resolve(__dirname, '../../../../helper/cli.py'));
    });

    test('a link the helper cannot read is CHANNEL_NOT_FOUND', async () => {
      const err = Object.assign(new Error('Command failed'), { code: 1 });
      helperAnswers(err, '{"error": "Could not read a channel from https://kick.com/nobody"}', 'log line');
      await expect(platforms.runHelper(['channel', 'https://kick.com/nobody'])).rejects.toMatchObject({
        code: 'CHANNEL_NOT_FOUND',
        message: 'Could not read a channel from https://kick.com/nobody',
      });
    });

    test('another helper error keeps its text as YT_DLP_ERROR', async () => {
      const err = Object.assign(new Error('Command failed'), { code: 1 });
      helperAnswers(err, '{"error": "ListError: HTTP 503"}');
      await expect(platforms.runHelper(['list', 'https://rumble.com/c/x', '5'])).rejects.toMatchObject({
        code: 'YT_DLP_ERROR',
        message: 'ListError: HTTP 503',
      });
    });

    test('a crash without JSON reports the end of stderr', async () => {
      const err = Object.assign(new Error('Command failed'), { code: 1 });
      helperAnswers(err, '', 'Traceback...\nModuleNotFoundError: yt_dlp');
      await expect(platforms.runHelper(['channel', 'https://kick.com/x'])).rejects.toMatchObject({
        code: 'YT_DLP_ERROR',
        message: expect.stringContaining('ModuleNotFoundError: yt_dlp'),
      });
    });

    test('a killed helper is YT_DLP_TIMEOUT', async () => {
      const err = Object.assign(new Error('killed'), { killed: true, signal: 'SIGTERM' });
      helperAnswers(err, '');
      await expect(platforms.runHelper(['channel', 'https://kick.com/x'], { timeoutMs: 5 }))
        .rejects.toMatchObject({ code: 'YT_DLP_TIMEOUT' });
    });

    test('an error document with exit 0 is still an error', async () => {
      helperAnswers(null, '{"error": "Could not read a video from x"}');
      await expect(platforms.runHelper(['video', 'x'])).rejects.toMatchObject({ code: 'CHANNEL_NOT_FOUND' });
    });
  });

  describe('toChannelVideo', () => {
    test('maps a helper video to a channel video row with its real link', () => {
      const row = platforms.toChannelVideo({
        video_id: 'v7ab4m0',
        title: 'A clip',
        url: 'https://rumble.com/v7chsm8-a-clip.html',
        duration: 30,
        upload_date: '2026-11-29',
        published_at: '2026-11-29T20:08:12',
        thumbnail_url: 'https://1a-1791.com/thumb.jpg',
        live_status: 'not_live',
        availability: 'public',
      }, null);
      expect(row).toMatchObject({
        youtube_id: 'v7ab4m0',
        title: 'A clip',
        duration: 30,
        publishedAt: '2026-11-29T20:08:12.000Z',
        thumbnail: 'https://1a-1791.com/thumb.jpg',
        video_url: 'https://rumble.com/v7chsm8-a-clip.html',
        live_status: 'not_live',
        availability: 'public',
      });
    });

    test('carries the view count the helper listed', () => {
      const listed = { video_id: 'v1', title: 'A', url: 'https://rumble.com/v1.html', view_count: 4200 };
      expect(platforms.toChannelVideo(listed, null).view_count).toBe(4200);
      expect(platforms.toChannelVideo({ ...listed, view_count: undefined }, null)).not.toHaveProperty('view_count');
    });

    test('a date without a time uses upload_date', () => {
      const row = platforms.toChannelVideo({ video_id: 'a', url: 'u', upload_date: '2026-11-29' }, null);
      expect(row.publishedAt).toBe('2026-11-29T00:00:00.000Z');
    });

    test('a timestamp with an offset is read as given', () => {
      const row = platforms.toChannelVideo({ video_id: 'a', url: 'u', published_at: '2026-11-29T20:08:12+02:00' }, null);
      expect(row.publishedAt).toBe('2026-11-29T18:08:12.000Z');
    });

    test('no thumbnail stays empty instead of a YouTube image link', () => {
      const row = platforms.toChannelVideo({ video_id: 'v2944495782', url: 'https://www.twitch.tv/videos/2944495782' }, null);
      expect(row.thumbnail).toBeNull();
      expect(row.publishedAt).toBeNull();
    });
  });

  describe('listVideos', () => {
    test('asks the helper for the channel link and limit, skips rows without id or link', async () => {
      helperAnswers(null, JSON.stringify({
        channel: { channel_id: '37402112' },
        videos: [
          { video_id: 'v1', url: 'https://www.twitch.tv/videos/1', title: 'One' },
          { video_id: '', url: 'https://www.twitch.tv/videos/2' },
          { video_id: 'v3' },
          null,
        ],
      }));
      const result = await platforms.listVideos({ url: 'https://www.twitch.tv/shroud', default_rating: null }, 7);
      expect(childProcess.execFile.mock.calls[0][1].slice(1)).toEqual(['list', 'https://www.twitch.tv/shroud', '7']);
      expect(result.currentChannelUrl).toBeNull();
      expect(result.videos).toHaveLength(1);
      expect(result.videos[0]).toMatchObject({ youtube_id: 'v1', video_url: 'https://www.twitch.tv/videos/1' });
    });
  });

  describe('listClips', () => {
    test('asks the helper for clips and maps them like listVideos', async () => {
      helperAnswers(null, JSON.stringify({
        channel: {},
        videos: [
          { video_id: '1234', url: 'https://www.twitch.tv/shroud/clip/Slug', title: 'Clip', thumbnail_url: 'https://t/c.jpg' },
          { video_id: '', url: 'https://www.twitch.tv/shroud/clip/Other' },
        ],
      }));
      const result = await platforms.listClips({ url: 'https://www.twitch.tv/shroud', default_rating: 'PG' }, 20);
      expect(childProcess.execFile.mock.calls[0][1].slice(1)).toEqual(['clips', 'https://www.twitch.tv/shroud', '20']);
      expect(result.currentChannelUrl).toBeNull();
      expect(result.videos).toEqual([platforms.toChannelVideo(
        { video_id: '1234', url: 'https://www.twitch.tv/shroud/clip/Slug', title: 'Clip', thumbnail_url: 'https://t/c.jpg' }, 'PG')]);
    });
  });

  describe('platformTabs', () => {
    test.each([
      [{ platform: 'twitch', include_clips: true }, ['videos', 'clips']],
      [{ platform: 'twitch', include_clips: false }, ['videos']],
      [{ platform: 'kick', include_clips: true }, ['videos', 'clips']],
      [{ platform: 'rumble', include_clips: true }, ['videos']],
      [{ platform: 'youtube', include_clips: true }, ['videos']],
    ])('%o has %o', (channel, tabs) => {
      expect(platforms.platformTabs(channel)).toEqual(tabs);
    });
  });
});
