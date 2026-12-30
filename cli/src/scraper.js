import axios from 'axios';
import fs from 'fs';
import path from 'path';
import cliProgress from 'cli-progress';
import { parseNovelPage, parseChapterPage } from './parser.js';
import { getCookieHeader, hasSavedSession } from './session.js';
import {
  CLI_ROOT,
  sanitizeFilename,
  parseRangeExpression,
  getNovelCacheId,
  buildMirrorCandidateUrls,
  isDoclnMirrorHost,
  normalizeNovelUrl,
  detectImageExtension,
  extensionToMime
} from './utils.js';
import {
  loadNovelCache,
  saveNovelCache,
  getCachedChapter,
  setCachedChapter,
  findCachedImage,
  saveCachedImage
} from './cache.js';
import { exportToEpub } from './exporters/epub.js';
import { exportToTxt } from './exporters/txt.js';
import { exportToHtml } from './exporters/html.js';
import { exportToMarkdown } from './exporters/markdown.js';
import './rate-limiter.js';

export const DEFAULT_OUTPUT_DIR = path.join(CLI_ROOT, 'downloads');
const DEFAULT_CONCURRENCY = 5;
const CACHE_SAVE_INTERVAL_MS = 3000;
// One pace for all workers, jobs and mirrors in this process
const doclnLimiter = new globalThis.DoclnRateLimiter();

/**
 * Default HTTP headers mimicking a modern Edge browser.
 */
export const DEFAULT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
  'Accept-Encoding': 'gzip, deflate, br',
  Connection: 'keep-alive',
  'Upgrade-Insecure-Requests': '1'
};

const CLOUDFLARE_MARKERS = [
  'Just a moment',
  'Checking your browser',
  'cf-browser-verification',
  'challenges.cloudflare.com',
  'Attention Required! | Cloudflare',
  '_cf_chl_opt'
];

/**
 * Detects whether an HTTP response body/status is a Cloudflare challenge page.
 * @param {unknown} body
 * @param {number} [status]
 * @returns {boolean}
 */
export function isCloudflareChallenge(body, status = 200) {
  if (typeof body !== 'string') return false;
  const hasMarker = CLOUDFLARE_MARKERS.some(marker => body.includes(marker));
  if (hasMarker) return true;
  if ((status === 403 || status === 503) && body.toLowerCase().includes('cloudflare')) {
    return true;
  }
  return false;
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return null;
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, 60000);
  }
  const dateMs = Date.parse(String(headerVal));
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) return Math.min(diff, 60000);
  }
  return null;
}

function createAbortError() {
  const err = new Error('Download cancelled.');
  err.code = 'ABORT_ERR';
  err.name = 'AbortError';
  return err;
}

