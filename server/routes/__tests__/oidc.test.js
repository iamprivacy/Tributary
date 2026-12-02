/* eslint-env jest */
const express = require('express');
const supertest = require('supertest');

jest.mock('../../logger');
jest.mock('../../db', () => ({ Session: { create: jest.fn() } }));

const db = require('../../db');
const realOidc = require('../../modules/oidc/oidcModule');
const createOidcRoutes = require('../oidc');

const CODE = 'c'.repeat(64);
const COOKIE_ID = 'd'.repeat(64);
let oidcModule;
let log;
let getClientAddress;

function makeApp({ trustProxy = false } = {}) {
  const app = express();
  if (trustProxy) app.set('trust proxy', true);
  app.use(express.json());
  app.use((req, res, next) => { req.log = log; next(); });
  app.use(createOidcRoutes({ configModule: {}, getClientAddress, oidcModule }));
  app.post('/auth/login', (req, res) => res.json({ youtarr: true }));
  return app;
}

beforeEach(() => {
  delete process.env.AUTH_ENABLED;
  log = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  getClientAddress = jest.fn(() => '203.0.113.9');
  db.Session.create = jest.fn(async () => ({}));
  oidcModule = {
    readEnv: jest.fn(() => ({ providerName: 'Pocket ID' })),
    isEnabled: jest.fn(() => true),
    localLoginEnabled: jest.fn(() => true),
    startLogin: jest.fn(async () => ({ url: 'https://id.example/authorize?state=s', cookieId: COOKIE_ID })),
    finishLogin: jest.fn(async () => ({ username: 'stub', claims: { sub: 'user-1' } })),
    issueCode: jest.fn(() => CODE),
    exchangeCode: jest.fn((code) => (code === CODE ? { token: 'tok', username: 'stub' } : null)),
  };
});

afterEach(() => {
  delete process.env.AUTH_ENABLED;
});

