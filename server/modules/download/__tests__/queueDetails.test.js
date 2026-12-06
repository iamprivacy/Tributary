/* eslint-env jest */

jest.mock('../../../logger');
jest.mock('../../messageEmitter', () => ({ emitMessage: jest.fn() }));
jest.mock('../../../models/video', () => ({ findAll: jest.fn() }));
jest.mock('../../../models/channel', () => ({ findAll: jest.fn() }));
jest.mock('../../../models/channelvideo', () => ({ findAll: jest.fn() }));
jest.mock('../../videoOembedEnricher', () => ({ enrichByIds: jest.fn() }));

const { Op } = require('sequelize');
const Video = require('../../../models/video');
const Channel = require('../../../models/channel');
const ChannelVideo = require('../../../models/channelvideo');
const jobRegistry = require('../../job/jobRegistry');
const videoActivity = require('../videoActivity');
const videoOembedEnricher = require('../../videoOembedEnricher');
const { build, MAX_VIDEOS_PER_JOB, lookedUp } = require('../queueDetails');

const A = 'aaaaaaaaaaa';
const B = 'bbbbbbbbbbb';
const C = 'ccccccccccc';
const yt = (id) => `https://www.youtube.com/watch?v=${id}`;
const RUMBLE = 'https://rumble.com/v4abc-some-video.html';
const STARTED = Date.parse('2026-12-02T10:00:00Z');

let found;
let downloaded;
beforeEach(() => {
  jest.clearAllMocks();
  videoActivity.entries.clear();
  lookedUp.clear();
  videoOembedEnricher.enrichByIds.mockResolvedValue({});
  found = [];
  downloaded = [];
  Video.findAll.mockImplementation(async ({ where }) => (where.last_downloaded_at ? found : downloaded));
  ChannelVideo.findAll.mockResolvedValue([
    { youtube_id: A, channel_id: 'UC1', title: 'Video A', thumbnail: 'https://img/a.jpg', duration: 61 },
    { youtube_id: B, channel_id: 'UC1', title: 'Video B', thumbnail: null, duration: 62 },
    { youtube_id: 'v4abc', channel_id: 'rumble-9', title: 'Rumble video', thumbnail: 'https://rumble/t.jpg', video_url: RUMBLE },
  ]);
  Channel.findAll.mockResolvedValue([
    { channel_id: 'UC1', uploader: 'Channel One' },
    { channel_id: 'UC2', title: 'Channel Two' },
    { channel_id: 'rumble-9', uploader: 'Rumble Channel', platform: 'rumble' },
  ]);
});

