/* eslint-env jest */
const express = require('express');
const supertest = require('supertest');

jest.mock('../../logger');

const createCreatorRoutes = require('../creators');

let creatorsModule;

function makeApp() {
  const verifyToken = (req, res, next) => (req.headers['x-access-token'] === 'good' ? next() : res.status(401).json({ error: 'no token' }));
  const app = express();
  app.use(createCreatorRoutes({ verifyToken, creatorsModule }));
  return app;
}

const LIST = [{ id: 2, name: 'Alpha', channels: [{ channel_id: 'kick-a', uploader: 'Alpha K', platform: 'kick' }] }];

beforeEach(() => {
  creatorsModule = { list: jest.fn().mockResolvedValue(LIST) };
});

test('GET /api/creators needs the token', async () => {
  const res = await supertest(makeApp()).get('/api/creators');
  expect(res.status).toBe(401);
  expect(creatorsModule.list).not.toHaveBeenCalled();
});

test('GET /api/creators answers the list', async () => {
  const res = await supertest(makeApp()).get('/api/creators').set('x-access-token', 'good');
  expect(res.status).toBe(200);
  expect(res.body).toEqual(LIST);
});

test('GET /api/creators answers 500 with the error when the list fails', async () => {
  creatorsModule.list.mockRejectedValue(new Error('db down'));
  const res = await supertest(makeApp()).get('/api/creators').set('x-access-token', 'good');
  expect(res.status).toBe(500);
  expect(res.body).toEqual({ error: 'db down' });
});
