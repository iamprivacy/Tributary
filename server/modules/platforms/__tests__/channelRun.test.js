/* eslint-env jest */
// The channel run's choice for other platforms' channels, with the tables
// held in memory and the listing refresh stubbed.

jest.mock('../../../logger');
jest.mock('../../channel/channelVideoFetcher', () => ({ fetchAndSaveVideosViaYtDlp: jest.fn() }));
jest.mock('../../goneVideoArchive', () => ({ heldIds: jest.fn(async () => new Set()) }));
jest.mock('../../titleFilterRegex', () => ({
  matchTitles: jest.fn(async (pattern, titles) => titles.map((title) => new RegExp(pattern).test(title))),
}));

jest.mock('../../../models/channel', () => {
  const rows = [];
  return {
    rows,
    findOne: jest.fn(async ({ where }) => rows.find((row) => row.channel_id === where.channel_id) || null),
    findAll: jest.fn(async ({ where }) => rows.filter((row) => row.enabled === where.enabled)),
  };
});

jest.mock('../../../models/channelvideo', () => {
  const rows = [];
  return {
    rows,
    // ORDER BY publishedAt DESC LIMIT n, as MariaDB would
    findAll: jest.fn(async ({ where, limit }) => rows
      .filter((row) => row.channel_id === where.channel_id && row.media_type === where.media_type)
      .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
      .slice(0, limit)),
  };
});

jest.mock('../../../models/video', () => {
  const rows = [];
  return {
    rows,
    findAll: jest.fn(async ({ where }) => rows.filter((row) => where.youtubeId.includes(row.youtubeId))),
  };
});

const Channel = require('../../../models/channel');
const ChannelVideo = require('../../../models/channelvideo');
const Video = require('../../../models/video');
const channelVideoFetcher = require('../../channel/channelVideoFetcher');
const goneVideoArchive = require('../../goneVideoArchive');
const videoActivity = require('../../download/videoActivity');
const platforms = require('../index');
const channelRun = require('../channelRun');

const CHANNEL = 'rumble-Some';

function listed(id, day, extra = {}) {
  return {
    youtube_id: id,
    channel_id: CHANNEL,
    media_type: 'video',
    title: `Video ${id}`,
    duration: 120,
    live_status: 'not_live',
    ignored: false,
    youtube_removed: false,
    publishedAt: `2026-11-${String(day).padStart(2, '0')}T12:00:00Z`,
    video_url: `https://rumble.com/${id}-video.html`,
    expires_at: null,
    ...extra,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  Channel.rows.length = 0;
  ChannelVideo.rows.length = 0;
  Video.rows.length = 0;
  Channel.rows.push({
    channel_id: CHANNEL, platform: 'rumble', enabled: true, url: 'https://rumble.com/c/Some',
    auto_download_enabled_tabs: 'video', min_duration: null, max_duration: null, title_filter_regex: null,
  });
  // v1 is the newest, v6 the oldest
  for (let n = 1; n <= 6; n++) ChannelVideo.rows.push(listed(`v${n}`, 20 - n));
});

