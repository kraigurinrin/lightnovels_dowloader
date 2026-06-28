// Content Script for docln.net / hako.vn
console.log('[DocLN Downloader] Content script loaded.');

// 1. Parser Functions
function extractNovelMetadata() {
  // Title
  let title = document.querySelector('.series-name a')?.textContent?.trim() || 
                document.querySelector('.series-name')?.textContent?.trim() ||
                document.querySelector('h1')?.textContent?.trim() ||
                document.title.split('-')[0].trim();

  // Author
  let author = '';
  document.querySelectorAll('.info-item').forEach(item => {
    const name = item.querySelector('.info-name')?.textContent || '';
    if (name.includes('Tác giả') || name.includes('Author')) {
      author = item.querySelector('.info-value')?.textContent?.trim() || '';
    }
  });
  if (!author) {
    author = document.querySelector('.info-value a')?.textContent?.trim() || 'Chưa rõ';
  }

  // Cover Image
  let coverUrl = '';
  const coverElem = document.querySelector('.series-cover .img-in-ratio');
  if (coverElem) {
    const style = window.getComputedStyle(coverElem);
    const bg = style.backgroundImage;
    const match = bg && bg.match(/url\("?(.+?)"?\)/);
    if (match) coverUrl = match[1];
  }
  if (!coverUrl) {
    coverUrl = document.querySelector('.series-cover img')?.src || '';
  }

  // Description
  const description = document.querySelector('.summary-content')?.textContent?.trim() || 
                        document.querySelector('.summary-markdown')?.textContent?.trim() || '';

  // Chapters list
  const chapters = [];
  document.querySelectorAll('.volume-list, section.volume-list').forEach((volElem, volIdx) => {
    const volTitle = volElem.querySelector('.sect-title, .volume-title')?.textContent?.trim()?.replace(/\s+/g, ' ');
    
    volElem.querySelectorAll('.list-chapters li').forEach(chapElem => {
      const link = chapElem.querySelector('a');
      const href = link?.getAttribute('href');
      const chapTitle = chapElem.querySelector('.chapter-name, .chapter-title')?.textContent?.trim() || link?.textContent?.trim();
      
      if (href) {
        chapters.push({
          title: chapTitle,
          url: new URL(href, window.location.href).href,
          volumeTitle: volTitle || `Tập ${volIdx + 1}`
        });
      }
    });
  });

  // Fallback for chapter links
  if (chapters.length === 0) {
    document.querySelectorAll('a').forEach(link => {
      const href = link.getAttribute('href');
      if (href && href.includes('/c') && (href.includes('/truyen/') || href.includes('/hako/'))) {
        const text = link.textContent.trim();
        if (text && !chapters.some(c => c.url === link.href)) {
          chapters.push({
            title: text,
            url: link.href,
            volumeTitle: 'Mục lục'
          });
        }
      }
    });
  }

  return { title, author, coverUrl, description, chapters };
}

/**
 * Parses chapter page source (HTML string) in browser extension context using DOMParser.
 * @param {string} htmlText 
 * @returns {object} Chapter data
 */
function parseChapterContent(htmlText) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(htmlText, 'text/html');

  // Extract Title
  let title = doc.querySelector('.chapter-name')?.textContent?.trim() || 
              doc.querySelector('.chapter-title')?.textContent?.trim() || 
              doc.querySelector('h2')?.textContent?.trim() || 
              doc.querySelector('h1')?.textContent?.trim() || 
              doc.title.split('-')[0].trim();

  // Extract Volume Title
  let volumeTitle = doc.querySelector('.series-name')?.textContent?.trim() || 
                    doc.querySelector('.title-top a')?.textContent?.trim() || 
                    'Mục lục';

  // Content selector: div#chapter-content or div.long-text
  const contentArea = doc.querySelector('#chapter-content, .long-text');
  
  if (!contentArea) {
    throw new Error('Không tìm thấy vùng nội dung chương (selector: #chapter-content or .long-text).');
  }

  // Extract Images in chapter
  const images = [];
  contentArea.querySelectorAll('img').forEach((elem, i) => {
    let src = elem.getAttribute('src') || elem.getAttribute('data-src') || elem.getAttribute('data-original');
    if (src) {
      if (src.startsWith('//')) src = 'https:' + src;
      images.push({
        index: i,
        originalSrc: src,
        filename: `img_${i}.jpg`
      });
      // Set a marker for exporter to replace with local filename
      elem.setAttribute('data-local-src', `img_${i}.jpg`);
    }
  });

  // Clean elements we don't want
  contentArea.querySelectorAll('script, style, iframe, ins, .ads, .note-icon').forEach(el => el.remove());

  // Extract paragraphs
  const paragraphs = [];
  contentArea.querySelectorAll('p').forEach(elem => {
    const text = elem.textContent.trim();
    if (text) {
      paragraphs.push(text);
    }
  });

  // Fallback if no paragraphs found
  if (paragraphs.length === 0) {
    const rawText = contentArea.textContent.trim();
    if (rawText) {
      paragraphs.push(...rawText.split('\n').map(p => p.trim()).filter(Boolean));
    }
  }

  // Get raw/clean HTML for exporters
  const cleanHtml = contentArea.innerHTML || '';

  return {
    title,
    volumeTitle,
    paragraphs,
    htmlContent: cleanHtml,
    images
  };
}