function checkAborted(signal) {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

function sleep(ms, signal = null) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Fetches a single URL with retries and proper 429 & Cloudflare handling.
 * @param {string} targetUrl
 * @param {object} [opts]
 * @returns {Promise<string>}
 */
export async function fetchUrlWithRetries(targetUrl, opts = {}) {
  const { retries = 3, httpClient = axios, sleepFn = sleep, signal = null, silent = false } = opts;

  // Injected clients (tests) are not talking to DocLN, so they are not paced by default
  const { limiter = httpClient === axios && isDoclnMirrorHost(new URL(targetUrl).hostname) ? doclnLimiter : null } = opts;

  const headers = { ...DEFAULT_HEADERS };
  const cookieHeader = getCookieHeader(targetUrl);
  if (cookieHeader) {
    headers.Cookie = cookieHeader;
  }

  let maxAttempts = Math.max(1, retries);
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    checkAborted(signal);
    await limiter?.acquire((ms) => sleepFn(ms, signal));
    try {
      const response = await httpClient.get(targetUrl, {
        headers,
        timeout: 15000,
        maxRedirects: 5,
        responseType: 'text',
        decompress: true,
        signal: signal || undefined
      });

      if (isCloudflareChallenge(response.data, response.status)) {
        const cfErr = new Error('CLOUDFLARE_BLOCKED');
        cfErr.code = 'CLOUDFLARE_BLOCKED';
        throw cfErr;
      }

      if (typeof response.data !== 'string' || !response.data.trim()) {
        throw new Error('Empty response received from server.');
      }

      return response.data;
    } catch (err) {
      if (signal?.aborted || err.code === 'ERR_CANCELED' || err.code === 'ABORT_ERR') {
        throw createAbortError();
      }
      lastError = err;

      // Check Cloudflare challenge on rejected non-2xx responses (403 / 503) too
      const status = err.response?.status;
      const errBody = err.response?.data;
      if (err.code === 'CLOUDFLARE_BLOCKED' || isCloudflareChallenge(errBody, status)) {
        const cfErr = new Error(
          'Blocked by Cloudflare. Import fresh cookies (including HttpOnly cf_clearance) ' +
          'from Cookie-Editor JSON, DevTools Application > Cookies, or Network Cookie header.'
        );
        cfErr.code = 'CLOUDFLARE_BLOCKED';
        throw cfErr;
      }

      const isRateLimit = status === 429;
      if (isRateLimit) {
        maxAttempts = Math.max(maxAttempts, 5);
      }

      // Do not waste retries on permanent client errors like 404
      if (status && status >= 400 && status < 500 && status !== 429 && status !== 408) {
        throw new Error(`HTTP ${status} while fetching ${targetUrl}`);
      }

      if (attempt < maxAttempts) {
        const retryAfterMs = isRateLimit ? parseRetryAfterMs(err.response?.headers?.['retry-after']) : null;
        const baseWait = retryAfterMs ?? (isRateLimit ? attempt * 4000 : attempt * 1000);
        const jitter = Math.floor(Math.random() * 1200);
        const wait = baseWait + jitter;
        if (isRateLimit) limiter?.pause(baseWait);

        if (!silent) {
          if (isRateLimit) {
            console.warn(
              `\n[Rate Limit] Hit 429 for ${targetUrl}. Backing off ${wait}ms (attempt ${attempt}/${maxAttempts})...`
            );
          } else {
            console.warn(
              `\n[Retry] Failed to fetch ${targetUrl} (${err.message}). Retrying in ${wait}ms (attempt ${attempt}/${maxAttempts})...`
            );
          }
        }

        await sleepFn(wait, signal);
      }
    }
  }

  throw new Error(`Failed to fetch page after ${maxAttempts} attempts: ${lastError?.message || 'Unknown error'}`);
}

/**
 * Fetches a page with configurable mirror preference and automatic fallback across DocLN mirrors.
 * @param {string} url
 * @param {object} [opts]
 * @returns {Promise<{ html: string, finalUrl: string, host: string }>}
 */
export async function fetchPage(url, opts = {}) {
  const { mirror = 'auto', retries = 3, httpClient = axios, sleepFn = sleep, signal = null, silent = false } = opts;
  const candidates = buildMirrorCandidateUrls(url, mirror);
  let lastErr = null;

  for (let i = 0; i < candidates.length; i++) {
    checkAborted(signal);
    const candidate = candidates[i];
    try {
      // With another mirror to try, move on at once instead of retrying a dead one
      const attempts = i < candidates.length - 1 ? 1 : retries;
      const html = await fetchUrlWithRetries(candidate, { retries: attempts, httpClient, sleepFn, signal, silent });
      let host = '';
      try {
        host = new URL(candidate).hostname;
      } catch {
        host = '';
      }
      return { html, finalUrl: candidate, host };
    } catch (err) {
      if (err.code === 'ABORT_ERR') throw err;
      lastErr = err;
      if (i < candidates.length - 1 && !silent) {
        console.warn(`\n[Mirror] ${candidate} failed (${err.code || err.message}). Trying fallback mirror ${candidates[i + 1]}...`);
      }
    }
  }

  throw lastErr;
}

/**
 * Fetches and parses a novel's TOC metadata without downloading chapters.
 * @param {string} rawUrl
 * @param {object} [opts]
 * @returns {Promise<{ novelId: string, novelData: object, finalUrl: string, host: string, normalizedFromChapter: boolean, cachedCount: number }>}
 */
export async function inspectNovel(rawUrl, opts = {}) {
  const { mirror = 'auto', signal = null, silent = true } = opts;
  const { url, normalizedFromChapter } = normalizeNovelUrl(rawUrl);
  const { html, finalUrl, host } = await fetchPage(url, { mirror, signal, silent });
  const novelData = parseNovelPage(html, finalUrl);
  const novelId = getNovelCacheId(finalUrl, novelData.title);

  const cache = loadNovelCache(novelId);
  const cachedCount = novelData.chapters.filter(c => Boolean(getCachedChapter(cache, c))).length;

  return {
    novelId,
    novelData,
    finalUrl,
    host,
    normalizedFromChapter,
    cachedCount
  };
}

