/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('../../../logger');

const { createPreviewQuality, HEIGHTS } = require('../previewQuality');

let work;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'preview-quality-'));
  fs.mkdirSync(path.join(work, 'preview'));
  fs.writeFileSync(path.join(work, 'preview', 'p001_00000.ts'), 'source');
});

afterEach(() => fs.rmSync(work, { recursive: true, force: true }));

// Stands in for clipcut.py scale: writes the target, after the test lets it
function fakeScale() {
  const calls = [];
  const run = jest.fn((args) => new Promise((resolve, reject) => {
    calls.push({ args, finish: () => { fs.writeFileSync(args[2], `scaled ${args[3]}`); resolve({ size: 1 }); }, fail: reject });
  }));
  return { run, calls };
}

// The file checks before an encode take a few turns of the event loop
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
};
const until = async (check) => {
  for (let i = 0; i < 400 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(check()).toBe(true);
};

describe('previewQuality', () => {
  test('offers heights below 1080 down to 360', () => {
    expect(HEIGHTS).toEqual([1080, 720, 480, 360]);
  });

  test('a fragmented-MP4 segment, asked for by its MPEG-TS name, is scaled after its init file', async () => {
    fs.writeFileSync(path.join(work, 'preview', 'p002_00003.m4s'), 'fragment');
    fs.writeFileSync(path.join(work, 'preview', 'p002_init.mp4'), 'init');
    const { run, calls } = fakeScale();
    const quality = createPreviewQuality({ run });
    const made = quality.segment(work, 720, 'p002_00003.ts');
    await until(() => calls.length === 1);
    expect(calls[0].args).toEqual(['scale', path.join(work, 'preview', 'p002_00003.m4s'),
      path.join(work, 'preview', 'h720', 'p002_00003.ts'), '720', '--init', path.join(work, 'preview', 'p002_init.mp4')]);
    calls[0].finish();
    expect(await made).toBe(path.join(work, 'preview', 'h720', 'p002_00003.ts'));
    // No such fragment, or no init file: no segment
    expect(await quality.segment(work, 720, 'p002_00009.ts')).toBeNull();
    fs.writeFileSync(path.join(work, 'preview', 'p003_00000.m4s'), 'fragment');
    expect(await quality.segment(work, 720, 'p003_00000.ts')).toBeNull();
  });

  test('a segment is encoded once, then served from where it was kept', async () => {
    const { run, calls } = fakeScale();
    const quality = createPreviewQuality({ run });
    const first = quality.segment(work, 480, 'p001_00000.ts');
    const second = quality.segment(work, 480, 'p001_00000.ts');
    await until(() => calls.length === 1);
    await settle();
    // Two players asking at once share one encode
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual(['scale', path.join(work, 'preview', 'p001_00000.ts'),
      path.join(work, 'preview', 'h480', 'p001_00000.ts'), '480']);
    calls[0].finish();
    const target = path.join(work, 'preview', 'h480', 'p001_00000.ts');
    expect(await first).toBe(target);
    expect(await second).toBe(target);
    expect(await quality.segment(work, 480, 'p001_00000.ts')).toBe(target);
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('a segment the preview does not have is null, and nothing is encoded', async () => {
    const { run } = fakeScale();
    expect(await createPreviewQuality({ run }).segment(work, 480, 'p001_00009.ts')).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  test('a copy older than its source (the part was built again) is made again', async () => {
    const { run, calls } = fakeScale();
    const quality = createPreviewQuality({ run });
    const target = path.join(work, 'preview', 'h480', 'p001_00000.ts');
    fs.mkdirSync(path.dirname(target));
    fs.writeFileSync(target, 'old');
    const past = new Date(Date.now() - 60000);
    fs.utimesSync(target, past, past);
    const made = quality.segment(work, 480, 'p001_00000.ts');
    await until(() => calls.length === 1);
    calls[0].finish();
    expect(await made).toBe(target);
    expect(fs.readFileSync(target, 'utf8')).toBe('scaled 480');
  });

  test('at most two encodes run at once; the rest wait their turn', async () => {
    for (const n of [1, 2, 3]) fs.writeFileSync(path.join(work, 'preview', `p001_0000${n}.ts`), 'source');
    const { run, calls } = fakeScale();
    const quality = createPreviewQuality({ run });
    const asked = [0, 1, 2, 3].map((n) => quality.segment(work, 360, `p001_0000${n}.ts`));
    await until(() => calls.length === 2);
    await settle();
    expect(calls).toHaveLength(2);
    calls[0].finish();
    await until(() => calls.length === 3);
    calls[1].finish();
    calls[2].finish();
    await until(() => calls.length === 4);
    calls[3].finish();
    await Promise.all(asked);
  });

  test('a waiting encode whose player went away is passed over, and made when asked again', async () => {
    for (const n of [1, 2, 3]) fs.writeFileSync(path.join(work, 'preview', `p001_0000${n}.ts`), 'source');
    const { run, calls } = fakeScale();
    const quality = createPreviewQuality({ run });
    const first = quality.segment(work, 360, 'p001_00000.ts');
    await until(() => calls.length === 1);
    quality.segment(work, 360, 'p001_00001.ts');
    await until(() => calls.length === 2);
    const gone = new AbortController();
    const third = quality.segment(work, 360, 'p001_00002.ts', gone.signal);
    await settle();
    gone.abort();
    calls[0].finish();
    await first;
    await settle();
    expect(calls).toHaveLength(2);
    expect(await third).toBeNull();
    // Its slot came back once and it left pending: asked again beside a fourth, one starts next to the second and one waits
    const again = quality.segment(work, 360, 'p001_00002.ts');
    const fourth = quality.segment(work, 360, 'p001_00003.ts');
    await until(() => calls.length === 3);
    await settle();
    expect(calls).toHaveLength(3);
    calls[2].finish();
    await until(() => calls.length === 4);
    calls[3].finish();
    calls[1].finish();
    expect(await again).toBe(path.join(work, 'preview', 'h360', 'p001_00002.ts'));
    expect(await fourth).toBe(path.join(work, 'preview', 'h360', 'p001_00003.ts'));
  });

  test('a waiting encode two players asked for is still made when one of them leaves', async () => {
    for (const n of [1, 2]) fs.writeFileSync(path.join(work, 'preview', `p001_0000${n}.ts`), 'source');
    const { run, calls } = fakeScale();
    const quality = createPreviewQuality({ run });
    const first = quality.segment(work, 360, 'p001_00000.ts');
    await until(() => calls.length === 1);
    quality.segment(work, 360, 'p001_00001.ts');
    await until(() => calls.length === 2);
    const left = new AbortController();
    const one = quality.segment(work, 360, 'p001_00002.ts', left.signal);
    const two = quality.segment(work, 360, 'p001_00002.ts', new AbortController().signal);
    await settle();
    left.abort();
    calls[0].finish();
    await until(() => calls.length === 3);
    calls[2].finish();
    calls[1].finish();
    const target = path.join(work, 'preview', 'h360', 'p001_00002.ts');
    expect(await one).toBe(target);
    expect(await two).toBe(target);
    await first;
  });

  test('a failed encode rejects, and the next ask tries again', async () => {
    const { run, calls } = fakeScale();
    const quality = createPreviewQuality({ run });
    const failed = quality.segment(work, 720, 'p001_00000.ts');
    await until(() => calls.length === 1);
    calls[0].fail(new Error('ffmpeg broke'));
    await expect(failed).rejects.toThrow('ffmpeg broke');
    const again = quality.segment(work, 720, 'p001_00000.ts');
    await until(() => calls.length === 2);
    expect(calls).toHaveLength(2);
    calls[1].finish();
    expect(await again).toBe(path.join(work, 'preview', 'h720', 'p001_00000.ts'));
  });
});
