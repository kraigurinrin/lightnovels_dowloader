import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { normalizeNovelUrl } from '../src/utils.js';
import { startUiServer, safeResolveInside } from '../src/server.js';

describe('URL normalization & path safety', () => {
  it('normalizeNovelUrl keeps TOC URLs and promotes chapter URLs to full novel TOC', () => {
    const toc = normalizeNovelUrl(
      'https://docln.net/truyen/9193-kurasu-de-nibanme-ni-kawaii-onna-no-ko-to-tomodachi-ni-natta#top'
    );
    assert.equal(
      toc.url,
      'https://docln.net/truyen/9193-kurasu-de-nibanme-ni-kawaii-onna-no-ko-to-tomodachi-ni-natta'
    );
    assert.equal(toc.normalizedFromChapter, false);

    const chap = normalizeNovelUrl(
      'https://docln.net/truyen/9193-kurasu-de-nibanme-ni-kawaii-onna-no-ko-to-tomodachi-ni-natta/c123456-chuong-1?ref=1'
    );
    assert.equal(
      chap.url,
      'https://docln.net/truyen/9193-kurasu-de-nibanme-ni-kawaii-onna-no-ko-to-tomodachi-ni-natta'
    );
    assert.equal(chap.normalizedFromChapter, true);

    const bare = normalizeNovelUrl('docln.net/truyen/9193-test');
    assert.equal(bare.url, 'https://docln.net/truyen/9193-test');

    assert.throws(() => normalizeNovelUrl('javascript:alert(1)'), /Only http/);
    assert.throws(() => normalizeNovelUrl('file:///etc/passwd'), /Only http/);
  });

  it('safeResolveInside blocks directory traversal outside root', () => {
    const root = path.resolve(os.tmpdir(), 'docln-root-check');
    assert.ok(safeResolveInside(root, 'book/test.epub').startsWith(root));
    assert.equal(safeResolveInside(root, '../../secret.txt'), null);
    assert.equal(safeResolveInside(root, '..\\..\\windows\\win.ini'), null);
  });
});

describe('Web UI server API, queue, SSE & file serving', () => {
  let tmpDir;
  let running;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docln-ui-test-'));
  });

  afterEach(async () => {
    if (running?.server) {
      running.server.closeAllConnections?.();
      await new Promise((resolve) => running.server.close(resolve));
      running = null;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves static frontend assets and blocks file traversal on /api/files', async () => {
    running = await startUiServer({ port: 0, outputDir: tmpDir });

    const htmlRes = await fetch(`${running.url}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('DocLN Downloader'));
    assert.ok(html.includes('autoDownloadToggle'));

    const jsRes = await fetch(`${running.url}/app.js`);
    assert.equal(jsRes.status, 200);

    const traversalRes = await fetch(`${running.url}/api/files?path=../../package.json`);
    assert.equal(traversalRes.status, 404);

    // Verify GitHub Pages CORS + Private Network Access preflight support
    const preflight = await fetch(`${running.url}/api/download`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://kraigurinrin.github.io',
        'Access-Control-Request-Private-Network': 'true'
      }
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://kraigurinrin.github.io');
    assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');
  });

  it('enqueues URL, normalizes chapter link, runs downloader with progress, and serves output file', async () => {
    const mockDownloader = async (url, opts) => {
      opts.onProgress?.({
        phase: 'metadata_ready',
        novel: {
          novelId: '9193-test',
          title: 'Kurasu Test Novel',
          author: 'Takata',
          coverUrl: '',
          sourceUrl: url,
          host: 'docln.net',
          volumeCount: 1,
          totalNovelChapters: 2,
          selectedChapters: 2
        }
      });
      opts.onProgress?.({ phase: 'downloading', current: 2, total: 2, chapterTitle: 'Ch 2' });

      const novelDir = path.join(opts.outputDir, '2026-12-31_Kurasu Test Novel');
      fs.mkdirSync(novelDir, { recursive: true });
      const epubPath = path.join(novelDir, 'Kurasu Test Novel.epub');
      fs.writeFileSync(epubPath, Buffer.from('PK\x03\x04mock-epub-bytes'));

      return {
        novelId: '9193-test',
        novelData: { title: 'Kurasu Test Novel' },
        downloadDir: novelDir,
        successCount: 2,
        failCount: 0,
        outputFiles: [{ format: 'epub', path: epubPath }]
      };
    };

    running = await startUiServer({
      port: 0,
      outputDir: tmpDir,
      downloader: mockDownloader
    });

    const postRes = await fetch(`${running.url}/api/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://docln.net/truyen/9193-kurasu/c999-chuong-1',
        formats: ['epub']
      })
    });
    assert.equal(postRes.status, 201);
    const { jobs } = await postRes.json();
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].url, 'https://docln.net/truyen/9193-kurasu');
    assert.equal(jobs[0].normalizedFromChapter, true);

    // Wait briefly for async queue job to complete
    let completedJob = null;
    for (let i = 0; i < 30; i++) {
      const stateRes = await fetch(`${running.url}/api/state`);
      const state = await stateRes.json();
      const found = state.jobs.find((j) => j.id === jobs[0].id);
      if (found && found.status === 'completed') {
        completedJob = found;
        break;
      }
      await new Promise((r) => setTimeout(r, 30));
    }

    assert.ok(completedJob, 'Job should reach completed state');
    assert.equal(completedJob.outputFiles.length, 1);
    assert.equal(completedJob.outputFiles[0].name, 'Kurasu Test Novel.epub');

    // Download generated file via /api/files
    const fileRes = await fetch(`${running.url}${completedJob.outputFiles[0].downloadUrl}`);
    assert.equal(fileRes.status, 200);
    assert.equal(fileRes.headers.get('content-type'), 'application/epub+zip');
    const body = await fileRes.text();
    assert.ok(body.includes('mock-epub-bytes'));
  });

  it('cancels an active download job via AbortSignal', async () => {
    const slowDownloader = (_url, opts) =>
      new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => {
          const err = new Error('Download cancelled.');
          err.code = 'ABORT_ERR';
          reject(err);
        });
      });

    running = await startUiServer({
      port: 0,
      outputDir: tmpDir,
      downloader: slowDownloader
    });

    const postRes = await fetch(`${running.url}/api/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://docln.net/truyen/9193-test' })
    });
    const { jobs } = await postRes.json();
    const jobId = jobs[0].id;

    // Wait for running
    for (let i = 0; i < 20; i++) {
      const st = await (await fetch(`${running.url}/api/state`)).json();
      if (st.jobs.find((j) => j.id === jobId)?.status === 'running') break;
      await new Promise((r) => setTimeout(r, 20));
    }

    const cancelRes = await fetch(`${running.url}/api/jobs/${jobId}/cancel`, { method: 'POST' });
    assert.equal(cancelRes.status, 200);

    let finalStatus = '';
    for (let i = 0; i < 20; i++) {
      const st = await (await fetch(`${running.url}/api/state`)).json();
      finalStatus = st.jobs.find((j) => j.id === jobId)?.status;
      if (finalStatus === 'cancelled') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(finalStatus, 'cancelled');
  });
});
