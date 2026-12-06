/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const express = require('express');
const supertest = require('supertest');

jest.mock('../../logger');
jest.mock('../../models', () => ({ Channel: {}, Clip: {}, Video: {} }));
jest.mock('../../modules/configModule', () => ({ config: {}, getConfig() { return this.config; } }));

const { Channel, Clip, Video } = require('../../models');
const configModule = require('../../modules/configModule');
const createClipRoutes = require('../clips');

let base;
let videos;
let clipMaker;
let liveRecorder;
let previewQuality;
let soundLevels;

beforeAll(() => {
  base = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'clip-routes-'));
  fs.mkdirSync(path.join(base, '.recordings', '5', 'preview'), { recursive: true });
  fs.writeFileSync(path.join(base, '.recordings', '5', 'preview', 'index.m3u8'),
    '#EXTM3U\n#EXT-X-PLAYLIST-TYPE:EVENT\n#EXTINF:2.000,\np001_00000.ts\n');
  fs.writeFileSync(path.join(base, '.recordings', '5', 'preview', 'p001_00000.ts'), 'segment');
  fs.mkdirSync(path.join(base, 'Guy', 'Other'), { recursive: true });
  fs.writeFileSync(path.join(base, 'Guy', 'Other', 'A [clip-1].mp4'), '0123456789');
});

afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

function makeApp() {
  const verifyToken = (req, res, next) => (req.headers['x-access-token'] === 'good' ? next() : res.status(401).json({ error: 'no token' }));
  const app = express();
  app.use(express.json());
  app.use(createClipRoutes({ verifyToken, clipMaker, liveRecorder, previewQuality, soundLevels }));
  return app;
}

beforeEach(() => {
  configModule.config = {};
  videos = [
    { id: 1, youtubeId: 'abc123def45', youTubeVideoName: 'Me', channel_id: 'UCguy', live_state: null, duration: 19 },
    { id: 5, youtubeId: 'live-s1', youTubeVideoName: 'Live', channel_id: 'kick-1', live_state: 'recording', video_url: 'https://kick.com/guy' },
    { id: 6, youtubeId: 'gone12', youTubeVideoName: 'Gone', channel_id: 'UCguy', live_state: null },
  ];
  Video.findByPk = jest.fn(async (id) => videos.find((v) => v.id === id) || null);
  Channel.findOne = jest.fn(async ({ where }) => (where.channel_id === 'kick-1'
    ? { uploader: 'Kick Guy', platform: 'kick' } : { uploader: 'Guy', platform: 'youtube' }));
  Clip.findByPk = jest.fn(async (id) => (id === 1
    ? { id: 1, status: 'ready', file_path: path.join(base, 'Guy', 'Other', 'A [clip-1].mp4') } : null));
  clipMaker = {
    sourceOf: jest.fn(async (video) => ({
      1: { mode: 'file', path: '/data/Guy/Me.m4a', seconds: 19 },
      5: { mode: 'live', work: '/w', seconds: 2 },
    }[video.id] || null)),
    isAudioFile: (file) => file.endsWith('.m4a'),
    make: jest.fn(async () => ({ id: 3 })),
    toJson: jest.fn(async (clip) => ({ id: clip.id, status: 'making' })),
    list: jest.fn(async () => ({ clips: [{ id: 2 }], total: 7 })),
    delete: jest.fn(async (id) => id === 1),
    insideDownloads: jest.fn(async (file) => (file.startsWith(base) ? file : null)),
    thumbnailPath: (file) => file.replace(/\.mp4$/, '.jpg'),
  };
  liveRecorder = { workDir: (id) => path.join(base, '.recordings', String(id)), seen: jest.fn() };
  soundLevels = { get: jest.fn(async () => ({ step: 0.2, left: [-20, -30], right: null, making: false, complete: true })) };
  previewQuality = {
    HEIGHTS: [1080, 720, 480, 360],
    // A segment the preview has comes back as the source itself here
    segment: jest.fn(async (work, height, name) => (name === 'p001_00000.ts' ? path.join(work, 'preview', name) : null)),
  };
});

const auth = { 'x-access-token': 'good' };

