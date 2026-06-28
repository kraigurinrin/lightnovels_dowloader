import fs from 'fs';
import path from 'path';
import epub from 'epub-gen-memory';

const epubGen = typeof epub === 'function' ? epub : epub.default;

/**
 * Exports novel data to an EPUB file.
 * @param {object} novelMetadata 
 * @param {Array<object>} chapters 
 * @param {string} outputPath 
 */
export async function exportToEpub(novelMetadata, chapters, outputPath) {
  const safeTitle = novelMetadata.title.replace(/[\\/:*?"<>|]/g, '_');
  const filename = `${safeTitle}.epub`;
  const fileFullPath = path.join(outputPath, filename);

  const epubContent = chapters.map((chap, idx) => {
    let bodyHtml = '';
    if (chap.htmlContent) {
      bodyHtml = chap.htmlContent;
    } else if (chap.paragraphs) {
      bodyHtml = chap.paragraphs.map(p => `<p>${p}</p>`).join('');
    }

    return {
      title: `${chap.volumeTitle} - ${chap.title}`,
      author: novelMetadata.author,
      content: `<h2>${chap.title}</h2><br>${bodyHtml}`
    };
  });

  const getOptions = (includeCover) => {
    const opts = {
      title: novelMetadata.title,
      author: novelMetadata.author,
      publisher: 'DocLN Downloader'
    };
    if (includeCover && novelMetadata.coverUrl) {
      opts.cover = novelMetadata.coverUrl;
    }
    return opts;
  };

  try {
    const buffer = await epubGen(getOptions(true), epubContent);
    fs.writeFileSync(fileFullPath, buffer);
    console.log(`[Export] Đã xuất file EPUB thành công: ${fileFullPath}`);
    return fileFullPath;
  } catch (err) {
    console.error('[Export Error] Không thể tạo file EPUB:', err.message || err);
    
    // Retry without cover if cover downloading failed (CORS or Cloudflare protection blocking cover fetch)
    if (novelMetadata.coverUrl) {
      console.log('[Export] Đang thử lại không kèm ảnh bìa...');
      try {
        const buffer = await epubGen(getOptions(false), epubContent);
        fs.writeFileSync(fileFullPath, buffer);
        console.log(`[Export] Đã xuất file EPUB (không bìa) thành công: ${fileFullPath}`);
        return fileFullPath;
      } catch (retryErr) {
        console.error('[Export Error] Thử lại tạo EPUB thất bại:', retryErr.message || retryErr);
        throw retryErr;
      }
    } else {
      throw err;
    }
  }
}
