/* eslint-env jest */

// The option to shrink a one-format download (Kick clips, Odysee, BitChute):
// off by default, never for YouTube, re-encodes through helper/clipcut.py, and
// a failure keeps the original file.
const fs = require('fs');
const path = require('path');

jest.mock('../../configModule', () => ({ getConfig: jest.fn() }));
jest.mock('../../../logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../../live/recorderProcess', () => ({ start: jest.fn() }));

const configModule = require('../../configModule');
const logger = require('../../../logger');
const recorderProcess = require('../../live/recorderProcess');
const { heightCap, shrinkIfAsked } = require('../shrink');

const KICK_CLIP = { id: 'clip_01', webpage_url: 'https://kick.com/xqc/clips/clip_01', height: 1080 };
const YOUTUBE = { id: 'abc123', webpage_url: 'https://www.youtube.com/watch?v=abc123', height: 1080 };
const FILE = '/library/xQc/clip.mp4';

const answer = (exit, code = 0) => ({ done: Promise.resolve({ code, exit }) });

describe('shrinkIfAsked', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    configModule.getConfig.mockReturnValue({ shrinkLargeDownloads: true, preferredResolution: '1080', hardwareEncoding: false });
  });

  test('the shipped config has the option off', () => {
    const example = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../../config/config.example.json'), 'utf8'));
    expect(example.shrinkLargeDownloads).toBe(false);
  });

  test('a 1080p Kick clip with the option on at 360p is re-encoded to 360', async () => {
    recorderProcess.start.mockReturnValue(answer({ changed: true, height: 360, size: 1, hardwareFallback: null }));
    await expect(shrinkIfAsked(FILE, KICK_CLIP, { cap: '360' })).resolves.toBe(true);
    expect(recorderProcess.start).toHaveBeenCalledWith(['shrink', FILE, '360'], { script: 'clipcut.py' });
  });

  test('hardware encoding is asked for only when it is on, and a fallback is logged', async () => {
    configModule.getConfig.mockReturnValue({ shrinkLargeDownloads: true, preferredResolution: '720', hardwareEncoding: true });
    recorderProcess.start.mockReturnValue(answer({ changed: true, height: 720, hardwareFallback: 'No graphics device' }));
    await shrinkIfAsked(FILE, KICK_CLIP);
    expect(recorderProcess.start).toHaveBeenCalledWith(['shrink', FILE, '720', '--hardware'], { script: 'clipcut.py' });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: 'No graphics device' }), expect.stringContaining('not used'));
  });

  test('with the option off (the default) nothing runs', async () => {
    configModule.getConfig.mockReturnValue({ preferredResolution: '1080' });
    await expect(shrinkIfAsked(FILE, KICK_CLIP, { cap: '360' })).resolves.toBe(false);
    configModule.getConfig.mockReturnValue({ shrinkLargeDownloads: false });
    await expect(shrinkIfAsked(FILE, KICK_CLIP, { cap: '360' })).resolves.toBe(false);
    expect(recorderProcess.start).not.toHaveBeenCalled();
  });

  test('YouTube is never re-encoded, even with the option on', async () => {
    await expect(shrinkIfAsked(FILE, YOUTUBE, { cap: '360' })).resolves.toBe(false);
    await expect(shrinkIfAsked(FILE, { id: 'x', height: 1080 }, { cap: '360' })).resolves.toBe(false);
    expect(recorderProcess.start).not.toHaveBeenCalled();
  });

  test('a video not taller than the choice, or not an MP4, is left alone', async () => {
    await shrinkIfAsked(FILE, { ...KICK_CLIP, height: 360 }, { cap: '360' });
    await shrinkIfAsked('/library/xQc/clip.webm', KICK_CLIP, { cap: '360' });
    expect(recorderProcess.start).not.toHaveBeenCalled();
  });

  test('a BitChute video whose info.json has no height goes to the helper, which reads the file', async () => {
    recorderProcess.start.mockReturnValue(answer({ changed: true, height: 360, size: 1, hardwareFallback: null }));
    const bitchute = { id: 'b1', webpage_url: 'https://www.bitchute.com/video/b1/', height: null };
    await expect(shrinkIfAsked(FILE, bitchute, { cap: '360' })).resolves.toBe(true);
    const { height, ...noHeight } = bitchute; // eslint-disable-line no-unused-vars
    await expect(shrinkIfAsked(FILE, noHeight, { cap: '360' })).resolves.toBe(true);
    expect(recorderProcess.start).toHaveBeenCalledTimes(2);
    expect(recorderProcess.start).toHaveBeenCalledWith(['shrink', FILE, '360'], { script: 'clipcut.py' });
  });

  test('a failed re-encode keeps the original, warns, and does not throw', async () => {
    recorderProcess.start.mockReturnValue(answer({ error: 'Conversion failed' }, 1));
    await expect(shrinkIfAsked(FILE, KICK_CLIP, { cap: '360' })).resolves.toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ err: expect.any(Error) }), expect.stringContaining('keeping the original'));
    recorderProcess.start.mockImplementation(() => { throw new Error('spawn python3 ENOENT'); });
    await expect(shrinkIfAsked(FILE, KICK_CLIP, { cap: '360' })).resolves.toBe(false);
  });
});

describe('heightCap', () => {
  test('reads the height the format string caps at', () => {
    expect(heightCap(['-f', 'best[height<=360][ext=mp4]/best[height<=360]/best', '-x'])).toBe(360);
    expect(heightCap(['-f', 'bestvideo[height<=1080]+bestaudio'])).toBe(1080);
    expect(heightCap(['-f', 'best'])).toBeNull();
    expect(heightCap(['--newline'])).toBeNull();
    expect(heightCap(null)).toBeNull();
  });
});
