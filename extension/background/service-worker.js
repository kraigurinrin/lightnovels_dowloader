// Service Worker for DocLN Downloader
importScripts('../lib/jszip.min.js');
importScripts('../lib/turndown.js');

let downloadState = {
  isDownloading: false,
  current: 0,
  total: 0,
  chapterTitle: '',
  cancelRequested: false
};

// Listen for messages
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'getDownloadStatus') {
    sendResponse(downloadState);
  } else if (message.action === 'cancelDownload') {
    downloadState.cancelRequested = true;
    downloadState.isDownloading = false;
    sendResponse({ success: true });
  } else if (message.action === 'startDownload') {
    startDownloadProcess(message);
    sendResponse({ success: true });
  }
  return true;
});

// Helper to broadcast progress to popup & active page content script modal
function broadcastProgress(data) {
  downloadState = {
    ...downloadState,
    ...data
  };
  
  // Send to popup if open
  chrome.runtime.sendMessage({
    action: 'downloadProgress',
    data: downloadState
  }).catch(() => {}); // Catch error if popup is closed

  // Send to active tab content script modal
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs && tabs[0]) {
      chrome.tabs.sendMessage(tabs[0].id, {
        action: 'downloadProgress',
        data: downloadState
      }).catch(() => {});
    }
  });
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Escapes special characters for XML/XHTML
function escapeXml(str) {
  if (!str) return '';
  return str.replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&apos;');
}

// Main download queue coordinator
async function startDownloadProcess(config) {
  const { novelMetadata, format, startIndex, endIndex, delay } = config;
  const list = novelMetadata.chapters.slice(startIndex, endIndex + 1);

  downloadState = {
    isDownloading: true,
    current: 0,
    total: list.length,
    chapterTitle: '接続中... (Connecting...)',
    cancelRequested: false
  };

  broadcastProgress({});

  // Query active tab ID
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tabs || tabs.length === 0) {
    broadcastProgress({ status: 'error', chapterTitle: 'エラー: アクティブなタブが見つかりません (Error: Active tab not found)' });
    return;
  }
  const tabId = tabs[0].id;
  const downloadedChapters = [];

  for (let i = 0; i < list.length; i++) {
    if (downloadState.cancelRequested) {
      console.log('[Background] Hủy tiến trình tải.');
      return;
    }

    const chap = list[i];

    // Anti-ban delay (except for first chapter)
    if (i > 0) {
      // Countdown for delay in seconds
      const targetDelay = delay + (Math.random() * 2000 - 1000); // add slight jitter
      const steps = Math.ceil(targetDelay / 1000);
      for (let s = steps; s > 0; s--) {
        if (downloadState.cancelRequested) return;
        broadcastProgress({
          status: 'waiting',
          chapterTitle: `アンチバン待機中: 一時停止中... (Anti-ban: Pausing...)`,
          delayRemaining: s * 1000
        });
        await sleep(1000);
      }
    }

    broadcastProgress({
      status: 'downloading',
      chapterTitle: `ダウンロード中 (Downloading): ${chap.title}`,
      current: i + 1
    });

    try {
      // Send fetch task to content script
      const result = await new Promise((resolve) => {
        chrome.tabs.sendMessage(tabId, { action: 'fetchAndParseChapter', url: chap.url }, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ success: false, error: chrome.runtime.lastError.message });
          } else {
            resolve(res);
          }
        });
      });

      if (result && result.success) {
        downloadedChapters.push({
          title: chap.title,
          volumeTitle: chap.volumeTitle,
          paragraphs: result.data.paragraphs,
          htmlContent: result.data.htmlContent
        });
      } else {
        throw new Error(result ? result.error : 'Lỗi kết nối');
      }

    } catch (err) {
      console.error('[Background Error] Lỗi tải chương:', err.message);
      // Place fallback content
      downloadedChapters.push({
        title: chap.title,
        volumeTitle: chap.volumeTitle,
        paragraphs: [`[エラー] この章のコンテンツをダウンロードできませんでした: ${err.message} ([Error] Could not download this chapter)`],
        htmlContent: `<p><strong>[エラー] この章のコンテンツをダウンロードできませんでした。</strong></p>`
      });
      // Pause slightly longer on error
      await sleep(5000);
    }
  }

  // Compile and export
  try {
    broadcastProgress({ status: 'compiling', chapterTitle: 'ファイルを生成中... (Generating file...)' });
    await compileAndDownload(novelMetadata, downloadedChapters, format);
    broadcastProgress({ status: 'completed', chapterTitle: 'ダウンロード完了！ (Download complete!)' });
  } catch (err) {
    console.error('[Background Export Error]', err);
    broadcastProgress({ status: 'error', chapterTitle: `ファイル出力エラー (Export error): ${err.message}` });
  } finally {
    downloadState.isDownloading = false;
  }
}