/**
 * Downloads a single image asset with browser headers + Referer + Cookie and caches it locally.
 */
async function downloadImageAsset(imageUrl, novelId, refererUrl, opts = {}) {
  const { useCache = true, httpClient = axios, signal = null } = opts;

  if (!imageUrl || !imageUrl.startsWith('http')) return null;
  checkAborted(signal);

  if (useCache) {
    const cached = findCachedImage(novelId, imageUrl);
    if (cached) {
      const ext = path.extname(cached).replace(/^\./, '') || 'jpg';
      return { localPath: cached, ext, mime: extensionToMime(ext) };
    }
  }

  const headers = {
    'User-Agent': DEFAULT_HEADERS['User-Agent'],
    Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    'Accept-Language': DEFAULT_HEADERS['Accept-Language']
  };

  if (refererUrl) {
    try {
      headers.Referer = new URL(refererUrl).origin + '/';
    } catch {
      // ignore invalid referer
    }
  }

  const cookieHeader = getCookieHeader(imageUrl);
  if (cookieHeader) {
    headers.Cookie = cookieHeader;
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    checkAborted(signal);
    try {
      const res = await httpClient.get(imageUrl, {
        headers,
        timeout: 20000,
        maxRedirects: 5,
        responseType: 'arraybuffer',
        decompress: true,
        signal: signal || undefined
      });

      const contentType = String(res.headers?.['content-type'] || '');
      const buffer = Buffer.from(res.data);

      if (buffer.length === 0 || contentType.includes('text/html')) {
        return null;
      }
      const headSnippet = buffer.subarray(0, 32).toString('utf-8').trim().toLowerCase();
      if (headSnippet.startsWith('<!doctype') || headSnippet.startsWith('<html')) {
        return null;
      }

      const ext = detectImageExtension(contentType, imageUrl);
      const localPath = saveCachedImage(novelId, imageUrl, buffer, ext);
      return { localPath, ext, mime: extensionToMime(ext) };
    } catch (err) {
      if (signal?.aborted || err.code === 'ERR_CANCELED' || err.code === 'ABORT_ERR') {
        throw createAbortError();
      }
      if (attempt < 2) {
        await sleep(800, signal);
      }
    }
  }

  return null;
}

/**
 * Downloads cover images and chapter illustrations concurrently into the local cache.
 */
