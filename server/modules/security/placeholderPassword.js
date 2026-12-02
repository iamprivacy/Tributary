// Tributary: the compose files ship this password; it must never become a real one.
const PLACEHOLDER_PASSWORD = 'change-this-password';
const PLACEHOLDER_MESSAGE =
  'The password is still the placeholder. Change AUTH_PRESET_PASSWORD in the compose file, then start Tributary again.';

function isPlaceholderPassword(value) {
  return value === PLACEHOLDER_PASSWORD;
}

module.exports = { PLACEHOLDER_PASSWORD, PLACEHOLDER_MESSAGE, isPlaceholderPassword };
