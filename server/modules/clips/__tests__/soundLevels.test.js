/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('../../../logger');

const { createSoundLevels } = require('../soundLevels');

let base;
beforeEach(() => {
  base = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'sound-levels-'));
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

// Until the reads queued so far are done
const settle = async (sound, id, source, recording) => {
  for (let i = 0; i < 20; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const answer = await sound.get(id, source, recording);
    if (!answer.making) return answer;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('still making');
};

describe('sound levels', () => {
  test('a file is read once and kept until it changes', async () => {
    const file = path.join(base, 'v.mp4');
    fs.writeFileSync(file, 'video');
    const run = jest.fn(async () => ({ step: 0.2, start: 0, left: [-20, -60, -5], right: [-22, -60, -4] }));
    const sound = createSoundLevels({ run, cacheDir: path.join(base, 'cache') });
    const source = { mode: 'file', path: file, seconds: 3 };
    const first = await sound.get(1, source);
    expect(first).toEqual({ step: 0.2, left: [], right: null, making: true, complete: false });
    expect(await settle(sound, 1, source)).toEqual({ step: 0.2, left: [-20, -60, -5], right: [-22, -60, -4], making: false, complete: true });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(['levels', file]);
    // A new sound level reader (a restart) finds what was kept
    const again = createSoundLevels({ run, cacheDir: path.join(base, 'cache') });
    expect((await again.get(1, source)).complete).toBe(true);
    fs.writeFileSync(file, 'another video');
    expect((await again.get(1, source)).making).toBe(true);
  });

  test('a failed read is not tried again for a while', async () => {
    const file = path.join(base, 'v.mp4');
    fs.writeFileSync(file, 'video');
    let clock = 0;
    const run = jest.fn(async () => { throw new Error('broken'); });
    const sound = createSoundLevels({ run, cacheDir: path.join(base, 'cache'), now: () => clock });
    const source = { mode: 'file', path: file, seconds: 3 };
    await settle(sound, 1, source);
    await sound.get(1, source);
    expect(run).toHaveBeenCalledTimes(1);
    clock += 11 * 60 * 1000;
    await settle(sound, 1, source);
    expect(run).toHaveBeenCalledTimes(2);
  });

  test('a recording is read as it grows, carrying on from where the last read stopped', async () => {
    const work = path.join(base, 'work');
    fs.mkdirSync(path.join(work, 'preview'), { recursive: true });
    const run = jest.fn(async (args) => {
      // Six seconds a read, a level each fifth of a second
      const from = Number(args[args.indexOf('--from') + 1]);
      const first = Math.round(from / 0.2);
      return { step: 0.2, start: from, left: Array.from({ length: 30 }, (_, i) => -(first + i)), right: null };
    });
    const sound = createSoundLevels({ run, cacheDir: path.join(base, 'cache') });
    expect((await settle(sound, 5, { mode: 'live', work, seconds: 6 }, true)).left).toHaveLength(30);
    // Not enough more yet
    await sound.get(5, { mode: 'live', work, seconds: 9 }, true);
    expect(run).toHaveBeenCalledTimes(1);
    const later = await settle(sound, 5, { mode: 'live', work, seconds: 12 }, true);
    expect(run).toHaveBeenLastCalledWith(['levels', '-', '--live', work, '--from', '6.000']);
    expect(later.left).toHaveLength(60);
    expect(later.left[59]).toBe(-59);
    expect(later.right).toBeNull();
    expect(JSON.parse(fs.readFileSync(path.join(work, 'preview', 'levels.json'), 'utf8')).left).toHaveLength(60);
  });

  test('a recording that turns stereo keeps its mono start on both sides', async () => {
    const work = path.join(base, 'work');
    fs.mkdirSync(path.join(work, 'preview'), { recursive: true });
    const run = jest.fn()
      .mockResolvedValueOnce({ step: 0.2, start: 0, left: Array(30).fill(-20), right: null })
      .mockResolvedValueOnce({ step: 0.2, start: 6, left: Array(30).fill(-10), right: Array(30).fill(-30) });
    const sound = createSoundLevels({ run });
    await settle(sound, 5, { mode: 'live', work, seconds: 6 }, true);
    const both = await settle(sound, 5, { mode: 'live', work, seconds: 12 }, true);
    expect(both.left).toEqual([...Array(30).fill(-20), ...Array(30).fill(-10)]);
    expect(both.right).toEqual([...Array(30).fill(-20), ...Array(30).fill(-30)]);
  });

  test('a recording without sound is not read again until it grows', async () => {
    const work = path.join(base, 'work');
    fs.mkdirSync(path.join(work, 'preview'), { recursive: true });
    const run = jest.fn(async () => ({ step: 0.2, start: 0, left: [], right: null }));
    const sound = createSoundLevels({ run });
    await settle(sound, 5, { mode: 'live', work, seconds: 8 }, true);
    await settle(sound, 5, { mode: 'live', work, seconds: 8 }, true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('only the newest recordings stay in memory; an older one is read back from its levels.json', async () => {
    const run = jest.fn(async () => ({ step: 0.2, start: 0, left: Array(30).fill(-20), right: Array(30).fill(-25) }));
    const sound = createSoundLevels({ run });
    const source = (id) => ({ mode: 'live', work: path.join(base, `work${id}`), seconds: 6 });
    const first = await settle(sound, 1, source(1), true);
    for (let id = 2; id <= 21; id += 1) {
      // eslint-disable-next-line no-await-in-loop
      await settle(sound, id, source(id), true);
    }
    const kept = path.join(base, 'work1', 'preview', 'levels.json');
    const readFile = jest.spyOn(fs.promises, 'readFile');
    try {
      const again = await sound.get(1, source(1), true);
      expect(readFile).toHaveBeenCalledWith(kept, 'utf8');
      expect(again.left).toEqual(first.left);
      expect(again.right).toEqual(first.right);
      expect(run).toHaveBeenCalledTimes(21);
    } finally {
      readFile.mockRestore();
    }
  });

  test('levels kept before the channels were read apart are read again', async () => {
    const file = path.join(base, 'v.mp4');
    fs.writeFileSync(file, 'video');
    const stat = fs.statSync(file);
    fs.mkdirSync(path.join(base, 'cache'));
    fs.writeFileSync(path.join(base, 'cache', '1.json'),
      JSON.stringify({ path: file, size: stat.size, mtimeMs: stat.mtimeMs, step: 0.2, levels: [-20] }));
    const run = jest.fn(async () => ({ step: 0.2, start: 0, left: [-20, -21], right: null }));
    const sound = createSoundLevels({ run, cacheDir: path.join(base, 'cache') });
    expect((await settle(sound, 1, { mode: 'file', path: file })).left).toEqual([-20, -21]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('no source has no levels', async () => {
    const sound = createSoundLevels({ run: jest.fn() });
    expect(await sound.get(1, null)).toEqual({ step: 0.2, left: [], right: null, making: false, complete: false });
  });
});