async function downloadNovelImages(novelData, chapters, novelId, opts = {}) {
  const { concurrency = 5, useCache = true, signal = null, silent = false, onProgress = null, volumeCovers = false } = opts;
  const assetMap = new Map();

  const queue = [];
  const seen = new Set();

  const enqueue = (imgUrl, referer) => {
    if (!imgUrl || !imgUrl.startsWith('http') || seen.has(imgUrl)) return;
    seen.add(imgUrl);
    queue.push({ url: imgUrl, referer });
  };

  enqueue(novelData.coverUrl, novelData.sourceUrl);
  if (volumeCovers) {
    // Only split exports use volume covers, and only for the selected volumes
    for (const volIdx of new Set(chapters.map(c => c.volumeIndex))) {
      enqueue(novelData.volumes?.[volIdx]?.coverUrl, novelData.sourceUrl);
    }
  }
  for (const chap of chapters) {
    for (const img of chap.images || []) {
      enqueue(img.originalSrc, chap.url || novelData.sourceUrl);
    }
  }

  if (queue.length === 0) return assetMap;

  if (!silent) {
    console.log(`\n[Images] Downloading ${queue.length} image(s) for offline embedding...`);
  }

  onProgress?.({
    phase: 'images',
    message: `Downloading ${queue.length} image(s)...`,
    imagesDone: 0,
    imagesTotal: queue.length,
    imagesOk: 0
  });

  let imgBar = null;
  if (!silent) {
    imgBar = new cliProgress.SingleBar(
      {
        format: 'Images:      [{bar}] {percentage}% | {value}/{total} | ok: {ok}',
        hideCursor: true,
        barsize: 30
      },
      cliProgress.Presets.shades_classic
    );
    imgBar.start(queue.length, 0, { ok: 0 });
  }

  let nextIdx = 0;
  let done = 0;
  let okCount = 0;

  async function worker() {
    while (nextIdx < queue.length) {
      checkAborted(signal);
      const idx = nextIdx++;
      const item = queue[idx];
      const asset = await downloadImageAsset(item.url, novelId, item.referer, { useCache, signal });
      if (asset) {
        assetMap.set(item.url, asset);
        okCount++;
      }
      done++;
      imgBar?.update(done, { ok: okCount });
      onProgress?.({
        phase: 'images',
        message: `Embedding images (${done}/${queue.length})...`,
        imagesDone: done,
        imagesTotal: queue.length,
        imagesOk: okCount
      });
    }
  }

  try {
    const workers = [];
    for (let i = 0; i < Math.min(concurrency, queue.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);
  } finally {
    imgBar?.stop();
  }

  const failedImgs = queue.length - okCount;
  if (!silent) {
    console.log(`[Images] Cached ${okCount}/${queue.length} image(s)${failedImgs > 0 ? ` (${failedImgs} skipped)` : ''}.`);
  }

  return assetMap;
}

/**
 * Downloads a batch of chapters concurrently with caching, cancellation, and progress callbacks.
 */
async function downloadChaptersBatch(chapters, opts) {
  const {
    concurrency,
    mirror,
    cache,
    novelId,
    useCache,
    progressBar = null,
    startOffset = 0,
    signal = null,
    silent = false,
    onProgress = null,
    phase = 'downloading'
  } = opts;

  const results = new Array(chapters.length);
  let nextIndex = 0;
  let completed = 0;
  let cachedCount = 0;
  let failedCount = 0;
  let dirtySinceSave = 0;
  let lastSaveAt = Date.now();
  let preferredMirror = mirror;

  async function worker() {
    while (nextIndex < chapters.length) {
      checkAborted(signal);
      const idx = nextIndex++;
      const chap = chapters[idx];

      if (useCache) {
        const cached = getCachedChapter(cache, chap);
        if (cached) {
          results[idx] = {
            ...chap,
            paragraphs: cached.paragraphs,
            htmlContent: cached.htmlContent,
            images: cached.images || [],
            failed: false,
            fromCache: true
          };
          completed++;
          cachedCount++;
          progressBar?.update(startOffset + completed, { chapterTitle: `[cached] ${chap.title}` });
          onProgress?.({
            phase,
            current: startOffset + completed,
            total: chapters.length,
            chapterTitle: chap.title,
            fromCache: true,
            cachedCount,
            failedCount
          });
          continue;
        }
      }

      try {
        const { html, finalUrl, host } = await fetchPage(chap.url, {
          mirror: preferredMirror,
          signal,
          silent
        });
        if (preferredMirror === 'auto' && host) {
          preferredMirror = host;
        }
        const parsed = parseChapterPage(html, finalUrl);

        const chapterResult = {
          ...chap,
          paragraphs: parsed.paragraphs,
          htmlContent: parsed.htmlContent,
          images: parsed.images,
          failed: false,
          fromCache: false
        };

        results[idx] = chapterResult;
        setCachedChapter(cache, chap, chapterResult);
        dirtySinceSave++;
      } catch (err) {
        if (err.code === 'ABORT_ERR') throw err;
        failedCount++;
        if (!silent) {
          console.error(`\n[Error] Failed to download chapter "${chap.title}": ${err.message}`);
        }
        const failedResult = {
          ...chap,
          paragraphs: [`[Error] Could not download this chapter: ${err.message}`],
          htmlContent: `<p><strong>[Error] Could not download this chapter.</strong></p>`,
          images: [],
          failed: true,
          error: err.message
        };
        results[idx] = failedResult;
        setCachedChapter(cache, chap, failedResult);
        dirtySinceSave++;
      }

      // Each save rewrites the whole novel, so limit by time rather than by chapter count
      if (Date.now() - lastSaveAt >= CACHE_SAVE_INTERVAL_MS) {
        dirtySinceSave = 0;
        lastSaveAt = Date.now();
        saveNovelCache(novelId, cache);
      }

      completed++;
      progressBar?.update(startOffset + completed, { chapterTitle: chap.title });
      onProgress?.({
        phase,
        current: startOffset + completed,
        total: chapters.length,
        chapterTitle: chap.title,
        fromCache: false,
        cachedCount,
        failedCount
      });
    }
  }

  try {
    const workers = [];
    for (let i = 0; i < Math.min(concurrency, chapters.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);
  } finally {
    if (dirtySinceSave > 0) {
      saveNovelCache(novelId, cache);
    }
  }

  return results;
}

/**
 * Exports a single novel (or volume slice) to all requested formats.
 */
async function runExports(novelMetadata, chapters, downloadDir, formats, exportOpts) {
  const results = {};

  if (formats.includes('epub')) {
    results.epub = await exportToEpub(novelMetadata, chapters, downloadDir, exportOpts);
  }
  if (formats.includes('txt')) {
    results.txt = exportToTxt(novelMetadata, chapters, downloadDir, exportOpts);
  }
  if (formats.includes('html')) {
    results.html = exportToHtml(novelMetadata, chapters, downloadDir, exportOpts);
  }
  if (formats.includes('md') || formats.includes('markdown')) {
    results.markdown = exportToMarkdown(novelMetadata, chapters, downloadDir, exportOpts);
  }

  return results;
}

/**
 * Downloads a novel from a URL, caches progress, optionally retries failures, and exports it.
 * Supports both CLI interactive/flag runs and Web UI (via onProgress + AbortSignal).
 * @param {string} rawUrl
 * @param {object} [options]
 */
export async function downloadNovel(rawUrl, options = {}) {
  const {
    format = 'epub',
    chapters: chapterRange = null,
    volumes: volumeRange = null,
    splitByVolume = false,
    concurrency = DEFAULT_CONCURRENCY,
    mirror = 'auto',
    images = true,
    useCache = true,
    outputDir = DEFAULT_OUTPUT_DIR,
    onAskRetry = null,
    autoRetryFailed = 0,
    onProgress = null,
    signal = null,
    silent = false,
    registerSigInt = !silent
  } = options;

  checkAborted(signal);
  fs.mkdirSync(outputDir, { recursive: true });

  const { url, normalizedFromChapter } = normalizeNovelUrl(rawUrl);

  if (!silent && normalizedFromChapter) {
    console.log(`[Scraper] Detected chapter URL — switched to full novel page: ${url}`);
  }

  if (!silent && !hasSavedSession()) {
    console.warn('\n[Warning] No cookie session found. If blocked by Cloudflare, import cookies first.');
  }

  onProgress?.({
    phase: 'fetching_metadata',
    message: normalizedFromChapter
      ? `Detected chapter link — loading full novel TOC...`
      : 'Fetching novel metadata & chapter list...',
    url
  });

  if (!silent) {
    console.log('\n[Scraper] Fetching novel metadata...');
  }

  const { html: novelHtml, finalUrl, host } = await fetchPage(url, { mirror, signal, silent });
  const novelData = parseNovelPage(novelHtml, finalUrl);
  const novelId = getNovelCacheId(finalUrl, novelData.title);

  if (!silent) {
    console.log('\n==================================================');
    console.log(`  Title:    ${novelData.title}`);
    console.log(`  Author:   ${novelData.author}`);
    console.log(`  Volumes:  ${novelData.volumes.length}`);
    console.log(`  Chapters: ${novelData.chapters.length}`);
    console.log(`  Mirror:   ${host || finalUrl}`);
    console.log('==================================================\n');
  }

  if (novelData.chapters.length === 0) {
    throw new Error('No chapters found. Please verify this is a DocLN novel table-of-contents URL.');
  }

  // Filter chapters by volume selection or chapter range
  let chaptersToDownload = [...novelData.chapters];

  if (volumeRange) {
    const volIndices = parseRangeExpression(volumeRange, novelData.volumes.length);
    const selectedVolSet = new Set(volIndices);
    chaptersToDownload = novelData.volumes
      .filter((_, idx) => selectedVolSet.has(idx))
      .flatMap(v => v.chapters);
    if (!silent) {
      console.log(
        `[Scraper] Selected ${volIndices.length} volume(s) (${chaptersToDownload.length} chapters).`
      );
    }
  } else if (chapterRange) {
    const indices = parseRangeExpression(chapterRange, novelData.chapters.length);
    chaptersToDownload = indices.map(i => novelData.chapters[i]);
    if (!silent) {
      console.log(
        `[Scraper] Selected chapter range "${chapterRange}" (${chaptersToDownload.length} chapters).`
      );
    }
  }

  if (chaptersToDownload.length === 0) {
    throw new Error('Selected range matched 0 chapters.');
  }

  onProgress?.({
    phase: 'metadata_ready',
    message: `Found ${chaptersToDownload.length} chapters across ${novelData.volumes.length} volume(s).`,
    novel: {
      novelId,
      title: novelData.title,
      author: novelData.author,
      coverUrl: novelData.coverUrl,
      description: novelData.description,
      sourceUrl: finalUrl,
      host,
      volumeCount: novelData.volumes.length,
      totalNovelChapters: novelData.chapters.length,
      selectedChapters: chaptersToDownload.length
    }
  });

  // Load or initialize cache
  // Loaded even when useCache is off (it is then only written to), so that saving
  // this run does not discard chapters cached by earlier runs
  const cache = loadNovelCache(novelId);
  cache.metadata = {
    title: novelData.title,
    author: novelData.author,
    coverUrl: novelData.coverUrl,
    description: novelData.description,
    sourceUrl: finalUrl
  };

  const handleSigInt = () => {
    try {
      saveNovelCache(novelId, cache);
      console.log('\n[Cache] Progress saved before exit. Run again to resume.');
    } catch {
      // ignore
    }
    process.exit(130);
  };
  if (registerSigInt) {
    process.once('SIGINT', handleSigInt);
  }

  const effectiveMirror = mirror === 'auto' && host ? host : mirror;
  const cachedReadyCount = useCache
    ? chaptersToDownload.filter(c => Boolean(getCachedChapter(cache, c))).length
    : 0;

  if (!silent) {
    if (cachedReadyCount > 0) {
      console.log(
        `[Cache] Resuming: ${cachedReadyCount}/${chaptersToDownload.length} chapters already cached.`
      );
    }
    console.log(`[Scraper] Downloading with concurrency = ${concurrency}\n`);
  }

  let progressBar = null;
  if (!silent) {
    progressBar = new cliProgress.SingleBar(
      {
        format: 'Downloading: [{bar}] {percentage}% | {value}/{total} | {chapterTitle}',
        hideCursor: true,
        barsize: 30
      },
      cliProgress.Presets.shades_classic
    );
  }

  let downloadedChapters;
  try {
    progressBar?.start(chaptersToDownload.length, 0, { chapterTitle: 'Starting...' });

    downloadedChapters = await downloadChaptersBatch(chaptersToDownload, {
      concurrency,
      mirror: effectiveMirror,
      cache,
      novelId,
      useCache,
      progressBar,
      startOffset: 0,
      signal,
      silent,
      onProgress,
      phase: 'downloading'
    });

    progressBar?.update(chaptersToDownload.length, { chapterTitle: 'Done' });
    progressBar?.stop();

    // Automatic or interactive retry pass for failed chapters
    let retryPassesLeft = Math.max(0, Number(autoRetryFailed) || 0);
    let failedIndices = downloadedChapters
      .map((c, idx) => (c.failed ? idx : -1))
      .filter(idx => idx !== -1);

    while (failedIndices.length > 0) {
      checkAborted(signal);
      let shouldRetry = false;
      if (retryPassesLeft > 0) {
        retryPassesLeft--;
        shouldRetry = true;
      } else if (typeof onAskRetry === 'function') {
        shouldRetry = await onAskRetry(failedIndices.length);
        // Only prompt once
        if (!shouldRetry) break;
      } else {
        break;
      }

      if (!shouldRetry) break;

      onProgress?.({
        phase: 'retrying',
        message: `Retrying ${failedIndices.length} failed chapter(s)...`,
        current: 0,
        total: failedIndices.length
      });

      if (!silent) {
        console.log(`\n[Retry] Retrying ${failedIndices.length} failed chapter(s) with concurrency = 2...\n`);
      }

      const retryTargets = failedIndices.map(i => chaptersToDownload[i]);
      let retryBar = null;
      if (!silent) {
        retryBar = new cliProgress.SingleBar(
          {
            format: 'Retrying:    [{bar}] {percentage}% | {value}/{total} | {chapterTitle}',
            hideCursor: true,
            barsize: 30
          },
          cliProgress.Presets.shades_classic
        );
        retryBar.start(retryTargets.length, 0, { chapterTitle: 'Starting...' });
      }

      const retried = await downloadChaptersBatch(retryTargets, {
        concurrency: Math.min(2, concurrency),
        mirror,
        cache,
        novelId,
        useCache: false,
        progressBar: retryBar,
        startOffset: 0,
        signal,
        silent,
        onProgress,
        phase: 'retrying'
      });

      retryBar?.update(retryTargets.length, { chapterTitle: 'Done' });
      retryBar?.stop();

      failedIndices.forEach((origIdx, rIdx) => {
        downloadedChapters[origIdx] = retried[rIdx];
      });

      failedIndices = downloadedChapters
        .map((c, idx) => (c.failed ? idx : -1))
        .filter(idx => idx !== -1);

      if (retryPassesLeft === 0 && typeof onAskRetry !== 'function') break;
      if (typeof onAskRetry === 'function') break;
    }

    saveNovelCache(novelId, cache);
  } finally {
    progressBar?.stop();
    if (registerSigInt) {
      process.removeListener('SIGINT', handleSigInt);
    }
  }

  checkAborted(signal);

  const successCount = downloadedChapters.filter(c => !c.failed).length;
  const failCount = downloadedChapters.length - successCount;
  if (!silent) {
    console.log(`\nDownload complete: ${successCount} succeeded, ${failCount} failed`);
  }

  // Download offline images if enabled
  const assetMap = images
    ? await downloadNovelImages(novelData, downloadedChapters, novelId, {
        concurrency: Math.min(concurrency, 6),
        useCache,
        volumeCovers: splitByVolume,
        signal,
        silent,
        onProgress
      })
    : new Map();

  checkAborted(signal);

  // Export
  onProgress?.({
    phase: 'exporting',
    message: `Building ${String(format).toUpperCase()} output file(s)...`
  });

  if (!silent) {
    console.log('\n[Export] Generating output files...');
  }

  const date = new Date();
  const dateStr = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
  ].join('-');
  const safeTitle = sanitizeFilename(novelData.title);
  const downloadDir = path.join(outputDir, `${dateStr}_${safeTitle}`);
  fs.mkdirSync(downloadDir, { recursive: true });

  const formats = String(format)
    .split(',')
    .map(f => f.trim().toLowerCase())
    .filter(Boolean);

  const outputFiles = [];

  if (splitByVolume) {
    const volumeGroups = [];
    const groupMap = new Map();
    for (const chap of downloadedChapters) {
      const volKey = `${chap.volumeIndex ?? 0}::${chap.volumeTitle || 'Mục lục'}`;
      if (!groupMap.has(volKey)) {
        const volMeta = novelData.volumes?.[chap.volumeIndex];
        const group = {
          title: chap.volumeTitle || 'Mục lục',
          coverUrl: volMeta?.coverUrl || novelData.coverUrl,
          chapters: []
        };
        groupMap.set(volKey, group);
        volumeGroups.push(group);
      }
      groupMap.get(volKey).chapters.push(chap);
    }

    for (const group of volumeGroups) {
      checkAborted(signal);
      const volMeta = {
        ...novelData,
        title: `${novelData.title} - ${group.title}`,
        coverUrl: group.coverUrl || novelData.coverUrl
      };
      const fileBasename = sanitizeFilename(`${novelData.title} - ${group.title}`);
      const res = await runExports(volMeta, group.chapters, downloadDir, formats, {
        assetMap,
        fileBasename
      });
      Object.entries(res).forEach(([fmt, filePath]) => {
        outputFiles.push({ format: fmt, volume: group.title, path: filePath });
      });
    }
  } else {
    const res = await runExports(novelData, downloadedChapters, downloadDir, formats, {
      assetMap,
      fileBasename: safeTitle
    });
    Object.entries(res).forEach(([fmt, filePath]) => {
      outputFiles.push({ format: fmt, path: filePath });
    });
  }

  if (!silent) {
    console.log('\nExport complete.');
    console.log('Output files:');
    for (const item of outputFiles) {
      const label = item.volume ? `${item.format.toUpperCase()} (${item.volume})` : item.format.toUpperCase();
      console.log(`  ${label}: ${item.path}`);
    }
  }

  const finalResult = {
    novelId,
    novelData,
    downloadDir,
    successCount,
    failCount,
    outputFiles
  };

  onProgress?.({
    phase: 'completed',
    message: `Done! ${successCount}/${downloadedChapters.length} chapters exported.`,
    successCount,
    failCount,
    outputFiles
  });

  return finalResult;
}
