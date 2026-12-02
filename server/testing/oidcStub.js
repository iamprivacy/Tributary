/**
 * A tiny OpenID Connect provider for tests and local checks (Tributary).
 * Never for real use: it signs in a fixed user without asking anything.
 *
 *   node server/testing/oidcStub.js <port> [issuer]
 *
 * Listens on 127.0.0.1, or on OIDC_STUB_HOST when set (a container check
 * needs 0.0.0.0 so another container can reach it). The issuer (default http://127.0.0.1:<port>) is what
 * the discovery document advertises; it never checks the Host header, so a
 * container can be given an issuer address that reaches this process.
 */
const crypto = require('crypto');
const http = require('http');

const STUB_CLIENT_ID = 'stub-client';
const STUB_CLIENT_SECRET = 'stub-secret';
const STUB_USER = {
  sub: 'user-1',
  name: 'Stub User',
  preferred_username: 'stub',
  email: 'stub@example.com',
  groups: ['tributary'],
};

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};
const b64url = (value) => Buffer.from(value).toString('base64url');

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function startOidcStub({ port = 0, issuer, host = '127.0.0.1' } = {}) {
  const codes = new Map(); // code -> { redirect_uri, code_challenge, state }
  const tokens = new Set();
  let base = issuer;

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://stub');
      if (req.method === 'GET' && url.pathname === '/.well-known/openid-configuration') {
        return json(res, 200, {
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          userinfo_endpoint: `${base}/userinfo`,
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_basic'],
        });
      }
      if (req.method === 'GET' && url.pathname === '/authorize') {
        const q = url.searchParams;
        if (q.get('client_id') !== STUB_CLIENT_ID || q.get('response_type') !== 'code'
          || q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge') || !q.get('redirect_uri')) {
          return json(res, 400, { error: 'invalid_request' });
        }
        // A stub: any redirect_uri is accepted
        const code = crypto.randomBytes(16).toString('hex');
        codes.set(code, { redirect_uri: q.get('redirect_uri'), code_challenge: q.get('code_challenge'), state: q.get('state') });
        const target = new URL(q.get('redirect_uri'));
        target.searchParams.set('code', code);
        if (q.get('state') !== null) target.searchParams.set('state', q.get('state'));
        res.writeHead(302, { Location: target.toString() });
        return res.end();
      }
      if (req.method === 'POST' && url.pathname === '/token') {
        const expected = `Basic ${Buffer.from(`${STUB_CLIENT_ID}:${STUB_CLIENT_SECRET}`).toString('base64')}`;
        if (req.headers.authorization !== expected) return json(res, 401, { error: 'invalid_client' });
        const form = new URLSearchParams(await readBody(req));
        if (form.get('grant_type') !== 'authorization_code') return json(res, 400, { error: 'unsupported_grant_type' });
        const entry = codes.get(form.get('code'));
        codes.delete(form.get('code'));
        const verifier = form.get('code_verifier') || '';
        if (!entry || entry.redirect_uri !== form.get('redirect_uri')
          || crypto.createHash('sha256').update(verifier).digest('base64url') !== entry.code_challenge) {
          return json(res, 400, { error: 'invalid_grant' });
        }
        const accessToken = crypto.randomBytes(16).toString('hex');
        tokens.add(accessToken);
        const now = Math.floor(Date.now() / 1000);
        const idToken = `${b64url(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${b64url(JSON.stringify({
          iss: base, aud: STUB_CLIENT_ID, sub: STUB_USER.sub, iat: now, exp: now + 300,
        }))}.`;
        return json(res, 200, { access_token: accessToken, id_token: idToken, token_type: 'Bearer', expires_in: 300 });
      }
      if (req.method === 'GET' && url.pathname === '/userinfo') {
        const token = (req.headers.authorization || '').replace(/^Bearer /, '');
        if (!tokens.has(token)) return json(res, 401, { error: 'invalid_token' });
        return json(res, 200, STUB_USER);
      }
      return json(res, 404, { error: 'not_found' });
    } catch (error) {
      return json(res, 500, { error: 'server_error', error_description: error.message });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const actual = server.address().port;
      base = (base || `http://127.0.0.1:${actual}`).replace(/\/+$/, '');
      resolve({
        issuer: base,
        port: actual,
        close: () => new Promise((done) => {
          server.closeAllConnections?.();
          server.close(() => done());
        }),
      });
    });
  });
}

module.exports = { startOidcStub, STUB_CLIENT_ID, STUB_CLIENT_SECRET, STUB_USER };

if (require.main === module) {
  const [port, issuer] = process.argv.slice(2);
  startOidcStub({ port: Number(port) || 0, issuer, host: process.env.OIDC_STUB_HOST || undefined }).then((stub) => {
    console.log(stub.issuer);
  }, (error) => {
    console.error(error.message);
    process.exit(1);
  });
}
