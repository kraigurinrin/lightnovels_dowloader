import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** Absolute path to the cli/ directory (CWD-independent). */
export const CLI_ROOT = path.resolve(__dirname, '..');

/** Supported DocLN / Hako mirror hostnames. */
export const KNOWN_MIRRORS = ['docln.net', 'docln.sbs', 'ln.hako.vn'];

const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Sanitizes a string for safe cross-platform filenames (including Windows quirks).
 * @param {string} name
 * @param {number} maxLength
 * @returns {string}
 */
export function sanitizeFilename(name, maxLength = 120) {
  let safe = String(name || '')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();

  // Windows forbids filenames ending with dots or spaces
  safe = safe.replace(/^[.\s]+|[.\s]+$/g, '');

  if (safe.length > maxLength) {
    safe = safe.slice(0, maxLength).replace(/[.\s]+$/g, '');
  }

  if (!safe || WINDOWS_RESERVED_NAMES.test(safe)) {
    safe = safe ? `_${safe}` : 'untitled';
  }

  return safe;
}

/**
 * Escapes special characters for safe HTML/XML interpolation.
 * @param {string} str
 * @returns {string}
 */
export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Escapes special characters for strict XML/XHTML.
 * @param {string} str
 * @returns {string}
 */
export function escapeXml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Parses 1-based chapter range expressions into sorted, deduplicated 0-based indices.
 * Supported forms: "1-50", "10", "10-", "-20", "1-5, 10, 20-25".
 * @param {string} rangeStr
 * @param {number} totalCount
 * @returns {number[]} 0-based indices
 */
export function parseRangeExpression(rangeStr, totalCount) {
  if (!Number.isInteger(totalCount) || totalCount <= 0) {
    throw new Error('No items available to select.');
  }

  const trimmed = String(rangeStr || '').trim();
  if (!trimmed) {
    throw new Error('Range expression cannot be empty.');
  }

  const parts = trimmed.split(',').map(p => p.trim()).filter(Boolean);
  if (parts.length === 0) {
    throw new Error(`Invalid range: "${rangeStr}"`);
  }

  const indices = new Set();

  for (const part of parts) {
    // Single number: "12"
    if (/^\d+$/.test(part)) {
      const n = parseInt(part, 10);
      if (n < 1 || n > totalCount) {
        throw new Error(`Value ${n} is out of bounds (1-${totalCount}).`);
      }
      indices.add(n - 1);
      continue;
    }

    // Range: "start-end", "start-", "-end"
    const match = part.match(/^(\d*)-(\d*)$/);
    if (!match || (!match[1] && !match[2])) {
      throw new Error(`Invalid range segment: "${part}". Use formats like 1-50, 10, 10-, -20, or 1-5,10-15.`);
    }

    const start = match[1] ? parseInt(match[1], 10) : 1;
    const end = match[2] ? parseInt(match[2], 10) : totalCount;

    if (start < 1 || end < 1) {
      throw new Error(`Range values must be >= 1 (got "${part}").`);
    }
    if (start > end) {
      throw new Error(`Range start (${start}) cannot be greater than end (${end}).`);
    }
    if (start > totalCount) {
      throw new Error(`Range start (${start}) exceeds total count (${totalCount}).`);
    }

    const clampedEnd = Math.min(end, totalCount);
    for (let i = start - 1; i < clampedEnd; i++) {
      indices.add(i);
    }
  }

  return Array.from(indices).sort((a, b) => a - b);
}

/**
 * Derives a stable, filesystem-safe cache identifier for a novel.
 * @param {string} url
 * @param {string} [title]
 * @returns {string}
 */
export function getNovelCacheId(url, title = '') {
  try {
    const parsed = new URL(url);
    const match = parsed.pathname.match(/\/truyen\/([^/]+)/);
    if (match && match[1]) {
      return sanitizeFilename(decodeURIComponent(match[1]), 80);
    }
  } catch {
    // Fall through to hash fallback
  }

  const hash = crypto.createHash('sha1').update(String(url || title)).digest('hex').slice(0, 10);
  const prefix = sanitizeFilename(title || 'novel', 40);
  return `${prefix}_${hash}`;
}

