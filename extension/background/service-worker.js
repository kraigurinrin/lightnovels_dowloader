// Background Service Worker for DocLN Downloader (Manifest V3)
// Firefox and Zen have no service workers here: their manifest lists these files instead
if (typeof importScripts === 'function') {
  importScripts('../lib/jszip.min.js');
  importScripts('../lib/turndown.js');
  importScripts('../lib/reader-html.js');
  importScripts('../lib/rate-limiter.js');
}

let downloadState = {
  isDownloading: false,
  status: 'idle',
  current: 0,
  total: 0,
  chapterTitle: '',
  delayRemaining: 0,
  cancelRequested: false
};

let keepAliveTimer = null;
// Identifies the current download, so a cancelled one can never touch its successor
let currentRun = 0;
// The page that parses chapters for the current download and shows its progress
let currentPage = null;

const limiter = new DoclnRateLimiter();
const FETCH_HOSTS = ['docln.net', 'docln.sbs', 'ln.hako.vn', 'hako.vip'];

/**
 * Fetches a DocLN page or image for a content script. The Web UI page on GitHub cannot
 * do this itself because DocLN does not allow other sites to read it.
 */
async function fetchForPage(url, asImage) {
  const parsed = new URL(url);
  const allowed =
    parsed.protocol === 'https:' &&
    FETCH_HOSTS.some((host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`));
  if (!allowed) throw new Error(`Not a DocLN address: ${parsed.hostname}`);

  if (!asImage) await limiter.acquire(sleep);
  const res = await fetch(parsed.href, { credentials: 'include', signal: AbortSignal.timeout(20000) });
  if (res.status === 429 && !asImage) {
    limiter.pause(Math.min((Number(res.headers.get('retry-after')) || 10) * 1000, 60000));
  }
  const result = { status: res.status, retryAfter: res.headers.get('retry-after'), finalUrl: res.url };
  if (!asImage) return { ...result, text: await res.text() };

  const mime = (res.headers.get('content-type') || '').split(';')[0].trim();
  if (!res.ok || !mime.startsWith('image/')) throw new Error(`Could not load image (HTTP ${res.status})`);
  return { ...result, mime, base64: bytesToBase64(new Uint8Array(await res.arrayBuffer())) };
}

function startKeepAlive() {
  stopKeepAlive();
  // Calling a lightweight chrome API periodically prevents MV3 SW idle suspension during long downloads
  keepAliveTimer = setInterval(() => {
    if (downloadState.isDownloading) {
      chrome.runtime.getPlatformInfo(() => {});
    } else {
      stopKeepAlive();
    }
  }, 20000);
}

function stopKeepAlive() {
  if (keepAliveTimer !== null) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
}

// Listen for messages from popup or content script
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'getDownloadStatus') {
    sendResponse(downloadState);
    return false;
  }

  if (message.action === 'cancelDownload') {
    if (downloadState.isDownloading) {
      downloadState.cancelRequested = true;
      downloadState.isDownloading = false;
      currentRun++;
      stopKeepAlive();
      broadcastProgress({ status: 'cancelled', chapterTitle: 'Download cancelled.' });
    }
    sendResponse({ success: true });
    return false;
  }

  if (message.action === 'fetchForPage') {
    fetchForPage(message.url, message.asImage)
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === 'startDownload') {
    if (downloadState.isDownloading) {
      sendResponse({
        success: false,
        error: 'A download is already in progress. Cancel or wait for it to finish.'
      });
      return false;
    }

    const originTabId = message.tabId || sender.tab?.id || null;
    startDownloadProcess(message, originTabId ? createTabPage(originTabId) : null);
    sendResponse({ success: true });
    return false;
  }

  return false;
});

/** A DocLN tab, addressed by its ID. */
function createTabPage(tabId) {
  return {
    request: (payload) => sendTabMessage(tabId, payload),
    notify: (data) => chrome.tabs.sendMessage(tabId, { action: 'downloadProgress', data }).catch(() => {})
  };
}

/**
 * The Web UI on GitHub or the dialog on DocLN, over a direct connection. Tab IDs are not used here because
 * Zen does not always report which tab a message came from.
 */
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'download') return;
  const pending = new Map();
  let nextId = 1;
  const page = {
    request: (payload) =>
      new Promise((resolve) => {
        const id = nextId++;
        pending.set(id, resolve);
        port.postMessage({ ...payload, id });
      }),
    notify: (data) => port.postMessage({ action: 'downloadProgress', data })
  };

  port.onMessage.addListener((message) => {
    if (message.action === 'startDownload') {
      if (downloadState.isDownloading) {
        port.postMessage({ action: 'startRefused' });
        return;
      }
      startDownloadProcess(message, page);
    } else if (pending.has(message.id)) {
      pending.get(message.id)(message.response);
      pending.delete(message.id);
    }
  });

  port.onDisconnect.addListener(() => {
    if (currentPage !== page) return;
    // The page was closed: stop, since it is needed to parse chapters
    currentPage = null;
    currentRun++;
    downloadState.isDownloading = false;
    stopKeepAlive();
  });
});

function broadcastProgress(patch) {
  downloadState = {
    ...downloadState,
    ...patch
  };

  // Notify popup (if open)
  chrome.runtime
    .sendMessage({ action: 'downloadProgress', data: downloadState })
    .catch(() => {});

  // Notify the originating page (not whichever tab happens to be active!)
  currentPage?.notify(downloadState);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeXml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeFilename(name, maxLength = 120) {
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  let safe = String(name || '')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');

  if (safe.length > maxLength) {
    safe = safe.slice(0, maxLength).replace(/[.\s]+$/g, '');
  }
  if (!safe || reserved.test(safe)) {
    safe = safe ? `_${safe}` : 'untitled';
  }
  return safe;
}

/**
 * Encodes a UTF-8 string to base64 safely using TextEncoder without call-stack limits.
 */
function stringToBase64(str) {
  return bytesToBase64(new TextEncoder().encode(str));
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function saveFile(base64, mime, filename, saveAs) {
  let url = `data:${mime};base64,${base64}`;
  // Firefox refuses to download data: URLs, and Chrome's service worker cannot create blob: URLs
  if (typeof URL.createObjectURL === 'function') {
    url = URL.createObjectURL(await (await fetch(url)).blob());
    setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000);
  }
  try {
    await chrome.downloads.download({ url, filename, saveAs });
  } catch (err) {
    // If the save dialog cannot open, save to the default folder; respect a real cancel
    if (!saveAs || /cancell?ed/i.test(err.message)) throw err;
    await chrome.downloads.download({ url, filename, saveAs: false });
  }
}

function mimeToExt(mime = '') {
  const map = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif'
  };
  return map[mime.toLowerCase()] || 'jpg';
}

function sendTabMessage(tabId, payload) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, payload, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ success: false, error: chrome.runtime.lastError.message });
      } else {
        resolve(res || { success: false, error: 'No response from page' });
      }
    });
  });
}

// Main download coordinator
async function startDownloadProcess(config, page) {
  const { novelMetadata, format, startIndex, endIndex, splitByVolume = false } = config;
  // "paced" downloads fetch through fetchForPage, whose limiter replaces the fixed delay
  const delay = config.paced ? 0 : (config.delay ?? 1000);
  const formats = String(format).split(',');
  const run = ++currentRun;
  const isCancelled = () => run !== currentRun;
  const list = novelMetadata.chapters.slice(startIndex, endIndex + 1);

  currentPage = page;
  downloadState = {
    isDownloading: true,
    status: 'starting',
    current: 0,
    total: list.length,
    chapterTitle: 'Connecting...',
    delayRemaining: 0,
    cancelRequested: false
  };

  if (!page) {
    downloadState.isDownloading = false;
    broadcastProgress({ status: 'error', chapterTitle: 'Error: Source tab not found.' });
    return;
  }

  if (list.length === 0) {
    downloadState.isDownloading = false;
    broadcastProgress({ status: 'error', chapterTitle: 'Error: No chapters in selected range.' });
    return;
  }

  startKeepAlive();
  broadcastProgress({});

  const downloadedChapters = [];
  let failedCount = 0;
  let usedNetwork = false;

  try {
    for (let i = 0; i < list.length; i++) {
      if (isCancelled()) return;

      const chap = list[i];

      // Optional delay between requests (skipped for the first chapter and when delay === 0)
      if (usedNetwork && delay > 0) {
        const jitter = delay >= 2000 ? Math.floor(Math.random() * 1000 - 500) : 0;
        let remaining = Math.max(250, delay + jitter);
        while (remaining > 0) {
          if (isCancelled()) return;
          broadcastProgress({
            status: 'waiting',
            chapterTitle: `Next: ${chap.title}`,
            delayRemaining: remaining
          });
          const step = Math.min(1000, remaining);
          await sleep(step);
          remaining -= step;
        }
      }

      if (isCancelled()) return;

      broadcastProgress({
        status: 'downloading',
        chapterTitle: `Downloading: ${chap.title}`,
        current: i + 1,
        failedCount,
        delayRemaining: 0
      });

      const result = await page.request({
        action: 'fetchAndParseChapter',
        url: chap.url
      });
      if (isCancelled()) return;
      usedNetwork = !result?.fromCache;

      if (result && result.success) {
        downloadedChapters.push({
          title: chap.title,
          volumeTitle: chap.volumeTitle || 'Mục lục',
          volumeIndex: chap.volumeIndex ?? 0,
          paragraphs: result.data.paragraphs,
          htmlContent: result.data.htmlContent,
          blocks: result.data.blocks
        });
      } else {
        failedCount++;
        const errMsg = result?.error || 'Connection error';
        console.error('[Background Error] Chapter failed:', chap.title, errMsg);
        downloadedChapters.push({
          title: chap.title,
          volumeTitle: chap.volumeTitle || 'Mục lục',
          volumeIndex: chap.volumeIndex ?? 0,
          paragraphs: [`[Error] Could not download this chapter: ${errMsg}`],
          htmlContent: `<p><strong>[Error] Could not download this chapter (${escapeXml(errMsg)}).</strong></p>`,
          failed: true
        });
        await sleep(2000);
      }
    }

    if (isCancelled()) return;

    // Embed the cover and illustrations for offline reading (EPUB & HTML)
    const images = new Map();
    if (config.images !== false && formats.some((f) => f === 'epub' || f === 'html')) {
      const urls = new Set([novelMetadata.coverUrl]);
      for (const chap of downloadedChapters) {
        for (const block of chap.blocks || []) urls.add(block.image);
      }
      urls.delete(undefined);
      urls.delete(null);
      urls.delete('');
      let done = 0;
      for (const url of urls) {
        if (isCancelled()) return;
        broadcastProgress({ status: 'compiling', chapterTitle: `Downloading images: ${++done}/${urls.size}` });
        try {
          images.set(url, await fetchForPage(url, true));
        } catch (err) {
          console.warn('[Background] Image skipped:', url, err.message);
        }
      }
    }

    const parts = [];
    if (splitByVolume) {
      const byVolume = new Map();
      for (const chap of downloadedChapters) {
        const key = `${chap.volumeIndex}::${chap.volumeTitle}`;
        if (!byVolume.has(key)) byVolume.set(key, []);
        byVolume.get(key).push(chap);
      }
      for (const chaps of byVolume.values()) {
        parts.push([{ ...novelMetadata, title: `${novelMetadata.title} - ${chaps[0].volumeTitle}` }, chaps]);
      }
    } else {
      parts.push([novelMetadata, downloadedChapters]);
    }

    for (const fmt of formats) {
      for (const [meta, chaps] of parts) {
        if (isCancelled()) return;
        broadcastProgress({ status: 'compiling', chapterTitle: `Generating ${fmt.toUpperCase()} file...` });
        await compileAndDownload(meta, chaps, fmt, images, config.saveAs !== false);
      }
    }

    const okCount = downloadedChapters.length - failedCount;
    const summary =
      failedCount > 0
        ? `Done! ${okCount}/${downloadedChapters.length} chapters saved (${failedCount} failed).`
        : `Download complete! (${okCount} chapters)`;

    downloadState.isDownloading = false;
    broadcastProgress({ status: 'completed', chapterTitle: summary, failedCount });
  } catch (err) {
    console.error('[Background Export Error]', err);
    if (isCancelled()) return;
    downloadState.isDownloading = false;
    broadcastProgress({ status: 'error', chapterTitle: `Export error: ${err.message}` });
  } finally {
    if (!isCancelled()) {
      downloadState.isDownloading = false;
      stopKeepAlive();
    }
  }
}

/**
 * Renders a chapter's text and illustrations, in order, as well-formed XHTML.
 * imageSrc maps an image URL to its embedded source; images without one are left out.
 */
function renderBlocks(chapter, imageSrc) {
  const blocks = chapter.blocks?.length ? chapter.blocks : chapter.paragraphs.map((text) => ({ text }));
  return blocks
    .map((block) => {
      if (!block.image) return `<p>${escapeXml(block.text)}</p>`;
      const src = imageSrc(block.image);
      return src ? `<p class="illustration"><img src="${escapeXml(src)}" alt="" /></p>` : '';
    })
    .filter(Boolean)
    .join('\n    ');
}

async function compileAndDownload(novelMetadata, chapters, format, images = new Map(), saveAs = true) {
  const coverAsset = images.get(novelMetadata.coverUrl) || null;
  const safeTitle = sanitizeFilename(novelMetadata.title);
  const sourceUrl = novelMetadata.sourceUrl || 'https://docln.net';
  const dateStr = new Date().toLocaleDateString('vi-VN');

  if (format === 'txt') {
    let txt = '';
    txt += '==================================================\n';
    txt += `TRUYỆN: ${novelMetadata.title.toUpperCase()}\n`;
    txt += `Tác giả: ${novelMetadata.author || 'Chưa rõ'}\n`;
    txt += `Nguồn: ${sourceUrl}\n`;
    txt += `Ngày tải: ${dateStr}\n`;
    txt += `Số chương: ${chapters.length}\n`;
    txt += '==================================================\n\n';

    if (novelMetadata.description) {
      txt += `TÓM TẮT:\n${novelMetadata.description}\n\n`;
      txt += '==================================================\n\n';
    }

    txt += 'MỤC LỤC:\n';
    chapters.forEach((c, idx) => {
      txt += `${idx + 1}. [${c.volumeTitle}] ${c.title}\n`;
    });
    txt += '\n==================================================\n\n';

    chapters.forEach((c) => {
      txt += `\n\n## ${c.volumeTitle} — ${c.title}\n`;
      txt += '--------------------------------------------------\n\n';
      txt += c.paragraphs.join('\n\n') + '\n\n';
    });

    await saveFile(stringToBase64(txt), 'text/plain;charset=utf-8', `${safeTitle}.txt`, saveAs);
    return;
  }

  if (format === 'md') {
    const turndownService = new self.TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' });
    let md = `# ${novelMetadata.title}\n\n`;
    md += `**Tác giả:** ${novelMetadata.author || 'Chưa rõ'}\n`;
    md += `**Nguồn:** ${sourceUrl}\n`;
    md += `**Ngày tải:** ${dateStr}\n\n`;

    if (novelMetadata.coverUrl) {
      md += `![Bìa truyện](${novelMetadata.coverUrl})\n\n`;
    }

    if (novelMetadata.description) {
      md += `## Tóm tắt\n\n${novelMetadata.description}\n\n`;
    }

    md += '## Mục lục\n\n';
    chapters.forEach((c, idx) => {
      md += `- [${c.volumeTitle} — ${c.title}](#chapter-${idx + 1})\n`;
    });
    md += '\n---\n\n';

    chapters.forEach((c, idx) => {
      md += `<a id="chapter-${idx + 1}"></a>\n`;
      md += `## ${c.volumeTitle} — ${c.title}\n\n`;
      const body = c.htmlContent ? turndownService.turndown(c.htmlContent) : c.paragraphs.join('\n\n');
      md += `${body}\n\n---\n\n`;
    });

    await saveFile(stringToBase64(md), 'text/markdown;charset=utf-8', `${safeTitle}.md`, saveAs);
    return;
  }

  if (format === 'html') {
    const html = buildReaderHtml({
      title: novelMetadata.title,
      author: novelMetadata.author,
      sourceUrl: novelMetadata.sourceUrl || novelMetadata.url,
      description: novelMetadata.description,
      coverSrc: coverAsset
        ? `data:${coverAsset.mime};base64,${coverAsset.base64}`
        : novelMetadata.coverUrl || '',
      storageKey: `docln_reader_${safeTitle.slice(0, 48)}`,
      chapters: chapters.map((c) => ({
        title: c.title,
        volumeTitle: c.volumeTitle,
        volumeIndex: c.volumeIndex,
        bodyHtml: renderBlocks(c, (url) => {
          const asset = images.get(url);
          return asset ? `data:${asset.mime};base64,${asset.base64}` : url;
        })
      }))
    });

    await saveFile(stringToBase64(html), 'text/html;charset=utf-8', `${safeTitle}.html`, saveAs);
    return;
  }

  if (format === 'epub') {
    const zip = new self.JSZip();
    const bookUuid = `urn:uuid:${self.crypto.randomUUID()}`;

    // 1. Mimetype MUST be first and uncompressed (STORE)
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

    // 2. META-INF/container.xml
    zip.file(
      'META-INF/container.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
    );

    // 3. OEBPS/css/style.css
    zip.file(
      'OEBPS/css/style.css',
      `body { font-family: Georgia, serif; margin: 1em; line-height: 1.65; }
h1, h2, h3 { font-family: sans-serif; line-height: 1.25; text-align: center; }
p { margin: 0 0 0.9em 0; text-indent: 1.2em; text-align: justify; }
.chapter-meta { font-family: sans-serif; font-size: 0.85em; text-align: center; color: #666; text-transform: uppercase; margin-bottom: 0.4em; }
.cover-wrap { text-align: center; margin-bottom: 1.5em; }
.illustration { text-align: center; text-indent: 0; }
.illustration img { max-width: 100%; height: auto; }
.cover-wrap img { max-width: 75%; height: auto; }
.summary { text-indent: 0; margin-top: 1.5em; }`
    );

    const manifestItems = [];
    const spineItems = [];
    const ncxItems = [];

    // Optional embedded cover image
    let coverRelPath = '';
    if (coverAsset && coverAsset.base64) {
      const ext = mimeToExt(coverAsset.mime);
      coverRelPath = `images/cover.${ext}`;
      zip.file(`OEBPS/${coverRelPath}`, coverAsset.base64, { base64: true });
      manifestItems.push(
        `<item id="cover-image" href="${coverRelPath}" media-type="${escapeXml(coverAsset.mime)}"/>`
      );
    }

    // 4. Title page (note: relative CSS path from OEBPS/xhtml/ is ../css/style.css!)
    const titlePageHtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="vi" lang="vi">
<head>
  <title>${escapeXml(novelMetadata.title)}</title>
  <link rel="stylesheet" type="text/css" href="../css/style.css" />
</head>
<body>
  <div style="text-align: center; margin-top: 2em;">
    ${coverRelPath ? `<div class="cover-wrap"><img src="../${coverRelPath}" alt="Cover" /></div>` : ''}
    <h1 style="font-size: 2em;">${escapeXml(novelMetadata.title)}</h1>
    <h2 style="font-size: 1.2em; font-weight: normal; color: #555;">Tác giả: ${escapeXml(novelMetadata.author || 'Chưa rõ')}</h2>
    ${
      novelMetadata.description
        ? `<p class="summary">${escapeXml(novelMetadata.description).replace(/\r?\n/g, '<br/>')}</p>`
        : ''
    }
    <p style="text-indent: 0; text-align: center; margin-top: 2.5em; color: #888; font-size: 0.85em;">Nguồn: ${escapeXml(sourceUrl)}</p>
  </div>
</body>
</html>`;
    zip.file('OEBPS/xhtml/title.xhtml', titlePageHtml);
    manifestItems.push('<item id="title" href="xhtml/title.xhtml" media-type="application/xhtml+xml"/>');
    spineItems.push('<itemref idref="title"/>');

    // Illustrations used by these chapters
    const imagePaths = new Map();
    for (const c of chapters) {
      for (const { image } of c.blocks || []) {
        const asset = images.get(image);
        if (!asset || imagePaths.has(image)) continue;
        const relPath = `images/img_${imagePaths.size + 1}.${mimeToExt(asset.mime)}`;
        zip.file(`OEBPS/${relPath}`, asset.base64, { base64: true });
        manifestItems.push(
          `<item id="img_${imagePaths.size + 1}" href="${relPath}" media-type="${escapeXml(asset.mime)}"/>`
        );
        imagePaths.set(image, `../${relPath}`);
      }
    }

    // 5. Chapters
    chapters.forEach((c, idx) => {
      const filename = `chapter_${idx + 1}.xhtml`;
      const id = `chap_${idx + 1}`;
      const chapHtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="vi" lang="vi">
<head>
  <title>${escapeXml(c.title)}</title>
  <link rel="stylesheet" type="text/css" href="../css/style.css" />
</head>
<body>
  <div class="chapter-meta">${escapeXml(c.volumeTitle)}</div>
  <h2>${escapeXml(c.title)}</h2>
  <hr style="width: 30%; border: 0; border-top: 1px solid #ccc; margin: 1.2em auto;" />
  <div class="chapter-body">
    ${renderBlocks(c, (url) => imagePaths.get(url))}
  </div>
</body>
</html>`;

      zip.file(`OEBPS/xhtml/${filename}`, chapHtml);
      manifestItems.push(`<item id="${id}" href="xhtml/${filename}" media-type="application/xhtml+xml"/>`);
      spineItems.push(`<itemref idref="${id}"/>`);
      ncxItems.push(`<navPoint id="np_${idx + 1}" playOrder="${idx + 2}">
      <navLabel><text>${escapeXml(c.volumeTitle)} — ${escapeXml(c.title)}</text></navLabel>
      <content src="xhtml/${filename}"/>
    </navPoint>`);
    });

    // 6. OEBPS/toc.ncx
    const ncxXml = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${bookUuid}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXml(novelMetadata.title)}</text></docTitle>
  <navMap>
    <navPoint id="np_title" playOrder="1">
      <navLabel><text>Giới thiệu</text></navLabel>
      <content src="xhtml/title.xhtml"/>
    </navPoint>
    ${ncxItems.join('\n    ')}
  </navMap>
