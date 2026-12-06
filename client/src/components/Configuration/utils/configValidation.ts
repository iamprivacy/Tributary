import { ConfigState } from '../types';
import { SCHEDULE_FIELDS } from '../schedules';
import { validateRateLimit } from '../sections/ytdlpOptionsHelpers';
import { validatePrefix } from '../../../utils/filenameTemplate/validate';
import { getArrBridgeSettingsError } from './arrBridgeSetup';

/**
 * Validate proxy URL format
 * @param proxy - Proxy URL string
 * @returns Error message if invalid, null if valid
 */
export const validateProxyUrl = (proxy: string): string | null => {
  if (!proxy || proxy.trim() === '') {
    return null; // Empty is valid (no proxy)
  }

  const trimmedProxy = proxy.trim();

  // Valid proxy URL patterns: http://, https://, socks4://, socks5://
  // With optional authentication: protocol://user:pass@host:port
  const proxyRegex = /^(https?|socks4|socks5):\/\/([^:@]+:[^:@]+@)?[^:/\s]+(:\d+)?(\/.*)?$/i;

  if (!proxyRegex.test(trimmedProxy)) {
    return 'Invalid proxy URL format. Must be http://, https://, socks4://, or socks5://';
  }

  // Additional validation using URL constructor
  try {
    new URL(trimmedProxy);
  } catch {
    return 'Invalid proxy URL';
  }

  return null;
};

/**
 * Centralized configuration validation
 * Validates all configuration fields and returns the first error found
 * @param config - Current configuration state
 * @returns Error message if validation fails, null if valid
 */
export const validateConfig = (config: ConfigState): string | null => {
  for (const { key, label } of SCHEDULE_FIELDS) {
    if (typeof config[key] !== 'string' || !config[key].trim()) return `Cannot save: ${label} requires a schedule`;
  }

  // Auto removal validation
  if (
    config.autoRemovalEnabled &&
    !config.autoRemovalFreeSpaceThreshold &&
    !config.autoRemovalVideoAgeThreshold &&
    !config.autoRemovalUsageLimit &&
    !config.autoRemovalWatchedEnabled
  ) {
    return 'Cannot save: Automatic removal is enabled but no removal rules are configured';
  }

  // Proxy URL validation
  if (config.proxy && config.proxy.trim()) {
    const proxyError = validateProxyUrl(config.proxy);
    if (proxyError) {
      return `Cannot save: ${proxyError}`;
    }
  }

  // yt-dlp download rate limit validation
  const rateLimitError = validateRateLimit(config.ytdlpDownloadRateLimit);
  if (rateLimitError) {
    return `Cannot save: ${rateLimitError}`;
  }

  // Video filename template prefix validation
  const filenamePrefixResult = validatePrefix(config.videoFilenamePrefix);
  if (!filenamePrefixResult.ok) {
    return `Cannot save: ${filenamePrefixResult.error}`;
  }

  // Tributary: live recording limits (the server clamps them too)
  if (!Number.isInteger(config.liveCheckMinutes) || config.liveCheckMinutes < 1 || config.liveCheckMinutes > 60) {
    return 'Cannot save: Live check interval must be a whole number from 1 to 60 minutes';
  }
  if (!Number.isInteger(config.liveMaxRecordings) || config.liveMaxRecordings < 1 || config.liveMaxRecordings > 10) {
    return 'Cannot save: Recordings at the same time must be a whole number from 1 to 10';
  }
  if (!Number.isInteger(config.liveFromStartHours) || config.liveFromStartHours < 1 || config.liveFromStartHours > 120) {
    return 'Cannot save: How far back to reach must be a whole number from 1 to 120 hours';
  }
  if (config.twitchAuthToken && !/^(OAuth )?[A-Za-z0-9]+$/i.test(config.twitchAuthToken)) {
    return 'Cannot save: The Twitch sign-in token is letters and digits only (the auth-token cookie\'s value)';
  }

  const arrBridgeError = getArrBridgeSettingsError(config);
  if (arrBridgeError) {
    return `Cannot save: ${arrBridgeError}`;
  }

  return null;
};
