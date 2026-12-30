import fs from 'fs';
import path from 'path';
import { sanitizeFilename } from '../utils.js';

/**
 * Exports novel data to a single UTF-8 plain text file.
 * @param {object} novelMetadata
 * @param {Array<object>} chapters
 * @param {string} outputPath
 * @param {object} [options]
 * @returns {string} Output file path
 */
export function exportToTxt(novelMetadata, chapters, outputPath, options = {}) {
  const { fileBasename } = options;
  const safeTitle = fileBasename || sanitizeFilename(novelMetadata.title);
  const fileFullPath = path.join(outputPath, `${safeTitle}.txt`);

  let txtContent = '';
  txtContent += `==================================================\n`;
  txtContent += `TRUYỆN: ${novelMetadata.title.toUpperCase()}\n`;
  txtContent += `Tác giả: ${novelMetadata.author || 'Chưa rõ'}\n`;
  txtContent += `Nguồn: ${novelMetadata.sourceUrl || 'https://docln.net'}\n`;
  txtContent += `Ngày tải: ${new Date().toLocaleDateString('vi-VN')}\n`;
  txtContent += `Số chương: ${chapters.length}\n`;
  txtContent += `==================================================\n\n`;

  if (novelMetadata.description) {
    txtContent += `TÓM TẮT:\n`;
    txtContent += `${novelMetadata.description}\n\n`;
    txtContent += `==================================================\n\n`;
  }

  // Table of Contents grouped by volume
  txtContent += `MỤC LỤC:\n`;
  let currentTocVol = null;
  chapters.forEach((chap, idx) => {
    const volTitle = chap.volumeTitle || 'Mục lục';
    if (volTitle !== currentTocVol) {
      currentTocVol = volTitle;
      txtContent += `\n  [${volTitle}]\n`;
    }
    txtContent += `    ${idx + 1}. ${chap.title}\n`;
  });
  txtContent += `\n==================================================\n\n`;

  // Chapters content
  chapters.forEach((chap) => {
    txtContent += `\n\n## ${chap.volumeTitle ? `${chap.volumeTitle} — ` : ''}${chap.title}\n`;
    txtContent += `--------------------------------------------------\n\n`;

    if (Array.isArray(chap.paragraphs) && chap.paragraphs.length > 0) {
      txtContent += chap.paragraphs.join('\n\n');
    } else {
      txtContent += `(No chapter content available)`;
    }
    txtContent += `\n\n`;
  });

  fs.writeFileSync(fileFullPath, txtContent, 'utf-8');
  console.log(`[Export] TXT saved: ${fileFullPath}`);
  return fileFullPath;
}
