import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import '../src/rate-limiter.js';
import { fetchUrlWithRetries } from '../src/scraper.js';

const { DoclnRateLimiter } = globalThis;

function createClock() {
  let time = 1000;
  return {
    now: () => time,
    sleep: async (ms) => {
      const wakeAt = time + ms;
      await null;
      time = Math.max(time, wakeAt);
    }
  };
}

describe('rate limiter', () => {
  it('stays within every window and near the full allowance with parallel workers', async () => {
    const clock = createClock();
    const limiter = new DoclnRateLimiter({ now: clock.now });
    const starts = [];
    await Promise.all(
      Array.from({ length: 5 }, async () => {
        while (starts.length < 312) {
          starts.push(null);
          const slot = starts.length - 1;
          await limiter.acquire(clock.sleep);
          starts[slot] = clock.now();
        }
      })
    );
    starts.sort((a, b) => a - b);
    for (const [max, ms] of [[10, 10000], [60, 60000]]) {
      for (let i = max; i < starts.length; i++) {
        assert.ok(starts[i] - starts[i - max] >= ms, `more than ${max} requests in ${ms}ms`);
      }
    }
    const minutes = (starts.at(-1) - starts[0]) / 60000;
    assert.ok(minutes < 6, `312 chapters took ${minutes.toFixed(1)} minutes`);
  });

  it('a refusal pauses all workers and the page is then retried', async () => {
    const clock = createClock();
    const limiter = new DoclnRateLimiter({ now: clock.now });
    let calls = 0;
    const httpClient = {
      get: async () => {
        if (++calls > 1) return { status: 200, data: '<p>ok</p>' };
        const err = new Error('429');
        err.response = { status: 429, headers: { 'retry-after': '10' }, data: '' };
        throw err;
      }
    };
    const start = clock.now();
    const request = fetchUrlWithRetries('https://docln.net/truyen/1', {
      httpClient, limiter, sleepFn: clock.sleep, silent: true
    });
    assert.equal(await request, '<p>ok</p>');
    assert.ok(clock.now() - start >= 10000);
    assert.equal(limiter.pausedUntil, start + 10000);
  });
});
