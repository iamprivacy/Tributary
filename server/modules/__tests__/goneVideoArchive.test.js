/* eslint-env jest */
jest.mock('../../models', () => ({ Video: { findAll: jest.fn() }, ChannelVideo: { findAll: jest.fn() } }));
jest.mock('../configModule', () => ({ directoryPath: '/data', getConfig: jest.fn() }));
jest.mock('../archiveModule', () => ({
  readArchivedIds: jest.fn(),
  filterArchivedVideoIds: jest.fn(),
  removeVideosFromArchive: jest.fn(),
}));
jest.mock('../libraryRootCheck', () => ({ checkLibraryAvailable: jest.fn(), libraryCheckCoversRows: jest.fn() }));
jest.mock('../../logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const { Video, ChannelVideo } = require('../../models');
const configModule = require('../configModule');
const archiveModule = require('../archiveModule');
const { libraryCheckCoversRows } = require('../libraryRootCheck');
const gone = require('../goneVideoArchive');

const removedRows = [
  { youtubeId: 'deleted', removed_reason: 'user_deleted' },
  { youtubeId: 'marked', removed_reason: 'marked_deleted' },
  { youtubeId: 'legacy', removed_reason: null },
  { youtubeId: 'missing', removed_reason: 'not_found' },
  { youtubeId: 'ignored', removed_reason: 'user_deleted' },
];

beforeEach(() => {
  jest.clearAllMocks();
  configModule.getConfig.mockReturnValue({});
  // The query itself leaves out auto_removal rows; 'cleaned' is in the archive only.
  Video.findAll.mockResolvedValue(removedRows);
  ChannelVideo.findAll.mockResolvedValue([{ youtube_id: 'ignored' }]);
  libraryCheckCoversRows.mockResolvedValue(false);
  archiveModule.readArchivedIds.mockReturnValue(new Set(['deleted', 'marked', 'legacy', 'missing', 'ignored', 'cleaned', 'present']));
  archiveModule.removeVideosFromArchive.mockImplementation(async (ids) => ids.length);
});

describe('releaseGoneVideos', () => {
  test('frees deleted, marked, legacy and missing videos, never ignored or cleanup-removed ones', async () => {
    const removed = await gone.releaseGoneVideos();

    expect(archiveModule.removeVideosFromArchive).toHaveBeenCalledWith(['deleted', 'marked', 'legacy', 'missing']);
    expect(removed).toBe(4);
    const { where } = Video.findAll.mock.calls[0][0];
    expect(where.removed).toBe(true);
  });

  test('keeps missing videos while the downloads folder looks unmounted', async () => {
    libraryCheckCoversRows.mockResolvedValue(true);

    await gone.releaseGoneVideos();

    expect(archiveModule.removeVideosFromArchive).toHaveBeenCalledWith(['deleted', 'marked', 'legacy']);
  });

  test('does nothing when download history is kept', async () => {
    configModule.getConfig.mockReturnValue({ keepDownloadHistory: true });

    expect(await gone.releaseGoneVideos()).toBe(0);
    expect(Video.findAll).not.toHaveBeenCalled();
    expect(archiveModule.removeVideosFromArchive).not.toHaveBeenCalled();
  });

  test('leaves the archive file alone when nothing would go', async () => {
    archiveModule.readArchivedIds.mockReturnValue(new Set(['present']));

    expect(await gone.releaseGoneVideos()).toBe(0);
    expect(archiveModule.removeVideosFromArchive).not.toHaveBeenCalled();
  });
});

describe('heldIds', () => {
  test('returns what yt-dlp will still skip: archived ids not released first', async () => {
    archiveModule.filterArchivedVideoIds.mockReturnValue(new Set(['deleted', 'cleaned']));

    expect(await gone.heldIds(['deleted', 'cleaned', 'never'])).toEqual(new Set(['cleaned']));
  });

  test('holds every archived id when history is kept', async () => {
    configModule.getConfig.mockReturnValue({ keepDownloadHistory: true });
    archiveModule.filterArchivedVideoIds.mockReturnValue(new Set(['deleted', 'cleaned']));

    expect(await gone.heldIds(['deleted', 'cleaned'])).toEqual(new Set(['deleted', 'cleaned']));
  });
});

describe('heldCount', () => {
  test('leaves out lines the next download frees anyway', async () => {
    // Of the forgettable lines, only the cleanup-removed one survives the next download.
    Video.findAll
      .mockResolvedValueOnce([{ youtubeId: 'present' }])
      .mockResolvedValueOnce(removedRows);

    expect(await gone.heldCount()).toBe(1);
  });

  test('counts every forgettable line when history is kept', async () => {
    configModule.getConfig.mockReturnValue({ keepDownloadHistory: true });
    Video.findAll.mockResolvedValueOnce([{ youtubeId: 'present' }]);

    expect(await gone.heldCount()).toBe(5);
  });
});

describe('forget', () => {
  beforeEach(() => {
    Video.findAll.mockResolvedValue([{ youtubeId: 'present' }]);
  });

  test('all: frees every line without a file, cleanup-removed and row-less ones too, but not ignored', async () => {
    await gone.forget({ all: true });

    expect(Video.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { removed: false } }));
    expect(archiveModule.removeVideosFromArchive).toHaveBeenCalledWith(['deleted', 'marked', 'legacy', 'missing', 'cleaned']);
  });

  test('ids: frees only the named videos that are archived, have no file and are not ignored', async () => {
    await gone.forget({ youtubeIds: ['cleaned', 'present', 'ignored', 'not-archived', 'cleaned'] });

    expect(archiveModule.removeVideosFromArchive).toHaveBeenCalledWith(['cleaned']);
  });

  test('works whatever the setting says', async () => {
    configModule.getConfig.mockReturnValue({ keepDownloadHistory: true });

    await gone.forget({ youtubeIds: ['deleted'] });

    expect(archiveModule.removeVideosFromArchive).toHaveBeenCalledWith(['deleted']);
  });
});
