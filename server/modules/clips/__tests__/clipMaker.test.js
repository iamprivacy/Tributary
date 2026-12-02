/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('../../../logger');
jest.mock('../../../models', () => ({ Channel: {}, Clip: {}, Video: {} }));
jest.mock('child_process', () => ({ execFile: jest.fn() }));
jest.mock('../../live/recorderProcess', () => ({ start: jest.fn() }));
jest.mock('../../live/liveRecorder', () => ({ workDir: jest.fn(), showFolder: jest.fn(), previewSeconds: jest.fn() }));
jest.mock('../../storageGuard', () => ({
  assertDownloadsAllowed: jest.fn(),
  isPausedError: jest.fn((err) => Boolean(err && err.code === 'DOWNLOADS_PAUSED')),
}));
jest.mock('../../mediaServers/libraryRefresh', () => ({ refreshAfterDownload: jest.fn(), refreshAfterFile: jest.fn() }));
jest.mock('../../messageEmitter', () => ({ emitMessage: jest.fn() }));
jest.mock('../../configModule', () => ({
  directoryPath: '',
  config: {},
  getConfig() { return this.config; },
}));

const { execFile } = require('child_process');
const { Channel, Clip, Video } = require('../../../models');
const recorderProcess = require('../../live/recorderProcess');
const liveRecorder = require('../../live/liveRecorder');
const storageGuard = require('../../storageGuard');
const libraryRefresh = require('../../mediaServers/libraryRefresh');
const MessageEmitter = require('../../messageEmitter');
const configModule = require('../../configModule');
const { ClipMaker, RESTARTED } = require('../clipMaker');

let base;
let outside;
let clips; // clip rows
let videos;
let cuts; // one per clipcut.py run: {args, child, finish(code, exit)}
let maker;
let nextClipId;

const until = async (check) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 2));
  expect(check()).toBe(true);
};

function row(store, data) {
  const item = { ...data };
  item.update = jest.fn(async (changes) => Object.assign(item, changes));
  item.destroy = jest.fn(async () => store.splice(store.indexOf(item), 1));
  store.push(item);
  return item;
}

function matches(item, where) {
  return Object.entries(where).every(([key, value]) => (Array.isArray(value) ? value.includes(item[key]) : item[key] === value));
}

function video(overrides) {
  return row(videos, {
    id: videos.length + 1, youtubeId: 'abc123def45', youTubeVideoName: 'Me', youTubeChannelName: 'Guy',
    channel_id: 'UCguy', filePath: path.join(base, 'Guy', 'Me.mp4'), duration: 19, live_state: null, ...overrides,
  });
}

// What clipcut.py writes before it answers
function writeOutputs(args) {
  fs.writeFileSync(args[2], 'clip');
  const thumb = args[args.indexOf('--thumbnail') + 1];
  fs.writeFileSync(thumb, 'jpg');
  return { duration: 4.2, size: 4, thumbnail: thumb, hardwareFallback: null };
}

const succeed = (cut) => cut.finish(0, writeOutputs(cut.args));
const errorOf = (promise) => promise.then(() => null, (err) => ({ status: err.status, message: err.message }));

beforeAll(() => {
  base = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'clips-'));
  outside = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'elsewhere-'));
  configModule.directoryPath = base;
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

beforeEach(() => {
  jest.clearAllMocks();
  fs.rmSync(base, { recursive: true, force: true });
  fs.mkdirSync(path.join(base, 'Guy'), { recursive: true });
  fs.writeFileSync(path.join(base, 'Guy', 'Me.mp4'), 'video');
  configModule.config = {};
  clips = [];
  nextClipId = 1;
  videos = [];
  cuts = [];
  Clip.create = jest.fn(async (data) => row(clips, { id: nextClipId++, file_path: null, ...data }));
  Clip.findByPk = jest.fn(async (id) => clips.find((c) => c.id === id) || null);
  Clip.update = jest.fn(async (changes, { where }) => {
    const hit = clips.filter((c) => matches(c, where));
    hit.forEach((c) => Object.assign(c, changes));
    return [hit.length];
  });
  Video.findByPk = jest.fn(async (id) => videos.find((v) => v.id === id) || null);
  Video.findAll = jest.fn(async ({ where }) => videos.filter((v) => matches(v, where)));
  Channel.findOne = jest.fn(async () => ({ channel_id: 'UCguy', uploader: 'Guy' }));
  Channel.findAll = jest.fn(async () => [{ channel_id: 'UCguy', uploader: 'Guy' }]);
  execFile.mockImplementation((cmd, args, options, callback) => callback(null, '20.000000\n'));
  liveRecorder.workDir.mockImplementation((id) => path.join(base, '.recordings', String(id)));
  liveRecorder.showFolder.mockImplementation((channel) => path.join(base, channel.uploader));
  liveRecorder.previewSeconds.mockResolvedValue(null);
  storageGuard.assertDownloadsAllowed.mockResolvedValue();
  recorderProcess.start.mockImplementation((args, options) => {
    let finish;
    const done = new Promise((resolve) => { finish = (code, exit) => resolve({ code, exit }); });
    const child = { exitCode: null, signalCode: null, kill: jest.fn() };
    cuts.push({ args, options, child, finish });
    return { child, done };
  });
  maker = new ClipMaker();
});

