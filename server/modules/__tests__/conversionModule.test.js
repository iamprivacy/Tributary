/* eslint-env jest */

// Converting downloaded videos: which videos can be converted, the one-at-a-time
// queue on the server (smaller resolution, audio only), and the re-fetch that
// tries the platform first and falls back to the server.
const fs = require('fs');
const os = require('os');
const path = require('path');

const mockLibrary = fs.mkdtempSync(path.join(os.tmpdir(), 'convert-'));

jest.mock('../../logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
// video_conversions as a list in memory, enough of the model for the module
jest.mock('../../models', () => {
  const store = [];
  let nextId = 1;
  const matches = (row, where = {}) => Object.entries(where)
    .every(([key, value]) => (Array.isArray(value) ? value.includes(row[key]) : row[key] === value));
  const saved = (fields) => {
    const row = { id: nextId++, token: null, old_path: null, old_size: null, ...fields };
    row.update = async (changes) => Object.assign(row, changes);
    store.push(row);
    return row;
  };
  return {
    Video: { findAll: jest.fn(), findByPk: jest.fn() },
    VideoConversion: {
      store,
      reset() { store.length = 0; nextId = 1; },
      findAll: async ({ where } = {}) => store.filter((row) => matches(row, where))
        .sort((a, b) => a.queued_at - b.queued_at || a.id - b.id),
      create: async (fields) => saved(fields),
      update: async (fields, { where }) => store.filter((row) => matches(row, where)).forEach((row) => Object.assign(row, fields)),
      destroy: async ({ where }) => {
        for (let i = store.length - 1; i >= 0; i -= 1) if (matches(store[i], where)) store.splice(i, 1);
      },
      findOrCreate: async ({ where, defaults }) => {
        const found = store.find((row) => matches(row, where));
        return found ? [found, false] : [saved({ ...where, ...defaults }), true];
      },
    },
  };
});
jest.mock('../configModule', () => ({ getConfig: jest.fn(() => ({})), directoryPath: mockLibrary }));
jest.mock('../messageEmitter', () => ({ emitMessage: jest.fn() }));
jest.mock('../live/recorderProcess', () => ({ start: jest.fn() }));
jest.mock('../resolutionTier', () => ({ probeVideoDimensions: jest.fn(async () => '1280x720') }));
jest.mock('../plexModule', () => ({ refreshLibrariesForSubfolders: jest.fn(async () => {}) }));
jest.mock('../mediaServers/libraryRefresh', () => ({ refreshAfterDownload: jest.fn(async () => {}) }));
jest.mock('../jobModule', () => ({ getAllJobs: jest.fn(() => ({})), onJobEnded: jest.fn() }));
jest.mock('../downloadModule', () => ({
  doGroupedManualDownloads: jest.fn(),
  getOverrideSettings: (job) => (job && job.data && job.data.overrideSettings) || {},
}));

const { Video, VideoConversion } = require('../../models');
const messageEmitter = require('../messageEmitter');
const recorderProcess = require('../live/recorderProcess');
const jobModule = require('../jobModule');
const downloadModule = require('../downloadModule');
const videoActivity = require('../download/videoActivity');
const { ConversionModule, skipReason } = require('../conversionModule');

const ID = 'dQw4w9WgXcQ';
let rows;
let converter;

function makeRow(fields) {
  const row = {
    id: 1, youtubeId: ID, youTubeVideoName: 'A video', removed: false, live_state: null,
    filePath: null, fileSize: 100, audioFilePath: null, audioFileSize: null,
    video_resolution: '1920x1080', video_url: null, last_downloaded_at: new Date(0),
    ...fields,
  };
  row.update = jest.fn(async (changes) => Object.assign(row, changes));
  rows.set(row.id, row);
  return row;
}

/** A video folder in the library with the given files; the first file's full path. */
function videoFolder(folder, files) {
  const dir = path.join(mockLibrary, 'Channel', folder);
  fs.mkdirSync(dir, { recursive: true });
  for (const file of files) fs.writeFileSync(path.join(dir, file), file);
  return path.join(dir, files[0]);
}

const answer = (exit, code = 0) => ({ child: { kill: jest.fn() }, done: Promise.resolve({ code, exit }) });
const finished = () => messageEmitter.emitMessage.mock.calls
  .filter((call) => call[3] === 'videoConversionFinished').map((call) => call[4]);

// Lets a conversion that just started reach its helper (it saves its state first)
async function ticks() {
  // a slow disk can hold it longer than a few ticks, so wait for the helper to start
  for (let i = 0; i < 500 && !recorderProcess.start.mock.calls.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function drain() {
  while (converter.running || converter.queue.length) await converter.idle;
}

beforeEach(() => {
  jest.clearAllMocks();
  fs.rmSync(path.join(mockLibrary, 'Channel'), { recursive: true, force: true });
  rows = new Map();
  Video.findByPk.mockImplementation(async (id) => rows.get(id) || null);
  Video.findAll.mockImplementation(async ({ where }) => where.id.map((id) => rows.get(id)).filter(Boolean));
  jobModule.getAllJobs.mockReturnValue({});
  videoActivity.entries.clear();
  VideoConversion.reset();
  converter = new ConversionModule();
});

afterAll(() => fs.rmSync(mockLibrary, { recursive: true, force: true }));

describe('skipReason', () => {
  test('says why a video cannot be converted, or null', () => {
    const file = `/lib/v [${ID}].mp4`;
    expect(skipReason(null, '720')).toBe('not-found');
    expect(skipReason(makeRow({ removed: true, filePath: file }), '720')).toBe('removed');
    expect(skipReason(makeRow({ filePath: null, audioFilePath: '/lib/v.mp3' }), 'audio')).toBe('no-video-file');
    expect(skipReason(makeRow({ filePath: file, live_state: 'recording' }), '720')).toBe('busy');
    expect(skipReason(makeRow({ filePath: file, video_resolution: '1280x720' }), '720')).toBe('too-small');
    expect(skipReason(makeRow({ filePath: file, video_resolution: '1280x720' }), 'audio')).toBeNull();
    expect(skipReason(makeRow({ filePath: `/lib/v [${ID}].mkv` }), '720', { local: true })).toBe('not-mp4');
    expect(skipReason(makeRow({ filePath: `/lib/v [${ID}].mkv` }), '720')).toBeNull();
    // A height that was never probed does not stop it; the helper leaves a small file alone
    expect(skipReason(makeRow({ filePath: file, video_resolution: '0x0' }), '720')).toBeNull();
    videoActivity.set('job-1', ID, 'queued');
    expect(skipReason(makeRow({ filePath: file }), '720')).toBe('busy');
  });
});

describe('converting on the server', () => {
  test('audio makes an MP3 beside the video, then removes the video', async () => {
    const video = videoFolder(`Channel - A video - ${ID}`, [`A video [${ID}].mp4`]);
    const row = makeRow({ filePath: video });
    const mp3 = video.replace(/\.mp4$/, '.mp3');
    recorderProcess.start.mockImplementation(() => {
      fs.writeFileSync(mp3, 'mp3');
      return answer({ duration: 2, size: 3 });
    });
    const result = await converter.convert({ videoIds: [1], target: 'audio' });
    expect(result).toEqual({ queued: [1], skipped: [] });
    await drain();
    expect(recorderProcess.start).toHaveBeenCalledWith(['audio', video, mp3], { script: 'clipcut.py' });
    expect(row).toMatchObject({ filePath: null, fileSize: null, video_resolution: null, audioFilePath: mp3, audioFileSize: 3 });
    expect(fs.existsSync(video)).toBe(false);
    expect(fs.existsSync(mp3)).toBe(true);
    expect(finished()).toEqual([expect.objectContaining({ videoId: 1, target: 'audio', oldSize: 100, newSize: 3, error: null })]);
    expect(videoActivity.isActive(ID)).toBe(false);
  });

  test('audio for a video that already has an MP3 only removes the video', async () => {
    const video = videoFolder(`Channel - A video - ${ID}`, [`A video [${ID}].mp4`, `A video [${ID}].mp3`]);
    const mp3 = video.replace(/\.mp4$/, '.mp3');
    const row = makeRow({ filePath: video, audioFilePath: mp3, audioFileSize: 2 });
    await converter.convert({ videoIds: [1], target: 'audio', local: false });
    await drain();
    expect(recorderProcess.start).not.toHaveBeenCalled();
    expect(downloadModule.doGroupedManualDownloads).not.toHaveBeenCalled();
    expect(row).toMatchObject({ filePath: null, audioFilePath: mp3 });
    expect(fs.existsSync(video)).toBe(false);
    expect(fs.readFileSync(mp3, 'utf8')).toBe(`A video [${ID}].mp3`);
  });

  test('audio for a row naming an MP3 that is gone makes the MP3 before removing the video', async () => {
    const video = videoFolder(`Channel - A video - ${ID}`, [`A video [${ID}].mp4`]);
    const mp3 = video.replace(/\.mp4$/, '.mp3');
    const row = makeRow({ filePath: video, audioFilePath: mp3, audioFileSize: 2 });
    recorderProcess.start.mockImplementation(() => {
      fs.writeFileSync(mp3, 'mp3');
      return answer({ duration: 2, size: 3 });
    });
    await converter.convert({ videoIds: [1], target: 'audio' });
    await drain();
    expect(recorderProcess.start).toHaveBeenCalledWith(['audio', video, mp3], { script: 'clipcut.py' });
    expect(row).toMatchObject({ filePath: null, audioFilePath: mp3, audioFileSize: 3 });
    expect(fs.existsSync(video)).toBe(false);
  });

  test('a shrink that changed nothing says so', async () => {
    makeRow({ filePath: '/lib/v.mp4', video_resolution: '0x0' });
    recorderProcess.start.mockReturnValue(answer({ changed: false, height: 360, size: 100 }));
    await converter.convert({ videoIds: [1], target: '720', local: true });
    await drain();
    expect(finished()).toEqual([expect.objectContaining({ unchanged: true, larger: false, error: null })]);
  });

  test('a shrink that would have made the file bigger keeps the original and says so', async () => {
    const row = makeRow({ filePath: '/lib/v.mp4', fileSize: 100, video_resolution: '854x480' });
    recorderProcess.start.mockReturnValue(answer({ changed: false, larger: true, height: 480, size: 100 }));
    await converter.convert({ videoIds: [1], target: '360', local: true });
    await drain();
    expect(row).toMatchObject({ fileSize: 100, video_resolution: '854x480' });
    expect(finished()).toEqual([expect.objectContaining({ unchanged: true, larger: true, error: null })]);
  });

  test('a smaller resolution here re-encodes the file and updates the row', async () => {
    const video = videoFolder(`Channel - A video - ${ID}`, [`A video [${ID}].mp4`]);
    const row = makeRow({ filePath: video });
    recorderProcess.start.mockReturnValue(answer({ changed: true, height: 720, size: 40, hardwareFallback: null }));
    await converter.convert({ videoIds: [1], target: '720', local: true });
    await drain();
    expect(recorderProcess.start).toHaveBeenCalledWith(['shrink', video, '720'], { script: 'clipcut.py' });
    expect(row).toMatchObject({ fileSize: 40, video_resolution: '1280x720' });
    expect(finished()).toEqual([expect.objectContaining({ oldSize: 100, newSize: 40, error: null })]);
  });

  test('conversions run one at a time', async () => {
    makeRow({ id: 1, youtubeId: 'aaaaaaaaaaa', filePath: '/lib/a [aaaaaaaaaaa].mp4' });
    makeRow({ id: 2, youtubeId: 'bbbbbbbbbbb', filePath: '/lib/b [bbbbbbbbbbb].mp4' });
    let release;
    recorderProcess.start
      .mockReturnValueOnce({ child: { kill: jest.fn() }, done: new Promise((resolve) => { release = resolve; }) })
      .mockReturnValueOnce(answer({ changed: false }));
    await converter.convert({ videoIds: [1, 2], target: '720', local: true });
    await ticks();
    expect(recorderProcess.start).toHaveBeenCalledTimes(1);
    expect(videoActivity.snapshot().videos).toMatchObject({
      aaaaaaaaaaa: { state: 'converting' }, bbbbbbbbbbb: { state: 'queued' },
    });
    release({ code: 0, exit: { changed: false } });
    await drain();
    expect(recorderProcess.start).toHaveBeenCalledTimes(2);
  });

  test('a failed conversion keeps the original and says why', async () => {
    const video = videoFolder(`Channel - A video - ${ID}`, [`A video [${ID}].mp4`]);
    const row = makeRow({ filePath: video });
    recorderProcess.start.mockReturnValue(answer({ error: 'Conversion failed' }, 1));
    await converter.convert({ videoIds: [1], target: 'audio' });
    await drain();
    expect(row.update).not.toHaveBeenCalled();
    expect(fs.existsSync(video)).toBe(true);
    expect(finished()).toEqual([expect.objectContaining({ error: 'Conversion failed' })]);
  });

  test('videos that cannot be converted are skipped with the reason', async () => {
    makeRow({ id: 1, filePath: '/lib/v.mp4', video_resolution: '854x480' });
    makeRow({ id: 2, youtubeId: 'bbbbbbbbbbb', filePath: null, audioFilePath: '/lib/b.mp3' });
    const result = await converter.convert({ videoIds: [1, 2, 3], target: '720', local: true });
    expect(result).toEqual({ queued: [], skipped: [
      { id: 1, reason: 'too-small' }, { id: 2, reason: 'no-video-file' }, { id: 3, reason: 'not-found' },
    ] });
  });
});

describe('fetching the smaller version first', () => {
  // The download job carries the request's token in its data until it ends
  function startJobs() {
    downloadModule.doGroupedManualDownloads.mockImplementation(async ({ body }) => {
      const jobs = jobModule.getAllJobs();
      jobModule.getAllJobs.mockReturnValue({ ...jobs, [`job-${Object.keys(jobs).length + 1}`]: { data: body } });
      return { acceptedIds: [], alreadyActiveIds: [] };
    });
  }
  async function endJobs() {
    const ids = Object.keys(jobModule.getAllJobs());
    jobModule.getAllJobs.mockReturnValue({});
    for (const jobId of ids) await converter.handleJobEnded({ jobId });
    await drain();
  }

  test('asks for the resolution again, MP3 too when the video has one', async () => {
    startJobs();
    makeRow({ id: 1, filePath: '/lib/a.mp4' });
    makeRow({ id: 2, youtubeId: 'bbbbbbbbbbb', filePath: '/lib/b.mp4', audioFilePath: '/lib/b.mp3', video_url: 'https://kick.com/x/videos/b' });
    const result = await converter.convert({ videoIds: [1, 2], target: '720' });
    expect(result).toEqual({ queued: [1, 2], skipped: [] });
    const bodies = downloadModule.doGroupedManualDownloads.mock.calls.map(([request]) => request.body);
    expect(bodies).toEqual([
      { urls: [`https://www.youtube.com/watch?v=${ID}`], overrideSettings: expect.objectContaining({ resolution: '720', allowRedownload: true, audioFormat: null }) },
      { urls: ['https://kick.com/x/videos/b'], overrideSettings: expect.objectContaining({ resolution: '720', allowRedownload: true, audioFormat: 'video_mp3' }) },
    ]);
    expect(bodies[0].overrideSettings.convert.token).toBe(bodies[1].overrideSettings.convert.token);
    expect(recorderProcess.start).not.toHaveBeenCalled();
  });

  test('a copy that landed under a new name replaces the old one, and the MP3 elsewhere stays', async () => {
    startJobs();
    const old = videoFolder(`Channel - Old title - ${ID}`, [`Old title [${ID}].mp4`, `Old title [${ID}].nfo`, `Old title [${ID}].jpg`]);
    const mp3 = videoFolder('Audio', [`Old title [${ID}].mp3`]);
    const row = makeRow({ filePath: old, audioFilePath: mp3 });
    await converter.convert({ videoIds: [1], target: '720' });
    const fresh = videoFolder(`Channel - New title - ${ID}`, [`New title [${ID}].mp4`]);
    Object.assign(row, { filePath: fresh, fileSize: 40, video_resolution: '1280x720', last_downloaded_at: new Date(Date.now() + 1000) });
    await endJobs();
    expect(fs.existsSync(path.dirname(old))).toBe(false);
    expect(fs.existsSync(fresh) && fs.existsSync(mp3)).toBe(true);
    expect(recorderProcess.start).not.toHaveBeenCalled();
    expect(finished()).toEqual([expect.objectContaining({ oldSize: 100, newSize: 40, error: null })]);
  });

  test('in a shared folder only the old video and its own sidecars go', async () => {
    startJobs();
    const old = videoFolder('Flat', [`Old [${ID}].mp4`, `Old [${ID}].nfo`, 'Other [bbbbbbbbbbb].mp4']);
    const row = makeRow({ filePath: old });
    await converter.convert({ videoIds: [1], target: '720' });
    const fresh = path.join(path.dirname(old), `New [${ID}].mp4`);
    fs.writeFileSync(fresh, 'new');
    Object.assign(row, { filePath: fresh, video_resolution: '1280x720', last_downloaded_at: new Date(Date.now() + 1000) });
    await endJobs();
    expect(fs.readdirSync(path.dirname(old)).sort()).toEqual([`New [${ID}].mp4`, 'Other [bbbbbbbbbbb].mp4']);
  });

  test('the same size sent again is re-encoded here', async () => {
    startJobs();
    const row = makeRow({ filePath: '/lib/v.mp4' });
    await converter.convert({ videoIds: [1], target: '720' });
    row.last_downloaded_at = new Date(Date.now() + 1000);
    recorderProcess.start.mockReturnValue(answer({ changed: true, height: 720, size: 40 }));
    await endJobs();
    expect(recorderProcess.start).toHaveBeenCalledWith(['shrink', '/lib/v.mp4', '720'], { script: 'clipcut.py' });
  });

  test('a video that could not be downloaded is re-encoded here from the original', async () => {
    startJobs();
    makeRow({ filePath: '/lib/v.mp4' });
    await converter.convert({ videoIds: [1], target: '480' });
    recorderProcess.start.mockReturnValue(answer({ changed: true, height: 480, size: 30 }));
    await endJobs();
    expect(recorderProcess.start).toHaveBeenCalledWith(['shrink', '/lib/v.mp4', '480'], { script: 'clipcut.py' });
  });

  test('a retry job carrying the request is waited for before falling back', async () => {
    startJobs();
    const row = makeRow({ filePath: '/lib/v.mp4' });
    await converter.convert({ videoIds: [1], target: '720' });
    const [first] = Object.entries(jobModule.getAllJobs());
    // The first job ends and a retry made from it is still queued
    jobModule.getAllJobs.mockReturnValue({ 'job-retry': first[1] });
    await converter.handleJobEnded({ jobId: first[0] });
    expect(recorderProcess.start).not.toHaveBeenCalled();
    Object.assign(row, { video_resolution: '1280x720', last_downloaded_at: new Date(Date.now() + 1000) });
    await endJobs();
    expect(recorderProcess.start).not.toHaveBeenCalled();
    expect(finished()).toEqual([expect.objectContaining({ error: null })]);
  });

  test('a YouTube video goes back to its channel, as the Videos page re-download does', async () => {
    startJobs();
    makeRow({ filePath: '/lib/a.mp4', channel_id: 'UCAAAAAAAAAAAAAAAAAAAAAA' });
    await converter.convert({ videoIds: [1], target: '720' });
    expect(downloadModule.doGroupedManualDownloads.mock.calls[0][0].body.videoChannelMap)
      .toEqual({ [ID]: 'UCAAAAAAAAAAAAAAAAAAAAAA' });
  });

  test('a recorded stream is never fetched again, only converted here', async () => {
    startJobs();
    makeRow({ filePath: '/lib/live.mp4', origin: 'live', live_state: 'completed' });
    recorderProcess.start.mockReturnValue(answer({ changed: true, height: 720, size: 40 }));
    const result = await converter.convert({ videoIds: [1], target: '720' });
    expect(result).toEqual({ queued: [1], skipped: [] });
    await drain();
    expect(downloadModule.doGroupedManualDownloads).not.toHaveBeenCalled();
    expect(recorderProcess.start).toHaveBeenCalledWith(['shrink', '/lib/live.mp4', '720'], { script: 'clipcut.py' });
  });

  test('a video being fetched again is busy until it settles', async () => {
    startJobs();
    const row = makeRow({ youtubeId: 'clip_01', filePath: '/lib/clip [clip_01].mp4', video_url: 'https://kick.com/x/clips/clip_01' });
    await converter.convert({ videoIds: [1], target: '720' });
    expect(skipReason(row, '480')).toBe('busy');
    Object.assign(row, { video_resolution: '1280x720', last_downloaded_at: new Date(Date.now() + 1000) });
    await endJobs();
    expect(videoActivity.isActive('clip_01')).toBe(false);
  });

  test('a video already downloading is skipped as busy', async () => {
    downloadModule.doGroupedManualDownloads.mockResolvedValue({ acceptedIds: [], alreadyActiveIds: [ID] });
    makeRow({ filePath: '/lib/v.mp4' });
    const result = await converter.convert({ videoIds: [1], target: '720' });
    expect(result).toEqual({ queued: [], skipped: [{ id: 1, reason: 'busy' }] });
    await drain();
    expect(recorderProcess.start).not.toHaveBeenCalled();
  });
});

describe('a restart', () => {
  const saved = (fields) => VideoConversion.create({ target: '720', queued_at: new Date(), ...fields });

  test('every conversion under way is saved until it ends', async () => {
    makeRow({ id: 1, youtubeId: 'aaaaaaaaaaa', filePath: '/lib/a [aaaaaaaaaaa].mp4' });
    makeRow({ id: 2, youtubeId: 'bbbbbbbbbbb', filePath: '/lib/b [bbbbbbbbbbb].mp4' });
    let release;
    recorderProcess.start
      .mockReturnValueOnce({ child: { kill: jest.fn() }, done: new Promise((resolve) => { release = resolve; }) })
      .mockReturnValueOnce(answer({ changed: true, height: 720, size: 40 }));
    await converter.convert({ videoIds: [1, 2], target: '720', local: true });
    await ticks();
    expect(VideoConversion.store.map((row) => [row.video_id, row.state])).toEqual([[1, 'converting'], [2, 'queued']]);
    release({ code: 0, exit: { changed: true, height: 720, size: 40 } });
    await drain();
    expect(VideoConversion.store).toEqual([]);
  });

  test('picks up the conversions saved before it, in order', async () => {
    makeRow({ id: 1, youtubeId: 'aaaaaaaaaaa', filePath: '/lib/a [aaaaaaaaaaa].mp4' });
    makeRow({ id: 2, youtubeId: 'bbbbbbbbbbb', filePath: '/lib/b [bbbbbbbbbbb].mp4' });
    await saved({ video_id: 1, youtube_id: 'aaaaaaaaaaa', state: 'converting', old_size: 500, queued_at: new Date(1000) });
    await saved({ video_id: 2, youtube_id: 'bbbbbbbbbbb', state: 'queued', target: 'audio', queued_at: new Date(2000) });
    recorderProcess.start.mockReturnValue(answer({ changed: true, height: 720, size: 40 }));
    await converter.resume();
    await drain();
    expect(recorderProcess.start.mock.calls.map(([args]) => args[0])).toEqual(['shrink', 'audio']);
    expect(finished()[0]).toEqual(expect.objectContaining({ videoId: 1, oldSize: 500, error: null }));
    expect(VideoConversion.store).toEqual([]);
  });

  test('a conversion stopped by shutting down stays saved, without an error', async () => {
    makeRow({ filePath: '/lib/v.mp4' });
    let release;
    recorderProcess.start.mockReturnValue({ child: { kill: jest.fn() }, done: new Promise((resolve) => { release = resolve; }) });
    await converter.convert({ videoIds: [1], target: '720', local: true });
    await ticks();
    converter.shutdown();
    release({ code: 1, exit: { error: 'Stopped' } });
    await drain();
    expect(VideoConversion.store.map((row) => row.state)).toEqual(['converting']);
    expect(finished()).toEqual([]);
  });

  test('a re-fetch saved before it waits for its resumed job', async () => {
    const row = makeRow({ filePath: '/lib/v.mp4' });
    await saved({ video_id: 1, youtube_id: ID, state: 'fetching', token: 't-1', old_size: 100, queued_at: new Date(1000) });
    jobModule.getAllJobs.mockReturnValue({ 'job-2': { data: { overrideSettings: { convert: { token: 't-1' } } } } });
    await converter.resume();
    expect(recorderProcess.start).not.toHaveBeenCalled();
    expect(videoActivity.isActive(ID)).toBe(true);
    Object.assign(row, { video_resolution: '1280x720', fileSize: 40, last_downloaded_at: new Date() });
    jobModule.getAllJobs.mockReturnValue({});
    await converter.handleJobEnded({ jobId: 'job-2' });
    expect(recorderProcess.start).not.toHaveBeenCalled();
    expect(finished()).toEqual([expect.objectContaining({ oldSize: 100, newSize: 40, error: null })]);
    expect(VideoConversion.store).toEqual([]);
    expect(videoActivity.isActive(ID)).toBe(false);
  });

  test('a re-fetch whose job did not come back is converted here', async () => {
    makeRow({ filePath: '/lib/v.mp4' });
    await saved({ video_id: 1, youtube_id: ID, state: 'fetching', token: 't-1', queued_at: new Date(1000) });
    recorderProcess.start.mockReturnValue(answer({ changed: true, height: 720, size: 40 }));
    await converter.resume();
    await drain();
    expect(recorderProcess.start).toHaveBeenCalledWith(['shrink', '/lib/v.mp4', '720'], { script: 'clipcut.py' });
    expect(VideoConversion.store).toEqual([]);
  });

  test('a job that ended in an error but kept its data is not waited for', async () => {
    makeRow({ filePath: '/lib/v.mp4' });
    await saved({ video_id: 1, youtube_id: ID, state: 'fetching', token: 't-1', queued_at: new Date(1000) });
    jobModule.getAllJobs.mockReturnValue({ 'job-2': { status: 'Error', data: { overrideSettings: { convert: { token: 't-1' } } } } });
    recorderProcess.start.mockReturnValue(answer({ changed: true, height: 720, size: 40 }));
    await converter.handleJobEnded({ jobId: 'job-2' });
    await drain();
    expect(recorderProcess.start).toHaveBeenCalledWith(['shrink', '/lib/v.mp4', '720'], { script: 'clipcut.py' });
  });

  test('a download that ended in the second the conversion was queued is the earlier one', async () => {
    makeRow({ filePath: '/lib/v.mp4', video_resolution: '854x480', last_downloaded_at: new Date(5000) });
    await saved({ video_id: 1, youtube_id: ID, state: 'fetching', token: 't-1', queued_at: new Date(5000) });
    jobModule.getAllJobs.mockReturnValue({ 'job-2': { data: { overrideSettings: { convert: { token: 't-1' } } } } });
    await converter.resume();
    expect(VideoConversion.store.map((row) => row.state)).toEqual(['fetching']);
    expect(recorderProcess.start).not.toHaveBeenCalled();
  });

  test('a video with a saved conversion is busy, even before the restart picks it up', async () => {
    makeRow({ filePath: '/lib/v.mp4' });
    await saved({ video_id: 1, youtube_id: ID, state: 'queued' });
    const result = await converter.convert({ videoIds: [1], target: '480', local: true });
    expect(result).toEqual({ queued: [], skipped: [{ id: 1, reason: 'busy' }] });
  });
});
