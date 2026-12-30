#!/usr/bin/env node
import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { pipeline } from 'stream';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import axios from 'axios';
import {
  downloadNovel,
  inspectNovel,
  DEFAULT_OUTPUT_DIR,
  DEFAULT_HEADERS
} from './scraper.js';
import {
  importCookieString,
  clearSession,
  getSessionInfo,
  getCookieHeader
} from './session.js';
import { listCachedNovels, clearCache } from './cache.js';
import { CLI_ROOT, KNOWN_MIRRORS, isDoclnMirrorHost, normalizeNovelUrl } from './utils.js';
import { assertPublicHostname, publicOnlyRequestOptions } from './net-guard.js';

const PUBLIC_DIR = path.join(CLI_ROOT, 'public');
const DEFAULT_PORT = Number(process.env.PORT) || 3456;
const DEFAULT_HOST = process.env.HOST || '127.0.0.1';
const APP_ID = 'docln-downloader';
const PAGES_ORIGIN = 'https://kraigurinrin.github.io';
const MAX_COVER_BYTES = 15 * 1024 * 1024;
const VALID_FORMATS = new Set(['epub', 'html', 'txt', 'md', 'markdown']);
const VALID_MIRRORS = new Set(['auto', 'original', ...KNOWN_MIRRORS]);

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function requireDoclnUrl(rawUrl) {
  let normalized;
  try {
    normalized = normalizeNovelUrl(rawUrl);
  } catch (err) {
    throw httpError(400, err.message);
  }
  if (!isDoclnMirrorHost(new URL(normalized.url).hostname)) {
    throw httpError(400, `Not a DocLN link: ${normalized.url}. Supported sites: ${KNOWN_MIRRORS.join(', ')}.`);
  }
  return normalized;
}

function requireMirror(mirror) {
  const value = mirror || 'auto';
  if (!VALID_MIRRORS.has(value)) throw httpError(400, `Unknown mirror: ${value}`);
  return value;
}

function requireFormats(options) {
  const raw = Array.isArray(options.formats) && options.formats.length > 0
    ? options.formats
    : String(options.format || 'epub').split(',');
  const formats = [...new Set(raw.map(f => String(f).trim().toLowerCase()).filter(Boolean))];
  const unknown = formats.filter(f => !VALID_FORMATS.has(f));
  if (formats.length === 0 || unknown.length > 0) {
    throw httpError(400, `Unknown format: ${unknown.join(', ') || '(none)'}`);
  }
  return formats.join(',');
}

