/* eslint-env jest */
const express = require('express');
const supertest = require('supertest');

jest.mock('../../logger');

const createPlatformHealthRoutes = require('../platformHealth');

let platformHealth;
const getCachedYtDlpVersion = () => '2026.11.1';

function makeApp() {
  const verifyToken = (req, res, next) => (req.headers['x-access-token'] === 'good' ? next() : res.status(401).json({ error: 'no token' }));
  const app = express();
  app.use(express.json());
  app.use(createPlatformHealthRoutes({ verifyToken, getCachedYtDlpVersion, platformHealth }));
  return app;
}

beforeEach(() => {
  platformHealth = {
    tools: jest.fn(async () => [{ name: 'yt-dlp (YouTube)', version: '2026.11.1', purpose: 'p', problem: null }]),
    platforms: jest.fn(async () => [{ name: 'youtube', channels: 1, lastCheck: null }]),
    test: jest.fn(async () => ({ ok: true, channel: null, videos: 2, seconds: 1.2, message: 'Listed 2 videos in 1.2 s' })),
  };
});

test('both routes need the token', async () => {
  const app = makeApp();
  expect((await supertest(app).get('/api/platform-health')).status).toBe(401);
  expect((await supertest(app).post('/api/platform-health/youtube/test')).status).toBe(401);
});

test('GET answers tools and platforms', async () => {
  const res = await supertest(makeApp()).get('/api/platform-health').set('x-access-token', 'good');
  expect(res.status).toBe(200);
  expect(res.body).toEqual({
    tools: [{ name: 'yt-dlp (YouTube)', version: '2026.11.1', purpose: 'p', problem: null }],
    platforms: [{ name: 'youtube', channels: 1, lastCheck: null }],
  });
  expect(platformHealth.tools).toHaveBeenCalledWith(getCachedYtDlpVersion);
});

test('GET failure is a 500 with an error', async () => {
  platformHealth.platforms.mockRejectedValue(new Error('db down'));
  const res = await supertest(makeApp()).get('/api/platform-health').set('x-access-token', 'good');
  expect(res.status).toBe(500);
  expect(res.body).toEqual({ error: 'db down' });
});

test('POST test answers the test result', async () => {
  const res = await supertest(makeApp()).post('/api/platform-health/twitch/test').set('x-access-token', 'good');
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ ok: true, videos: 2 });
  expect(platformHealth.test).toHaveBeenCalledWith('twitch');
});

test('POST with a bad name is a 400, any other failure a 500', async () => {
  platformHealth.test.mockRejectedValueOnce(Object.assign(new Error('Unknown platform'), { status: 400 }));
  let res = await supertest(makeApp()).post('/api/platform-health/X1/test').set('x-access-token', 'good');
  expect(res.status).toBe(400);
  expect(res.body).toEqual({ error: 'Unknown platform' });
  platformHealth.test.mockRejectedValueOnce(new Error('boom'));
  res = await supertest(makeApp()).post('/api/platform-health/kick/test').set('x-access-token', 'good');
  expect(res.status).toBe(500);
  expect(res.body).toEqual({ error: 'boom' });
});
