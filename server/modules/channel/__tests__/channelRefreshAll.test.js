/* eslint-env jest */
jest.mock('../../../logger');
// tabCountSources (the throttle check) loads these; mocked so nothing stays open
jest.mock('../../configModule', () => ({ getConfig: jest.fn(() => ({})), on: jest.fn() }));
jest.mock('../../../db', () => ({}));
jest.mock('../../youtubeApi', () => ({}));
jest.mock('../../ytDlpRunner', () => ({ run: jest.fn() }));
jest.mock('../../download/ytdlpCommandBuilder', () => ({}));
jest.mock('../../../models/channel', () => ({ findAll: jest.fn() }));
jest.mock('../../../models/channelvideo', () => ({ max: jest.fn() }));
jest.mock('../../platforms', () => ({}));
jest.mock('../tabState', () => ({}));
jest.mock('../channelVideoFetcher', () => ({}));

const ChannelVideo = require('../../../models/channelvideo');
const { ChannelRefreshAll } = require('../channelRefreshAll');

const makeDeps = (overrides = {}) => ({
  listChannels: jest.fn().mockResolvedValue([]),
  tabsFor: jest.fn(() => ['videos']),
  newestVideoDate: jest.fn().mockResolvedValue(null),
  refreshTab: jest.fn().mockResolvedValue({ skipped: false, newVideos: 1 }),
  sleep: jest.fn().mockResolvedValue(),
  ...overrides,
});
const channels = (n) => Array.from({ length: n }, (_, i) => ({ channel_id: `UC${i}`, title: `c${i}` }));
const tick = () => new Promise((x) => setImmediate(x));
const finished = async (r) => { while (r.isRunning()) await tick(); };

describe('ChannelRefreshAll', () => {
  test('is idle before any run', () => {
    expect(new ChannelRefreshAll(makeDeps()).getStatus()).toEqual({ status: 'idle' });
  });

  test('refreshes every tab of every channel and totals new videos', async () => {
    const deps = makeDeps({ listChannels: jest.fn().mockResolvedValue(channels(5)), tabsFor: jest.fn(() => ['videos', 'shorts']) });
    const r = new ChannelRefreshAll(deps, { gapMs: 0 });
    const { started } = await r.start();
    expect(started).toBe(true);
    await finished(r);
    expect(deps.refreshTab).toHaveBeenCalledTimes(10);
    expect(r.getStatus()).toMatchObject({ status: 'complete', total: 5, done: 5, failed: 0, newVideos: 10, remaining: 0 });
  });

  test('never runs more than the concurrency limit at once', async () => {
    let active = 0;
    let peak = 0;
    const deps = makeDeps({
      listChannels: jest.fn().mockResolvedValue(channels(8)),
      refreshTab: jest.fn(async () => {
        active += 1; peak = Math.max(peak, active);
        await tick();
        active -= 1;
        return { skipped: false, newVideos: 0 };
      }),
    });
    const r = new ChannelRefreshAll(deps, { concurrency: 2, gapMs: 0 });
    await r.start();
    await finished(r);
    expect(peak).toBe(2);
  });

  test('counts failed channels and keeps going', async () => {
    const deps = makeDeps({
      listChannels: jest.fn().mockResolvedValue(channels(3)),
      refreshTab: jest.fn(async (c) => { if (c.channel_id === 'UC1') throw new Error('boom'); return { skipped: false, newVideos: 0 }; }),
    });
    const r = new ChannelRefreshAll(deps, { gapMs: 0 });
    await r.start();
    await finished(r);
    expect(r.getStatus()).toMatchObject({ status: 'complete', done: 3, failed: 1, throttled: false });
  });

  test('stops the whole run when YouTube throttles a listing, without trying the channel\'s next tab', async () => {
    const botCheck = Object.assign(new Error('Sign in to confirm you are not a bot'), { code: 'COOKIES_REQUIRED' });
    const deps = makeDeps({
      listChannels: jest.fn().mockResolvedValue(channels(10)),
      tabsFor: jest.fn(() => ['videos', 'shorts']),
      refreshTab: jest.fn(async (c) => { if (c.channel_id === 'UC1') throw botCheck; return { skipped: false, newVideos: 0 }; }),
    });
    const r = new ChannelRefreshAll(deps, { concurrency: 1, gapMs: 0 });
    await r.start();
    await finished(r);
    expect(deps.refreshTab).toHaveBeenCalledTimes(3);
    expect(r.getStatus()).toMatchObject({ status: 'cancelled', throttled: true, done: 2, failed: 1, total: 10, remaining: 0 });
  });

  test('a rate limit answer stops the run too', async () => {
    const deps = makeDeps({
      listChannels: jest.fn().mockResolvedValue(channels(4)),
      refreshTab: jest.fn().mockRejectedValue(new Error('HTTP Error 429: Too Many Requests')),
    });
    const r = new ChannelRefreshAll(deps, { concurrency: 1, gapMs: 0 });
    await r.start();
    await finished(r);
    expect(deps.refreshTab).toHaveBeenCalledTimes(1);
    expect(r.getStatus()).toMatchObject({ status: 'cancelled', throttled: true, done: 1 });
  });

  test('a second start while running is refused', async () => {
    const deps = makeDeps({ listChannels: jest.fn().mockResolvedValue(channels(2)) });
    const r = new ChannelRefreshAll(deps, { gapMs: 0 });
    await r.start();
    expect((await r.start()).started).toBe(false);
    await finished(r);
  });

  test('cancel drops the queued channels', async () => {
    let release;
    const gate = new Promise((x) => { release = x; });
    const deps = makeDeps({
      listChannels: jest.fn().mockResolvedValue(channels(6)),
      refreshTab: jest.fn(async () => { await gate; return { skipped: false, newVideos: 0 }; }),
    });
    const r = new ChannelRefreshAll(deps, { concurrency: 2, gapMs: 0 });
    await r.start();
    await tick();
    expect(r.cancel()).toBe(true);
    release();
    await finished(r);
    expect(r.getStatus()).toMatchObject({ status: 'cancelled', done: 2, total: 6 });
    expect(r.cancel()).toBe(false);
  });

  test('finds a tab\'s newest stored date with one query', async () => {
    const newest = '2026-12-01T00:00:00.000Z';
    ChannelVideo.max.mockResolvedValue(newest);
    const r = new ChannelRefreshAll();
    await expect(r._d().newestVideoDate('UC1', 'shorts')).resolves.toBe(newest);
    expect(ChannelVideo.max).toHaveBeenCalledWith('publishedAt', { where: { channel_id: 'UC1', media_type: 'short' } });
  });
});
