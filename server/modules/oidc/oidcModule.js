const crypto = require('crypto');
const logger = require('../../logger');

const CALLBACK_PATH = '/auth/oidc/callback';
const SCOPES = 'openid email profile groups';
const PENDING_MS = 10 * 60 * 1000;
const PENDING_MAX = 1000;
const CODE_MS = 60 * 1000;
const USERNAME_MAX = 32; // Youtarr's userNameMaxLength
const UNKNOWN_REQUEST = 'The sign-in request is unknown or has expired';
const NOT_ALLOWED = 'Your account is not in a group allowed to use Tributary';
const HEX64 = /^[0-9a-f]{64}$/;

const env = (name) => (process.env[name] || '').trim();
const noSlash = (value) => value.replace(/\/+$/, '');
const base64url = (buffer) => buffer.toString('base64url');
const formEncode = (value) => encodeURIComponent(value).replace(/%20/g, '+');

/**
 * Sign-in with an OpenID Connect provider such as Pocket ID (Tributary).
 *
 * On with OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET, and needs
 * PUBLIC_URL: the callback address is built from it, never from request
 * headers a proxy could forge. Authorization code flow with PKCE (S256) as a
 * confidential client (client_secret_basic); who signed in comes from the
 * userinfo endpoint, so the id_token is never parsed. Pending sign-ins and
 * one-time codes live in this process only.
 */
