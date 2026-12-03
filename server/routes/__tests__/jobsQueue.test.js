/* eslint-env jest */

const express = require('express');
const request = require('supertest');

jest.mock('../../logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() }));
jest.mock('../../modules/download/queueDetails', () => ({ build: jest.fn() }));

const queueDetails = require('../../modules/download/queueDetails');
const createJobRoutes = require('../jobs');

function appWith(snapshot) {
  const app = express();
  app.use((req, res, next) => { req.log = { error: jest.fn() }; next(); });
  app.use(createJobRoutes({
    verifyToken: (req, res, next) => next(),
    jobModule: {},
    downloadModule: { getCurrentActivitySnapshot: () => snapshot },
    videoActivity: {},
    storageGuard: {},
  }));
  return app;
}

describe('GET /api/jobs/queue', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    queueDetails.build.mockResolvedValue({ jobs: [] });
  });

  test('passes the live download to the queue read', async () => {
    const res = await request(appWith({
      jobId: 'j1', terminal: false,
      activity: { youtubeId: 'aaaaaaaaaaa', videoInfo: { title: 'A video', channel: 'Chan' }, currentChannelName: 'Chan' },
    })).get('/api/jobs/queue');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ jobs: [] });
    expect(queueDetails.build).toHaveBeenCalledWith({ jobId: 'j1', youtubeId: 'aaaaaaaaaaa', title: 'A video', channelName: 'Chan' });
  });

  test('ignores a finished run and the placeholder title', async () => {
    await request(appWith({ jobId: 'j1', terminal: true, activity: { youtubeId: 'x' } })).get('/api/jobs/queue');
    expect(queueDetails.build).toHaveBeenLastCalledWith({});
    await request(appWith({ jobId: 'j1', terminal: false, activity: { videoInfo: { title: 'Unknown Title' } } })).get('/api/jobs/queue');
    expect(queueDetails.build).toHaveBeenLastCalledWith({ jobId: 'j1', youtubeId: null, title: null, channelName: null });
  });

  test('answers 500 when the read fails', async () => {
    queueDetails.build.mockRejectedValue(new Error('db down'));
    const res = await request(appWith({ jobId: null, terminal: true, activity: null })).get('/api/jobs/queue');
    expect(res.status).toBe(500);
  });
});
