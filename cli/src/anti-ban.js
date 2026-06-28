/**
 * Utility function to sleep for a given number of milliseconds.
 * @param {number} ms 
 * @returns {Promise<void>}
 */
export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Returns a random number between min and max.
 * @param {number} min 
 * @param {number} max 
 * @returns {number}
 */
export function getRandomDelay(min = 3000, max = 8000) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * Mimics human scroll behavior on a page.
 * Scrolls down in chunks with short, random delays.
 * @param {import('playwright').Page} page 
 */
export async function humanLikeScroll(page) {
  try {
    const scrollHeight = await page.evaluate(() => document.body.scrollHeight);
    let currentPosition = 0;
    
    // We don't need to scroll the entire page all the way down, just enough to look human.
    // Let's scroll 3-5 times down.
    const steps = Math.floor(Math.random() * 3) + 3;
    const distancePerStep = Math.floor(scrollHeight / (steps + 1));
    
    for (let i = 0; i < steps; i++) {
      currentPosition += distancePerStep + (Math.floor(Math.random() * 100) - 50); // Add jitter
      if (currentPosition > scrollHeight) currentPosition = scrollHeight;
      
      await page.evaluate((pos) => {
        window.scrollTo({
          top: pos,
          behavior: 'smooth'
        });
      }, currentPosition);
      
      // Delay between scrolls (200ms - 800ms)
      await sleep(Math.floor(Math.random() * 600) + 200);
    }
    
    // Scroll back up slightly or to the top (some users check top)
    await page.evaluate(() => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    await sleep(300);
  } catch (err) {
    // If it fails, ignore (e.g. page navigated away or closed)
    console.warn('[Anti-ban Warning] Lỗi cuộn trang mô phỏng người dùng:', err.message);
  }
}

/**
 * Checks if a longer pause is needed after processing a number of chapters.
 * @param {number} index Current index of chapter being processed.
 * @param {number} batchSize Size of batch (e.g. 10 chapters).
 * @param {number} pauseMs Duration of pause in ms (e.g. 30000ms - 60000ms).
 * @returns {Promise<void>}
 */
export async function checkBatchPause(index, batchSize = 10, pauseMs = 30000) {
  if (index > 0 && index % batchSize === 0) {
    const duration = Math.floor(pauseMs + (Math.random() * 15000) - 7500); // Jitter pause
    console.log(`\n[Anti-ban] Đã tải xong ${index} chương. Nghỉ giải lao ${Math.round(duration/1000)} giây để tránh bị nghi ngờ...`);
    await sleep(duration);
  }
}
