import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import http from 'http';
import net from 'net';
import os from 'os';
import path from 'path';
import { startUiServer, isAllowedCorsOrigin } from '../src/server.js';
import { isPrivateAddress, publicOnlyRequestOptions } from '../src/net-guard.js';
import {
  clearCache,
  getCachedChapter,
  listCachedNovels,
  saveNovelCache,
  setCachedChapter
} from '../src/cache.js';
import { parseNovelPage } from '../src/parser.js';

const NOVEL = 'https://docln.net/truyen/1-test';

describe('cache safety', () => {
  it('clearCache refuses IDs outside the cache root', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docln-cache-'));
    try {
      const root = path.join(tmp, 'cache');
      const outside = path.join(tmp, 'keep', 'file.txt');
      fs.mkdirSync(path.dirname(outside), { recursive: true });
      fs.writeFileSync(outside, 'x');
      saveNovelCache('novel', { chapters: {} }, root);

      for (const id of ['..', '../keep', '..\\keep', '.', 'novel/..', path.join(tmp, 'keep')]) {
        if (id.includes('\\') && process.platform !== 'win32') continue;
        assert.throws(() => clearCache(id, root), /Invalid novel cache ID/, id);
      }
      assert.ok(fs.existsSync(outside));
      assert.equal(listCachedNovels(root).length, 1);
      clearCache('novel', root);
      assert.equal(listCachedNovels(root).length, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('a failed re-download keeps the good cached chapter', () => {
    const cache = { chapters: {} };
    const chap = { id: '1', title: 'One' };
    setCachedChapter(cache, chap, { paragraphs: ['good'] });
    setCachedChapter(cache, chap, { paragraphs: ['bad'], failed: true });
    assert.deepEqual(getCachedChapter(cache, chap).paragraphs, ['good']);
  });

  it('listCachedNovels notices changed files', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docln-cache-'));
    try {
      const cache = { chapters: {} };
      setCachedChapter(cache, { id: '1' }, { paragraphs: ['a'] });
      saveNovelCache('n', cache, root);
      assert.equal(listCachedNovels(root)[0].cachedCount, 1);
      setCachedChapter(cache, { id: '2' }, { paragraphs: ['b'] });
      saveNovelCache('n', cache, root);
      assert.equal(listCachedNovels(root)[0].cachedCount, 2);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('author parsing', () => {
  it('does not report the novel status as its author', () => {
    const novel = parseNovelPage(`
      <span class="series-name">Test</span>
      <div class="info-item">
        <span class="info-name">Tình trạng:</span>
        <span class="info-value"><a href="#">Đang tiến hành</a></span>
      </div>`);
    assert.equal(novel.author, 'Chưa rõ');
  });
});

describe('outgoing request guard', () => {
  it('recognises private and public addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1']) {
      assert.equal(isPrivateAddress(ip), true, ip);
    }
    for (const ip of ['1.1.1.1', '172.32.0.1', '2606:4700::1111']) {
      assert.equal(isPrivateAddress(ip), false, ip);
    }
  });

  it('blocks hostnames that resolve to private addresses', async () => {
    const err = await new Promise((resolve) => {
      http.get('http://localhost:9/', { agent: publicOnlyRequestOptions.httpAgent }, () => resolve(null)).on('error', resolve);
    });
    assert.equal(err?.code, 'PRIVATE_ADDRESS');
  });
});

describe('server request handling', () => {
  let tmp;
  let running;
  let calls;

  const post = (route, body, headers = {}) =>
    fetch(`${running.url}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    });

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docln-hard-'));
    calls = [];
    running = await startUiServer({
      port: 0,
      outputDir: tmp,
      downloader: async (url, opts) => {
        calls.push(url);
        opts.onProgress({ phase: 'downloading', current: 90, total: 90 });
        opts.onProgress({ phase: 'retrying', current: 2, total: 2 });
        return { downloadDir: tmp, successCount: 89, failCount: 1, outputFiles: [] };
      },
      inspector: async () => {
        throw new Error('site is down');
      }
    });
  });

  after(async () => {
    running.server.closeAllConnections();
    await new Promise((resolve) => running.server.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('survives malformed request URLs', async () => {
    for (const target of ['//', '/%E0%A4%A']) {
      const reply = await new Promise((resolve, reject) => {
        const socket = net.connect(running.port, '127.0.0.1', () => {
          socket.write(`GET ${target} HTTP/1.1\r\nHost: bad host\r\nConnection: close\r\n\r\n`);
        });
        let data = '';
        socket.on('data', (d) => (data += d));
        socket.on('end', () => resolve(data));
        socket.on('error', reject);
      });
      assert.match(reply, /^HTTP\/1\.1 4\d\d/);
    }
    const health = await (await fetch(`${running.url}/api/health`)).json();
    assert.equal(health.app, 'docln-downloader');
  });

  it('rejects writes from other websites but allows its own and GitHub Pages', async () => {
    const foreign = await post('/api/download', { url: NOVEL }, { Origin: 'https://evil.example', 'Content-Type': 'text/plain' });
    assert.equal(foreign.status, 403);
    assert.equal(calls.length, 0);
    assert.equal((await post('/api/download', {}, { Origin: running.url })).status, 400);
    assert.equal(isAllowedCorsOrigin('https://kraigurinrin.github.io'), true);
    assert.equal(isAllowedCorsOrigin('https://someone-else.github.io'), false);
  });

  it('answers bad input with 4xx and queues nothing', async () => {
    const bad = [
      { urls: [NOVEL, 'https://example.com/x'] },
      { urls: [NOVEL, 'http://127.0.0.1/admin'] },
      { url: NOVEL, formats: ['pdf'] },
      { url: NOVEL, mirror: 'evil.example' },
      '{broken',
      'null'
    ];
    for (const body of bad) {
      assert.equal((await post('/api/download', body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await post('/api/download', JSON.stringify({ url: 'x'.repeat(1100000) }))).status, 413);
    assert.equal((await (await fetch(`${running.url}/api/state`)).json()).jobs.length, 0);
  });

  it('reports upstream failures as 502 and blocks private image URLs', async () => {
    const inspect = await post('/api/inspect', { url: NOVEL });
    assert.equal(inspect.status, 502);
    assert.equal((await inspect.json()).error, 'site is down');
    const image = await fetch(`${running.url}/api/image-proxy?url=${encodeURIComponent(`${running.url}/x.png`)}`);
    assert.equal(image.status, 403);
  });

  it('restores the full chapter total after a retry pass', async () => {
    const { jobs } = await (await post('/api/download', { url: NOVEL })).json();
    let job;
    for (let i = 0; i < 50 && job?.status !== 'completed'; i++) {
      await new Promise((r) => setTimeout(r, 20));
      job = (await (await fetch(`${running.url}/api/state`)).json()).jobs.find((j) => j.id === jobs[0].id);
    }
    assert.equal(job.status, 'completed');
    assert.equal(job.total, 90);
    assert.equal(job.current, 90);
  });
});