describe('clip routes', () => {
  test('sound-levels gives the levels of the video\'s source, and 404 for no video', async () => {
    const app = makeApp();
    const file = await supertest(app).get('/api/videos/1/sound-levels').set(auth);
    expect(file.status).toBe(200);
    expect(file.body).toEqual({ step: 0.2, left: [-20, -30], right: null, making: false, complete: true });
    expect(soundLevels.get).toHaveBeenCalledWith(1, { mode: 'file', path: '/data/Guy/Me.m4a', seconds: 19 }, false);
    await supertest(app).get('/api/videos/5/sound-levels').set(auth);
    expect(soundLevels.get).toHaveBeenLastCalledWith(5, { mode: 'live', work: '/w', seconds: 2 }, true);
    expect((await supertest(app).get('/api/videos/99/sound-levels').set(auth)).status).toBe(404);
    expect((await supertest(app).get('/api/videos/1/sound-levels')).status).toBe(401);
  });

  test('clip-source gives the file stream, the live playlist, or nothing', async () => {
    const app = makeApp();
    const file = await supertest(app).get('/api/videos/1/clip-source').set(auth);
    expect(file.status).toBe(200);
    expect(file.body).toMatchObject({
      video: { id: 1, youtubeId: 'abc123def45', title: 'Me', channelName: 'Guy', platform: 'youtube', liveState: null },
      mode: 'file', seconds: 19, recording: false, audioOnly: true, src: '/api/videos/abc123def45/stream', livePreview: true,
    });
    const live = await supertest(app).get('/api/videos/5/clip-source').set(auth);
    expect(live.body).toMatchObject({ mode: 'live', recording: true, audioOnly: false, src: '/api/live/5/preview/index.m3u8',
      video: { platform: 'kick', url: 'https://kick.com/guy', liveState: 'recording' } });
    configModule.config.livePreview = false;
    const none = await supertest(app).get('/api/videos/6/clip-source').set(auth);
    expect(none.body).toMatchObject({ mode: null, seconds: null, src: null, livePreview: false });
    expect((await supertest(app).get('/api/videos/99/clip-source').set(auth)).status).toBe(404);
  });

  test('POST clips answers 202 with the clip, or the status make gives', async () => {
    const app = makeApp();
    const made = await supertest(app).post('/api/videos/1/clips').set(auth).send({ start: 1, end: 4, title: 'T', exact: 'true' });
    expect(made.status).toBe(202);
    expect(made.body).toEqual({ id: 3, status: 'making' });
    expect(clipMaker.make).toHaveBeenCalledWith(videos[0], { start: 1, end: 4, title: 'T', exact: true });

    clipMaker.make.mockRejectedValueOnce(Object.assign(new Error('The out point must be after the in point'), { name: 'ClipError', status: 400 }));
    const bad = await supertest(app).post('/api/videos/1/clips').set(auth).send({ start: 4, end: 1 });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'The out point must be after the in point' });
  });

  test('GET clips pages and passes the total through', async () => {
    const app = makeApp();
    const res = await supertest(app).get('/api/clips?video_id=1&limit=10&offset=20').set(auth);
    expect(res.body).toEqual({ clips: [{ id: 2 }], total: 7 });
    expect(clipMaker.list).toHaveBeenCalledWith({ videoId: 1, channelId: null, limit: 10, offset: 20 });
    expect((await supertest(app).get('/api/clips?limit=x').set(auth)).status).toBe(400);
    expect((await supertest(app).get('/api/clips?video_id=abc').set(auth)).status).toBe(400);
  });

  test('DELETE answers with a message, 404 for an unknown clip', async () => {
    const app = makeApp();
    expect((await supertest(app).delete('/api/clips/1').set(auth)).body).toEqual({ message: 'Clip deleted' });
    expect((await supertest(app).delete('/api/clips/2').set(auth)).status).toBe(404);
  });

  test('play takes ?token= and serves ranges; a file outside the downloads is refused', async () => {
    const app = makeApp();
    expect((await supertest(app).get('/api/clips/1/play')).status).toBe(401);
    const part = await supertest(app).get('/api/clips/1/play?token=good').set('Range', 'bytes=2-5');
    expect(part.status).toBe(206);
    expect(part.headers['content-range']).toBe('bytes 2-5/10');
    expect(part.headers['cache-control']).toBe('no-store');
    expect(part.body.toString()).toBe('2345');
    const download = await supertest(app).get('/api/clips/1/play?token=good&download=1');
    expect(download.headers['content-disposition']).toMatch(/attachment; filename="A \[clip-1\]\.mp4"/);

    clipMaker.insideDownloads.mockResolvedValueOnce(null);
    expect((await supertest(app).get('/api/clips/1/play?token=good')).status).toBe(403);
    expect((await supertest(app).get('/api/clips/1/thumbnail?token=good')).status).toBe(404);
  });

  test('a preview segment is served by a strict name only', async () => {
    const app = makeApp();
    const ok = await supertest(app).get('/api/live/5/preview/p001_00000.ts?token=good');
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toBe('video/mp2t');
    expect(ok.headers['cache-control']).toBe('public, max-age=86400');
    for (const name of ['index.m3u8.bak', '..%2Fx.ts', 'p1_1.ts', 'p001_00000.ts.log']) {
      expect((await supertest(app).get(`/api/live/5/preview/${name}?token=good`)).status).toBe(404);
    }
  });

  test('a lower quality has the same playlist, and its segments are made by previewQuality', async () => {
    const app = makeApp();
    expect((await supertest(app).get('/api/videos/5/clip-source').set(auth)).body.qualities).toEqual([1080, 720, 480, 360]);
    expect((await supertest(app).get('/api/videos/1/clip-source').set(auth)).body.qualities).toEqual([]);

    const playlist = await supertest(app).get('/api/live/5/preview/q/480/index.m3u8').set(auth).set('Accept-Encoding', 'identity');
    expect(playlist.status).toBe(200);
    expect(playlist.headers['content-type']).toMatch(/^application\/vnd\.apple\.mpegurl/);
    expect(playlist.text).toContain('\np001_00000.ts\n');
    expect((await supertest(app).get('/api/live/5/preview/q/240/index.m3u8').set(auth)).status).toBe(404);

    const segment = await supertest(app).get('/api/live/5/preview/q/480/p001_00000.ts?token=good');
    expect(segment.status).toBe(200);
    expect(segment.headers['content-type']).toBe('video/mp2t');
    expect(previewQuality.segment).toHaveBeenCalledWith(path.join(base, '.recordings', '5'), 480, 'p001_00000.ts', expect.any(AbortSignal));

    expect((await supertest(app).get('/api/live/5/preview/q/480/p001_00001.ts?token=good')).status).toBe(404);
    expect((await supertest(app).get('/api/live/5/preview/q/481/p001_00000.ts?token=good')).status).toBe(404);
    expect((await supertest(app).get('/api/live/5/preview/q/480/..%2Fx.ts?token=good')).status).toBe(404);
    expect((await supertest(app).get('/api/live/5/preview/q/480/p001_00000.ts')).status).toBe(401);
    expect(previewQuality.segment).toHaveBeenCalledTimes(2);

    previewQuality.segment.mockRejectedValueOnce(new Error('ffmpeg broke'));
    expect((await supertest(app).get('/api/live/5/preview/q/360/p001_00000.ts?token=good')).status).toBe(500);
  });

  test('a fragmented-MP4 preview: its init file and segments are served, and a lower quality lists them as MPEG-TS', async () => {
    const folder = path.join(base, '.recordings', '7', 'preview');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'index.m3u8'), ['#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2',
      '#EXTINF:2.000,', 'p001_00000.ts', '#EXT-X-DISCONTINUITY', '#EXT-X-MAP:URI="p002_init.mp4"', '#EXTINF:2.000,',
      'p002_00000.m4s', ''].join('\n'));
    fs.writeFileSync(path.join(folder, 'p002_init.mp4'), 'init');
    fs.writeFileSync(path.join(folder, 'p002_00000.m4s'), 'fragment');
    fs.writeFileSync(path.join(folder, 'p001.codec'), 'h264\n');
    fs.writeFileSync(path.join(folder, 'p002.codec'), 'hevc\n');
    videos.push({ ...videos[1], id: 7, youtubeId: 'live-7' });
    const sourceOf = clipMaker.sourceOf.getMockImplementation();
    clipMaker.sourceOf.mockImplementation(async (video) => (video.id === 7 ? { mode: 'live', work: '/w', seconds: 4 } : sourceOf(video)));
    const app = makeApp();
    try {
      // Only what a browser might not play is named
      expect((await supertest(app).get('/api/videos/7/clip-source').set(auth)).body.previewCodecs).toEqual(['hevc']);
      expect((await supertest(app).get('/api/videos/1/clip-source').set(auth)).body.previewCodecs).toEqual([]);

      const init = await supertest(app).get('/api/live/7/preview/p002_init.mp4?token=good');
      expect(init.status).toBe(200);
      expect(init.headers['content-type']).toBe('video/mp4');
      const fragment = await supertest(app).get('/api/live/7/preview/p002_00000.m4s?token=good');
      expect(fragment.status).toBe(200);
      expect(fragment.headers['content-type']).toBe('video/iso.segment');
      for (const name of ['p002_init.mp4.tmp', 'p02_init.mp4', 'p002_00000.mp4', 'init.mp4']) {
        expect((await supertest(app).get(`/api/live/7/preview/${name}?token=good`)).status).toBe(404);
      }

      // The init file's link carries the token too, for Safari's own player
      const source = await supertest(app).get('/api/live/7/preview/index.m3u8?token=good').set('Accept-Encoding', 'identity');
      expect(source.text).toContain('\n#EXT-X-MAP:URI="p002_init.mp4?token=good"\n');
      expect(source.text).toContain('\np002_00000.m4s?token=good\n');

      const lower = await supertest(app).get('/api/live/7/preview/q/480/index.m3u8').set(auth).set('Accept-Encoding', 'identity');
      expect(lower.text).not.toContain('#EXT-X-MAP');
      expect(lower.text).toContain('\np002_00000.ts\n');
      expect(lower.text).toContain('\np001_00000.ts\n');
      // A lower quality serves MPEG-TS names only
      expect((await supertest(app).get('/api/live/7/preview/q/480/p002_00000.m4s?token=good')).status).toBe(404);
    } finally {
      videos.pop();
    }
  });

  test('a watched stream says so, and each look at it (the editor, the playlist) is counted', async () => {
    const app = makeApp();
    expect((await supertest(app).get('/api/videos/5/clip-source').set(auth)).body.watching).toBe(false);
    await supertest(app).get('/api/live/5/preview/index.m3u8').set(auth);
    expect(liveRecorder.seen).not.toHaveBeenCalled();

    videos[1].live_watch = true;
    expect((await supertest(app).get('/api/videos/5/clip-source').set(auth)).body.watching).toBe(true);
    expect(liveRecorder.seen).toHaveBeenCalledTimes(1);
    expect((await supertest(app).get('/api/live/5/preview/index.m3u8').set(auth)).status).toBe(200);
    expect(liveRecorder.seen).toHaveBeenCalledTimes(2);
    expect(liveRecorder.seen).toHaveBeenLastCalledWith(5);
  });

  test('the playlist ends only once the stream is no longer recording, and gzips on request', async () => {
    const app = makeApp();
    const text = (res) => res.body.toString();
    const recording = await supertest(app).get('/api/live/5/preview/index.m3u8?token=good')
      .set('Accept-Encoding', 'identity').buffer(true).parse((res, cb) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => cb(null, Buffer.from(data)));
      });
    expect(recording.headers['content-type']).toMatch(/^application\/vnd\.apple\.mpegurl/);
    expect(recording.headers['cache-control']).toBe('no-cache');
    expect(recording.headers['content-encoding']).toBeUndefined();
    // Segment links carry the token too, for Safari's own player
    expect(text(recording)).toContain('\np001_00000.ts?token=good\n');
    expect(text(recording)).toContain('\n#EXTINF:2.000,\n');
    expect(text(recording)).not.toContain('#EXT-X-ENDLIST');

    videos[1].live_state = 'saving';
    const zipped = await supertest(app).get('/api/live/5/preview/index.m3u8?token=good')
      .set('Accept-Encoding', 'gzip').buffer(true).parse((res, cb) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(zipped.headers['content-encoding']).toBe('gzip');
    expect(zipped.headers.vary).toBe('Accept-Encoding');
    const body = zipped.body.subarray(0, 2).equals(Buffer.from([0x1f, 0x8b])) ? zlib.gunzipSync(zipped.body) : zipped.body;
    expect(body.toString().endsWith('#EXT-X-ENDLIST\n')).toBe(true);

    expect((await supertest(app).get('/api/live/6/preview/index.m3u8?token=good')).status).toBe(404);
  });
});