/** Requests from other websites may not change anything (browsers always send Origin on these). */
function isTrustedWriteOrigin(req) {
  const origin = req.headers.origin;
  if (!origin || isAllowedCorsOrigin(origin)) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function sendFile(res, filePath) {
  pipeline(fs.createReadStream(filePath), res, (err) => {
    if (err && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
      console.warn(`[Server] Could not send ${path.basename(filePath)}: ${err.message}`);
    }
  });
}

/**
 * Checks whether a browser Origin header is permitted for CORS requests
 * (localhost, this project's GitHub Pages site, or explicitly configured CORS_ORIGIN).
 */
export function isAllowedCorsOrigin(origin) {
  if (!origin) return false;
  const custom = (process.env.CORS_ORIGIN || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (custom.includes('*') || custom.includes(origin)) return true;

  try {
    const parsed = new URL(origin);
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
      return true;
    }
    if (parsed.origin === PAGES_ORIGIN) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function buildCorsHeaders(req) {
  const origin = req.headers.origin;
  if (!origin || !isAllowedCorsOrigin(origin)) return {};
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin'
  };
  if (req.headers['access-control-request-private-network'] === 'true') {
    headers['Access-Control-Allow-Private-Network'] = 'true';
  }
  return headers;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.epub': 'application/epub+zip',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

const EXPORT_EXTENSIONS = new Set(['.epub', '.html', '.txt', '.md']);

/**
 * Safely resolves a relative path inside a root directory, preventing path traversal.
 * @param {string} rootDir
 * @param {string} relPath
 * @returns {string|null}
 */
export function safeResolveInside(rootDir, relPath) {
  const base = path.resolve(rootDir);
  // Normalize backslashes so Windows-style traversal (..\) is rejected consistently on POSIX too
  const normalized = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const resolved = path.resolve(base, normalized);
  if (resolved === base || resolved.startsWith(base + path.sep)) {
    return resolved;
  }
  return null;
}

/**
 * Scans the downloads directory for previously exported novel files.
 * @param {string} outputDir
 * @returns {Array<object>}
 */
export function listExportedFiles(outputDir = DEFAULT_OUTPUT_DIR) {
  if (!fs.existsSync(outputDir)) return [];
  const results = [];

  function walk(dir, depth = 0) {
    if (depth > 2) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'images') continue;
        walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!EXPORT_EXTENSIONS.has(ext)) continue;
        try {
          const stat = fs.statSync(fullPath);
          const relPath = path.relative(outputDir, fullPath).split(path.sep).join('/');
          const folder = path.dirname(relPath);
          results.push({
            name: entry.name,
            format: ext.slice(1),
            relPath,
            folder: folder === '.' ? '' : folder,
            size: stat.size,
            modifiedAt: stat.mtime.toISOString(),
            downloadUrl: `/api/files?path=${encodeURIComponent(relPath)}`,
            viewUrl: ext === '.html' ? `/api/files?path=${encodeURIComponent(relPath)}&inline=1` : null
          });
        } catch {
          // ignore unreadable files
        }
      }
    }
  }

  walk(outputDir, 0);
  return results.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        // Drop the rest but keep the socket open so the client gets the error
        chunks.length = 0;
        reject(httpError(413, 'Request body too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Expected an object.');
        }
        resolve(parsed);
      } catch {
        reject(httpError(400, 'Invalid JSON payload.'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(payload);
}

function openDirectoryInOS(dirPath) {
  if (process.platform === 'win32') {
    execFile('explorer.exe', [dirPath], () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [dirPath], () => {});
  } else {
    execFile('xdg-open', [dirPath], () => {});
  }
}

function openUrlInBrowser(url) {
  if (process.platform === 'win32') {
    execFile('cmd.exe', ['/c', 'start', '', url], () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [url], () => {});
  } else {
    execFile('xdg-open', [url], () => {});
  }
}

/**
 * Creates the local Web UI HTTP server instance.
 * @param {object} [opts]
 * @returns {{ server: http.Server, context: object }}
 */
export function createUiServer(opts = {}) {
  const outputDir = opts.outputDir || DEFAULT_OUTPUT_DIR;
  const downloader = opts.downloader || downloadNovel;
  const inspector = opts.inspector || inspectNovel;

  const jobs = [];
  const controllers = new Map();
  const sseClients = new Set();
  let isProcessingQueue = false;

  function serializeJob(job) {
    return {
      id: job.id,
      url: job.url,
      normalizedFromChapter: job.normalizedFromChapter,
      status: job.status,
      phase: job.phase,
      message: job.message,
      novel: job.novel,
      current: job.current,
      total: job.total,
      chapterTitle: job.chapterTitle,
      cachedCount: job.cachedCount,
      failedCount: job.failedCount,
      successCount: job.successCount,
      imagesDone: job.imagesDone,
      imagesTotal: job.imagesTotal,
      outputFiles: job.outputFiles,
      outputFolderRel: job.outputFolderRel,
      error: job.error,
      options: job.options,
      logs: job.logs,
      createdAt: job.createdAt,
      finishedAt: job.finishedAt
    };
  }

  function pushLog(job, text) {
    if (!text) return;
    const entry = {
      time: new Date().toLocaleTimeString('en-GB', { hour12: false }),
      text
    };
    job.logs.push(entry);
    if (job.logs.length > 40) {
      job.logs.shift();
    }
  }

  function broadcastEvent(eventName, data) {
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(frame);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function getFullSnapshot() {
    return {
      jobs: jobs.map(serializeJob),
      session: getSessionInfo(),
      cachedNovels: listCachedNovels(),
      downloads: listExportedFiles(outputDir)
    };
  }

  function formatOutputFilesForApi(outputFiles) {
    return (outputFiles || []).map((f) => {
      const relPath = path.relative(outputDir, f.path).split(path.sep).join('/');
      const name = path.basename(f.path);
      const ext = path.extname(f.path).toLowerCase();
      let size = 0;
      try {
        size = fs.statSync(f.path).size;
      } catch {
        // ignore
      }
      return {
        format: f.format,
        volume: f.volume || null,
        name,
        relPath,
        size,
        downloadUrl: `/api/files?path=${encodeURIComponent(relPath)}`,
        viewUrl: ext === '.html' ? `/api/files?path=${encodeURIComponent(relPath)}&inline=1` : null
      };
    });
  }

  function enqueueUrls(rawUrls, rawOptions = {}) {
    const list = Array.isArray(rawUrls) ? rawUrls : [rawUrls];
    // Validate everything first so a bad link does not leave a half-queued batch
    const formats = requireFormats(rawOptions);
    const mirror = requireMirror(rawOptions.mirror);
    const targets = list.map(requireDoclnUrl);

    const concurrency = Math.max(1, Math.min(15, parseInt(rawOptions.concurrency, 10) || 5));

    const created = [];
    for (const { url, normalizedFromChapter } of targets) {
      const job = {
        id: crypto.randomUUID(),
        url,
        normalizedFromChapter,
        status: 'queued',
        phase: 'queued',
        message: normalizedFromChapter
          ? 'Queued (converted chapter link to full novel page)'
          : 'Queued for download...',
        novel: null,
        current: 0,
        total: 0,
        chapterTitle: '',
        cachedCount: 0,
        failedCount: 0,
        successCount: 0,
        imagesDone: 0,
        imagesTotal: 0,
        outputFiles: [],
        outputFolderRel: '',
        error: null,
        options: {
          format: formats,
          chapters: rawOptions.chapters || null,
          volumes: rawOptions.volumes || null,
          splitByVolume: Boolean(rawOptions.splitByVolume),
          concurrency,
          mirror,
          images: rawOptions.images !== false,
          useCache: rawOptions.useCache !== false
        },
        logs: [],
        createdAt: new Date().toISOString(),
        finishedAt: null
      };

      pushLog(job, `Added: ${url}`);
      jobs.unshift(job);
      if (jobs.length > 30) {
        // Trim oldest finished jobs
        const idx = [...jobs].reverse().findIndex(j => j.status !== 'running' && j.status !== 'queued');
        if (idx !== -1) {
          jobs.splice(jobs.length - 1 - idx, 1);
        }
      }
      created.push(job);
      broadcastEvent('job', serializeJob(job));
    }

    // Trigger background queue processor
    setImmediate(() => processQueue());
    return created;
  }

  async function processQueue() {
    if (isProcessingQueue) return;
    isProcessingQueue = true;

    try {
      while (true) {
        // Pick oldest queued job (FIFO)
        const nextJob = [...jobs].reverse().find(j => j.status === 'queued');
        if (!nextJob) break;

        const controller = new AbortController();
        controllers.set(nextJob.id, controller);

        nextJob.status = 'running';
        nextJob.phase = 'fetching_metadata';
        nextJob.message = 'Fetching novel metadata...';
        pushLog(nextJob, 'Starting download...');
        broadcastEvent('job', serializeJob(nextJob));

        let lastBroadcastTime = 0;

        try {
          const result = await downloader(nextJob.url, {
            ...nextJob.options,
            outputDir,
            silent: true,
            registerSigInt: false,
            autoRetryFailed: 1,
            signal: controller.signal,
            onProgress: (ev) => {
              if (ev.phase) nextJob.phase = ev.phase;
              if (ev.message) nextJob.message = ev.message;
              if (ev.novel) {
                nextJob.novel = ev.novel;
                nextJob.total = ev.novel.selectedChapters;
                pushLog(
                  nextJob,
                  `Loaded "${ev.novel.title}" — ${ev.novel.selectedChapters} chapters (${ev.novel.host || 'mirror'})`
                );
              }
              if (typeof ev.current === 'number') nextJob.current = ev.current;
              if (typeof ev.total === 'number') nextJob.total = ev.total;
              if (ev.chapterTitle) nextJob.chapterTitle = ev.chapterTitle;
              if (typeof ev.cachedCount === 'number') nextJob.cachedCount = ev.cachedCount;
              if (typeof ev.failedCount === 'number') nextJob.failedCount = ev.failedCount;
              if (typeof ev.imagesDone === 'number') nextJob.imagesDone = ev.imagesDone;
              if (typeof ev.imagesTotal === 'number') nextJob.imagesTotal = ev.imagesTotal;

              if (ev.phase === 'retrying' && ev.current === 0) {
                pushLog(nextJob, ev.message);
              } else if (ev.phase === 'images' && ev.imagesDone === 0) {
                pushLog(nextJob, ev.message);
              } else if (ev.phase === 'exporting') {
                pushLog(nextJob, ev.message);
              }

              // Throttle high-frequency progress frames slightly while keeping phase transitions immediate
              const now = Date.now();
              const isMilestone =
                ev.phase !== 'downloading' && ev.phase !== 'images'
                  ? true
                  : ev.current === ev.total || ev.imagesDone === ev.imagesTotal;

              if (isMilestone || now - lastBroadcastTime >= 120) {
                lastBroadcastTime = now;
                broadcastEvent('job', serializeJob(nextJob));
              }
            }
          });

          nextJob.status = 'completed';
          nextJob.phase = 'completed';
          nextJob.successCount = result.successCount;
          nextJob.failedCount = result.failCount;
          // A retry pass reports its own smaller total, so restore the full one
          nextJob.total = result.successCount + result.failCount;
          nextJob.current = nextJob.total;
          nextJob.outputFiles = formatOutputFilesForApi(result.outputFiles);
          nextJob.outputFolderRel = path.relative(outputDir, result.downloadDir).split(path.sep).join('/');
          nextJob.message =
            result.failCount > 0
              ? `Completed with ${result.failCount} failed chapter(s) (${result.successCount} ok).`
              : `Completed! ${result.successCount} chapter(s) exported.`;
          nextJob.finishedAt = new Date().toISOString();
          pushLog(nextJob, nextJob.message);
        } catch (err) {
          if (err.code === 'ABORT_ERR' || controller.signal.aborted) {
            nextJob.status = 'cancelled';
            nextJob.phase = 'cancelled';
            nextJob.message = 'Download cancelled (progress saved to cache).';
            pushLog(nextJob, nextJob.message);
          } else {
            nextJob.status = 'failed';
            nextJob.phase = 'failed';
            nextJob.error = err.message;
            nextJob.message = err.message;
            pushLog(nextJob, `Error: ${err.message}`);
          }
          nextJob.finishedAt = new Date().toISOString();
        } finally {
          controllers.delete(nextJob.id);
          broadcastEvent('job', serializeJob(nextJob));
          broadcastEvent('downloads', listExportedFiles(outputDir));
          broadcastEvent('cache', listCachedNovels());
        }
      }
    } finally {
      isProcessingQueue = false;
    }
  }

  // Heartbeat keeps SSE connections fresh
  const heartbeat = setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(': ping\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 15000);
  heartbeat.unref?.();

  const server = http.createServer(async (req, res) => {
    let reqUrl;
    try {
      reqUrl = new URL(`http://localhost${req.url}`);
      decodeURIComponent(reqUrl.pathname);
    } catch {
      sendJson(res, 400, { error: 'Malformed request URL.' });
      return;
    }
    const pathname = reqUrl.pathname;
    const method = req.method || 'GET';
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const corsHeaders = buildCorsHeaders(req);

    // Apply CORS headers automatically for allowed origins (e.g. GitHub Pages -> local/cloud backend)
    if (Object.keys(corsHeaders).length > 0) {
      for (const [k, v] of Object.entries(corsHeaders)) {
        res.setHeader(k, v);
      }
    }

    if (method === 'OPTIONS') {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    if (method !== 'GET' && method !== 'HEAD' && !isTrustedWriteOrigin(req)) {
      sendJson(res, 403, { error: 'Requests from this website are not allowed.' });
      return;
    }

    try {
      // --- Health Check ---
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          app: APP_ID,
          ok: true,
          uptimeSeconds: Math.round(process.uptime()),
          activeJobs: jobs.filter(j => j.status === 'running' || j.status === 'queued').length
        });
        return;
      }

      // --- SSE Stream ---
      if (method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          ...corsHeaders
        });
        res.write(`event: snapshot\ndata: ${JSON.stringify(getFullSnapshot())}\n\n`);
        sseClients.add(res);
        req.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      // --- State Snapshot ---
      if (method === 'GET' && pathname === '/api/state') {
        sendJson(res, 200, getFullSnapshot());
        return;
      }

      // --- Inspect Novel TOC (Preview / Volume Picker) ---
      if (method === 'POST' && pathname === '/api/inspect') {
        const body = await readJsonBody(req);
        if (!body.url) {
          sendJson(res, 400, { error: 'URL is required.' });
          return;
        }
        const { url } = requireDoclnUrl(body.url);
        const mirror = requireMirror(body.mirror);
        let info;
        try {
          // Pass the original link so the response can say it was a chapter link
          info = await inspector(body.url, { mirror, silent: true });
        } catch (err) {
          throw httpError(502, err.message || `Could not load ${url}`);
        }
        sendJson(res, 200, {
          novelId: info.novelId,
          finalUrl: info.finalUrl,
          host: info.host,
          normalizedFromChapter: info.normalizedFromChapter,
          cachedCount: info.cachedCount,
          title: info.novelData.title,
          author: info.novelData.author,
          coverUrl: info.novelData.coverUrl,
          description: info.novelData.description,
          totalChapters: info.novelData.chapters.length,
          volumes: info.novelData.volumes.map((v, idx) => ({
            index: idx + 1,
            title: v.title,
            chapterCount: v.chapters.length
          }))
        });
        return;
      }

      // --- Enqueue Download(s) ---
      if (method === 'POST' && pathname === '/api/download') {
        const body = await readJsonBody(req);
        const rawList = Array.isArray(body.urls)
          ? body.urls.filter(Boolean)
          : body.url
            ? [body.url]
            : [];
        if (rawList.length === 0) {
          sendJson(res, 400, { error: 'Please provide at least one novel URL.' });
          return;
        }
        const created = enqueueUrls(rawList, body);
        sendJson(res, 201, { jobs: created.map(serializeJob) });
        return;
      }

      // --- Cancel Job ---
      const cancelMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/cancel$/);
      if (method === 'POST' && cancelMatch) {
        const id = decodeURIComponent(cancelMatch[1]);
        const job = jobs.find(j => j.id === id);
        if (!job) {
          sendJson(res, 404, { error: 'Job not found.' });
          return;
        }
        if (job.status === 'queued') {
          job.status = 'cancelled';
          job.phase = 'cancelled';
          job.message = 'Cancelled before start.';
          job.finishedAt = new Date().toISOString();
          broadcastEvent('job', serializeJob(job));
        } else if (job.status === 'running') {
          const ctrl = controllers.get(job.id);
          ctrl?.abort();
        }
        sendJson(res, 200, { job: serializeJob(job) });
        return;
      }

      // --- Retry Job ---
      const retryMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/retry$/);
      if (method === 'POST' && retryMatch) {
        const id = decodeURIComponent(retryMatch[1]);
        const oldJob = jobs.find(j => j.id === id);
        if (!oldJob) {
          sendJson(res, 404, { error: 'Job not found.' });
          return;
        }
        const [newJob] = enqueueUrls([oldJob.url], {
          ...oldJob.options,
          useCache: true
        });
        sendJson(res, 201, { job: serializeJob(newJob) });
        return;
      }

      // --- Delete Job from List ---
      const deleteJobMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
      if (method === 'DELETE' && deleteJobMatch) {
        const id = decodeURIComponent(deleteJobMatch[1]);
        const idx = jobs.findIndex(j => j.id === id);
        if (idx === -1) {
          sendJson(res, 404, { error: 'Job not found.' });
          return;
        }
        if (jobs[idx].status === 'running') {
          sendJson(res, 409, { error: 'Cancel the running job before removing it.' });
          return;
        }
        jobs.splice(idx, 1);
        broadcastEvent('snapshot', getFullSnapshot());
        sendJson(res, 200, { ok: true });
        return;
      }

      // --- Session / Cookies ---
      if (method === 'GET' && pathname === '/api/session') {
        sendJson(res, 200, getSessionInfo());
        return;
      }

      if (method === 'POST' && pathname === '/api/session/cookies') {
        const body = await readJsonBody(req);
        if (!body.cookieStr) {
          sendJson(res, 400, { error: 'Cookie string or JSON is required.' });
          return;
        }
        const result = importCookieString(body.cookieStr);
        const session = getSessionInfo();
        broadcastEvent('session', session);
        sendJson(res, 200, { ...result, session });
        return;
      }

      if (method === 'DELETE' && pathname === '/api/session/cookies') {
        clearSession();
        const session = getSessionInfo();
        broadcastEvent('session', session);
        sendJson(res, 200, { ok: true, session });
        return;
      }

      // --- Cache Management ---
      if (method === 'GET' && pathname === '/api/cache') {
        sendJson(res, 200, { cachedNovels: listCachedNovels() });
        return;
      }

      if (method === 'DELETE' && pathname === '/api/cache') {
        clearCache();
        const cachedNovels = listCachedNovels();
        broadcastEvent('cache', cachedNovels);
        sendJson(res, 200, { ok: true, cachedNovels });
        return;
      }

      const deleteCacheMatch = pathname.match(/^\/api\/cache\/([^/]+)$/);
      if (method === 'DELETE' && deleteCacheMatch) {
        const novelId = decodeURIComponent(deleteCacheMatch[1]);
        clearCache(novelId);
        const cachedNovels = listCachedNovels();
        broadcastEvent('cache', cachedNovels);
        sendJson(res, 200, { ok: true, cachedNovels });
        return;
      }

      // --- Exported Downloads List ---
      if (method === 'GET' && pathname === '/api/downloads') {
        sendJson(res, 200, { downloads: listExportedFiles(outputDir) });
        return;
      }

      // --- Download or View Exported File (strictly confined to outputDir) ---
      if (method === 'GET' && pathname === '/api/files') {
        const rel = reqUrl.searchParams.get('path') || '';
        const inline = reqUrl.searchParams.get('inline') === '1';
        const resolved = safeResolveInside(outputDir, rel);
        if (!resolved || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          sendJson(res, 404, { error: 'File not found.' });
          return;
        }

        const ext = path.extname(resolved).toLowerCase();
        const mime = MIME_TYPES[ext] || 'application/octet-stream';
        const filename = path.basename(resolved);
        const stat = fs.statSync(resolved);

        const headers = {
          'Content-Type': mime,
          'Content-Length': stat.size,
          'Cache-Control': 'no-cache'
        };

        if (!inline) {
          headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`;
        }

        res.writeHead(200, headers);
        sendFile(res, resolved);
        return;
      }

      // --- Open Output Folder in OS File Manager ---
      if (method === 'POST' && pathname === '/api/open-folder') {
        const body = await readJsonBody(req);
        const target = body.path
          ? safeResolveInside(outputDir, body.path)
          : path.resolve(outputDir);
        if (!target) {
          sendJson(res, 400, { error: 'Invalid folder path.' });
          return;
        }
        fs.mkdirSync(target, { recursive: true });
        openDirectoryInOS(target);
        sendJson(res, 200, { ok: true, path: target });
        return;
      }

      // --- Cover Image Proxy (avoids browser CORS/hotlink issues for DocLN covers) ---
      if (method === 'GET' && pathname === '/api/image-proxy') {
        const imgUrl = reqUrl.searchParams.get('url') || '';
        let parsedImg;
        try {
          parsedImg = new URL(imgUrl);
        } catch {
          res.writeHead(400);
          res.end('Invalid image URL');
          return;
        }
        if (parsedImg.protocol !== 'http:' && parsedImg.protocol !== 'https:') {
          res.writeHead(400);
          res.end('Unsupported protocol');
          return;
        }

        const headers = {
          'User-Agent': DEFAULT_HEADERS['User-Agent'],
          Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
          Referer: `${parsedImg.origin}/`
        };
        const cookieHeader = getCookieHeader(imgUrl);
        if (cookieHeader) headers.Cookie = cookieHeader;

        let imgRes;
        try {
          assertPublicHostname(parsedImg.hostname);
          imgRes = await axios.get(imgUrl, {
            ...publicOnlyRequestOptions,
            headers,
            timeout: 15000,
            responseType: 'arraybuffer',
            maxContentLength: MAX_COVER_BYTES,
            maxRedirects: 5
          });
        } catch (err) {
          const isPrivate = [err.code, err.cause?.code].includes('PRIVATE_ADDRESS');
          throw httpError(isPrivate ? 403 : 502, `Could not load image: ${err.message}`);
        }
        const ct = String(imgRes.headers?.['content-type'] || 'image/jpeg').split(';')[0].trim();
        if (!ct.startsWith('image/')) {
          res.writeHead(502);
          res.end('Not an image');
          return;
        }
        res.writeHead(200, {
          'Content-Type': ct,
          'Cache-Control': 'public, max-age=3600',
          // Covers may be SVG; never let one run scripts on this origin
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox"
        });
        res.end(Buffer.from(imgRes.data));
        return;
      }

      // --- Static Frontend Assets (cli/public/) ---
      if (method === 'GET' && !pathname.startsWith('/api/')) {
        const requested = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const resolved = safeResolveInside(PUBLIC_DIR, requested);
        if (!resolved || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        const ext = path.extname(resolved).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache'
        });
        sendFile(res, resolved);
        return;
      }

      sendJson(res, 404, { error: 'Route not found.' });
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, err.statusCode || 500, { error: err.message || 'Internal server error.' });
      }
    }
  });

  server.on('close', () => {
    clearInterval(heartbeat);
    for (const ctrl of controllers.values()) {
      ctrl.abort();
    }
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
  });

  return {
    server,
    context: {
      jobs,
      outputDir,
      enqueueUrls,
      abortAll: () => {
        for (const job of jobs) {
          if (job.status === 'queued') job.status = 'cancelled';
        }
        for (const ctrl of controllers.values()) ctrl.abort();
      }
    }
  };
}

/**
 * Starts the Web UI server on localhost.
 */
export function startUiServer(opts = {}) {
  const port = opts.port !== undefined ? opts.port : DEFAULT_PORT;
  const host = opts.host || DEFAULT_HOST;
  const { server, context } = createUiServer(opts);

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      const url = `http://${host}:${actualPort}`;
      resolve({ server, context, port: actualPort, url });
    });
  });
}

