const logger = require('../../logger');

// Tributary: the update marker asks GitHub for Tributary's newest release (the
// server asks, so the browser's security policy is not involved).
const RELEASE_URL = 'https://api.github.com/repos/iamprivacy/tributary/releases/latest';
const OK_TTL_MS = 60 * 60 * 1000; // GitHub allows 60 anonymous requests an hour
const FAILED_TTL_MS = 5 * 60 * 1000;

let cache = null; // { at, ttl, value }

// shortcut: numeric parts only, a prerelease suffix is ignored; fine for x.y.z tags
function parts(v) {
  return String(v).trim().replace(/^v/i, '').split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10));
}

function isNewer(latest, current) {
  const a = parts(latest);
  const b = parts(current);
  if (a.some(Number.isNaN) || b.some(Number.isNaN)) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

/** The newest release as { version: 'v0.2.0', url } when it is newer than currentVersion, else null. */
async function getNewerRelease(currentVersion = require('../../../package.json').version) {
  if (!cache || Date.now() - cache.at > cache.ttl) {
    let value = null;
    let ttl = OK_TTL_MS;
    try {
      const resp = await fetch(RELEASE_URL, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Tributary' },
        signal: AbortSignal.timeout(5000),
      });
      if (resp.status === 404) {
        // no release published yet
      } else if (resp.ok) {
        const body = await resp.json();
        if (body && body.tag_name) value = { version: `v${String(body.tag_name).replace(/^v/i, '')}`, url: body.html_url || null };
      } else {
        ttl = FAILED_TTL_MS;
        logger.info({ statusCode: resp.status }, 'Could not check for a new Tributary release');
      }
    } catch (err) {
      ttl = FAILED_TTL_MS;
      logger.info({ err: err.message }, 'Could not check for a new Tributary release');
    }
    cache = { at: Date.now(), ttl, value };
  }
  return cache.value && isNewer(cache.value.version, currentVersion) ? cache.value : null;
}

const _reset = () => { cache = null; };

module.exports = { getNewerRelease, isNewer, _reset };