describe('selectRunVideos', () => {
  it('takes the newest N, then drops downloaded ones, and never steps back on a later run', async () => {
    Video.rows.push({ youtubeId: 'v1' });

    const first = await channelRun.selectRunVideos({ channel_id: CHANNEL }, 3);
    expect(first.map((row) => row.youtube_id)).toEqual(['v2', 'v3']);
    expect(channelVideoFetcher.fetchAndSaveVideosViaYtDlp).toHaveBeenCalledWith(Channel.rows[0], CHANNEL, 'videos');

    Video.rows.push({ youtubeId: 'v2' }, { youtubeId: 'v3' });
    const second = await channelRun.selectRunVideos({ channel_id: CHANNEL }, 3);
    expect(second).toEqual([]);
  });

  it('picks up a newly listed video on the next run, and only that one', async () => {
    Video.rows.push({ youtubeId: 'v1' }, { youtubeId: 'v2' }, { youtubeId: 'v3' });
    channelVideoFetcher.fetchAndSaveVideosViaYtDlp.mockImplementationOnce(async () => {
      ChannelVideo.rows.push(listed('v0', 25));
    });

    const rows = await channelRun.selectRunVideos({ channel_id: CHANNEL }, 3);
    expect(rows.map((row) => row.youtube_id)).toEqual(['v0']);
  });

  it('drops ignored, removed, live, archived and in-progress videos inside the window', async () => {
    const [v1, v2, v3] = ChannelVideo.rows;
    v1.ignored = true;
    v2.youtube_removed = true;
    v3.live_status = 'is_upcoming';
    goneVideoArchive.heldIds.mockResolvedValueOnce(new Set(['v4']));
    jest.spyOn(videoActivity, 'isActive').mockImplementation((id) => id === 'v5');

    const rows = await channelRun.selectRunVideos({ channel_id: CHANNEL }, 6);
    expect(rows.map((row) => row.youtube_id)).toEqual(['v6']);
    videoActivity.isActive.mockRestore();
  });

  it('picks a deleted video again unless its archive line is held', async () => {
    Video.rows.push({ youtubeId: 'v1', removed: true }, { youtubeId: 'v2', removed: true }, { youtubeId: 'v3' });
    goneVideoArchive.heldIds.mockResolvedValueOnce(new Set(['v2']));

    const rows = await channelRun.selectRunVideos({ channel_id: CHANNEL }, 3);
    expect(rows.map((row) => row.youtube_id)).toEqual(['v1']);
    expect(goneVideoArchive.heldIds).toHaveBeenCalledWith(['v1', 'v2']);
  });

  it('keeps downloaded videos when the run allows downloading again', async () => {
    Video.rows.push({ youtubeId: 'v1' });
    const rows = await channelRun.selectRunVideos({ channel_id: CHANNEL }, 2, { allowRedownload: true });
    expect(rows.map((row) => row.youtube_id)).toEqual(['v1', 'v2']);
  });

  it('applies the channel filters the way the run\'s yt-dlp filter does', async () => {
    Object.assign(Channel.rows[0], { min_duration: 60, max_duration: 600, title_filter_regex: 'keep' });
    const [v1, v2, v3, v4] = ChannelVideo.rows;
    v1.duration = 30; // too short
    v2.duration = 659; // inside max's final minute
    v2.title = 'keep this';
    v3.duration = null; // unknown: left to yt-dlp
    v3.title = 'keep that';
    v4.title = 'drop';

    const rows = await channelRun.selectRunVideos({ channel_id: CHANNEL }, 4);
    expect(rows.map((row) => row.youtube_id)).toEqual(['v2', 'v3']);
  });

  it('chooses from the stored listing when the refresh fails', async () => {
    channelVideoFetcher.fetchAndSaveVideosViaYtDlp.mockRejectedValueOnce(new Error('helper failed'));
    const rows = await channelRun.selectRunVideos({ channel_id: CHANNEL }, 1);
    expect(rows.map((row) => row.youtube_id)).toEqual(['v1']);
  });

  it('puts videos the platform will delete first, soonest first', async () => {
    ChannelVideo.rows[2].expires_at = new Date('2026-12-20T00:00:00Z');
    ChannelVideo.rows[1].expires_at = new Date('2026-12-10T00:00:00Z');
    const rows = await channelRun.selectRunVideos({ channel_id: CHANNEL }, 4);
    expect(rows.map((row) => row.youtube_id)).toEqual(['v2', 'v3', 'v1', 'v4']);
  });
});

describe('runLinks', () => {
  it('gives the chosen videos\' own links, for channels with the videos tab on', async () => {
    Channel.rows.push({ channel_id: 'rumble-Off', platform: 'rumble', enabled: true, auto_download_enabled_tabs: '' });
    const links = await channelRun.runLinks([Channel.rows[0], Channel.rows[1]], 2);
    expect(links).toEqual(['https://rumble.com/v1-video.html', 'https://rumble.com/v2-video.html']);
    expect(channelVideoFetcher.fetchAndSaveVideosViaYtDlp).toHaveBeenCalledTimes(1);
  });
});