const oidcModule = {
  UNKNOWN_REQUEST,
  NOT_ALLOWED,
  CALLBACK_PATH,
  HEX64,
  _pending: new Map(), // state -> { verifier, cookieId, created }
  _codes: new Map(), // one-time code -> { token, username, created }
  _discovery: null,
  _warnedNoPublicUrl: false,
  _warnedLocalLogin: false,

  readEnv() {
    const localLogin = env('LOCAL_LOGIN').toLowerCase();
    return {
      issuer: noSlash(env('OIDC_ISSUER')),
      clientId: env('OIDC_CLIENT_ID'),
      clientSecret: env('OIDC_CLIENT_SECRET'),
      publicUrl: noSlash(env('PUBLIC_URL')),
      providerName: env('OIDC_PROVIDER_NAME') || 'Pocket ID',
      allowedGroups: new Set(env('OIDC_ALLOWED_GROUPS').split(',').map((g) => g.trim()).filter(Boolean)),
      localLoginWanted: !['0', 'false', 'no', 'off'].includes(localLogin),
    };
  },

  isConfigured() {
    const { issuer, clientId, clientSecret } = this.readEnv();
    return Boolean(issuer && clientId && clientSecret);
  },

  isEnabled() {
    if (!this.isConfigured()) return false;
    if (this.readEnv().publicUrl) return true;
    if (!this._warnedNoPublicUrl) {
      this._warnedNoPublicUrl = true;
      logger.error('OIDC is configured but PUBLIC_URL is not; sign-in with the provider is off');
    }
    return false;
  },

  /** LOCAL_LOGIN=false counts only while the provider is on, so a broken provider setup never locks everyone out. */
  localLoginEnabled() {
    if (this.readEnv().localLoginWanted) return true;
    if (this.isEnabled()) return false;
    if (!this._warnedLocalLogin) {
      this._warnedLocalLogin = true;
      logger.warn('LOCAL_LOGIN=false is ignored: sign-in with an identity provider is not on');
    }
    return true;
  },

  async discover() {
    if (this._discovery) return this._discovery;
    const { issuer } = this.readEnv();
    const res = await fetch(`${issuer}/.well-known/openid-configuration`, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Discovery answered ${res.status}`);
    const doc = await res.json();
    for (const key of ['authorization_endpoint', 'token_endpoint', 'userinfo_endpoint']) {
      if (typeof doc[key] !== 'string' || !doc[key]) throw new Error(`Discovery has no ${key}`);
    }
    if (noSlash(String(doc.issuer || '')) !== issuer) throw new Error(`Discovery names issuer ${JSON.stringify(doc.issuer)}`);
    this._discovery = doc;
    return doc;
  },

  _prunePending() {
    const now = Date.now();
    for (const [state, entry] of this._pending) {
      if (now - entry.created > PENDING_MS) this._pending.delete(state);
    }
    // A Map iterates in insertion order, so the first keys are the oldest
    for (const state of this._pending.keys()) {
      if (this._pending.size <= PENDING_MAX) break;
      this._pending.delete(state);
    }
  },

  async startLogin() {
    const { clientId, publicUrl } = this.readEnv();
    const doc = await this.discover();
    const state = crypto.randomBytes(32).toString('hex');
    const verifier = base64url(crypto.randomBytes(32)); // 43 characters
    const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
    const cookieId = crypto.randomBytes(32).toString('hex');
    this._pending.set(state, { verifier, cookieId, created: Date.now() });
    this._prunePending();
    const url = new URL(doc.authorization_endpoint);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', publicUrl + CALLBACK_PATH);
    url.searchParams.set('scope', SCOPES);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return { url: url.toString(), cookieId };
  },

  async finishLogin({ state, code, cookieId }) {
    const pending = typeof state === 'string' ? this._pending.get(state) : undefined;
    if (pending) this._pending.delete(state);
    if (!pending || Date.now() - pending.created > PENDING_MS || !HEX64.test(cookieId || '')
      || !crypto.timingSafeEqual(Buffer.from(cookieId, 'hex'), Buffer.from(pending.cookieId, 'hex'))) {
      throw new Error(UNKNOWN_REQUEST);
    }
    if (typeof code !== 'string' || !code) throw new Error('The provider sent no code');

    const { clientId, clientSecret, publicUrl, allowedGroups } = this.readEnv();
    const doc = await this.discover();
    // RFC 6749 2.3.1: id and secret are form-encoded before the Basic header
    const basic = Buffer.from(`${formEncode(clientId)}:${formEncode(clientSecret)}`).toString('base64');
    const tokenRes = await fetch(doc.token_endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        Authorization: `Basic ${basic}`,
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: publicUrl + CALLBACK_PATH,
        code_verifier: pending.verifier,
      }).toString(),
    });
    // The token answer may quote secrets: only the status leaves this function
    if (!tokenRes.ok) throw new Error(`Token endpoint answered ${tokenRes.status}`);
    const tokens = await tokenRes.json().catch(() => ({}));
    if (typeof tokens.access_token !== 'string' || !tokens.access_token) {
      throw new Error(`Token endpoint answered ${tokenRes.status} without an access token`);
    }

    const infoRes = await fetch(doc.userinfo_endpoint, {
      headers: { Authorization: `Bearer ${tokens.access_token}`, Accept: 'application/json' },
    });
    if (!infoRes.ok) throw new Error(`Userinfo endpoint answered ${infoRes.status}`);
    const claims = await infoRes.json();
    if (!claims || typeof claims.sub !== 'string' || !claims.sub) throw new Error('The provider did not say who signed in');

    let groups = claims.groups || [];
    if (typeof groups === 'string') groups = [groups];
    if (!Array.isArray(groups)) groups = [];
    if (allowedGroups.size && !groups.some((group) => allowedGroups.has(group))) {
      logger.warn({ user: claims.email || claims.sub, required: [...allowedGroups] }, 'OIDC sign-in refused: not in an allowed group');
      throw new Error(NOT_ALLOWED);
    }

    const name = [claims.preferred_username, claims.email, claims.name, claims.sub]
      .find((value) => typeof value === 'string' && value.trim());
    return { username: name.trim().slice(0, USERNAME_MAX), claims };
  },

  /** A one-time code the browser trades for the session token (it arrives in the URL fragment). */
  issueCode(sessionToken, username) {
    const now = Date.now();
    for (const [key, entry] of this._codes) {
      if (now - entry.created > CODE_MS) this._codes.delete(key);
    }
    const code = crypto.randomBytes(32).toString('hex');
    this._codes.set(code, { token: sessionToken, username, created: now });
    return code;
  },

  exchangeCode(code) {
    const entry = this._codes.get(code);
    if (!entry) return null;
    this._codes.delete(code);
    if (Date.now() - entry.created > CODE_MS) return null;
    return { token: entry.token, username: entry.username };
  },

  _reset() {
    this._pending.clear();
    this._codes.clear();
    this._discovery = null;
    this._warnedNoPublicUrl = false;
    this._warnedLocalLogin = false;
  },
};

module.exports = oidcModule;
