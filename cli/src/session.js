import fs from 'fs';
import path from 'path';

const COOKIES_DIR = './cookies';
const COOKIES_FILE = path.join(COOKIES_DIR, 'docln_cookies.json');

/**
 * Ensures the cookies directory exists.
 */
function ensureCookiesDir() {
  if (!fs.existsSync(COOKIES_DIR)) {
    fs.mkdirSync(COOKIES_DIR, { recursive: true });
  }
}

/**
 * Saves Playwright browser context cookies to a file.
 * @param {import('playwright').BrowserContext} context 
 */
export async function saveSession(context) {
  try {
    ensureCookiesDir();
    const cookies = await context.cookies();
    fs.writeFileSync(COOKIES_FILE, JSON.stringify(cookies, null, 2), 'utf-8');
    console.log(`\n[Session] Đã lưu session cookies thành công vào: ${COOKIES_FILE}`);
  } catch (err) {
    console.error('[Session Error] Không thể lưu session cookies:', err.message);
  }
}

/**
 * Loads Playwright browser context cookies from file if they exist.
 * @param {import('playwright').BrowserContext} context 
 * @returns {Promise<boolean>} True if cookies were loaded successfully.
 */
export async function loadSession(context) {
  try {
    if (fs.existsSync(COOKIES_FILE)) {
      const cookiesData = fs.readFileSync(COOKIES_FILE, 'utf-8');
      const cookies = JSON.parse(cookiesData);
      if (cookies && cookies.length > 0) {
        await context.addCookies(cookies);
        console.log(`[Session] Đã khôi phục ${cookies.length} cookies từ session cũ.`);
        return true;
      }
    }
  } catch (err) {
    console.warn('[Session Warning] Không thể tải session cookies:', err.message);
  }
  return false;
}

/**
 * Checks if cookies exist.
 * @returns {boolean}
 */
export function hasSavedSession() {
  return fs.existsSync(COOKIES_FILE);
}

/**
 * Clear saved cookies.
 */
export function clearSession() {
  if (fs.existsSync(COOKIES_FILE)) {
    fs.unlinkSync(COOKIES_FILE);
    console.log('[Session] Đã xóa cookies cũ.');
  }
}
