/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('../../../logger');
jest.mock('../../../models', () => ({ Channel: {}, Clip: { findAll: jest.fn(async () => []) }, Video: {} }));
jest.mock('../../platforms', () => ({
  runHelper: jest.fn(),
  GENERIC: 'generic',
  platformForUrl: jest.fn((url) => (/kick\.com/.test(url) ? 'kick' : /youtu/.test(url) ? null : 'generic')),
}));
jest.mock('../../channelModule', () => ({ getChannelInfo: jest.fn() }));
jest.mock('../../videoValidationModule', () => ({ fetchVideoMetadata: jest.fn() }));
jest.mock('../recorderProcess', () => ({ record: jest.fn(), stop: jest.fn(), join: jest.fn() }));
jest.mock('../../download/ytdlpCommandBuilder', () => ({ buildCommonArgs: jest.fn(() => ['-4', '--proxy', 'http://p:8080']) }));
jest.mock('../fromStart', () => ({
  PLATFORMS: ['youtube', 'twitch'], start: jest.fn(), stop: jest.fn(), captureFile: jest.fn(() => null), streamStart: jest.fn(),
  clear: jest.fn(),
}));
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

const { Channel, Clip, Video } = require('../../../models');
const fromStart = require('../fromStart');
const { runHelper } = require('../../platforms');
const recorderProcess = require('../recorderProcess');
const storageGuard = require('../../storageGuard');
const archiveModule = require('../../archiveModule');
const configModule = require('../../configModule');
const logger = require('../../../logger');
const MessageEmitter = require('../../messageEmitter');
const clipMaker = require('../../clips/clipMaker');
const channelModule = require('../../channelModule');
const videoValidationModule = require('../../videoValidationModule');
const { ARCHIVE_PREFIXES } = require('../../platforms/archivePrefixes');
const { LiveRecorder, VOD_ARCHIVE_PREFIX } = require('../liveRecorder');

const settle = async () => {
  for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve));
};

// The save and its cleanup move real files, which a slow machine finishes after any fixed number of ticks
const until = async (done) => {
  for (let i = 0; i < 100 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
};

let base;
let channels;
let rows;
let live; // {channel.id: LiveInfo|null}
let parts; // one per record() call: {work, url, quality, finish(result)}
let recorder;
let captures; // one per fromStart.start() call: {work, url, quality, child, finish(result)}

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
  captures = [];
  fromStart.start.mockImplementation((work, url, quality) => {
    let finish;
    const done = new Promise((resolve) => { finish = resolve; });
    const child = { pid: 100 + captures.length };
    captures.push({ work, url, quality, child, finish });
    return { child, done };
  });
  fromStart.captureFile.mockReturnValue(null);
  fromStart.streamStart.mockReturnValue(null);
  recorder = new LiveRecorder();
});

const kickLive = (overrides) => ({
  stream_id: 's1', title: 'Title', started_at: '2026-12-01T18:07:00', url: 'https://kick.com/guy', ...overrides,
});
const exitLine = (overrides) => ({ code: 0, exit: { event: 'exit', code: 0, seconds: 90, bytes: 500, stopped: false, tail: [], ...overrides } });
// The part has run long enough not to count as a failed start
const ranLong = (videoId) => { recorder.active.get(videoId).partStarted -= 120 * 1000; };

