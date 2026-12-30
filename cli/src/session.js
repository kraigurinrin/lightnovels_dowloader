import fs from 'fs';
import path from 'path';
import { CLI_ROOT, isDoclnMirrorHost } from './utils.js';

const COOKIES_DIR = path.join(CLI_ROOT, 'cookies');
const COOKIES_FILE = path.join(COOKIES_DIR, 'docln_cookies.json');

/**
 * Ensures the cookies directory exists.
 */
function ensureCookiesDir(cookiesFile = COOKIES_FILE) {
  const dir = path.dirname(cookiesFile);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Parses cookies from JSON, DevTools table (TSV), raw Cookie header, or document.cookie string.
 * @param {string} rawInput
 * @param {string} [defaultDomain='.docln.net']
 * @returns {Array<{name: string, value: string, domain: string, path: string}>}
 */
export function parseCookieInput(rawInput, defaultDomain = '.docln.net') {
  let text = String(rawInput || '').trim();
  if (!text) {
    throw new Error('Cookie input cannot be empty.');
  }

  // Strip surrounding quotes if copied directly from DevTools Console output
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    text = text.slice(1, -1).trim();
  }

  let cookies = [];

  // 1. JSON format (Cookie-Editor array or Playwright storageState { cookies: [...] })
  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.cookies)
          ? parsed.cookies
          : null;

      if (list) {
        cookies = list
          .filter(c => c && typeof c.name === 'string' && c.name.trim())
          .map(c => ({
            name: c.name.trim(),
            value: String(c.value ?? ''),
            domain: String(c.domain || defaultDomain).trim(),
            path: String(c.path || '/').trim()
          }));
      }
    } catch {
      // Fall through to text parsers
    }
  }

  // 2. DevTools Application > Cookies table format (tab-separated columns)
  if (cookies.length === 0) {
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const hasTabSeparated = lines.some(l => l.includes('\t'));

    if (hasTabSeparated) {
      for (const line of lines) {
        const cols = line.split('\t');
        if (cols.length >= 2) {
          const name = cols[0].trim();
          const value = cols[1].trim();
          // Skip DevTools table header line if pasted
          if (name.toLowerCase() === 'name' && value.toLowerCase() === 'value') {
            continue;
          }
          const cookieDomain = (cols[2] && cols[2].trim()) || defaultDomain;
          const cookiePath = (cols[3] && cols[3].trim()) || '/';
          if (name && !/\s/.test(name)) {
            cookies.push({ name, value, domain: cookieDomain, path: cookiePath });
          }
        }
      }
    }
  }

  // 3. Raw Cookie header ("Cookie: k1=v1; k2=v2") or semicolon-separated string
  if (cookies.length === 0) {
    const headerStripped = text.replace(/^cookie\s*:\s*/i, '');
    const normalized = headerStripped.replace(/\r?\n/g, '; ');

    cookies = normalized
      .split(';')
      .map(pair => pair.trim())
      .filter(Boolean)
      .map(pair => {
        const eqIndex = pair.indexOf('=');
        if (eqIndex <= 0) return null;
        const name = pair.substring(0, eqIndex).trim();
        const value = pair.substring(eqIndex + 1).trim();
        if (!name || /\s/.test(name)) return null;
        return {
          name,
          value,
          domain: defaultDomain,
          path: '/'
        };
      })
      .filter(Boolean);
  }

  // Deduplicate by name (last value wins)
  const deduped = new Map();
  for (const c of cookies) {
    deduped.set(c.name, c);
  }

  const result = Array.from(deduped.values());
  if (result.length === 0) {
    throw new Error('No valid cookies found in the input.');
  }

  return result;
}

/**
 * Imports cookies from a string (JSON, TSV, Cookie header, or document.cookie) and saves them.
 * @param {string} cookieStr
 * @param {string} [domain='.docln.net']
 * @param {string} [cookiesFile=COOKIES_FILE]
 * @returns {{ count: number, hasCfClearance: boolean }}
 */
export function importCookieString(cookieStr, domain = '.docln.net', cookiesFile = COOKIES_FILE) {
  const cookies = parseCookieInput(cookieStr, domain);
  ensureCookiesDir(cookiesFile);
  fs.writeFileSync(cookiesFile, JSON.stringify(cookies, null, 2), 'utf-8');

  const hasCfClearance = cookies.some(c => c.name === 'cf_clearance');
  return { count: cookies.length, hasCfClearance };
}

