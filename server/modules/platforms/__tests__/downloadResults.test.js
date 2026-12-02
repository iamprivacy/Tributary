/* eslint-env jest */

// What a finished run of another platform's links leaves behind: archive
// lines, the ids the finalizer reads, failures named by their real links.
jest.mock('fs');
jest.mock('../../../logger');
jest.mock('../../../models', () => ({ Channel: { findOne: jest.fn() } }));
jest.mock('../../ytDlpRunner', () => ({ isMembersOnlyError: () => false, isTerminatedAccountError: () => false }));

let fs;

describe('archive lines of other platforms', () => {
  let archiveModule;

  beforeEach(() => {
    jest.resetModules();
    fs = require('fs');
    archiveModule = require('../../archiveModule');
    fs.readFileSync = jest.fn(() => 'youtube jNQXAC9IVRw\nrumbleembed v7ab4m0\ntwitchclips 3714643254\nkickclip clip_01J8RGZRKHXHXXKJEHGRM932A5\ndailymotion x8qz79q\n# Not-A-Key bar\n');
    fs.appendFileSync = jest.fn();
    fs.writeFileSync = jest.fn();
  });

  test('readers know every extractor key (other sites too), not other shapes of line', async () => {
    expect(await archiveModule.isVideoInArchive('v7ab4m0')).toBe(true);
    expect(await archiveModule.isVideoInArchive('jNQXAC9IVRw')).toBe(true);
    expect(await archiveModule.isVideoInArchive('x8qz79q')).toBe(true);
    expect(await archiveModule.isVideoInArchive('bar')).toBe(false);
    expect(archiveModule.filterArchivedVideoIds(['3714643254', 'clip_01J8RGZRKHXHXXKJEHGRM932A5', 'x8qz79q', 'bar']))
      .toEqual(new Set(['3714643254', 'clip_01J8RGZRKHXHXXKJEHGRM932A5', 'x8qz79q']));
  });

  test('removing drops the platform line', async () => {
    expect(await archiveModule.removeVideoFromArchive('v7ab4m0')).toBe(true);
    expect(fs.writeFileSync.mock.calls[0][1]).not.toContain('v7ab4m0');
    expect(fs.writeFileSync.mock.calls[0][1]).toContain('youtube jNQXAC9IVRw');
  });

  test('a video is added under its own extractor; YouTube by default', async () => {
    await archiveModule.addVideoToArchive('v7new00', 'rumbleembed');
    await archiveModule.addVideoToArchive('aaaaaaaaaaa');
    expect(fs.appendFileSync.mock.calls.map((call) => call[1])).toEqual(['rumbleembed v7new00\n', 'youtube aaaaaaaaaaa\n']);
  });
});