describe('OIDC routes', () => {
  test('status in the three states', async () => {
    let res = await supertest(makeApp()).get('/auth/oidc/status');
    expect(res.body).toEqual({ enabled: true, providerName: 'Pocket ID', localLogin: true });

    oidcModule.isEnabled.mockReturnValue(false);
    res = await supertest(makeApp()).get('/auth/oidc/status');
    expect(res.body).toEqual({ enabled: false, providerName: 'Pocket ID', localLogin: true });

    oidcModule.isEnabled.mockReturnValue(true);
    oidcModule.localLoginEnabled.mockReturnValue(false);
    process.env.AUTH_ENABLED = 'false';
    res = await supertest(makeApp()).get('/auth/oidc/status');
    expect(res.body).toEqual({ enabled: false, providerName: 'Pocket ID', localLogin: true });

    delete process.env.AUTH_ENABLED;
    res = await supertest(makeApp()).get('/auth/oidc/status');
    expect(res.body).toEqual({ enabled: true, providerName: 'Pocket ID', localLogin: false });
  });

  test('login sets the handshake cookie and goes to the provider; Secure only behind HTTPS', async () => {
    let res = await supertest(makeApp()).get('/auth/oidc/login');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('https://id.example/authorize?state=s');
    const cookie = res.headers['set-cookie'][0];
    expect(cookie).toBe(`tributary_oidc=${COOKIE_ID}; HttpOnly; SameSite=Lax; Path=/auth/oidc; Max-Age=600`);

    res = await supertest(makeApp({ trustProxy: true })).get('/auth/oidc/login').set('X-Forwarded-Proto', 'https');
    expect(res.headers['set-cookie'][0]).toMatch(/; HttpOnly; SameSite=Lax; Path=\/auth\/oidc; Max-Age=600; Secure$/);
  });

  test('login when not set up, or when discovery fails, goes back to the sign-in page', async () => {
    oidcModule.isEnabled.mockReturnValue(false);
    let res = await supertest(makeApp()).get('/auth/oidc/login');
    expect(res.headers.location).toBe(`/login#oidc_error=${encodeURIComponent('Sign-in with an identity provider is not set up')}`);
    expect(res.headers['set-cookie']).toBeUndefined();

    oidcModule.isEnabled.mockReturnValue(true);
    oidcModule.startLogin.mockRejectedValue(new Error('Discovery answered 500'));
    res = await supertest(makeApp()).get('/auth/oidc/login');
    expect(res.headers.location).toBe(`/login#oidc_error=${encodeURIComponent('Sign in with Pocket ID failed; see the log')}`);
    expect(log.error).toHaveBeenCalled();
  });

  test('a provider error goes to the log quoted and never to the page', async () => {
    const res = await supertest(makeApp()).get('/auth/oidc/callback')
      .query({ error: 'access_denied', error_description: '<script>evil</script>' });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`/login#oidc_error=${encodeURIComponent('Pocket ID refused the sign-in')}`);
    expect(res.headers.location).not.toMatch(/evil|access_denied/);
    expect(log.warn.mock.calls[0][0]).toContain('"<script>evil</script>"');
    expect(oidcModule.finishLogin).not.toHaveBeenCalled();
  });

  test('callback success makes a session like /auth/login and hands back a one-time code', async () => {
    const res = await supertest(makeApp()).get('/auth/oidc/callback')
      .query({ state: 's', code: 'provider-code' })
      .set('Cookie', `other=1; tributary_oidc=${COOKIE_ID}`)
      .set('User-Agent', 'test-agent');
    expect(oidcModule.finishLogin).toHaveBeenCalledWith({ state: 's', code: 'provider-code', cookieId: COOKIE_ID });
    expect(db.Session.create).toHaveBeenCalledWith(expect.objectContaining({
      session_token: expect.stringMatching(/^[0-9a-f-]{36}$/),
      username: 'stub',
      user_agent: 'test-agent',
      ip_address: '203.0.113.9',
      expires_at: expect.any(Date),
    }));
    const { session_token: token, expires_at: expires } = db.Session.create.mock.calls[0][0];
    expect(expires.getTime() - Date.now()).toBeGreaterThan(7 * 24 * 60 * 60 * 1000 - 60000);
    expect(oidcModule.issueCode).toHaveBeenCalledWith(token, 'stub');
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/^\/login#oidc=[0-9a-f]{64}$/);
    expect(res.headers['set-cookie'][0]).toBe('tributary_oidc=; HttpOnly; SameSite=Lax; Path=/auth/oidc; Max-Age=0');
    expect(log.info).toHaveBeenCalledWith('Signed in with Pocket ID: stub');
  });

  test('callback failure shows only the user-facing texts', async () => {
    oidcModule.finishLogin.mockRejectedValueOnce(new Error(realOidc.NOT_ALLOWED));
    let res = await supertest(makeApp()).get('/auth/oidc/callback').query({ state: 's', code: 'x' });
    expect(res.headers.location).toBe(`/login#oidc_error=${encodeURIComponent(realOidc.NOT_ALLOWED)}`);

    oidcModule.finishLogin.mockRejectedValueOnce(new Error(realOidc.UNKNOWN_REQUEST));
    res = await supertest(makeApp()).get('/auth/oidc/callback').query({ state: 's', code: 'x' });
    expect(res.headers.location).toBe(`/login#oidc_error=${encodeURIComponent(realOidc.UNKNOWN_REQUEST)}`);

    oidcModule.finishLogin.mockRejectedValueOnce(new Error('Token endpoint answered 400'));
    res = await supertest(makeApp()).get('/auth/oidc/callback').query({ state: 's', code: 'x' });
    expect(res.headers.location).toBe(`/login#oidc_error=${encodeURIComponent('Sign in with Pocket ID failed; see the log')}`);
    expect(db.Session.create).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledTimes(3);
  });

  test('exchange answers the token once, then 401; a malformed code is 400', async () => {
    const app = makeApp();
    let res = await supertest(app).post('/auth/oidc/exchange').send({ code: CODE });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ token: 'tok', username: 'stub' });

    oidcModule.exchangeCode.mockReturnValue(null);
    res = await supertest(app).post('/auth/oidc/exchange').send({ code: CODE });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Sign-in code is unknown or has expired' });

    res = await supertest(app).post('/auth/oidc/exchange').send({ code: 'short' });
    expect(res.status).toBe(400);
    res = await supertest(app).post('/auth/oidc/exchange').send({ code: 5 });
    expect(res.status).toBe(400);
  });

  test('POST /auth/login is refused while local sign-in is off and falls through otherwise', async () => {
    oidcModule.localLoginEnabled.mockReturnValue(false);
    let res = await supertest(makeApp()).post('/auth/login').send({ username: 'a', password: 'b' });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Sign in with Pocket ID' });
    res = await supertest(makeApp()).post('/Auth/Login/').send({});
    expect(res.status).toBe(403);
    res = await supertest(makeApp()).get('/auth/login');
    expect(res.status).toBe(404);

    process.env.AUTH_ENABLED = 'false';
    res = await supertest(makeApp()).post('/auth/login').send({});
    expect(res.status).toBe(200);
    delete process.env.AUTH_ENABLED;

    oidcModule.localLoginEnabled.mockReturnValue(true);
    res = await supertest(makeApp()).post('/auth/login').send({});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ youtarr: true });
  });

  test('the 31st sign-in request in a minute is refused', async () => {
    const app = makeApp();
    for (let i = 0; i < 30; i += 1) {
      expect((await supertest(app).get('/auth/oidc/status')).status).toBe(200);
    }
    const res = await supertest(app).get('/auth/oidc/status');
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: 'Too many sign-in requests. Please wait a minute.' });
  });

  test('the factory needs getClientAddress', () => {
    expect(() => createOidcRoutes({ configModule: {} })).toThrow('getClientAddress dependency is required');
  });
});