/**
 * Imports cookies directly from a local JSON or text file.
 * @param {string} filePath
 * @param {string} [domain='.docln.net']
 * @param {string} [cookiesFile=COOKIES_FILE]
 * @returns {{ count: number, hasCfClearance: boolean }}
 */
export function importCookiesFromFile(filePath, domain = '.docln.net', cookiesFile = COOKIES_FILE) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Cookie file not found: ${resolved}`);
  }
  const content = fs.readFileSync(resolved, 'utf-8');
  return importCookieString(content, domain, cookiesFile);
}

/**
 * Checks whether a stored cookie applies to the target hostname.
 * Allows sharing cookies across DocLN / Hako mirrors while excluding unrelated third-party domains.
 * @param {object} cookie
 * @param {string|null} targetHostname
 * @returns {boolean}
 */
function cookieMatchesHost(cookie, targetHostname) {
  if (!targetHostname || !cookie.domain) return true;
  const cleanDomain = String(cookie.domain).replace(/^\./, '').toLowerCase();
  const cleanHost = String(targetHostname).toLowerCase();

  if (cleanHost === cleanDomain || cleanHost.endsWith(`.${cleanDomain}`)) {
    return true;
  }

  // Share DocLN mirror cookies across docln.net / docln.sbs / ln.hako.vn
  if (isDoclnMirrorHost(cleanHost) && isDoclnMirrorHost(cleanDomain)) {
    return true;
  }

  return false;
}

/**
 * Returns the Cookie header string for HTTP requests.
 * @param {string|null} [targetUrl=null]
 * @param {string} [cookiesFile=COOKIES_FILE]
 * @returns {string|null}
 */
export function getCookieHeader(targetUrl = null, cookiesFile = COOKIES_FILE) {
  try {
    if (!fs.existsSync(cookiesFile)) return null;
    const data = fs.readFileSync(cookiesFile, 'utf-8');
    const cookies = JSON.parse(data);
    if (!Array.isArray(cookies) || cookies.length === 0) return null;

    let targetHostname = null;
    if (targetUrl) {
      try {
        targetHostname = new URL(targetUrl).hostname;
      } catch {
        targetHostname = null;
      }
    }

    const filtered = cookies.filter(c => c && c.name && cookieMatchesHost(c, targetHostname));
    if (filtered.length === 0) return null;

    return filtered.map(c => `${c.name}=${c.value}`).join('; ');
  } catch (err) {
    console.warn('[Session] Failed to read cookies:', err.message);
    return null;
  }
}

/**
 * Returns summary information about the saved cookie session.
 * @param {string} [cookiesFile=COOKIES_FILE]
 * @returns {{ exists: boolean, count: number, hasCfClearance: boolean }}
 */
export function getSessionInfo(cookiesFile = COOKIES_FILE) {
  try {
    if (!fs.existsSync(cookiesFile)) {
      return { exists: false, count: 0, hasCfClearance: false };
    }
    const cookies = JSON.parse(fs.readFileSync(cookiesFile, 'utf-8'));
    if (!Array.isArray(cookies) || cookies.length === 0) {
      return { exists: false, count: 0, hasCfClearance: false };
    }
    return {
      exists: true,
      count: cookies.length,
      hasCfClearance: cookies.some(c => c && c.name === 'cf_clearance')
    };
  } catch {
    return { exists: false, count: 0, hasCfClearance: false };
  }
}

/**
 * Checks if saved cookies exist.
 * @param {string} [cookiesFile=COOKIES_FILE]
 * @returns {boolean}
 */
export function hasSavedSession(cookiesFile = COOKIES_FILE) {
  return getSessionInfo(cookiesFile).exists;
}

/**
 * Deletes saved cookies.
 * @param {string} [cookiesFile=COOKIES_FILE]
 */
export function clearSession(cookiesFile = COOKIES_FILE) {
  if (fs.existsSync(cookiesFile)) {
    fs.unlinkSync(cookiesFile);
    console.log('[Session] Cookies deleted.');
  } else {
    console.log('[Session] No cookies to delete.');
  }
}
