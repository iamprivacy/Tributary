/* eslint-env jest */

jest.mock('../../logger');

describe('storageUsage', () => {
  let storageUsage;
  let mockSequelize;

  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();

    mockSequelize = { query: jest.fn() };
    jest.doMock('../../db.js', () => ({
      Sequelize: { QueryTypes: { SELECT: 'SELECT' } },
      sequelize: mockSequelize
    }));

    storageUsage = require('../storageUsage');
  });

  describe('getDownloadedBytes', () => {
    test('returns the summed size as a number', async () => {
      mockSequelize.query.mockResolvedValue([{ totalBytes: '5368709120' }]);

      await expect(storageUsage.getDownloadedBytes()).resolves.toBe(5368709120);
    });

    test('counts video and MP3 bytes of videos not marked removed', async () => {
      mockSequelize.query.mockResolvedValue([{ totalBytes: 0 }]);

      await storageUsage.getDownloadedBytes();

      const [sql] = mockSequelize.query.mock.calls[0];
      expect(sql).toContain(storageUsage.STORED_BYTES_SQL);
      expect(sql).toContain('videos.removed = 0');
    });

    test('returns 0 when the query yields no row', async () => {
      mockSequelize.query.mockResolvedValue([]);

      await expect(storageUsage.getDownloadedBytes()).resolves.toBe(0);
    });

    test('propagates query errors so callers can fail open or closed', async () => {
      mockSequelize.query.mockRejectedValue(new Error('db down'));

      await expect(storageUsage.getDownloadedBytes()).rejects.toThrow('db down');
    });
  });

  describe('getChannelBreakdown', () => {
    const withChannel = (rows, channelId = 'UC1') => rows.map((row) => ({ channel_id: channelId, ...row }));
    const answer = (videos, mp3, clips) => {
      mockSequelize.query.mockImplementation((sql) => Promise.resolve(withChannel(
        sql.includes('FROM clips') ? clips : sql.includes('audio_file_size') ? mp3 : videos
      )));
    };

    test('splits the channel by tab, MP3 and saved clips, largest first', async () => {
      answer(
        [{ kind: 'video', files: 3, bytes: '3000' }, { kind: 'livestream', files: '1', bytes: 5000 }, { kind: 'short', files: 2, bytes: 200 }],
        [{ files: 4, bytes: 400 }],
        [{ files: 1, bytes: 50 }]
      );

      await expect(storageUsage.getChannelBreakdown('UC1')).resolves.toEqual({
        totalBytes: 8650,
        kinds: [
          { key: 'streams', bytes: 5000, files: 1 },
          { key: 'videos', bytes: 3000, files: 3 },
          { key: 'mp3', bytes: 400, files: 4 },
          { key: 'shorts', bytes: 200, files: 2 },
          { key: 'saved_clips', bytes: 50, files: 1 },
        ],
      });
      mockSequelize.query.mock.calls.forEach(([sql, options]) => {
        expect(options.replacements).toEqual({ channelIds: ['UC1'] });
        expect(sql).toMatch(/removed = 0|status = 'ready'/);
      });
    });

    test('leaves out kinds the channel has nothing of', async () => {
      answer([{ kind: 'video', files: 2, bytes: 900 }], [{ files: 0, bytes: null }], [{ files: 0, bytes: null }]);

      await expect(storageUsage.getChannelBreakdown('UC1')).resolves.toEqual({
        totalBytes: 900,
        kinds: [{ key: 'videos', bytes: 900, files: 2 }],
      });
    });

    test('counts a media type no tab knows with the videos', async () => {
      answer([{ kind: 'video', files: 1, bytes: 100 }, { kind: 'odd', files: 1, bytes: 20 }], [], []);

      const { kinds } = await storageUsage.getChannelBreakdown('UC1');

      expect(kinds).toEqual([{ key: 'videos', bytes: 120, files: 2 }]);
    });

    test('a channel with nothing on disk has an empty breakdown', async () => {
      answer([], [], []);

      await expect(storageUsage.getChannelBreakdown('UC1')).resolves.toEqual({ totalBytes: 0, kinds: [] });
    });
  });

  describe('getChannelBreakdowns', () => {
    test('answers many channels at once, grouped by channel', async () => {
      mockSequelize.query.mockImplementation((sql) => Promise.resolve(
        sql.includes('FROM clips')
          ? [{ channel_id: 'UC2', files: 1, bytes: 30 }]
          : sql.includes('audio_file_size')
            ? [{ channel_id: 'UC1', files: 1, bytes: 10 }]
            : [{ channel_id: 'UC1', kind: 'video', files: 2, bytes: 500 }, { channel_id: 'UC2', kind: 'short', files: 3, bytes: 60 }]
      ));

      const result = await storageUsage.getChannelBreakdowns(['UC1', 'UC2', 'UC3', 'UC1', '']);

      expect(result.get('UC1')).toEqual({
        totalBytes: 510,
        kinds: [{ key: 'videos', bytes: 500, files: 2 }, { key: 'mp3', bytes: 10, files: 1 }],
      });
      expect(result.get('UC2')).toEqual({
        totalBytes: 90,
        kinds: [{ key: 'shorts', bytes: 60, files: 3 }, { key: 'saved_clips', bytes: 30, files: 1 }],
      });
      expect(result.has('UC3')).toBe(false);
      mockSequelize.query.mock.calls.forEach(([sql, options]) => {
        expect(options.replacements).toEqual({ channelIds: ['UC1', 'UC2', 'UC3'] });
        expect(sql).toContain('GROUP BY');
      });
    });

    test('runs no query without channels', async () => {
      await expect(storageUsage.getChannelBreakdowns([])).resolves.toEqual(new Map());
      expect(mockSequelize.query).not.toHaveBeenCalled();
    });
  });
});
