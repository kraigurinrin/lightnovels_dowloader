document.addEventListener('DOMContentLoaded', () => {
  const novelCard = document.getElementById('novelCard');
  const placeholderMsg = novelCard.querySelector('.placeholder-msg');
  const novelInfo = document.getElementById('novelInfo');
  const novelTitle = document.getElementById('novelTitle');
  const novelAuthor = document.getElementById('novelAuthor');
  const chapterCount = document.getElementById('chapterCount');
  const statusBanner = document.getElementById('statusBanner');
  const formContainer = document.getElementById('formContainer');
  const volumeSelect = document.getElementById('volumeSelect');
  const rangeInputs = document.getElementById('rangeInputs');
  const startChapterInput = document.getElementById('startChapter');
  const endChapterInput = document.getElementById('endChapter');
  const delaySlider = document.getElementById('delaySlider');
  const delayVal = document.getElementById('delayVal');
  const downloadBtn = document.getElementById('downloadBtn');
  const progressContainer = document.getElementById('progressContainer');
  const progressStatus = document.getElementById('progressStatus');
  const progressRatio = document.getElementById('progressRatio');
  const progressBarFill = document.getElementById('progressBarFill');
  const cancelBtn = document.getElementById('cancelBtn');
  const antiBanStatus = document.getElementById('antiBanStatus');

  let currentNovel = null;
  let activeTabId = null;

  function showBanner(msg, type = 'info') {
    statusBanner.textContent = msg;
    statusBanner.className = `status-banner status-${type}`;
  }

  function hideBanner() {
    statusBanner.className = 'status-banner hidden';
    statusBanner.textContent = '';
  }

  // Load persisted format & delay preferences
  chrome.storage?.local?.get(['format', 'delaySec'], (prefs) => {
    if (prefs?.format) {
      const radio = document.querySelector(`input[name="format"][value="${prefs.format}"]`);
      if (radio) {
        radio.checked = true;
        document.querySelectorAll('.format-btn').forEach((l) => l.classList.remove('active'));
        radio.closest('.format-btn')?.classList.add('active');
      }
    }
    if (typeof prefs?.delaySec === 'number') {
      delaySlider.value = String(prefs.delaySec);
      delayVal.textContent = `${prefs.delaySec}s`;
    }
  });

  function requestNovelMetadata(tabId, allowInjectFallback = true) {
    chrome.tabs.sendMessage(tabId, { action: 'getNovelMetadata' }, (response) => {
      if (chrome.runtime.lastError) {
        // Content script wasn't injected yet (e.g. tab opened before extension install/reload)
        if (allowInjectFallback) {
          chrome.scripting
            .executeScript({ target: { tabId }, files: ['content/content.js'] })
            .then(() => requestNovelMetadata(tabId, false))
            .catch(() => {
              placeholderMsg.textContent = 'Access error. Please reload the novel page and try again.';
            });
        } else {
          placeholderMsg.innerHTML =
            'Could not read novel info. Make sure you are on the novel <b>table of contents</b> page.';
        }
        return;
      }

      if (!response || !response.chapters || response.chapters.length === 0) {
        placeholderMsg.innerHTML =
          'No chapters found. Make sure you are on the novel <b>table of contents</b> page.';
        return;
      }

      handleNovelLoaded(response);
    });
  }

  // 1. Check active tab
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs || tabs.length === 0) return;
    const tab = tabs[0];
    activeTabId = tab.id;

    if (
      tab.url &&
      (tab.url.includes('docln.net') || tab.url.includes('hako.vn') || tab.url.includes('docln.sbs'))
    ) {
      placeholderMsg.textContent = 'Loading novel info...';
      requestNovelMetadata(tab.id, true);
    }
  });

  // Format selector pills
  const formatLabels = document.querySelectorAll('.format-btn');
  formatLabels.forEach((label) => {
    label.addEventListener('click', () => {
      formatLabels.forEach((l) => l.classList.remove('active'));
      label.classList.add('active');
    });
  });

  // Scope selector
  document.querySelectorAll('input[name="range"]').forEach((radio) => {
    radio.addEventListener('change', (e) => {
      const val = e.target.value;
      rangeInputs.classList.toggle('hidden', val !== 'custom');
      volumeSelect.classList.toggle('hidden', val !== 'volume');
    });
  });

  delaySlider.addEventListener('input', (e) => {
    delayVal.textContent = `${e.target.value}s`;
  });

  downloadBtn.addEventListener('click', () => {
    hideBanner();
    if (!currentNovel) return;

    const selectedFormat = document.querySelector('input[name="format"]:checked').value;
    const selectedRange = document.querySelector('input[name="range"]:checked').value;

    let startIndex = 0;
    let endIndex = currentNovel.chapters.length - 1;

    if (selectedRange === 'volume') {
      const vol = currentNovel.volumes?.[parseInt(volumeSelect.value, 10)];
      if (vol) {
        startIndex = vol.startIndex;
        endIndex = vol.endIndex;
      }
    } else if (selectedRange === 'custom') {
      const s = parseInt(startChapterInput.value, 10) || 1;
      const e = parseInt(endChapterInput.value, 10) || currentNovel.chapters.length;
      startIndex = Math.max(0, s - 1);
      endIndex = Math.min(currentNovel.chapters.length - 1, e - 1);
      if (startIndex > endIndex) {
        showBanner('Start chapter cannot be greater than end chapter.', 'error');
        return;
      }
    }

    const delaySec = parseInt(delaySlider.value, 10) || 0;
    chrome.storage?.local?.set({ format: selectedFormat, delaySec });

    formContainer.classList.add('hidden');
    progressContainer.classList.remove('hidden');
    progressStatus.textContent = 'Starting download...';
    progressBarFill.style.width = '0%';
    progressRatio.textContent = `0/${endIndex - startIndex + 1}`;

    chrome.runtime.sendMessage(
      {
        action: 'startDownload',
        tabId: activeTabId,
        novelMetadata: currentNovel,
        format: selectedFormat,
        startIndex,
        endIndex,
        delay: delaySec * 1000
      },
      (response) => {
        if (chrome.runtime.lastError || !response?.success) {
          showBanner(
            response?.error || chrome.runtime.lastError?.message || 'Failed to start download.',
            'error'
          );
          resetUI();
        }
      }
    );
  });

  cancelBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ action: 'cancelDownload' }, () => {
      resetUI();
      showBanner('Download cancelled.', 'info');
    });
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message.action === 'downloadProgress') {
      const { current, total, chapterTitle, status, delayRemaining } = message.data;

      formContainer.classList.add('hidden');
      progressContainer.classList.remove('hidden');
      progressStatus.textContent = chapterTitle || status || 'Downloading...';
      progressRatio.textContent = `${current}/${total}`;

      const percentage = total > 0 ? Math.round((current / total) * 100) : 0;
      progressBarFill.style.width = `${percentage}%`;

      if (status === 'waiting' && delayRemaining > 0) {
        antiBanStatus.textContent = `Waiting ${Math.ceil(delayRemaining / 1000)}s before next request...`;
        antiBanStatus.style.color = 'var(--accent)';
      } else {
        antiBanStatus.textContent = 'Downloads continue in the background even if you close this popup.';
        antiBanStatus.style.color = 'var(--text-muted)';
      }

      if (status === 'completed') {
        resetUI();
        showBanner(chapterTitle || 'Download complete!', 'success');
      } else if (status === 'error') {
        resetUI();
        showBanner(chapterTitle || 'An error occurred during download.', 'error');
      } else if (status === 'cancelled') {
        resetUI();
        showBanner('Download cancelled.', 'info');
      }
    }
  });

  function handleNovelLoaded(novel) {
    currentNovel = novel;
    placeholderMsg.classList.add('hidden');
    novelInfo.classList.remove('hidden');

    novelTitle.textContent = novel.title;
    novelAuthor.textContent = `Author: ${novel.author || 'Unknown'}`;
    const volText = novel.volumes?.length ? ` • ${novel.volumes.length} vol.` : '';
    chapterCount.textContent = `${novel.chapters.length} chapters${volText}`;

    formContainer.classList.remove('disabled');
    startChapterInput.max = String(novel.chapters.length);
    endChapterInput.max = String(novel.chapters.length);
    endChapterInput.value = String(novel.chapters.length);

    volumeSelect.innerHTML = '';
    (novel.volumes || []).forEach((vol, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = `${vol.title} (${vol.chapterCount} ch.)`;
      volumeSelect.appendChild(opt);
    });

    chrome.runtime.sendMessage({ action: 'getDownloadStatus' }, (response) => {
      if (response && response.isDownloading) {
        formContainer.classList.add('hidden');
        progressContainer.classList.remove('hidden');
        progressStatus.textContent = response.chapterTitle || 'Downloading...';
        progressRatio.textContent = `${response.current}/${response.total}`;
        const pct = response.total > 0 ? Math.round((response.current / response.total) * 100) : 0;
        progressBarFill.style.width = `${pct}%`;
      }
    });
  }

  function resetUI() {
    formContainer.classList.remove('hidden');
    progressContainer.classList.add('hidden');
    antiBanStatus.textContent = 'Downloads continue in the background even if you close this popup.';
    antiBanStatus.style.color = 'var(--text-muted)';
  }
});