describe('liveRecorder', () => {
  test('the Live page opening checks at most every 30 seconds, whatever the last check did', async () => {
    // Each check runs two passes
    const pass = jest.spyOn(recorder, 'pass').mockResolvedValue();
    await recorder.checkSoon();
    await recorder.checkSoon();
    expect(pass).toHaveBeenCalledTimes(2);
    // A failed check never sets lastCheck: the limit counts from when one began
    recorder.checkStartedAt = Date.now() - 31 * 1000;
    await recorder.checkSoon();
    expect(pass).toHaveBeenCalledTimes(4);
  });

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

  test('a channel with no quality of its own records the best there is, past the default resolution', async () => {
    channels = [channel({ video_quality: null })];
    live[1] = kickLive();
    await recorder.check();
    // The 1080 default for downloads does not cap a live recording
    expect(parts[0].quality).toBe('');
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
    await until(() => rows[0].live_state === 'completed');
    expect(rows[0].live_state).toBe('completed');
    // Youtarr's channel run then skips the broadcast it lists
    await until(() => archiveModule.addVideoToArchive.mock.calls.length > 0);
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
    await until(() => rows[0].live_state === 'completed');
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
    await until(() => rows[0].live_state === 'completed' && !fs.existsSync(path.join(base, '.recordings', '1')) && recorder.active.size === 0);
    expect(rows[0]).toMatchObject({ live_state: 'completed', filePath: target, fileSize: 1000, duration: 61 });
    expect(fs.existsSync(path.join(base, '.recordings', '1'))).toBe(false);
    // No VOD id: nothing to skip
    expect(archiveModule.addVideoToArchive).not.toHaveBeenCalled();
    expect(recorder.active.size).toBe(0);
    // The activity panel refetches on each change: part start, the channel going live, save start, done.
    // A slow machine adds a state change or two in between, so it is a floor, not an exact count
    const updates = MessageEmitter.emitMessage.mock.calls.filter((call) => call[3] === 'recordingsUpdated');
    expect(updates.length).toBeGreaterThanOrEqual(4);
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
    await until(() => rows[0].live_state === 'completed');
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
    await until(() => archiveModule.addVideoToArchive.mock.calls.length > 0);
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
    await until(() => row.live_state === 'completed');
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
    await until(() => rows[0].live_state === 'completed');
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
    expect(parts[0].options).toEqual({ preview: true, twitchAuth: null, ytdlpArgs: null });
    configModule.config.livePreview = false;
    ranLong(1);
    parts[0].finish(exitLine());
    await settle();
    expect(parts[1].options).toEqual({ preview: false, twitchAuth: null, ytdlpArgs: null });
  });

  test('a Twitch part gets the sign-in token from Settings; other sites never do', async () => {
    configModule.config.twitchAuthToken = 'abc123';
    live[1] = kickLive();
    await recorder.check();
    expect(parts[0].options.twitchAuth).toBeNull();
    channels = [channel({ id: 2, channel_id: 'tw-1', platform: 'twitch', url: 'https://www.twitch.tv/guy', video_quality: null })];
    live = { 2: { ...kickLive(), stream_id: 's2', url: 'https://www.twitch.tv/guy' } };
    await recorder.check();
    const twitch = parts.find((part) => part.url === 'https://www.twitch.tv/guy');
    expect(twitch.options).toEqual({ preview: true, twitchAuth: 'abc123', ytdlpArgs: null });
    expect(twitch.quality).toBe('');
  });

  test('a YouTube part gets the yt-dlp network options for its 1440p lookup; other sites never do', async () => {
    channels = [channel({ id: 3, channel_id: 'yt-1', platform: 'youtube', url: 'https://www.youtube.com/@guy', video_quality: null })];
    live = { 3: { ...kickLive(), stream_id: 's3', url: 'https://www.youtube.com/watch?v=abc' } };
    await recorder.check();
    const youtube = parts.find((part) => part.url === 'https://www.youtube.com/watch?v=abc');
    expect(youtube.options.ytdlpArgs).toEqual(['-4', '--proxy', 'http://p:8080']);
    expect(youtube.options.twitchAuth).toBeNull();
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
    await until(() => rows[0].live_state === 'completed');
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
    await until(() => rows[0].live_state === 'completed');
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

  describe('followed channels that are not recorded', () => {
    beforeEach(() => {
      channels[0].record_live = false;
      channels.push(channel({ id: 2, channel_id: 'kick-2', uploader: 'Recorded' }));
    });

    test('are listed as live, without cookies, and never recorded', async () => {
      configModule.getCookiesPath = () => '/cookies.txt';
      live[1] = kickLive();
      live[2] = kickLive({ stream_id: 's2' });
      await recorder.check();
      configModule.getCookiesPath = () => null;

      expect(rows.map((row) => row.channel_id)).toEqual(['kick-2']);
      const asked = runHelper.mock.calls.map((call) => [call[1].input.channels.map((c) => c.id), call[1].input.cookies]);
      expect(asked).toEqual(expect.arrayContaining([[[2], '/cookies.txt'], [[1], null]]));
      const status = await recorder.status();
      expect(status.live.map((entry) => [entry.channel.id, entry.recording])).toEqual([['kick-1', false], ['kick-2', true]]);
    });

    test('a change in who is live is broadcast, and no change is not', async () => {
      const updates = () => MessageEmitter.emitMessage.mock.calls.filter((call) => call[3] === 'recordingsUpdated').length;
      await recorder.check();
      expect(updates()).toBe(0);
      live[1] = kickLive();
      await recorder.check();
      expect(updates()).toBe(1);
      await recorder.check();
      expect(updates()).toBe(1);
      live[1] = null;
      await recorder.check();
      expect(updates()).toBe(2);
    });

    test('a failed look leaves the list as it was and the recordings untouched', async () => {
      live[1] = kickLive();
      live[2] = kickLive({ stream_id: 's2' });
      await recorder.check();
      const answer = runHelper.getMockImplementation();
      runHelper.mockImplementation(async (args, options) => {
        if (options.input.cookies === null && options.input.channels[0].id === 1) throw new Error('helper down');
        return answer(args, options);
      });
      await recorder.check();
      expect((await recorder.status()).live.map((entry) => entry.channel.id)).toEqual(['kick-1', 'kick-2']);

      // One channel unreadable: it stays listed as it was
      runHelper.mockImplementation(async (args, options) => {
        const result = await answer(args, options);
        if (options.input.channels[0].id === 1) return { live: {}, errors: { 1: 'page did not load' } };
        return result;
      });
      await recorder.check();
      expect((await recorder.status()).live.map((entry) => entry.channel.id)).toEqual(['kick-1', 'kick-2']);
      expect(recorder.recordingCount()).toBe(1);
    });

    test('a slow look does not hold up the next check of the recorded channels', async () => {
      const answer = runHelper.getMockImplementation();
      let release;
      runHelper.mockImplementation((args, options) => (options.input.channels[0].id === 1
        ? new Promise((resolve) => { release = () => resolve({ live: {}, errors: {} }); })
        : answer(args, options)));
      const first = recorder.check();
      await settle();
      live[2] = kickLive({ stream_id: 's2' });
      await recorder.check();
      expect(rows.map((row) => row.channel_id)).toEqual(['kick-2']);
      release();
      await first;
    });
  });

  describe('recording on request', () => {
    // The helper also reads links here, besides the live check
    const helperReads = (answers) => runHelper.mockImplementation(async (args, { input } = {}) => {
      if (args[0] !== 'live-status') return answers[args[0]];
      const answer = { live: {}, errors: {} };
      for (const c of input.channels) answer.live[String(c.id)] = live[c.id] || null;
      return answer;
    });

    test('a followed channel records at once, past full slots and without its record switch', async () => {
      configModule.config.liveMaxRecordings = 1;
      channels[0].record_live = false;
      channels.push(channel({ id: 2, channel_id: 'kick-2', uploader: 'Other' }));
      live[1] = kickLive();
      live[2] = kickLive({ stream_id: 's2' });
      await recorder.check();
      expect(recorder.recordingCount()).toBe(1);

      const row = await recorder.recordNow({ channelId: 'kick-1' });

      expect(row).toMatchObject({ channel_id: 'kick-1', stream_id: 's1', live_state: 'recording', live_manual: true });
      expect(recorder.recordingCount()).toBe(2);
      expect((await recorder.status()).live.find((entry) => entry.channel.id === 'kick-1').recording).toBe(true);
    });

    test('it keeps recording part after part, and resumes after a restart, without the record switch', async () => {
      channels[0].record_live = false;
      channels[0].enabled = false;
      live[1] = kickLive();
      const row = await recorder.recordNow({ channelId: 'kick-1' });
      ranLong(row.id);
      parts[0].finish(exitLine());
      await settle();
      expect(parts).toHaveLength(2);
      expect(recorderProcess.join).not.toHaveBeenCalled();

      recorder = new LiveRecorder();
      await recorder.check();
      expect(parts).toHaveLength(3);
      expect(recorderProcess.join).not.toHaveBeenCalled();
    });

    test('a stream already being recorded answers with its row and starts nothing new', async () => {
      live[1] = kickLive();
      await recorder.check();
      const row = await recorder.recordNow({ channelId: 'kick-1' });
      expect(row).toBe(rows[0]);
      expect(row.live_manual).toBe(true);
      expect(Video.create).toHaveBeenCalledTimes(1);
      expect(parts).toHaveLength(1);
    });

    test('a stream stopped earlier and still on air is recorded again, as an episode of its own', async () => {
      live[1] = kickLive({ vod_id: 'uuid-1' });
      const first = await recorder.recordNow({ channelId: 'kick-1' });
      recorder.stop(first.id);
      parts[0].finish(exitLine({ stopped: true }));
      await settle();
      expect(first).toMatchObject({ youtubeId: 'uuid-1', live_state: 'completed' });

      const second = await recorder.recordNow({ channelId: 'kick-1' });

      expect(second.id).not.toBe(first.id);
      expect(second).toMatchObject({ stream_id: 's1', live_state: 'recording', live_manual: true });
      expect(second.youtubeId).toMatch(/^live-s1-[a-z0-9]+$/);
      // From now, not from the stream's start
      expect(second.originalDate).toBe(new Date().toISOString().slice(0, 10).replace(/-/g, ''));
      expect(parts).toHaveLength(2);

      // The check leaves a stream it already has alone
      await recorder.check();
      expect(Video.create).toHaveBeenCalledTimes(2);
    });

    test('refusals carry a status and words for the user', async () => {
      await expect(recorder.recordNow({ channelId: 'nobody' })).rejects.toMatchObject({ status: 404 });
      await expect(recorder.recordNow({ channelId: 'kick-1' }))
        .rejects.toMatchObject({ status: 409, message: 'Kick Guy is not live right now.' });

      live[1] = kickLive();
      storageGuard.assertDownloadsAllowed.mockRejectedValue(Object.assign(new Error('paused'), { code: 'DOWNLOADS_PAUSED' }));
      await expect(recorder.recordNow({ channelId: 'kick-1' })).rejects.toMatchObject({ status: 409 });
      expect(Video.create).not.toHaveBeenCalled();

      channels[0].platform = 'odysee';
      await expect(recorder.recordNow({ channelId: 'kick-1' })).rejects.toMatchObject({ status: 400 });
      // A refused request leaves the channel free for the next one
      expect(recorder.starting.size).toBe(0);
    });

    test('a channel link is read by the helper and its channel found or made unfollowed', async () => {
      helperReads({ platform: { platform: 'kick', kind: 'channel', url: 'https://kick.com/guy' } });
      channelModule.getChannelInfo.mockResolvedValue({ id: 'kick-1' });
      live[1] = kickLive();

      const row = await recorder.recordNow({ url: 'https://kick.com/guy?ref=x' });

      expect(channelModule.getChannelInfo).toHaveBeenCalledWith('https://kick.com/guy', false, false, {}, { skipTabDetection: true });
      expect(row.channel_id).toBe('kick-1');
      expect(parts).toHaveLength(1);
    });

    test('a video link leads to its channel: the helper for other sites, yt-dlp for YouTube', async () => {
      helperReads({
        platform: { platform: 'kick', kind: 'video', url: 'https://kick.com/guy/videos/1' },
        video: { channel_url: 'https://kick.com/guy' },
      });
      channelModule.getChannelInfo.mockResolvedValue({ id: 'kick-1' });
      live[1] = kickLive();
      await recorder.recordNow({ url: 'https://kick.com/guy/videos/1' });
      expect(channelModule.getChannelInfo.mock.calls[0][0]).toBe('https://kick.com/guy');

      // A YouTube stream's own link is recorded as that stream, whatever the channel's live page shows
      channels.push(channel({ id: 2, channel_id: 'UCabc', platform: 'youtube', uploader: 'Tuber' }));
      live[2] = kickLive({ stream_id: 'anotherOne1', url: 'https://www.youtube.com/watch?v=anotherOne1' });
      videoValidationModule.fetchVideoMetadata.mockResolvedValue({
        channel_id: 'UCabc', live_status: 'is_live', title: 'Second stream', release_timestamp: 1796320800, thumbnail: 'https://i.ytimg.com/t.jpg',
      });
      channelModule.getChannelInfo.mockResolvedValue({ id: 'UCabc' });
      runHelper.mockClear();
      const row = await recorder.recordNow({ url: 'https://youtu.be/OOUclRI0Ae4' });
      expect(videoValidationModule.fetchVideoMetadata).toHaveBeenCalledWith('https://www.youtube.com/watch?v=OOUclRI0Ae4');
      expect(channelModule.getChannelInfo.mock.calls[1][0]).toBe('UCabc');
      expect(runHelper).not.toHaveBeenCalled();
      expect(row).toMatchObject({
        channel_id: 'UCabc', stream_id: 'OOUclRI0Ae4', youtubeId: 'OOUclRI0Ae4', youTubeVideoName: 'Second stream',
        video_url: 'https://www.youtube.com/watch?v=OOUclRI0Ae4', originalDate: '20261203',
      });
      expect(parts[parts.length - 1].url).toBe('https://www.youtube.com/watch?v=OOUclRI0Ae4');

      // A YouTube channel's /live page is the channel's link, and records what that page plays
      await recorder.recordNow({ url: 'https://www.youtube.com/@tuber/live' });
      expect(channelModule.getChannelInfo.mock.calls[2][0]).toBe('https://www.youtube.com/@tuber');
      expect(rows[rows.length - 1].stream_id).toBe('anotherOne1');
    });

    test('a YouTube video link that is not on air is refused, not swapped for the channel\'s stream', async () => {
      videoValidationModule.fetchVideoMetadata.mockResolvedValue({ channel_id: 'UCabc', live_status: 'was_live' });
      await expect(recorder.recordNow({ url: 'https://www.youtube.com/watch?v=OOUclRI0Ae4' }))
        .rejects.toMatchObject({ status: 409, message: 'This link is not a stream that is on air.' });
      expect(channelModule.getChannelInfo).not.toHaveBeenCalled();
    });

    test('a YouTube stream that cannot be read is refused in words, a coded failure keeps its own', async () => {
      videoValidationModule.fetchVideoMetadata.mockRejectedValue(new Error('ERROR: [youtube] x: This live stream recording is not available.'));
      await expect(recorder.recordNow({ url: 'https://www.youtube.com/watch?v=OOUclRI0Ae4' }))
        .rejects.toMatchObject({ status: 502, message: expect.stringContaining('may have ended') });

      const botCheck = Object.assign(new Error('Bot detection encountered.'), { code: 'COOKIES_REQUIRED' });
      videoValidationModule.fetchVideoMetadata.mockRejectedValue(botCheck);
      await expect(recorder.recordNow({ url: 'https://www.youtube.com/watch?v=OOUclRI0Ae4' })).rejects.toBe(botCheck);
    });

    test('a link to any other site is refused before anything is fetched', async () => {
      await expect(recorder.recordNow({ url: 'https://example.com/stream' })).rejects.toMatchObject({ status: 400 });
      expect(runHelper).not.toHaveBeenCalled();
    });

    test('the check does not begin a stream a request is starting', async () => {
      live[1] = kickLive();
      recorder.starting.add('kick-1');
      await recorder.check();
      expect(Video.create).not.toHaveBeenCalled();
    });
  });

  describe('capturing a stream from its start', () => {
    const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60 * 1000).toISOString().replace('Z', '');
    const youtube = () => channel({
      id: 2, channel_id: 'UCyoutube', platform: 'youtube', url: 'https://www.youtube.com/channel/UCyoutube',
      uploader: 'Tube', record_live: true, video_quality: '480',
    });
    const watch = 'https://www.youtube.com/watch?v=abcdefghijk';
    const tubeLive = (overrides) => ({
      stream_id: 'abcdefghijk', title: 'On air', started_at: minutesAgo(60), url: watch, vod_id: 'abcdefghijk', vod_url: watch,
      ...overrides,
    });
    // A recording asked for by hand, or (manual false) one the check began
    const begin = async (info = tubeLive(), { manual = true, c = youtube() } = {}) => {
      channels.push(c);
      const row = await recorder.begin(c, info, { manual });
      await settle();
      return row;
    };

    test('by default only a recording asked for reaches back, at the channel quality', async () => {
      const row = await begin();
      expect(captures).toHaveLength(1);
      expect(captures[0]).toMatchObject({ work: path.join(base, '.recordings', String(row.id)), url: watch, quality: '480' });
      expect(fromStart.clear).toHaveBeenCalledWith(captures[0].work);
      expect((await recorder.status()).recordings[0].fromStart).toBe('capturing');

      await begin(tubeLive({ stream_id: 'other' }), { manual: false, c: youtube() });
      expect(captures).toHaveLength(1);
    });

    test('the setting picks which recordings reach back', async () => {
      configModule.config.liveFromStart = 'off';
      await begin();
      expect(captures).toHaveLength(0);

      configModule.config.liveFromStart = 'late';
      await begin(tubeLive({ stream_id: 'early', started_at: minutesAgo(2) }), { manual: false });
      expect(captures).toHaveLength(0);
      await begin(tubeLive({ stream_id: 'late', started_at: minutesAgo(10) }), { manual: false });
      expect(captures).toHaveLength(1);

      configModule.config.liveFromStart = 'all';
      await begin(tubeLive({ stream_id: 'any', started_at: minutesAgo(1) }), { manual: false });
      expect(captures).toHaveLength(2);
    });

    test('a stream older than the reach, or with no known start, is recorded from now only', async () => {
      await begin(tubeLive({ started_at: minutesAgo(13 * 60) }));
      configModule.config.liveFromStartHours = 24;
      await begin(tubeLive({ stream_id: 'b', started_at: minutesAgo(13 * 60) }));
      expect(captures).toHaveLength(1);

      // A YouTube channel's live page often leaves the start out: the stream's watch page has it
      const page = new Date(Date.now() - 600 * 1000).toISOString().replace('.000Z', '+00:00');
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
        ok: true, text: async () => `..."liveBroadcastDetails":{"isLiveNow":true,"startTimestamp":"${page}"}...`,
      });
      await begin(tubeLive({ stream_id: 'c', started_at: null }));
      expect(fetchSpy.mock.calls[0][0]).toBe(watch);
      expect(captures).toHaveLength(2);
      fetchSpy.mockRejectedValueOnce(new Error('offline'));
      await begin(tubeLive({ stream_id: 'd', started_at: null }));
      fetchSpy.mockResolvedValueOnce({ ok: true, text: async () => 'a consent page' });
      await begin(tubeLive({ stream_id: 'e', started_at: null }));
      expect(captures).toHaveLength(2);
      fetchSpy.mockRestore();
    });

    test('a stream whose start could not be read asks again at the next checks, a few times', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, text: async () => 'no start here' });
      const row = await begin(tubeLive({ started_at: null }));
      expect(captures).toHaveLength(0);
      for (let i = 0; i < 6; i++) {
        await recorder.check();
        await settle();
      }
      // The first try, then four more: the fifth is the last
      expect(fetchSpy).toHaveBeenCalledTimes(5);
      expect(fetchSpy.mock.calls.every(([url]) => url === watch)).toBe(true);

      recorder.startUnknown.set(row.id, 1);
      const page = new Date(Date.now() - 600 * 1000).toISOString();
      fetchSpy.mockResolvedValue({ ok: true, text: async () => `"startTimestamp":"${page}"` });
      await recorder.check();
      await settle();
      expect(captures).toHaveLength(1);
      expect(recorder.startUnknown.has(row.id)).toBe(false);
      fetchSpy.mockRestore();
    });

    test('sites that cannot reach back, and a paused storage guard, get no capture', async () => {
      await begin(kickLive(), { c: channel() });
      storageGuard.assertDownloadsAllowed.mockRejectedValueOnce(Object.assign(new Error('paused'), { code: 'DOWNLOADS_PAUSED' }));
      await begin();
      expect(captures).toHaveLength(0);
    });

    test('Stop ends both at once and the capture becomes the episode, moving each clip by its part\'s head start', async () => {
      const row = await begin();
      const clip = (start) => {
        const c = { start_seconds: start, end_seconds: start + 30 };
        c.update = jest.fn(async (changes) => Object.assign(c, changes));
        return c;
      };
      const clips = [clip(100), clip(1300)];
      Clip.findAll.mockResolvedValueOnce(clips);
      // Handed the stream's start, written beside the capture
      expect(Math.abs(fromStart.start.mock.calls[0][3].getTime() - (Date.now() - 3600 * 1000))).toBeLessThan(5000);
      fromStart.captureFile.mockReturnValue('/rec/fromstart/capture.mp4');
      fromStart.streamStart.mockReturnValue(1796364796);
      recorderProcess.join.mockResolvedValue({
        parts: 2, size: 9000, duration: 3600, source: 'from-start', offset: 3000, shifts: [[0, 1800], [1200, 2400]],
      });
      recorder.stop(row.id);
      expect(fromStart.stop).toHaveBeenCalledWith(captures[0].child);
      parts[0].finish(exitLine({ stopped: true }));
      await settle();
      // The save waits for the capture to merge what it has
      expect(recorderProcess.join).not.toHaveBeenCalled();
      captures[0].finish({ code: 1, tail: [] });
      await settle();
      // Interrupted once: a second Ctrl-C would make yt-dlp drop its merge
      expect(fromStart.stop).toHaveBeenCalledTimes(1);
      // The capture must reach from the stream's start to the recording's end
      expect(recorderProcess.join.mock.calls[0][2]).toMatchObject({ prefer: '/rec/fromstart/capture.mp4', preferStart: 1796364796 });
      // The second part began after a gap: its clip moves further
      expect(Clip.findAll).toHaveBeenCalledWith({ where: { video_id: row.id } });
      expect(clips.map((c) => [c.start_seconds, c.end_seconds])).toEqual([[1900, 1930], [3700, 3730]]);
      await until(() => row.live_state === 'completed');
      expect(row.live_state).toBe('completed');
      await until(() => recorder.captures.size === 0);
      expect(recorder.captures.size).toBe(0);
    });

    test('an incomplete capture is kept in the show\'s Other folder beside the episode', async () => {
      const row = await begin();
      const work = captures[0].work;
      fs.mkdirSync(path.join(work, 'fromstart'), { recursive: true });
      const file = path.join(work, 'fromstart', 'capture.mkv');
      fs.writeFileSync(file, 'mkv');
      fromStart.captureFile.mockReturnValue(file);
      fromStart.streamStart.mockReturnValue(1796364796);
      recorderProcess.join.mockResolvedValue({ parts: 1, size: 9000, duration: 3600, source: 'parts', preferReadable: true });
      recorder.stop(row.id);
      parts[0].finish(exitLine({ stopped: true }));
      captures[0].finish({ code: 1, tail: [] });
      await settle();
      await until(() => row.live_state === 'completed');
      expect(row.live_state).toBe('completed');
      expect(Clip.findAll).not.toHaveBeenCalled();
      const target = recorderProcess.join.mock.calls[0][1];
      const kept = path.join(path.dirname(path.dirname(target)), 'Other',
        `${path.basename(target, '.mp4')} (from the start, incomplete).mkv`);
      expect(fs.existsSync(kept)).toBe(true);
    });

    test('a capture whose stream start is lost (left from before an update) never replaces the recording', async () => {
      const row = await begin();
      const work = captures[0].work;
      fs.mkdirSync(path.join(work, 'fromstart'), { recursive: true });
      const file = path.join(work, 'fromstart', 'capture.mp4');
      fs.writeFileSync(file, 'mp4');
      fromStart.captureFile.mockReturnValue(file);
      recorder.stop(row.id);
      parts[0].finish(exitLine({ stopped: true }));
      captures[0].finish({ code: 1, tail: [] });
      await settle();
      expect(recorderProcess.join.mock.calls[0][2].prefer).toBeUndefined();
      const target = recorderProcess.join.mock.calls[0][1];
      const kept = path.join(path.dirname(path.dirname(target)), 'Other', `${path.basename(target, '.mp4')} (from the start, incomplete).mp4`);
      await until(() => fs.existsSync(kept));
      expect(fs.existsSync(kept)).toBe(true);
    });

    test('"began late" asks again for a start it could not read', async () => {
      configModule.config.liveFromStart = 'late';
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, text: async () => 'no start here' });
      const row = await begin(tubeLive({ started_at: null }), { manual: false });
      expect(recorder.startUnknown.get(row.id)).toBe(1);
      const page = new Date(Date.now() - 30 * 60 * 1000).toISOString();
      fetchSpy.mockResolvedValue({ ok: true, text: async () => `"startTimestamp":"${page}"` });
      await recorder.check();
      await settle();
      expect(captures).toHaveLength(1);
      fetchSpy.mockRestore();
    });

    test('when the stream ends the capture may finish on its own, and is stopped past its time', async () => {
      const row = await begin();
      recorder.captureFinishMs = 20;
      recorder.captureMergeMs = 20;
      ranLong(row.id);
      parts[0].finish(exitLine()); // the channel is no longer live
      await settle();
      await recorder.check(); // still not live: the stream is over and saved
      await settle();
      expect(fromStart.stop).not.toHaveBeenCalled();
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(fromStart.stop).toHaveBeenCalledWith(captures[0].child);
      captures[0].finish({ code: 1, tail: [] });
      await settle();
      await until(() => row.live_state === 'completed');
      expect(row.live_state).toBe('completed');
    });

    test('a capture that fails leaves the recording going and says so', async () => {
      const row = await begin();
      captures[0].finish({ code: 1, tail: ['ERROR: no formats that can be downloaded from the start'] });
      await settle();
      const status = await recorder.status();
      expect(status.recordings[0]).toMatchObject({ videoId: row.id, state: 'recording', fromStart: 'failed' });
      expect(recorderProcess.stop).not.toHaveBeenCalled();
    });

    test('a shutdown stops the capture without waiting; a resumed recording starts a fresh one', async () => {
      const row = await begin();
      recorder.shutdown();
      expect(fromStart.stop).toHaveBeenCalledWith(captures[0].child);

      // After the restart: the row is an orphan, the stream still live
      recorder = new LiveRecorder();
      channels[channels.length - 1].record_live = true;
      live[2] = tubeLive();
      await recorder.check();
      await settle();
      expect(parts.at(-1).work).toBe(path.join(base, '.recordings', String(row.id)));
      expect(captures).toHaveLength(2);
      expect(fromStart.clear).toHaveBeenLastCalledWith(captures[1].work);
    });

    test('a restart while a stopped recording\'s capture merges saves it instead of recording again', async () => {
      const row = await begin();
      recorder.stop(row.id);
      parts[0].finish(exitLine({ stopped: true }));
      await settle();
      // Waiting for the merge, the row already says saving
      expect(row.live_state).toBe('saving');
      recorder.shutdown();
      // Interrupted once only: a second interrupt would make yt-dlp drop its merge
      expect(fromStart.stop).toHaveBeenCalledTimes(1);

      recorder = new LiveRecorder();
      channels[channels.length - 1].record_live = true;
      live[2] = tubeLive();
      const recordedParts = parts.length;
      await recorder.check();
      await settle();
      expect(parts).toHaveLength(recordedParts);
      expect(recorderProcess.join).toHaveBeenCalled();
      await until(() => row.live_state === 'completed');
      expect(row.live_state).toBe('completed');
    });

    test('downloads paused for storage stop a running capture and drop what it holds', async () => {
      await begin();
      storageGuard.assertDownloadsAllowed.mockRejectedValue(Object.assign(new Error('paused'), { code: 'DOWNLOADS_PAUSED' }));
      await recorder.check();
      expect(fromStart.stop).toHaveBeenCalledWith(captures[0].child, 'SIGKILL');
      captures[0].finish({ code: null, tail: [] });
      await settle();
      expect(fromStart.clear).toHaveBeenLastCalledWith(captures[0].work);
      expect((await recorder.status()).recordings[0].fromStart).toBe('failed');
    });
  });

  describe('watching a stream without recording it', () => {
    const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60 * 1000).toISOString().replace('Z', '');
    const watch = () => recorder.recordNow({ channelId: 'kick-1', watch: true });
    // The stream goes off air and its part ends
    const streamEnds = async (row) => {
      ranLong(row.id);
      live[1] = null;
      parts.at(-1).finish(exitLine());
      await settle();
    };

    beforeEach(() => {
      channels[0].record_live = false;
      live[1] = kickLive();
      Video.update = jest.fn(async (changes, { where }) => {
        const hit = rows.filter((r) => matches(r, where));
        hit.forEach((r) => Object.assign(r, changes));
        return [hit.length];
      });
      Video.destroy = jest.fn(async ({ where }) => {
        const hit = rows.filter((r) => matches(r, where));
        rows = rows.filter((r) => !hit.includes(r));
        return hit.length;
      });
      Clip.update = jest.fn(async () => [0]);
    });

    test('a watch has an id no listing knows, no episode number and no slot, and always its preview', async () => {
      configModule.config.livePreview = false;
      const row = await watch();
      expect(row).toMatchObject({
        channel_id: 'kick-1', stream_id: 's1', origin: 'live', live_state: 'recording', live_watch: true, live_manual: false,
        plex_episode: null,
      });
      expect(row.youtubeId).toMatch(/^watch-s1-/);
      expect(parts).toHaveLength(1);
      expect(parts[0].options).toEqual({ preview: true, twitchAuth: null, ytdlpArgs: null });
      expect(recorder.recordingCount()).toBe(0);
      const status = await recorder.status();
      expect(status.recordings[0]).toMatchObject({ videoId: row.id, watch: true, state: 'recording' });
      expect(status.recordingCount).toBe(0);
      // The channel is shown as busy, so its card does not offer Watch again
      expect(status.live[0].recording).toBe(true);
    });

    test('it goes on part after part without the record switch', async () => {
      const row = await watch();
      ranLong(row.id);
      parts[0].finish(exitLine());
      await settle();
      expect(parts).toHaveLength(2);
      expect(rows[0].live_state).toBe('recording');
    });

    test('Stop throws it away: nothing joined, no row, no work folder, its clips let go', async () => {
      const row = await watch();
      const { work } = parts[0];
      expect(fs.existsSync(work)).toBe(true);
      expect(recorder.stop(row.id)).toBe('watch');
      parts[0].finish(exitLine({ stopped: true }));
      await settle();
      expect(recorderProcess.join).not.toHaveBeenCalled();
      expect(archiveModule.addVideoToArchive).not.toHaveBeenCalled();
      expect(rows).toHaveLength(0);
      await until(() => !fs.existsSync(work) && recorder.watches.size === 0);
      expect(fs.existsSync(work)).toBe(false);
      expect(Clip.update).toHaveBeenCalledWith({ video_id: null }, { where: { video_id: row.id } });
      expect((await recorder.status()).recordings).toEqual([]);
      expect(recorder.watches.size).toBe(0);
    });

    test('throwing away waits for clips cutting from the preview; Keep meanwhile wins and it is saved', async () => {
      recorder.clipPollMs = 5;
      const row = await watch();
      clipMaker.cuttingFromPreview.mockReturnValue(true);
      recorder.stop(row.id);
      parts[0].finish(exitLine({ stopped: true }));
      await settle();
      expect(rows).toHaveLength(1);
      expect((await recorder.status()).recordings[0].state).toBe('stopping');

      await recorder.keep(row.id);
      clipMaker.cuttingFromPreview.mockReturnValue(false);
      await new Promise((resolve) => setTimeout(resolve, 30));
      await settle();
      expect(Video.destroy).toHaveBeenCalledTimes(1);
      expect(rows[0]).toMatchObject({ live_watch: false, live_manual: true, youtubeId: 'live-s1', live_state: 'completed' });
      expect(recorderProcess.join).toHaveBeenCalledTimes(1);
    });

    test('Keep makes it a recording from where the watching began: the real id, an episode number, the capture, no new part', async () => {
      const url = 'https://www.youtube.com/watch?v=abcdefghijk';
      channels.push(channel({
        id: 2, channel_id: 'UCyoutube', platform: 'youtube', url: 'https://www.youtube.com/channel/UCyoutube', uploader: 'Tube',
        record_live: false,
      }));
      live[2] = { stream_id: 'abcdefghijk', title: 'On air', started_at: minutesAgo(60), url, vod_id: 'abcdefghijk', vod_url: url };
      const row = await recorder.recordNow({ channelId: 'UCyoutube', watch: true });
      await settle();
      // The stream's own video is not held as downloaded, and its start is not fetched
      expect(row.youtubeId).toMatch(/^watch-abcdefghijk-/);
      expect(captures).toHaveLength(0);

      const kept = await recorder.keep(row.id);
      await settle();
      expect(kept).toBe(row);
      expect(row).toMatchObject({ live_watch: false, live_manual: true, youtubeId: 'abcdefghijk', live_state: 'recording' });
      expect(row.plex_episode).toMatch(/^S\d{4}E\d+$/);
      expect(parts).toHaveLength(1);
      expect(captures).toHaveLength(1);
      expect(recorder.recordingCount()).toBe(1);
      expect((await recorder.status()).recordings[0].watch).toBe(false);
      expect(recorder.stop(row.id)).toBe(true);
    });

    test('a stream that ends is held for a last look, and thrown away on Stop', async () => {
      const row = await watch();
      await streamEnds(row);
      expect(rows[0].live_state).toBe('saving');
      expect((await recorder.status()).recordings[0]).toMatchObject({ state: 'ended', watch: true });
      expect(recorderProcess.join).not.toHaveBeenCalled();

      expect(recorder.stop(row.id)).toBe('watch');
      await settle();
      expect(rows).toHaveLength(0);
      expect(recorderProcess.join).not.toHaveBeenCalled();
    });

    test('a held stream that is kept is saved as an episode', async () => {
      const row = await watch();
      await streamEnds(row);
      await recorder.keep(row.id);
      await settle();
      expect(recorderProcess.join).toHaveBeenCalledTimes(1);
      expect(rows[0]).toMatchObject({ live_watch: false, live_state: 'completed', youtubeId: 'live-s1' });
      expect(rows[0].plex_episode).toMatch(/^S\d{4}E\d+$/);
    });

    test('held as ended but on air after all: Watch goes on with it, and Record keeps it', async () => {
      const row = await watch();
      await streamEnds(row);
      live[1] = kickLive();
      expect(await watch()).toBe(row);
      expect(parts).toHaveLength(2);
      expect(row.live_state).toBe('recording');
      expect((await recorder.status()).recordings[0]).toMatchObject({ state: 'recording', watch: true });

      expect(await recorder.recordNow({ channelId: 'kick-1' })).toBe(row);
      expect(row).toMatchObject({ live_watch: false, live_manual: true, youtubeId: 'live-s1' });
      expect(parts).toHaveLength(2);
      expect(Video.create).toHaveBeenCalledTimes(1);
    });

    test('a watch nobody asks about for a while stops by itself; one that is seen goes on', async () => {
      const row = await watch();
      recorder.watchIdleMs = 1000;
      recorder.watches.get(row.id).seenAt = Date.now() - 5000;
      recorder.seen(String(row.id));
      recorder.stopIdleWatches();
      expect(recorderProcess.stop).not.toHaveBeenCalled();

      recorder.watches.get(row.id).seenAt = Date.now() - 5000;
      recorder.stopIdleWatches();
      expect(recorderProcess.stop).toHaveBeenCalledTimes(1);
      parts[0].finish(exitLine({ stopped: true }));
      await settle();
      expect(rows).toHaveLength(0);
    });

    test('a held watch stays while a page shows it, and goes once nobody does', async () => {
      const row = await watch();
      await streamEnds(row);
      recorder.watchIdleMs = 1000;
      recorder.watches.get(row.id).seenAt = Date.now() - 5000;
      // The Live page says so for every watch at once
      recorder.seen();
      recorder.stopIdleWatches();
      await settle();
      expect(rows).toHaveLength(1);

      recorder.watches.get(row.id).seenAt = Date.now() - 5000;
      recorder.stopIdleWatches();
      await settle();
      expect(rows).toHaveLength(0);
      expect(recorderProcess.join).not.toHaveBeenCalled();
    });

    test('a watch a restart left behind is thrown away when its stream is asked for again, and starts afresh', async () => {
      const first = await watch();
      recorder = new LiveRecorder();
      const second = await watch();
      expect(second).not.toBe(first);
      expect(rows).toEqual([second]);
      expect(parts).toHaveLength(2);
      expect(recorder.watches.has(second.id)).toBe(true);

      recorder = new LiveRecorder();
      const recorded = await recorder.recordNow({ channelId: 'kick-1' });
      expect(rows).toEqual([recorded]);
      expect(recorded).toMatchObject({ live_watch: false, live_manual: true, youtubeId: 'live-s1' });
      expect(parts).toHaveLength(3);
    });

    test('a watch left by a restart is thrown away, even while its stream is live', async () => {
      await watch();
      const { work } = parts[0];
      recorder = new LiveRecorder();
      await recorder.check();
      await settle();
      expect(rows).toHaveLength(0);
      expect(fs.existsSync(work)).toBe(false);
      expect(parts).toHaveLength(1);
      expect(recorderProcess.join).not.toHaveBeenCalled();
    });

    test('a watched channel whose record switch is turned on is kept by the check, not recorded twice', async () => {
      const row = await watch();
      channels[0].record_live = true;
      await recorder.check();
      await settle();
      expect(row).toMatchObject({ live_watch: false, live_manual: false, youtubeId: 'live-s1', live_state: 'recording' });
      expect(Video.create).toHaveBeenCalledTimes(1);
      expect(parts).toHaveLength(1);
      expect(recorder.recordingCount()).toBe(1);
    });

    test('Watch on a stream that is being recorded opens the recording and leaves it as it is', async () => {
      channels[0].record_live = true;
      await recorder.check();
      const row = await watch();
      expect(row).toBe(rows[0]);
      expect(row).toMatchObject({ live_watch: false, live_manual: false });
      expect(Video.create).toHaveBeenCalledTimes(1);
      expect(parts).toHaveLength(1);
    });

    test('Keep refuses what is not being watched', async () => {
      channels[0].record_live = true;
      await recorder.check();
      await expect(recorder.keep(rows[0].id)).rejects.toMatchObject({ status: 409 });
      await expect(recorder.keep(99)).rejects.toMatchObject({ status: 409 });
    });
  });
});
