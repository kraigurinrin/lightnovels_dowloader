import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseNovelPage, parseChapterPage } from '../src/parser.js';

function makeXorChunk(order, text, key) {
  const bytes = Buffer.from(text, 'utf-8');
  const encoded = Buffer.alloc(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    encoded[i] = bytes[i] ^ key.charCodeAt(i % key.length);
  }
  return String(order).padStart(4, '0') + encoded.toString('base64');
}

function makeReverseChunk(order, text) {
  const b64 = Buffer.from(text, 'utf-8').toString('base64');
  const reversed = b64.split('').reverse().join('');
  return String(order).padStart(4, '0') + reversed;
}

describe('parser', () => {
  it('parseNovelPage extracts metadata, multiple volumes, per-volume covers, and chapters', () => {
    const html = `
      <html>
        <body>
          <span class="series-name"><a href="/truyen/1-test">Cô Nàng &amp; Tôi</a></span>
          <div class="info-item">
            <span class="info-name">Tác giả:</span>
            <span class="info-value"><a href="#">Tác Giả A</a></span>
          </div>
          <div class="series-cover">
            <div class="img-in-ratio" style="background-image: url('//cdn.docln.net/cover.jpg')"></div>
          </div>
          <div class="summary-content">Tóm tắt truyện dòng 1.\nDòng 2.</div>

          <section class="volume-list">
            <span class="sect-title">Tập 1: Khởi đầu</span>
            <div class="volume-cover"><img data-src="/vol1.png" /></div>
            <ul class="list-chapters">
              <li><a href="/truyen/1-test/c100-mo-dau"><span class="chapter-name">Mở đầu</span></a><div class="chapter-time">01/01/2026</div></li>
              <li><a href="/truyen/1-test/c101-chuong-1">Chương 1</a></li>
            </ul>
          </section>

          <section class="volume-list">
            <span class="sect-title">Tập 2: Tiếp diễn</span>
            <ul class="list-chapters">
              <li><a href="/truyen/1-test/c200-chuong-2">Chương 2</a></li>
            </ul>
          </section>
        </body>
      </html>
    `;

    const novel = parseNovelPage(html, 'https://docln.net/truyen/1-test');
    assert.equal(novel.title, 'Cô Nàng & Tôi');
    assert.equal(novel.author, 'Tác Giả A');
    assert.equal(novel.coverUrl, 'https://cdn.docln.net/cover.jpg');
    assert.equal(novel.volumes.length, 2);
    assert.equal(novel.volumes[0].coverUrl, 'https://docln.net/vol1.png');
    assert.equal(novel.volumes[1].coverUrl, 'https://cdn.docln.net/cover.jpg');
    assert.equal(novel.chapters.length, 3);
    assert.equal(novel.chapters[0].id, '100');
    assert.equal(novel.chapters[0].url, 'https://docln.net/truyen/1-test/c100-mo-dau');
    assert.equal(novel.chapters[2].volumeTitle, 'Tập 2: Tiếp diễn');
  });

  it('parseChapterPage promotes lazy-loaded images and strips ads/scripts', () => {
    const html = `
      <html>
        <body>
          <h2 class="chapter-title">Chương 1: Khởi hành</h2>
          <div id="chapter-content">
            <script>alert('xss')</script>
            <div class="ads"><img src="https://ads.example/pixel.gif" /></div>
            <p>Đoạn văn đầu tiên.</p>
            <p><img src="data:image/svg+xml;base64,PHN2Zz4=" data-src="//img.docln.net/art1.jpg" loading="lazy" /></p>
            <p><img data-original="/images/art2.png" /></p>
            <p>Đoạn văn thứ hai.</p>
          </div>
        </body>
      </html>
    `;

    const parsed = parseChapterPage(html, 'https://docln.net/truyen/1/c1');
    assert.equal(parsed.title, 'Chương 1: Khởi hành');
    assert.deepEqual(parsed.paragraphs, ['Đoạn văn đầu tiên.', 'Đoạn văn thứ hai.']);
    assert.equal(parsed.images.length, 2);
    assert.equal(parsed.images[0].originalSrc, 'https://img.docln.net/art1.jpg');
    assert.equal(parsed.images[1].originalSrc, 'https://docln.net/images/art2.png');
    assert.ok(parsed.htmlContent.includes('src="https://img.docln.net/art1.jpg"'));
    assert.ok(!parsed.htmlContent.includes('alert('));
    assert.ok(!parsed.htmlContent.includes('pixel.gif'));
  });

  it('parseChapterPage decrypts xor_shuffle chunks out of order with UTF-8 Vietnamese text', () => {
    const key = 'secretKey123';
    const chunks = [
      makeXorChunk(2, '<p>Đoạn thứ hai: tiếng Việt có dấu.</p>', key),
      makeXorChunk(1, '<p>Đoạn thứ nhất: Xin chào thế giới!</p>', key)
    ];

    const html = `
      <div id="chapter-content">
        <div id="chapter-c-protected" data-s="xor_shuffle" data-k="${key}" data-c='${JSON.stringify(chunks)}'></div>
      </div>
    `;

    const parsed = parseChapterPage(html);
    assert.deepEqual(parsed.paragraphs, [
      'Đoạn thứ nhất: Xin chào thế giới!',
      'Đoạn thứ hai: tiếng Việt có dấu.'
    ]);
  });

  it('parseChapterPage decrypts base64_reverse and plain base64 and guards empty xor key', () => {
    const revChunks = [
      makeReverseChunk(1, '<p>Nội dung đảo ngược</p>')
    ];
    const revHtml = `
      <div id="chapter-content">
        <div id="chapter-c-protected" data-s="base64_reverse" data-c='${JSON.stringify(revChunks)}'></div>
      </div>
    `;
    assert.deepEqual(parseChapterPage(revHtml).paragraphs, ['Nội dung đảo ngược']);

    const plainChunks = ['0001' + Buffer.from('<p>Plain base64</p>', 'utf-8').toString('base64')];
    const emptyKeyXorHtml = `
      <div id="chapter-content">
        <div id="chapter-c-protected" data-s="xor_shuffle" data-k="" data-c='${JSON.stringify(plainChunks)}'></div>
      </div>
    `;
    assert.deepEqual(parseChapterPage(emptyKeyXorHtml).paragraphs, ['Plain base64']);
  });

  it('parseChapterPage throws when content container is missing', () => {
    assert.throws(() => parseChapterPage('<html><body><p>Nothing here</p></body></html>'), /content container not found/i);
  });
});
