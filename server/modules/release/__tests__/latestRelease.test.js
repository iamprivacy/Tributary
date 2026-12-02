/* eslint-env jest */
jest.mock('../../../logger');

const { getNewerRelease, isNewer, _reset } = require('../latestRelease');

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

beforeEach(() => {
  _reset();
  global.fetch = jest.fn();
});

test('asks GitHub for Tributary\'s latest release', async () => {
  fetch.mockResolvedValue(reply(200, { tag_name: 'v0.2.0', html_url: 'https://github.com/iamprivacy/tributary/releases/tag/v0.2.0' }));
  await getNewerRelease('0.1.0');
  expect(fetch.mock.calls[0][0]).toBe('https://api.github.com/repos/iamprivacy/tributary/releases/latest');
});

test('a newer release is returned, with or without a v prefix on the tag', async () => {
  fetch.mockResolvedValue(reply(200, { tag_name: '0.2.0', html_url: 'https://example/r' }));
  expect(await getNewerRelease('0.1.0')).toEqual({ version: 'v0.2.0', url: 'https://example/r' });
  _reset();
  fetch.mockResolvedValue(reply(200, { tag_name: 'v0.2.0' }));
  expect((await getNewerRelease('v0.1.0')).version).toBe('v0.2.0');
});

test('the same or an older release is not returned', async () => {
  fetch.mockResolvedValue(reply(200, { tag_name: 'v0.1.0' }));
  expect(await getNewerRelease('0.1.0')).toBeNull();
  expect(await getNewerRelease('0.1.1')).toBeNull();
});

test('no release yet (404) gives no marker', async () => {
  fetch.mockResolvedValue(reply(404, { message: 'Not Found' }));
  expect(await getNewerRelease('0.1.0')).toBeNull();
});

test('rate limited and network errors give no marker and do not throw', async () => {
  fetch.mockResolvedValue(reply(403, {}));
  expect(await getNewerRelease('0.1.0')).toBeNull();
  _reset();
  fetch.mockRejectedValue(new Error('offline'));
  expect(await getNewerRelease('0.1.0')).toBeNull();
});

test('the answer is cached', async () => {
  fetch.mockResolvedValue(reply(200, { tag_name: 'v0.2.0' }));
  await getNewerRelease('0.1.0');
  await getNewerRelease('0.1.0');
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('versions compare by number, not text', () => {
  expect(isNewer('v0.10.0', '0.9.0')).toBe(true);
  expect(isNewer('v1.0', '1.0.0')).toBe(false);
  expect(isNewer('garbage', '1.0.0')).toBe(false);
});
