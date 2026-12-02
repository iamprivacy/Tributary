const express = require('express');
const request = require('supertest');
const { securityHeaders } = require('../securityHeaders');

function buildApp() {
  const app = express();
  app.enable('trust proxy');
  app.use(securityHeaders);
  app.get('/', (req, res) => res.send('page'));
  app.get('/api/x', (req, res) => res.json({ ok: true }));
  app.get('/swagger/', (req, res) => res.send('docs'));
  return app;
}

describe('securityHeaders', () => {
  const app = buildApp();

  test.each(['/', '/api/x'])('sets the policy headers on %s', async (path) => {
    const res = await request(app).get(path);
    expect(res.headers['content-security-policy']).toBeDefined();
    expect(res.headers['referrer-policy']).toBe('same-origin');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });

  test('the policy allows only own scripts and no plugins or eval', async () => {
    const csp = (await request(app).get('/')).headers['content-security-policy'];
    expect(csp).toContain('script-src \'self\'');
    expect(csp).toContain('object-src \'none\'');
    expect(csp).toContain('frame-ancestors \'none\'');
    expect(csp).not.toContain('unsafe-eval');
  });

  test('connections stay on the same host (its websocket included)', async () => {
    const csp = (await request(app).get('/')).headers['content-security-policy'];
    expect(csp.split('; ')).toContain('connect-src \'self\'');
    expect(csp).not.toMatch(/\bwss?:/);
  });

  test('leaves swagger pages alone', async () => {
    const res = await request(app).get('/swagger/');
    expect(res.headers['content-security-policy']).toBeUndefined();
    expect(res.headers['referrer-policy']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBeUndefined();
    expect(res.headers['x-frame-options']).toBeUndefined();
  });

  test('sends HSTS only over https', async () => {
    const plain = await request(app).get('/');
    expect(plain.headers['strict-transport-security']).toBeUndefined();

    const secure = await request(app).get('/').set('X-Forwarded-Proto', 'https');
    expect(secure.headers['strict-transport-security']).toBe('max-age=31536000');
  });
});
