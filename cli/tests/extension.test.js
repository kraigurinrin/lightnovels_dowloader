import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { CLI_ROOT } from '../src/utils.js';

const EXT_ROOT = path.resolve(CLI_ROOT, '..', 'extension');

describe('extension integrity checks', () => {
  it('manifest.json is valid Manifest V3 and references existing files', () => {
    const manifestPath = path.join(EXT_ROOT, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));

    assert.equal(manifest.manifest_version, 3);
    assert.ok(fs.existsSync(path.join(EXT_ROOT, manifest.background.service_worker)));
    assert.ok(fs.existsSync(path.join(EXT_ROOT, manifest.action.default_popup)));

    for (const cs of manifest.content_scripts) {
      for (const js of cs.js || []) {
        assert.ok(fs.existsSync(path.join(EXT_ROOT, js)), `Missing ${js}`);
      }
      for (const css of cs.css || []) {
        assert.ok(fs.existsSync(path.join(EXT_ROOT, css)), `Missing ${css}`);
      }
    }

    // Dead duplicate file should remain removed
    assert.equal(fs.existsSync(path.join(EXT_ROOT, 'lib', 'parser.js')), false);
  });

  it('service-worker.js uses fixed EPUB CSS path, UUID, DEFLATE compression, and no deprecated unescape()', () => {
    const sw = fs.readFileSync(path.join(EXT_ROOT, 'background', 'service-worker.js'), 'utf-8');
    assert.ok(sw.includes('rel="stylesheet" type="text/css" href="../css/style.css"'));
    assert.ok(!sw.includes('rel="stylesheet" type="text/css" href="css/style.css"'));
    assert.ok(sw.includes('<item id="css" href="css/style.css" media-type="text/css"/>'));
    assert.ok(sw.includes('randomUUID'));
    assert.ok(sw.includes("compression: 'DEFLATE'"));
    assert.ok(!sw.includes('unescape('));
    assert.ok(sw.includes('A download is already in progress'));
  });

  it('uses the same HTML reader as the CLI', () => {
    const ours = fs.readFileSync(path.join(EXT_ROOT, 'lib', 'reader-html.js'), 'utf-8');
    const cli = fs.readFileSync(path.join(CLI_ROOT, 'src', 'exporters', 'reader-html.js'), 'utf-8');
    assert.equal(ours, cli, 'Copy cli/src/exporters/reader-html.js to extension/lib/reader-html.js');
    const sw = fs.readFileSync(path.join(EXT_ROOT, 'background', 'service-worker.js'), 'utf-8');
    assert.match(sw, /importScripts\([^)]*reader-html\.js/);
  });

  it('builds a Firefox package that lists every background script', () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'docln-xpi-'));
    try {
      execFileSync(process.execPath, [path.join(EXT_ROOT, 'build-firefox.mjs'), out]);
      assert.ok(fs.statSync(path.join(out, 'docln-downloader.xpi')).size > 10000);
      const { version } = JSON.parse(fs.readFileSync(path.join(EXT_ROOT, 'manifest.json'), 'utf-8'));
      const { addons } = JSON.parse(fs.readFileSync(path.join(out, 'firefox-updates.json'), 'utf-8'));
      assert.equal(Object.values(addons)[0].updates[0].version, version);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });

  it('uses the same rate limiter as the CLI', () => {
    const ours = fs.readFileSync(path.join(EXT_ROOT, 'lib', 'rate-limiter.js'), 'utf-8');
    const cli = fs.readFileSync(path.join(CLI_ROOT, 'src', 'rate-limiter.js'), 'utf-8');
    assert.equal(ours, cli, 'Copy cli/src/rate-limiter.js to extension/lib/rate-limiter.js');
  });

  it('connects the GitHub Pages Web UI to the extension', () => {
    const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf-8');
    const manifest = JSON.parse(read(EXT_ROOT, 'manifest.json'));
    const page = 'https://kraigurinrin.github.io/lightnovels_dowloader/*';
    assert.ok(manifest.content_scripts.some((cs) => cs.matches.includes(page)));
    assert.ok(manifest.host_permissions.includes('https://*.hako.vip/*'), 'covers and illustrations');

    const html = read(CLI_ROOT, 'public', 'index.html');
    assert.ok(html.indexOf('extension-backend.js') < html.indexOf('app.js"'));

    // Every request the page sends must be handled by the content script
    const pageCode = read(CLI_ROOT, 'public', 'extension-backend.js');
    const content = read(EXT_ROOT, 'content', 'content.js');
    const types = [...pageCode.matchAll(/request\('(\w+)'/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(types)].sort(), ['cancel', 'inspect', 'start']);
    for (const type of types) assert.ok(content.includes(`type === '${type}'`), type);
  });

  it('content.js includes idempotency guard and #chapter-c-protected UTF-8 decryption', () => {
    const content = fs.readFileSync(path.join(EXT_ROOT, 'content', 'content.js'), 'utf-8');
    assert.ok(content.includes('__DOCLN_DOWNLOADER_LOADED__'));
    assert.ok(content.includes('#chapter-c-protected'));
    assert.ok(content.includes("new TextDecoder('utf-8')"));
    assert.ok(content.includes('xor_shuffle'));
    assert.ok(content.includes('base64_reverse'));
  });
});
