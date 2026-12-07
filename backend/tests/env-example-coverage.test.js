const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BACKEND_ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(BACKEND_ROOT, 'src');
const ENV_EXAMPLE_PATH = path.join(BACKEND_ROOT, '.env.example');

// Explicitly documented exemptions for env vars read in backend/src that are
// intentionally omitted from .env.example (legacy aliases or internal/unsafe flags).
const DOCUMENTED_EXEMPTIONS = new Set([
  'BACKEND_URL', // Legacy fallback alias for OAUTH_REDIRECT_BASE_URL in config.service.js
  'CLINIC_TIME_ZONE', // Legacy fallback alias for CLINIC_TIMEZONE in config.service.js
  'FACEBOOK_APP_ID', // Legacy fallback alias for FACEBOOK_CLIENT_ID in config.service.js
  'FACEBOOK_APP_SECRET', // Legacy fallback alias for FACEBOOK_CLIENT_SECRET in config.service.js
  'SEED_ALLOW_PROD', // Dangerous production seed override; intentionally excluded from .env.example
  'EVAL_TRANSIENT_RETRY_BASE_MS', // Internal test/eval retry backoff override in gemini.client.js
]);

function parseEnvExample(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const entries = new Map();
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (/^[A-Z][A-Z0-9_]+$/.test(key)) {
      entries.set(key, val);
    }
  }
  return { raw, entries };
}

function collectSrcEnvKeys(dir) {
  const found = new Map();
  const add = (key, relPath) => {
    if (!found.has(key)) found.set(key, new Set());
    found.get(key).add(relPath);
  };

  function walk(currentDir) {
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.name.endsWith('.js')) {
        const content = fs.readFileSync(fullPath, 'utf8');
        const rel = path.relative(SRC_DIR, fullPath);
        for (const match of content.matchAll(/process\.env\.([A-Z][A-Z0-9_]+)/g)) {
          add(match[1], rel);
        }
        for (const match of content.matchAll(/process\.env\[['"]([A-Z][A-Z0-9_]+)['"]\]/g)) {
          add(match[1], rel);
        }
        if (rel === path.join('config', 'config.service.js')) {
          for (const match of content.matchAll(
            /this\.(?:getString|getNumber|getBoolean|getArray)\(\s*['"]([A-Z][A-Z0-9_]+)['"]/g,
          )) {
            add(match[1], rel);
          }
          for (const match of content.matchAll(/this\.raw\[['"]([A-Z][A-Z0-9_]+)['"]\]/g)) {
            add(match[1], rel);
          }
        }
      }
    }
  }

  walk(dir);
  return found;
}

describe('backend/.env.example coverage and secret hygiene', () => {
  const { raw, entries } = parseEnvExample(ENV_EXAMPLE_PATH);

  it('covers every env variable read by config.service.js and backend/src (except documented exemptions)', () => {
    const srcEnvKeys = collectSrcEnvKeys(SRC_DIR);
    const missing = [];

    for (const [key, files] of srcEnvKeys.entries()) {
      if (DOCUMENTED_EXEMPTIONS.has(key)) continue;
      if (!entries.has(key)) {
        missing.push(`${key} (read in ${[...files].join(', ')})`);
      }
    }

    assert.deepEqual(
      missing,
      [],
      `Missing env vars in backend/.env.example:\n${missing.join('\n')}`,
    );
  });

  it('sets FEATURE_AI_RECEPTIONIST=false by default with manual-enable note', () => {
    assert.equal(entries.get('FEATURE_AI_RECEPTIONIST'), 'false');
    assert.match(
      raw,
      /#.*bật tay.*FEATURE_AI_RECEPTIONIST=false/is,
      'Expected comment noting manual enablement directly above FEATURE_AI_RECEPTIONIST=false',
    );
  });

  it('contains no real-key-like secrets or non-empty secret credentials', () => {
    const forbiddenPatterns = [
      { name: 'Google API key (AIza...)', re: /AIza[0-9A-Za-z_-]{10,}/ },
      { name: 'Google OAuth secret (GOCSPX-...)', re: /GOCSPX-[0-9A-Za-z_-]{6,}/ },
      { name: 'Meta/Facebook token (EAA...)', re: /EAA[0-9A-Za-z]{12,}/ },
      { name: 'Google OAuth token (AQ.Ab8...)', re: /AQ\.Ab8[0-9A-Za-z_-]{6,}/ },
      { name: 'PEM private key header', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
    ];

    for (const { name, re } of forbiddenPatterns) {
      assert.equal(re.test(raw), false, `backend/.env.example must not contain ${name}`);
    }

    const mustBeEmptySecretKeys = [
      'GEMINI_API_KEY',
      'GEMINI_API_KEY_EVAL',
      'GOOGLE_CLIENT_SECRET',
      'FACEBOOK_CLIENT_SECRET',
      'VNP_HASH_SECRET',
      'SMTP_PASS',
      'ADMIN_BOOTSTRAP_SECRET',
      'JOIN_TOKEN_SECRET',
      'SEED_DEFAULT_PASSWORD',
    ];

    for (const key of mustBeEmptySecretKeys) {
      assert.equal(
        entries.get(key),
        '',
        `Secret key ${key} in backend/.env.example must have an empty value`,
      );
    }
  });
});