describe('clipMaker.make checks', () => {
  test('bad input is refused with main\'s messages and statuses', async () => {
    const v = video();
    const cases = [
      [{ start: 'x', end: 5 }, 400, 'start and end must be numbers of seconds'],
      [{ start: null, end: 5 }, 400, 'start and end must be numbers of seconds'],
      [{ start: -1, end: 5 }, 400, 'start must be zero or more seconds'],
      [{ start: 5, end: 5.2 }, 400, 'The out point must be after the in point'],
      [{ start: 0, end: 5, title: 3 }, 400, 'title must be text'],
      [{ start: 30, end: 40 }, 400, 'The in point is past the end of the video (0:20)'],
      [{ start: 19.8, end: 25 }, 400, 'The clip is too short'],
    ];
    for (const [input, status, message] of cases) {
      expect(await errorOf(maker.make(v, input))).toEqual({ status, message });
    }
    expect(await errorOf(maker.make(video({ filePath: null }), { start: 0, end: 5 })))
      .toEqual({ status: 409, message: 'This video has no file to clip' });
    expect((await errorOf(maker.make(video({ filePath: null, live_state: 'recording' }), { start: 0, end: 5 }))).message)
      .toMatch(/^This stream has no preview to clip yet/);
    expect(Clip.create).not.toHaveBeenCalled();
  });

  test('paused downloads refuse a clip with 409 and the reason', async () => {
    storageGuard.assertDownloadsAllowed.mockRejectedValue(
      Object.assign(new Error('Downloads are paused: free space is low'), { code: 'DOWNLOADS_PAUSED' }));
    expect(await errorOf(maker.make(video(), { start: 0, end: 5 })))
      .toEqual({ status: 409, message: 'Downloads are paused: free space is low' });
  });
});

