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
    const run = jest.fn(async () => ({ step: 1, start: 0, levels: [-20, -60, -5] }));
    const sound = createSoundLevels({ run, cacheDir: path.join(base, 'cache') });
    const source = { mode: 'file', path: file, seconds: 3 };
    const first = await sound.get(1, source);
    expect(first).toEqual({ step: 1, levels: [], making: true, complete: false });
    expect(await settle(sound, 1, source)).toEqual({ step: 1, levels: [-20, -60, -5], making: false, complete: true });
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
      const from = Number(args[args.indexOf('--from') + 1]);
      return { step: 1, start: from, levels: Array.from({ length: 6 }, (_, i) => -(from + i)) };
    });
    const sound = createSoundLevels({ run, cacheDir: path.join(base, 'cache') });
    expect((await settle(sound, 5, { mode: 'live', work, seconds: 6 }, true)).levels).toEqual([-0, -1, -2, -3, -4, -5]);
    // Not enough more yet
    await sound.get(5, { mode: 'live', work, seconds: 9 }, true);
    expect(run).toHaveBeenCalledTimes(1);
    const later = await settle(sound, 5, { mode: 'live', work, seconds: 12 }, true);
    expect(run).toHaveBeenLastCalledWith(['levels', '-', '--live', work, '--from', '6']);
    expect(later.levels).toHaveLength(12);
    expect(later.levels[11]).toBe(-11);
    expect(JSON.parse(fs.readFileSync(path.join(work, 'preview', 'levels.json'), 'utf8')).levels).toHaveLength(12);
  });

  test('a recording without sound is not read again until it grows', async () => {
    const work = path.join(base, 'work');
    fs.mkdirSync(path.join(work, 'preview'), { recursive: true });
    const run = jest.fn(async () => ({ step: 1, start: 0, levels: [] }));
    const sound = createSoundLevels({ run });
    await settle(sound, 5, { mode: 'live', work, seconds: 8 }, true);
    await settle(sound, 5, { mode: 'live', work, seconds: 8 }, true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('no source has no levels', async () => {
    const sound = createSoundLevels({ run: jest.fn() });
    expect(await sound.get(1, null)).toEqual({ step: 1, levels: [], making: false, complete: false });
  });
});
