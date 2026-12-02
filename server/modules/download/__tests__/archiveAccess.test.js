/* eslint-env jest */
const { ArchiveAccess } = require('../archiveAccess');

describe('archive access', () => {
  let access;

  beforeEach(() => {
    access = new ArchiveAccess();
  });

  test('refuses a purge until the entire download and finalization finish', async () => {
    let finish;
    const download = access.withDownload(() => new Promise((resolve) => { finish = resolve; }));
    expect(() => access.acquirePurge()).toThrow(/active downloads/);
    finish();
    await download;
    const release = access.acquirePurge();
    release();
  });

  test('waits for the purge before starting a new download', async () => {
    const release = access.acquirePurge();
    const run = jest.fn().mockResolvedValue('complete');
    const download = access.withDownload(run);
    await Promise.resolve();
    expect(run).not.toHaveBeenCalled();
    release();
    await expect(download).resolves.toBe('complete');
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('reports whether a download is active', async () => {
    let finish;
    expect(access.isDownloading()).toBe(false);
    const download = access.withDownload(() => new Promise((resolve) => { finish = resolve; }));
    expect(access.isDownloading()).toBe(true);
    finish();
    await download;
    expect(access.isDownloading()).toBe(false);
  });

  test('releases access even when a download throws', async () => {
    await expect(access.withDownload(async () => { throw new Error('failed'); })).rejects.toThrow('failed');
    const release = access.acquirePurge();
    release();
  });

  test('keeps the archive occupied until every overlapping download finishes', async () => {
    let finish;
    const first = access.withDownload(() => new Promise((resolve) => { finish = resolve; }));
    await access.withDownload(async () => {});
    expect(() => access.acquirePurge()).toThrow(/active downloads/);
    finish();
    await first;
    const release = access.acquirePurge();
    release();
  });

  describe('prepare (Tributary)', () => {
    test('runs before the download when no other download uses the archive', async () => {
      const order = [];
      await access.withDownload(async () => order.push('run'), async () => order.push('prepare'));
      expect(order).toEqual(['prepare', 'run']);
    });

    test('is skipped while another download is running', async () => {
      let finish;
      const first = access.withDownload(() => new Promise((resolve) => { finish = resolve; }));
      const prepare = jest.fn();
      await access.withDownload(async () => {}, prepare);
      expect(prepare).not.toHaveBeenCalled();
      finish();
      await first;
    });

    test('holds back other downloads and purges until it finishes', async () => {
      let finishPrepare;
      const prepare = () => new Promise((resolve) => { finishPrepare = resolve; });
      const first = access.withDownload(async () => {}, prepare);
      const secondRun = jest.fn();
      const second = access.withDownload(secondRun, jest.fn());
      expect(() => access.acquirePurge()).toThrow(/active downloads/);
      await Promise.resolve();
      expect(secondRun).not.toHaveBeenCalled();
      finishPrepare();
      await Promise.all([first, second]);
      expect(secondRun).toHaveBeenCalledTimes(1);
    });

    test('a failing prepare still lets the download run and frees the lock', async () => {
      const run = jest.fn().mockResolvedValue('done');
      await expect(access.withDownload(run, async () => { throw new Error('boom'); })).resolves.toBe('done');
      access.acquirePurge()();
    });
  });
});
