/* eslint-env jest */
// Tributary: a failed Plex call is logged as { err } and must not carry the token in its URL.
const { Writable } = require('stream');
const { AxiosError } = require('axios');

describe('logger redaction of axios errors', () => {
  it('logs the error message but not the request URL that holds the Plex token', () => {
    jest.resetModules();
    const realPino = jest.requireActual('pino');
    let config;
    const capture = jest.fn((c) => { config = c; return realPino({ level: 'silent' }); });
    capture.stdSerializers = realPino.stdSerializers;
    jest.doMock('pino', () => capture);
    jest.isolateModules(() => require('../logger'));

    let out = '';
    const sink = new Writable({ write(chunk, _enc, done) { out += chunk; done(); } });
    const { transport, ...withoutTransport } = config; // eslint-disable-line no-unused-vars
    const logger = realPino(withoutTransport, sink);

    const url = 'http://plex:32400/library/sections/1/refresh?X-Plex-Token=SECRET123&force=1';
    const request = { path: '/library/sections/1/refresh?X-Plex-Token=SECRET123&force=1' };
    const response = { status: 500, config: { url }, request };
    logger.error({ err: new AxiosError('Request failed with status code 500', 'ERR_BAD_RESPONSE', { url }, request, response) },
      'Failed to refresh Plex library');

    expect(out).toContain('Request failed with status code 500');
    expect(out).toContain('ERR_BAD_RESPONSE');
    expect(out).not.toContain('SECRET123');
  });
});