</ncx>`;
    zip.file('OEBPS/toc.ncx', ncxXml);

    // 7. OEBPS/content.opf
    const opfXml = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="BookID" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>${escapeXml(novelMetadata.title)}</dc:title>
    <dc:creator opf:role="aut">${escapeXml(novelMetadata.author || 'Chưa rõ')}</dc:creator>
    <dc:language>vi</dc:language>
    <dc:publisher>DocLN Downloader</dc:publisher>
    <dc:description>${escapeXml(novelMetadata.description || '')}</dc:description>
    <dc:identifier id="BookID">${bookUuid}</dc:identifier>
    ${coverRelPath ? '<meta name="cover" content="cover-image"/>' : ''}
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="css/style.css" media-type="text/css"/>
    ${manifestItems.join('\n    ')}
  </manifest>
  <spine toc="ncx">
    ${spineItems.join('\n    ')}
  </spine>
</package>`;
    zip.file('OEBPS/content.opf', opfXml);

    // Generate compressed EPUB zip (mimetype keeps STORE override)
    const content = await zip.generateAsync({
      type: 'base64',
      mimeType: 'application/epub+zip',
      compression: 'DEFLATE',
      compressionOptions: { level: 9 }
    });
    await saveFile(content, 'application/epub+zip', `${safeTitle}.epub`, saveAs);
  }
}
