/* eslint-env jest */
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const supertest = require('supertest');

jest.mock('../../logger');

const createChangelogRoutes = require('../changelog');

const verifyToken = (req, res, next) => (req.headers['x-access-token'] === 'good' ? next() : res.status(401).json({ error: 'no token' }));
const makeApp = (filePath) => express().use(createChangelogRoutes({ verifyToken, filePath }));

test('serves the file and needs the token', async () => {
  const file = path.join(fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'cl-')), 'CHANGELOG.md');
  fs.writeFileSync(file, '# Changelog\n\n## [0.1.0]\n');
  const app = makeApp(file);
  expect((await supertest(app).get('/api/changelog')).status).toBe(401);
  const res = await supertest(app).get('/api/changelog').set('x-access-token', 'good');
  expect(res.status).toBe(200);
  expect(res.text).toBe('# Changelog\n\n## [0.1.0]\n');
});

test('answers 404 when the file is missing', async () => {
  const res = await supertest(makeApp('/nonexistent/CHANGELOG.md')).get('/api/changelog').set('x-access-token', 'good');
  expect(res.status).toBe(404);
});

test('the repository CHANGELOG.md is where the route looks by default', () => {
  expect(fs.existsSync(path.join(__dirname, '../../../CHANGELOG.md'))).toBe(true);
});

test('the Dockerfile copies CHANGELOG.md into the image', () => {
  const dockerfile = fs.readFileSync(path.join(__dirname, '../../../Dockerfile'), 'utf8');
  expect(dockerfile).toMatch(/^COPY CHANGELOG\.md \.\/CHANGELOG\.md$/m);
});
