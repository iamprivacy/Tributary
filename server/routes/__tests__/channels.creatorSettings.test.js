/* eslint-env jest */

const mockUpdate = jest.fn();
jest.mock('../../modules/channelSettingsModule', () => ({
  validateSubFolder: jest.fn().mockReturnValue({ valid: true }),
  updateChannelSettings: (...args) => mockUpdate(...args),
}));
jest.mock('../../models/channelvideo', () => ({}));

const express = require('express');
const createChannelRoutes = require('../channels');
const { findRouteHandler } = require('../../__tests__/testUtils');

const PATH = '/api/channels/:channelId/settings';

const createResponse = () => {
  const res = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

const handler = () => {
  const app = express();
  app.use(createChannelRoutes({
    verifyToken: (req, res, next) => next(),
    channelModule: {},
    archiveModule: {},
    channelDownloadAllModule: {},
    ratingMapper: require('../../modules/ratingMapper'),
    storageGuard: { isPausedError: jest.fn(() => false) },
  }));
  return findRouteHandler(app, 'put', PATH);
};

const put = async (error) => {
  mockUpdate.mockRejectedValue(error);
  const res = createResponse();
  await handler()({ params: { channelId: 'UC1' }, body: {}, log: { error: jest.fn() } }, res);
  return res;
};

describe('PUT /api/channels/:channelId/settings errors', () => {
  test('a bad creator value answers 400', async () => {
    const res = await put(new Error('Invalid creator: must be a name or null'));
    expect(res.status).toHaveBeenCalledWith(400);
  });

  test('other failures keep answering 500', async () => {
    const res = await put(new Error('Invalid include_clips: must be a boolean'));
    expect(res.status).toHaveBeenCalledWith(500);
  });
});