describe('finished ids and failures', () => {
  let processor;
  let archiveModule;

  beforeEach(() => {
    jest.resetModules();
    jest.doMock('../../archiveModule', () => ({
      getNewVideoUrlsSince: jest.fn(() => ['https://youtu.be/v7ab4m0']),
      readCompleteListLines: jest.fn(() => []),
      addVideoToArchive: jest.fn(),
      removeVideoFromArchive: jest.fn(),
    }));
    fs = require('fs');
    archiveModule = require('../../archiveModule');
    processor = require('../../download/downloadResultProcessor');
  });

  test('a run of platform links reads the archive diff and the files it wrote', () => {
    const urls = processor.resolveUrlsToProcess('Manually Added Urls', ['https://rumble.com/v7chsm8-clip.html'], 4, new Set(['v7ab4m0', 'v7re000']));
    expect(urls).toEqual(['https://youtu.be/v7ab4m0', 'https://youtu.be/v7re000']);
    expect(archiveModule.getNewVideoUrlsSince).toHaveBeenCalledWith(4);
  });

  test('a re-download has no archive diff: the written file still counts', () => {
    archiveModule.getNewVideoUrlsSince.mockReturnValue([]);
    const urls = processor.resolveUrlsToProcess('Manually Added Urls', ['https://rumble.com/v7ab4m0-title.html'], 4, new Set(['v7ab4m0']));
    expect(urls).toEqual(['https://youtu.be/v7ab4m0']);
  });

  test('a YouTube run keeps its own links', () => {
    const urls = processor.resolveUrlsToProcess('Manually Added Urls', ['https://www.youtube.com/watch?v=jNQXAC9IVRw'], 4, new Set(['x']));
    expect(urls).toEqual(['https://youtu.be/jNQXAC9IVRw']);
  });

  test('failed platform videos keep their real links, never youtu.be', () => {
    const { YtdlpErrorTracker } = require('../../download/YtdlpErrorTracker');
    const tracker = new YtdlpErrorTracker({ persistMembersOnlyAvailability: jest.fn(), persistTerminatedChannel: jest.fn(), emitWarningMessage: jest.fn() });
    const twitch = 'https://www.twitch.tv/shroud/clip/Slug';
    const kick = 'https://kick.com/adinross/clips/clip_01J8RGZRKHXHXXKJEHGRM932A5';
    tracker.trackLinkStart(twitch);
    tracker.trackVideoFromDestination('3714643254');
    tracker.trackLinkStart(kick);
    tracker.handleErrorLine('ERROR: [kick:clips] clip_01J8: Unable to download', 'stdout');

    const videoData = [{ youtubeId: '3714643254', fileSize: '100', video_url: twitch }];
    const { successfulVideos, failedVideosList } = processor.partitionDownloadResults(
      videoData, tracker, ['https://youtu.be/3714643254']
    );
    expect(successfulVideos).toEqual(videoData);
    expect(failedVideosList).toEqual([{ youtubeId: kick, error: '[kick:clips] clip_01J8: Unable to download', url: kick }]);
  });

  test('a platform video that failed after its id showed keeps its link', () => {
    const { YtdlpErrorTracker } = require('../../download/YtdlpErrorTracker');
    const tracker = new YtdlpErrorTracker({ persistMembersOnlyAvailability: jest.fn(), persistTerminatedChannel: jest.fn(), emitWarningMessage: jest.fn() });
    const rumble = 'https://rumble.com/v7chsm8-clip.html';
    tracker.trackLinkStart(rumble);
    tracker.trackVideoFromDestination('v7ab4m0');
    tracker.handleErrorLine('ERROR: unable to write', 'stdout');
    const { failedVideosList } = processor.partitionDownloadResults(
      [{ youtubeId: 'v7ab4m0', fileSize: null, video_url: rumble }], tracker, ['https://youtu.be/v7ab4m0']
    );
    expect(failedVideosList).toEqual([expect.objectContaining({ youtubeId: 'v7ab4m0', url: rumble })]);
  });

  test('allowRedownload records a platform video under its extractor', async () => {
    fs.existsSync = jest.fn(() => true);
    await processor.reconcileArchive({
      allowRedownload: true,
      failedVideosList: [],
      videoData: [
        { youtubeId: 'v7ab4m0', filePath: '/x.mp4', archivePrefix: 'rumbleembed' },
        { youtubeId: 'aaaaaaaaaaa', filePath: '/y.mp4' },
      ],
      errorTracker: { failedVideos: new Map() },
    });
    expect(archiveModule.addVideoToArchive.mock.calls).toEqual([['v7ab4m0', 'rumbleembed'], ['aaaaaaaaaaa']]);
  });
});

describe('matchDownloadedChannel', () => {
  let Channel;
  let matchDownloadedChannel;
  let isPlatformChannelId;
  const row = { channel_id: 'twitch-37402112', uploader: 'shroud', folder_name: 'shroud' };

  beforeEach(() => {
    jest.resetModules();
    ({ Channel } = require('../../../models'));
    ({ matchDownloadedChannel, isPlatformChannelId } = require('../downloads'));
  });

  test('a clip finds the streamer\'s channel by the platform\'s id', async () => {
    Channel.findOne.mockResolvedValueOnce(row);
    const found = await matchDownloadedChannel({
      webpage_url: 'https://www.twitch.tv/shroud/clip/Slug', channel_id: '37402112', uploader: 'clipper',
    });
    expect(found).toBe(row);
    expect(Channel.findOne.mock.calls[0][0].where).toEqual({ platform: 'twitch', platform_channel_id: '37402112' });
  });

  test('then by the channel link (Rumble gives no channel id; Twitch VODs a login)', async () => {
    Channel.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(row);
    await matchDownloadedChannel({ webpage_url: 'https://www.twitch.tv/videos/2944495782', channel_id: 'x', uploader_id: 'shroud' });
    expect(Channel.findOne.mock.calls[1][0].where).toEqual({ platform: 'twitch', url: ['https://www.twitch.tv/shroud'] });

    Channel.findOne.mockReset().mockResolvedValueOnce(null);
    await matchDownloadedChannel({ webpage_url: 'https://rumble.com/v7chsm8-clip.html', channel_url: 'https://rumble.com/c/Some' });
    expect(Channel.findOne.mock.calls[0][0].where).toEqual({ platform: 'rumble', url: ['https://rumble.com/c/Some'] });
  });

  test('an Odysee video finds its channel by the link without the claim id', async () => {
    Channel.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(row);
    await matchDownloadedChannel({
      webpage_url: 'https://odysee.com/clip:73a9', channel_id: '3fda836a', channel_url: 'https://odysee.com/@lbry:3fda836a',
    });
    expect(Channel.findOne.mock.calls[1][0].where).toEqual({
      platform: 'odysee', url: ['https://odysee.com/@lbry:3fda836a', 'https://odysee.com/@lbry'],
    });
  });

  test('YouTube videos are never matched here', async () => {
    expect(await matchDownloadedChannel({ webpage_url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw', channel_id: 'UCx' })).toBeNull();
    expect(Channel.findOne).not.toHaveBeenCalled();
    expect(isPlatformChannelId('UC4QobU6STFB0P71PMvOGN5A')).toBe(false);
    expect(isPlatformChannelId('kick-875396')).toBe(true);
  });
});
