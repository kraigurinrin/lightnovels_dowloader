import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import cliProgress from 'cli-progress';
import { parseNovelPage, parseChapterPage } from './parser.js';
import { loadSession, saveSession, hasSavedSession } from './session.js';
import { sleep, getRandomDelay, humanLikeScroll, checkBatchPause } from './anti-ban.js';
import { exportToEpub } from './exporters/epub.js';
import { exportToTxt } from './exporters/txt.js';
import { exportToHtml } from './exporters/html.js';
import { exportToMarkdown } from './exporters/markdown.js';

const OUTPUT_DIR = './downloads';

/**
 * Ensures the downloads directory exists.
 */
function ensureOutputDir() {
  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  }
}

/**
 * Downloads a novel from a URL and exports it to requested formats.
 * @param {string} url 
 * @param {object} options 
 */
export async function downloadNovel(url, options) {
  ensureOutputDir();
  
  // Decide headless mode: if no session saved, force headless: false so user can solve Cloudflare
  let runHeadless = options.headless;
  if (!hasSavedSession() && runHeadless) {
    console.log('[Scraper] Chưa tìm thấy session cũ. Chạy chế độ có giao diện (non-headless) để giải Cloudflare/Đăng nhập...');
    runHeadless = false;
  }

  console.log('[Scraper] Đang khởi động trình duyệt Edge...');
  let browser;
  try {
    browser = await chromium.launch({
      channel: 'msedge',
      headless: runHeadless
    });
  } catch (err) {
    console.warn('[Scraper Warning] Không khởi động được Edge qua Playwright. Thử lại với Chromium mặc định...');
    browser = await chromium.launch({
      headless: runHeadless
    });
  }

  // Create browser context with a real user agent
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0',
    viewport: { width: 1280, height: 800 },
    locale: 'vi-VN',
    timezoneId: 'Asia/Ho_Chi_Minh'
  });

  // Load old cookies if any
  await loadSession(context);

  const page = await context.newPage();
  
  try {
    console.log(`[Scraper] Đang mở trang truyện: ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    
    // Check if challenged by Cloudflare
    let isCloudflare = false;
    for (let i = 0; i < 15; i++) {
      const title = await page.title();
      if (title.includes('Cloudflare') || title.includes('Just a moment') || title.includes('Please wait')) {
        isCloudflare = true;
        if (i === 0) {
          console.log('[Scraper] Cloudflare bảo vệ được phát hiện. Vui lòng hoàn thành xác minh (nếu có)...');
        }
        await sleep(2000);
      } else {
        isCloudflare = false;
        break;
      }
    }

    if (isCloudflare) {
      if (runHeadless) {
        throw new Error('Bị chặn bởi Cloudflare trong chế độ ẩn danh (headless). Hãy chạy lại lệnh KHÔNG có flag --headless để vượt qua Cloudflare thủ công.');
      } else {
        console.log('[Scraper] Vui lòng giải CAPTCHA trên trình duyệt Edge đang mở...');
        // Wait until bypassed
        await page.waitForFunction(() => {
          const t = document.title;
          return !t.includes('Cloudflare') && !t.includes('Just a moment') && !t.includes('Please wait');
        }, { timeout: 300000 }); // Wait up to 5 minutes for user
      }
    }

    // Give a short delay to load the fully parsed novel info
    await sleep(2000);

    // Save cookies now that we are past Cloudflare
    await saveSession(context);

    // Parse the novel page
    const html = await page.content();
    const novelData = parseNovelPage(html, url);

    console.log('\n==================================================');
    console.log(`TÊN TRUYỆN: ${novelData.title}`);
    console.log(`Tác giả: ${novelData.author}`);
    console.log(`Tổng số chương tìm thấy: ${novelData.chapters.length}`);
    console.log('==================================================\n');

    if (novelData.chapters.length === 0) {
      throw new Error('Không tìm thấy chương nào để tải. Vui lòng kiểm tra lại URL truyện.');
    }

    // Filter chapters if range specified (e.g. 1-10)
    let chaptersToDownload = [...novelData.chapters];
    if (options.chapters) {
      const match = options.chapters.match(/^(\d+)-(\d+)$/);
      if (match) {
        const start = parseInt(match[1]) - 1;
        const end = parseInt(match[2]);
        chaptersToDownload = chaptersToDownload.slice(start, end);
        console.log(`[Scraper] Lọc danh sách tải: Từ chương ${start + 1} đến ${end} (Tổng: ${chaptersToDownload.length} chương)`);
      } else {
        console.warn(`[Scraper Warning] Phạm vi chương không hợp lệ: "${options.chapters}". Sử dụng định dạng: 1-50. Sẽ tải toàn bộ.`);
      }
    }

    const downloadedChapters = [];
    const progressBar = new cliProgress.SingleBar({
      format: 'Tải chương: [{bar}] {percentage}% | {value}/{total} chương | {chapterTitle}',
      hideCursor: true
    }, cliProgress.Presets.shades_classic);

    progressBar.start(chaptersToDownload.length, 0, { chapterTitle: 'Bắt đầu...' });

    // Loop through chapters and download
    for (let i = 0; i < chaptersToDownload.length; i++) {
      const chap = chaptersToDownload[i];
      progressBar.update(i, { chapterTitle: chap.title });

      // Anti-ban delay (except for the first chapter)
      if (i > 0) {
        const delay = getRandomDelay(options.minDelay, options.maxDelay);
        await sleep(delay);
      }

      // Check for batch pause (e.g. pause 30s after every 10 chapters)
      await checkBatchPause(i, 10, 30000);

      try {
        // Go to chapter URL
        await page.goto(chap.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        
        // Anti-ban human scrolling simulation
        await humanLikeScroll(page);

        // Fetch HTML content
        const chapHtml = await page.content();
        const parsedChap = parseChapterPage(chapHtml);

        // Optional: download images inside the chapter
        if (options.images && parsedChap.images.length > 0) {
          // In a real application, you'd fetch the images and save them locally,
          // for simplicity in this script we'll keep the remote URLs or we can save them.
          // Note: downloading images will send more requests to the server, increasing ban risk.
          console.log(`\n[Images] Phát hiện ${parsedChap.images.length} ảnh trong chương. Đang giữ liên kết ảnh...`);
        }

        downloadedChapters.push({
          ...chap,
          paragraphs: parsedChap.paragraphs,
          htmlContent: parsedChap.htmlContent
        });

      } catch (chapErr) {
        console.error(`\n[Scraper Error] Lỗi khi tải chương "${chap.title}":`, chapErr.message);
        // Add a placeholder chapter with error message so we don't crash
        downloadedChapters.push({
          ...chap,
          paragraphs: [`[Lỗi] Không thể tải được nội dung chương này: ${chapErr.message}`],
          htmlContent: `<p><strong>[Lỗi] Không thể tải được nội dung chương này.</strong></p>`
        });
        
        // Wait longer on error
        await sleep(10000);
      }
    }

    progressBar.update(chaptersToDownload.length, { chapterTitle: 'Hoàn thành tải!' });
    progressBar.stop();

    console.log('\n[Export] Đang tiến hành xuất các định dạng file...');
    
    const formats = options.format.split(',');
    const results = {};

    if (formats.includes('epub')) {
      results.epub = await exportToEpub(novelData, downloadedChapters, OUTPUT_DIR);
    }
    if (formats.includes('txt')) {
      results.txt = exportToTxt(novelData, downloadedChapters, OUTPUT_DIR);
    }
    if (formats.includes('html')) {
      results.html = exportToHtml(novelData, downloadedChapters, OUTPUT_DIR);
    }
    if (formats.includes('md') || formats.includes('markdown')) {
      results.markdown = exportToMarkdown(novelData, downloadedChapters, OUTPUT_DIR);
    }

    console.log('\n[Success] Quá trình tải và chuyển đổi hoàn tất!');
    console.log('Các file đầu ra:');
    Object.entries(results).forEach(([fmt, path]) => {
      console.log(`- ${fmt.toUpperCase()}: ${path}`);
    });

  } catch (err) {
    console.error('\n[Scraper Error] Lỗi nghiêm trọng xảy ra:', err.message);
    throw err;
  } finally {
    await browser.close();
    console.log('[Scraper] Đã đóng trình duyệt.');
  }
}