// Run directly when executed via `node src/server.js` or `npm run ui`
const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

/** Checks whether the program already using our port is another copy of this app. */
async function isAlreadyRunning(url) {
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2000) });
    return (await res.json()).app === APP_ID;
  } catch {
    return false;
  }
}

if (isMainModule) {
  const noOpen = process.argv.includes('--no-open') || process.env.NO_OPEN === '1';
  startUiServer()
    .then(({ server, context, url }) => {
      // Stop cleanly on Ctrl+C or host shutdown; aborted jobs save their progress to cache
      let stopping = false;
      const shutdown = () => {
        if (stopping) process.exit(1);
        stopping = true;
        console.log('Stopping, saving progress...');
        context.abortAll();
        server.close(() => process.exit(0));
        setTimeout(() => server.closeAllConnections?.(), 500);
        setTimeout(() => process.exit(0), 3000).unref();
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);

      console.log('');
      console.log('  +------------------------------------------------+');
      console.log('  |      DOCLN DOWNLOADER — WEB UI RUNNING         |');
      console.log('  +------------------------------------------------+');
      console.log(`  Open in browser: ${url}`);
      console.log('  Drop or paste any DocLN novel link to auto-download.');
      console.log('  Press Ctrl+C to stop.');
      console.log('');
      if (!noOpen) {
        openUrlInBrowser(url);
      }
    })
    .catch(async (err) => {
      if (err.code === 'EADDRINUSE') {
        const url = `http://127.0.0.1:${DEFAULT_PORT}`;
        if (await isAlreadyRunning(url)) {
          console.log(`DocLN Downloader is already running at ${url}`);
          if (!noOpen) openUrlInBrowser(url);
          return;
        }
        console.error(`[Server Error] Port ${DEFAULT_PORT} is in use. Close the other window, or set PORT to another number.`);
        process.exitCode = 1;
        return;
      }
      console.error('[Server Error]', err.message);
      process.exit(1);
    });
}
