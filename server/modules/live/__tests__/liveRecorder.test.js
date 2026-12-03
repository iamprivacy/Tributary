/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('../../../logger');
jest.mock('../../../models', () => ({ Channel: {}, Video: {} }));
jest.mock('../../platforms', () => ({ runHelper: jest.fn() }));
jest.mock('../recorderProcess', () => ({ record: jest.fn(), stop: jest.fn(), join: jest.fn() }));
jest.mock('../../storageGuard', () => ({
  assertDownloadsAllowed: jest.fn(),
  isPausedError: jest.fn((err) => Boolean(err && err.code === 'DOWNLOADS_PAUSED')),
}));
jest.mock('../../archiveModule', () => ({ addVideoToArchive: jest.fn() }));
jest.mock('../../mediaServers/libraryRefresh', () => ({ refreshAfterDownload: jest.fn(), refreshAfterFile: jest.fn() }));
jest.mock('../../nfoGenerator', () => ({ writeVideoNfoFile: jest.fn() }));
jest.mock('../../messageEmitter', () => ({ emitMessage: jest.fn() }));
jest.mock('../../clips/clipMaker', () => ({ cuttingFromPreview: jest.fn(() => false) }));
jest.mock('../../videoPersistence', () => ({ prepareVideoDataForSave: jest.fn((data) => ({ ...data })) }));
jest.mock('../../configModule', () => ({
  directoryPath: '',
  config: {},
  getConfig() { return this.config; },
  getCookiesPath: () => null,
  getDefaultSubfolder: jest.fn(() => null),
  onConfigChange: jest.fn(),
}));

const { Channel, Video } = require('../../../models');
const { runHelper } = require('../../platforms');
const recorderProcess = require('../recorderProcess');
const storageGuard = require('../../storageGuard');
const archiveModule = require('../../archiveModule');
const configModule = require('../../configModule');
const logger = require('../../../logger');
const MessageEmitter = require('../../messageEmitter');
const clipMaker = require('../../clips/clipMaker');
const { ARCHIVE_PREFIXES } = require('../../platforms/archivePrefixes');
const { LiveRecorder, VOD_ARCHIVE_PREFIX } = require('../liveRecorder');

const settle = async () => {
  for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve));
};

let base;
let channels;
let rows;
let live; // {channel.id: LiveInfo|null}
let parts; // one per record() call: {work, url, quality, finish(result)}
let recorder;

function channel(overrides) {
  return {
    id: 1, channel_id: 'kick-1', platform: 'kick', url: 'https://kick.com/guy', platform_channel_id: '1',
    uploader: 'Kick Guy', folder_name: null, sub_folder: null, enabled: true, record_live: true,
    live_vod: 'skip', video_quality: '480', ...overrides,
  };
}

function makeRow(data) {
  const row = { id: rows.length + 1, ...data };
  row.update = jest.fn(async (changes) => Object.assign(row, changes));
  rows.push(row);
  return row;
}

function matches(item, where) {
  return Object.entries(where).every(([key, value]) => (Array.isArray(value) ? value.includes(item[key]) : item[key] === value));
}

beforeAll(() => {
  base = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'live-'));
  configModule.directoryPath = base;
});

afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

beforeEach(() => {
  jest.clearAllMocks();
  fs.rmSync(path.join(base, '.recordings'), { recursive: true, force: true });
  configModule.config = { preferredResolution: '1080', fileNamingMode: 'plexShow', liveMaxRecordings: 3 };
  channels = [channel()];
  rows = [];
  live = {};
  parts = [];
  Channel.findAll = jest.fn(async ({ where }) => channels.filter((c) => matches(c, where)));
  Channel.findOne = jest.fn(async ({ where }) => channels.find((c) => matches(c, where)) || null);
  Video.findAll = jest.fn(async ({ where }) => (where.origin || where.id ? rows.filter((r) => matches(r, where)) : []));
  Video.findOne = jest.fn(async ({ where }) => rows.find((r) => matches(r, where)) || null);
  Video.findByPk = jest.fn(async (id) => rows.find((r) => r.id === id) || null);
  Video.create = jest.fn(async (data) => makeRow(data));
  Video.update = jest.fn(async (changes, { where }) => rows.filter((r) => matches(r, where)).forEach((r) => Object.assign(r, changes)));
  runHelper.mockImplementation(async (args, { input }) => {
    expect(args).toEqual(['live-status']);
    const answer = { live: {}, errors: {} };
    for (const c of input.channels) answer.live[String(c.id)] = live[c.id] || null;
    return answer;
  });
  recorderProcess.record.mockImplementation((work, url, quality, onProgress, options) => {
    let finish;
    const done = new Promise((resolve) => { finish = resolve; });
    parts.push({ work, url, quality, options, finish });
    return { child: { pid: parts.length }, done };
  });
  recorderProcess.join.mockResolvedValue({ parts: 1, size: 1000, duration: 61.4 });
  storageGuard.assertDownloadsAllowed.mockResolvedValue();
  recorder = new LiveRecorder();
});

