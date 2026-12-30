import fs from 'fs';
import path from 'path';
import * as cheerio from 'cheerio';
import TurndownService from 'turndown';
import { sanitizeFilename } from '../utils.js';

/**
 * Copies a cached image into <outputPath>/images/ and returns a relative Markdown path.
 * @param {string} url
 * @param {Map} assetMap
 * @param {string} outputPath
 * @param {Map<string, string>} copiedMap
 * @returns {string}
 */
function copyAssetForMarkdown(url, assetMap, outputPath, copiedMap) {
  if (!url) return '';
  if (copiedMap.has(url)) return copiedMap.get(url);

  const asset = assetMap?.get(url);
  if (asset && fs.existsSync(asset.localPath)) {
    const imgDir = path.join(outputPath, 'images');
    fs.mkdirSync(imgDir, { recursive: true });
    const filename = path.basename(asset.localPath);
    const dest = path.join(imgDir, filename);
    if (!fs.existsSync(dest)) {
      fs.copyFileSync(asset.localPath, dest);
    }
    const relPath = `./images/${filename}`;
    copiedMap.set(url, relPath);
    return relPath;
  }

  return url;
}

/**
 * Rewrites chapter HTML image URLs to local relative ./images/... paths before Turndown conversion.
 */
function rewriteImagesForMarkdown(html, assetMap, outputPath, copiedMap) {
  if (!html || !assetMap || assetMap.size === 0) return html;
  const $ = cheerio.load(html, null, false);
  $('img').each((_, elem) => {
    const $img = $(elem);
    const src = $img.attr('src');
    if (src && assetMap.has(src)) {
      $img.attr('src', copyAssetForMarkdown(src, assetMap, outputPath, copiedMap));
    }
  });
  return $.html();
}

/**
 * Exports novel data to a Markdown file with volume-grouped TOC and optional local images.
 * @param {object} novelMetadata
 * @param {Array<object>} chapters
 * @param {string} outputPath
 * @param {object} [options]
 * @returns {string} Output file path
 */
export function exportToMarkdown(novelMetadata, chapters, outputPath, options = {}) {
  const { assetMap = new Map(), fileBasename } = options;
  const safeTitle = fileBasename || sanitizeFilename(novelMetadata.title);
  const fileFullPath = path.join(outputPath, `${safeTitle}.md`);
  const copiedMap = new Map();

  const turndownService = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced'
  });

  let mdContent = '';
  mdContent += `# ${novelMetadata.title}\n\n`;
  mdContent += `**Tác giả:** ${novelMetadata.author || 'Chưa rõ'}\n`;
  mdContent += `**Nguồn:** ${novelMetadata.sourceUrl || 'https://docln.net'}\n`;
  mdContent += `**Ngày tải:** ${new Date().toLocaleDateString('vi-VN')}\n\n`;

  if (novelMetadata.coverUrl) {
    const coverPath = copyAssetForMarkdown(novelMetadata.coverUrl, assetMap, outputPath, copiedMap);
    mdContent += `![Bìa truyện](${coverPath})\n\n`;
  }

  if (novelMetadata.description) {
    mdContent += `## Tóm tắt\n\n${novelMetadata.description}\n\n`;
  }

  mdContent += `## Mục lục\n\n`;
  let currentTocVol = null;
  chapters.forEach((chap, idx) => {
    const volTitle = chap.volumeTitle || 'Mục lục';
    if (volTitle !== currentTocVol) {
      currentTocVol = volTitle;
      mdContent += `\n### ${volTitle}\n\n`;
    }
    mdContent += `- [${chap.title}](#chapter-${idx + 1})\n`;
  });
  mdContent += `\n---\n\n`;

  chapters.forEach((chap, idx) => {
    const headingId = `chapter-${idx + 1}`;
    mdContent += `<a id="${headingId}"></a>\n`;
    mdContent += `## ${chap.volumeTitle ? `${chap.volumeTitle} — ` : ''}${chap.title}\n\n`;

    let content = '';
    if (chap.htmlContent) {
      const localHtml = rewriteImagesForMarkdown(chap.htmlContent, assetMap, outputPath, copiedMap);
      content = turndownService.turndown(localHtml);
    } else if (Array.isArray(chap.paragraphs)) {
      content = chap.paragraphs.join('\n\n');
    }

    mdContent += `${content}\n\n---\n\n`;
  });

  fs.writeFileSync(fileFullPath, mdContent, 'utf-8');
  console.log(`[Export] Markdown saved: ${fileFullPath}`);
  return fileFullPath;
}
