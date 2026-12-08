/* eslint-env jest */
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');

jest.mock('../../logger');
jest.mock('child_process', () => ({ spawn: jest.fn() }));
jest.mock('../../models/channelvideo', () => ({ findOne: jest.fn() }));
jest.mock('../ytDlpRunner', () => ({
  run: jest.fn(),
  isMembersOnlyError: jest.fn((message) => /members-only/i.test(message)),
}));
jest.mock('../download/ytdlpCommandBuilder', () => ({
  buildMetadataFetchArgs: jest.fn((url) => ['--skip-download', '--dump-single-json', url]),
}));
jest.mock('../platforms', () => ({ platformForUrl: jest.fn() }));
jest.mock('../platforms/downloads', () => ({ adaptDownloadArgs: jest.fn((args) => args) }));

const { spawn } = require('child_process');
const ChannelVideo = require('../../models/channelvideo');
const ytDlpRunner = require('../ytDlpRunner');
const platforms = require('../platforms');
const platformDownloads = require('../platforms/downloads');
const ytdlpCommandBuilder = require('../download/ytdlpCommandBuilder');
const remoteStream = require('../remoteStreamModule');

// Lets the awaits between a lookup and ffmpeg starting run
const tick = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

const YOUTUBE_ID = 'dQw4w9WgXcQ';

const pair = {
  requested_formats: [
    { url: 'https://v.example/video', vcodec: 'avc1.640028', acodec: 'none', http_headers: { 'User-Agent': 'UA/1', Accept: '*/*' } },
    { url: 'https://v.example/audio', vcodec: 'none', acodec: 'mp4a.40.2', http_headers: { 'User-Agent': 'UA/1' } },
  ],
};

function fakeFfmpeg() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = jest.fn(() => { child.killed = true; });
  return child;
}

function fakeResponse() {
  const res = new PassThrough();
  res.status = jest.fn(() => res);
  res.set = jest.fn(() => res);
  return res;
}

