import * as cheerio from 'cheerio';

/**
 * Resolves a potentially relative or protocol-relative URL against baseUrl.
 * @param {string|null|undefined} rawUrl
 * @param {string} baseUrl
 * @returns {string|null}
 */
function resolveUrl(rawUrl, baseUrl) {
  if (!rawUrl) return null;
  const trimmed = String(rawUrl).trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) {
    return null;
  }
  if (trimmed.startsWith('//')) {
    return `https:${trimmed}`;
  }
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return null;
  }
}

/**
 * Extracts a background-image CSS URL from an element.
 * @param {import('cheerio').Cheerio} elem
 * @param {string} baseUrl
 * @returns {string|null}
 */
function extractBackgroundImageUrl(elem, baseUrl) {
  const bg = elem.css('background-image') || '';
  const match = bg.match(/url\(['"]?([^'")]+)['"]?\)/i);
  if (match && match[1]) {
    return resolveUrl(match[1], baseUrl);
  }
  return null;
}

/**
 * Parses the novel main page to extract metadata, volumes, and chapters.
 * @param {string} html
 * @param {string} [baseUrl='https://docln.net']
 * @returns {object} Novel metadata, volumes, and flat chapter list
 */
export function parseNovelPage(html, baseUrl = 'https://docln.net') {
  const $ = cheerio.load(html);

  // Extract Title
  let title = $('.series-name a').first().text().trim() || $('.series-name').first().text().trim();
  if (!title) {
    title = $('h1').first().text().trim() || $('title').text().trim().split('-')[0].trim() || 'Untitled Novel';
  }

  // Extract Author
  let author = '';
  $('.info-item').each((_, elem) => {
    const label = $(elem).find('.info-name').text().trim();
    if (label.includes('Tác giả') || label.includes('Author')) {
      author = $(elem).find('.info-value').text().trim().replace(/\s+/g, ' ');
    }
  });
  if (!author) {
    // Other info rows hold the status or artist, so never guess from them
    author = 'Chưa rõ';
  }

  // Extract Cover Image
  let coverUrl = extractBackgroundImageUrl($('.series-cover .img-in-ratio').first(), baseUrl);
  if (!coverUrl) {
    const imgElem = $('.series-cover img').first();
    const rawCover =
      imgElem.attr('data-src') ||
      imgElem.attr('data-original') ||
      imgElem.attr('src');
    coverUrl = resolveUrl(rawCover, baseUrl);
  }

  // Extract Description
  const description =
    $('.summary-content').text().trim() ||
    $('.summary-markdown').text().trim() ||
    '';

  // Extract Volumes and Chapters
  const volumes = [];
  const chapters = [];

  $('.volume-list').each((volIdx, volElem) => {
    const $vol = $(volElem);
    const volTitle =
      $vol.find('.sect-title, .volume-title').first().text().trim().replace(/\s+/g, ' ') ||
      `Tập ${volIdx + 1}`;

    let volCoverUrl = extractBackgroundImageUrl($vol.find('.volume-cover .img-in-ratio').first(), baseUrl);
    if (!volCoverUrl) {
      const volImg = $vol.find('.volume-cover img').first();
      volCoverUrl = resolveUrl(volImg.attr('data-src') || volImg.attr('src'), baseUrl);
    }

    const volChapters = [];

    $vol.find('.list-chapters li').each((_, chapElem) => {
      const $chap = $(chapElem);
      const linkElem = $chap.find('a').first();
      const href = linkElem.attr('href');
      const chapTitle =
        linkElem.find('.chapter-name, .chapter-title').text().trim() ||
        $chap.find('.chapter-name, .chapter-title').text().trim() ||
        linkElem.text().trim();
      const time = $chap.find('.chapter-time').text().trim();

      const fullUrl = resolveUrl(href, baseUrl);
      if (fullUrl) {
        const urlMatch = fullUrl.match(/\/c(\d+)(?:-|$|\/)/);
        const chapterId = urlMatch ? urlMatch[1] : null;

        const chapterObj = {
          id: chapterId,
          index: chapters.length,
          title: chapTitle || `Chương ${chapters.length + 1}`,
          url: fullUrl,
          volumeIndex: volIdx,
          volumeTitle: volTitle,
          uploadTime: time
        };

        volChapters.push(chapterObj);
        chapters.push(chapterObj);
      }
    });

    if (volChapters.length > 0) {
      volumes.push({
        index: volumes.length,
        title: volTitle,
        coverUrl: volCoverUrl || coverUrl,
        chapters: volChapters
      });
    }
  });

  // Fallback if structured volume lists aren't found
  if (chapters.length === 0) {
    const seenUrls = new Set();
    $('a').each((_, elem) => {
      const href = $(elem).attr('href');
      if (href && /\/c\d+/.test(href) && (href.includes('/truyen/') || href.includes('/hako/'))) {
        const fullUrl = resolveUrl(href, baseUrl);
        const text = $(elem).text().trim();
        if (fullUrl && text && !seenUrls.has(fullUrl)) {
          seenUrls.add(fullUrl);
          chapters.push({
            id: fullUrl.match(/\/c(\d+)(?:-|$|\/)/)?.[1] || null,
            index: chapters.length,
            title: text,
            url: fullUrl,
            volumeIndex: 0,
            volumeTitle: 'Mục lục',
            uploadTime: ''
          });
        }
      }
    });

    if (chapters.length > 0) {
      volumes.push({
        index: 0,
        title: 'Mục lục',
        coverUrl,
        chapters: [...chapters]
      });
    }
  }

  return {
    title,
    author,
    coverUrl,
    description,
    sourceUrl: baseUrl,
    volumes,
    chapters
  };
}

