import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { CLI_ROOT } from './utils.js';

export const DEFAULT_CACHE_DIR = path.join(CLI_ROOT, '.cache');

/**
 * Computes a stable chapter cache key.
 * @param {object} chapter
 * @returns {string}
 */
export function getChapterCacheKey(chapter) {
  if (chapter?.id) return `c_${chapter.id}`;
  if (chapter?.url) {
    try {
      return `path_${new URL(chapter.url).pathname}`;
    } catch {
      return `url_${chapter.url}`;
    }
  }
  return `idx_${chapter?.index ?? 0}`;
}

/**
 * Returns the directory path for a specific novel's cache.
 * @param {string} novelId
 * @param {string} [cacheRoot=DEFAULT_CACHE_DIR]
 * @returns {string}
 */
export function getNovelCacheDir(novelId, cacheRoot = DEFAULT_CACHE_DIR) {
  const root = path.resolve(cacheRoot);
  const dir = path.resolve(root, String(novelId || ''));
  // Must be a direct child of the cache root: clearCache deletes this path recursively
  if (path.dirname(dir) !== root || dir === root) {
    const err = new Error('Invalid novel cache ID.');
    err.statusCode = 400;
    throw err;
  }
  return dir;
}

/**
 * Loads cached novel metadata and downloaded chapters.
 * @param {string} novelId
 * @param {string} [cacheRoot=DEFAULT_CACHE_DIR]
 * @returns {object}
 */
export function loadNovelCache(novelId, cacheRoot = DEFAULT_CACHE_DIR) {
  const cacheFile = path.join(getNovelCacheDir(novelId, cacheRoot), 'novel.json');
  try {
    if (fs.existsSync(cacheFile)) {
      const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf-8'));
      if (parsed && typeof parsed === 'object') {
        parsed.chapters = parsed.chapters || {};
        return parsed;
      }
    }
  } catch (err) {
    console.warn(`[Cache] Warning: could not read cache for ${novelId}: ${err.message}`);
  }

  return {
    novelId,
    updatedAt: null,
    metadata: null,
    chapters: {}
  };
}

/**
 * Atomically saves novel cache to disk.
 * @param {string} novelId
 * @param {object} cacheData
 * @param {string} [cacheRoot=DEFAULT_CACHE_DIR]
 */
export function saveNovelCache(novelId, cacheData, cacheRoot = DEFAULT_CACHE_DIR) {
  const dir = getNovelCacheDir(novelId, cacheRoot);
  fs.mkdirSync(dir, { recursive: true });
  const cacheFile = path.join(dir, 'novel.json');
  const tempFile = `${cacheFile}.tmp`;

  const payload = {
    ...cacheData,
    novelId,
    updatedAt: new Date().toISOString()
  };

  fs.writeFileSync(tempFile, JSON.stringify(payload), 'utf-8');
  fs.renameSync(tempFile, cacheFile);
}

/**
 * Returns a successfully cached chapter entry, or null if missing or previously failed.
 * @param {object} cache
 * @param {object} chapter
 * @returns {object|null}
 */
export function getCachedChapter(cache, chapter) {
  if (!cache || !cache.chapters) return null;
  const key = getChapterCacheKey(chapter);
  const entry = cache.chapters[key];
  if (!entry || entry.failed) return null;
  return entry;
}

/**
 * Stores a chapter result in the cache object (in memory; call saveNovelCache to persist).
 * @param {object} cache
 * @param {object} chapter
 * @param {object} data
 */
export function setCachedChapter(cache, chapter, data) {
  if (!cache.chapters) cache.chapters = {};
  const key = getChapterCacheKey(chapter);
  // A failed re-download must not replace a good copy
  if (data.failed && cache.chapters[key] && !cache.chapters[key].failed) return;
  cache.chapters[key] = {
    id: chapter.id || null,
    url: chapter.url,
    title: data.title || chapter.title,
    volumeTitle: chapter.volumeTitle || data.volumeTitle || '',
    paragraphs: data.paragraphs || [],
    htmlContent: data.htmlContent || '',
    images: data.images || [],
    failed: Boolean(data.failed),
    error: data.error || null,
    fetchedAt: new Date().toISOString()
  };
}

