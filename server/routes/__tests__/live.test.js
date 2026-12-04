/* eslint-env jest */
const express = require('express');
const supertest = require('supertest');
const createLiveRoutes = require('../live');

function makeApp({ stop = true, authorized = true, recordNow = jest.fn().mockResolvedValue({ id: 7, youTubeVideoName: 'On air' }) } = {}) {
  const status = { recordings: [{ videoId: 4 }], live: [], recordingCount: 1, maxRecordings: 3, lastCheck: null };
  const liveRecorder = { status: jest.fn().mockResolvedValue(status), stop: jest.fn().mockReturnValue(stop), recordNow, checkSoon: jest.fn().mockResolvedValue() };
  const verifyToken = (req, res, next) => (authorized ? next() : res.status(401).json({ error: 'no token' }));
  const app = express();
  app.use(express.json());
  app.use(createLiveRoutes({ verifyToken, liveRecorder }));
  return { app, liveRecorder, status };
}

describe('live routes', () => {
  test('GET /api/live passes the status through', async () => {
    const { app, status } = makeApp();
    const res = await supertest(app).get('/api/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(status);
  });

  test('GET /api/live starts a check only when asked to refresh', async () => {
    const { app, liveRecorder, status } = makeApp();
    await supertest(app).get('/api/live');
    expect(liveRecorder.checkSoon).not.toHaveBeenCalled();
    const res = await supertest(app).get('/api/live?refresh=1');
    expect(liveRecorder.checkSoon).toHaveBeenCalledTimes(1);
    expect(res.body).toEqual(status);
  });

  test('POST stop answers 200 when a recording was stopped', async () => {
    const { app, liveRecorder } = makeApp();
    const res = await supertest(app).post('/api/live/4/stop');
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/stopped/);
    expect(liveRecorder.stop).toHaveBeenCalledWith(4);
  });

  test('POST stop answers 400 when nothing is recorded under that id', async () => {
    const { app } = makeApp({ stop: false });
    const res = await supertest(app).post('/api/live/9/stop');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Video is not being recorded' });
  });

  test('POST record starts a recording from a link or a channel id, the channel winning', async () => {
    const { app, liveRecorder } = makeApp();
    const res = await supertest(app).post('/api/live/record').send({ url: ' https://kick.com/guy ' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ videoId: 7, title: 'On air' });
    expect(liveRecorder.recordNow).toHaveBeenCalledWith({ url: 'https://kick.com/guy' });

    await supertest(app).post('/api/live/record').send({ url: 'https://kick.com/guy', channelId: 'kick-1' });
    expect(liveRecorder.recordNow).toHaveBeenLastCalledWith({ channelId: 'kick-1' });
  });

  test('POST record needs a link or a channel', async () => {
    const { app, liveRecorder } = makeApp();
    for (const body of [{}, { url: '  ' }, { url: 5 }, { channelId: {} }]) {
      expect((await supertest(app).post('/api/live/record').send(body)).status).toBe(400);
    }
    expect(liveRecorder.recordNow).not.toHaveBeenCalled();
  });

  test('POST record passes a refusal on, words a coded failure, and hides anything else', async () => {
    const answer = async (error) => {
      const { app } = makeApp({ recordNow: jest.fn().mockRejectedValue(error) });
      const res = await supertest(app).post('/api/live/record').send({ channelId: 'kick-1' });
      return [res.status, res.body];
    };
    expect(await answer(Object.assign(new Error('Kick Guy is not live right now.'), { status: 409 })))
      .toEqual([409, { error: 'Kick Guy is not live right now.' }]);
    expect(await answer(Object.assign(new Error('Not a YouTube channel URL'), { code: 'INVALID_CHANNEL_URL' })))
      .toEqual([400, { error: 'Not a YouTube channel URL', errorCode: 'INVALID_CHANNEL_URL' }]);
    expect(await answer(new Error('ECONNRESET at 10.0.0.2'))).toEqual([500, { error: 'Could not start the recording' }]);
  });

  test('every route needs a token', async () => {
    const { app, liveRecorder } = makeApp({ authorized: false });
    expect((await supertest(app).get('/api/live')).status).toBe(401);
    expect((await supertest(app).post('/api/live/4/stop')).status).toBe(401);
    expect((await supertest(app).post('/api/live/record').send({ channelId: 'kick-1' })).status).toBe(401);
    expect(liveRecorder.stop).not.toHaveBeenCalled();
    expect(liveRecorder.recordNow).not.toHaveBeenCalled();
  });
});
