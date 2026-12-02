jest.mock('../../../logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));
jest.mock('../../configModule', () => ({ getConfig: jest.fn() }));
jest.mock('../serverRegistry', () => ({ getEnabledAdapters: jest.fn() }));
jest.mock('../../plexModule', () => ({ refreshLibrariesForSubfolders: jest.fn().mockResolvedValue() }));

const logger = require('../../../logger');
const configModule = require('../../configModule');
const serverRegistry = require('../serverRegistry');
const plexModule = require('../../plexModule');
const { refreshAfterDownload, refreshAfterFile } = require('../libraryRefresh');

const makeAdapter = (serverType) => ({
  serverType,
  refreshAfterDownload: jest.fn().mockResolvedValue(),
});

describe('libraryRefresh.refreshAfterDownload', () => {
  const config = { jellyfinEnabled: true };

  beforeEach(() => {
    jest.clearAllMocks();
    configModule.getConfig.mockReturnValue(config);
  });

  test('asks each enabled media server to refresh once, using the current config', async () => {
    const jellyfin = makeAdapter('jellyfin');
    const emby = makeAdapter('emby');
    serverRegistry.getEnabledAdapters.mockReturnValue([jellyfin, emby]);

    await refreshAfterDownload();

    expect(serverRegistry.getEnabledAdapters).toHaveBeenCalledWith(config);
    expect(jellyfin.refreshAfterDownload).toHaveBeenCalledTimes(1);
    expect(emby.refreshAfterDownload).toHaveBeenCalledTimes(1);
  });

  test('does nothing when no media server is connected', async () => {
    serverRegistry.getEnabledAdapters.mockReturnValue([]);

    await expect(refreshAfterDownload()).resolves.toBeUndefined();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test('logs a warning and still refreshes the other servers when one fails', async () => {
    const jellyfin = makeAdapter('jellyfin');
    const emby = makeAdapter('emby');
    jellyfin.refreshAfterDownload.mockRejectedValue(new Error('boom'));
    serverRegistry.getEnabledAdapters.mockReturnValue([jellyfin, emby]);

    await expect(refreshAfterDownload()).resolves.toBeUndefined();

    expect(emby.refreshAfterDownload).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ serverType: 'jellyfin' }),
      'Post-download library refresh failed'
    );
  });

  test('logs a warning instead of rejecting when the adapters cannot be resolved', async () => {
    serverRegistry.getEnabledAdapters.mockImplementation(() => { throw new Error('bad config'); });

    await expect(refreshAfterDownload()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe('libraryRefresh.refreshAfterFile', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    configModule.directoryPath = '/data';
    configModule.getConfig.mockReturnValue({});
    serverRegistry.getEnabledAdapters.mockReturnValue([]);
  });

  test('refreshes Plex for the root library of a file in a channel folder, then the other servers', async () => {
    const jellyfin = makeAdapter('jellyfin');
    serverRegistry.getEnabledAdapters.mockReturnValue([jellyfin]);

    await refreshAfterFile('/data/Chan/Other/clip [clip-1].mp4');

    expect(plexModule.refreshLibrariesForSubfolders).toHaveBeenCalledWith([null], {});
    expect(jellyfin.refreshAfterDownload).toHaveBeenCalledTimes(1);
  });

  test('passes the force option on to Plex', async () => {
    await refreshAfterFile('/data/Chan/Other/clip [clip-1].mp4', { force: true });

    expect(plexModule.refreshLibrariesForSubfolders).toHaveBeenCalledWith([null], { force: true });
  });

  test('uses the subfolder of a file saved under one', async () => {
    await refreshAfterFile('/data/__music/Chan/Season 2026/ep.mp4');

    expect(plexModule.refreshLibrariesForSubfolders).toHaveBeenCalledWith(['music'], {});
  });

  test('a Plex failure only logs and the other servers are still asked', async () => {
    const emby = makeAdapter('emby');
    serverRegistry.getEnabledAdapters.mockReturnValue([emby]);
    plexModule.refreshLibrariesForSubfolders.mockRejectedValueOnce(new Error('down'));

    await expect(refreshAfterFile('/data/Chan/ep.mp4')).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ err: expect.any(Error) }), 'Could not refresh Plex after a saved file');
    expect(emby.refreshAfterDownload).toHaveBeenCalledTimes(1);
  });
});
