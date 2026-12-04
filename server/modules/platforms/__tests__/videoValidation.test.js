/* eslint-env jest */

// The link check for another platform's pasted video, through the helper.
jest.mock('child_process');
jest.mock('../../../logger');
jest.mock('../../../models', () => ({ Channel: { findOne: jest.fn() } }));
jest.mock('../../archiveModule', () => ({ isVideoInArchive: jest.fn() }));

const childProcess = require('child_process');
const { Channel } = require('../../../models');
const archiveModule = require('../../archiveModule');
const { validateVideo } = require('../videoValidation');

const PASTED = 'https://rumble.com/v6abc-some-title.html?utm_source=x';
const CLEANED = 'https://rumble.com/v6abc-some-title.html';

const VIDEO = {
  video_id: 'v6xyz9',
  title: 'Some title',
  url: CLEANED,
  duration: 95,
  upload_date: '2026-11-02',
  published_at: '2026-11-02T10:00:00',
  thumbnail_url: 'https://1a-1791.com/video/s8/thumb.jpg',
  live_status: 'not_live',
  availability: null,
  content_type: 'video',
  expires_at: null,
  channel_name: 'Some Channel',
  channel_url: 'https://rumble.com/c/Some',
  channel_id: 'Some',
};

// Answers per helper command (args: [cli.py, command, url]).
function helperAnswers(answers) {
  childProcess.execFile.mockImplementation((cmd, args, options, callback) => {
    const answer = answers[args[1]];
    setImmediate(() => callback(answer.error ? Object.assign(new Error('exit 1'), { code: 1 }) : null, JSON.stringify(answer), ''));
    return { stdin: { on: jest.fn(), end: jest.fn() } };
  });
}

describe('platform videoValidation.validateVideo', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Channel.findOne.mockResolvedValue(null);
    archiveModule.isVideoInArchive.mockResolvedValue(false);
  });

  test('a Rumble link answers its own link, thumbnail and id, with the stored channel', async () => {
    helperAnswers({ platform: { platform: 'rumble', kind: 'video', url: CLEANED }, video: VIDEO });
    Channel.findOne.mockResolvedValueOnce({ channel_id: 'rumble-Some' });
    archiveModule.isVideoInArchive.mockResolvedValue(true);

    const result = await validateVideo(PASTED);

    expect(result).toEqual({
      isValidUrl: true,
      isAlreadyDownloaded: true,
      isMembersOnly: false,
      membersAccess: null,
      metadata: {
        youtubeId: 'v6xyz9',
        url: CLEANED,
        thumbnailUrl: 'https://1a-1791.com/video/s8/thumb.jpg',
        channelName: 'Some Channel',
        channelId: 'rumble-Some',
        videoTitle: 'Some title',
        duration: 95,
        publishedAt: Date.UTC(2026, 10, 2, 10) / 1000,
        availability: 'public',
        media_type: 'video',
      },
    });
    expect(childProcess.execFile.mock.calls[1][1].slice(1)).toEqual(['video', CLEANED]);
    expect(Channel.findOne.mock.calls[0][0].where).toEqual({ platform: 'rumble', platform_channel_id: 'Some' });
    expect(archiveModule.isVideoInArchive).toHaveBeenCalledWith('v6xyz9');
  });

  test('no stored channel gives a null channelId and unknown fields their defaults', async () => {
    helperAnswers({
      platform: { platform: 'rumble', kind: 'video', url: CLEANED },
      video: { ...VIDEO, channel_name: null, thumbnail_url: null, duration: null, published_at: null, upload_date: null },
    });

    const { metadata } = await validateVideo(PASTED);

    expect(metadata.channelId).toBeNull();
    expect(metadata.channelName).toBe('Unknown');
    expect(metadata.thumbnailUrl).toBeNull();
    expect(metadata.duration).toBe(0);
    expect(metadata.publishedAt).toBeNull();
    expect(Channel.findOne.mock.calls[1][0].where).toEqual({ platform: 'rumble', url: ['https://rumble.com/c/Some'] });
  });

  test.each(['is_live', 'is_upcoming'])('a %s video is refused as a live stream', async (liveStatus) => {
    helperAnswers({ platform: { platform: 'rumble', kind: 'video', url: CLEANED }, video: { ...VIDEO, live_status: liveStatus } });

    expect(await validateVideo(PASTED)).toEqual({
      isValidUrl: false,
      error: 'This is a live stream, not a saved video. Live recording is a separate feature.',
      errorCode: 'LIVE_STREAM',
      // Only a stream that is on air can be recorded now
      ...(liveStatus === 'is_live' ? { isLive: true } : {}),
    });
  });

  test('a channel link is not a single video, and the helper is not asked to read it', async () => {
    helperAnswers({ platform: { platform: 'rumble', kind: 'channel', url: 'https://rumble.com/c/Some' } });

    expect(await validateVideo('https://rumble.com/c/Some')).toEqual({
      isValidUrl: false,
      error: 'A channel link, not a single video: https://rumble.com/c/Some',
      errorCode: 'NOT_A_VIDEO',
    });
    expect(childProcess.execFile).toHaveBeenCalledTimes(1);
  });

  test('a helper failure answers its message and code', async () => {
    helperAnswers({
      platform: { platform: 'rumble', kind: 'video', url: CLEANED },
      video: { error: 'Could not read a video at this link' },
    });

    expect(await validateVideo(PASTED)).toEqual({
      isValidUrl: false,
      error: 'Could not read a video at this link',
      errorCode: 'CHANNEL_NOT_FOUND',
    });
  });
});
