const nodemailer = require('nodemailer');

const SECRET_PREFIXES = ['SMTP_', 'MAIL_', 'GEMINI_', 'GOOGLE_', 'FACEBOOK_', 'OAUTH_', 'VNP_'];
const SECRET_EXACT_KEYS = new Set([
  'ADMIN_BOOTSTRAP_SECRET',
  'JOIN_TOKEN_SECRET',
  'JWT_SECRET',
  'REDIS_URL',
  'HANDOFF_NOTIFY_EMAILS',
]);

const HERMETIC_FAKE_DEFAULTS = {
  JWT_SECRET: 'hermetic_test_jwt_secret_key_at_least_32_chars',
  JOIN_TOKEN_SECRET: 'hermetic_test_join_token_secret_at_least_32_chars',
  GEMINI_API_KEY: 'hermetic-dummy-gemini-key',
  GOOGLE_CLIENT_SECRET: 'hermetic-dummy-google-secret',
  FACEBOOK_CLIENT_SECRET: 'hermetic-dummy-facebook-secret',
  VNP_TMN_CODE: 'HERMETIC_TMN_CODE',
  VNP_HASH_SECRET: 'HERMETIC_TEST_HASH_SECRET_000000',
  VNP_URL: 'https://hermetic-blocked.invalid/vpcpay',
  VNP_RETURN_URL: 'http://127.0.0.1:5173/payment/vnpay-return',
  VNP_IPN_URL: 'http://127.0.0.1:3000/api/payments/vnpay-ipn',
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function isSecretEnvKey(key = '') {
  if (SECRET_EXACT_KEYS.has(key)) return true;
  return SECRET_PREFIXES.some((prefix) => String(key).toUpperCase().startsWith(prefix));
}

function isLoopbackUrl(input) {
  try {
    const rawUrl = typeof input === 'string' ? input : (input && input.url) || '';
    const parsed = new URL(rawUrl);
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function scrubHermeticSecrets(targetEnv = process.env) {
  const removedKeys = [];
  const overriddenKeys = [];

  for (const key of Object.keys(targetEnv)) {
    if (isSecretEnvKey(key)) {
      delete targetEnv[key];
      removedKeys.push(key);
    }
  }

  for (const [key, fakeVal] of Object.entries(HERMETIC_FAKE_DEFAULTS)) {
    targetEnv[key] = fakeVal;
    overriddenKeys.push(key);
  }

  return {
    removedKeys: removedKeys.sort(),
    overriddenKeys: overriddenKeys.sort(),
  };
}

function installHermeticFetchGuard() {
  if (!globalThis.__clinicNativeFetch && typeof globalThis.fetch === 'function') {
    globalThis.__clinicNativeFetch = globalThis.fetch.bind(globalThis);
  }
  if (globalThis.__clinicHermeticFetchFn) {
    globalThis.fetch = globalThis.__clinicHermeticFetchFn;
    return globalThis.__clinicHermeticFetchFn;
  }

  const nativeFetch = globalThis.__clinicNativeFetch;
  const hermeticFetch = async function hermeticTestFetch(input, init) {
    if (process.env.NODE_ENV === 'test' && !isLoopbackUrl(input)) {
      const rawUrl = typeof input === 'string' ? input : (input && input.url) || String(input);
      let hostLabel = rawUrl;
      try {
        hostLabel = new URL(rawUrl).hostname;
      } catch {
        // ignore URL parse failure and block raw target
      }
      const err = new Error(
        `ERR_HERMETIC_NETWORK_BLOCKED: Outbound HTTP(S) fetch to '${hostLabel}' is blocked in NODE_ENV=test`,
      );
      err.code = 'ERR_HERMETIC_NETWORK_BLOCKED';
      throw err;
    }
    return nativeFetch(input, init);
  };

  globalThis.__clinicHermeticFetchFn = hermeticFetch;
  globalThis.fetch = hermeticFetch;
  return hermeticFetch;
}

function createBlockedEmailTransport(options = {}) {
  const targetHost = options?.host || 'smtp';
  return {
    __isHermeticStub: true,
    sendMail: async () => {
      const err = new Error(
        `ERR_HERMETIC_EMAIL_BLOCKED: Outbound SMTP sendMail (${targetHost}) is blocked in NODE_ENV=test`,
      );
      err.code = 'ERR_HERMETIC_EMAIL_BLOCKED';
      throw err;
    },
    verify: async () => {
      const err = new Error(
        `ERR_HERMETIC_EMAIL_BLOCKED: Outbound SMTP verify (${targetHost}) is blocked in NODE_ENV=test`,
      );
      err.code = 'ERR_HERMETIC_EMAIL_BLOCKED';
      throw err;
    },
  };
}

function installHermeticEmailGuard() {
  if (!globalThis.__clinicOrigCreateTransport) {
    globalThis.__clinicOrigCreateTransport = nodemailer.createTransport.bind(nodemailer);
  }
  if (!nodemailer.__clinicHermeticWrapped) {
    const origCreate = globalThis.__clinicOrigCreateTransport;
    nodemailer.createTransport = function hermeticCreateTransport(options, defaults) {
      if (process.env.NODE_ENV === 'test') {
        return createBlockedEmailTransport(options);
      }
      return origCreate(options, defaults);
    };
    nodemailer.__clinicHermeticWrapped = true;
  }
}

function ensureHermeticTestEnv({ force = false } = {}) {
  if (process.env.NODE_ENV !== 'test') {
    return { applied: false, reason: 'NOT_TEST_ENV' };
  }

  installHermeticFetchGuard();
  installHermeticEmailGuard();

  if (globalThis.__clinicHermeticApplied && !force) {
    return { applied: false, reason: 'ALREADY_APPLIED' };
  }

  const scrubResult = scrubHermeticSecrets(process.env);
  globalThis.__clinicHermeticApplied = true;
  return { applied: true, ...scrubResult };
}

module.exports = {
  SECRET_PREFIXES,
  HERMETIC_FAKE_DEFAULTS,
  isSecretEnvKey,
  isLoopbackUrl,
  scrubHermeticSecrets,
  installHermeticFetchGuard,
  installHermeticEmailGuard,
  createBlockedEmailTransport,
  ensureHermeticTestEnv,
};