const kickLive = (overrides) => ({
  stream_id: 's1', title: 'Title', started_at: '2026-12-01T18:07:00', url: 'https://kick.com/guy', ...overrides,
});
const exitLine = (overrides) => ({ code: 0, exit: { event: 'exit', code: 0, seconds: 90, bytes: 500, stopped: false, tail: [], ...overrides } });
// The part has run long enough not to count as a failed start
const ranLong = (videoId) => { recorder.active.get(videoId).partStarted -= 120 * 1000; };

describe('liveRecorder', () => {
  test('a new stream becomes a recording row with its episode and work folder', async () => {
    live[1] = kickLive();
    await recorder.check();
    expect(Video.create).toHaveBeenCalledTimes(1);
    const row = rows[0];
    expect(row).toMatchObject({
      youtubeId: 'live-s1', youTubeChannelName: 'Kick Guy', youTubeVideoName: 'Title', originalDate: '20261201',
      channel_id: 'kick-1', video_url: 'https://kick.com/guy', origin: 'live', stream_id: 's1', vod_id: null,
      live_state: 'recording', removed: false, media_type: 'video',
      // 18:07 UTC is the 73rd 15-minute slot of the day
      plex_episode: 'S2026E12011807',
    });
    const work = path.join(base, '.recordings', String(row.id));
    expect(fs.existsSync(work)).toBe(true);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ work, url: 'https://kick.com/guy', quality: '480' });
    expect(runHelper.mock.calls[0][1].timeoutMs).toBe(10 * 60 * 1000);

    await recorder.check();
    expect(Video.create).toHaveBeenCalledTimes(1);
    expect(parts).toHaveLength(1);
  });

  test('other platforms with record_live are not asked about', async () => {
    channels.push(channel({ id: 2, channel_id: 'odysee-x', platform: 'odysee' }));
    await recorder.check();
    expect(runHelper.mock.calls[0][1].input.channels.map((c) => c.id)).toEqual([1]);
  });

  test('a YouTube channel is asked about by its UC id, and its stream is saved as the VOD Youtarr would list', async () => {
    const uc = 'UC4QobU6STFB0P71PMvOGN5A';
    channels[0] = channel({
      channel_id: uc, platform: 'youtube', url: `https://www.youtube.com/channel/${uc}`,
      platform_channel_id: null, uploader: 'jawed',
    });
    const watch = 'https://www.youtube.com/watch?v=abcdefghijk';
    live[1] = kickLive({ stream_id: 'abcdefghijk', vod_id: 'abcdefghijk', url: watch, vod_url: watch });
    await recorder.check();
    expect(runHelper.mock.calls[0][1].input.channels).toEqual([
      { id: 1, platform: 'youtube', url: `https://www.youtube.com/channel/${uc}`, channel_id: uc },
    ]);
    expect(rows[0]).toMatchObject({ youtubeId: 'abcdefghijk', channel_id: uc, video_url: watch });
    expect(parts[0].url).toBe(watch);
    recorder.stop(1);
    parts[0].finish(exitLine({ stopped: true }));
    await settle();
    expect(rows[0].live_state).toBe('completed');
    // Youtarr's channel run then skips the broadcast it lists
    expect(archiveModule.addVideoToArchive).toHaveBeenCalledWith('abcdefghijk', 'youtube');
  });

  test('a full set of recordings and a paused storage guard wait, logging once per stream', async () => {
    configModule.config.liveMaxRecordings = 1;
    channels.push(channel({ id: 2, channel_id: 'kick-2', uploader: 'Other' }));
    live[1] = kickLive();
    live[2] = kickLive({ stream_id: 's2' });
    await recorder.check();
    await recorder.check();
    expect(Video.create).toHaveBeenCalledTimes(1);
    const waits = () => logger.info.mock.calls.filter((call) => call[1] === 'Not recording a live stream yet');
    expect(waits()).toHaveLength(1);
    expect(waits()[0][0]).toMatchObject({ streamId: 's2', reason: 'every recording slot is in use' });

    configModule.config.liveMaxRecordings = 3;
    rows.length = 0;
    recorder = new LiveRecorder();
    logger.info.mockClear();
    Video.create.mockClear();
    storageGuard.assertDownloadsAllowed.mockRejectedValue(Object.assign(new Error('paused'), { code: 'DOWNLOADS_PAUSED' }));
    await recorder.check();
    await recorder.check();
    expect(Video.create).not.toHaveBeenCalled();
    expect(waits()).toHaveLength(2);
    expect(waits().map((call) => call[0].reason)).toEqual(['downloads are paused for storage', 'downloads are paused for storage']);
  });

  test('a Kick VOD id learned during the stream goes onto the row', async () => {
    live[1] = kickLive();
    await recorder.check();
    live[1] = kickLive({ vod_id: 'uuid-1', vod_url: 'https://kick.com/guy/videos/uuid-1' });
    await recorder.check();
    expect(rows[0]).toMatchObject({ youtubeId: 'uuid-1', vod_id: 'uuid-1', video_url: 'https://kick.com/guy/videos/uuid-1' });
  });

  test('with live_vod keep the VOD id never becomes the row id', async () => {
    channels[0].live_vod = 'keep';
    live[1] = kickLive();
    await recorder.check();
    live[1] = kickLive({ vod_id: 'uuid-1' });
    await recorder.check();
    expect(rows[0]).toMatchObject({ youtubeId: 'live-s1', vod_id: 'uuid-1' });
  });

  test('a part that ends while the stream is live is followed by the next part', async () => {
    live[1] = kickLive();
    await recorder.check();
    ranLong(1);
    parts[0].finish(exitLine());
    await settle();
    expect(parts).toHaveLength(2);
    expect(parts[1].work).toBe(parts[0].work);
    expect(recorderProcess.join).not.toHaveBeenCalled();

    // A recorder that died without an exit line goes through the same check
    ranLong(1);
    parts[1].finish({ code: null, exit: null });
    await settle();
    expect(parts).toHaveLength(3);
  });

  test('a part that ends with the channel looking not live waits for the next check, which resumes or saves it', async () => {
    live[1] = kickLive();
    await recorder.check();
    ranLong(1);
    // A page that loads without its live item reads as not live
    live[1] = null;
    parts[0].finish(exitLine());
    await settle();
    expect(recorderProcess.join).not.toHaveBeenCalled();
    expect(recorder.active.has(1)).toBe(false);
    expect(rows[0].live_state).toBe('recording');

    // Live again: the next check carries on with the same row
    live[1] = kickLive();
    await recorder.check();
    expect(parts).toHaveLength(2);

    // Really over: the next check saves it
    ranLong(1);
    live[1] = null;
    parts[1].finish(exitLine());
    await settle();
    await recorder.check();
    await settle();
    expect(rows[0].live_state).toBe('completed');
  });

  test('three quick exits in a row give up until the next check', async () => {
    live[1] = kickLive();
    await recorder.check();
    for (let i = 0; i < 3; i++) {
      parts[i].finish(exitLine({ code: 1, seconds: 2, tail: ['error: No playable streams'] }));
      await settle();
    }
    expect(parts).toHaveLength(3);
    expect(recorder.active.has(1)).toBe(false);
    expect(rows[0].live_state).toBe('recording');
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ tail: ['error: No playable streams'] }), expect.any(String));

    // The next check resumes it
    await recorder.check();
    expect(parts).toHaveLength(4);
  });

  test('a stopped recording is saved as an episode in its Season folder', async () => {
    live[1] = kickLive();
    await recorder.check();
    expect(recorder.stop(1)).toBe(true);
    expect(recorderProcess.stop).toHaveBeenCalledWith({ pid: 1 });
    parts[0].finish(exitLine({ stopped: true }));
    await settle();
    const target = path.join(base, 'Kick Guy', 'Season 2026', 'Kick Guy - S2026E12011807 - Title [live-s1].mp4');
    expect(recorderProcess.join).toHaveBeenCalledWith(path.join(base, '.recordings', '1'), target,
      { metadata: { title: 'Title', show: 'Kick Guy', date: '2026-12-01' } });
    expect(rows[0]).toMatchObject({ live_state: 'completed', filePath: target, fileSize: 1000, duration: 61 });
    expect(fs.existsSync(path.join(base, '.recordings', '1'))).toBe(false);
    // No VOD id: nothing to skip
    expect(archiveModule.addVideoToArchive).not.toHaveBeenCalled();
    expect(recorder.active.size).toBe(0);
    // The activity panel refetches on each change: part start, save start, done
    const updates = MessageEmitter.emitMessage.mock.calls.filter((call) => call[3] === 'recordingsUpdated');
    expect(updates).toHaveLength(3);
    expect(updates[0]).toEqual(['broadcast', null, 'live', 'recordingsUpdated', {}]);
  });

  test('the show folder follows the channel subfolder setting, the global default included', () => {
    const channel = (sub_folder) => ({ uploader: 'Kick Guy', folder_name: null, sub_folder });
    expect(recorder.showFolder(channel('##USE_GLOBAL_DEFAULT##'), {})).toBe(path.join(base, 'Kick Guy'));
    configModule.getDefaultSubfolder.mockReturnValueOnce('Live');
    expect(recorder.showFolder(channel('##USE_GLOBAL_DEFAULT##'), {})).toBe(path.join(base, '__Live', 'Kick Guy'));
    expect(recorder.showFolder(channel('Mine'), {})).toBe(path.join(base, '__Mine', 'Kick Guy'));
  });

  test('a stop asked during the still-live check saves instead of starting a part', async () => {
    live[1] = kickLive();
    await recorder.check();
    let answer;
    runHelper.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    ranLong(1);
    parts[0].finish(exitLine());
    await settle();
    expect(recorder.stop(1)).toBe(true);
    answer({ live: { 1: kickLive() }, errors: {} });
    await settle();
    expect(parts).toHaveLength(1);
    expect(rows[0].live_state).toBe('completed');
  });

  test('saving adds the VOD to the archive under the platform prefix, except with live_vod keep', async () => {
    channels[0] = channel({ platform: 'twitch', channel_id: 'twitch-1', url: 'https://twitch.tv/guy', uploader: 'Tw' });
    live[1] = kickLive({ vod_id: 'v123', url: 'https://twitch.tv/guy' });
    await recorder.check();
    expect(rows[0].youtubeId).toBe('v123');
    recorder.stop(1);
    parts[0].finish(exitLine({ stopped: true }));
    await settle();
    expect(archiveModule.addVideoToArchive).toHaveBeenCalledWith('v123', 'twitchvod');

    archiveModule.addVideoToArchive.mockClear();
    channels[0].live_vod = 'keep';
    live[1] = kickLive({ stream_id: 's2', vod_id: 'v456', url: 'https://twitch.tv/guy' });
    await recorder.check();
    const row = rows[1];
    expect(row.youtubeId).toBe('live-s2');
    recorder.stop(row.id);
    parts[1].finish(exitLine({ stopped: true }));
    await settle();
    expect(row.live_state).toBe('completed');
    expect(archiveModule.addVideoToArchive).not.toHaveBeenCalled();
  });

  test('the VOD archive prefixes are the ones yt-dlp writes (extractor key, lower-cased)', () => {
    expect(VOD_ARCHIVE_PREFIX).toEqual({ youtube: 'youtube', rumble: 'rumbleembed', twitch: 'twitchvod', kick: 'kickvod' });
    // videoMetadataProcessor: archivePrefix = extractor_key.toLowerCase(); Youtarr writes 'youtube <id>'
    expect(['Youtube', 'RumbleEmbed', 'TwitchVod', 'KickVOD'].map((key) => key.toLowerCase())).toEqual(Object.values(VOD_ARCHIVE_PREFIX));
    for (const prefix of Object.values(VOD_ARCHIVE_PREFIX)) expect(ARCHIVE_PREFIXES.has(prefix)).toBe(true);
  });

  test('Youtarr\'s naming mode saves without a Season folder', async () => {
    configModule.config.fileNamingMode = 'youtarr';
    live[1] = kickLive();
    await recorder.check();
    recorder.stop(1);
    parts[0].finish(exitLine({ stopped: true }));
    await settle();
    expect(recorderProcess.join.mock.calls[0][1]).toBe(path.join(base, 'Kick Guy', 'Kick Guy - S2026E12011807 - Title [live-s1].mp4'));
  });

  test('a failed join marks the row failed and keeps the parts', async () => {
    recorderProcess.join.mockResolvedValue({ error: 'Nothing was recorded' });
    live[1] = kickLive();
    await recorder.check();
    recorder.stop(1);
    parts[0].finish(exitLine({ stopped: true }));
    await settle();
    expect(rows[0].live_state).toBe('failed');
    expect(fs.existsSync(path.join(base, '.recordings', '1'))).toBe(true);
  });

  test('shutdown stops every part and leaves the rows recording', async () => {
    live[1] = kickLive();
    await recorder.check();
    const stopped = recorder.shutdown();
    expect(recorderProcess.stop).toHaveBeenCalledWith({ pid: 1 });
    parts[0].finish(exitLine({ stopped: true }));
    await stopped;
    await settle();
    expect(rows[0].live_state).toBe('recording');
    expect(recorderProcess.join).not.toHaveBeenCalled();
    expect(parts).toHaveLength(1);
    await recorder.check();
    expect(runHelper).toHaveBeenCalledTimes(1);
  });

  test('an orphan recording is resumed while its stream is live, and saved once it ended', async () => {
    makeRow({ youtubeId: 'live-s1', youTubeChannelName: 'Kick Guy', youTubeVideoName: 'Title', originalDate: '20261201',
      channel_id: 'kick-1', origin: 'live', stream_id: 's1', live_state: 'recording', plex_episode: 'S2026E12011807' });
    live[1] = kickLive();
    await recorder.check();
    expect(Video.create).not.toHaveBeenCalled();
    expect(parts).toHaveLength(1);

    recorder = new LiveRecorder();
    live[1] = null;
    await recorder.check();
    await settle();
    expect(parts).toHaveLength(1);
    expect(recorderProcess.join).toHaveBeenCalledTimes(1);
    expect(rows[0].live_state).toBe('completed');
  });

  test('status lists recordings and live channels', async () => {
    live[1] = kickLive({ thumbnail_url: 'http://example.invalid/t.jpg' });
    await recorder.check();
    const status = await recorder.status();
    expect(status).toMatchObject({
      recordingCount: 1,
      maxRecordings: 3,
      recordings: [{ videoId: 1, title: 'Title', state: 'recording', plexEpisode: 'S2026E12011807',
        channel: { id: 'kick-1', name: 'Kick Guy', platform: 'kick' }, streamStartedAt: '2026-12-01T18:07:00.000Z' }],
      live: [{ channel: { id: 'kick-1' }, recording: true, waiting: false, startedAt: '2026-12-01T18:07:00.000Z' }],
    });
    expect(status.lastCheck).toEqual(expect.any(String));
  });

  test('parts ask for the preview unless livePreview is off', async () => {
    live[1] = kickLive();
    await recorder.check();
    expect(parts[0].options).toEqual({ preview: true });
    configModule.config.livePreview = false;
    ranLong(1);
    parts[0].finish(exitLine());
    await settle();
    expect(parts[1].options).toEqual({ preview: false });
  });

  test('a save waits for a clip cutting from the preview, then joins', async () => {
    recorder.clipWaitMs = 5000;
    recorder.clipPollMs = 5;
    let cutting = true;
    clipMaker.cuttingFromPreview.mockImplementation((id) => id === 1 && cutting);
    live[1] = kickLive();
    await recorder.check();
    recorder.stop(1);
    parts[0].finish(exitLine({ stopped: true }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(recorderProcess.join).not.toHaveBeenCalled();
    expect(logger.info.mock.calls.filter((call) => /Waiting for clips/.test(call[1]))).toHaveLength(1);
    cutting = false;
    await new Promise((resolve) => setTimeout(resolve, 30));
    await settle();
    expect(recorderProcess.join).toHaveBeenCalledTimes(1);
    expect(rows[0].live_state).toBe('completed');
  });

  test('a clip still cutting after the bound does not hold the save', async () => {
    recorder.clipWaitMs = 20;
    recorder.clipPollMs = 5;
    clipMaker.cuttingFromPreview.mockReturnValue(true);
    live[1] = kickLive();
    await recorder.check();
    recorder.stop(1);
    parts[0].finish(exitLine({ stopped: true }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    await settle();
    expect(recorderProcess.join).toHaveBeenCalledTimes(1);
    expect(rows[0].live_state).toBe('completed');
    clipMaker.cuttingFromPreview.mockReturnValue(false);
  });

  test('status gives the preview length, null without a preview', async () => {
    live[1] = kickLive();
    await recorder.check();
    expect((await recorder.status()).recordings[0].previewSeconds).toBeNull();
    const dir = path.join(base, '.recordings', '1', 'preview');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.m3u8'),
      '#EXTM3U\n#EXT-X-PLAYLIST-TYPE:EVENT\n#EXTINF:2.000,\np001_00000.ts\n#EXTINF:1.500,\np001_00001.ts\n');
    expect((await recorder.status()).recordings[0].previewSeconds).toBe(3.5);
  });
});
