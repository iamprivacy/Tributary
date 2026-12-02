const { PLACEHOLDER_PASSWORD, PLACEHOLDER_MESSAGE, isPlaceholderPassword } = require('../placeholderPassword');

describe('placeholderPassword', () => {
  test('matches the compose file placeholder exactly', () => {
    expect(isPlaceholderPassword('change-this-password')).toBe(true);
    expect(isPlaceholderPassword(PLACEHOLDER_PASSWORD)).toBe(true);
  });

  test('does not match near misses or other values', () => {
    expect(isPlaceholderPassword('change-this-password ')).toBe(false);
    expect(isPlaceholderPassword('Change-This-Password')).toBe(false);
    expect(isPlaceholderPassword(undefined)).toBe(false);
  });

  test('message names the compose setting to change', () => {
    expect(PLACEHOLDER_MESSAGE).toContain('AUTH_PRESET_PASSWORD');
  });
});
