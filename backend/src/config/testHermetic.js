const crypto = require('crypto');
const http = require('http');
const https = require('https');
const path = require('path');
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
  JWT_SECRET: 'hermetic_test_jwt_secret_0000000000000000',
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

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '::ffff:127.0.0.1']);

function isSecretEnvKey(key = '') {
  if (SECRET_EXACT_KEYS.has(key)) return true;
  return SECRET_PREFIXES.some((prefix) => String(key).toUpperCase().startsWith(prefix));
}

function normalizeHostOnly(rawHost = '') {
  const trimmed = String(rawHost).trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    return closeIdx !== -1 ? trimmed.slice(0, closeIdx + 1) : trimmed;
  }
  // If single colon exists (host:port), strip port; keep raw IPv6 addresses with multiple colons intact.
  const firstColon = trimmed.indexOf(':');
  if (firstColon !== -1 && trimmed.indexOf(':', firstColon + 1) === -1) {
    return trimmed.slice(0, firstColon);
  }
  return trimmed;
}

function isLoopbackHostname(hostname = '') {
  const clean = normalizeHostOnly(hostname);
  return Boolean(clean && LOOPBACK_HOSTS.has(clean));
}

function isLoopbackUrl(input) {
  try {
    const rawUrl = typeof input === 'string' ? input : (input && input.url) || '';
    const parsed = new URL(rawUrl);
    return isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

function extractHostFromHttpArg(arg) {
  if (arg === undefined || arg === null) return null;
  if (typeof arg === 'string') {
    try {
      return new URL(arg).hostname || null;
    } catch {
      // Treat unparseable URL string as non-loopback target so it fails closed.
      return arg;
    }
  }
  if (typeof arg === 'object') {
    if (typeof arg.hostname === 'string' && arg.hostname.trim()) {
      return arg.hostname.trim();
    }
    if (typeof arg.host === 'string' && arg.host.trim()) {
      return normalizeHostOnly(arg.host);
    }
    if (typeof arg.href === 'string' && arg.href.trim()) {
      try {
        return new URL(arg.href).hostname || null;
      } catch {
        return arg.href;
      }
    }
  }
  return null;
}

function resolveHttpRequestTarget(args) {
  const [first, second] = args;
  const secondObj = second && typeof second === 'object' && !Array.isArray(second) ? second : null;
  const firstObj = first && typeof first === 'object' && !Array.isArray(first) ? first : null;

  if ((firstObj?.socketPath || secondObj?.socketPath) && !firstObj?.host && !firstObj?.hostname && !secondObj?.host && !secondObj?.hostname) {
    return { isLoopback: true, hostLabel: 'localhost' };
  }

  const hostFromSecond = secondObj ? extractHostFromHttpArg(secondObj) : null;
  const hostFromFirst = extractHostFromHttpArg(first);
  const effectiveHost = hostFromSecond || hostFromFirst || 'localhost';

  return {
    isLoopback: isLoopbackHostname(effectiveHost),
    hostLabel: String(effectiveHost),
  };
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

function createHermeticNetworkError(label) {
  const err = new Error(
    `ERR_HERMETIC_NETWORK_BLOCKED: Outbound HTTP(S) request to '${label}' is blocked in NODE_ENV=test`,
  );
  err.code = 'ERR_HERMETIC_NETWORK_BLOCKED';
  return err;
}

function wrapHttpModuleMethod(mod, methodName, origMethod) {
  return function hermeticHttpCall(...args) {
    if (process.env.NODE_ENV === 'test') {
      const target = resolveHttpRequestTarget(args);
      if (!target.isLoopback) {
        throw createHermeticNetworkError(target.hostLabel);
      }
    }
    return origMethod.apply(this, args);
  };
}

function installHermeticHttpModulesGuard() {
  if (!globalThis.__clinicOrigHttpRequest) {
    globalThis.__clinicOrigHttpRequest = http.request;
    globalThis.__clinicOrigHttpGet = http.get;
    globalThis.__clinicOrigHttpsRequest = https.request;
    globalThis.__clinicOrigHttpsGet = https.get;
  }

  if (!http.__clinicHermeticWrapped) {
    http.request = wrapHttpModuleMethod(http, 'request', globalThis.__clinicOrigHttpRequest);
    http.get = wrapHttpModuleMethod(http, 'get', globalThis.__clinicOrigHttpGet);
    http.__clinicHermeticWrapped = true;
  }
  if (!https.__clinicHermeticWrapped) {
    https.request = wrapHttpModuleMethod(https, 'request', globalThis.__clinicOrigHttpsRequest);
    https.get = wrapHttpModuleMethod(https, 'get', globalThis.__clinicOrigHttpsGet);
    https.__clinicHermeticWrapped = true;
  }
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
      throw createHermeticNetworkError(hostLabel);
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

function deriveIsolatedTestDbName(entryFilePath = '') {
  const fileBase = path.basename(String(entryFilePath || 'default'), '.js');
  const cleanSlug =
    fileBase
      .replace(/\.test$/i, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'suite';
  const shortHash = crypto.createHash('sha256').update(fileBase).digest('hex').slice(0, 6);
  // MongoDB database names must stay under 64 bytes: "ct_" (3) + slug (<=48) + "_" (1) + hash (6) <= 58.
  return `ct_${cleanSlug.slice(0, 48)}_${shortHash}`;
}

function replaceMongoUriDbName(baseUri = 'mongodb://127.0.0.1:27017/clinic_test', dbName) {
  const raw = String(baseUri || 'mongodb://127.0.0.1:27017/clinic_test').trim();
  const [withoutQuery, queryPart] = raw.split('?');
  const hasTrailingSlash = withoutQuery.endsWith('/');
  const schemeIdx = withoutQuery.indexOf('://');
  const authorityEnd = schemeIdx !== -1 ? withoutQuery.indexOf('/', schemeIdx + 3) : -1;

  let baseWithoutDb;
  if (authorityEnd === -1) {
    baseWithoutDb = hasTrailingSlash ? withoutQuery.slice(0, -1) : withoutQuery;
  } else {
    baseWithoutDb = withoutQuery.slice(0, authorityEnd);
  }
  const updated = `${baseWithoutDb}/${dbName}`;
  return queryPart ? `${updated}?${queryPart}` : updated;
}

function applyIsolatedTestDbEnv(entryFilePath, targetEnv = process.env) {
  if (!entryFilePath || !/\.(?:test|spec)\.(?:[cm]?js)$/i.test(path.basename(String(entryFilePath)))) {
    return null;
  }
  const dbName = deriveIsolatedTestDbName(entryFilePath);
  targetEnv.MONGO_URI = replaceMongoUriDbName(targetEnv.MONGO_URI, dbName);
  for (const key of Object.keys(targetEnv)) {
    if (/^MONGO_TEST_URI(?:_|$)/i.test(key) && targetEnv[key]) {
      targetEnv[key] = replaceMongoUriDbName(targetEnv[key], dbName);
    }
  }
  return { dbName, mongoUri: targetEnv.MONGO_URI };
}

function ensureHermeticTestEnv({ force = false } = {}) {
  if (process.env.NODE_ENV !== 'test') {
    return { applied: false, reason: 'NOT_TEST_ENV' };
  }

  installHermeticFetchGuard();
  installHermeticHttpModulesGuard();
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
  isLoopbackHostname,
  scrubHermeticSecrets,
  installHermeticFetchGuard,
  installHermeticHttpModulesGuard,
  installHermeticEmailGuard,
  createBlockedEmailTransport,
  deriveIsolatedTestDbName,
  replaceMongoUriDbName,
  applyIsolatedTestDbEnv,
  ensureHermeticTestEnv,
};
