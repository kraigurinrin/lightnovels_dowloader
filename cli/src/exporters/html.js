import fs from 'fs';
import path from 'path';
import * as cheerio from 'cheerio';
import { sanitizeFilename, escapeHtml } from '../utils.js';

/**
 * Converts a locally cached image file into an inline base64 data URI.
 * @param {string} url
 * @param {Map<string, { localPath: string, ext: string, mime: string }>} assetMap
 * @returns {string}
 */
function toInlineOrRemoteSrc(url, assetMap) {
  if (!url) return '';
  const asset = assetMap?.get(url);
  if (asset && fs.existsSync(asset.localPath)) {
    try {
      const b64 = fs.readFileSync(asset.localPath).toString('base64');
      return `data:${asset.mime};base64,${b64}`;
    } catch {
      return url;
    }
  }
  return url;
}

/**
 * Embeds cached images inside chapter HTML as base64 data URIs for true offline reading.
 * @param {string} html
 * @param {Map} assetMap
 * @returns {string}
 */
function embedImagesInHtml(html, assetMap) {
  if (!html) return '';
  const $ = cheerio.load(html, null, false);
  $('img').each((_, elem) => {
    const $img = $(elem);
    const src = $img.attr('src');
    if (src && assetMap?.has(src)) {
      $img.attr('src', toInlineOrRemoteSrc(src, assetMap));
    }
    $img.attr('loading', 'lazy');
  });
  return $.html();
}

/**
 * Exports novel data to a self-contained offline HTML reader with volume-grouped TOC,
 * mobile drawer, theme/font controls, reading bookmark, and IntersectionObserver scroll sync.
 * @param {object} novelMetadata
 * @param {Array<object>} chapters
 * @param {string} outputPath
 * @param {object} [options]
 * @returns {string} Output file path
 */