/**
 * Decrypts obfuscated chapter content blocks (#chapter-c-protected) if present.
 * @param {import('cheerio').CheerioAPI} $
 * @param {import('cheerio').Cheerio} contentArea
 * @returns {boolean} True if at least one protected block was decrypted
 */
export function decryptContent($, contentArea) {
  const protectedBlocks = contentArea.find('#chapter-c-protected, [data-c][data-s]');
  if (protectedBlocks.length === 0) return false;

  let decryptedAny = false;

  protectedBlocks.each((_, el) => {
    const protectedDiv = $(el);
    const mode = protectedDiv.attr('data-s') || 'none';
    const key = protectedDiv.attr('data-k') || '';
    const cAttr = protectedDiv.attr('data-c') || '[]';

    try {
      const chunks = JSON.parse(cAttr);
      if (!Array.isArray(chunks) || chunks.length === 0) return;

      chunks.sort(
        (a, b) => parseInt(String(a).substring(0, 4), 10) - parseInt(String(b).substring(0, 4), 10)
      );

      const decryptedParts = [];
      for (let r = 0; r < chunks.length; r++) {
        const payload = String(chunks[r]).substring(4);
        let decrypted = '';

        if (mode === 'xor_shuffle') {
          const bytes = Buffer.from(payload, 'base64');
          if (key.length > 0) {
            const temp = Buffer.alloc(bytes.length);
            for (let i = 0; i < bytes.length; i++) {
              temp[i] = bytes[i] ^ key.charCodeAt(i % key.length);
            }
            decrypted = temp.toString('utf-8');
          } else {
            decrypted = bytes.toString('utf-8');
          }
        } else if (mode === 'base64_reverse') {
          const reversed = payload.split('').reverse().join('');
          decrypted = Buffer.from(reversed, 'base64').toString('utf-8');
        } else {
          decrypted = Buffer.from(payload, 'base64').toString('utf-8');
        }

        decryptedParts.push(decrypted);
      }

      protectedDiv.replaceWith(decryptedParts.join(''));
      decryptedAny = true;
    } catch (err) {
      console.error('[Parser Warning] Failed to decrypt chapter content:', err.message);
    }
  });

  return decryptedAny;
}

/**
 * Parses a chapter page to extract clean title, paragraphs, HTML, and normalized images.
 * @param {string} html
 * @param {string} [baseUrl='https://docln.net']
 * @returns {object} Chapter content (title, volumeTitle, paragraphs, htmlContent, images)
 */
export function parseChapterPage(html, baseUrl = 'https://docln.net') {
  if (typeof html !== 'string' || !html.trim()) {
    throw new Error('Chapter HTML is empty.');
  }

  const $ = cheerio.load(html);

  // Extract Title
  let title =
    $('.chapter-name').first().text().trim() ||
    $('.chapter-title').first().text().trim() ||
    $('.title-input').val();
  if (!title) {
    title =
      $('h2').first().text().trim() ||
      $('h1').first().text().trim() ||
      $('title').text().trim().split('-')[0].trim() ||
      'Untitled Chapter';
  }

  // Extract Volume Title
  const volumeTitle =
    $('.series-name').first().text().trim() ||
    $('.title-top a').first().text().trim() ||
    '';

  // Content selector: div#chapter-content or div.long-text
  const contentArea = $('#chapter-content, .long-text').first();
  if (!contentArea.length) {
    throw new Error('Chapter content container not found (expected #chapter-content or .long-text).');
  }

  // Decrypt content if obfuscated
  decryptContent($, contentArea);

  // Remove unwanted non-content elements first so ad pixels/scripts aren't scraped
  contentArea.find('script, style, iframe, ins, .ads, .note-icon, noscript').remove();

  // Extract & normalize images (promote lazy-loaded data-src / data-original onto src)
  const images = [];
  contentArea.find('img').each((i, elem) => {
    const $img = $(elem);
    const srcAttr = $img.attr('src');
    const lazySrc = $img.attr('data-src') || $img.attr('data-original') || $img.attr('data-lazy-src');

    // Prefer lazy source if src is missing or a data: placeholder
    const preferredRaw =
      srcAttr && !srcAttr.trim().startsWith('data:')
        ? srcAttr
        : lazySrc || srcAttr;

    const resolvedSrc = resolveUrl(preferredRaw, baseUrl);
    if (resolvedSrc) {
      $img.attr('src', resolvedSrc);
      $img.removeAttr('data-src');
      $img.removeAttr('data-original');
      $img.removeAttr('data-lazy-src');
      $img.removeAttr('loading');

      images.push({
        index: images.length,
        originalSrc: resolvedSrc,
        alt: ($img.attr('alt') || '').trim()
      });
    } else if (!srcAttr || srcAttr.trim().startsWith('data:')) {
      // Remove broken placeholder images with no real URL
      $img.remove();
    }
  });

  // Extract paragraphs
  const paragraphs = [];
  contentArea.find('p').each((_, elem) => {
    const text = $(elem).text().trim();
    if (text) {
      paragraphs.push(text);
    }
  });

  // Fallback if no <p> tags found (e.g. div/br formatted chapters)
  if (paragraphs.length === 0) {
    const rawText = contentArea.text().trim();
    if (rawText) {
      paragraphs.push(
        ...rawText
          .split('\n')
          .map(p => p.trim())
          .filter(Boolean)
      );
    }
  }

  const cleanHtml = contentArea.html()?.trim() || '';

  return {
    title,
    volumeTitle,
    paragraphs,
    htmlContent: cleanHtml,
    images
  };
}
