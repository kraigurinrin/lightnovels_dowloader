import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import net from 'net';
import path from 'path';
import { spawn } from 'child_process';
import { CLI_ROOT } from '../src/utils.js';

function getFreePort() {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function startProcess(port) {
  const child = spawn(process.execPath, [path.join(CLI_ROOT, 'src', 'server.js'), '--no-open'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }
  });
  child.output = '';
  child.stdout.on('data', (d) => (child.output += d));
  child.stderr.on('data', (d) => (child.output += d));
  child.exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  return child;
}

describe('server process', () => {
  it('detects a running copy, and stops cleanly with a page connected', { timeout: 20000 }, async () => {
    const port = await getFreePort();
    const first = startProcess(port);
    try {
      while (!first.output.includes('Open in browser')) await new Promise((r) => setTimeout(r, 25));

      const second = startProcess(port);
      assert.equal((await second.exited).code, 0);
      assert.match(second.output, /already running/);

      // Windows cannot deliver SIGTERM to a child process gracefully
      if (process.platform !== 'win32') {
        const events = await fetch(`http://127.0.0.1:${port}/api/events`);
        first.kill('SIGTERM');
        assert.deepEqual(await first.exited, { code: 0, signal: null });
        await events.body.cancel().catch(() => {});
      }
    } finally {
      first.kill('SIGKILL');
    }
  });
});
