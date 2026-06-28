import fs from 'fs';
import path from 'path';
import TurndownService from 'turndown';

/**
 * Exports novel data to a single Markdown file.
 * @param {object} novelMetadata 
 * @param {Array<object>} chapters 
 * @param {string} outputPath 
 */
export function exportToMarkdown(novelMetadata, chapters, outputPath) {
  const safeTitle = novelMetadata.title.replace(/[\\/:*?"<>|]/g, '_');
  const filename = `${safeTitle}.md`;
  const fileFullPath = path.join(outputPath, filename);
  
  const turndownService = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced'
  });
  
  let mdContent = '';
  mdContent += `# ${novelMetadata.title}\n\n`;
  mdContent += `**Tác giả:** ${novelMetadata.author}\n`;
  mdContent += `**Nguồn:** docln.net\n`;
  mdContent += `**Ngày tải:** ${new Date().toLocaleDateString('vi-VN')}\n\n`;
  
  if (novelMetadata.coverUrl) {
    mdContent += `![Bìa truyện](${novelMetadata.coverUrl})\n\n`;
  }
  
  if (novelMetadata.description) {
    mdContent += `## Tóm tắt\n\n`;
    mdContent += `${novelMetadata.description}\n\n`;
  }
  
  mdContent += `## Mục lục\n\n`;
  chapters.forEach((chap, idx) => {
    const headingId = `chapter-${idx + 1}`;
    mdContent += `- [${chap.volumeTitle} - ${chap.title}](#${headingId})\n`;
  });
  mdContent += `\n---\n\n`;

  // Chapters
  chapters.forEach((chap, idx) => {
    const headingId = `chapter-${idx + 1}`;
    mdContent += `<a name="${headingId}"></a>\n`;
    mdContent += `## ${chap.volumeTitle} - ${chap.title}\n\n`;
    
    let content = '';
    if (chap.htmlContent) {
      content = turndownService.turndown(chap.htmlContent);
    } else if (chap.paragraphs) {
      content = chap.paragraphs.join('\n\n');
    }
    
    mdContent += `${content}\n\n---\n\n`;
  });

  fs.writeFileSync(fileFullPath, mdContent, 'utf-8');
  console.log(`[Export] Đã xuất file Markdown thành công: ${fileFullPath}`);
  return fileFullPath;
}