export function exportToHtml(novelMetadata, chapters, outputPath, options = {}) {
  const { assetMap = new Map(), fileBasename } = options;
  const safeTitle = fileBasename || sanitizeFilename(novelMetadata.title);
  const fileFullPath = path.join(outputPath, `${safeTitle}.html`);

  // Group chapters by volume for cleaner TOC navigation
  const volumeGroups = [];
  const groupIndex = new Map();
  chapters.forEach((chap, idx) => {
    const volTitle = chap.volumeTitle || 'Mục lục';
    const key = `${chap.volumeIndex ?? 0}::${volTitle}`;
    if (!groupIndex.has(key)) {
      const group = { title: volTitle, items: [] };
      groupIndex.set(key, group);
      volumeGroups.push(group);
    }
    groupIndex.get(key).items.push({ chap, idx });
  });

  const tocGroupsHtml = volumeGroups
    .map(
      (group) => `
      <details class="toc-group" open>
        <summary class="toc-group-title">${escapeHtml(group.title)} <span class="toc-count">(${group.items.length})</span></summary>
        <div class="toc-group-links">
          ${group.items
            .map(
              ({ chap, idx }) => `
            <a href="#chapter-${idx + 1}" class="toc-link" data-chapter="chapter-${idx + 1}">
              <span class="toc-title">${escapeHtml(chap.title)}</span>
            </a>`
            )
            .join('')}
        </div>
      </details>`
    )
    .join('');

  const chapterSections = chapters
    .map((chap, idx) => {
      const sectionId = `chapter-${idx + 1}`;
      let bodyHtml = '';
      if (chap.htmlContent) {
        bodyHtml = embedImagesInHtml(chap.htmlContent, assetMap);
      } else if (Array.isArray(chap.paragraphs)) {
        bodyHtml = chap.paragraphs.map(p => `<p>${escapeHtml(p)}</p>`).join('\n');
      }

      return `
      <section id="${sectionId}" class="chapter-section card">
        <div class="chapter-meta">
          <span class="badge">${escapeHtml(chap.volumeTitle || 'Mục lục')}</span>
          <span class="chapter-index">#${idx + 1} / ${chapters.length}</span>
        </div>
        <h2 class="chapter-heading">${escapeHtml(chap.title)}</h2>
        <hr class="divider" />
        <div class="chapter-body">
          ${bodyHtml}
        </div>
      </section>`;
    })
    .join('\n');

  const coverSrc = novelMetadata.coverUrl ? toInlineOrRemoteSrc(novelMetadata.coverUrl, assetMap) : '';
  const storageKey = `docln_reader_${safeTitle.slice(0, 48)}`;

  const htmlContent = `<!DOCTYPE html>
<html lang="vi" data-theme="dark">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(novelMetadata.title)} - Light Novel Offline</title>
  <style>
    :root, [data-theme="dark"] {
      --bg-color: #0f172a;
      --panel-bg: #162033;
      --border-color: rgba(255, 255, 255, 0.1);
      --text-main: #f1f5f9;
      --text-muted: #94a3b8;
      --primary: #38bdf8;
      --accent: #ec4899;
      --card-bg: #1e293b;
    }

    [data-theme="light"] {
      --bg-color: #f8fafc;
      --panel-bg: #ffffff;
      --border-color: rgba(15, 23, 42, 0.1);
      --text-main: #1e293b;
      --text-muted: #64748b;
      --primary: #0284c7;
      --accent: #db2777;
      --card-bg: #ffffff;
    }

    [data-theme="sepia"] {
      --bg-color: #f4ecd8;
      --panel-bg: #efe3c6;
      --border-color: rgba(91, 70, 54, 0.18);
      --text-main: #3d2f22;
      --text-muted: #786049;
      --primary: #9a5b25;
      --accent: #b45309;
      --card-bg: #fbf6e9;
    }

    :root {
      --font-heading: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      --font-body: Georgia, "Palatino Linotype", "Book Antiqua", "Times New Roman", serif;
      --reader-font-size: 1.15rem;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      background-color: var(--bg-color);
      color: var(--text-main);
      font-family: var(--font-body);
      font-size: var(--reader-font-size);
      line-height: 1.8;
      display: flex;
      height: 100vh;
      overflow: hidden;
      transition: background-color 0.2s ease, color 0.2s ease;
    }

    ::-webkit-scrollbar { width: 8px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: var(--border-color); border-radius: 4px; }

    .sidebar {
      width: 320px;
      background-color: var(--panel-bg);
      border-right: 1px solid var(--border-color);
      display: flex;
      flex-direction: column;
      height: 100%;
      flex-shrink: 0;
      z-index: 30;
      transition: transform 0.25s ease;
    }

    .sidebar-backdrop {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.55);
      z-index: 25;
    }

    .mobile-topbar {
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 0.7rem 1rem;
      background-color: var(--panel-bg);
      border-bottom: 1px solid var(--border-color);
      flex-shrink: 0;
      z-index: 20;
    }

    .mobile-topbar-title {
      font-family: var(--font-heading);
      font-weight: 700;
      font-size: 0.95rem;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .icon-btn {
      font-family: var(--font-heading);
      background: transparent;
      color: var(--text-main);
      border: 1px solid var(--border-color);
      border-radius: 8px;
      padding: 0.35rem 0.65rem;
      font-size: 0.85rem;
      cursor: pointer;
    }
    .icon-btn:hover { border-color: var(--primary); color: var(--primary); }

    .novel-header {
      padding: 1.25rem;
      border-bottom: 1px solid var(--border-color);
    }

    .novel-title {
      font-family: var(--font-heading);
      font-size: 1.15rem;
      font-weight: 700;
      line-height: 1.35;
      margin-bottom: 0.35rem;
    }

    .novel-author {
      font-family: var(--font-heading);
      font-size: 0.85rem;
      color: var(--text-muted);
    }

    .reader-controls {
      display: flex;
      flex-wrap: wrap;
      gap: 0.4rem;
      padding: 0.75rem 1rem;
      border-bottom: 1px solid var(--border-color);
      font-family: var(--font-heading);
    }

    .ctrl-btn {
      background: transparent;
      color: var(--text-main);
      border: 1px solid var(--border-color);
      border-radius: 6px;
      padding: 0.25rem 0.55rem;
      font-size: 0.78rem;
      cursor: pointer;
    }
    .ctrl-btn:hover, .ctrl-btn.active {
      background: var(--primary);
      border-color: var(--primary);
      color: #ffffff;
    }

    .toc-search {
      padding: 0.6rem 1rem;
      border-bottom: 1px solid var(--border-color);
    }

    .toc-search input {
      width: 100%;
      padding: 0.45rem 0.7rem;
      border-radius: 8px;
      border: 1px solid var(--border-color);
      background: var(--bg-color);
      color: var(--text-main);
      font-family: var(--font-heading);
      font-size: 0.85rem;
    }

    .toc {
      overflow-y: auto;
      flex-grow: 1;
      padding: 0.5rem;
    }

    .toc-group { margin-bottom: 0.5rem; }

    .toc-group-title {
      font-family: var(--font-heading);
      font-size: 0.78rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--accent);
      padding: 0.5rem 0.65rem;
      cursor: pointer;
      list-style: none;
    }
    .toc-group-title::-webkit-details-marker { display: none; }
    .toc-count { color: var(--text-muted); font-weight: 500; }

    .toc-link {
      display: block;
      padding: 0.5rem 0.75rem;
      border-radius: 6px;
      color: var(--text-main);
      text-decoration: none;
      font-family: var(--font-heading);
      font-size: 0.86rem;
      margin-bottom: 2px;
      transition: background-color 0.15s ease;
    }
    .toc-link:hover { background-color: var(--border-color); }
    .toc-link.active { background-color: var(--primary); color: #ffffff; }

    .main-content {
      flex-grow: 1;
      height: 100%;
      overflow-y: auto;
      scroll-behavior: smooth;
      padding: 2rem;
      display: flex;
      justify-content: center;
    }

    .container {
      max-width: 820px;
      width: 100%;
      padding-bottom: 5rem;
    }

    .intro-section {
      text-align: center;
      margin-bottom: 3rem;
      padding: 1.5rem;
    }

    .novel-cover {
      max-width: 240px;
      border-radius: 12px;
      box-shadow: 0 10px 25px rgba(0, 0, 0, 0.3);
      border: 1px solid var(--border-color);
      margin-bottom: 1.5rem;
    }

    .intro-title {
      font-family: var(--font-heading);
      font-size: 2.1rem;
      font-weight: 700;
      margin-bottom: 0.5rem;
      line-height: 1.25;
    }

    .intro-author {
      font-family: var(--font-heading);
      font-size: 1.05rem;
      color: var(--text-muted);
      margin-bottom: 0.5rem;
    }

    .intro-source {
      font-family: var(--font-heading);
      font-size: 0.85rem;
      color: var(--text-muted);
    }

    .summary-box {
      background-color: var(--card-bg);
      border: 1px solid var(--border-color);
      border-radius: 12px;
      padding: 1.75rem;
      text-align: left;
      margin-top: 1.75rem;
    }

    .summary-title {
      font-family: var(--font-heading);
      font-weight: 700;
      margin-bottom: 0.75rem;
      color: var(--primary);
    }

    .card {
      background-color: var(--card-bg);
      border: 1px solid var(--border-color);
      border-radius: 16px;
      padding: 2.5rem;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.08);
    }

    .chapter-section {
      margin-bottom: 3rem;
      scroll-margin-top: 1.5rem;
    }

    .chapter-meta {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.5rem;
      margin-bottom: 0.65rem;
    }

    .badge {
      display: inline-block;
      font-family: var(--font-heading);
      font-size: 0.75rem;
      font-weight: 600;
      background-color: var(--border-color);
      color: var(--accent);
      padding: 0.25rem 0.75rem;
      border-radius: 20px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }

    .chapter-index {
      font-family: var(--font-heading);
      font-size: 0.78rem;
      color: var(--text-muted);
    }

    .chapter-heading {
      font-family: var(--font-heading);
      font-size: 1.7rem;
      font-weight: 700;
      margin-bottom: 1.25rem;
      line-height: 1.3;
    }

    .divider {
      border: 0;
      height: 1px;
      background: linear-gradient(to right, var(--primary), transparent);
      margin-bottom: 1.75rem;
    }

    .chapter-body p {
      margin-bottom: 1.25rem;
      text-align: justify;
    }

    .chapter-body img {
      max-width: 100%;
      height: auto;
      display: block;
      margin: 1.75rem auto;
      border-radius: 8px;
    }

    @media (max-width: 820px) {
      body { flex-direction: column; }
      .mobile-topbar { display: flex; }
      .sidebar {
        position: fixed;
        top: 0;
        left: 0;
        bottom: 0;
        width: 84vw;
        max-width: 320px;
        transform: translateX(-100%);
      }
      .sidebar.open { transform: translateX(0); }
      .sidebar-backdrop.open { display: block; }
      .main-content { padding: 1rem; height: calc(100vh - 52px); }
      .card { padding: 1.4rem; }
      .intro-title { font-size: 1.6rem; }
      .chapter-heading { font-size: 1.35rem; }
    }
  </style>
</head>
<body>
  <header class="mobile-topbar">
    <button id="menuToggleBtn" class="icon-btn" type="button">☰ Mục lục</button>
    <div class="mobile-topbar-title">${escapeHtml(novelMetadata.title)}</div>
  </header>

  <div id="sidebarBackdrop" class="sidebar-backdrop"></div>

  <aside id="sidebar" class="sidebar">
    <div class="novel-header">
      <div class="novel-title">${escapeHtml(novelMetadata.title)}</div>
      <div class="novel-author">Tác giả: ${escapeHtml(novelMetadata.author || 'Chưa rõ')}</div>
    </div>

    <div class="reader-controls">
      <button class="ctrl-btn" data-theme-btn="dark" type="button">Dark</button>
      <button class="ctrl-btn" data-theme-btn="sepia" type="button">Sepia</button>
      <button class="ctrl-btn" data-theme-btn="light" type="button">Light</button>
      <button class="ctrl-btn" id="fontDecBtn" type="button">A-</button>
      <button class="ctrl-btn" id="fontIncBtn" type="button">A+</button>
    </div>

    <div class="toc-search">
      <input id="tocFilter" type="search" placeholder="Filter chapters..." aria-label="Filter chapters" />
    </div>

    <nav class="toc" id="tocNav">
      ${tocGroupsHtml}
    </nav>
  </aside>

  <main class="main-content" id="mainContent">
    <div class="container">
      <div class="intro-section">
        ${coverSrc ? `<img class="novel-cover" src="${escapeHtml(coverSrc)}" alt="Bìa truyện" />` : ''}
        <h1 class="intro-title">${escapeHtml(novelMetadata.title)}</h1>
        <div class="intro-author">Tác giả: ${escapeHtml(novelMetadata.author || 'Chưa rõ')}</div>
        <div class="intro-source">Nguồn: ${escapeHtml(novelMetadata.sourceUrl || 'docln.net')} • ${chapters.length} chương</div>
        ${
          novelMetadata.description
            ? `<div class="summary-box">
                <h3 class="summary-title">Tóm tắt</h3>
                <p>${escapeHtml(novelMetadata.description).replace(/\r?\n/g, '<br>')}</p>
              </div>`
            : ''
        }
      </div>

      ${chapterSections}
    </div>
  </main>

  <script>
    (function () {
      const STORAGE_KEY = ${JSON.stringify(storageKey)};
      const root = document.documentElement;
      const sidebar = document.getElementById('sidebar');
      const backdrop = document.getElementById('sidebarBackdrop');
      const menuBtn = document.getElementById('menuToggleBtn');
      const mainContent = document.getElementById('mainContent');
      const tocFilter = document.getElementById('tocFilter');
      const navLinks = Array.from(document.querySelectorAll('.toc-link'));
      const sections = Array.from(document.querySelectorAll('.chapter-section'));
      const linkById = new Map(navLinks.map(a => [a.dataset.chapter, a]));

      let prefs = { theme: 'dark', fontSize: 1.15, lastChapter: '' };
      try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
        prefs = Object.assign(prefs, saved);
      } catch (e) {}

      function savePrefs() {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs)); } catch (e) {}
      }

      function applyTheme(theme) {
        prefs.theme = theme;
        root.setAttribute('data-theme', theme);
        document.querySelectorAll('[data-theme-btn]').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.themeBtn === theme);
        });
        savePrefs();
      }

      function applyFontSize(size) {
        prefs.fontSize = Math.max(0.85, Math.min(1.75, Math.round(size * 100) / 100));
        root.style.setProperty('--reader-font-size', prefs.fontSize + 'rem');
        savePrefs();
      }

      applyTheme(prefs.theme);
      applyFontSize(prefs.fontSize);

      document.querySelectorAll('[data-theme-btn]').forEach(btn => {
        btn.addEventListener('click', () => applyTheme(btn.dataset.themeBtn));
      });
      document.getElementById('fontDecBtn').addEventListener('click', () => applyFontSize(prefs.fontSize - 0.1));
      document.getElementById('fontIncBtn').addEventListener('click', () => applyFontSize(prefs.fontSize + 0.1));

      function closeDrawer() {
        sidebar.classList.remove('open');
        backdrop.classList.remove('open');
      }
      menuBtn.addEventListener('click', () => {
        sidebar.classList.toggle('open');
        backdrop.classList.toggle('open');
      });
      backdrop.addEventListener('click', closeDrawer);
      navLinks.forEach(a => a.addEventListener('click', closeDrawer));

      tocFilter.addEventListener('input', () => {
        const q = tocFilter.value.trim().toLowerCase();
        navLinks.forEach(link => {
          link.style.display = !q || link.textContent.toLowerCase().includes(q) ? '' : 'none';
        });
      });

      let activeId = '';
      function setActiveChapter(id) {
        if (!id || id === activeId) return;
        const prev = linkById.get(activeId);
        if (prev) prev.classList.remove('active');
        activeId = id;
        const next = linkById.get(id);
        if (next) {
          next.classList.add('active');
          next.scrollIntoView({ block: 'nearest' });
        }
        prefs.lastChapter = id;
        savePrefs();
      }

      if ('IntersectionObserver' in window && sections.length > 0) {
        const observer = new IntersectionObserver(
          (entries) => {
            const visible = entries
              .filter(e => e.isIntersecting)
              .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
            if (visible.length > 0) {
              setActiveChapter(visible[0].target.id);
            }
          },
          { root: mainContent, rootMargin: '-10% 0px -75% 0px', threshold: 0 }
        );
        sections.forEach(s => observer.observe(s));
      }

      if (prefs.lastChapter && !window.location.hash) {
        const target = document.getElementById(prefs.lastChapter);
        if (target) {
          target.scrollIntoView({ behavior: 'auto' });
          setActiveChapter(prefs.lastChapter);
        }
      }
    })();
  </script>
</body>
</html>`;

  fs.writeFileSync(fileFullPath, htmlContent, 'utf-8');
  console.log(`[Export] HTML saved: ${fileFullPath}`);
  return fileFullPath;
}