/**
 * Checks if a hostname belongs to DocLN / Hako mirrors.
 * @param {string} hostname
 * @returns {boolean}
 */
export function isDoclnMirrorHost(hostname) {
  const lower = String(hostname || '').toLowerCase();
  return KNOWN_MIRRORS.some(m => lower === m || lower.endsWith(`.${m}`));
}

/**
 * Normalizes a pasted/dropped novel URL.
 * - Trims whitespace and strips fragments/tracking params
 * - If a chapter URL (/truyen/<slug>/c123-...) is dropped, promotes it to the novel's all-chapters TOC URL (/truyen/<slug>)
 * @param {string} rawUrl
 * @returns {{ url: string, normalizedFromChapter: boolean }}
 */
export function normalizeNovelUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw new Error('URL cannot be empty.');
  }

  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed);
  let parsed;
  try {
    parsed = new URL(hasScheme ? trimmed : `https://${trimmed}`);
  } catch {
    throw new Error(`Invalid URL: "${trimmed}"`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }

  parsed.hash = '';

  let normalizedFromChapter = false;
  const chapterMatch = parsed.pathname.match(/^(\/truyen\/[^/]+)\/c\d+.*$/i);
  if (chapterMatch) {
    parsed.pathname = chapterMatch[1];
    parsed.search = '';
    normalizedFromChapter = true;
  }

  return {
    url: parsed.toString(),
    normalizedFromChapter
  };
}

/**
 * Builds an ordered list of mirror URLs to attempt for a given DocLN URL.
 * @param {string} url
 * @param {string} [mirrorMode='auto'] - 'auto' | 'original' | 'docln.sbs' | 'docln.net' | 'ln.hako.vn'
 * @returns {string[]}
 */
export function buildMirrorCandidateUrls(url, mirrorMode = 'auto') {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return [url];
  }

  if (!isDoclnMirrorHost(parsed.hostname) || mirrorMode === 'original') {
    return [parsed.toString()];
  }

  const swapHost = (host) => {
    const u = new URL(parsed.toString());
    u.hostname = host;
    return u.toString();
  };

  const candidates = [];
  const add = (candidate) => {
    if (!candidates.includes(candidate)) candidates.push(candidate);
  };

  if (mirrorMode && mirrorMode !== 'auto') {
    add(swapHost(mirrorMode));
    add(parsed.toString());
  } else {
    // 'auto': prefer the URL's original host first, then fallback mirrors
    add(parsed.toString());
  }

  for (const host of KNOWN_MIRRORS) {
    add(swapHost(host));
  }

  return candidates;
}

/**
 * Determines image file extension from Content-Type header or URL.
 * @param {string} contentType
 * @param {string} url
 * @returns {string} Extension without leading dot (e.g., 'jpg', 'png', 'webp')
 */
export function detectImageExtension(contentType = '', url = '') {
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  const mimeMap = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif',
    'image/svg+xml': 'svg',
    'image/bmp': 'bmp'
  };
  if (mimeMap[mime]) return mimeMap[mime];

  try {
    const pathname = new URL(url).pathname.toLowerCase();
    const extMatch = pathname.match(/\.(jpe?g|png|webp|gif|avif|bmp)$/);
    if (extMatch) {
      return extMatch[1] === 'jpeg' ? 'jpg' : extMatch[1];
    }
  } catch {
    // ignore URL parse error
  }

  return 'jpg';
}

/**
 * Maps an image extension to a MIME type.
 * @param {string} ext
 * @returns {string}
 */
export function extensionToMime(ext = 'jpg') {
  const normalized = String(ext).replace(/^\./, '').toLowerCase();
  const map = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    avif: 'image/avif',
    svg: 'image/svg+xml',
    bmp: 'image/bmp'
  };
  return map[normalized] || 'image/jpeg';
}
