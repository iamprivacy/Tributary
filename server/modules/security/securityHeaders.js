// Tributary: browser hardening headers for the web client and the API.
const CONTENT_SECURITY_POLICY = [
  'default-src \'self\'',
  'script-src \'self\'',
  'style-src \'self\' \'unsafe-inline\'',
  'img-src \'self\' data: blob: https:',
  'media-src \'self\' blob: data:',
  'font-src \'self\' data:',
  'connect-src \'self\'', // same-host websockets count as 'self'
  'worker-src \'self\' blob:',
  'frame-ancestors \'none\'',
  'object-src \'none\'',
  'base-uri \'self\'',
  'form-action \'self\'',
].join('; ');

function securityHeaders(req, res, next) {
  // swagger-ui injects inline scripts, so its pages keep no policy.
  if (req.path.startsWith('/swagger')) return next();

  res.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  res.set('Referrer-Policy', 'same-origin');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY'); // the same rule for browsers that predate frame-ancestors
  // req.secure follows X-Forwarded-Proto behind a trusted proxy.
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
}

module.exports = { securityHeaders, CONTENT_SECURITY_POLICY };
