import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import * as cheerio from 'cheerio';
import epub from 'epub-gen-memory';
import { sanitizeFilename, escapeHtml } from '../utils.js';

const epubGen = typeof epub === 'function' ? epub : epub.default;

const EPUB_CSS = `
body {
  font-family: Georgia, "Times New Roman", serif;
  line-height: 1.7;
  margin: 1em;
}
h1, h2, h3 {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  line-height: 1.3;
}
.chapter-volume {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 0.85em;
  color: #666;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  margin-bottom: 0.25em;
}
.chapter-title {
  margin-top: 0;
  margin-bottom: 1em;
  border-bottom: 1px solid #ccc;
  padding-bottom: 0.4em;
}
p {
  margin: 0 0 0.9em 0;
  text-align: justify;
}
img {
  max-width: 100%;
  height: auto;
  display: block;
  margin: 1em auto;
}
`;

/**
 * Rewrites chapter HTML image sources to local file:// URLs when cached locally.
 * @param {string} html
 * @param {Map<string, { localPath: string, ext: string, mime: string }>} assetMap
 * @returns {string}
 */
function rewriteHtmlImagesForEpub(html, assetMap) {
  if (!html) return '';
  const $ = cheerio.load(html, null, false);

  $('img').each((_, elem) => {
    const $img = $(elem);
    const src = $img.attr('src');
    if (!src) {
      $img.remove();
      return;
    }

    const asset = assetMap?.get(src);
    if (asset && fs.existsSync(asset.localPath)) {
      $img.attr('src', pathToFileURL(asset.localPath).href);
    } else if (!src.startsWith('http://') && !src.startsWith('https://') && !src.startsWith('file://')) {
      $img.remove();
    }
  });

  return $.html();
}

/**
 * Exports novel data to an EPUB 3 file with embedded offline images.
 * @param {object} novelMetadata
 * @param {Array<object>} chapters
 * @param {string} outputPath
 * @param {object} [options]
 * @param {Map} [options.assetMap]
 * @param {string} [options.fileBasename]
 * @returns {Promise<string>} Output file path
 */
export async function exportToEpub(novelMetadata, chapters, outputPath, options = {}) {
  const { assetMap = new Map(), fileBasename } = options;
  const safeTitle = fileBasename || sanitizeFilename(novelMetadata.title);
  const fileFullPath = path.join(outputPath, `${safeTitle}.epub`);

  const epubContent = [];

  // Optional introduction / summary page
  if (novelMetadata.description) {
    const descHtml = escapeHtml(novelMetadata.description).replace(/\r?\n/g, '<br/>');
    epubContent.push({
      title: 'Giới thiệu',
      author: novelMetadata.author,
      beforeToc: true,
      content: `
        <h2 class="chapter-title">${escapeHtml(novelMetadata.title)}</h2>
        <p><strong>Tác giả:</strong> ${escapeHtml(novelMetadata.author)}</p>
        ${novelMetadata.sourceUrl ? `<p><strong>Nguồn:</strong> ${escapeHtml(novelMetadata.sourceUrl)}</p>` : ''}
        <h3>Tóm tắt</h3>
        <p>${descHtml}</p>
      `
    });
  }

  for (const chap of chapters) {
    let bodyHtml = '';
    if (chap.htmlContent) {
      bodyHtml = rewriteHtmlImagesForEpub(chap.htmlContent, assetMap);
    } else if (Array.isArray(chap.paragraphs)) {
      bodyHtml = chap.paragraphs.map(p => `<p>${escapeHtml(p)}</p>`).join('\n');
    }

    const volLabel = chap.volumeTitle ? `${chap.volumeTitle} — ${chap.title}` : chap.title;

    epubContent.push({
      title: volLabel,
      author: novelMetadata.author,
      content: `
        ${chap.volumeTitle ? `<div class="chapter-volume">${escapeHtml(chap.volumeTitle)}</div>` : ''}
        <h2 class="chapter-title">${escapeHtml(chap.title)}</h2>
        ${bodyHtml}
      `
    });
  }

  // Resolve cover to local file:// URL if cached
  let resolvedCover = null;
  if (novelMetadata.coverUrl) {
    const coverAsset = assetMap?.get(novelMetadata.coverUrl);
    if (coverAsset && fs.existsSync(coverAsset.localPath)) {
      resolvedCover = pathToFileURL(coverAsset.localPath).href;
    } else {
      resolvedCover = novelMetadata.coverUrl;
    }
  }

  const buildOptions = (includeCover) => {
    const opts = {
      title: novelMetadata.title,
      author: novelMetadata.author || 'Chưa rõ',
      publisher: 'DocLN Downloader',
      description: novelMetadata.description || '',
      lang: 'vi',
      tocTitle: 'Mục lục',
      prependChapterTitles: false,
      ignoreFailedDownloads: true,
      fetchTimeout: 15000,
      retryTimes: 2,
      css: EPUB_CSS
    };
    if (includeCover && resolvedCover) {
      opts.cover = resolvedCover;
    }
    return opts;
  };

  try {
    const buffer = await epubGen(buildOptions(true), epubContent);
    fs.writeFileSync(fileFullPath, buffer);
    console.log(`[Export] EPUB saved: ${fileFullPath}`);
    return fileFullPath;
  } catch (err) {
    console.warn(`[Export Warning] EPUB build failed (${err.message || err}).`);
    if (resolvedCover) {
      console.log('[Export] Retrying EPUB without cover image...');
      const buffer = await epubGen(buildOptions(false), epubContent);
      fs.writeFileSync(fileFullPath, buffer);
      console.log(`[Export] EPUB saved (without cover): ${fileFullPath}`);
      return fileFullPath;
    }
    throw err;
  }
}
