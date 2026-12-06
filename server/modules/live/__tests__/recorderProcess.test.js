/* eslint-env jest */
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');

jest.mock('child_process', () => ({ spawn: jest.fn() }));
jest.mock('../../../logger');
jest.mock('../../platforms', () => ({
  helperPath: () => '/app/helper/cli.py',
  helperEnv: () => ({ PATH: '/bin' }),
}));

const { spawn } = require('child_process');
const recorderProcess = require('../recorderProcess');

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = jest.fn();
  // Ends the output, then closes like a real child
  child.finish = (code, signal = null) => {
    child.stdout.end();
    child.stderr.end();
    child.exitCode = code;
    child.signalCode = signal;
    setImmediate(() => child.emit('close', code, signal));
  };
  return child;
}

describe('recorderProcess', () => {
  let child;
  beforeEach(() => {
    child = fakeChild();
    spawn.mockReset().mockReturnValue(child);
  });

  test('record runs recorder.py beside cli.py and reports progress and the exit line', async () => {
    const progress = [];
    const { done } = recorderProcess.record('/data/.recordings/7', 'https://kick.com/x', '480', (line) => progress.push(line));
    expect(spawn).toHaveBeenCalledWith('python3',
      ['/app/helper/recorder.py', 'record', '/data/.recordings/7', 'https://kick.com/x', '480'],
      expect.objectContaining({ env: { PATH: '/bin' } }));
    child.stdout.write('{"event":"progress","part":"part001","bytes":10}\n');
    child.stdout.write('streamlink said something odd\n');
    child.stderr.write('a log line\n');
    child.stdout.write('{"event":"progress","part":"part001","bytes":20}\n');
    child.stdout.write('{"event":"exit","code":0,"seconds":75,"bytes":20,"stopped":false,"tail":[]}\n');
    child.finish(0);
    const result = await done;
    expect(progress.map((p) => p.bytes)).toEqual([10, 20]);
    expect(result).toEqual({ code: 0, exit: expect.objectContaining({ event: 'exit', bytes: 20, seconds: 75 }) });
  });

  test('a recorder killed without an exit line resolves with exit null', async () => {
    const { done } = recorderProcess.record('/w', 'https://kick.com/x', '', () => {});
    child.stdout.write('{"event":"progress","part":"part001","bytes":5}\n');
    child.finish(null, 'SIGKILL');
    expect(await done).toEqual({ code: null, exit: null });
  });

  test('a child that cannot start resolves once with exit null', async () => {
    const { done } = recorderProcess.record('/w', 'https://kick.com/x', '', () => {});
    child.emit('error', new Error('ENOENT'));
    child.finish(null);
    expect(await done).toEqual({ code: null, exit: null });
  });

  test('record with preview asks recorder.py for the preview', () => {
    recorderProcess.record('/w', 'https://kick.com/x', '480', null, { preview: true });
    expect(spawn.mock.calls[0][1]).toEqual(['/app/helper/recorder.py', 'record', '/w', 'https://kick.com/x', '480', '--preview']);
  });

  test('sign-in token and yt-dlp options go in the environment, never the arguments', () => {
    recorderProcess.record('/w', 'https://www.youtube.com/watch?v=x', '', null,
      { twitchAuth: 'tok', ytdlpArgs: ['-4', '--proxy', 'http://user:pw@p:8080'] });
    const [, args, options] = spawn.mock.calls[0];
    expect(args.join(' ')).not.toMatch(/tok|pw@/);
    expect(options.env).toMatchObject({
      PATH: '/bin', TRIBUTARY_TWITCH_AUTH: 'tok', TRIBUTARY_YTDLP_ARGS: '["-4","--proxy","http://user:pw@p:8080"]',
    });
    spawn.mockClear();
    recorderProcess.record('/w', 'https://kick.com/x', '', null);
    expect(spawn.mock.calls[0][2].env).not.toHaveProperty('TRIBUTARY_YTDLP_ARGS');
  });

  test('start runs another helper script beside cli.py', async () => {
    const lines = [];
    const { done } = recorderProcess.start(['cut', '/a.mp4', '/o.mp4', '1', '5'], { script: 'clipcut.py', onLine: (l) => lines.push(l) });
    expect(spawn.mock.calls[0][1]).toEqual(['/app/helper/clipcut.py', 'cut', '/a.mp4', '/o.mp4', '1', '5']);
    child.stdout.write('{"duration":4,"size":10}\n');
    child.finish(0);
    expect(await done).toEqual({ code: 0, exit: { duration: 4, size: 10 } });
    expect(lines).toEqual([{ duration: 4, size: 10 }]);
  });

  test('stop sends SIGINT to a running recorder only', () => {
    recorderProcess.stop(child);
    expect(child.kill).toHaveBeenCalledWith('SIGINT');
    child.kill.mockClear();
    child.exitCode = 0;
    recorderProcess.stop(child);
    recorderProcess.stop(null);
    expect(child.kill).not.toHaveBeenCalled();
  });

  test('join passes metadata and returns the answer or the error', async () => {
    const answer = recorderProcess.join('/w', '/show/ep.mp4', { metadata: { title: 'T', show: 'S', date: '2026-12-01' } });
    expect(spawn.mock.calls[0][1]).toEqual(['/app/helper/recorder.py', 'join', '/w', '/show/ep.mp4',
      '--metadata', '{"title":"T","show":"S","date":"2026-12-01"}']);
    child.stdout.write('{"parts":2,"size":100,"duration":61}\n');
    child.finish(0);
    expect(await answer).toEqual({ parts: 2, size: 100, duration: 61 });

    child = fakeChild();
    spawn.mockReturnValue(child);
    const failed = recorderProcess.join('/w', '/show/ep.mp4');
    child.stdout.write('{"error":"Nothing was recorded"}\n');
    child.finish(1);
    expect(await failed).toEqual({ error: 'Nothing was recorded' });
  });
});
