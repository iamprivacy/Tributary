const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { ipKeyGenerator } = require('express-rate-limit');
const db = require('../db');
const { createRateLimiter } = require('../middleware/rateLimiter');
const realOidcModule = require('../modules/oidc/oidcModule');

const COOKIE = 'tributary_oidc';
const COOKIE_ATTRS = 'HttpOnly; SameSite=Lax; Path=/auth/oidc';
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const HEX64 = /^[0-9a-f]{64}$/;
// The only failure texts the sign-in page may show; anything else stays in the log
const USER_FACING = new Set([realOidcModule.UNKNOWN_REQUEST, realOidcModule.NOT_ALLOWED]);

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return '';
}

/**
 * Sign-in with an OpenID Connect provider (Tributary). Mounted before
 * Youtarr's auth routes so its POST /auth/login gate runs first and can turn
 * the username and password off (LOCAL_LOGIN=false) while the provider is on.
 */
function createOidcRoutes({ configModule, getClientAddress, oidcModule = realOidcModule }) {
  if (typeof getClientAddress !== 'function') {
    throw new Error('getClientAddress dependency is required');
  }
  void configModule; // passed like the other auth factories; nothing here reads the config yet

  const router = express.Router();
  const platformAuth = () => process.env.AUTH_ENABLED === 'false';
  const enabled = () => !platformAuth() && oidcModule.isEnabled();
  const providerName = () => oidcModule.readEnv().providerName;
  const fail = (res, message) => res.redirect(302, `/login#oidc_error=${encodeURIComponent(message)}`);

  const limiter = createRateLimiter({
    max: 30,
    keyGenerator: (req) => {
      const address = getClientAddress(req);
      return !address || address === 'unknown' ? 'unknown' : ipKeyGenerator(address);
    },
    error: 'Too many sign-in requests. Please wait a minute.',
  });
  router.use('/auth/oidc', limiter);

  router.get('/auth/oidc/status', (req, res) => {
    res.json({
      enabled: enabled(),
      providerName: providerName(),
      localLogin: platformAuth() || oidcModule.localLoginEnabled(),
    });
  });

  router.get('/auth/oidc/login', async (req, res) => {
    if (!enabled()) return fail(res, 'Sign-in with an identity provider is not set up');
    try {
      const { url, cookieId } = await oidcModule.startLogin();
      res.setHeader('Set-Cookie', `${COOKIE}=${cookieId}; ${COOKIE_ATTRS}; Max-Age=600${req.secure ? '; Secure' : ''}`);
      return res.redirect(302, url);
    } catch (error) {
      req.log.error({ err: error }, `OIDC sign-in with ${providerName()} could not start`);
      return fail(res, `Sign in with ${providerName()} failed; see the log`);
    }
  });

  router.get('/auth/oidc/callback', async (req, res) => {
    const name = providerName();
    if (!enabled()) return fail(res, 'Sign-in with an identity provider is not set up');
    if (req.query.error) {
      // The provider's text arrives in the URL, so anyone can write it: quoted in the log, never shown
      req.log.warn(`OIDC provider refused the sign-in: ${JSON.stringify(String(req.query.error))} ${JSON.stringify(String(req.query.error_description || ''))}`);
      return fail(res, `${name} refused the sign-in`);
    }
    try {
      const { username } = await oidcModule.finishLogin({
        state: req.query.state,
        code: req.query.code,
        cookieId: readCookie(req, COOKIE),
      });

      const sessionToken = uuidv4();
      const expiresAt = new Date(Date.now() + SESSION_MS);
      await db.Session.create({
        session_token: sessionToken,
        username: username,
        user_agent: req.headers['user-agent'],
        ip_address: getClientAddress(req),
        expires_at: expiresAt
      });

      res.setHeader('Set-Cookie', `${COOKIE}=; ${COOKIE_ATTRS}; Max-Age=0${req.secure ? '; Secure' : ''}`);
      req.log.info(`Signed in with ${name}: ${username}`);
      return res.redirect(302, `/login#oidc=${oidcModule.issueCode(sessionToken, username)}`);
    } catch (error) {
      req.log.error({ err: error }, `OIDC sign-in with ${name} could not be completed`);
      return fail(res, USER_FACING.has(error?.message) ? error.message : `Sign in with ${name} failed; see the log`);
    }
  });

  router.post('/auth/oidc/exchange', (req, res) => {
    const code = req.body?.code;
    if (typeof code !== 'string' || !HEX64.test(code)) {
      return res.status(400).json({ error: 'Invalid sign-in code' });
    }
    const result = oidcModule.exchangeCode(code);
    if (!result) return res.status(401).json({ error: 'Sign-in code is unknown or has expired' });
    return res.json({ token: result.token, username: result.username });
  });

  // Runs before Youtarr's POST /auth/login, which stays untouched. A path
  // middleware, not a route: it matches every spelling that route matches
  // (any case, trailing slash) and adds no second /auth/login route.
  router.use('/auth/login', function localLoginGate(req, res, next) {
    if (req.method !== 'POST' || platformAuth() || oidcModule.localLoginEnabled()) return next();
    return res.status(403).json({ error: `Sign in with ${providerName()}` });
  });

  return router;
}

module.exports = createOidcRoutes;
