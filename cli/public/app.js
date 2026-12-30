(() => {
  const PREFS_KEY = 'docln_webui_prefs_v1';
  const BACKEND_KEY = 'docln_webui_backend_url';
  const isStaticHost =
    window.location.hostname.endsWith('.github.io') ||
    window.location.protocol === 'file:';

  function getSavedBackendUrl() {
    if (!isStaticHost) return '';
    try {
      const params = new URLSearchParams(window.location.search);
      const fromQuery = params.get('backend');
      if (fromQuery) {
        const clean = fromQuery.replace(/\/+$/, '');
        localStorage.setItem(BACKEND_KEY, clean);
        return clean;
      }
      return (localStorage.getItem(BACKEND_KEY) || 'http://127.0.0.1:3456').replace(/\/+$/, '');
    } catch {
      return 'http://127.0.0.1:3456';
    }
  }

  let apiBase = getSavedBackendUrl();
  let eventSource = null;
  let extensionVersion = null;
  let useExtension = false;

  function apiUrl(path) {
    if (!path) return '';
    if (path.startsWith('http://') || path.startsWith('https://')) return path;
    if (useExtension && path.startsWith('/api/image-proxy?url=')) {
      return decodeURIComponent(path.slice('/api/image-proxy?url='.length));
    }
    return `${apiBase}${path}`;
  }

  // DOM references
  const backendBanner = document.getElementById('backendBanner');
  const backendBannerTitle = document.getElementById('backendBannerTitle');
  const backendBannerDesc = document.getElementById('backendBannerDesc');
  const extensionSteps = document.getElementById('extensionSteps');
  const firefoxSteps = document.getElementById('firefoxSteps');
  const extZipLink = document.getElementById('extZipLink');
  const backendUrlInput = document.getElementById('backendUrlInput');
  const connectBackendBtn = document.getElementById('connectBackendBtn');
  const globalDropOverlay = document.getElementById('globalDropOverlay');
  const dropZone = document.getElementById('dropZone');
  const urlInput = document.getElementById('urlInput');
  const autoDownloadToggle = document.getElementById('autoDownloadToggle');
  const downloadNowBtn = document.getElementById('downloadNowBtn');
  const inspectBtn = document.getElementById('inspectBtn');
  const formatChips = document.getElementById('formatChips');
  const concurrencySelect = document.getElementById('concurrencySelect');
  const mirrorSelect = document.getElementById('mirrorSelect');
  const imagesToggle = document.getElementById('imagesToggle');
  const cacheToggle = document.getElementById('cacheToggle');
  const splitVolumesToggle = document.getElementById('splitVolumesToggle');
  const autoSaveToggle = document.getElementById('autoSaveToggle');
  const previewPanel = document.getElementById('previewPanel');

  const jobsList = document.getElementById('jobsList');
  const jobCountBadge = document.getElementById('jobCountBadge');
  const sseStatus = document.getElementById('sseStatus');
  const libraryList = document.getElementById('libraryList');
  const libraryCountBadge = document.getElementById('libraryCountBadge');
  const refreshLibraryBtn = document.getElementById('refreshLibraryBtn');
  const toastStack = document.getElementById('toastStack');

  const openFolderBtn = document.getElementById('openFolderBtn');
  const cookieStatusBtn = document.getElementById('cookieStatusBtn');
  const sessionDot = document.getElementById('sessionDot');
  const sessionLabel = document.getElementById('sessionLabel');

  const settingsModal = document.getElementById('settingsModal');
  const closeSettingsBtn = document.getElementById('closeSettingsBtn');
  const modalSessionSummary = document.getElementById('modalSessionSummary');
  const cookieInput = document.getElementById('cookieInput');
  const saveCookiesBtn = document.getElementById('saveCookiesBtn');
  const clearCookiesBtn = document.getElementById('clearCookiesBtn');
  const cacheCountBadge = document.getElementById('cacheCountBadge');
  const cacheList = document.getElementById('cacheList');
  const clearAllCacheBtn = document.getElementById('clearAllCacheBtn');

  // Client state
  let jobsMap = new Map();
  let jobsOrder = [];
  let cachedNovels = [];
  let downloads = [];
  let inspectedNovel = null;
  const autoSavedJobIds = new Set();
  let initialSnapshotLoaded = false;

  // --- Utilities ---

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatBytes(bytes) {
    if (!bytes || bytes < 1024) return `${bytes || 0} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function icon(name) {
    return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  }

  function showToast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.innerHTML = icon(type);
    const text = document.createElement('span');
    text.textContent = message;
    el.appendChild(text);
    toastStack.appendChild(el);
    setTimeout(() => {
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 260);
    }, 3600);
  }

  function extractUrlsFromText(text) {
    if (!text) return [];
    const matches = String(text).match(/https?:\/\/[^\s"'<>]+/gi) || [];
    const unique = [];
    for (const raw of matches) {
      const cleaned = raw.replace(/[),.;]+$/, '');
      if (!unique.includes(cleaned)) unique.push(cleaned);
    }
    return unique;
  }

  async function apiJson(url, options = {}) {
    if (useExtension) return extensionBackend.api(url, options);
    const res = await fetch(apiUrl(url), {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function triggerBrowserDownload(downloadUrl, filename) {
    const a = document.createElement('a');
    a.href = apiUrl(downloadUrl);
    a.download = filename || '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // --- Preferences ---

  function getSelectedFormats() {
    const checked = Array.from(formatChips.querySelectorAll('input:checked')).map((i) => i.value);
    return checked.length > 0 ? checked : ['epub'];
  }

  function getCurrentOptions(extra = {}) {
    return {
      formats: getSelectedFormats(),
      concurrency: parseInt(concurrencySelect.value, 10) || 5,
      mirror: mirrorSelect.value || 'auto',
      images: imagesToggle.checked,
      useCache: cacheToggle.checked,
      splitByVolume: splitVolumesToggle.checked,
      ...extra
    };
  }

  function savePrefs() {
    try {
      localStorage.setItem(
        PREFS_KEY,
        JSON.stringify({
          startOnPaste: autoDownloadToggle.checked,
          formats: getSelectedFormats(),
          concurrency: concurrencySelect.value,
          mirror: mirrorSelect.value,
          images: imagesToggle.checked,
          useCache: cacheToggle.checked,
          splitByVolume: splitVolumesToggle.checked,
          autoSave: autoSaveToggle.checked
        })
      );
    } catch {
      // ignore storage errors
    }
  }

  function loadPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      // Named differently from the old "autoDownload", which was on by default and saved as such
      if (typeof saved.startOnPaste === 'boolean') autoDownloadToggle.checked = saved.startOnPaste;
      if (Array.isArray(saved.formats) && saved.formats.length > 0) {
        formatChips.querySelectorAll('input').forEach((input) => {
          input.checked = saved.formats.includes(input.value);
          input.closest('.chip')?.classList.toggle('active', input.checked);
        });
      }
      if (saved.concurrency) concurrencySelect.value = String(saved.concurrency);
      if (saved.mirror) mirrorSelect.value = saved.mirror;
      if (typeof saved.images === 'boolean') imagesToggle.checked = saved.images;
      if (typeof saved.useCache === 'boolean') cacheToggle.checked = saved.useCache;
      if (typeof saved.splitByVolume === 'boolean') splitVolumesToggle.checked = saved.splitByVolume;
      if (typeof saved.autoSave === 'boolean') autoSaveToggle.checked = saved.autoSave;
    } catch {
      // ignore
    }
  }

  // Format chip click sync (always keep at least 1 format checked)
  formatChips.querySelectorAll('.chip').forEach((chip) => {
    const input = chip.querySelector('input');
    input.addEventListener('change', () => {
      if (getSelectedFormats().length === 0 || !formatChips.querySelector('input:checked')) {
        input.checked = true;
      }
      formatChips.querySelectorAll('.chip').forEach((c) => {
        c.classList.toggle('active', c.querySelector('input').checked);
      });
      savePrefs();
    });
  });

  [autoDownloadToggle, concurrencySelect, mirrorSelect, imagesToggle, cacheToggle, splitVolumesToggle, autoSaveToggle].forEach(
    (el) => el.addEventListener('change', savePrefs)
  );

  // --- Actions: Enqueue & Inspect ---

  async function enqueueDownloadUrls(urls, extraOptions = {}) {
    if (!urls || urls.length === 0) {
      showToast('Paste or drop a valid novel URL first.', 'error');
      return;
    }

    try {
      const payload = {
        urls,
        ...getCurrentOptions(extraOptions)
      };
      const res = await apiJson('/api/download', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      const count = res.jobs?.length || urls.length;
      showToast(
        count === 1 ? 'Download started!' : `Queued ${count} novels for download!`,
        'success'
      );
      urlInput.value = '';
      hidePreview();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  /** A link was pasted or dropped: open the volume picker, or start if the user opted in. */
  function handleAddedUrls(urls) {
    urlInput.value = urls.join('\n');
    if (autoDownloadToggle.checked) {
      enqueueDownloadUrls(urls);
    } else if (urls.length === 1) {
      handleInspect();
    } else {
      showToast(`${urls.length} links added. Select "Download all" to start.`, 'info');
    }
  }

  let inspectRun = 0;

  async function handleInspect() {
    const urls = extractUrlsFromText(urlInput.value);
    if (urls.length === 0) {
      showToast('Paste a novel URL first to preview volumes.', 'error');
      return;
    }

    hidePreview();
    const run = inspectRun;
    inspectBtn.disabled = true;
    inspectBtn.textContent = 'Loading volumes...';
    try {
      const info = await apiJson('/api/inspect', {
        method: 'POST',
        body: JSON.stringify({
          url: urls[0],
          mirror: mirrorSelect.value || 'auto'
        })
      });
      // Ignore the result if a download started or another link was added meanwhile
      if (run !== inspectRun) return;
      inspectedNovel = info;
      renderPreview(info);
    } catch (err) {
      if (run === inspectRun) showToast(`Could not load volumes: ${err.message}`, 'error');
    } finally {
      if (run === inspectRun) resetInspectButton();
    }
  }

  function resetInspectButton() {
    inspectBtn.disabled = false;
    inspectBtn.textContent = 'Choose volumes';
  }

  function hidePreview() {
    inspectRun++;
    resetInspectButton();
    inspectedNovel = null;
    previewPanel.classList.add('hidden');
    previewPanel.innerHTML = '';
  }

  function renderPreview(info) {
    const coverHtml = info.coverUrl
      ? `<img class="preview-cover" src="${escapeHtml(apiUrl('/api/image-proxy?url=' + encodeURIComponent(info.coverUrl)))}" alt="Cover" onerror="this.style.display='none'">`
      : '';

    const volChecks = (info.volumes || [])
      .map(
        (v) => `
        <label class="vol-check">
          <input type="checkbox" class="preview-vol-cb" value="${v.index}" checked>
          <span title="${escapeHtml(v.title)}">${escapeHtml(v.title)} (${v.chapterCount})</span>
        </label>`
      )
      .join('');

    previewPanel.innerHTML = `
      <div class="preview-top">
        ${coverHtml}
        <div class="preview-meta">
          <h3>${escapeHtml(info.title)}</h3>
          <p class="caption">${escapeHtml(info.author)} • ${info.volumes.length} volume(s) • ${info.totalChapters} chapters${info.cachedCount > 0 ? ` • ${info.cachedCount} cached` : ''}</p>
          ${info.normalizedFromChapter ? '<p class="caption preview-note">That was a chapter link, so the full novel is shown.</p>' : ''}
        </div>
      </div>

      <div>
        <div class="preview-row">
          <span>Volumes</span>
          <div class="input-actions">
            <button type="button" id="previewSelectAll" class="btn btn-subtle">Select all</button>
            <button type="button" id="previewSelectNone" class="btn btn-subtle">Clear</button>
          </div>
        </div>
        <div class="volume-grid">${volChecks}</div>
      </div>

      <div class="preview-footer">
        <div class="range-inline">
          <label for="previewChapterRange">Or chapter range</label>
          <input type="text" class="textbox" id="previewChapterRange" placeholder="e.g. 1-50, 80-">
        </div>
        <div class="input-actions">
          <button type="button" id="previewCancelBtn" class="btn">Close</button>
          <button type="button" id="previewStartBtn" class="btn btn-primary">Download selected</button>
        </div>
      </div>
    `;

    previewPanel.classList.remove('hidden');

    document.getElementById('previewSelectAll').onclick = () => {
      previewPanel.querySelectorAll('.preview-vol-cb').forEach((cb) => (cb.checked = true));
    };
    document.getElementById('previewSelectNone').onclick = () => {
      previewPanel.querySelectorAll('.preview-vol-cb').forEach((cb) => (cb.checked = false));
    };
    document.getElementById('previewCancelBtn').onclick = hidePreview;

    document.getElementById('previewStartBtn').onclick = () => {
      const chapRange = document.getElementById('previewChapterRange').value.trim();
      const allCbs = Array.from(previewPanel.querySelectorAll('.preview-vol-cb'));
      const selectedVols = allCbs.filter((cb) => cb.checked).map((cb) => cb.value);

      const extra = {};
      if (chapRange) {
        extra.chapters = chapRange;
      } else if (selectedVols.length === 0) {
        showToast('Select at least one volume or enter a chapter range.', 'error');
        return;
      } else if (selectedVols.length < allCbs.length) {
        extra.volumes = selectedVols.join(',');
      }

      enqueueDownloadUrls([info.finalUrl], extra);
    };
  }

  downloadNowBtn.addEventListener('click', () => {
    const urls = extractUrlsFromText(urlInput.value);
    enqueueDownloadUrls(urls);
  });

  inspectBtn.addEventListener('click', handleInspect);

  // Enter inside URL textarea submits immediately (Shift+Enter adds newline for batch URLs)
  urlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const urls = extractUrlsFromText(urlInput.value);
      enqueueDownloadUrls(urls);
    }
  });

  // Pasting a link into an empty box; otherwise paste normally so lists can be edited
  urlInput.addEventListener('paste', (e) => {
    const pasted = e.clipboardData?.getData('text') || '';
    const urls = extractUrlsFromText(pasted);
    const replacesAll = urlInput.selectionEnd - urlInput.selectionStart === urlInput.value.length;
    if (urls.length > 0 && replacesAll) {
      e.preventDefault();
      handleAddedUrls(urls);
    }
  });

  // Global paste anywhere on the page (when modal is closed and not typing in an input)
  document.addEventListener('paste', (e) => {
    if (e.defaultPrevented) return;
    if (!settingsModal.classList.contains('hidden')) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    const pasted = e.clipboardData?.getData('text') || '';
    const urls = extractUrlsFromText(pasted);
    if (urls.length > 0) {
      e.preventDefault();
      handleAddedUrls(urls);
    }
  });

  // Global Drag-and-Drop URL support (drag link from browser address bar or bookmark anywhere!)
  let dragDepth = 0;

  window.addEventListener('dragenter', (e) => {
    if (!settingsModal.classList.contains('hidden')) return;
    e.preventDefault();
    dragDepth++;
    globalDropOverlay.classList.remove('hidden');
    dropZone.classList.add('drag-active');
  });

  window.addEventListener('dragover', (e) => {
    if (!settingsModal.classList.contains('hidden')) return;
    e.preventDefault();
  });

  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      globalDropOverlay.classList.add('hidden');
      dropZone.classList.remove('drag-active');
    }
  });

  window.addEventListener('drop', (e) => {
    if (!settingsModal.classList.contains('hidden')) return;
    e.preventDefault();
    dragDepth = 0;
    globalDropOverlay.classList.add('hidden');
    dropZone.classList.remove('drag-active');

    const uriList = e.dataTransfer?.getData('text/uri-list') || '';
    const plainText = e.dataTransfer?.getData('text/plain') || '';
    const urls = extractUrlsFromText(`${uriList}\n${plainText}`);

    if (urls.length > 0) {
      handleAddedUrls(urls);
    } else {
      showToast('No URL detected in dropped item.', 'error');
    }
  });

  // --- Rendering: Session, Jobs, Library, Cache ---

  function renderSession(session) {
    sessionDot.className = 'dot';
    if (session?.exists && session.hasCfClearance) {
      sessionDot.classList.add('ok');
      sessionLabel.textContent = `Cookies OK (${session.count})`;
      modalSessionSummary.textContent = `Active (${session.count} cookies, cf_clearance OK)`;
    } else if (session?.exists) {
      sessionDot.classList.add('warn');
      sessionLabel.textContent = `Cookies (${session.count}, no cf_clearance)`;
      modalSessionSummary.textContent = `Active (${session.count} cookies, cf_clearance missing)`;
    } else {
      sessionLabel.textContent = 'No cookies';
      modalSessionSummary.textContent = 'No cookies saved';
    }
  }

  // Updates a card in place so progress animates and open logs, focus and scroll survive.
  function patchJobCard(card, next) {
    card.className = next.className;
    const cover = card.firstElementChild;
    const nextCover = next.firstElementChild;
    if (card.dataset.cover !== next.dataset.cover) {
      cover.replaceWith(nextCover);
      card.dataset.cover = next.dataset.cover;
    }

    for (const selector of ['.job-header', '.progress-meta', '.job-actions']) {
      const current = card.querySelector(selector);
      const updated = next.querySelector(selector);
      if (current.innerHTML !== updated.innerHTML) current.innerHTML = updated.innerHTML;
    }

    const track = card.querySelector('.progress-track');
    const nextTrack = next.querySelector('.progress-track');
    track.className = nextTrack.className;
    track.setAttribute('aria-valuenow', nextTrack.getAttribute('aria-valuenow'));
    track.firstElementChild.style.width = nextTrack.firstElementChild.style.width;

    const logs = card.querySelector('.job-logs');
    const nextLogs = next.querySelector('.job-logs');
    if (logs && nextLogs) {
      logs.querySelector('summary').textContent = nextLogs.querySelector('summary').textContent;
      const pre = logs.querySelector('pre');
      const text = nextLogs.querySelector('pre').textContent;
      if (pre.textContent !== text) pre.textContent = text;
    } else if (nextLogs) {
      card.querySelector('.job-main').appendChild(nextLogs);
    } else {
      logs?.remove();
    }
  }

  function renderJobs() {
    const ordered = jobsOrder.map((id) => jobsMap.get(id)).filter(Boolean);
    jobCountBadge.textContent = String(ordered.length);

    if (ordered.length === 0) {
      jobsList.innerHTML =
        '<div class="card empty-state">Novels you download will appear here.</div>';
      return;
    }

    const template = document.createElement('template');
    template.innerHTML = ordered
      .map((job) => {
        const title = job.novel?.title || job.url;
        const author = job.novel?.author ? escapeHtml(job.novel.author) : escapeHtml(job.url);
        const mirrorTag = job.novel?.host ? ` • ${escapeHtml(job.novel.host)}` : '';
        const pct =
          job.status === 'completed'
            ? 100
            : job.total > 0
              ? Math.min(100, Math.round((job.current / job.total) * 100))
              : job.status === 'running'
                ? 6
                : 0;

        const coverHtml = job.novel?.coverUrl
          ? `<img class="job-cover" src="${escapeHtml(apiUrl('/api/image-proxy?url=' + encodeURIComponent(job.novel.coverUrl)))}" alt="Cover" onerror="this.outerHTML='<div class=job-cover></div>'">`
          : `<div class="job-cover">${icon('book')}</div>`;

        let progressLabel = job.message || '';
        if (job.phase === 'downloading' && job.chapterTitle) {
          progressLabel = `${job.chapterTitle}`;
        } else if (job.phase === 'images' && job.imagesTotal > 0) {
          progressLabel = `Embedding offline images: ${job.imagesDone}/${job.imagesTotal}`;
        }

        const ratioText =
          job.total > 0
            ? `${job.current}/${job.total} ch. (${pct}%)${job.cachedCount > 0 ? ` • ${job.cachedCount} cached` : ''}${job.failedCount > 0 ? ` • ${job.failedCount} failed` : ''}`
            : escapeHtml(job.phase);

        const fileButtons = (job.outputFiles || [])
          .map((f) => {
            const volSuffix = f.volume ? ` (${f.volume})` : '';
            const label = `Download ${f.format.toUpperCase()}${volSuffix}`;
            const viewBtn = f.viewUrl
              ? `<a class="btn" href="${escapeHtml(apiUrl(f.viewUrl))}" target="_blank" rel="noopener">Read HTML</a>`
              : '';
            return `<a class="btn" href="${escapeHtml(apiUrl(f.downloadUrl))}" download="${escapeHtml(f.name)}">${escapeHtml(label)}</a>${viewBtn}`;
          })
          .join('');

        const folderBtn = job.outputFolderRel
          ? `<button class="btn" data-open-folder="${escapeHtml(job.outputFolderRel)}" type="button">Open folder</button>`
          : '';

        const cancelBtn =
          job.status === 'running' || job.status === 'queued'
            ? `<button class="btn" data-cancel-job="${escapeHtml(job.id)}" type="button">Cancel</button>`
            : '';

        const retryBtn =
          job.status === 'failed' || job.status === 'cancelled' || (job.status === 'completed' && job.failedCount > 0)
            ? `<button class="btn btn-primary" data-retry-job="${escapeHtml(job.id)}" type="button">${job.failedCount > 0 && job.status === 'completed' ? 'Retry failed chapters' : 'Retry'}</button>`
            : '';

        const dismissBtn =
          job.status !== 'running'
            ? `<button class="btn" data-delete-job="${escapeHtml(job.id)}" type="button">Dismiss</button>`
            : '';

        const logsText = (job.logs || []).map((l) => `[${l.time}] ${l.text}`).join('\n');

        return `
          <article class="card job-card status-${escapeHtml(job.status)}" data-job-id="${escapeHtml(job.id)}" data-cover="${escapeHtml(job.novel?.coverUrl || '')}">
            ${coverHtml}
            <div class="job-main">
              <div class="job-header">
                <div>
                  <div class="job-title">${escapeHtml(title)}</div>
                  <div class="job-sub caption">${author}${mirrorTag} • ${escapeHtml((job.options?.format || 'epub').toUpperCase())}</div>
                </div>
                <span class="status-badge badge-${escapeHtml(job.status)}">${escapeHtml(job.status)}</span>
              </div>

              <div class="progress-wrap">
                <div class="progress-meta caption">
                  <span class="progress-chapter">${escapeHtml(progressLabel)}</span>
                  <span>${escapeHtml(ratioText)}</span>
                </div>
                <div class="progress-track${job.status === 'running' && !(job.total > 0) ? ' indeterminate' : ''}" role="progressbar" aria-label="Download progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
                  <div class="progress-fill" style="width: ${pct}%"></div>
                </div>
              </div>

              <div class="job-actions">
                ${fileButtons}
                ${folderBtn}
                ${retryBtn}
                ${cancelBtn}
                ${dismissBtn}
              </div>

              ${
                logsText
                  ? `<details class="job-logs"><summary>Activity log (${job.logs.length})</summary><pre>${escapeHtml(logsText)}</pre></details>`
                  : ''
              }
            </div>
          </article>
        `;
      })
      .join('');

    jobsList.querySelector('.empty-state')?.remove();
    const existing = new Map(
      Array.from(jobsList.querySelectorAll('.job-card')).map((card) => [card.dataset.jobId, card])
    );
    let position = jobsList.firstElementChild;
    for (const next of Array.from(template.content.children)) {
      let card = existing.get(next.dataset.jobId);
      if (card) {
        existing.delete(next.dataset.jobId);
        patchJobCard(card, next);
      } else {
        card = next;
      }
      if (card === position) {
        position = position.nextElementSibling;
      } else {
        jobsList.insertBefore(card, position);
      }
    }
    existing.forEach((card) => card.remove());
  }

  function renderLibrary() {
    libraryCountBadge.textContent = String(downloads.length);
    if (downloads.length === 0) {
      libraryList.innerHTML = '<div class="empty-state">No saved files yet.</div>';
      return;
    }

    libraryList.innerHTML = downloads
      .map(
        (file) => `
        <div class="lib-item">
          ${icon('document')}
          <div class="lib-text">
          <div class="lib-name">${escapeHtml(file.name)}</div>
          <div class="lib-meta caption">
            <span class="fmt-tag">${escapeHtml(file.format)}</span>
            <span>${formatBytes(file.size)}</span>
            ${file.folder ? `<span>${escapeHtml(file.folder)}</span>` : ''}
          </div>
          </div>
          <div class="lib-actions">
            <a class="btn" href="${escapeHtml(apiUrl(file.downloadUrl))}" download="${escapeHtml(file.name)}">Download</a>
            ${file.viewUrl ? `<a class="btn" href="${escapeHtml(apiUrl(file.viewUrl))}" target="_blank" rel="noopener">Read</a>` : ''}
            <button class="btn" data-open-folder="${escapeHtml(file.folder || '')}" type="button">Folder</button>
          </div>
        </div>`
      )
      .join('');
  }

  function renderCache() {
    cacheCountBadge.textContent = String(cachedNovels.length);
    if (cachedNovels.length === 0) {
      cacheList.innerHTML = '<div class="caption">No cached novels.</div>';
      return;
    }

    cacheList.innerHTML = cachedNovels
      .map(
        (c) => `
        <div class="cache-item">
          <div class="cache-text">
            <div class="cache-title">${escapeHtml(c.title)}</div>
            <div class="caption">${c.cachedCount} ok${c.failedCount > 0 ? `, ${c.failedCount} failed` : ''}</div>
          </div>
          <button class="btn" data-clear-cache="${escapeHtml(c.novelId)}" type="button">Delete</button>
        </div>`
      )
      .join('');
  }

  // Event delegation for Job, Library, and Cache action buttons
  document.addEventListener('click', async (e) => {
    const cancelBtn = e.target.closest('[data-cancel-job]');
    if (cancelBtn) {
      const id = cancelBtn.dataset.cancelJob;
      try {
        await apiJson(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
        showToast('Cancelling download...', 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    const retryBtn = e.target.closest('[data-retry-job]');
    if (retryBtn) {
      const id = retryBtn.dataset.retryJob;
      try {
        await apiJson(`/api/jobs/${encodeURIComponent(id)}/retry`, { method: 'POST' });
        showToast('Retrying download (using cached chapters)...', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    const delBtn = e.target.closest('[data-delete-job]');
    if (delBtn) {
      const id = delBtn.dataset.deleteJob;
      const card = delBtn.closest('.job-card');
      card?.classList.add('leaving');
      try {
        await new Promise((resolve) => setTimeout(resolve, 150));
        await apiJson(`/api/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' });
      } catch (err) {
        card?.classList.remove('leaving');
        showToast(err.message, 'error');
      }
      return;
    }

    const folderBtn = e.target.closest('[data-open-folder]');
    if (folderBtn) {
      try {
        await apiJson('/api/open-folder', {
          method: 'POST',
          body: JSON.stringify({ path: folderBtn.dataset.openFolder || '' })
        });
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    const cacheDelBtn = e.target.closest('[data-clear-cache]');
    if (cacheDelBtn) {
      const novelId = cacheDelBtn.dataset.clearCache;
      try {
        await apiJson(`/api/cache/${encodeURIComponent(novelId)}`, { method: 'DELETE' });
        showToast('Novel cache cleared.', 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
    }
  });

  openFolderBtn.addEventListener('click', async () => {
    try {
      await apiJson('/api/open-folder', { method: 'POST', body: JSON.stringify({}) });
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  refreshLibraryBtn.addEventListener('animationend', () => refreshLibraryBtn.classList.remove('busy'));
  refreshLibraryBtn.addEventListener('click', async () => {
    refreshLibraryBtn.classList.add('busy');
    try {
      const data = await apiJson('/api/downloads');
      downloads = data.downloads || [];
      renderLibrary();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // --- Settings Modal (Cookies & Cache) ---

  function openModal() {
    settingsModal.classList.remove('hidden');
    closeSettingsBtn.focus();
  }
  function closeModal() {
    settingsModal.classList.add('hidden');
    cookieStatusBtn.focus();
  }

  cookieStatusBtn.addEventListener('click', openModal);
  closeSettingsBtn.addEventListener('click', closeModal);
  settingsModal.addEventListener('click', (e) => {
    if (e.target === settingsModal) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !settingsModal.classList.contains('hidden')) closeModal();
  });

  // Allow dropping a cookies.json file straight onto the cookie textarea
  cookieInput.addEventListener('dragover', (e) => e.preventDefault());
  cookieInput.addEventListener('drop', (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      cookieInput.value = String(reader.result || '');
      showToast(`Loaded ${file.name}. Select "Import cookies" to save.`, 'info');
    };
    reader.readAsText(file);
  });

  saveCookiesBtn.addEventListener('click', async () => {
    const cookieStr = cookieInput.value.trim();
    if (!cookieStr) {
      showToast('Paste cookies first.', 'error');
      return;
    }
    try {
      const res = await apiJson('/api/session/cookies', {
        method: 'POST',
        body: JSON.stringify({ cookieStr })
      });
      cookieInput.value = '';
      renderSession(res.session);
      showToast(
        res.hasCfClearance
          ? `Imported ${res.count} cookies (cf_clearance OK).`
          : `Imported ${res.count} cookies (cf_clearance not found).`,
        res.hasCfClearance ? 'success' : 'info'
      );
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  clearCookiesBtn.addEventListener('click', async () => {
    try {
      const res = await apiJson('/api/session/cookies', { method: 'DELETE' });
      renderSession(res.session);
      showToast('Saved cookies cleared.', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  clearAllCacheBtn.addEventListener('click', async () => {
    try {
      const res = await apiJson('/api/cache', { method: 'DELETE' });
      cachedNovels = res.cachedNovels || [];
      renderCache();
      showToast('All chapter cache cleared.', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // --- SSE Real-Time Connection ---

  function handleJobUpdate(job) {
    const prev = jobsMap.get(job.id);
    if (!jobsOrder.includes(job.id)) {
      jobsOrder.unshift(job.id);
    }
    jobsMap.set(job.id, job);
    renderJobs();

    // Auto-trigger browser file download when a newly finished job completes
    if (
      initialSnapshotLoaded &&
      autoSaveToggle.checked &&
      job.status === 'completed' &&
      prev?.status !== 'completed' &&
      !autoSavedJobIds.has(job.id) &&
      Array.isArray(job.outputFiles) &&
      job.outputFiles.length > 0
    ) {
      autoSavedJobIds.add(job.id);
      job.outputFiles.forEach((f, idx) => {
        setTimeout(() => triggerBrowserDownload(f.downloadUrl, f.name), idx * 350);
      });
      showToast(`Finished "${job.novel?.title || 'novel'}"! Downloading file...`, 'success');
    } else if (initialSnapshotLoaded && job.status === 'failed' && prev?.status !== 'failed') {
      showToast(`Download failed: ${job.error || job.message}`, 'error');
    }
  }

  function updateBackendBanner(connected) {
    if (!backendBanner) return;
    if (connected || useExtension) {
      backendBanner.classList.add('hidden');
      return;
    }

    backendBanner.classList.remove('hidden');
    if (isStaticHost) {
      backendBannerTitle.textContent = 'Install the extension to download from this page';
      backendBannerDesc.textContent =
        'DocLN does not let other websites read its pages. The browser extension can, so no server is needed.';
      if (navigator.userAgent.includes('Firefox/')) {
        firefoxSteps.classList.remove('hidden');
        extZipLink.href = './docln-downloader.xpi';
        extZipLink.removeAttribute('download');
        extZipLink.textContent = 'Install extension';
      } else {
        extensionSteps.classList.remove('hidden');
      }
    }
  }

  // --- Serverless mode through the browser extension ---

  const extensionBackend = isStaticHost
    ? window.createExtensionBackend({
        onReady: (version) => {
          extensionVersion = version;
          // Prefer a server that is already running, but do not wait long for it
          setTimeout(() => {
            if (eventSource?.readyState !== EventSource.OPEN) enableExtension();
          }, 1200);
        },
        onJob: handleJobUpdate,
        onRemove: (id) => {
          jobsMap.delete(id);
          jobsOrder = jobsOrder.filter((jobId) => jobId !== id);
          renderJobs();
        }
      })
    : null;

  function enableExtension() {
    if (useExtension) return;
    useExtension = true;
    eventSource?.close();
    eventSource = null;
    initialSnapshotLoaded = true;
    document.body.classList.add('no-server');
    sseStatus.textContent = `Using extension ${extensionVersion}`;
    updateBackendBanner(false);
  }

  function connectSSE() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }

    const target = apiUrl('/api/events');
    sseStatus.textContent = 'Connecting...';
    const es = new EventSource(target);
    eventSource = es;

    es.onopen = () => {
      sseStatus.textContent = isStaticHost ? `Connected (${apiBase})` : 'Connected';
      updateBackendBanner(true);
    };

    es.onerror = () => {
      if (extensionVersion) {
        enableExtension();
        return;
      }
      sseStatus.textContent = isStaticHost ? 'Not connected' : 'Offline, reconnecting...';
      updateBackendBanner(false);
    };

    es.addEventListener('snapshot', (e) => {
      const data = JSON.parse(e.data);
      jobsMap = new Map();
      jobsOrder = [];
      for (const j of data.jobs || []) {
        jobsMap.set(j.id, j);
        jobsOrder.push(j.id);
        if (j.status === 'completed') {
          autoSavedJobIds.add(j.id);
        }
      }
      initialSnapshotLoaded = true;
      cachedNovels = data.cachedNovels || [];
      downloads = data.downloads || [];
      renderSession(data.session);
      renderJobs();
      renderLibrary();
      renderCache();
    });

    es.addEventListener('job', (e) => {
      handleJobUpdate(JSON.parse(e.data));
    });

    es.addEventListener('session', (e) => {
      renderSession(JSON.parse(e.data));
    });

    es.addEventListener('cache', (e) => {
      cachedNovels = JSON.parse(e.data) || [];
      renderCache();
    });

    es.addEventListener('downloads', (e) => {
      downloads = JSON.parse(e.data) || [];
      renderLibrary();
    });
  }

  if (connectBackendBtn && backendUrlInput) {
    backendUrlInput.value = apiBase || 'http://127.0.0.1:3456';
    connectBackendBtn.addEventListener('click', () => {
      const val = backendUrlInput.value.trim().replace(/\/+$/, '');
      if (!val) {
        showToast('Enter a valid backend URL (e.g. http://127.0.0.1:3456).', 'error');
        return;
      }
      apiBase = val;
      try {
        localStorage.setItem(BACKEND_KEY, apiBase);
      } catch {
        // ignore
      }
      connectSSE();
      showToast(`Connecting to ${apiBase}...`, 'info');
    });
  }

  loadPrefs();
  connectSSE();
})();
