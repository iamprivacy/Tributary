/* eslint-env jest */
const express = require('express');
const supertest = require('supertest');
const createLiveRoutes = require('../live');

function makeApp({ stop = true, authorized = true } = {}) {
  const status = { recordings: [{ videoId: 4 }], live: [], recordingCount: 1, maxRecordings: 3, lastCheck: null };
  const liveRecorder = { status: jest.fn().mockResolvedValue(status), stop: jest.fn().mockReturnValue(stop) };
  const verifyToken = (req, res, next) => (authorized ? next() : res.status(401).json({ error: 'no token' }));
  const app = express();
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

  test('both routes need a token', async () => {
    const { app, liveRecorder } = makeApp({ authorized: false });
    expect((await supertest(app).get('/api/live')).status).toBe(401);
    expect((await supertest(app).post('/api/live/4/stop')).status).toBe(401);
    expect(liveRecorder.stop).not.toHaveBeenCalled();
  });
});
