/*
 * Paces requests to DocLN just under its limits, so downloads never stall on refusals.
 *
 * Measured: 60 pages a minute (x-ratelimit-limit), and a refusal with "retry-after: 10"
 * after a short burst; 10 pages per 10 seconds passes.
 *
 * Shared by the CLI/Web UI and the browser extension. The two copies must stay identical
 * (a test checks this): cli/src/rate-limiter.js and extension/lib/rate-limiter.js.
 * It sets a global so that it loads both as an ES module and through importScripts().
 */
(() => {
  const DEFAULT_WINDOWS = [
    { max: 10, ms: 10500 },
    { max: 57, ms: 61000 }
  ];

  class DoclnRateLimiter {
    constructor({ windows = DEFAULT_WINDOWS, now = Date.now } = {}) {
      this.windows = windows;
      this.now = now;
      this.started = [];
      this.pausedUntil = 0;
    }

    /** Milliseconds until another request may start. */
    waitTime() {
      const now = this.now();
      let wait = this.pausedUntil - now;
      for (const { max, ms } of this.windows) {
        if (this.started.length >= max) {
          wait = Math.max(wait, this.started[this.started.length - max] + ms - now);
        }
      }
      return Math.max(0, wait);
    }

    /** Resolves when a request may start. sleep(ms) may reject to cancel the wait. */
    async acquire(sleep) {
      for (let wait = this.waitTime(); wait > 0; wait = this.waitTime()) {
        await sleep(wait);
      }
      this.started.push(this.now());
      const longest = Math.max(...this.windows.map((w) => w.max));
      if (this.started.length > longest) this.started.shift();
    }

    /** Holds back every request after a refusal. */
    pause(ms) {
      this.pausedUntil = Math.max(this.pausedUntil, this.now() + ms);
    }
  }

  globalThis.DoclnRateLimiter = DoclnRateLimiter;
})();
