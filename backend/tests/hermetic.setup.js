// Hermetic bootstrap preloaded by `npm test` before any test module executes.
process.env.NODE_ENV = process.env.NODE_ENV || 'test';

const { ensureHermeticTestEnv, applyIsolatedTestDbEnv } = require('../src/config/testHermetic');

ensureHermeticTestEnv({ force: true });
applyIsolatedTestDbEnv(process.argv[1], process.env);

if (process.env.TEST_DEBUG_HANDLES === '1') {
  const path = require('path');
  const scriptLabel = process.argv[1] ? path.basename(process.argv[1]) : 'main';
  const warnAfterMs = Math.max(5000, Number(process.env.TEST_DEBUG_HANDLES_WARN_MS || 25000));
  const dumpHandles = (reason) => {
    const info = typeof process.getActiveResourcesInfo === 'function'
      ? process.getActiveResourcesInfo()
      : [];
    process.stderr.write(
      `[TEST_DEBUG_HANDLES][${scriptLabel}][pid=${process.pid}][${reason}] activeResources(${info.length}): ${JSON.stringify(info)}\n`,
    );
  };

  const timer = setTimeout(() => dumpHandles(`alive_after_${warnAfterMs}ms`), warnAfterMs);
  if (typeof timer.unref === 'function') timer.unref();

  process.on('beforeExit', () => dumpHandles('beforeExit'));
  process.on('SIGTERM', () => {
    dumpHandles('SIGTERM');
    process.exit(124);
  });
}
