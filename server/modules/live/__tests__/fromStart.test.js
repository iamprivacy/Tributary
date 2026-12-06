/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('../../../logger');
jest.mock('../../configModule', () => ({ getConfig: () => ({ videoCodec: 'h264' }) }));
jest.mock('../../ytdlpProcess', () => ({
  spawnYtDlp: jest.fn(() => {
    const { EventEmitter } = require('events');
    const { PassThrough } = require('stream');
    return Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  }),
}));
jest.mock('../../download/ytdlpCommandBuilder', () => {
  const actual = jest.requireActual('../../download/ytdlpCommandBuilder');
  return {
    buildCommonArgs: jest.fn(() => ['-4', '--paths', 'temp:/shared/temp', '--cache-dir', '/cache']),
    buildFormatString: jest.fn((...a) => actual.buildFormatString(...a)),
    buildFormatSortArgs: jest.fn(() => ['-S', 'res,vcodec:avc']),
  };
});

const ytdlpCommandBuilder = require('../../download/ytdlpCommandBuilder');
const fromStart = require('../fromStart');

let work;
beforeEach(() => {
  work = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fromstart-'));
});
afterEach(() => fs.rmSync(work, { recursive: true, force: true }));

test('yt-dlp reaches back without cookies, writing only into the work folder, at the asked quality', () => {
  const dir = path.join(work, 'fromstart');
  const args = fromStart.args(dir, 'https://www.youtube.com/watch?v=x', '480');
  expect(ytdlpCommandBuilder.buildCommonArgs.mock.calls[0][1]).toMatchObject({ cookiesEnabled: false });
  expect(args[args.indexOf('-f') + 1]).toBe(fromStart.format('480', 'h264'));
  // The work folder's temp path comes after the shared one: yt-dlp takes the last
  expect(args.lastIndexOf(`temp:${dir}`)).toBeGreaterThan(args.indexOf('temp:/shared/temp'));
  expect(args).toEqual(expect.arrayContaining(['--live-from-start', '-N', '4', '-o', 'capture.%(ext)s']));
  expect(args.at(-1)).toBe('https://www.youtube.com/watch?v=x');
});

test('the format keeps the downloads\' choice and never falls back above the resolution', () => {
  expect(fromStart.format('360', 'h264')).toBe(
    'bestvideo[height<=360][ext=mp4][vcodec^=avc]+bestaudio[ext=m4a]/bestvideo[height<=360][ext=mp4]+bestaudio[ext=m4a]'
    + '/best[height<=360]/worst');
});

test('with no resolution the capture takes the tallest stream in any codec, then Twitch\'s best combined one', () => {
  // YouTube's 1440p and 2160p live are VP9 only: no [ext=mp4] or avc filter may stand in the way
  expect(fromStart.format('', 'h264')).toBe('bestvideo+bestaudio[ext=m4a]/bestvideo+bestaudio/best');
  expect(fromStart.format(undefined, 'default')).toBe(fromStart.format('', 'h264'));
  const args = fromStart.args('/w/fromstart', 'https://www.youtube.com/watch?v=x', '');
  expect(args[args.indexOf('-f') + 1]).toBe('bestvideo+bestaudio[ext=m4a]/bestvideo+bestaudio/best');
  // Height first, so the tallest wins; H.264 only breaks a tie
  expect(args.slice(args.indexOf('-S'), args.indexOf('-S') + 2)).toEqual(['-S', 'res,vcodec:avc']);
});

test('the stream start is written beside the capture and read back', () => {
  expect(fromStart.streamStart(work)).toBeNull();
  const { child } = fromStart.start(work, 'https://www.youtube.com/watch?v=x', '480', new Date('2026-12-04T06:13:16Z'));
  expect(fromStart.streamStart(work)).toBe(1796364796);
  // Not a capture file
  expect(fromStart.captureFile(work)).toBeNull();
  child.emit('close', 0);
});

test('the capture file is the merged one, else the one still being written; fragments are none', () => {
  const dir = path.join(work, 'fromstart');
  expect(fromStart.captureFile(work)).toBeNull();
  fs.mkdirSync(dir);
  for (const name of ['capture.f140.mp4.part', 'capture.f140.mp4.part-Frag12', 'capture.f299.mp4.ytdl']) fs.writeFileSync(path.join(dir, name), 'x');
  expect(fromStart.captureFile(work)).toBeNull();
  fs.writeFileSync(path.join(dir, 'capture.mp4.part'), 'x');
  expect(fromStart.captureFile(work)).toBe(path.join(dir, 'capture.mp4.part'));
  fs.writeFileSync(path.join(dir, 'capture.mkv'), 'x');
  expect(fromStart.captureFile(work)).toBe(path.join(dir, 'capture.mkv'));
  fromStart.clear(work);
  expect(fs.existsSync(dir)).toBe(false);
});
