/*
 * Offline HTML reader, Windows 11 Fluent style.
 *
 * Shared by the CLI/Web UI and the browser extension. The two copies must stay identical
 * (a test checks this): cli/src/exporters/reader-html.js and extension/lib/reader-html.js.
 * It sets a global instead of exporting so that it loads both as an ES module and through
 * importScripts() in the extension's service worker.
 */
(() => {
  const esc = (value) =>
    String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const icon = (path) => `<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="${path}"/></svg>`;

  const CSS = `
    :root {
      color-scheme: light;
      --bg: #f3f3f3;
      --layer: #fbfbfb;
      --stroke: rgba(0, 0, 0, 0.08);
      --control: rgba(255, 255, 255, 0.7);
      --control-focus: #ffffff;
      --control-bottom: rgba(0, 0, 0, 0.45);
      --hover: rgba(0, 0, 0, 0.04);
      --selected: rgba(0, 0, 0, 0.055);
      --text: rgba(0, 0, 0, 0.9);
      --muted: rgba(0, 0, 0, 0.61);
      --accent: #005fb8;
      --flyout: #f9f9f9;
      --ease: cubic-bezier(0, 0, 0, 1);
      --font: 'Segoe UI Variable Text', 'Segoe UI', system-ui, -apple-system, Roboto, sans-serif;
      --font-display: 'Segoe UI Variable Display', 'Segoe UI', system-ui, -apple-system, Roboto, sans-serif;
    }
    [data-theme='dark'] {
      color-scheme: dark;
      --bg: #202020;
      --layer: #272727;
      --stroke: rgba(255, 255, 255, 0.08);
      --control: rgba(255, 255, 255, 0.06);
      --control-focus: #1f1f1f;
      --control-bottom: rgba(255, 255, 255, 0.54);
      --hover: rgba(255, 255, 255, 0.06);
      --selected: rgba(255, 255, 255, 0.085);
      --text: rgba(255, 255, 255, 0.92);
      --muted: rgba(255, 255, 255, 0.72);
      --accent: #60cdff;
      --flyout: #2c2c2c;
    }
    [data-theme='sepia'] {
      --bg: #efe6d3;
      --layer: #f8f1e1;
      --stroke: rgba(74, 52, 28, 0.14);
      --control: rgba(255, 252, 244, 0.7);
      --control-focus: #fffcf4;
      --control-bottom: rgba(74, 52, 28, 0.5);
      --hover: rgba(74, 52, 28, 0.06);
      --selected: rgba(74, 52, 28, 0.09);
      --text: #3b2d1e;
      --muted: #6b5842;
      --accent: #8a4b14;
      --flyout: #f8f1e1;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      display: grid;
      grid-template: 48px minmax(0, 1fr) / 320px minmax(0, 1fr);
      height: 100vh;
      height: 100dvh;
      overflow: hidden;
      background: var(--bg);
      color: var(--text);
      font: 14px/20px var(--font);
      transition: grid-template-columns 250ms var(--ease);
    }
    body.nav-closed { grid-template-columns: 0 minmax(0, 1fr); }

    :focus-visible { outline: 2px solid var(--text); outline-offset: 1px; }

    .icon {
      width: 16px;
      height: 16px;
      flex-shrink: 0;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.5;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    /* Title bar */
    .topbar {
      grid-column: 1 / -1;
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 0 8px;
    }
    .topbar-title {
      flex: 1;
      min-width: 0;
      padding: 0 8px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 12px;
    }
    .btn {
      display: grid;
      place-items: center;
      width: 40px;
      height: 32px;
      border: 0;
      border-radius: 4px;
      background: transparent;
      color: inherit;
      font: inherit;
      transition: background-color 83ms linear;
    }
    .btn:hover { background: var(--hover); }
    .btn:active { background: var(--selected); color: var(--muted); }
    .btn:disabled { opacity: 0.4; }

    .theme-select, .search input {
      height: 32px;
      border: 1px solid var(--stroke);
      border-bottom-color: var(--control-bottom);
      border-radius: 4px;
      background: var(--control);
      color: inherit;
      font: inherit;
    }
    .theme-select { margin-left: 4px; padding: 0 8px; }
    .theme-select option { background: var(--flyout); color: var(--text); }

    /* Navigation pane */
    .sidebar {
      display: flex;
      flex-direction: column;
      width: 320px;
      min-height: 0;
      transition: transform 250ms var(--ease), visibility 250ms;
    }
    .nav-closed .sidebar { transform: translateX(-100%); visibility: hidden; }

    .search { padding: 4px 16px 8px; }
    .search input { width: 100%; padding: 0 11px; }
    .search input::placeholder { color: var(--muted); }
    .search input:focus {
      outline: none;
      background: var(--control-focus);
      border-bottom-color: var(--accent);
      box-shadow: inset 0 -1px 0 var(--accent);
    }

    .toc { flex: 1; overflow-y: auto; padding: 0 4px 16px; }
    .toc-empty { padding: 8px 16px; color: var(--muted); }

    .toc-group-title {
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 40px;
      margin: 2px 4px;
      padding: 8px 12px;
      border-radius: 4px;
      font-weight: 600;
      list-style: none;
    }
    .toc-group-title::-webkit-details-marker { display: none; }
    .toc-group-title:hover { background: var(--hover); }
    .toc-group-title span { flex: 1; min-width: 0; }
    .toc-group-title .icon { width: 12px; height: 12px; transition: transform 167ms var(--ease); }
    .toc-group[open] .toc-group-title .icon { transform: rotate(180deg); }

    .toc-link {
      position: relative;
      display: block;
      margin: 2px 4px;
      padding: 8px 12px 8px 24px;
      border-radius: 4px;
      color: inherit;
      text-decoration: none;
      overflow-wrap: anywhere;
      transition: background-color 83ms linear;
    }
    .toc-link:hover { background: var(--hover); }
    .toc-link.active { background: var(--selected); }
    .toc-link::before {
      content: '';
      position: absolute;
      left: 0;
      top: calc(50% - 8px);
      width: 3px;
      height: 16px;
      border-radius: 1.5px;
      background: var(--accent);
      transform: scaleY(0);
      transition: transform 167ms var(--ease);
    }
    .toc-link.active::before { transform: none; }

    .sidebar-backdrop { display: none; }

    /* Reading area */
    .main-content {
      grid-column: 2;
      overflow-y: auto;
      border: 1px solid var(--stroke);
      border-width: 1px 0 0 1px;
      border-top-left-radius: 8px;
      background: var(--layer);
    }
    .nav-closed .main-content { border-left: 0; border-top-left-radius: 0; }

    .container { max-width: 768px; margin: 0 auto; padding: 40px 32px 96px; }

    .intro { display: flex; align-items: flex-start; gap: 24px; }
    .novel-cover {
      flex-shrink: 0;
      width: 168px;
      border-radius: 8px;
      box-shadow: 0 4px 8px rgba(0, 0, 0, 0.14);
    }
    .intro h1 { font: 600 28px/36px var(--font-display); overflow-wrap: anywhere; }
    .intro-meta { margin-top: 8px; color: var(--muted); overflow-wrap: anywhere; }

    .summary { margin-top: 32px; }
    .summary h2 { font-size: 14px; font-weight: 600; margin-bottom: 8px; }

    .chapter-section { margin-top: 64px; padding-top: 32px; border-top: 1px solid var(--stroke); }
    .chapter-meta {
      display: flex;
      justify-content: space-between;
      gap: 16px;
      color: var(--muted);
      font-size: 12px;
      line-height: 16px;
    }
    .chapter-meta span:last-child { flex-shrink: 0; }
    .chapter-heading { margin: 4px 0 24px; font: 600 28px/36px var(--font-display); overflow-wrap: anywhere; }

    .chapter-body { font-size: var(--reader-font-size, 18px); line-height: 1.75; overflow-wrap: break-word; }
    .chapter-body p { margin-bottom: 1.1em; }
    .chapter-body a { color: var(--accent); }
    .chapter-body img { display: block; max-width: 100%; height: auto; margin: 32px auto; border-radius: 8px; }

    @media (max-width: 820px) {
      body, body.nav-closed { grid-template-columns: minmax(0, 1fr); }
      .main-content { grid-column: 1; border-left: 0; border-top-left-radius: 0; }
      .container { padding: 24px 16px 64px; }
      .sidebar {
        position: fixed;
        inset: 0 auto 0 0;
        z-index: 30;
        width: min(320px, 86vw);
        padding-top: 12px;
        border-radius: 0 8px 8px 0;
        background: var(--flyout);
        box-shadow: 0 8px 16px rgba(0, 0, 0, 0.26);
      }
      .sidebar-backdrop {
        display: block;
        position: fixed;
        inset: 0;
        z-index: 25;
        background: rgba(0, 0, 0, 0.3);
        transition: opacity 167ms linear, visibility 167ms;
      }
      .nav-closed .sidebar-backdrop { opacity: 0; visibility: hidden; }
      .nav-closed .sidebar { box-shadow: none; }
      .intro h1, .chapter-heading { font-size: 24px; line-height: 32px; }
      .novel-cover { width: 104px; }
      .intro { gap: 16px; }
    }

    @media (prefers-reduced-motion: no-preference) {
      .intro, .summary { animation: enter 300ms var(--ease) backwards; }
      .summary { animation-delay: 40ms; }
      @keyframes enter { from { transform: translateY(24px); opacity: 0; } }
    }
    @media (prefers-reduced-motion: reduce) {
      * { transition: none !important; }
    }
    @media print {
      body { display: block; height: auto; overflow: visible; }
      .topbar, .sidebar, .sidebar-backdrop { display: none; }
      .main-content { overflow: visible; border: 0; }
      .chapter-section { break-before: page; border: 0; }
    }`;

  // Runs in <head> so the page never flashes the wrong theme
  const HEAD_SCRIPT = `
    var reader = { key: __KEY__, prefs: { theme: 'auto', fontSize: 18, lastChapter: '' } };
    try { Object.assign(reader.prefs, JSON.parse(localStorage.getItem(reader.key) || '{}')); } catch (e) {}
    // Files exported by older versions stored the size in rem
    if (!(reader.prefs.fontSize >= 12)) reader.prefs.fontSize = Math.round((Number(reader.prefs.fontSize) || 1.125) * 16);
    reader.systemDark = window.matchMedia('(prefers-color-scheme: dark)');
    reader.applyTheme = function () {
      var theme = reader.prefs.theme;
      document.documentElement.dataset.theme = theme === 'auto' ? (reader.systemDark.matches ? 'dark' : 'light') : theme;
    };
    reader.applyTheme();`;

  const BODY_SCRIPT = `
    (function () {
      var prefs = reader.prefs;
      var byId = function (id) { return document.getElementById(id); };
      var all = function (selector) { return Array.from(document.querySelectorAll(selector)); };
      var body = document.body;
      var main = byId('mainContent');
      var links = all('.toc-link');
      var linkById = new Map(links.map(function (a) { return [a.dataset.chapter, a]; }));
      var narrow = window.matchMedia('(max-width: 820px)');

      function savePrefs() {
        try { localStorage.setItem(reader.key, JSON.stringify(prefs)); } catch (e) {}
      }

      var themeSelect = byId('themeSelect');
      themeSelect.value = prefs.theme;
      themeSelect.addEventListener('change', function () {
        prefs.theme = themeSelect.value;
        reader.applyTheme();
        savePrefs();
      });
      reader.systemDark.addEventListener('change', reader.applyTheme);

      function applyFontSize(size) {
        prefs.fontSize = Math.max(14, Math.min(28, size));
        document.documentElement.style.setProperty('--reader-font-size', prefs.fontSize + 'px');
        byId('fontDecBtn').disabled = prefs.fontSize <= 14;
        byId('fontIncBtn').disabled = prefs.fontSize >= 28;
      }
      applyFontSize(prefs.fontSize);
      byId('fontDecBtn').addEventListener('click', function () { applyFontSize(prefs.fontSize - 2); savePrefs(); });
      byId('fontIncBtn').addEventListener('click', function () { applyFontSize(prefs.fontSize + 2); savePrefs(); });

      function setNav(open) {
        body.classList.toggle('nav-closed', !open);
        byId('menuToggleBtn').setAttribute('aria-expanded', String(open));
      }
      setNav(!narrow.matches);
      narrow.addEventListener('change', function () { setNav(!narrow.matches); });
      byId('menuToggleBtn').addEventListener('click', function () { setNav(body.classList.contains('nav-closed')); });
      byId('sidebarBackdrop').addEventListener('click', function () { setNav(false); });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && narrow.matches) setNav(false);
      });
      links.forEach(function (a) {
        a.addEventListener('click', function () { if (narrow.matches) setNav(false); });
      });

      byId('tocFilter').addEventListener('input', function (e) {
        var query = e.target.value.trim().toLowerCase();
        var found = 0;
        all('.toc-group').forEach(function (group) {
          var shown = 0;
          group.querySelectorAll('.toc-link').forEach(function (link) {
            var match = !query || link.textContent.toLowerCase().includes(query);
            link.hidden = !match;
            link.style.display = match ? '' : 'none';
            if (match) shown++;
          });
          group.style.display = shown ? '' : 'none';
          if (query && shown) group.open = true;
          found += shown;
        });
        byId('tocEmpty').hidden = found > 0;
      });

      var activeId = '';
      function setActiveChapter(id) {
        if (!id || id === activeId) return;
        var previous = linkById.get(activeId);
        if (previous) { previous.classList.remove('active'); previous.removeAttribute('aria-current'); }
        activeId = id;
        var next = linkById.get(id);
        if (next) {
          next.classList.add('active');
          next.setAttribute('aria-current', 'true');
          next.scrollIntoView({ block: 'nearest' });
        }
        prefs.lastChapter = id;
        savePrefs();
      }

      // Reopen where the reader left off, before the observer can overwrite the bookmark
      var bookmark = prefs.lastChapter && !location.hash ? byId(prefs.lastChapter) : null;
      if (bookmark) {
        bookmark.scrollIntoView();
        setActiveChapter(prefs.lastChapter);
      }

      if ('IntersectionObserver' in window) {
        var observer = new IntersectionObserver(function (entries) {
          var visible = entries
            .filter(function (e) { return e.isIntersecting; })
            .sort(function (a, b) { return a.boundingClientRect.top - b.boundingClientRect.top; });
          if (visible.length) setActiveChapter(visible[0].target.id);
        }, { root: main, rootMargin: '-10% 0px -75% 0px' });
        all('.chapter-section').forEach(function (section) { observer.observe(section); });
      }
    })();`;

  /**
   * Builds the complete reader page.
   * @param {object} book - title, author, sourceUrl, description, coverSrc, storageKey and
   *   chapters: [{ title, volumeTitle, volumeIndex, bodyHtml }]. bodyHtml is inserted as is;
   *   everything else is escaped.
   * @returns {string}
   */
  function buildReaderHtml(book) {
    const { title, author, sourceUrl, description, coverSrc, chapters, storageKey } = book;
    const defaultVolume = 'Mục lục';

    const groups = new Map();
    chapters.forEach((chapter, idx) => {
      const volume = chapter.volumeTitle || defaultVolume;
      const key = `${chapter.volumeIndex ?? 0}::${volume}`;
      if (!groups.has(key)) groups.set(key, { volume, links: [] });
      groups.get(key).links.push(
        `<a href="#chapter-${idx + 1}" class="toc-link" data-chapter="chapter-${idx + 1}">${esc(chapter.title)}</a>`
      );
    });

    const toc = Array.from(groups.values(), (group) => `
      <details class="toc-group" open>
        <summary class="toc-group-title"><span>${esc(group.volume)}</span>${icon('m5 7.5 5 5 5-5')}</summary>
        ${group.links.join('\n        ')}
      </details>`).join('');

    const sections = chapters.map((chapter, idx) => `
      <section id="chapter-${idx + 1}" class="chapter-section">
        <div class="chapter-meta"><span>${esc(chapter.volumeTitle || defaultVolume)}</span><span>${idx + 1} / ${chapters.length}</span></div>
        <h2 class="chapter-heading">${esc(chapter.title)}</h2>
        <div class="chapter-body">
${chapter.bodyHtml}
        </div>
      </section>`).join('\n');

    // "<" is escaped so the key can never close the script element
    const key = JSON.stringify(storageKey).replace(/</g, '\\u003c');

    return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)}</title>
  <style>${CSS}
  </style>
  <script>${HEAD_SCRIPT.replace('__KEY__', () => key)}
  </script>
</head>
<body>
  <header class="topbar">
    <button id="menuToggleBtn" class="btn" type="button" title="Mục lục" aria-label="Mục lục" aria-controls="sidebar">${icon('M3 5.5h14M3 10h14M3 14.5h14')}</button>
    <div class="topbar-title">${esc(title)}</div>
    <button id="fontDecBtn" class="btn" type="button" title="Giảm cỡ chữ" aria-label="Giảm cỡ chữ">A−</button>
    <button id="fontIncBtn" class="btn" type="button" title="Tăng cỡ chữ" aria-label="Tăng cỡ chữ">A+</button>
    <select id="themeSelect" class="theme-select" aria-label="Giao diện">
      <option value="auto">Hệ thống</option>
      <option value="light">Sáng</option>
      <option value="sepia">Giấy</option>
      <option value="dark">Tối</option>
    </select>
  </header>

  <aside id="sidebar" class="sidebar">
    <div class="search"><input id="tocFilter" type="search" placeholder="Tìm chương" aria-label="Tìm chương"></div>
    <nav class="toc" aria-label="Mục lục">
      <p id="tocEmpty" class="toc-empty" hidden>Không tìm thấy chương nào.</p>${toc}
    </nav>
  </aside>
  <div id="sidebarBackdrop" class="sidebar-backdrop"></div>

  <main id="mainContent" class="main-content" tabindex="-1">
    <div class="container">
      <div class="intro">
        ${coverSrc ? `<img class="novel-cover" src="${esc(coverSrc)}" alt="Bìa truyện">` : ''}
        <div>
          <h1>${esc(title)}</h1>
          <p class="intro-meta">Tác giả: ${esc(author || 'Chưa rõ')}<br>${chapters.length} chương${sourceUrl ? `<br>Nguồn: ${esc(sourceUrl)}` : ''}</p>
        </div>
      </div>
      ${description ? `<div class="summary"><h2>Tóm tắt</h2><p>${esc(description).replace(/\r?\n/g, '<br>')}</p></div>` : ''}
${sections}
    </div>
  </main>

  <script>${BODY_SCRIPT}
  </script>
</body>
</html>`;
  }

  globalThis.buildReaderHtml = buildReaderHtml;
})();
