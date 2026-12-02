/* eslint-env jest */

// The manual download route takes other platforms' links, cleaned by the
// helper, and leaves YouTube links to Youtarr's own parser.
const express = require('express');
const request = require('supertest');

jest.mock('child_process');
jest.mock('../../../logger');

const childProcess = require('child_process');

function helperAnswers(answerFor) {
  childProcess.execFile.mockImplementation((cmd, args, options, callback) => {
    const answer = answerFor(args[2]);
    setImmediate(() => callback(answer.error ? Object.assign(new Error('exit 1'), { code: 1 }) : null, JSON.stringify(answer), ''));
    return { stdin: { on: jest.fn(), end: jest.fn() } };
  });
}

describe('POST /triggerspecificdownloads with other platforms', () => {
  let app;
  let enqueue;

  beforeEach(() => {
    jest.clearAllMocks();
    app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.log = { error: jest.fn() }; next(); });
    enqueue = jest.fn().mockResolvedValue({ queued: 1, acceptedIds: [], alreadyActiveIds: [] });
    app.use(require('../../../routes/videos')({
      verifyToken: (req, res, next) => next(),
      videosModule: {},
      downloadModule: { doGroupedManualDownloads: enqueue },
      videoLocalStatus: { applyLocalVideoStatus: jest.fn() },
      storageGuard: { isPausedError: () => false },
      youtubeUrlParser: require('../../youtubeUrlParser'),
    }));
  });

  test('queues the cleaned link, keeping Kick\'s clip id; YouTube is untouched', async () => {
    helperAnswers((url) => ({
      platform: 'kick', kind: 'video', url: url.startsWith('https://kick.com/adinross?clip=')
        ? 'https://kick.com/adinross/clips/clip_01J8RGZRKHXHXXKJEHGRM932A5' : url,
    }));
    await request(app).post('/triggerspecificdownloads').send({
      urls: ['https://kick.com/adinross?clip=clip_01J8RGZRKHXHXXKJEHGRM932A5&utm_source=x', 'https://youtu.be/aaaaaaaaaaa'],
    }).expect(200);
    expect(enqueue.mock.calls[0][0].body.urls).toEqual([
      'https://kick.com/adinross/clips/clip_01J8RGZRKHXHXXKJEHGRM932A5',
      'https://www.youtube.com/watch?v=aaaaaaaaaaa',
    ]);
    expect(childProcess.execFile).toHaveBeenCalledTimes(1);
    expect(childProcess.execFile.mock.calls[0][1].slice(1)).toEqual(['platform', 'https://kick.com/adinross?clip=clip_01J8RGZRKHXHXXKJEHGRM932A5&utm_source=x']);
  });

  test('takes the platform video id and prefixed channel id the link check answered', async () => {
    helperAnswers((url) => ({ platform: 'rumble', kind: 'video', url }));
    await request(app).post('/triggerspecificdownloads').send({
      urls: ['https://rumble.com/v6abc-title.html', 'https://youtu.be/aaaaaaaaaaa'],
      videoChannelMap: { v6xyz9: 'rumble-Some', aaaaaaaaaaa: 'UCaaaaaaaaaaaaaaaaaaaaaa' },
    }).expect(200);
    expect(enqueue).toHaveBeenCalledTimes(1);

    for (const videoChannelMap of [{ v6xyz9: 'Some' }, { v6xyz9: 'rumble-a/b' }, { 'v6 x': 'rumble-Some' }]) {
      await request(app).post('/triggerspecificdownloads')
        .send({ urls: ['https://rumble.com/v6abc-title.html'], videoChannelMap }).expect(400);
    }
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  test('refuses a channel link and a link the helper refuses', async () => {
    helperAnswers(() => ({ platform: 'rumble', kind: 'channel', url: 'https://rumble.com/c/Some' }));
    const channel = await request(app).post('/triggerspecificdownloads')
      .send({ urls: ['https://rumble.com/c/Some'] }).expect(400);
    expect(channel.body).toEqual({ error: 'URL 1 is not a single video: https://rumble.com/c/Some' });

    helperAnswers(() => ({ error: 'Links to private addresses are not allowed' }));
    await request(app).post('/triggerspecificdownloads')
      .send({ urls: ['https://rumble.com/v1-x.html'] }).expect(400);
    expect(enqueue).not.toHaveBeenCalled();
  });

  // The enqueue is mocked here; the yt-dlp arguments of a re-download are
  // proved in downloadArgs.test.js (no --download-archive, impersonation).
  test('a deleted video\'s link goes through with allowRedownload, real link kept', async () => {
    helperAnswers((url) => ({ platform: url.includes('twitch') ? 'twitch' : 'rumble', kind: 'video', url }));
    const links = ['https://rumble.com/v7ab4m0-title.html', 'https://www.twitch.tv/shroud/clip/Slug', 'https://youtu.be/aaaaaaaaaaa'];
    await request(app).post('/triggerspecificdownloads').send({
      urls: links, overrideSettings: { allowRedownload: true },
    }).expect(200);
    const { body } = enqueue.mock.calls[0][0];
    expect(body.urls).toEqual([links[0], links[1], 'https://www.youtube.com/watch?v=aaaaaaaaaaa']);
    expect(body.overrideSettings.allowRedownload).toBe(true);
  });
});
