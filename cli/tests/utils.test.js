import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeFilename,
  escapeHtml,
  escapeXml,
  parseRangeExpression,
  buildMirrorCandidateUrls,
  getNovelCacheId,
  detectImageExtension,
  extensionToMime
} from '../src/utils.js';

describe('utils', () => {
  it('sanitizeFilename handles invalid characters, trailing dots, Windows reserved names, and length', () => {
    assert.equal(sanitizeFilename('A/B:C*D?"E<F>G|H'), 'A_B_C_D__E_F_G_H');
    assert.equal(sanitizeFilename('  My Novel...  '), 'My Novel');
    assert.equal(sanitizeFilename('CON'), '_CON');
    assert.equal(sanitizeFilename('nul'), '_nul');
    assert.equal(sanitizeFilename(''), 'untitled');
    assert.equal(sanitizeFilename('x'.repeat(200), 50).length, 50);
  });

  it('escapeHtml and escapeXml escape all special entities', () => {
    assert.equal(escapeHtml(`<a href="x">&'test'</a>`), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;test&#39;&lt;/a&gt;');
    assert.equal(escapeXml(`A & B < "C" 'D'`), 'A &amp; B &lt; &quot;C&quot; &apos;D&apos;');
  });

  it('parseRangeExpression supports single, open-ended, multi-segment ranges and rejects invalid inputs', () => {
    assert.deepEqual(parseRangeExpression('1-3', 10), [0, 1, 2]);
    assert.deepEqual(parseRangeExpression('5', 10), [4]);
    assert.deepEqual(parseRangeExpression('8-', 10), [7, 8, 9]);
    assert.deepEqual(parseRangeExpression('-3', 10), [0, 1, 2]);
    assert.deepEqual(parseRangeExpression('1-2, 5, 8-12', 10), [0, 1, 4, 7, 8, 9]);

    assert.throws(() => parseRangeExpression('0-5', 10), /must be >= 1/);
    assert.throws(() => parseRangeExpression('10-5', 10), /cannot be greater/);
    assert.throws(() => parseRangeExpression('99', 10), /out of bounds/);
    assert.throws(() => parseRangeExpression('abc', 10), /Invalid range/);
  });

  it('buildMirrorCandidateUrls handles auto, preferred mirror, original, and external hosts', () => {
    const autoUrls = buildMirrorCandidateUrls('https://docln.net/truyen/123-abc', 'auto');
    assert.equal(autoUrls[0], 'https://docln.net/truyen/123-abc');
    assert.ok(autoUrls.includes('https://docln.sbs/truyen/123-abc'));
    assert.ok(autoUrls.includes('https://ln.hako.vn/truyen/123-abc'));

    const preferSbs = buildMirrorCandidateUrls('https://docln.net/truyen/123-abc', 'docln.sbs');
    assert.equal(preferSbs[0], 'https://docln.sbs/truyen/123-abc');
    assert.equal(preferSbs[1], 'https://docln.net/truyen/123-abc');

    const origOnly = buildMirrorCandidateUrls('https://docln.net/truyen/123-abc', 'original');
    assert.deepEqual(origOnly, ['https://docln.net/truyen/123-abc']);

    const nonDocln = buildMirrorCandidateUrls('https://example.com/book/1', 'auto');
    assert.deepEqual(nonDocln, ['https://example.com/book/1']);
  });

  it('getNovelCacheId extracts stable slug from DocLN URLs', () => {
    assert.equal(getNovelCacheId('https://docln.net/truyen/12345-my-novel'), '12345-my-novel');
    assert.equal(getNovelCacheId('https://docln.sbs/truyen/12345-my-novel/'), '12345-my-novel');
  });

  it('detectImageExtension and extensionToMime resolve MIME types cleanly', () => {
    assert.equal(detectImageExtension('image/png; charset=binary', 'https://cdn.test/img'), 'png');
    assert.equal(detectImageExtension('application/octet-stream', 'https://cdn.test/pic.webp?v=2'), 'webp');
    assert.equal(detectImageExtension('', 'https://cdn.test/pic.jpeg'), 'jpg');
    assert.equal(extensionToMime('webp'), 'image/webp');
    assert.equal(extensionToMime('.png'), 'image/png');
  });
});
