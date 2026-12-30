import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { isCloudflareChallenge, fetchUrlWithRetries, fetchPage } from '../src/scraper.js';
import { exportToTxt } from '../src/exporters/txt.js';
import { exportToHtml } from '../src/exporters/html.js';
import { exportToMarkdown } from '../src/exporters/markdown.js';
import { exportToEpub } from '../src/exporters/epub.js';

// Minimal valid 1x1 PNG binary
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

describe('scraper retry, Cloudflare detection & mirror fallback', () => {
  it('isCloudflareChallenge detects 200 markers and 403/503 Cloudflare responses', () => {
    assert.equal(isCloudflareChallenge('<html><title>Just a moment...</title></html>', 200), true);
    assert.equal(isCloudflareChallenge('<html>Cloudflare Ray ID</html>', 403), true);
    assert.equal(isCloudflareChallenge('<html><body>Normal chapter</body></html>', 200), false);
  });

  it('fetchUrlWithRetries completes up to 5 attempts on HTTP 429 (regression fix)', async () => {
    let calls = 0;
    const mockHttp = {
      async get() {
        calls++;
        if (calls < 5) {
          const err = new Error('Too Many Requests');
          err.response = { status: 429, data: 'rate limit', headers: {} };
          throw err;
        }
        return { status: 200, data: '<html>Success on attempt 5</html>' };
      }
    };

    const html = await fetchUrlWithRetries('https://docln.sbs/truyen/1/c1', {
      retries: 3,
      httpClient: mockHttp,
      sleepFn: async () => {}
    });

    assert.equal(calls, 5);
    assert.equal(html, '<html>Success on attempt 5</html>');
  });

  it('fetchUrlWithRetries detects Cloudflare on HTTP 403 immediately without retrying', async () => {
    let calls = 0;
    const mockHttp = {
      async get() {
        calls++;
        const err = new Error('Forbidden');
        err.response = { status: 403, data: '<title>Just a moment...</title>', headers: {} };
        throw err;
      }
    };

    await assert.rejects(
      () => fetchUrlWithRetries('https://docln.net/truyen/1', { httpClient: mockHttp, sleepFn: async () => {} }),
      (err) => err.code === 'CLOUDFLARE_BLOCKED'
    );
    assert.equal(calls, 1);
  });

  it('fetchPage automatically falls back to alternate mirror in auto mode', async () => {
    const requestedUrls = [];
    const mockHttp = {
      async get(url) {
        requestedUrls.push(url);
        if (url.includes('docln.net')) {
          const err = new Error('Forbidden');
          err.response = { status: 403, data: 'Just a moment', headers: {} };
          throw err;
        }
        return { status: 200, data: '<html>OK from mirror</html>' };
      }
    };

    const res = await fetchPage('https://docln.net/truyen/123', {
      mirror: 'auto',
      httpClient: mockHttp,
      sleepFn: async () => {}
    });

    assert.equal(res.host, 'docln.sbs');
    assert.equal(res.html, '<html>OK from mirror</html>');
    assert.equal(requestedUrls.length, 2);
  });
});

describe('exporters (TXT, HTML, Markdown, EPUB) with offline image embedding', () => {
  let tmpDir;
  let coverFile;
  let artFile;
  let assetMap;

  const novelMeta = {
    title: 'Test <Novel> & "Quotes"...',
    author: 'Author <A>',
    coverUrl: 'https://cdn.docln.net/cover.png',
    description: 'Line 1 <script>alert(1)</script>\nLine 2',
    sourceUrl: 'https://docln.sbs/truyen/99-test'
  };

  const chapters = [
    {
      title: 'Chương 1: <Khởi đầu>',
      volumeTitle: 'Tập 1 & Khởi nguyên',
      volumeIndex: 0,
      paragraphs: ['Xin chào thế giới.', 'Đoạn thứ hai.'],
      htmlContent: '<p>Xin chào thế giới.</p><p><img src="https://cdn.docln.net/art1.png" alt="Illust" /></p><p>Đoạn thứ hai.</p>'
    }
  ];

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docln-export-'));
    coverFile = path.join(tmpDir, 'cached_cover.png');
    artFile = path.join(tmpDir, 'cached_art1.png');
    fs.writeFileSync(coverFile, TINY_PNG);
    fs.writeFileSync(artFile, TINY_PNG);

    assetMap = new Map([
      ['https://cdn.docln.net/cover.png', { localPath: coverFile, ext: 'png', mime: 'image/png' }],
      ['https://cdn.docln.net/art1.png', { localPath: artFile, ext: 'png', mime: 'image/png' }]
    ]);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('exportToTxt writes sanitized filename with actual source URL and volume TOC', () => {
    const outPath = exportToTxt(novelMeta, chapters, tmpDir);
    assert.ok(fs.existsSync(outPath));
    assert.ok(!path.basename(outPath).endsWith('..txt'));
    const txt = fs.readFileSync(outPath, 'utf-8');
    assert.ok(txt.includes('https://docln.sbs/truyen/99-test'));
    assert.ok(txt.includes('[Tập 1 & Khởi nguyên]'));
    assert.ok(txt.includes('Xin chào thế giới.'));
  });

  it('exportToHtml escapes XSS payloads and embeds offline base64 images', () => {
    const outPath = exportToHtml(novelMeta, chapters, tmpDir, { assetMap });
    assert.ok(fs.existsSync(outPath));
    const html = fs.readFileSync(outPath, 'utf-8');
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('data:image/png;base64,'));
    assert.ok(html.includes('IntersectionObserver'));
    assert.ok(html.includes('menuToggleBtn'));
  });

  it('exportToMarkdown copies local images to ./images/ and writes volume-grouped TOC', () => {
    const outPath = exportToMarkdown(novelMeta, chapters, tmpDir, { assetMap });
    assert.ok(fs.existsSync(outPath));
    const md = fs.readFileSync(outPath, 'utf-8');
    assert.ok(md.includes('![Bìa truyện](./images/cached_cover.png)'));
    assert.ok(md.includes('![Illust](./images/cached_art1.png)'));
    assert.ok(fs.existsSync(path.join(tmpDir, 'images', 'cached_cover.png')));
    assert.ok(fs.existsSync(path.join(tmpDir, 'images', 'cached_art1.png')));
  });

  it('exportToEpub builds a valid EPUB archive with embedded local cover and chapter image', async () => {
    const outPath = await exportToEpub(novelMeta, chapters, tmpDir, { assetMap });
    assert.ok(fs.existsSync(outPath));
    const buf = fs.readFileSync(outPath);
    // ZIP magic bytes PK\x03\x04 and mimetype marker
    assert.equal(buf[0], 0x50);
    assert.equal(buf[1], 0x4b);
    assert.ok(buf.includes(Buffer.from('application/epub+zip')));
    assert.ok(buf.length > 1000);
  });
});