// Core compilation functions
async function compileAndDownload(novelMetadata, chapters, format) {
  const safeTitle = novelMetadata.title.replace(/[\\/:*?"<>|]/g, '_');
  
  if (format === 'txt') {
    let txtContent = `==================================================\n`;
    txtContent += `タイトル (Title): ${novelMetadata.title.toUpperCase()}\n`;
    txtContent += `著者 (Author): ${novelMetadata.author}\n`;
    txtContent += `ダウンロード日 (Download Date): ${new Date().toLocaleDateString('ja-JP')}\n`;
    txtContent += `==================================================\n\n`;
    
    if (novelMetadata.description) {
      txtContent += `あらすじ (Summary):\n${novelMetadata.description}\n\n`;
      txtContent += `==================================================\n\n`;
    }

    chapters.forEach(c => {
      txtContent += `\n\n## ${c.volumeTitle} - ${c.title}\n`;
      txtContent += `--------------------------------------------------\n\n`;
      txtContent += c.paragraphs.join('\n\n') + '\n\n';
    });

    const base64 = btoa(unescape(encodeURIComponent(txtContent)));
    const url = 'data:text/plain;charset=utf-8;base64,' + base64;
    await chrome.downloads.download({
      url: url,
      filename: `${safeTitle}.txt`,
      saveAs: true
    });
  }
  
  else if (format === 'html') {
    let tocItems = '';
    let sections = '';
    
    chapters.forEach((c, idx) => {
      const sectionId = `chapter-${idx + 1}`;
      tocItems += `<a href="#${sectionId}" style="display:block;padding:8px;color:#f1f5f9;text-decoration:none;border-bottom:1px solid rgba(255,255,255,0.05);font-size:13px;">
        <div style="font-size:10px;color:#ec4899;font-weight:bold;text-transform:uppercase;">${escapeXml(c.volumeTitle)}</div>
        <div style="font-weight:500;">${escapeXml(c.title)}</div>
      </a>`;

      sections += `
        <section id="${sectionId}" style="background:#1e293b;border:1px solid rgba(255,255,255,0.08);border-radius:12px;padding:30px;margin-bottom:30px;">
          <span style="font-size:11px;background:rgba(255,255,255,0.05);color:#ec4899;padding:2px 8px;border-radius:10px;font-weight:bold;text-transform:uppercase;">${escapeXml(c.volumeTitle)}</span>
          <h2 style="font-size:24px;margin-top:10px;margin-bottom:20px;">${escapeXml(c.title)}</h2>
          <hr style="border:0;height:1px;background:linear-gradient(to right, #38bdf8, transparent);margin-bottom:20px;" />
          <div style="text-align:justify;line-height:1.8;font-family:'Lora',serif;font-size:17px;">
            ${c.paragraphs.map(p => `<p style="margin-bottom:15px;">${escapeXml(p)}</p>`).join('')}
          </div>
        </section>
      `;
    });

    const htmlContent = `<!DOCTYPE html>
    <html lang="ja">
    <head>
      <meta charset="UTF-8">
      <title>${escapeXml(novelMetadata.title)}</title>
      <link href="https://fonts.googleapis.com/css2?family=Lora:ital,wght@0,400;1,400&family=Outfit:wght@400;600;700&display=swap" rel="stylesheet">
      <style>
        body { font-family: 'Outfit', sans-serif; background: #0f172a; color: #f1f5f9; margin: 0; display: flex; height: 100vh; overflow: hidden; }
        aside { width: 300px; background: rgba(30,41,59,0.8); border-right: 1px solid rgba(255,255,255,0.1); display: flex; flex-direction: column; height: 100%; flex-shrink: 0; }
        main { flex-grow: 1; padding: 40px; overflow-y: auto; scroll-behavior: smooth; }
        .toc { overflow-y: auto; padding: 10px; flex-grow: 1; }
        .container { max-width: 800px; margin: 0 auto; padding-bottom: 100px; }
      </style>
    </head>
    <body>
      <aside>
        <div style="padding:20px;border-bottom:1px solid rgba(255,255,255,0.1);">
          <h3 style="margin:0;font-size:16px;">${escapeXml(novelMetadata.title)}</h3>
          <p style="margin:5px 0 0 0;font-size:12px;color:#94a3b8;">著者 (Author): ${escapeXml(novelMetadata.author)}</p>
        </div>
        <div class="toc">${tocItems}</div>
      </aside>
      <main>
        <div class="container">
          <div style="text-align:center;margin-bottom:50px;">
            ${novelMetadata.coverUrl ? `<img src="${novelMetadata.coverUrl}" style="max-width:200px;border-radius:8px;box-shadow:0 10px 20px rgba(0,0,0,0.3);margin-bottom:20px;" />` : ''}
            <h1 style="font-size:32px;margin:0;">${escapeXml(novelMetadata.title)}</h1>
            <p style="color:#94a3b8;">著者 (Author): ${escapeXml(novelMetadata.author)}</p>
          </div>
          ${sections}
        </div>
      </main>
    </body>
    </html>`;

    const base64 = btoa(unescape(encodeURIComponent(htmlContent)));
    const url = 'data:text/html;charset=utf-8;base64,' + base64;
    await chrome.downloads.download({
      url: url,
      filename: `${safeTitle}.html`,
      saveAs: true
    });
  }

  else if (format === 'md') {
    const turndownService = new self.TurndownService({ headingStyle: 'atx' });
    let mdContent = `# ${novelMetadata.title}\n\n`;
    mdContent += `**著者 (Author):** ${novelMetadata.author}\n`;
    mdContent += `**ダウンロード日 (Download Date):** ${new Date().toLocaleDateString('ja-JP')}\n\n`;
    
    if (novelMetadata.description) {
      mdContent += `## あらすじ (Summary)\n\n${novelMetadata.description}\n\n`;
    }

    chapters.forEach((c, idx) => {
      mdContent += `## ${c.volumeTitle} - ${c.title}\n\n`;
      let parsedMd = '';
      if (c.htmlContent) {
        parsedMd = turndownService.turndown(c.htmlContent);
      } else {
        parsedMd = c.paragraphs.join('\n\n');
      }
      mdContent += parsedMd + '\n\n---\n\n';
    });

    const base64 = btoa(unescape(encodeURIComponent(mdContent)));
    const url = 'data:text/markdown;charset=utf-8;base64,' + base64;
    await chrome.downloads.download({
      url: url,
      filename: `${safeTitle}.md`,
      saveAs: true
    });
  }

  else if (format === 'epub') {
    const zip = new self.JSZip();

    // 1. Mimetype file (MUST be first and uncompressed)
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

    // 2. META-INF/container.xml
    zip.file('META-INF/container.xml', `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`);

    // 3. OEBPS/css/style.css
    zip.file('OEBPS/css/style.css', `body { font-family: serif; margin: 1em; line-height: 1.6; }
h1, h2, h3 { font-family: sans-serif; line-height: 1.2; text-align: center; }
p { margin-bottom: 1em; text-indent: 1.5em; text-align: justify; }
.chapter-meta { font-style: italic; text-align: center; color: #666; margin-bottom: 2em; }`);

    // 4. XHTML Chapter Files
    const manifestItems = [];
    const spineItems = [];
    const ncxItems = [];

    // Title page
    const titlePageHtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <title>${escapeXml(novelMetadata.title)}</title>
  <link rel="stylesheet" type="text/css" href="css/style.css" />
</head>
<body>
  <div style="text-align: center; margin-top: 5em;">
    <h1 style="font-size: 2.5em;">${escapeXml(novelMetadata.title)}</h1>
    <h2 style="font-size: 1.5em; font-weight: normal; color: #555;">著者 (Author): ${escapeXml(novelMetadata.author)}</h2>
    <p style="text-indent: 0; text-align: center; margin-top: 3em; color: #888;">DocLN Downloaderによってダウンロードされました (Downloaded by DocLN Downloader)</p>
  </div>
</body>
</html>`;
    zip.file('OEBPS/xhtml/title.xhtml', titlePageHtml);
    manifestItems.push('<item id="title" href="xhtml/title.xhtml" media-type="application/xhtml+xml"/>');
    spineItems.push('<itemref idref="title"/>');

    // Add chapters
    chapters.forEach((c, idx) => {
      const filename = `chapter_${idx + 1}.xhtml`;
      const id = `chap_${idx + 1}`;
      
      const chapHtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <title>${escapeXml(c.title)}</title>
  <link rel="stylesheet" type="text/css" href="css/style.css" />
</head>
<body>
  <div class="chapter-meta">${escapeXml(c.volumeTitle)}</div>
  <h2>${escapeXml(c.title)}</h2>
  <hr style="width: 30%; border: 0; border-top: 1px solid #ccc; margin: 1.5em auto;" />
  <div class="chapter-body">
    ${c.paragraphs.map(p => `<p>${escapeXml(p)}</p>`).join('\n')}
  </div>
</body>
</html>`;

      zip.file(`OEBPS/xhtml/${filename}`, chapHtml);
      manifestItems.push(`<item id="${id}" href="xhtml/${filename}" media-type="application/xhtml+xml"/>`);
      spineItems.push(`<itemref idref="${id}"/>`);
      ncxItems.push(`<navPoint id="np_${idx + 1}" playOrder="${idx + 2}">
        <navLabel><text>${escapeXml(c.volumeTitle)} - ${escapeXml(c.title)}</text></navLabel>
        <content src="xhtml/${filename}"/>
      </navPoint>`);
    });

    // 5. OEBPS/toc.ncx
    const ncxHtml = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="urn:uuid:${novelMetadata.title}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXml(novelMetadata.title)}</text></docTitle>
  <navMap>
    <navPoint id="np_title" playOrder="1">
      <navLabel><text>表紙と情報 (Cover &amp; Info)</text></navLabel>
      <content src="xhtml/title.xhtml"/>
    </navPoint>
    ${ncxItems.join('\n    ')}
  </navMap>
</ncx>`;
    zip.file('OEBPS/toc.ncx', ncxHtml);

    // 6. OEBPS/content.opf
    const opfHtml = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="BookID" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>${escapeXml(novelMetadata.title)}</dc:title>
    <dc:creator opf:role="aut">${escapeXml(novelMetadata.author)}</dc:creator>
    <dc:language>vi</dc:language>
    <dc:publisher>DocLN Downloader</dc:publisher>
    <dc:identifier id="BookID">urn:uuid:${novelMetadata.title}</dc:identifier>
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
    zip.file('OEBPS/content.opf', opfHtml);

    // Generate zip
    const content = await zip.generateAsync({ type: 'base64' });
    const url = 'data:application/epub+zip;base64,' + content;
    await chrome.downloads.download({
      url: url,
      filename: `${safeTitle}.epub`,
      saveAs: true
    });
  }
}