describe('remoteStreamModule', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    remoteStream._resetForTests();
    ChannelVideo.findOne.mockResolvedValue(null);
    platforms.platformForUrl.mockReturnValue(null);
  });

  describe('formatSelector', () => {
    test('prefers H.264 and AAC under the height, then any pair, then a combined stream', () => {
      expect(remoteStream.formatSelector(720)).toBe(
        'bv*[height<=720][vcodec^=avc1]+ba[acodec^=mp4a]/bv*[height<=720]+ba/b[height<=720]/b'
      );
    });
  });

  describe('sourceFor', () => {
    test('opens a YouTube id on youtube.com', async () => {
      await expect(remoteStream.sourceFor(YOUTUBE_ID)).resolves.toEqual({
        url: `https://www.youtube.com/watch?v=${YOUTUBE_ID}`,
        platform: null,
      });
    });

    test('opens another platform\'s video on its own link', async () => {
      ChannelVideo.findOne.mockResolvedValue({ video_url: 'https://rumble.com/v7chsm8-a.html' });
      platforms.platformForUrl.mockReturnValue('rumble');
      await expect(remoteStream.sourceFor('v7ab4m0')).resolves.toEqual({
        url: 'https://rumble.com/v7chsm8-a.html',
        platform: 'rumble',
      });
    });

    test('refuses an id that is not a YouTube id and has no link', async () => {
      await expect(remoteStream.sourceFor('not-a-video-id-at-all')).resolves.toBeNull();
    });

    test('refuses a stored link that is no site\'s', async () => {
      ChannelVideo.findOne.mockResolvedValue({ video_url: 'file:///etc/passwd' });
      await expect(remoteStream.sourceFor('v7ab4m0')).resolves.toBeNull();
    });
  });

  describe('buildFfmpegArgs', () => {
    test('copies a video and an audio input into fragmented MP4', () => {
      const args = remoteStream.buildFfmpegArgs(remoteStream.inputsFrom(pair));
      expect(args).toEqual(expect.arrayContaining(['-i', 'https://v.example/video', 'https://v.example/audio']));
      expect(args.slice(args.indexOf('-map'))).toEqual([
        '-map', '0:v:0?', '-map', '1:a:0?', '-c:v', 'copy', '-c:a', 'copy', '-bsf:a', 'aac_adtstoasc',
        '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1',
      ]);
      expect(args).toContain('-user_agent');
      expect(args[args.indexOf('-headers') + 1]).toBe('Accept: */*\r\n');
      // Only web links, whatever a playlist inside asks for
      expect(args[args.indexOf('-protocol_whitelist') + 1]).toBe('http,https,tcp,tls,crypto');
    });

    test('takes the audio from the second input even when the audio comes first', () => {
      const args = remoteStream.buildFfmpegArgs(remoteStream.inputsFrom({
        requested_formats: [pair.requested_formats[1], pair.requested_formats[0]],
      }));
      expect(args).toEqual(expect.arrayContaining(['-map', '1:v:0?', '-map', '0:a:0?']));
    });

    test('makes audio browsers cannot all play into AAC', () => {
      const opus = { requested_formats: [pair.requested_formats[0], { ...pair.requested_formats[1], acodec: 'opus' }] };
      const args = remoteStream.buildFfmpegArgs(remoteStream.inputsFrom(opus));
      expect(args).toEqual(expect.arrayContaining(['-c:a', 'aac', '-b:a', '160k']));
    });

    test('reads one combined stream from a single input, with its cookies and no line breaks in headers', () => {
      const args = remoteStream.buildFfmpegArgs(remoteStream.inputsFrom({
        url: 'https://v.example/master.m3u8',
        vcodec: 'avc1',
        acodec: 'mp4a.40.2',
        http_headers: { Referer: 'https://site.example/\r\nX-Evil: 1' },
        cookies: 'a=b',
      }));
      expect(args.filter((arg) => arg === '-i')).toHaveLength(1);
      expect(args).toEqual(expect.arrayContaining(['-map', '0:v:0?', '-map', '0:a:0?', '-c:a', 'copy']));
      expect(args[args.indexOf('-headers') + 1]).toBe('Referer: https://site.example/ X-Evil: 1\r\nCookie: a=b\r\n');
    });

    test('rewrites AAC from an HLS stream so MP4 takes it', () => {
      const args = remoteStream.buildFfmpegArgs(remoteStream.inputsFrom({
        url: 'https://v.example/master.m3u8', vcodec: 'avc1.4D4020', acodec: 'mp4a.40.2', protocol: 'm3u8_native',
      }));
      expect(args[args.indexOf('-c:a') + 1]).toBe('copy');
      expect(args[args.indexOf('-bsf:a') + 1]).toBe('aac_adtstoasc');
    });

    test('copies audio of a codec yt-dlp does not name without a filter that takes only AAC', () => {
      const args = remoteStream.buildFfmpegArgs(remoteStream.inputsFrom({ url: 'https://v.example/v.mp4', vcodec: 'avc1' }));
      expect(args[args.indexOf('-c:a') + 1]).toBe('copy');
      expect(args).not.toContain('-bsf:a');
    });

    test('does not filter audio it makes AAC itself', () => {
      const opus = { requested_formats: [pair.requested_formats[0], { ...pair.requested_formats[1], acodec: 'opus' }] };
      expect(remoteStream.buildFfmpegArgs(remoteStream.inputsFrom(opus))).not.toContain('-bsf:a');
    });
  });

  describe('relay', () => {
    test('refuses a video no channel lists', async () => {
      await expect(remoteStream.relay({ youtubeId: 'zzzzzzzzzzzzzzzzzzzz', res: fakeResponse() }))
        .rejects.toMatchObject({ status: 404 });
      expect(ytDlpRunner.run).not.toHaveBeenCalled();
    });

    test('asks yt-dlp for the height, then sends ffmpeg\'s first bytes and the rest', async () => {
      ytDlpRunner.run.mockResolvedValue(JSON.stringify(pair));
      const child = fakeFfmpeg();
      spawn.mockReturnValue(child);
      const res = fakeResponse();
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk.toString()));

      const done = remoteStream.relay({ youtubeId: YOUTUBE_ID, height: 480, res });
      await new Promise((resolve) => setImmediate(resolve));
      child.stdout.write('first');
      child.stdout.write('second');
      child.stdout.end();
      child.emit('close', 0);
      await done;

      const ytdlpArgs = ytDlpRunner.run.mock.calls[0][0];
      expect(ytdlpArgs).toEqual(expect.arrayContaining(['--no-playlist', '-f', remoteStream.formatSelector(480)]));
      expect(ytdlpArgs[ytdlpArgs.length - 1]).toBe(`https://www.youtube.com/watch?v=${YOUTUBE_ID}`);
      expect(platformDownloads.adaptDownloadArgs).not.toHaveBeenCalled();
      expect(spawn).toHaveBeenCalledWith('ffmpeg', expect.any(Array), expect.any(Object));
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.set).toHaveBeenCalledWith(expect.objectContaining({ 'Content-Type': 'video/mp4' }));
      expect(chunks.join('')).toBe('firstsecond');
    });

    test('adapts the run for another platform', async () => {
      ChannelVideo.findOne.mockResolvedValue({ video_url: 'https://rumble.com/v7chsm8-a.html' });
      platforms.platformForUrl.mockReturnValue('rumble');
      ytDlpRunner.run.mockResolvedValue(JSON.stringify({ url: 'https://v.example/a.mp4', vcodec: 'avc1', acodec: 'mp4a' }));
      const child = fakeFfmpeg();
      spawn.mockReturnValue(child);

      const res = fakeResponse();
      const done = remoteStream.relay({ youtubeId: 'v7ab4m0', res });
      await new Promise((resolve) => setImmediate(resolve));
      child.stdout.write('x');
      child.stdout.end();
      child.emit('close', 0);
      await done;

      expect(platformDownloads.adaptDownloadArgs).toHaveBeenCalledWith(expect.any(Array), 'rumble');
      const ytdlpArgs = ytDlpRunner.run.mock.calls[0][0];
      expect(ytdlpArgs[ytdlpArgs.length - 1]).toBe('https://rumble.com/v7chsm8-a.html');
    });

    test('kills ffmpeg when the player goes away', async () => {
      ytDlpRunner.run.mockResolvedValue(JSON.stringify(pair));
      const child = fakeFfmpeg();
      spawn.mockReturnValue(child);
      const res = fakeResponse();

      const done = remoteStream.relay({ youtubeId: YOUTUBE_ID, res });
      await new Promise((resolve) => setImmediate(resolve));
      child.stdout.write('x');
      res.emit('close');
      await done;

      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    });

    test('looks the video up again when its addresses do not open, and plays the new ones', async () => {
      ytDlpRunner.run.mockResolvedValue(JSON.stringify(pair));
      const first = fakeFfmpeg();
      const second = fakeFfmpeg();
      spawn.mockReturnValueOnce(first).mockReturnValueOnce(second);
      const res = fakeResponse();
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk.toString()));

      const done = remoteStream.relay({ youtubeId: YOUTUBE_ID, res });
      await tick();
      first.emit('close', 1);
      await tick();
      second.stdout.write('picture');
      second.stdout.end();
      second.emit('close', 0);
      await done;

      expect(ytDlpRunner.run).toHaveBeenCalledTimes(2);
      expect(chunks.join('')).toBe('picture');
      expect(remoteStream.lastFailure(YOUTUBE_ID)).toBeNull();
    });

    test('says so when ffmpeg ends without sending anything twice, and remembers why', async () => {
      ytDlpRunner.run.mockResolvedValue(JSON.stringify(pair));
      const first = fakeFfmpeg();
      const second = fakeFfmpeg();
      spawn.mockReturnValueOnce(first).mockReturnValueOnce(second);

      const done = remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() });
      await tick();
      first.emit('close', 1);
      await tick();
      second.emit('close', 1);
      await expect(done).rejects.toMatchObject({ status: 502 });
      expect(spawn).toHaveBeenCalledTimes(2);
      expect(remoteStream.lastFailure(YOUTUBE_ID)).toEqual({ message: 'Could not open this video\'s stream', code: null });
      expect(remoteStream.lastFailure(YOUTUBE_ID, 480)).toBeNull();
    });

    test('forgets why a stream failed when it is tried again', async () => {
      ytDlpRunner.run.mockRejectedValueOnce(new Error('HTTP Error 404'));
      await expect(remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() })).rejects.toMatchObject({ status: 502 });
      expect(remoteStream.lastFailure(YOUTUBE_ID)).not.toBeNull();

      ytDlpRunner.run.mockResolvedValue(JSON.stringify(pair));
      const child = fakeFfmpeg();
      spawn.mockReturnValue(child);
      const done = remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() });
      await tick();
      // While it plays too: a stream that breaks later did not fail for the old reason
      expect(remoteStream.lastFailure(YOUTUBE_ID)).toBeNull();
      child.stdout.write('x');
      child.stdout.end();
      child.emit('close', 0);
      await done;
      expect(remoteStream.lastFailure(YOUTUBE_ID)).toBeNull();
    });

    describe('when YouTube\'s bot check refuses a lookup', () => {
      const botCheck = (usedCookies) => Object.assign(new Error('Bot detection encountered.'), { code: 'COOKIES_REQUIRED', usedCookies });
      const cookiesOfRuns = () => ytdlpCommandBuilder.buildMetadataFetchArgs.mock.calls.map(([, options]) => options.cookiesEnabled);

      beforeEach(() => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      });
      afterEach(() => {
        jest.useRealTimers();
      });

      test('asks again and plays the video', async () => {
        ytDlpRunner.run.mockRejectedValueOnce(botCheck(false)).mockResolvedValue(JSON.stringify(pair));
        const child = fakeFfmpeg();
        spawn.mockReturnValue(child);

        const done = remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() });
        await tick();
        expect(ytDlpRunner.run).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(remoteStream.BOT_CHECK_RETRY_DELAYS_MS[0]);
        await tick();
        expect(ytDlpRunner.run).toHaveBeenCalledTimes(2);
        child.stdout.write('x');
        child.stdout.end();
        child.emit('close', 0);
        await done;
        expect(remoteStream.lastFailure(YOUTUBE_ID)).toBeNull();
      });

      test('leaves the cookies out of the last try when the refused runs had them', async () => {
        ytDlpRunner.run
          .mockRejectedValueOnce(botCheck(true))
          .mockRejectedValueOnce(botCheck(true))
          .mockResolvedValue(JSON.stringify(pair));
        const child = fakeFfmpeg();
        spawn.mockReturnValue(child);

        const done = remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() });
        await tick();
        for (const delay of remoteStream.BOT_CHECK_RETRY_DELAYS_MS) {
          await jest.advanceTimersByTimeAsync(delay);
          await tick();
        }
        child.stdout.write('x');
        child.stdout.end();
        child.emit('close', 0);
        await done;
        expect(cookiesOfRuns()).toEqual([true, true, false]);
      });

      test('keeps the cookies when the refused runs had none', async () => {
        ytDlpRunner.run.mockRejectedValue(botCheck(false));
        const done = remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() });
        const outcome = expect(done).rejects.toMatchObject({ status: 502, code: 'COOKIES_REQUIRED' });
        await tick();
        for (const delay of remoteStream.BOT_CHECK_RETRY_DELAYS_MS) {
          await jest.advanceTimersByTimeAsync(delay);
          await tick();
        }
        await outcome;
        expect(cookiesOfRuns()).toEqual([true, true, true]);
      });

      test('gives up after the last try, and remembers the reason for the player', async () => {
        ytDlpRunner.run.mockRejectedValue(botCheck(false));
        const done = remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() });
        const outcome = expect(done).rejects.toMatchObject({ status: 502 });
        await tick();
        for (const delay of remoteStream.BOT_CHECK_RETRY_DELAYS_MS) {
          await jest.advanceTimersByTimeAsync(delay);
          await tick();
        }
        await outcome;
        expect(ytDlpRunner.run).toHaveBeenCalledTimes(remoteStream.BOT_CHECK_RETRY_DELAYS_MS.length + 1);
        expect(spawn).not.toHaveBeenCalled();
        expect(remoteStream.lastFailure(YOUTUBE_ID)).toEqual({ message: 'Bot detection encountered.', code: 'COOKIES_REQUIRED' });
      });

      test('does not ask again for any other failure', async () => {
        ytDlpRunner.run.mockRejectedValue(new Error('HTTP Error 404'));
        await expect(remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() })).rejects.toMatchObject({ status: 502 });
        expect(ytDlpRunner.run).toHaveBeenCalledTimes(1);
      });
    });

    test('shares one lookup between players that ask for the same video at once', async () => {
      let answer;
      ytDlpRunner.run.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
      const children = [fakeFfmpeg(), fakeFfmpeg()];
      spawn.mockReturnValueOnce(children[0]).mockReturnValueOnce(children[1]);

      const both = [0, 1].map(() => remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() }));
      await tick();
      answer(JSON.stringify(pair));
      await tick();
      for (const child of children) {
        child.stdout.write('x');
        child.stdout.end();
        child.emit('close', 0);
      }
      await Promise.all(both);
      expect(ytDlpRunner.run).toHaveBeenCalledTimes(1);
      expect(spawn).toHaveBeenCalledTimes(2);
    });

    test('tells the player a full server is why, when it asks', async () => {
      ytDlpRunner.run.mockImplementation(() => new Promise(() => {}));
      for (let i = 0; i < remoteStream.MAX_STREAMS; i += 1) {
        remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() });
      }
      await tick();
      await expect(remoteStream.relay({ youtubeId: 'aqz-KE-bpKQ', res: fakeResponse() })).rejects.toMatchObject({ status: 503 });
      expect(remoteStream.lastFailure('aqz-KE-bpKQ')).toMatchObject({ message: expect.stringMatching(/too many videos/i) });
    });

    test('names a members-only video, and any other yt-dlp failure', async () => {
      ytDlpRunner.run.mockRejectedValueOnce(new Error('Join this channel to get access to members-only content'));
      await expect(remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() })).rejects.toMatchObject({ status: 403 });

      ytDlpRunner.run.mockRejectedValueOnce(new Error('HTTP Error 404'));
      await expect(remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() })).rejects.toMatchObject({ status: 502 });
      expect(spawn).not.toHaveBeenCalled();
    });

    test('refuses answers ffmpeg should not open', async () => {
      ytDlpRunner.run.mockResolvedValue(JSON.stringify({ url: 'file:///etc/passwd', vcodec: 'avc1', acodec: 'mp4a' }));
      await expect(remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() })).rejects.toMatchObject({ status: 502 });
      expect(spawn).not.toHaveBeenCalled();
    });

    test('keeps found addresses for a few minutes', async () => {
      ytDlpRunner.run.mockResolvedValue(JSON.stringify(pair));
      for (let i = 0; i < 2; i += 1) {
        const child = fakeFfmpeg();
        spawn.mockReturnValueOnce(child);
        const done = remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() });
        await new Promise((resolve) => setImmediate(resolve));
        child.stdout.write('x');
        child.stdout.end();
        child.emit('close', 0);
        await done;
      }
      expect(ytDlpRunner.run).toHaveBeenCalledTimes(1);
      expect(spawn).toHaveBeenCalledTimes(2);
    });

    test('keeps the found address when the player goes away before the first bytes', async () => {
      ytDlpRunner.run.mockResolvedValue(JSON.stringify(pair));
      const first = fakeFfmpeg();
      spawn.mockReturnValueOnce(first);
      const res = fakeResponse();
      const done = remoteStream.relay({ youtubeId: YOUTUBE_ID, res });
      await new Promise((resolve) => setImmediate(resolve));
      res.destroy();
      await new Promise((resolve) => setImmediate(resolve));
      first.emit('close', null);
      await done;

      const second = fakeFfmpeg();
      spawn.mockReturnValueOnce(second);
      const again = remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() });
      await new Promise((resolve) => setImmediate(resolve));
      second.stdout.write('x');
      second.stdout.end();
      second.emit('close', 0);
      await again;
      expect(ytDlpRunner.run).toHaveBeenCalledTimes(1);
    });

    test('refuses more streams than the server keeps open', async () => {
      ytDlpRunner.run.mockImplementation(() => new Promise(() => {}));
      for (let i = 0; i < remoteStream.MAX_STREAMS; i += 1) {
        remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() });
      }
      await new Promise((resolve) => setImmediate(resolve));
      await expect(remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() })).rejects.toMatchObject({ status: 503 });
    });

    test('refuses the extra one of a burst that arrives all at once', async () => {
      ytDlpRunner.run.mockImplementation(() => new Promise(() => {}));
      const outcomes = [];
      for (let i = 0; i <= remoteStream.MAX_STREAMS; i += 1) {
        remoteStream.relay({ youtubeId: YOUTUBE_ID, res: fakeResponse() }).catch((err) => outcomes.push(err.status));
      }
      await new Promise((resolve) => setImmediate(resolve));
      expect(outcomes).toEqual([503]);
    });
  });
});