// 2. Listener for extension messages
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'getNovelMetadata') {
    try {
      const meta = extractNovelMetadata();
      sendResponse(meta);
    } catch (err) {
      console.error('[DocLN Downloader] Error parsing page:', err);
      sendResponse(null);
    }
  } else if (message.action === 'fetchAndParseChapter') {
    // Fetch the URL, parse it, and return the clean data
    fetch(message.url)
      .then(res => {
        if (!res.ok) throw new Error(`HTTP Error ${res.status}`);
        return res.text();
      })
      .then(htmlText => {
        const parsed = parseChapterContent(htmlText);
        sendResponse({ success: true, data: parsed });
      })
      .catch(err => {
        console.error('[DocLN Downloader] Failed to fetch and parse chapter:', err);
        sendResponse({ success: false, error: err.message });
      });
    return true; // Keep channel open for async response
  }
  return true;
});

// 3. Inject Button / Modal UI
function injectFloatingButton() {
  const isNovelPage = window.location.pathname.startsWith('/truyen/') && 
                      !window.location.pathname.includes('/c');

  if (!isNovelPage) return;

  // Check if button already exists
  if (document.getElementById('docln-download-float')) return;

  // Create float button
  const floatBtn = document.createElement('div');
  floatBtn.id = 'docln-download-float';
  floatBtn.innerHTML = '📥 小説ダウンロード<br><span style="font-size:9px;font-weight:normal;opacity:0.8;">(Download Novel)</span>';
  floatBtn.title = 'この小説をオフライン用にダウンロード (Download this novel for offline reading)';
  document.body.appendChild(floatBtn);

  // Modal UI HTML
  const modalHtml = `
    <div id="docln-download-modal-overlay" class="docln-modal-hidden">
      <div id="docln-download-modal">
        <div class="docln-modal-header">
          <h3>📥 小説ダウンロード (LN Downloader)</h3>
          <span id="docln-modal-close">&times;</span>
        </div>
        <div class="docln-modal-body">
          <div class="docln-meta-preview">
            <h4 id="docln-modal-title">...</h4>
            <p id="docln-modal-author">...</p>
          </div>
          
          <div class="docln-form-group">
            <label>出力形式 (Format):</label>
            <select id="docln-modal-format">
              <option value="epub">EPUB (電子書籍リーダー・スマホ用 / for e-readers & phones)</option>
              <option value="txt">TXT (プレーンテキスト / plain text)</option>
              <option value="html">HTML (単一Webページ・ナビ付 / single page with nav)</option>
              <option value="md">Markdown (マークダウン / markdown format)</option>
            </select>
          </div>

          <div class="docln-form-group">
            <label>ダウンロード範囲 (Range):</label>
            <div class="docln-radio-group">
              <label><input type="radio" name="modal-range" value="all" checked> すべて (All)</label>
              <label><input type="radio" name="modal-range" value="custom"> 範囲指定 (Custom)</label>
            </div>
            <div id="docln-modal-range-inputs" class="docln-modal-hidden">
              <input type="number" id="docln-modal-start" placeholder="開始" min="1">
              <span>から (to)</span>
              <input type="number" id="docln-modal-end" placeholder="終了" min="1">
            </div>
          </div>

          <div class="docln-form-group">
            <label>アンチバン待機時間 (Anti-Ban Delay): <span id="docln-modal-delay-val">5s</span></label>
            <input type="range" id="docln-modal-delay" min="2" max="10" value="5">
          </div>

          <div id="docln-modal-progress" class="docln-modal-hidden">
            <div class="docln-progress-info">
              <span id="docln-modal-prog-title">接続中... (Connecting...)</span>
              <span id="docln-modal-prog-ratio">0/0</span>
            </div>
            <div class="docln-progress-bar-bg">
              <div id="docln-modal-prog-fill" style="width: 0%"></div>
            </div>
            <p id="docln-modal-prog-wait" class="docln-prog-warning"></p>
          </div>

          <button id="docln-modal-submit" class="docln-btn docln-btn-primary">ダウンロード開始 (Start Download)</button>
          <button id="docln-modal-cancel" class="docln-btn docln-btn-secondary docln-modal-hidden">キャンセル (Cancel)</button>
        </div>
      </div>
    </div>
  `;

  // Inject modal markup
  const modalContainer = document.createElement('div');
  modalContainer.innerHTML = modalHtml;
  document.body.appendChild(modalContainer);

  // Setup DOM links
  const overlay = document.getElementById('docln-download-modal-overlay');
  const closeBtn = document.getElementById('docln-modal-close');
  const modalTitle = document.getElementById('docln-modal-title');
  const modalAuthor = document.getElementById('docln-modal-author');
  const formatSelect = document.getElementById('docln-modal-format');
  const delaySlider = document.getElementById('docln-modal-delay');
  const delayVal = document.getElementById('docln-modal-delay-val');
  const rangeRadio = document.getElementsByName('modal-range');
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

  let currentMeta = null;

  // Open modal handler
  floatBtn.addEventListener('click', () => {
    try {
      currentMeta = extractNovelMetadata();
      modalTitle.textContent = currentMeta.title;
      modalAuthor.textContent = `著者 (Author): ${currentMeta.author}`;
      
      startInput.value = 1;
      endInput.value = currentMeta.chapters.length;
      endInput.max = currentMeta.chapters.length;

      overlay.classList.remove('docln-modal-hidden');
    } catch (e) {
      alert('小説情報を読み取れませんでした。ページを再読み込みしてください。\n(Failed to parse novel info. Please reload the page.)');
    }
  });

  // Close modal handler
  const closeModal = () => {
    overlay.classList.add('docln-modal-hidden');
    progressDiv.classList.add('docln-modal-hidden');
    submitBtn.classList.remove('docln-modal-hidden');
    cancelBtn.classList.add('docln-modal-hidden');
  };
  closeBtn.addEventListener('click', closeModal);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal();
  });

  // Toggle Range UI
  rangeRadio.forEach(radio => {
    radio.addEventListener('change', (e) => {
      if (e.target.value === 'custom') {
        rangeInputs.classList.remove('docln-modal-hidden');
      } else {
        rangeInputs.classList.add('docln-modal-hidden');
      }
    });
  });

  // Delay slider text
  delaySlider.addEventListener('input', (e) => {
    delayVal.textContent = e.target.value + 's';
  });

  // Submit action
  submitBtn.addEventListener('click', () => {
    if (!currentMeta || currentMeta.chapters.length === 0) return;

    const format = formatSelect.value;
    const range = Array.from(rangeRadio).find(r => r.checked).value;
    
    let startIndex = 0;
    let endIndex = currentMeta.chapters.length - 1;

    if (range === 'custom') {
      const s = parseInt(startInput.value) || 1;
      const e = parseInt(endInput.value) || currentMeta.chapters.length;
      startIndex = Math.max(0, s - 1);
      endIndex = Math.min(currentMeta.chapters.length - 1, e - 1);
      
      if (startIndex > endIndex) {
        alert('指定された章の範囲が無効です！\n(Invalid chapter range!)');
        return;
      }
    }

    const delay = parseInt(delaySlider.value) * 1000;

    // Show Progress State
    progressDiv.classList.remove('docln-modal-hidden');
    submitBtn.classList.add('docln-modal-hidden');
    cancelBtn.classList.remove('docln-modal-hidden');
    progTitle.textContent = 'ダウンロードを開始中... (Starting download...)';
    progRatio.textContent = `0/${endIndex - startIndex + 1}`;
    progFill.style.width = '0%';
    progWait.textContent = '';

    // Send command to background script
    chrome.runtime.sendMessage({
      action: 'startDownload',
      novelMetadata: currentMeta,
      format: format,
      startIndex: startIndex,
      endIndex: endIndex,
      delay: delay
    });
  });

  // Cancel action
  cancelBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ action: 'cancelDownload' });
    closeModal();
  });

  // Listen to progress updates to update internal page modal
  chrome.runtime.onMessage.addListener((message) => {
    if (message.action === 'downloadProgress' && !overlay.classList.contains('docln-modal-hidden')) {
      const { current, total, chapterTitle, status, delayRemaining } = message.data;
      
      progTitle.textContent = chapterTitle || 'ダウンロード中... (Downloading...)';
      progRatio.textContent = `${current}/${total}`;
      progFill.style.width = `${total > 0 ? (current / total) * 100 : 0}%`;

      if (status === 'waiting') {
        progWait.textContent = `アンチバン待機中: あと ${Math.round(delayRemaining / 1000)} 秒... (Anti-ban: ${Math.round(delayRemaining / 1000)}s remaining...)`;
      } else {
        progWait.textContent = '';
      }

      if (status === 'completed') {
        setTimeout(() => {
          alert('小説のダウンロードが完了しました！\n(Novel downloaded successfully!)');
          closeModal();
        }, 800);
      } else if (status === 'error') {
        alert('ダウンロード中にエラーが発生しました。\n(An error occurred during download.)');
        closeModal();
      }
    }
  });
}

// Execute float button injection on load
injectFloatingButton();
// Listen to URL change for SPAs (in case docln.net behaves like SPA)
window.addEventListener('popstate', injectFloatingButton);
