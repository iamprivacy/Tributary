/* eslint-env jest */

// Errors in a run of other platforms' links are named by the link that
// caused them, not by the previous video.
jest.mock('../../../logger');
jest.mock('../../messageEmitter', () => ({ emitMessage: jest.fn() }));
jest.mock('../../ytDlpRunner', () => ({ isMembersOnlyError: () => false, isTerminatedAccountError: () => false }));
jest.mock('../../../models', () => ({
  JobVideoDownload: { findOrCreate: jest.fn().mockResolvedValue([{}, true]) },
}));

const YtdlpOutputRouter = require('../../download/YtdlpOutputRouter');
const videoActivity = require('../../download/videoActivity');

const makeMonitor = () => ({
  processProgress: jest.fn().mockReturnValue(null),
  snapshot: jest.fn((state) => ({ state })),
});
const makeTimeoutController = () => ({ noteLine: jest.fn(), noteActivity: jest.fn() });
describe('YtdlpOutputRouter: other platforms (Tributary)', () => {
  const { YtdlpErrorTracker } = require('../../download/YtdlpErrorTracker');
  const twitch = 'https://www.twitch.tv/shroud/clip/Slug';
  const kick = 'https://kick.com/adinross/clips/clip_01J8RGZRKHXHXXKJEHGRM932A5';
  let router;
  let tracker;

  beforeEach(() => {
    jest.clearAllMocks();
    videoActivity.entries.clear();
    tracker = new YtdlpErrorTracker({
      persistMembersOnlyAvailability: jest.fn(),
      persistTerminatedChannel: jest.fn(),
      emitWarningMessage: jest.fn(),
    });
    router = new YtdlpOutputRouter({
      jobId: 'job-123',
      config: { enableStallDetection: false },
      monitor: makeMonitor(),
      errorTracker: tracker,
      timeoutController: makeTimeoutController(),
      links: [twitch, kick],
    });
  });

  it('blames an error on the link that caused it, not the previous video', () => {
    router.handleStdoutChunk(Buffer.from([
      `[twitch:clips] Extracting URL: ${twitch}`,
      '[info] 3714643254: Downloading 1 format(s): 1080',
      '[download] Destination: /tmp/shroud/shroud - Clip - 3714643254/shroud - Clip [3714643254].mp4',
      `[kick:clips] Extracting URL: ${kick}`,
      'ERROR: [kick:clips] clip_01J8RGZRKHXHXXKJEHGRM932A5: Unable to download JSON metadata',
      '',
    ].join('\n')));
    expect(tracker.failedVideos.has('3714643254')).toBe(false);
    expect(tracker.failedVideos.get(kick)).toEqual(expect.objectContaining({ youtubeId: kick, url: kick }));
    expect(router.downloadedIds.has('3714643254')).toBe(true);
  });

  it('a nested extraction (Rumble page to embed) does not replace the link', () => {
    const rumble = 'https://rumble.com/v7chsm8-clip.html';
    router.links = new Set([rumble]);
    router.handleStdoutChunk(Buffer.from([
      `[Rumble] Extracting URL: ${rumble}`,
      '[RumbleEmbed] Extracting URL: https://rumble.com/embed/v7ab4m0/',
      '[info] v7ab4m0: Downloading 1 format(s): mp4-480p',
      'ERROR: unable to write data',
      '',
    ].join('\n')));
    expect(tracker.failedVideos.get('v7ab4m0')).toEqual(expect.objectContaining({ url: rumble }));
  });

  it('reads archive skips of platform ids', () => {
    router.handleStdoutChunk(Buffer.from('[download] v7ab4m0: has already been recorded in the archive\n'));
    expect(router.archiveSkippedIds.has('v7ab4m0')).toBe(true);
  });
});

afterAll(() => videoActivity.entries.clear());