describe('queueDetails.build', () => {
  test('lists a running link job before queued ones, with each video state', async () => {
    jobRegistry.replaceAll({
      later: { jobType: 'Manually Added Urls', status: 'Pending', data: { urls: [yt(C)] } },
      old: { jobType: 'Manually Added Urls', status: 'Complete', data: { urls: [yt(C)] } },
      now: { jobType: 'Manually Added Urls', status: 'In Progress', timeInitiated: STARTED, data: { urls: [yt(A), yt(B), yt(C), RUMBLE] } },
    });
    videoActivity.claim('now', [yt(B), yt(C)]);
    videoActivity.start('now', B);
    downloaded = [{ youtubeId: A, channel_id: 'UC1', filePath: '/x.mp4', last_downloaded_at: new Date(STARTED + 1000) }];

    const { jobs } = await build({ jobId: 'now', youtubeId: B });

    expect(jobs.map((job) => job.jobId)).toEqual(['now', 'later']);
    const [now, later] = jobs;
    expect(now.total).toBe(4);
    expect(now.videos.map((video) => video.state)).toEqual(['done', 'downloading', 'queued', 'queued']);
    expect(now.videos[0]).toMatchObject({ id: A, title: 'Video A', channelName: 'Channel One', thumbnail: `/images/videothumb-${A}.jpg` });
    expect(now.videos[1]).toMatchObject({ id: B, thumbnail: `https://i.ytimg.com/vi/${B}/mqdefault.jpg`, duration: 62 });
    expect(now.videos[2]).toMatchObject({ id: C, title: null, channelName: null });
    expect(now.videos[3]).toMatchObject({ id: 'v4abc', platform: 'rumble', channelName: 'Rumble Channel', thumbnail: 'https://rumble/t.jpg' });
    expect(later.videos[0].state).toBe('queued');
  });

  test('marks a video that left the queue without a new file as skipped', async () => {
    jobRegistry.replaceAll({ now: { jobType: 'Manually Added Urls', status: 'In Progress', timeInitiated: STARTED, data: { urls: [yt(A)] } } });
    downloaded = [{ youtubeId: A, last_downloaded_at: new Date(STARTED - 60000) }];
    const { jobs } = await build();
    expect(jobs[0].videos[0].state).toBe('skipped');
  });

  test('a channel check lists its channels and the videos found so far', async () => {
    jobRegistry.replaceAll({
      check: {
        jobType: 'Channel Downloads - 1 group(s)', status: 'In Progress', timeInitiated: STARTED,
        data: { groups: [{ channels: [{ channel_id: 'UC1' }, { channel_id: 'UC2' }, { channel_id: 'UC3', title: 'Three' }] }] },
      },
    });
    found = [{ youtubeId: A, channel_id: 'UC1', filePath: '/a.mp4', last_downloaded_at: new Date(STARTED + 1) }];
    downloaded = found;

    const { jobs } = await build({ jobId: 'check', youtubeId: B, channelName: 'Channel Two' });

    expect(jobs[0].channels).toEqual([
      { channelId: 'UC1', name: 'Channel One', platform: 'youtube', state: 'checked' },
      { channelId: 'UC2', name: 'Channel Two', platform: 'youtube', state: 'checking' },
      { channelId: 'UC3', name: 'Three', platform: 'youtube', state: 'waiting' },
    ]);
    expect(jobs[0].videos.map((video) => [video.id, video.state])).toEqual([[A, 'done'], [B, 'downloading']]);
  });

  test('a channel check that found many videos lists the newest, oldest of them first', async () => {
    jobRegistry.replaceAll({
      check: { jobType: 'Channel Downloads - 1 group(s)', status: 'In Progress', timeInitiated: STARTED, data: { groups: [] } },
    });
    found = Array.from({ length: 70 }, (_, i) => ({ youtubeId: String(i).padStart(11, 'f'), last_downloaded_at: new Date(STARTED + i) }));
    Video.findAll.mockImplementation(async ({ where, order, limit }) => {
      if (!where.last_downloaded_at) return downloaded;
      const sorted = [...found].sort((a, b) => a.last_downloaded_at - b.last_downloaded_at);
      return (order[0][1] === 'DESC' ? sorted.reverse() : sorted).slice(0, limit);
    });

    const { jobs } = await build();

    expect(jobs[0].videos.map((video) => video.id)).toEqual(found.slice(10).map((video) => video.youtubeId));
  });

  test('caps the videos of a big job but keeps the full count', async () => {
    const urls = Array.from({ length: MAX_VIDEOS_PER_JOB + 50 }, (_, i) => yt(String(i).padStart(11, 'x')));
    jobRegistry.replaceAll({ big: { jobType: 'Manually Added Urls', status: 'Pending', data: { urls } } });
    const { jobs } = await build();
    expect(jobs[0].total).toBe(MAX_VIDEOS_PER_JOB + 50);
    expect(jobs[0].videos).toHaveLength(MAX_VIDEOS_PER_JOB);
    expect(jobs[0].offset).toBe(0);
  });

  test('a running big job shows its links from just before the one downloading', async () => {
    const id = (i) => String(i).padStart(11, 'x');
    const urls = Array.from({ length: 250 }, (_, i) => yt(id(i)));
    jobRegistry.replaceAll({ big: { jobType: 'Manually Added Urls', status: 'In Progress', timeInitiated: STARTED, data: { urls } } });
    videoActivity.claim('big', urls.slice(220));
    videoActivity.start('big', id(220));

    const { jobs } = await build();

    expect(jobs[0]).toMatchObject({ total: 250, offset: 215 });
    expect(jobs[0].videos).toHaveLength(35);
    expect(jobs[0].videos[5]).toMatchObject({ id: id(220), state: 'downloading' });
    const asked = ChannelVideo.findAll.mock.calls[0][0].where[Op.or][0].youtube_id;
    expect(asked).toContain(id(249));
    expect(asked).not.toContain(id(0));

    // Between two videos: from the next one it holds
    videoActivity.finish('big', id(220));
    expect((await build()).jobs[0].offset).toBe(216);
    // A job resumed after a restart holds nothing: from the one yt-dlp is on
    videoActivity.entries.clear();
    expect((await build({ jobId: 'big', youtubeId: id(230) })).jobs[0].offset).toBe(225);
    // All passed while the job wraps up: its end
    expect((await build()).jobs[0].offset).toBe(244);
  });

  test('a running job small enough to list shows all its links', async () => {
    const id = (i) => String(i).padStart(11, 'x');
    const urls = Array.from({ length: 30 }, (_, i) => yt(id(i)));
    jobRegistry.replaceAll({ small: { jobType: 'Manually Added Urls', status: 'In Progress', timeInitiated: STARTED, data: { urls } } });
    videoActivity.claim('small', urls.slice(20));
    videoActivity.start('small', id(20));

    const { jobs } = await build();

    expect(jobs[0].offset).toBe(0);
    expect(jobs[0].videos).toHaveLength(30);
  });

  test('looks up unknown YouTube titles once, in the background, for the next read', async () => {
    jobRegistry.replaceAll({ q: { jobType: 'Manually Added Urls', status: 'Pending', data: { urls: [yt(C)] } } });
    videoOembedEnricher.enrichByIds.mockResolvedValue({ [C]: { title: 'Video C', channelName: 'Channel C' } });

    expect((await build()).jobs[0].videos[0].title).toBeNull();
    await new Promise(setImmediate);
    expect((await build()).jobs[0].videos[0]).toMatchObject({ title: 'Video C', channelName: 'Channel C' });
    expect(videoOembedEnricher.enrichByIds).toHaveBeenCalledTimes(1);
    expect(videoOembedEnricher.enrichByIds).toHaveBeenCalledWith([C]);
  });

  test('an empty queue reads nothing from the database', async () => {
    jobRegistry.replaceAll({});
    expect(await build()).toEqual({ jobs: [] });
    expect(ChannelVideo.findAll).not.toHaveBeenCalled();
  });
});
