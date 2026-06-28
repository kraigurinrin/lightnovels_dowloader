import * as cheerio from 'cheerio';

/**
 * Parses the novel main page to extract metadata and chapters.
 * @param {string} html 
 * @param {string} baseUrl
 * @returns {object} Novel metadata and chapter list
 */
export function parseNovelPage(html, baseUrl = 'https://docln.net') {
  const $ = cheerio.load(html);
  
  // Extract Title
  let title = $('.series-name a').text().trim() || $('.series-name').text().trim();
  if (!title) {
    title = $('h1').text().trim() || $('title').text().trim().split('-')[0].trim();
  }

  // Extract Author
  let author = '';
  $('.info-item').each((_, elem) => {
    const label = $(elem).find('.info-name').text().trim();
    if (label.includes('Tác giả') || label.includes('Author')) {
      author = $(elem).find('.info-value').text().trim();
    }
  });
  if (!author) {
    author = $('.info-value a').first().text().trim() || 'Chưa rõ';
  }

  // Extract Cover Image
  let coverUrl = $('.series-cover .img-in-ratio').css('background-image');
  if (coverUrl) {
    const match = coverUrl.match(/url\("?(.+?)"?\)/);
    coverUrl = match ? match[1] : null;
  } else {
    coverUrl = $('.series-cover img').attr('src') || $('.series-cover img').attr('data-src');
  }
  
  if (coverUrl && coverUrl.startsWith('//')) {
    coverUrl = 'https:' + coverUrl;
  } else if (coverUrl && !coverUrl.startsWith('http')) {
    coverUrl = new URL(coverUrl, baseUrl).toString();
  }

  // Extract Description
  const description = $('.summary-content').text().trim() || $('.summary-markdown').text().trim();

  // Extract Volume and Chapters
  const volumes = [];
  const chapters = [];

  // Docln has sections (.volume-list) or similar
  // Each volume has chapters
  $('.volume-list, section.volume-list').each((volIdx, volElem) => {
    const volTitle = $(volElem).find('.sect-title, .volume-title').text().trim().replace(/\n/g, ' ').replace(/\s+/g, ' ');
    
    $(volElem).find('.list-chapters li').each((chapIdx, chapElem) => {
      const linkElem = $(chapElem).find('a');
      const href = linkElem.attr('href');
      const chapTitle = linkElem.find('.chapter-name, .chapter-title').text().trim() || linkElem.text().trim();
      const time = $(chapElem).find('.chapter-time').text().trim();

      if (href) {
        const fullUrl = href.startsWith('http') ? href : new URL(href, baseUrl).toString();
        
        // Extract IDs for sequence matching
        const urlMatch = href.match(/\/c(\d+)-/);
        const chapterId = urlMatch ? urlMatch[1] : null;

        chapters.push({
          id: chapterId,
          title: chapTitle,
          url: fullUrl,
          volumeTitle: volTitle || `Tập ${volIdx + 1}`,
          uploadTime: time
        });
      }
    });
  });

  // Fallback if structured volume lists aren't found
  if (chapters.length === 0) {
    $('a').each((_, elem) => {
      const href = $(elem).attr('href');
      if (href && href.includes('/c') && (href.includes('/truyen/') || href.includes('/hako/'))) {
        const fullUrl = href.startsWith('http') ? href : new URL(href, baseUrl).toString();
        const text = $(elem).text().trim();
        if (text && !chapters.some(c => c.url === fullUrl)) {
          chapters.push({
            id: href.match(/\/c(\d+)-/)?.[1] || null,
            title: text,
            url: fullUrl,
            volumeTitle: 'Mục lục'
          });
        }
      }
    });
  }

  return {
    title,
    author,
    coverUrl,
    description,
    chapters
  };
}

/**
 * Parses a chapter page to extract content and title.
 * @param {string} html 
 * @returns {object} Chapter content (text, html, image list)
 */
export function parseChapterPage(html) {
  const $ = cheerio.load(html);

  // Extract Title
  let title = $('.chapter-name').text().trim() || $('.chapter-title').text().trim() || $('.title-input').val();
  if (!title) {
    title = $('h2').text().trim() || $('h1').text().trim() || $('title').text().trim().split('-')[0].trim();
  }

  // Extract Volume Title
  let volumeTitle = $('.series-name').text().trim() || $('.title-top a').text().trim();

  // Content selector: div#chapter-content or div.long-text
  const contentArea = $('#chapter-content, .long-text').first();
  
  if (!contentArea.length) {
    throw new Error('Không tìm thấy vùng nội dung chương (selector: #chapter-content or .long-text).');
  }

  // Extract Images in chapter
  const images = [];
  contentArea.find('img').each((i, elem) => {
    let src = $(elem).attr('src') || $(elem).attr('data-src') || $(elem).attr('data-original');
    if (src) {
      if (src.startsWith('//')) src = 'https:' + src;
      images.push({
        index: i,
        originalSrc: src,
        filename: `img_${i}.jpg` // we can save as local filename later
      });
      // Set a marker for exporter to replace with local filename
      $(elem).attr('data-local-src', `img_${i}.jpg`);
    }
  });

  // Clean elements we don't want
  contentArea.find('script, style, iframe, ins, .ads, .note-icon').remove();

  // Extract paragraphs
  const paragraphs = [];
  contentArea.find('p').each((_, elem) => {
    const text = $(elem).text().trim();
    if (text) {
      paragraphs.push(text);
    }
  });

  // If no paragraphs found (sometimes they use div/br)
  if (paragraphs.length === 0) {
    const rawText = contentArea.text().trim();
    if (rawText) {
      paragraphs.push(...rawText.split('\n').map(p => p.trim()).filter(Boolean));
    }
  }

  // Get raw/clean HTML for markdown/html exporters
  const cleanHtml = contentArea.html() || '';

  return {
    title,
    volumeTitle,
    paragraphs,
    htmlContent: cleanHtml,
    images
  };
}
