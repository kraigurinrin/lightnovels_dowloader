import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  parseCookieInput,
  importCookieString,
  getCookieHeader,
  getSessionInfo,
  clearSession
} from '../src/session.js';
import {
  loadNovelCache,
  saveNovelCache,
  getCachedChapter,
  setCachedChapter,
  saveCachedImage,
  findCachedImage,
  listCachedNovels,
  clearCache
} from '../src/cache.js';

describe('session & cache', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docln-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('parseCookieInput supports JSON array, Playwright storageState, TSV table, Cookie header, and quoted string', () => {
    const jsonArr = parseCookieInput(JSON.stringify([
      { name: 'cf_clearance', value: 'abc123', domain: '.docln.net', path: '/' },
      { name: 'session', value: 'xyz', domain: '.docln.net' }
    ]));
    assert.equal(jsonArr.length, 2);
    assert.equal(jsonArr[0].name, 'cf_clearance');

    const pwState = parseCookieInput(JSON.stringify({
      cookies: [{ name: 'sid', value: '999', domain: '.docln.sbs' }]
    }));
    assert.equal(pwState.length, 1);
    assert.equal(pwState[0].value, '999');

    const tsv = parseCookieInput([
      'Name\tValue\tDomain\tPath',
      'cf_clearance\ttoken1\t.docln.net\t/',
      'laravel_session\tsess2\t.docln.net\t/'
    ].join('\n'));
    assert.equal(tsv.length, 2);
    assert.equal(tsv[0].value, 'token1');

    const header = parseCookieInput('Cookie: a=1; b=2=3; a=override');
    assert.equal(header.length, 2);
    assert.equal(header.find(c => c.name === 'a').value, 'override');
    assert.equal(header.find(c => c.name === 'b').value, '2=3');

    const quoted = parseCookieInput('"foo=bar; baz=qux"');
    assert.equal(quoted.length, 2);
  });

  it('getCookieHeader shares cookies across DocLN mirrors and excludes unrelated third-party domains', () => {
    const cookiesFile = path.join(tmpDir, 'cookies.json');
    const res = importCookieString(JSON.stringify([
      { name: 'cf_clearance', value: 'ok', domain: '.docln.net' },
      { name: 'ga_id', value: 'ignoreme', domain: '.google.com' }
    ]), '.docln.net', cookiesFile);

    assert.equal(res.count, 2);
    assert.equal(res.hasCfClearance, true);
    assert.equal(getSessionInfo(cookiesFile).hasCfClearance, true);

    const sbsHeader = getCookieHeader('https://docln.sbs/truyen/1', cookiesFile);
    assert.equal(sbsHeader, 'cf_clearance=ok');

    clearSession(cookiesFile);
    assert.equal(getSessionInfo(cookiesFile).exists, false);
  });

  it('cache stores chapters, skips failed entries on resume, caches images, and lists/clears novels', () => {
    const cacheRoot = path.join(tmpDir, '.cache');
    const novelId = '123-demo-novel';

    const cache = loadNovelCache(novelId, cacheRoot);
    cache.metadata = { title: 'Demo Novel', sourceUrl: 'https://docln.net/truyen/123-demo-novel' };

    const chap1 = { id: '1', title: 'Ch 1', url: 'https://docln.net/truyen/123/c1' };
    const chap2 = { id: '2', title: 'Ch 2', url: 'https://docln.net/truyen/123/c2' };

    setCachedChapter(cache, chap1, { paragraphs: ['Hello'], htmlContent: '<p>Hello</p>', failed: false });
    setCachedChapter(cache, chap2, { paragraphs: ['[Error]'], htmlContent: '', failed: true, error: '500' });
    saveNovelCache(novelId, cache, cacheRoot);

    const reloaded = loadNovelCache(novelId, cacheRoot);
    assert.ok(getCachedChapter(reloaded, chap1));
    assert.equal(getCachedChapter(reloaded, chap2), null);

    const savedImg = saveCachedImage(novelId, 'https://cdn.test/a.png', Buffer.from([1, 2, 3]), 'png', cacheRoot);
    assert.equal(findCachedImage(novelId, 'https://cdn.test/a.png', cacheRoot), savedImg);

    const list = listCachedNovels(cacheRoot);
    assert.equal(list.length, 1);
    assert.equal(list[0].cachedCount, 1);
    assert.equal(list[0].failedCount, 1);

    clearCache(novelId, cacheRoot);
    assert.equal(listCachedNovels(cacheRoot).length, 0);
  });
});
