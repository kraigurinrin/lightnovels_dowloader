/**
 * Parses chapter page source (HTML string) in browser extension context using DOMParser.
 * @param {string} htmlText 
 * @returns {object} Chapter data
 */
export function parseChapterContent(htmlText) {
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
