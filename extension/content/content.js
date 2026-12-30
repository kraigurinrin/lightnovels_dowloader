// Content Script for docln.net / ln.hako.vn / docln.sbs
(() => {
  // Prevent duplicate injection & stacked message listeners
  if (window.__DOCLN_DOWNLOADER_LOADED__) {
    return;
  }
  window.__DOCLN_DOWNLOADER_LOADED__ = true;

  console.log('[DocLN Downloader] Content script loaded.');

  const CLOUDFLARE_MARKERS = [
    'Just a moment',
    'Checking your browser',
    'cf-browser-verification',
    'challenges.cloudflare.com',
    'Attention Required! | Cloudflare'
  ];

  // --- Helpers ---

  function resolveUrl(rawUrl, baseUrl = window.location.href) {
    if (!rawUrl) return null;
    const trimmed = String(rawUrl).trim();
    if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) {
      return null;
    }
    if (trimmed.startsWith('//')) {
      return `https:${trimmed}`;
    }
    try {
      return new URL(trimmed, baseUrl).href;
    } catch {
      return null;
    }
  }

  function decodeBase64ToBytes(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  const utf8Decoder = new TextDecoder('utf-8');

  /**
   * Decrypts obfuscated chapter content blocks (#chapter-c-protected) in-place.
   * Mirrors cli/src/parser.js decryptContent() with proper UTF-8 decoding.
   */
  function decryptContent(contentArea) {
    const protectedBlocks = contentArea.querySelectorAll('#chapter-c-protected, [data-c][data-s]');
    if (!protectedBlocks.length) return;

    protectedBlocks.forEach((protectedDiv) => {
      const mode = protectedDiv.getAttribute('data-s') || 'none';
      const key = protectedDiv.getAttribute('data-k') || '';
      const cAttr = protectedDiv.getAttribute('data-c') || '[]';

      try {
        const chunks = JSON.parse(cAttr);
        if (!Array.isArray(chunks) || chunks.length === 0) return;

        chunks.sort(
          (a, b) => parseInt(String(a).substring(0, 4), 10) - parseInt(String(b).substring(0, 4), 10)
        );

        const decryptedParts = [];
        for (let r = 0; r < chunks.length; r++) {
          const payload = String(chunks[r]).substring(4);
          let decrypted = '';

          if (mode === 'xor_shuffle') {
            const bytes = decodeBase64ToBytes(payload);
            if (key.length > 0) {
              const out = new Uint8Array(bytes.length);
              for (let i = 0; i < bytes.length; i++) {
                out[i] = bytes[i] ^ key.charCodeAt(i % key.length);
              }
              decrypted = utf8Decoder.decode(out);
            } else {
              decrypted = utf8Decoder.decode(bytes);
            }
          } else if (mode === 'base64_reverse') {
            const reversed = payload.split('').reverse().join('');
            decrypted = utf8Decoder.decode(decodeBase64ToBytes(reversed));
          } else {
            decrypted = utf8Decoder.decode(decodeBase64ToBytes(payload));
          }

          decryptedParts.push(decrypted);
        }

        const temp = document.createElement('div');
        temp.innerHTML = decryptedParts.join('');
        protectedDiv.replaceWith(...temp.childNodes);
      } catch (err) {
        console.error('[DocLN Downloader] Failed to decrypt protected chapter:', err);
      }
    });
  }

  // --- 1. Parser Functions ---

  function extractBackgroundUrl(elem, baseUrl) {
    if (!elem) return '';
    // Firefox computes "none" for pages that were parsed but never shown, so check both
    const bg = `${elem.style?.backgroundImage || ''} ${window.getComputedStyle(elem).backgroundImage || ''}`;
    const match = bg.match(/url\(['"]?([^'")]+)['"]?\)/i);
    return match ? resolveUrl(match[1], baseUrl) || '' : '';
  }

  function extractNovelMetadata(doc = document, pageUrl = window.location.href) {
    const title =
      doc.querySelector('.series-name a')?.textContent?.trim() ||
      doc.querySelector('.series-name')?.textContent?.trim() ||
      doc.querySelector('h1')?.textContent?.trim() ||
      doc.title.split('-')[0].trim() ||
      'Untitled Novel';

    let author = '';
    doc.querySelectorAll('.info-item').forEach((item) => {
      const name = item.querySelector('.info-name')?.textContent || '';
      if (name.includes('Tác giả') || name.includes('Author')) {
        author = item.querySelector('.info-value')?.textContent?.trim()?.replace(/\s+/g, ' ') || '';
      }
    });
    if (!author) {
      // Other info rows hold the status or artist, so never guess from them
      author = 'Chưa rõ';
    }

    let coverUrl = extractBackgroundUrl(doc.querySelector('.series-cover .img-in-ratio'), pageUrl);
    if (!coverUrl) {
      const coverImg = doc.querySelector('.series-cover img');
      if (coverImg) {
        coverUrl =
          resolveUrl(
            coverImg.getAttribute('data-src') ||
              coverImg.getAttribute('data-original') ||
              coverImg.getAttribute('src'),
            pageUrl
          ) || '';
      }
    }

    const description =
      doc.querySelector('.summary-content')?.textContent?.trim() ||
      doc.querySelector('.summary-markdown')?.textContent?.trim() ||
      '';

    const volumes = [];
    const chapters = [];

    doc.querySelectorAll('.volume-list').forEach((volElem, volIdx) => {
      const volTitle =
        volElem.querySelector('.sect-title, .volume-title')?.textContent?.trim()?.replace(/\s+/g, ' ') ||
        `Tập ${volIdx + 1}`;

      const startIndex = chapters.length;
      let volCount = 0;

      volElem.querySelectorAll('.list-chapters li').forEach((chapElem) => {
        const link = chapElem.querySelector('a');
        const href = link?.getAttribute('href');
        const chapTitle =
          link?.querySelector('.chapter-name, .chapter-title')?.textContent?.trim() ||
          chapElem.querySelector('.chapter-name, .chapter-title')?.textContent?.trim() ||
          link?.textContent?.trim();

        const fullUrl = resolveUrl(href, pageUrl);
        if (fullUrl) {
          chapters.push({
            title: chapTitle || `Chương ${chapters.length + 1}`,
            url: fullUrl,
            volumeIndex: volIdx,
            volumeTitle: volTitle
          });
          volCount++;
        }
      });

      if (volCount > 0) {
        volumes.push({
          index: volumes.length,
          title: volTitle,
          startIndex,
          endIndex: chapters.length - 1,
          chapterCount: volCount
        });
      }
    });

    if (chapters.length === 0) {
      const seen = new Set();
      doc.querySelectorAll('a').forEach((link) => {
        const href = link.getAttribute('href');
        if (href && /\/c\d+/.test(href) && (href.includes('/truyen/') || href.includes('/hako/'))) {
          const fullUrl = resolveUrl(href, pageUrl);
          const text = link.textContent.trim();
          if (fullUrl && text && !seen.has(fullUrl)) {
            seen.add(fullUrl);
            chapters.push({
              title: text,
              url: fullUrl,
              volumeIndex: 0,
              volumeTitle: 'Mục lục'
            });
          }
        }
      });

      if (chapters.length > 0) {
        volumes.push({
          index: 0,
          title: 'Mục lục',
          startIndex: 0,
          endIndex: chapters.length - 1,
          chapterCount: chapters.length
        });
      }
    }

    return {
      title,
      author,
      coverUrl,
      description,
      sourceUrl: pageUrl,
      volumes,
      chapters
    };
  }

  function parseChapterContent(htmlText, chapterUrl) {
    if (CLOUDFLARE_MARKERS.some((m) => htmlText.includes(m))) {
      throw new Error('Blocked by Cloudflare challenge. Refresh the page and try again.');
    }

    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlText, 'text/html');

    const title =
      doc.querySelector('.chapter-name')?.textContent?.trim() ||
      doc.querySelector('.chapter-title')?.textContent?.trim() ||
      doc.querySelector('h2')?.textContent?.trim() ||
      doc.querySelector('h1')?.textContent?.trim() ||
      doc.title.split('-')[0].trim() ||
      'Untitled Chapter';

    const volumeTitle =
      doc.querySelector('.series-name')?.textContent?.trim() ||
      doc.querySelector('.title-top a')?.textContent?.trim() ||
      '';

    const contentArea = doc.querySelector('#chapter-content, .long-text');
    if (!contentArea) {
      throw new Error('Chapter content container not found (#chapter-content or .long-text).');
    }

    // Decrypt obfuscated chapters if present
    decryptContent(contentArea);

    // Strip non-content elements first
    contentArea
      .querySelectorAll('script, style, iframe, ins, .ads, .note-icon, noscript')
      .forEach((el) => el.remove());

    // Normalize lazy-loaded images
    const images = [];
    contentArea.querySelectorAll('img').forEach((img) => {
      const srcAttr = img.getAttribute('src');
      const lazySrc =
        img.getAttribute('data-src') ||
        img.getAttribute('data-original') ||
        img.getAttribute('data-lazy-src');
      const preferredRaw =
        srcAttr && !srcAttr.trim().startsWith('data:') ? srcAttr : lazySrc || srcAttr;
      const resolved = resolveUrl(preferredRaw, chapterUrl);

      if (resolved) {
        img.setAttribute('src', resolved);
        img.removeAttribute('data-src');
        img.removeAttribute('data-original');
        img.removeAttribute('data-lazy-src');
        img.removeAttribute('loading');
        images.push({ index: images.length, originalSrc: resolved });
      } else if (!srcAttr || srcAttr.trim().startsWith('data:')) {
        img.remove();
      }
    });

    // Extract paragraphs
    const paragraphs = [];
    contentArea.querySelectorAll('p').forEach((elem) => {
      const text = elem.textContent.trim();
      if (text) paragraphs.push(text);
    });

    if (paragraphs.length === 0) {
      const rawText = contentArea.textContent.trim();
      if (rawText) {
        paragraphs.push(
          ...rawText
            .split('\n')
            .map((p) => p.trim())
            .filter(Boolean)
        );
      }
    }

    // Text and illustrations in reading order, for the EPUB and HTML exports
    let blocks = [];
    contentArea.querySelectorAll('p, img').forEach((elem) => {
      if (elem.tagName === 'IMG') {
        blocks.push({ image: elem.getAttribute('src') });
      } else if (elem.textContent.trim()) {
        blocks.push({ text: elem.textContent.trim() });
      }
    });
    if (!blocks.some((block) => block.text)) {
      blocks = [...paragraphs.map((text) => ({ text })), ...blocks];
    }

    return {
      title,
      volumeTitle,
      paragraphs,
      blocks,
      htmlContent: contentArea.innerHTML?.trim() || '',
      images
    };
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // --- Web UI on GitHub Pages: download without a server ---

  const IS_WEB_UI = window.location.hostname === 'kraigurinrin.github.io';
  const MIRRORS = ['docln.net', 'docln.sbs', 'ln.hako.vn'];
  // Chapters already loaded by this page, so a retry only fetches what is missing
  const chapterCache = new Map();

  function sendToWorker(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, (res) => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else if (!res?.success) reject(new Error(res?.error || 'The extension did not respond.'));
        else resolve(res.data);
      });
    });
  }

  /** Fetches a DocLN page: directly on DocLN itself, through the extension on the Web UI. */
  async function fetchPageText(url) {
    if (IS_WEB_UI) return sendToWorker({ action: 'fetchForPage', url });
    const res = await fetch(url, { credentials: 'include' });
    return { status: res.status, retryAfter: res.headers.get('retry-after'), finalUrl: res.url, text: await res.text() };
  }

  async function inspectNovelUrl(rawUrl, mirror = 'auto') {
    const url = new URL(rawUrl);
    if (!MIRRORS.includes(url.hostname)) {
      throw new Error(`Not a DocLN link. Supported sites: ${MIRRORS.join(', ')}.`);
    }
    url.protocol = 'https:';
    url.hash = '';
    const chapterMatch = url.pathname.match(/^(\/truyen\/[^/]+)\/c\d+/i);
    if (chapterMatch) {
      url.pathname = chapterMatch[1];
      url.search = '';
    }

    let hosts = [url.hostname];
    if (mirror === 'auto') hosts = [...new Set([url.hostname, ...MIRRORS])];
    else if (mirror !== 'original') hosts = [mirror];

    let lastError;
    for (const host of hosts) {
      url.hostname = host;
      try {
        for (let attempt = 1; ; attempt++) {
          const page = await fetchPageText(url.href);
          if (page.status === 429 && attempt < 3) {
            await sleep(Math.min((Number(page.retryAfter) || 5) * 1000, 30000));
            continue;
          }
          if (CLOUDFLARE_MARKERS.some((m) => page.text.includes(m))) {
            throw new Error(`Cloudflare is checking your browser. Open ${host} in a tab, pass the check, then try again.`);
          }
          if (page.status !== 200) throw new Error(`${host} answered HTTP ${page.status}`);
          const doc = new DOMParser().parseFromString(page.text, 'text/html');
          const novel = extractNovelMetadata(doc, url.href);
          if (novel.chapters.length === 0) throw new Error('No chapters found at this link.');
          return { ...novel, host, normalizedFromChapter: Boolean(chapterMatch) };
        }
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError;
  }

  let downloadPort = null;

  /** Runs a download over its own connection; the extension asks for each chapter through it. */
  function startOverPort(payload, onProgress) {
    downloadPort?.disconnect();
    const port = chrome.runtime.connect({ name: 'download' });
    downloadPort = port;
    port.onMessage.addListener(async (message) => {
      if (message.action === 'downloadProgress') {
        onProgress(message.data);
      } else if (message.action === 'startRefused') {
        onProgress({ status: 'error', chapterTitle: 'Another download is already running in the extension.' });
      } else if (message.action === 'fetchAndParseChapter') {
        const response = await loadChapter(message.url);
        if (downloadPort === port) port.postMessage({ id: message.id, response });
      }
    });
    port.onDisconnect.addListener(() => {
      if (downloadPort !== port) return;
      downloadPort = null;
      onProgress({ status: 'error', chapterTitle: 'The extension stopped. Select Retry to continue.' });
    });
    port.postMessage({ ...payload, action: 'startDownload' });
  }

  async function loadChapter(url) {
    const cached = chapterCache.get(url);
    if (cached) return { success: true, data: cached, fromCache: true };
    try {
      const data = await fetchChapterWithRetry(url);
      if (IS_WEB_UI) chapterCache.set(url, data);
      return { success: true, data };
    } catch (err) {
      console.error('[DocLN Downloader] Failed to fetch chapter:', err);
      return { success: false, error: err.message };
    }
  }

  function connectWebUi() {
    const post = (message) =>
      window.postMessage({ source: 'docln-extension', ...message }, window.location.origin);
    const announce = () => post({ type: 'ready', version: chrome.runtime.getManifest().version });

    window.addEventListener('message', async (event) => {
      if (event.source !== window || event.data?.source !== 'docln-page') return;
      const { id, type, payload } = event.data;
      if (type === 'hello') {
        announce();
        return;
      }
      try {
        let data = null;
        if (type === 'inspect') {
          data = await inspectNovelUrl(payload.url, payload.mirror);
        } else if (type === 'start') {
          startOverPort({ ...payload, saveAs: false }, (data) => post({ type: 'progress', data }));
        } else if (type === 'cancel') {
          await sendToWorker({ action: 'cancelDownload' });
        } else {
          throw new Error(`Unknown request: ${type}`);
        }
        post({ type: 'reply', id, data });
      } catch (err) {
        post({ type: 'reply', id, error: err.message });
      }
    });
    announce();
  }

  if (IS_WEB_UI) connectWebUi();

  async function fetchChapterWithRetry(url, maxRetries = 4) {
    let lastError = null;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const res = await fetchPageText(url);
        if (res.status === 429) {
          const retryAfterSec = Number(res.retryAfter);
          const waitMs =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0
              ? Math.min(retryAfterSec * 1000, 30000)
              : attempt * 3500 + Math.floor(Math.random() * 1000);
          if (attempt < maxRetries) {
            await sleep(waitMs);
            continue;
          }
          throw new Error('HTTP 429 (Rate Limited)');
        }
        if (res.status < 200 || res.status >= 300) {
          throw new Error(`HTTP ${res.status}`);
        }
        return parseChapterContent(res.text, url);
      } catch (err) {
        lastError = err;
        if (err.message.includes('Cloudflare') || attempt >= maxRetries) {
          throw err;
        }
        await sleep(attempt * 1200);
      }
    }
    throw lastError || new Error('Failed to fetch chapter');
  }

  // --- 2. Extension Message Listener ---

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'getNovelMetadata') {
      try {
        sendResponse(extractNovelMetadata());
      } catch (err) {
        console.error('[DocLN Downloader] Error parsing page:', err);
        sendResponse(null);
      }
      return false;
    }

    if (message.action === 'fetchAndParseChapter') {
      loadChapter(message.url).then(sendResponse);
      return true;
    }

    return false;
  });

  // --- 3. Floating Download Button & On-Page Modal UI ---

  function injectFloatingButton() {
    // Only show on novel TOC pages (/truyen/<slug>), not on chapter reading pages (/truyen/<slug>/c123-...)
    const isNovelPage = /^\/truyen\/[^/]+\/?$/.test(window.location.pathname);
    if (!isNovelPage) return;
    if (document.getElementById('docln-download-float')) return;

    const floatBtn = document.createElement('button');
    floatBtn.id = 'docln-download-float';
    floatBtn.type = 'button';
    floatBtn.textContent = 'Download novel';
    floatBtn.title = 'Download this novel for offline reading';
    document.body.appendChild(floatBtn);

    const modalContainer = document.createElement('div');
    modalContainer.innerHTML = `
      <div id="docln-download-modal-overlay" class="docln-modal-hidden">
        <div id="docln-download-modal" role="dialog" aria-modal="true" aria-labelledby="docln-modal-title">
          <div class="docln-modal-header">
            <h3>DocLN Downloader</h3>
            <button id="docln-modal-close" type="button" aria-label="Close"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg></button>
          </div>
          <div class="docln-modal-body">
            <div class="docln-meta-preview">
              <h4 id="docln-modal-title">...</h4>
              <p id="docln-modal-author">...</p>
            </div>

            <div id="docln-modal-form">
              <div class="docln-form-group">
                <label for="docln-modal-format">Format</label>
                <select id="docln-modal-format">
                  <option value="epub">EPUB (e-readers &amp; mobile)</option>
                  <option value="html">HTML (self-contained offline reader)</option>
                  <option value="txt">TXT (plain text)</option>
                  <option value="md">Markdown (.md)</option>
                </select>
              </div>

              <div class="docln-form-group">
                <span class="docln-group-title">Chapters</span>
                <div class="docln-radio-group">
                  <label><input type="radio" name="modal-range" value="all" checked> All</label>
                  <label><input type="radio" name="modal-range" value="volume"> Volume</label>
                  <label><input type="radio" name="modal-range" value="custom"> Custom</label>
                </div>
                <select id="docln-modal-volume-select" class="docln-modal-hidden"></select>
                <div id="docln-modal-range-inputs" class="docln-modal-hidden">
                  <input type="number" id="docln-modal-start" placeholder="Start" min="1">
                  <span>to</span>
                  <input type="number" id="docln-modal-end" placeholder="End" min="1">
                </div>
              </div>

              <div class="docln-form-group">
                <label for="docln-modal-delay">Delay between requests: <span id="docln-modal-delay-val">1s</span></label>
                <input type="range" id="docln-modal-delay" min="0" max="10" step="1" value="1">
              </div>

              <button id="docln-modal-submit" class="docln-btn docln-btn-primary" type="button">Start download</button>
            </div>

            <div id="docln-modal-progress" class="docln-modal-hidden">
              <div class="docln-progress-info">
                <span id="docln-modal-prog-title">Preparing...</span>
                <span id="docln-modal-prog-ratio">0/0</span>
              </div>
              <div class="docln-progress-bar-bg">
                <div id="docln-modal-prog-fill" style="width: 0%"></div>
              </div>
              <p id="docln-modal-prog-wait" class="docln-prog-warning"></p>
              <button id="docln-modal-cancel" class="docln-btn docln-btn-secondary" type="button">Cancel</button>
            </div>

            <div id="docln-modal-banner" class="docln-banner docln-modal-hidden"></div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(modalContainer);

    const overlay = document.getElementById('docln-download-modal-overlay');
    const closeBtn = document.getElementById('docln-modal-close');
    const modalTitle = document.getElementById('docln-modal-title');
    const modalAuthor = document.getElementById('docln-modal-author');
    const modalForm = document.getElementById('docln-modal-form');
    const formatSelect = document.getElementById('docln-modal-format');
    const delaySlider = document.getElementById('docln-modal-delay');
    const delayVal = document.getElementById('docln-modal-delay-val');
    const rangeRadios = document.getElementsByName('modal-range');
    const volumeSelect = document.getElementById('docln-modal-volume-select');
    const rangeInputs = document.getElementById('docln-modal-range-inputs');
    const startInput = document.getElementById('docln-modal-start');
    const endInput = document.getElementById('docln-modal-end');
    const progressDiv = document.getElementById('docln-modal-progress');
    const progTitle = document.getElementById('docln-modal-prog-title');
    const progRatio = document.getElementById('docln-modal-prog-ratio');
    const progFill = document.getElementById('docln-modal-prog-fill');
    const progWait = document.getElementById('docln-modal-prog-wait');
    const submitBtn = document.getElementById('docln-modal-submit');
    const cancelBtn = document.getElementById('docln-modal-cancel');
    const banner = document.getElementById('docln-modal-banner');

    let currentMeta = null;

    function showBanner(text, type = 'info') {
      banner.textContent = text;
      banner.className = `docln-banner docln-banner-${type}`;
    }

    function hideBanner() {
      banner.className = 'docln-banner docln-modal-hidden';
      banner.textContent = '';
    }

    function showFormView() {
      modalForm.classList.remove('docln-modal-hidden');
      progressDiv.classList.add('docln-modal-hidden');
    }

    function showProgressView() {
      modalForm.classList.add('docln-modal-hidden');
      progressDiv.classList.remove('docln-modal-hidden');
    }

    // Load saved user preferences
    chrome.storage?.local?.get(['format', 'delaySec'], (prefs) => {
      if (prefs?.format) formatSelect.value = prefs.format;
      if (typeof prefs?.delaySec === 'number') {
        delaySlider.value = String(prefs.delaySec);
        delayVal.textContent = `${prefs.delaySec}s`;
      }
    });

    floatBtn.addEventListener('click', () => {
      hideBanner();
      try {
        currentMeta = extractNovelMetadata();
        modalTitle.textContent = currentMeta.title;
        modalAuthor.textContent = `Author: ${currentMeta.author} • ${currentMeta.chapters.length} chapters`;

        startInput.value = '1';
        startInput.max = String(currentMeta.chapters.length);
        endInput.value = String(currentMeta.chapters.length);
        endInput.max = String(currentMeta.chapters.length);

        volumeSelect.innerHTML = '';
        currentMeta.volumes.forEach((vol, idx) => {
          const opt = document.createElement('option');
          opt.value = String(idx);
          opt.textContent = `${vol.title} (${vol.chapterCount} ch.)`;
          volumeSelect.appendChild(opt);
        });

        // Sync with active background download if one is running
        chrome.runtime.sendMessage({ action: 'getDownloadStatus' }, (status) => {
          if (status && status.isDownloading) {
            showProgressView();
            updateProgressUI(status);
          } else {
            showFormView();
          }
          overlay.classList.remove('docln-modal-hidden');
        });
      } catch (err) {
        showBanner('Could not parse novel info. Please reload the page.', 'error');
        overlay.classList.remove('docln-modal-hidden');
      }
    });

    const closeModal = () => {
      overlay.classList.add('docln-modal-hidden');
    };
    closeBtn.addEventListener('click', closeModal);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeModal();
    });

    rangeRadios.forEach((radio) => {
      radio.addEventListener('change', (e) => {
        const val = e.target.value;
        rangeInputs.classList.toggle('docln-modal-hidden', val !== 'custom');
        volumeSelect.classList.toggle('docln-modal-hidden', val !== 'volume');
      });
    });

    delaySlider.addEventListener('input', (e) => {
      delayVal.textContent = `${e.target.value}s`;
    });

    submitBtn.addEventListener('click', () => {
      hideBanner();
      if (!currentMeta || currentMeta.chapters.length === 0) {
        showBanner('No chapters found on this page.', 'error');
        return;
      }

      const format = formatSelect.value;
      const scope = Array.from(rangeRadios).find((r) => r.checked)?.value || 'all';
      let startIndex = 0;
      let endIndex = currentMeta.chapters.length - 1;

      if (scope === 'volume') {
        const vol = currentMeta.volumes[parseInt(volumeSelect.value, 10)];
        if (vol) {
          startIndex = vol.startIndex;
          endIndex = vol.endIndex;
        }
      } else if (scope === 'custom') {
        const s = parseInt(startInput.value, 10) || 1;
        const e = parseInt(endInput.value, 10) || currentMeta.chapters.length;
        startIndex = Math.max(0, s - 1);
        endIndex = Math.min(currentMeta.chapters.length - 1, e - 1);
        if (startIndex > endIndex) {
          showBanner('Start chapter cannot be greater than end chapter.', 'error');
          return;
        }
      }

      const delaySec = parseInt(delaySlider.value, 10) || 0;
      chrome.storage?.local?.set({ format, delaySec });

      showProgressView();
      progTitle.textContent = 'Starting download...';
      progRatio.textContent = `0/${endIndex - startIndex + 1}`;
      progFill.style.width = '0%';
      progWait.textContent = '';

      startOverPort(
        { novelMetadata: currentMeta, format, startIndex, endIndex, delay: delaySec * 1000, saveAs: true },
        updateProgressUI
      );
    });

    cancelBtn.addEventListener('click', () => {
      chrome.runtime.sendMessage({ action: 'cancelDownload' }, () => {
        showFormView();
        showBanner('Download cancelled.', 'info');
      });
    });

    function updateProgressUI(data) {
      const { current, total, chapterTitle, status, delayRemaining } = data;
      progTitle.textContent = chapterTitle || 'Downloading...';
      progRatio.textContent = `${current}/${total}`;
      progFill.style.width = `${total > 0 ? Math.round((current / total) * 100) : 0}%`;

      if (status === 'waiting' && delayRemaining > 0) {
        progWait.textContent = `Waiting ${Math.ceil(delayRemaining / 1000)}s before next request...`;
      } else {
        progWait.textContent = '';
      }

      if (status === 'completed') {
        showFormView();
        showBanner(chapterTitle || 'Download complete!', 'success');
      } else if (status === 'error') {
        showFormView();
        showBanner(chapterTitle || 'An error occurred during download.', 'error');
      } else if (status === 'cancelled') {
        showFormView();
        showBanner('Download cancelled.', 'info');
      }
    }

    chrome.runtime.onMessage.addListener((message) => {
      if (message.action === 'downloadProgress' && !overlay.classList.contains('docln-modal-hidden')) {
        updateProgressUI(message.data);
      }
    });
  }

  injectFloatingButton();
  window.addEventListener('popstate', injectFloatingButton);
})();