/**
 * Returns a hashed filename prefix for an image URL.
 * @param {string} imageUrl
 * @returns {string}
 */
function hashImageUrl(imageUrl) {
  return crypto.createHash('sha1').update(String(imageUrl)).digest('hex').slice(0, 16);
}

/**
 * Looks up an already-cached local image path for the given URL.
 * @param {string} novelId
 * @param {string} imageUrl
 * @param {string} [cacheRoot=DEFAULT_CACHE_DIR]
 * @returns {string|null}
 */
export function findCachedImage(novelId, imageUrl, cacheRoot = DEFAULT_CACHE_DIR) {
  const imgDir = path.join(getNovelCacheDir(novelId, cacheRoot), 'images');
  if (!fs.existsSync(imgDir)) return null;

  const prefix = `${hashImageUrl(imageUrl)}.`;
  try {
    const match = fs.readdirSync(imgDir).find(f => f.startsWith(prefix) && !f.endsWith('.tmp'));
    return match ? path.join(imgDir, match) : null;
  } catch {
    return null;
  }
}

/**
 * Saves an image buffer to the novel's local image cache.
 * @param {string} novelId
 * @param {string} imageUrl
 * @param {Buffer} buffer
 * @param {string} ext
 * @param {string} [cacheRoot=DEFAULT_CACHE_DIR]
 * @returns {string} Absolute path to saved image
 */
export function saveCachedImage(novelId, imageUrl, buffer, ext = 'jpg', cacheRoot = DEFAULT_CACHE_DIR) {
  const imgDir = path.join(getNovelCacheDir(novelId, cacheRoot), 'images');
  fs.mkdirSync(imgDir, { recursive: true });

  const cleanExt = String(ext || 'jpg').replace(/^\./, '').toLowerCase();
  const filename = `${hashImageUrl(imageUrl)}.${cleanExt}`;
  const fullPath = path.join(imgDir, filename);
  const tempPath = `${fullPath}.tmp`;

  fs.writeFileSync(tempPath, buffer);
  fs.renameSync(tempPath, fullPath);
  return fullPath;
}

// Summaries keyed by cache file; reused until the file changes, since each can be many MB
const summaryCache = new Map();

/**
 * Lists all cached novels with summary counts.
 * @param {string} [cacheRoot=DEFAULT_CACHE_DIR]
 * @returns {Array<{novelId: string, title: string, url: string, cachedCount: number, failedCount: number, updatedAt: string}>}
 */
export function listCachedNovels(cacheRoot = DEFAULT_CACHE_DIR) {
  if (!fs.existsSync(cacheRoot)) return [];
  const entries = fs.readdirSync(cacheRoot, { withFileTypes: true });
  const results = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const cacheFile = path.join(cacheRoot, entry.name, 'novel.json');
    try {
      const stat = fs.statSync(cacheFile);
      const stamp = `${stat.mtimeMs}:${stat.size}`;
      const known = summaryCache.get(cacheFile);
      if (known?.stamp === stamp) {
        results.push(known.summary);
        continue;
      }
      const data = JSON.parse(fs.readFileSync(cacheFile, 'utf-8'));
      const chapters = Object.values(data.chapters || {});
      const cachedCount = chapters.filter(c => !c.failed).length;
      const failedCount = chapters.filter(c => c.failed).length;
      const summary = {
        novelId: entry.name,
        title: data.metadata?.title || entry.name,
        url: data.metadata?.sourceUrl || '',
        cachedCount,
        failedCount,
        updatedAt: data.updatedAt || ''
      };
      summaryCache.set(cacheFile, { stamp, summary });
      results.push(summary);
    } catch {
      // Skip missing or corrupted cache entry
    }
  }

  return results.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

/**
 * Clears cache for a specific novel or all novels.
 * @param {string|null} [novelId=null] - If null, clears entire cache directory
 * @param {string} [cacheRoot=DEFAULT_CACHE_DIR]
 */
export function clearCache(novelId = null, cacheRoot = DEFAULT_CACHE_DIR) {
  const target = novelId ? getNovelCacheDir(novelId, cacheRoot) : cacheRoot;
  if (fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true });
  }
}
