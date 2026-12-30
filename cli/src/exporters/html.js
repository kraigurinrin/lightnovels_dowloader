import fs from 'fs';
import path from 'path';
import * as cheerio from 'cheerio';
import { sanitizeFilename, escapeHtml } from '../utils.js';
import './reader-html.js';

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
 * Exports novel data to a self-contained offline HTML reader (see reader-html.js for the page itself).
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

  const htmlContent = globalThis.buildReaderHtml({
    title: novelMetadata.title,
    author: novelMetadata.author,
    sourceUrl: novelMetadata.sourceUrl,
    description: novelMetadata.description,
    coverSrc: toInlineOrRemoteSrc(novelMetadata.coverUrl, assetMap),
    storageKey: `docln_reader_${safeTitle.slice(0, 48)}`,
    chapters: chapters.map((chap) => ({
      title: chap.title,
      volumeTitle: chap.volumeTitle,
      volumeIndex: chap.volumeIndex,
      bodyHtml: chap.htmlContent
        ? embedImagesInHtml(chap.htmlContent, assetMap)
        : (chap.paragraphs || []).map((p) => `<p>${escapeHtml(p)}</p>`).join('\n')
    }))
  });

  fs.writeFileSync(fileFullPath, htmlContent, 'utf-8');
  console.log(`[Export] HTML saved: ${fileFullPath}`);
  return fileFullPath;
}