describe('clipMaker cutting', () => {
  test('a download of an unsubscribed channel (no channel id) can be clipped', async () => {
    const clip = await maker.make(video({ channel_id: null }), { start: 2, end: 6 });
    expect(clip).toMatchObject({ channel_id: null, video_id: 1, status: 'making' });
    await until(() => cuts.length === 1);
    succeed(cuts[0]);
    await maker.runs.get(1);
  });

  test('an instant clip of a file is cut, moved into Other with its thumbnail, and announced', async () => {
    const clip = await maker.make(video(), { start: 2, end: 6 });
    expect(clip).toMatchObject({ channel_id: 'UCguy', video_id: 1, title: 'Me at 0:02', status: 'making', exact: false, duration: 4 });
    await until(() => cuts.length === 1);
    const temp = path.join(base, '.recordings', 'clips');
    expect(cuts[0].options).toEqual({ script: 'clipcut.py' });
    expect(cuts[0].args).toEqual(['cut', path.join(base, 'Guy', 'Me.mp4'), path.join(temp, '1.mp4'), '2', '6',
      '--title', 'Me at 0:02', '--thumbnail', path.join(temp, '1.jpg')]);
    succeed(cuts[0]);
    await maker.runs.get(1);
    // The title is sanitized like a yt-dlp file name
    const target = path.join(base, 'Guy', 'Other', 'Me at 0#02 [clip-1].mp4');
    expect(fs.readFileSync(target, 'utf8')).toBe('clip');
    expect(fs.existsSync(path.join(base, 'Guy', 'Other', 'Me at 0#02 [clip-1].jpg'))).toBe(true);
    expect(fs.readdirSync(temp)).toEqual([]);
    expect(clips[0]).toMatchObject({ status: 'ready', file_path: target, file_size: 4, duration: 4.2 });
    expect(libraryRefresh.refreshAfterFile).toHaveBeenCalledWith(target, { force: true });
    expect(MessageEmitter.emitMessage).toHaveBeenCalledWith('broadcast', null, 'clips', 'clipsUpdated', { clipId: 1, status: 'ready' });
  });

  test('exact cuts pass --exact, and --hardware only with hardwareEncoding on; audio files are exact m4a', async () => {
    await maker.make(video(), { start: 0, end: 4, exact: true });
    await until(() => cuts.length === 1);
    expect(cuts[0].args).toContain('--exact');
    expect(cuts[0].args).not.toContain('--hardware');
    succeed(cuts[0]);
    await maker.runs.get(1);

    configModule.config.hardwareEncoding = true;
    await maker.make(video(), { start: 0, end: 4, exact: true });
    await until(() => cuts.length === 2);
    expect(cuts[1].args).toContain('--hardware');
    succeed(cuts[1]);
    await maker.runs.get(2);

    fs.writeFileSync(path.join(base, 'Guy', 'Talk.m4a'), 'audio');
    const clip = await maker.make(video({ filePath: path.join(base, 'Guy', 'Talk.m4a') }), { start: 0, end: 4, title: 'Bit' });
    expect(clip.exact).toBe(true);
    await until(() => cuts.length === 3);
    expect(cuts[2].args.slice(0, 3)).toEqual(['cut', path.join(base, 'Guy', 'Talk.m4a'), path.join(base, '.recordings', 'clips', '3.m4a')]);
    expect(cuts[2].args).toEqual(expect.arrayContaining(['--exact', '--audio']));
    expect(cuts[2].args).not.toContain('--hardware');
    succeed(cuts[2]);
    await maker.runs.get(3);
    expect(clips[2].file_path).toBe(path.join(base, 'Guy', 'Other', 'Bit [clip-3].m4a'));
  });

  test('a cut the helper ran on the CPU despite hardware encoding logs one warning with the reason', async () => {
    const logger = require('../../../logger');
    configModule.config.hardwareEncoding = true;
    await maker.make(video(), { start: 0, end: 4, exact: true });
    await until(() => cuts.length === 1);
    cuts[0].finish(0, { ...writeOutputs(cuts[0].args), hardwareFallback: 'No graphics device: pass /dev/dri to the container' });
    await maker.runs.get(1);
    const warned = logger.warn.mock.calls.filter(([, text]) => /Hardware encoding was asked for but not used/.test(text));
    expect(warned).toHaveLength(1);
    expect(warned[0][0].error).toBe('No graphics device: pass /dev/dri to the container');
  });

  test('a clip of a recording reads the preview and holds the save until its cut ends', async () => {
    liveRecorder.previewSeconds.mockResolvedValue(30);
    const v = video({ filePath: null, live_state: 'recording' });
    await maker.make(v, { start: 10, end: 20 });
    expect(maker.cuttingFromPreview(v.id)).toBe(true);
    expect(maker.cuttingFromPreview(99)).toBe(false);
    await until(() => cuts.length === 1);
    expect(cuts[0].args[1]).toBe('-');
    expect(cuts[0].args.slice(-2)).toEqual(['--live', path.join(base, '.recordings', String(v.id))]);
    succeed(cuts[0]);
    await maker.runs.get(1);
    expect(maker.cuttingFromPreview(v.id)).toBe(false);
    expect(clips[0].status).toBe('ready');
  });

  test('a preview gone by its turn is cut from the saved file, 2 s longer', async () => {
    liveRecorder.previewSeconds.mockResolvedValue(30);
    const v = video({ filePath: null, live_state: 'saving' });
    await maker.make(v, { start: 10, end: 20 });
    await until(() => cuts.length === 1);
    Object.assign(v, { filePath: path.join(base, 'Guy', 'Me.mp4'), live_state: 'completed' });
    cuts[0].finish(1, { error: 'preview-gone' });
    await until(() => cuts.length === 2);
    expect(cuts[1].args.slice(1, 5)).toEqual([path.join(base, 'Guy', 'Me.mp4'), path.join(base, '.recordings', 'clips', '1.mp4'), '10', '22']);
    expect(cuts[1].args).not.toContain('--live');
    succeed(cuts[1]);
    await maker.runs.get(1);
    expect(clips[0].status).toBe('ready');
  });

  test('a clipcut error fails the clip with its message', async () => {
    await maker.make(video(), { start: 0, end: 4 });
    await until(() => cuts.length === 1);
    cuts[0].finish(1, { error: 'The cut came out empty' });
    await maker.runs.get(1);
    expect(clips[0]).toMatchObject({ status: 'failed', error_message: 'The cut came out empty' });
    expect(MessageEmitter.emitMessage).toHaveBeenCalledWith('broadcast', null, 'clips', 'clipsUpdated', { clipId: 1, status: 'failed' });
  });

  test('deleting a clip being made kills its cut and leaves no temp file', async () => {
    await maker.make(video(), { start: 0, end: 4 });
    await until(() => cuts.length === 1);
    fs.writeFileSync(path.join(base, '.recordings', 'clips', '1.mp4'), 'half');
    cuts[0].child.kill.mockImplementation(() => cuts[0].finish(1, { error: 'Stopped' }));
    expect(await maker.delete(1)).toBe(true);
    expect(cuts[0].child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(fs.readdirSync(path.join(base, '.recordings', 'clips'))).toEqual([]);
    expect(clips).toHaveLength(0);
    expect(fs.existsSync(path.join(base, 'Guy', 'Other'))).toBe(false);
  });

  test('deleting a clip still waiting for its slot does not wait for the running cut', async () => {
    await maker.make(video(), { start: 0, end: 4, exact: true });
    await until(() => cuts.length === 1);
    // Queued behind the running encode
    await maker.make(video(), { start: 0, end: 4, exact: true });
    await until(() => maker.encodes.waiters.length === 1);
    expect(await maker.delete(2)).toBe(true);
    // Deleted before its run reached the queue
    await maker.make(video(), { start: 0, end: 4, exact: true });
    expect(await maker.delete(3)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(cuts).toHaveLength(1);
    expect(cuts[0].child.kill).not.toHaveBeenCalled();
    expect(clips.map((c) => c.id)).toEqual([1]);
    succeed(cuts[0]);
    await maker.runs.get(1);
    expect(clips[0].status).toBe('ready');
    // The slot went back once, not once per dropped waiter
    expect(maker.encodes.free).toBe(1);
  });

  test('four instant clips run three at a time; an exact one waits for the encode slot alone', async () => {
    for (let i = 0; i < 4; i++) await maker.make(video(), { start: i, end: i + 2 });
    await until(() => cuts.length === 3);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(cuts).toHaveLength(3);
    succeed(cuts[0]);
    await until(() => cuts.length === 4);
    cuts.slice(1).forEach(succeed);
    await Promise.all([...maker.runs.values()]);

    await maker.make(video(), { start: 0, end: 2, exact: true });
    await maker.make(video(), { start: 0, end: 2, exact: true });
    await until(() => cuts.length === 5);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(cuts).toHaveLength(5);
    succeed(cuts[4]);
    await until(() => cuts.length === 6);
    succeed(cuts[5]);
    await Promise.all([...maker.runs.values()]);
    expect(clips.every((c) => c.status === 'ready')).toBe(true);
  });
});

describe('clipMaker housekeeping', () => {
  test('sweep fails the clips a stop interrupted and empties the temp folder', async () => {
    row(clips, { id: 1, status: 'making' });
    row(clips, { id: 2, status: 'ready' });
    fs.mkdirSync(path.join(base, '.recordings', 'clips'), { recursive: true });
    fs.writeFileSync(path.join(base, '.recordings', 'clips', '1.mp4'), 'half');
    await maker.sweep();
    expect(clips[0]).toMatchObject({ status: 'failed', error_message: RESTARTED });
    expect(clips[1].status).toBe('ready');
    expect(fs.existsSync(path.join(base, '.recordings', 'clips'))).toBe(false);
  });

  test('delete refuses a file outside the downloads folder and removes one inside', async () => {
    const stray = path.join(outside, 'x [clip-1].mp4');
    fs.writeFileSync(stray, 'x');
    row(clips, { id: 1, status: 'ready', file_path: stray });
    expect(await errorOf(maker.delete(1))).toEqual({ status: 403, message: 'Access denied' });
    expect(fs.existsSync(stray)).toBe(true);
    expect(clips).toHaveLength(1);

    const inside = path.join(base, 'Guy', 'Other', 'x [clip-2].mp4');
    fs.mkdirSync(path.dirname(inside), { recursive: true });
    fs.writeFileSync(inside, 'x');
    fs.writeFileSync(inside.replace(/\.mp4$/, '.jpg'), 'x');
    row(clips, { id: 2, status: 'ready', file_path: inside });
    expect(await maker.delete(2)).toBe(true);
    expect(fs.readdirSync(path.dirname(inside))).toEqual([]);
    expect(await maker.delete(2)).toBe(false);
  });

  test('toJson names the channel and the video, and drops the id of a video that is gone', async () => {
    video();
    row(clips, { id: 1, channel_id: 'UCguy', video_id: 1, title: 'A', start_seconds: 1, end_seconds: 3, exact: 0,
      status: 'ready', file_size: '1234', created_at: new Date('2026-12-01T10:00:00Z') });
    row(clips, { id: 2, channel_id: 'UCguy', video_id: 9, title: 'B', status: 'failed' });
    const [a, b] = await maker.toJson(clips);
    expect(a).toMatchObject({ id: 1, channelName: 'Guy', videoId: 1, videoTitle: 'Me', exact: false, fileSize: 1234,
      createdAt: '2026-12-01T10:00:00.000Z', startSeconds: 1, endSeconds: 3 });
    expect(b).toMatchObject({ videoId: null, videoTitle: null });
    expect(clips[1].video_id).toBeNull();
  });
});
