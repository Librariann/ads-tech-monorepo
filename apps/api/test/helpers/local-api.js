const assert = require('node:assert/strict');

function localFetch(path, options) {
  const url = new URL(
    path,
    process.env.API_BASE_URL || 'http://localhost:8000',
  );
  assert.ok(
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname),
    'Local API only',
  );
  return fetch(url, { ...options, signal: AbortSignal.timeout(10000) });
}

module.exports = { localFetch };
