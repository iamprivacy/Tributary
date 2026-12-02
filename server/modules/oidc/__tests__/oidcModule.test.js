/* eslint-env jest */
jest.mock('../../../logger');

const logger = require('../../../logger');
const oidc = require('../oidcModule');
const { startOidcStub, STUB_CLIENT_ID, STUB_CLIENT_SECRET } = require('../../../testing/oidcStub');

const OIDC_KEYS = ['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'PUBLIC_URL', 'OIDC_PROVIDER_NAME', 'OIDC_ALLOWED_GROUPS', 'LOCAL_LOGIN'];
let stub;

beforeAll(async () => {
  stub = await startOidcStub({ port: 0 });
});

afterAll(() => stub.close());

beforeEach(() => {
  OIDC_KEYS.forEach((key) => delete process.env[key]);
  process.env.OIDC_ISSUER = `${stub.issuer}/`;
  process.env.OIDC_CLIENT_ID = STUB_CLIENT_ID;
  process.env.OIDC_CLIENT_SECRET = STUB_CLIENT_SECRET;
  process.env.PUBLIC_URL = 'https://tributary.example/';
  oidc._reset();
  jest.clearAllMocks();
});

afterEach(() => {
  OIDC_KEYS.forEach((key) => delete process.env[key]);
  jest.restoreAllMocks();
});

// What the browser does: follow the provider's redirect, read code and state from the callback URL
async function authorize(url) {
  const res = await fetch(url, { redirect: 'manual' });
  expect(res.status).toBe(302);
  const back = new URL(res.headers.get('location'));
  expect(back.origin + back.pathname).toBe('https://tributary.example/auth/oidc/callback');
  return { code: back.searchParams.get('code'), state: back.searchParams.get('state') };
}

describe('oidcModule', () => {
  test('readEnv trims values, strips trailing slashes and splits groups', () => {
    process.env.OIDC_ALLOWED_GROUPS = ' a, b ,,';
    process.env.OIDC_PROVIDER_NAME = ' Auth ';
    const env = oidc.readEnv();
    expect(env.issuer).toBe(stub.issuer);
    expect(env.publicUrl).toBe('https://tributary.example');
    expect(env.providerName).toBe('Auth');
    expect([...env.allowedGroups]).toEqual(['a', 'b']);
    expect(env.localLoginWanted).toBe(true);
    delete process.env.OIDC_PROVIDER_NAME;
    expect(oidc.readEnv().providerName).toBe('Pocket ID');
  });

  test('discovery rejects a document naming another issuer, and caches only success', async () => {
    process.env.OIDC_ISSUER = stub.issuer.replace('127.0.0.1', 'localhost');
    await expect(oidc.discover()).rejects.toThrow(/issuer/);
    expect(oidc._discovery).toBeNull();
    process.env.OIDC_ISSUER = stub.issuer;
    const doc = await oidc.discover();
    expect(doc.token_endpoint).toBe(`${stub.issuer}/token`);
    expect(await oidc.discover()).toBe(doc);
  });

  test('startLogin builds the authorize URL with state, S256 challenge and the PUBLIC_URL callback', async () => {
    const { url, cookieId } = await oidc.startLogin();
    const parsed = new URL(url);
    const q = parsed.searchParams;
    expect(parsed.origin + parsed.pathname).toBe(`${stub.issuer}/authorize`);
    expect(q.get('response_type')).toBe('code');
    expect(q.get('client_id')).toBe(STUB_CLIENT_ID);
    expect(q.get('redirect_uri')).toBe('https://tributary.example/auth/oidc/callback');
    expect(q.get('scope')).toBe('openid email profile groups');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.get('state')).toMatch(/^[0-9a-f]{64}$/);
    expect(cookieId).toMatch(/^[0-9a-f]{64}$/);
    const pending = oidc._pending.get(q.get('state'));
    expect(pending.verifier).toHaveLength(43);
    expect(pending.cookieId).toBe(cookieId);
  });

  test('the full hop yields the user and their claims, and the state is single use', async () => {
    const { url, cookieId } = await oidc.startLogin();
    const { code, state } = await authorize(url);
    const result = await oidc.finishLogin({ state, code, cookieId });
    expect(result.username).toBe('stub');
    expect(result.claims).toMatchObject({ sub: 'user-1', email: 'stub@example.com', groups: ['tributary'] });
    await expect(oidc.finishLogin({ state, code, cookieId })).rejects.toThrow(oidc.UNKNOWN_REQUEST);
  });

  test('a wrong cookie, an unknown state or an expired request throw the unknown-request error', async () => {
    let { url, cookieId } = await oidc.startLogin();
    let hop = await authorize(url);
    await expect(oidc.finishLogin({ ...hop, cookieId: 'a'.repeat(64) })).rejects.toThrow(oidc.UNKNOWN_REQUEST);
    await expect(oidc.finishLogin({ code: hop.code, state: 'f'.repeat(64), cookieId })).rejects.toThrow(oidc.UNKNOWN_REQUEST);

    ({ url, cookieId } = await oidc.startLogin());
    hop = await authorize(url);
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 10 * 60 * 1000 + 1);
    await expect(oidc.finishLogin({ ...hop, cookieId })).rejects.toThrow(oidc.UNKNOWN_REQUEST);
  });

  test('a reused code and a verifier mismatch fail at the token endpoint with the status only', async () => {
    const first = await oidc.startLogin();
    const hop = await authorize(first.url);
    await oidc.finishLogin({ ...hop, cookieId: first.cookieId });

    // Same code again under a fresh pending entry
    const second = await oidc.startLogin();
    const secondState = new URL(second.url).searchParams.get('state');
    await expect(oidc.finishLogin({ state: secondState, code: hop.code, cookieId: second.cookieId }))
      .rejects.toThrow('Token endpoint answered 400');

    const third = await oidc.startLogin();
    const thirdHop = await authorize(third.url);
    oidc._pending.get(thirdHop.state).verifier = 'x'.repeat(43);
    await expect(oidc.finishLogin({ ...thirdHop, cookieId: third.cookieId })).rejects.toThrow('Token endpoint answered 400');
  });

  test('OIDC_ALLOWED_GROUPS refuses a user outside the groups and admits a member', async () => {
    process.env.OIDC_ALLOWED_GROUPS = 'other';
    let { url, cookieId } = await oidc.startLogin();
    await expect(oidc.finishLogin({ ...(await authorize(url)), cookieId })).rejects.toThrow(oidc.NOT_ALLOWED);
    expect(logger.warn).toHaveBeenCalled();

    process.env.OIDC_ALLOWED_GROUPS = 'other, tributary';
    ({ url, cookieId } = await oidc.startLogin());
    await expect(oidc.finishLogin({ ...(await authorize(url)), cookieId })).resolves.toMatchObject({ username: 'stub' });
  });

  test('isEnabled needs PUBLIC_URL and logs the missing one once', () => {
    expect(oidc.isEnabled()).toBe(true);
    delete process.env.PUBLIC_URL;
    expect(oidc.isConfigured()).toBe(true);
    expect(oidc.isEnabled()).toBe(false);
    expect(oidc.isEnabled()).toBe(false);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith('OIDC is configured but PUBLIC_URL is not; sign-in with the provider is off');
    delete process.env.OIDC_CLIENT_SECRET;
    expect(oidc.isConfigured()).toBe(false);
  });

  test('localLoginEnabled: LOCAL_LOGIN=false counts only while OIDC is on, and warns once otherwise', () => {
    expect(oidc.localLoginEnabled()).toBe(true);
    process.env.LOCAL_LOGIN = ' Off ';
    expect(oidc.localLoginEnabled()).toBe(false);
    expect(logger.warn).not.toHaveBeenCalled();

    delete process.env.PUBLIC_URL;
    process.env.LOCAL_LOGIN = 'false';
    expect(oidc.localLoginEnabled()).toBe(true);
    delete process.env.OIDC_ISSUER;
    expect(oidc.localLoginEnabled()).toBe(true);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('LOCAL_LOGIN=false is ignored: sign-in with an identity provider is not on');

    process.env.LOCAL_LOGIN = 'yes';
    expect(oidc.localLoginEnabled()).toBe(true);
  });

  test('a one-time code is exchanged once, and not after 60 seconds', () => {
    const code = oidc.issueCode('token-1', 'stub');
    expect(code).toMatch(/^[0-9a-f]{64}$/);
    expect(oidc.exchangeCode(code)).toEqual({ token: 'token-1', username: 'stub' });
    expect(oidc.exchangeCode(code)).toBeNull();

    const late = oidc.issueCode('token-2', 'stub');
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 60 * 1000 + 1);
    expect(oidc.exchangeCode(late)).toBeNull();
  });

  test('the username is cut to 32 characters', async () => {
    const original = global.fetch;
    jest.spyOn(global, 'fetch').mockImplementation((url, options) => (String(url).endsWith('/userinfo')
      ? Promise.resolve(new Response(JSON.stringify({ sub: 's', preferred_username: 'u'.repeat(40) })))
      : original(url, options)));
    const { url, cookieId } = await oidc.startLogin();
    const { username } = await oidc.finishLogin({ ...(await authorize(url)), cookieId });
    expect(username).toBe('u'.repeat(32));
  });
});

describe('oidcStub host', () => {
  test('listens on every address when a host is given (for another container)', async () => {
    const wide = await startOidcStub({ port: 0, host: '0.0.0.0' });
    try {
      const res = await fetch(`http://127.0.0.1:${wide.port}/.well-known/openid-configuration`);
      expect(res.status).toBe(200);
    } finally {
      await wide.close();
    }
  });
});
