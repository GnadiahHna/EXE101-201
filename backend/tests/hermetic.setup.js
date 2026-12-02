// Hermetic bootstrap preloaded by `npm test` before any test module executes.
process.env.NODE_ENV = process.env.NODE_ENV || 'test';

const { ensureHermeticTestEnv } = require('../src/config/testHermetic');

ensureHermeticTestEnv({ force: true });
