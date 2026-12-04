// Global test setup
jest.setTimeout(10000);

// supertest listens on every address and then asks 127.0.0.1, where macOS lets
// another program hold the same port and answer instead (stray 404s). There it
// listens on IPv6 only and asks ::1. Linux refuses the shared port: left as is.
if (process.platform === 'darwin') {
  const { Test } = require('supertest');
  const https = require('https');
  Test.prototype.serverAddress = function serverAddress(app, path) {
    if (!app.address()) this._server = app.listen({ port: 0, ipv6Only: true });
    const { address, family, port } = app.address();
    const host = family === 'IPv6' && address === '::' ? '[::1]' : '127.0.0.1';
    return `${app instanceof https.Server ? 'https' : 'http'}://${host}:${port}${path}`;
  };
}

// Mock console methods to reduce noise in tests
global.console = {
  ...console,
  error: jest.fn(),
  warn: jest.fn(),
  // Keep log, info, debug for debugging
  log: console.log,
  info: console.info,
  debug: console.debug,
};