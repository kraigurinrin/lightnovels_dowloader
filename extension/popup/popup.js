document.addEventListener('DOMContentLoaded', () => {
  // Elements
  const novelCard = document.getElementById('novelCard');
  const placeholderMsg = novelCard.querySelector('.placeholder-msg');
  const novelInfo = document.getElementById('novelInfo');
  const novelTitle = document.getElementById('novelTitle');
  const novelAuthor = document.getElementById('novelAuthor');
  const chapterCount = document.getElementById('chapterCount');
  const formContainer = document.getElementById('formContainer');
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

  // 1. Get Active Tab and query page content
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs || tabs.length === 0) return;
    const tab = tabs[0];
    activeTabId = tab.id;

    // Check if we are on a docln.net novel page
    if (tab.url && (tab.url.includes('docln.net') || tab.url.includes('hako.vn') || tab.url.includes('docln.sbs'))) {
      placeholderMsg.textContent = '小説情報を取得中... (Loading novel info...)';
      
      // Inject content script if not already loaded (failsafe)
      chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content/content.js']
      }).then(() => {
        // Request novel info from content script
        chrome.tabs.sendMessage(tab.id, { action: 'getNovelMetadata' }, (response) => {
          if (chrome.runtime.lastError || !response) {
            placeholderMsg.innerHTML = '情報を取得できませんでした。<b>目次ページ</b>にいることを確認してください。<br><span style="font-size: 11px; opacity: 0.8;">(Could not load info. Make sure you are on the table of contents page.)</span>';
            return;
          }
          
          handleNovelLoaded(response);
        });
      }).catch((err) => {
        console.error('Script injection failed:', err);
        placeholderMsg.textContent = 'アクセスエラー。小説ページを再読み込みしてください。 (Access error. Please reload page.)';
      });
    }
  });

  // Handle format buttons styling
  const formatLabels = document.querySelectorAll('.format-btn');
  formatLabels.forEach(label => {
    label.addEventListener('click', () => {
      formatLabels.forEach(l => l.classList.remove('active'));
      label.classList.add('active');
    });
  });

  // Handle range choice
  const rangeRadios = document.querySelectorAll('input[name="range"]');
  rangeRadios.forEach(radio => {
    radio.addEventListener('change', (e) => {
      if (e.target.value === 'custom') {
        rangeInputs.classList.remove('hidden');
      } else {
        rangeInputs.classList.add('hidden');
      }
    });
  });

  // Handle delay slider
  delaySlider.addEventListener('input', (e) => {
    delayVal.textContent = e.target.value + 's';
  });

  // Start download click handler
  downloadBtn.addEventListener('click', () => {
    if (!currentNovel) return;

    const selectedFormat = document.querySelector('input[name="format"]:checked').value;
    const selectedRange = document.querySelector('input[name="range"]:checked').value;
    
    let startIndex = 1;
    let endIndex = currentNovel.chapters.length;

    if (selectedRange === 'custom') {
      startIndex = parseInt(startChapterInput.value) || 1;
      endIndex = parseInt(endChapterInput.value) || currentNovel.chapters.length;

      if (startIndex < 1) startIndex = 1;
      if (endIndex > currentNovel.chapters.length) endIndex = currentNovel.chapters.length;
      if (startIndex > endIndex) {
        alert('開始章は終了章より小さく設定してください！\n(Start chapter cannot be greater than end chapter!)');
        return;
      }
    }

    const delay = parseInt(delaySlider.value) * 1000; // in ms

    // Show Progress View
    formContainer.classList.add('hidden');
    progressContainer.classList.remove('hidden');
    progressStatus.textContent = '待機中... (Queued...)';
    progressBarFill.style.width = '0%';
    progressRatio.textContent = `0/${endIndex - startIndex + 1}`;

    // Send download command to background service worker
    chrome.runtime.sendMessage({
      action: 'startDownload',
      novelMetadata: currentNovel,
      format: selectedFormat,
      startIndex: startIndex - 1,
      endIndex: endIndex - 1,
      delay: delay
    }, (response) => {
      if (chrome.runtime.lastError) {
        console.error('Error sending download command:', chrome.runtime.lastError);
        alert('ダウンロードの起動に失敗しました (Failed to start download): ' + chrome.runtime.lastError.message);
        resetUI();
      }
    });
  });

  // Cancel download click
  cancelBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ action: 'cancelDownload' }, () => {
      resetUI();
    });
  });

  // Listen to progress updates from Background Service Worker
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'downloadProgress') {
      const { current, total, chapterTitle, status, delayRemaining } = message.data;
      
      // Update UI
      formContainer.classList.add('hidden');
      progressContainer.classList.remove('hidden');
      
      progressStatus.textContent = chapterTitle || status || 'ダウンロード中... (Downloading...)';
      progressRatio.textContent = `${current}/${total}`;
      
      const percentage = total > 0 ? (current / total) * 100 : 0;
      progressBarFill.style.width = `${percentage}%`;

      if (status === 'waiting') {
        antiBanStatus.textContent = `アンチバン待機中: あと ${Math.round(delayRemaining / 1000)}秒... (Anti-ban: ${Math.round(delayRemaining / 1000)}s remaining...)`;
        antiBanStatus.style.color = 'var(--accent)';
      } else {
        antiBanStatus.textContent = 'ダウンロード中はこのポップアップを閉じないでください。 (Please do not close this popup.)';
        antiBanStatus.style.color = 'var(--text-muted)';
      }

      if (status === 'completed') {
        setTimeout(() => {
          alert('小説のダウンロードが完了しました！\n(Novel downloaded successfully!)');
          resetUI();
        }, 800);
      } else if (status === 'error') {
        alert('ダウンロード中にエラーが発生しました。\n(An error occurred during download.)');
        resetUI();
      }
    }
  });

  // Helper: Novel Metadata Loaded
  function handleNovelLoaded(novel) {
    currentNovel = novel;
    placeholderMsg.classList.add('hidden');
    novelInfo.classList.remove('hidden');
    
    novelTitle.textContent = novel.title;
    novelAuthor.textContent = `著者 (Author): ${novel.author || '不明 (Unknown)'}`;
    chapterCount.textContent = `${novel.chapters.length} 章 (${novel.chapters.length} chapters)`;

    // Enable Form
    formContainer.classList.remove('disabled');
    endChapterInput.max = novel.chapters.length;
    endChapterInput.value = novel.chapters.length;

    // Check if background worker is already downloading this or another novel
    chrome.runtime.sendMessage({ action: 'getDownloadStatus' }, (response) => {
      if (response && response.isDownloading) {
        // Sync progress screen
        formContainer.classList.add('hidden');
        progressContainer.classList.remove('hidden');
        progressStatus.textContent = response.chapterTitle || 'ダウンロード中... (Downloading...)';
        progressRatio.textContent = `${response.current}/${response.total}`;
        const pct = response.total > 0 ? (response.current / response.total) * 100 : 0;
        progressBarFill.style.width = `${pct}%`;
      }
    });
  }

  // Reset UI back to Form
  function resetUI() {
    formContainer.classList.remove('hidden');
    progressContainer.classList.add('hidden');
    antiBanStatus.textContent = 'ダウンロード中はこのポップアップを閉じないでください。 (Please do not close this popup.)';
    antiBanStatus.style.color = 'var(--text-muted)';
  }
});
