import { Command } from 'commander';
import { downloadNovel } from './scraper.js';
import { clearSession } from './session.js';

const program = new Command();

program
  .name('docln-downloader')
  .description('Công cụ tải truyện tự động từ docln.net tránh bị ban IP')
  .version('1.0.0');

program
  .command('download')
  .description('Tải truyện từ URL docln.net')
  .argument('<url>', 'Đường dẫn truyện (URL)')
  .option('-f, --format <types>', 'Định dạng xuất (epub, txt, html, md) phân tách bằng dấu phẩy', 'epub,txt,html,md')
  .option('-c, --chapters <range>', 'Phạm vi chương cần tải (ví dụ: 1-50)')
  .option('-d, --delay <range>', 'Khoảng delay ngẫu nhiên tính bằng ms (ví dụ: 3000-8000)', '3000-8000')
  .option('--headless', 'Chạy ẩn trình duyệt (khuyên dùng khi đã có session cũ)', false)
  .option('--no-images', 'Không tải ảnh minh họa')
  .option('--clear-session', 'Xóa session/cookies cũ trước khi chạy', false)
  .action(async (url, options) => {
    try {
      if (options.clearSession) {
        clearSession();
      }

      // Parse delay options
      let minDelay = 3000;
      let maxDelay = 8000;
      if (options.delay) {
        const match = options.delay.match(/^(\d+)-(\d+)$/);
        if (match) {
          minDelay = parseInt(match[1]);
          maxDelay = parseInt(match[2]);
        }
      }

      const downloadOptions = {
        format: options.format.toLowerCase(),
        chapters: options.chapters,
        minDelay,
        maxDelay,
        headless: !!options.headless,
        images: !options.noImages
      };

      console.log('--- KHỞI ĐỘNG DOCLN DOWNLOADER CLI ---');
      console.log(`URL: ${url}`);
      console.log(`Định dạng tải: ${downloadOptions.format}`);
      console.log(`Delay giữa mỗi chương: ${minDelay}ms - ${maxDelay}ms`);
      console.log(`Headless mode: ${downloadOptions.headless}`);
      console.log(`Ảnh minh họa: ${downloadOptions.images}`);
      console.log('------------------------------------');

      await downloadNovel(url, downloadOptions);
      process.exit(0);
    } catch (err) {
      console.error('\n[Fatal Error] Chương trình dừng đột ngột do lỗi:', err.message);
      process.exit(1);
    }
  });

program.parse(process.argv);