describe('runLinks with clips (Tributary)', () => {
  const TWITCH = 'twitch-42';
  const twitchRow = (id, day, mediaType, url) => listed(id, day, { channel_id: TWITCH, media_type: mediaType, video_url: url });

  function addTwitch(tabs, includeClips = true) {
    Channel.rows.push({
      channel_id: TWITCH, platform: 'twitch', enabled: true, include_clips: includeClips, url: 'https://www.twitch.tv/x',
      auto_download_enabled_tabs: tabs, min_duration: null, max_duration: null, title_filter_regex: null,
    });
    ChannelVideo.rows.push(
      twitchRow('v100', 10, 'video', 'https://www.twitch.tv/videos/100'),
      twitchRow('200', 11, 'clip', 'https://www.twitch.tv/x/clip/Slug'),
    );
    return Channel.rows[Channel.rows.length - 1];
  }

  it('lists both tabs and hands both links when video and clip are on', async () => {
    const channel = addTwitch('video,clip');
    const links = await channelRun.runLinks([channel], 3);
    expect(links).toEqual(['https://www.twitch.tv/videos/100', 'https://www.twitch.tv/x/clip/Slug']);
    expect(channelVideoFetcher.fetchAndSaveVideosViaYtDlp.mock.calls.map((call) => call[2])).toEqual(['videos', 'clips']);
  });

  it('never lists clips with only video on, nor with include_clips off', async () => {
    const channel = addTwitch('video');
    expect(await channelRun.runLinks([channel], 3)).toEqual(['https://www.twitch.tv/videos/100']);
    channel.auto_download_enabled_tabs = 'video,clip';
    channel.include_clips = false;
    expect(await channelRun.runLinks([channel], 3)).toEqual(['https://www.twitch.tv/videos/100']);
    expect(channelVideoFetcher.fetchAndSaveVideosViaYtDlp.mock.calls.map((call) => call[2])).toEqual(['videos', 'videos']);
  });

  it('counts a channel with only clips on as a run channel', async () => {
    Channel.rows[0].auto_download_enabled_tabs = '';
    addTwitch('clip');
    expect(await channelRun.hasRunChannels()).toBe(true);
  });
});

describe('splitGroupsByPlatform', () => {
  it('returns a YouTube-only group as the same object', () => {
    const group = { quality: '1080', subFolder: null, channels: [{ channel_id: 'UC1', platform: 'youtube' }] };
    const result = channelRun.splitGroupsByPlatform([group]);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe(group);
  });

  it('gives each other platform a group of its own with the same settings', () => {
    const yt = { channel_id: 'UC1', platform: 'youtube' };
    const rumble = { channel_id: 'rumble-a', platform: 'rumble' };
    const kick = { channel_id: 'kick-1', platform: 'kick' };
    const group = { quality: '720', subFolder: 'x', channels: [rumble, yt, kick] };
    expect(channelRun.splitGroupsByPlatform([group])).toEqual([
      { quality: '720', subFolder: 'x', channels: [yt] },
      { quality: '720', subFolder: 'x', channels: [rumble], platform: 'rumble' },
      { quality: '720', subFolder: 'x', channels: [kick], platform: 'kick' },
    ]);
  });
});

describe('hasRunChannels', () => {
  it('is true only for an enabled other-platform channel with the videos tab on', async () => {
    expect(await channelRun.hasRunChannels()).toBe(true);
    Channel.rows[0].auto_download_enabled_tabs = '';
    expect(await channelRun.hasRunChannels()).toBe(false);
  });
});

describe('expiry from the helper listing', () => {
  it('is stored on the listed row as a date, and absent when the platform keeps the video', () => {
    const vod = platforms.toChannelVideo({
      video_id: 'v2944495782', url: 'https://www.twitch.tv/videos/2944495782', title: 'VOD',
      published_at: '2026-11-29T20:00:00', expires_at: '2026-12-13T20:00:00',
    }, null);
    expect(vod.expires_at).toEqual(new Date('2026-12-13T20:00:00Z'));
    const clip = platforms.toChannelVideo({ video_id: 'c1', url: 'https://rumble.com/c1.html', title: 'Clip' }, null);
    expect(clip.expires_at).toBeNull();
  });
});
