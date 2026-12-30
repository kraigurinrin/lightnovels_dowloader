// Background Service Worker for DocLN Downloader (Manifest V3)
importScripts('../lib/jszip.min.js');
importScripts('../lib/turndown.js');

let downloadState = {
  isDownloading: false,
  tabId: null,
  status: 'idle',
  current: 0,
  total: 0,
  chapterTitle: '',
  delayRemaining: 0,
  cancelRequested: false
};

let keepAliveTimer = null;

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
      stopKeepAlive();
      broadcastProgress({ status: 'cancelled', chapterTitle: 'Download cancelled.' });
    }
    sendResponse({ success: true });
    return false;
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
    startDownloadProcess({ ...message, tabId: originTabId });
    sendResponse({ success: true });
    return false;
  }

  return false;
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

  // Notify the originating novel tab (not whichever tab happens to be active!)
  if (downloadState.tabId) {
    chrome.tabs
      .sendMessage(downloadState.tabId, { action: 'downloadProgress', data: downloadState })
      .catch(() => {});
  }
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
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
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
async function startDownloadProcess(config) {
  const { novelMetadata, format, startIndex, endIndex, delay = 1000 } = config;
  const list = novelMetadata.chapters.slice(startIndex, endIndex + 1);

  let tabId = config.tabId;
  if (!tabId) {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = tabs?.[0]?.id || null;
  }

  downloadState = {
    isDownloading: true,
    tabId,
    status: 'starting',
    current: 0,
    total: list.length,
    chapterTitle: 'Connecting...',
    delayRemaining: 0,
    cancelRequested: false
  };

  if (!tabId) {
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

  try {
    for (let i = 0; i < list.length; i++) {
      if (downloadState.cancelRequested) {
        return;
      }

      const chap = list[i];

      // Optional delay between requests (skipped for the first chapter and when delay === 0)
      if (i > 0 && delay > 0) {
        const jitter = delay >= 2000 ? Math.floor(Math.random() * 1000 - 500) : 0;
        let remaining = Math.max(250, delay + jitter);
        while (remaining > 0) {
          if (downloadState.cancelRequested) return;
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

      if (downloadState.cancelRequested) return;

      broadcastProgress({
        status: 'downloading',
        chapterTitle: `Downloading: ${chap.title}`,
        current: i + 1,
        delayRemaining: 0
      });

      const result = await sendTabMessage(tabId, {
        action: 'fetchAndParseChapter',
        url: chap.url
      });

      if (result && result.success) {
        downloadedChapters.push({
          title: chap.title,
          volumeTitle: chap.volumeTitle || 'Mục lục',
          volumeIndex: chap.volumeIndex ?? 0,
          paragraphs: result.data.paragraphs,
          htmlContent: result.data.htmlContent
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

    if (downloadState.cancelRequested) return;

    // Fetch cover image via the originating tab for offline embedding (EPUB & HTML)
    let coverAsset = null;
    if ((format === 'epub' || format === 'html') && novelMetadata.coverUrl) {
      broadcastProgress({ status: 'compiling', chapterTitle: 'Downloading cover image...' });
      const coverRes = await sendTabMessage(tabId, {
        action: 'fetchImageAsset',
        url: novelMetadata.coverUrl
      });
      if (coverRes && coverRes.success && coverRes.data?.base64) {
        coverAsset = coverRes.data;
      }
    }

    broadcastProgress({ status: 'compiling', chapterTitle: `Generating ${format.toUpperCase()} file...` });
    await compileAndDownload(novelMetadata, downloadedChapters, format, coverAsset);

    const okCount = downloadedChapters.length - failedCount;
    const summary =
      failedCount > 0
        ? `Done! ${okCount}/${downloadedChapters.length} chapters saved (${failedCount} failed).`
        : `Download complete! (${okCount} chapters)`;

    broadcastProgress({ status: 'completed', chapterTitle: summary });
  } catch (err) {
    console.error('[Background Export Error]', err);
    broadcastProgress({ status: 'error', chapterTitle: `Export error: ${err.message}` });
  } finally {
    downloadState.isDownloading = false;
    stopKeepAlive();
  }
}

async function compileAndDownload(novelMetadata, chapters, format, coverAsset = null) {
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

    const url = 'data:text/plain;charset=utf-8;base64,' + stringToBase64(txt);
    await chrome.downloads.download({
      url,
      filename: `${safeTitle}.txt`,
      saveAs: true
    });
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

    const url = 'data:text/markdown;charset=utf-8;base64,' + stringToBase64(md);
    await chrome.downloads.download({
      url,
      filename: `${safeTitle}.md`,
      saveAs: true
    });
    return;
  }

  if (format === 'html') {
    const volumeGroups = [];
    const groupMap = new Map();
    chapters.forEach((c, idx) => {
      const volTitle = c.volumeTitle || 'Mục lục';
      const key = `${c.volumeIndex ?? 0}::${volTitle}`;
      if (!groupMap.has(key)) {
        const g = { title: volTitle, items: [] };
        groupMap.set(key, g);
        volumeGroups.push(g);
      }
      groupMap.get(key).items.push({ chap: c, idx });
    });

    const tocHtml = volumeGroups
      .map(
        (g) => `
      <details open style="margin-bottom:8px;">
        <summary style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--accent);padding:6px 8px;cursor:pointer;">${escapeXml(g.title)} (${g.items.length})</summary>
        ${g.items
          .map(
            ({ chap, idx }) =>
              `<a href="#chapter-${idx + 1}" class="toc-link" data-chapter="chapter-${idx + 1}">${escapeXml(chap.title)}</a>`
          )
          .join('')}
      </details>`
      )
      .join('');

    const sectionsHtml = chapters
      .map(
        (c, idx) => `
      <section id="chapter-${idx + 1}" class="card chapter-section">
        <div class="chapter-meta"><span class="badge">${escapeXml(c.volumeTitle)}</span><span>#${idx + 1}/${chapters.length}</span></div>
        <h2 class="chapter-heading">${escapeXml(c.title)}</h2>
        <hr class="divider" />
        <div class="chapter-body">
          ${c.paragraphs.map((p) => `<p>${escapeXml(p)}</p>`).join('\n')}
        </div>
      </section>`
      )
      .join('\n');

    const coverSrc = coverAsset
      ? `data:${coverAsset.mime};base64,${coverAsset.base64}`
      : novelMetadata.coverUrl || '';

    const html = `<!DOCTYPE html>
<html lang="vi" data-theme="dark">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeXml(novelMetadata.title)} - Light Novel Offline</title>
  <style>
    :root, [data-theme="dark"] { --bg:#0f172a; --panel:#162033; --card:#1e293b; --border:rgba(255,255,255,0.1); --text:#f1f5f9; --muted:#94a3b8; --primary:#38bdf8; --accent:#ec4899; }
    [data-theme="light"] { --bg:#f8fafc; --panel:#ffffff; --card:#ffffff; --border:rgba(15,23,42,0.1); --text:#1e293b; --muted:#64748b; --primary:#0284c7; --accent:#db2777; }
    [data-theme="sepia"] { --bg:#f4ecd8; --panel:#efe3c6; --card:#fbf6e9; --border:rgba(91,70,54,0.18); --text:#3d2f22; --muted:#786049; --primary:#9a5b25; --accent:#b45309; }
    * { box-sizing:border-box; margin:0; padding:0; }
    body { background:var(--bg); color:var(--text); font-family:Georgia,serif; font-size:var(--fs,1.12rem); line-height:1.8; display:flex; height:100vh; overflow:hidden; }
    .sidebar { width:300px; background:var(--panel); border-right:1px solid var(--border); display:flex; flex-direction:column; flex-shrink:0; z-index:20; transition:transform 0.25s; }
    .toc { overflow-y:auto; flex-grow:1; padding:8px; }
    .toc-link { display:block; padding:7px 10px; border-radius:6px; color:var(--text); text-decoration:none; font-family:system-ui,sans-serif; font-size:13px; }
    .toc-link:hover { background:var(--border); }
    .toc-link.active { background:var(--primary); color:#fff; }
    main { flex-grow:1; overflow-y:auto; padding:2rem; scroll-behavior:smooth; }
    .container { max-width:800px; margin:0 auto; padding-bottom:4rem; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:2.2rem; margin-bottom:2.5rem; }
    .chapter-meta { display:flex; justify-content:space-between; font-family:system-ui,sans-serif; font-size:12px; color:var(--muted); margin-bottom:8px; }
    .badge { color:var(--accent); font-weight:700; text-transform:uppercase; }
    .chapter-heading { font-family:system-ui,sans-serif; font-size:1.6rem; margin-bottom:1rem; }
    .divider { border:0; height:1px; background:linear-gradient(to right,var(--primary),transparent); margin-bottom:1.5rem; }
    .chapter-body p { margin-bottom:1.2rem; text-align:justify; }
    .controls { display:flex; gap:6px; padding:10px 14px; border-bottom:1px solid var(--border); flex-wrap:wrap; }
    .controls button, .mobile-bar button { background:transparent; color:var(--text); border:1px solid var(--border); border-radius:6px; padding:4px 8px; cursor:pointer; font-family:system-ui,sans-serif; font-size:12px; }
    .mobile-bar { display:none; padding:10px 14px; background:var(--panel); border-bottom:1px solid var(--border); align-items:center; justify-content:space-between; font-family:system-ui,sans-serif; }
    @media (max-width:800px) {
      body { flex-direction:column; }
      .mobile-bar { display:flex; }
      .sidebar { position:fixed; top:0; left:0; bottom:0; width:82vw; max-width:300px; transform:translateX(-100%); }
      .sidebar.open { transform:translateX(0); }
      main { padding:1rem; }
      .card { padding:1.3rem; }
    }
  </style>
</head>
<body>
  <div class="mobile-bar">
    <button id="menuBtn" type="button">☰ Mục lục</button>
    <strong>${escapeXml(novelMetadata.title)}</strong>
  </div>
  <aside id="sidebar" class="sidebar">
    <div style="padding:16px;border-bottom:1px solid var(--border);font-family:system-ui,sans-serif;">
      <h3 style="font-size:15px;">${escapeXml(novelMetadata.title)}</h3>
      <p style="font-size:12px;color:var(--muted);margin-top:4px;">Tác giả: ${escapeXml(novelMetadata.author || 'Chưa rõ')}</p>
    </div>
    <div class="controls">
      <button data-t="dark" type="button">Dark</button>
      <button data-t="sepia" type="button">Sepia</button>
      <button data-t="light" type="button">Light</button>
      <button id="fDec" type="button">A-</button>
      <button id="fInc" type="button">A+</button>
    </div>
    <nav class="toc">${tocHtml}</nav>
  </aside>
  <main id="main">
    <div class="container">
      <div style="text-align:center;margin-bottom:3rem;">
        ${coverSrc ? `<img src="${escapeXml(coverSrc)}" alt="Bìa truyện" style="max-width:220px;border-radius:10px;margin-bottom:1rem;" />` : ''}
        <h1 style="font-family:system-ui,sans-serif;font-size:2rem;">${escapeXml(novelMetadata.title)}</h1>
        <p style="color:var(--muted);font-family:system-ui,sans-serif;">Tác giả: ${escapeXml(novelMetadata.author || 'Chưa rõ')}</p>
        ${novelMetadata.description ? `<div class="card" style="text-align:left;margin-top:1.5rem;"><h3 style="font-family:system-ui,sans-serif;color:var(--primary);margin-bottom:0.75rem;">Tóm tắt</h3><p>${escapeXml(novelMetadata.description).replace(/\r?\n/g, '<br>')}</p></div>` : ''}
      </div>
      ${sectionsHtml}
    </div>
  </main>
  <script>
    (function(){
      var root=document.documentElement, sb=document.getElementById('sidebar'), fs=1.12;
      document.querySelectorAll('[data-t]').forEach(function(b){ b.onclick=function(){ root.setAttribute('data-theme',b.dataset.t); }; });
      document.getElementById('fDec').onclick=function(){ fs=Math.max(0.85,fs-0.1); root.style.setProperty('--fs',fs+'rem'); };
      document.getElementById('fInc').onclick=function(){ fs=Math.min(1.75,fs+0.1); root.style.setProperty('--fs',fs+'rem'); };
      document.getElementById('menuBtn').onclick=function(){ sb.classList.toggle('open'); };
      var links=Array.from(document.querySelectorAll('.toc-link'));
      links.forEach(function(a){ a.onclick=function(){ sb.classList.remove('open'); }; });
      var map=new Map(links.map(function(a){ return [a.dataset.chapter,a]; }));
      var active='';
      if('IntersectionObserver' in window){
        var obs=new IntersectionObserver(function(entries){
          var vis=entries.filter(function(e){return e.isIntersecting;}).sort(function(a,b){return a.boundingClientRect.top-b.boundingClientRect.top;});
          if(vis.length){
            var id=vis[0].target.id;
            if(id!==active){
              if(map.get(active)) map.get(active).classList.remove('active');
              active=id;
              if(map.get(id)){ map.get(id).classList.add('active'); map.get(id).scrollIntoView({block:'nearest'}); }
            }
          }
        },{root:document.getElementById('main'),rootMargin:'-10% 0px -75% 0px'});
        document.querySelectorAll('.chapter-section').forEach(function(s){obs.observe(s);});
      }
    })();
  </script>
</body>
</html>`;

    const url = 'data:text/html;charset=utf-8;base64,' + stringToBase64(html);
    await chrome.downloads.download({
      url,
      filename: `${safeTitle}.html`,
      saveAs: true
    });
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
    ${c.paragraphs.map((p) => `<p>${escapeXml(p)}</p>`).join('\n    ')}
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
    const url = 'data:application/epub+zip;base64,' + content;
    await chrome.downloads.download({
      url,
      filename: `${safeTitle}.epub`,
      saveAs: true
    });
  }
}
