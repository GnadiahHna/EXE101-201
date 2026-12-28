import { spawn } from 'node:child_process';

const mode = process.argv[2] === 'start' ? 'start' : 'dev';
const isWindows = process.platform === 'win32';

const services = [
  { name: 'backend', args: ['--prefix', 'backend', 'run', mode] },
  { name: 'web', args: ['--prefix', 'web', 'run', 'dev'] },
];

const children = [];
let shuttingDown = false;

function stopChild(child) {
  if (!child || child.exitCode !== null || !child.pid) return;
  try {
    if (isWindows) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    // Ignore errors when child already exited
  }
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  process.exitCode = exitCode;
  for (const child of children) {
    stopChild(child);
  }
  setTimeout(() => process.exit(exitCode), 300).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

for (const service of services) {
  const npmCmd = isWindows ? 'npm.cmd' : 'npm';
  const child = spawn(npmCmd, service.args, {
    stdio: 'inherit',
    shell: isWindows,
  });
  children.push(child);

  child.on('error', (err) => {
    console.error(`[${service.name}] failed to start:`, err.message);
    shutdown(1);
  });

  child.on('exit', (code) => {
    if (!shuttingDown) {
      shutdown(code ?? 0);
    }
  });
}
