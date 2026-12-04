/* eslint-env jest */

jest.mock('../../modules/channelSettingsModule', () => ({
  validateSubFolder: jest.fn().mockReturnValue({ valid: true }),
}));
jest.mock('../../models/channelvideo', () => ({}));
jest.mock('../../modules/storageUsage', () => ({ getChannelBreakdown: jest.fn() }));

const express = require('express');
const createChannelRoutes = require('../channels');
const storageUsage = require('../../modules/storageUsage');
const { findRouteHandler } = require('../../__tests__/testUtils');

const PATH = '/api/channels/:channelId/storage';

const createResponse = () => {
  const res = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

const getHandler = () => {
  const router = createChannelRoutes({
    verifyToken: (req, res, next) => next(),
    channelModule: {},
    archiveModule: {},
    channelDownloadAllModule: {},
    ratingMapper: require('../../modules/ratingMapper'),
    storageGuard: { isPausedError: jest.fn(() => false) },
  });
  const app = express();
  app.use(router);
  return findRouteHandler(app, 'get', PATH);
};

const request = () => ({ params: { channelId: 'UC123' }, log: { info: jest.fn(), error: jest.fn() } });

beforeEach(() => jest.clearAllMocks());

describe('GET /api/channels/:channelId/storage', () => {
  test('returns the channel storage by kind', async () => {
    const breakdown = { totalBytes: 10, kinds: [{ key: 'videos', bytes: 10, files: 1 }] };
    storageUsage.getChannelBreakdown.mockResolvedValue(breakdown);
    const res = createResponse();

    await getHandler()(request(), res);

    expect(storageUsage.getChannelBreakdown).toHaveBeenCalledWith('UC123');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(breakdown);
  });

  test('returns 500 when the query fails', async () => {
    storageUsage.getChannelBreakdown.mockRejectedValue(new Error('db down'));
    const res = createResponse();

    await getHandler()(request(), res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'Failed to get channel storage' });
  });
});
