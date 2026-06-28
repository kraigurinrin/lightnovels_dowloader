import fs from 'fs';
import path from 'path';

/**
 * Exports novel data to a single TXT file.
 * @param {object} novelMetadata 
 * @param {Array<object>} chapters 
 * @param {string} outputPath 
 */
export function exportToTxt(novelMetadata, chapters, outputPath) {
  const safeTitle = novelMetadata.title.replace(/[\\/:*?"<>|]/g, '_');
  const filename = `${safeTitle}.txt`;
  const fileFullPath = path.join(outputPath, filename);
  
  let txtContent = '';
  txtContent += `==================================================\n`;
  txtContent += `TRUYỆN: ${novelMetadata.title.toUpperCase()}\n`;
  txtContent += `Tác giả: ${novelMetadata.author}\n`;
  txtContent += `Nguồn: docln.net\n`;
  txtContent += `Ngày tải: ${new Date().toLocaleDateString('vi-VN')}\n`;
  txtContent += `==================================================\n\n`;
  
  if (novelMetadata.description) {
    txtContent += `TÓM TẮT:\n`;
    txtContent += `${novelMetadata.description}\n\n`;
    txtContent += `==================================================\n\n`;
  }
  
  // Table of Contents
  txtContent += `MỤC LỤC:\n`;
  chapters.forEach((chap, idx) => {
    txtContent += `${idx + 1}. [${chap.volumeTitle}] ${chap.title}\n`;
  });
  txtContent += `\n==================================================\n\n`;

  // Chapters content
  chapters.forEach((chap) => {
    txtContent += `\n\n## ${chap.volumeTitle} - ${chap.title}\n`;
    txtContent += `--------------------------------------------------\n\n`;
    
    if (chap.paragraphs && chap.paragraphs.length > 0) {
      txtContent += chap.paragraphs.join('\n\n');
    } else {
      txtContent += `(Không có nội dung hoặc lỗi tải chương này)`;
    }
    txtContent += `\n\n`;
  });

  fs.writeFileSync(fileFullPath, txtContent, 'utf-8');
  console.log(`[Export] Đã xuất file TXT thành công: ${fileFullPath}`);
  return fileFullPath;
}
