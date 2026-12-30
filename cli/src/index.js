#!/usr/bin/env node
import readline from 'readline';
import fs from 'fs';
import { parseArgs } from 'util';
import { downloadNovel, fetchPage, DEFAULT_OUTPUT_DIR } from './scraper.js';
import { parseNovelPage } from './parser.js';
import {
  importCookieString,
  importCookiesFromFile,
  clearSession,
  getSessionInfo
} from './session.js';
import { listCachedNovels, clearCache } from './cache.js';

// --- Readline Helpers ---

function createRL() {
  return readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });
}

function ask(rl, question) {
  return new Promise(resolve => {
    rl.question(question, answer => {
      resolve(answer.trim());
    });
  });
}

/**
 * Reads multi-line input from stdin until the user enters an empty line (or "END").
 * Fixes pasting multi-line DevTools cookie tables and JSON arrays.
 */
function askMultiline(rl, promptText) {
  return new Promise(resolve => {
    console.log(promptText);
    const lines = [];

    const onLine = (line) => {
      const trimmed = line.trim();
      if ((trimmed === '' && lines.length > 0) || trimmed.toUpperCase() === 'END') {
        rl.removeListener('line', onLine);
        resolve(lines.join('\n').trim());
        return;
      }
      if (trimmed !== '' || lines.length > 0) {
        lines.push(line);
      }
    };

    rl.on('line', onLine);
  });
}

// --- CLI Help & Non-Interactive Mode ---

function printHelp() {
  console.log(`
DocLN Light Novel Downloader CLI v2.1

Usage:
  node src/index.js                          Start interactive menu
  node src/index.js <novel-url> [options]    Download directly (non-interactive)

Options:
  -f, --format <list>        Export format(s): epub, txt, html, md (comma-separated, default: epub)
  -c, --chapters <range>     Chapter range: e.g. 1-50, 10-, -20, 1-5,10-15
  -v, --volumes <range>      Volume selection: e.g. 1, 1-3, 2,4
      --split-volumes        Export separate file(s) per volume
  -n, --concurrency <num>    Concurrent chapter requests (1-15, default: 5)
  -m, --mirror <mode>        Mirror mode: auto | original | docln.sbs | docln.net | ln.hako.vn
      --no-images            Skip downloading/embedding offline cover & chapter images
      --no-cache             Ignore cached chapters and re-download fresh
  -o, --output <dir>         Custom output directory (default: cli/downloads)
      --import-cookies <file> Import cookies from a JSON or text file
      --clear-cookies        Delete saved cookies
      --clear-cache          Clear all cached chapters and images
  -h, --help                 Show this help message

Examples:
  node src/index.js https://docln.net/truyen/12345-example -f epub,html -n 5
  node src/index.js https://docln.net/truyen/12345-example -v 1-2 --split-volumes
  node src/index.js --import-cookies ./cookies.json
`);
}

async function runCliArgs(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      format: { type: 'string', short: 'f', default: 'epub' },
      chapters: { type: 'string', short: 'c' },
      volumes: { type: 'string', short: 'v' },
      'split-volumes': { type: 'boolean', default: false },
      concurrency: { type: 'string', short: 'n', default: '5' },
      mirror: { type: 'string', short: 'm', default: 'auto' },
      'no-images': { type: 'boolean', default: false },
      'no-cache': { type: 'boolean', default: false },
      output: { type: 'string', short: 'o' },
      'import-cookies': { type: 'string' },
      'clear-cookies': { type: 'boolean', default: false },
      'clear-cache': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false }
    }
  });

  if (values.help) {
    printHelp();
    return;
  }

  if (values['clear-cookies']) {
    clearSession();
  }

  if (values['clear-cache']) {
    clearCache();
    console.log('[Cache] All cached chapters and images cleared.');
  }

  if (values['import-cookies']) {
    const res = importCookiesFromFile(values['import-cookies']);
    console.log(`[Session] Imported ${res.count} cookies.`);
    if (!res.hasCfClearance) {
      console.warn('[Warning] cf_clearance cookie not found — Cloudflare-protected pages may still block requests.');
    }
  }

  const url = positionals[0];
  if (!url) {
    if (!values['clear-cookies'] && !values['clear-cache'] && !values['import-cookies']) {
      printHelp();
    }
    return;
  }

  const concurrency = Math.max(1, Math.min(15, parseInt(values.concurrency, 10) || 5));

  await downloadNovel(url, {
    format: values.format,
    chapters: values.chapters || null,
    volumes: values.volumes || null,
    splitByVolume: values['split-volumes'],
    concurrency,
    mirror: values.mirror || 'auto',
    images: !values['no-images'],
    useCache: !values['no-cache'],
    outputDir: values.output || DEFAULT_OUTPUT_DIR
  });
}

// --- Interactive UI ---

function printHeader() {
  console.clear();
  console.log('');
  console.log('  +--------------------------------------------+');
  console.log('  |    DOCLN LIGHT NOVEL DOWNLOADER  v2.1      |');
  console.log('  |   Fast Mode | Cache & Resume | Offline Art |');
  console.log('  +--------------------------------------------+');
  console.log('');
}

function printMenu() {
  const session = getSessionInfo();
  let sessionStatus = 'No cookies saved';
  if (session.exists) {
    const cfLabel = session.hasCfClearance ? 'cf_clearance: OK' : 'cf_clearance: missing';
    sessionStatus = `Active (${session.count} cookies, ${cfLabel})`;
  }

  const cachedNovels = listCachedNovels();
  console.log(`  Session: ${sessionStatus}`);
  console.log(`  Cache:   ${cachedNovels.length} novel(s) cached`);
  console.log('');
  console.log('  Select an option:');
  console.log('    [1] Download a novel');
  console.log('    [2] Import cookies (JSON / file / DevTools / Cookie header)');
  console.log('    [3] Clear saved session/cookies');
  console.log('    [4] Manage chapter cache');
  console.log('    [0] Exit');
  console.log('');
}

// --- Interactive Feature: Download Novel ---

async function handleDownload(rl) {
  console.log('\n  -- DOWNLOAD NOVEL --\n');

  // 1. URL
  const url = await ask(rl, '  Enter novel URL: ');
  if (!url) {
    console.log('  [Error] URL cannot be empty.');
    return;
  }

  if (!url.includes('docln') && !url.includes('hako') && !url.includes('ln.')) {
    console.log('  [Warning] URL does not look like a docln.net / hako link. Continuing anyway...');
  }

  // 2. Mirror
  console.log('\n  Mirror mode:');
  console.log('    [1] Auto (use URL host, auto-fallback to mirrors on error - default)');
  console.log('    [2] Prefer docln.sbs');
  console.log('    [3] Prefer docln.net');
  console.log('    [4] Prefer ln.hako.vn');
  console.log('    [5] Original URL only (no fallback)');
  console.log('');

  const mirrorChoice = await ask(rl, '  Enter choice (default: 1): ');
  const mirrorMap = {
    '1': 'auto',
    '2': 'docln.sbs',
    '3': 'docln.net',
    '4': 'ln.hako.vn',
    '5': 'original',
    '': 'auto'
  };
  const mirror = mirrorMap[mirrorChoice] || 'auto';
  console.log(`  -> Mirror: ${mirror}`);

  // 3. Export Format
  console.log('\n  Select export format:');
  console.log('    [1] All (EPUB + TXT + HTML + MD)');
  console.log('    [2] EPUB (default)');
  console.log('    [3] TXT');
  console.log('    [4] HTML');
  console.log('    [5] Markdown (MD)');
  console.log('    [6] EPUB + TXT');
  console.log('');

  const formatChoice = await ask(rl, '  Enter choice (default: 2): ');
  const formatMap = {
    '1': 'epub,txt,html,md',
    '2': 'epub',
    '3': 'txt',
    '4': 'html',
    '5': 'md',
    '6': 'epub,txt',
    '': 'epub'
  };
  const format = formatMap[formatChoice] || 'epub';
  console.log(`  -> Format: ${format.toUpperCase()}`);

  // 4. Scope: All / Chapter Range / Volumes
  console.log('\n  Select download scope:');
  console.log('    [1] All chapters (default)');
  console.log('    [2] Chapter range (e.g. 1-50, 10-, 1-5,12)');
  console.log('    [3] Select specific volumes (fetches TOC preview first)');
  console.log('');

  const scopeChoice = await ask(rl, '  Enter choice (default: 1): ');
  let chapters = null;
  let volumes = null;

  if (scopeChoice === '2') {
    const range = await ask(rl, '  Enter chapter range (e.g. 1-50, 10-, 1-5,10-15): ');
    if (range) {
      chapters = range;
      console.log(`  -> Chapters: ${range}`);
    }
  } else if (scopeChoice === '3') {
    console.log('\n  Fetching volume list...');
    try {
      const { html, finalUrl } = await fetchPage(url, { mirror });
      const preview = parseNovelPage(html, finalUrl);
      if (preview.volumes.length === 0) {
        console.log('  [Warning] Could not detect volumes; downloading all chapters.');
      } else {
        console.log(`\n  Volumes in "${preview.title}":`);
        preview.volumes.forEach((v, idx) => {
          console.log(`    [${idx + 1}] ${v.title} (${v.chapters.length} chapters)`);
        });
        console.log('');
        const volInput = await ask(rl, '  Enter volume numbers/range (e.g. 1, 1-3, 2,4): ');
        if (volInput) {
          volumes = volInput;
          console.log(`  -> Volumes: ${volumes}`);
        }
      }
    } catch (err) {
      console.log(`  [Warning] Volume preview failed (${err.message}). Continuing with full download.`);
    }
  }

  // 5. Split by volume?
  const splitAns = await ask(rl, '\n  Export separate files per volume? (y/N): ');
  const splitByVolume = splitAns.toLowerCase() === 'y';

  // 6. Offline images?
  const imgAns = await ask(rl, '  Embed offline cover & chapter images? (Y/n): ');
  const images = imgAns.toLowerCase() !== 'n';

  // 7. Cache / Resume?
  const cacheAns = await ask(rl, '  Resume from local chapter cache if available? (Y/n): ');
  const useCache = cacheAns.toLowerCase() !== 'n';

  // 8. Concurrency
  console.log('\n  Concurrent downloads:');
  console.log('    [1] 3 chapters at once (safe)');
  console.log('    [2] 5 chapters at once (fast - default)');
  console.log('    [3] 10 chapters at once (very fast)');
  console.log('');

  const concurrencyChoice = await ask(rl, '  Enter choice (default: 2): ');
  const concurrencyMap = { '1': 3, '2': 5, '3': 10, '': 5 };
  const concurrency = concurrencyMap[concurrencyChoice] || 5;

  // 9. Confirm
  console.log('\n  ------------------------------------------');
  console.log(`  URL:           ${url}`);
  console.log(`  Mirror:        ${mirror}`);
  console.log(`  Format:        ${format.toUpperCase()}`);
  console.log(`  Scope:         ${volumes ? `Volumes ${volumes}` : chapters ? `Chapters ${chapters}` : 'All'}`);
  console.log(`  Split volumes: ${splitByVolume ? 'Yes' : 'No'}`);
  console.log(`  Offline art:   ${images ? 'Yes' : 'No'}`);
  console.log(`  Use cache:     ${useCache ? 'Yes' : 'No'}`);
  console.log(`  Concurrency:   ${concurrency} chapters at once`);
  console.log('  ------------------------------------------');

  const confirm = await ask(rl, '\n  Start download? (Enter = Yes / n = Cancel): ');
  if (confirm.toLowerCase() === 'n') {
    console.log('  Cancelled.');
    return;
  }

  console.log('');

  await downloadNovel(url, {
    format,
    chapters,
    volumes,
    splitByVolume,
    concurrency,
    mirror,
    images,
    useCache,
    onAskRetry: async (failedCount) => {
      const retryAns = await ask(
        rl,
        `\n  ${failedCount} chapter(s) failed. Retry failed chapters now? (Y/n): `
      );
      return retryAns.toLowerCase() !== 'n';
    }
  });
}

// --- Interactive Feature: Import Cookies ---

async function handleImportCookie(rl) {
  console.log('\n  -- IMPORT COOKIES FROM BROWSER --\n');
  console.log('  Note: Cloudflare "cf_clearance" is HttpOnly, so document.cookie cannot read it.');
  console.log('  Recommended ways to export cookies for docln.net / docln.sbs:');
  console.log('    A) Cookie-Editor extension -> Export as JSON (paste JSON or enter .json file path)');
  console.log('    B) DevTools (F12) -> Network -> click a docln request -> Request Headers -> copy "Cookie:" value');
  console.log('    C) DevTools (F12) -> Application -> Cookies -> select all rows -> copy & paste table\n');

  const mode = await ask(rl, '  Import from [1] Paste text/JSON/table  or  [2] File path (default: 1): ');

  try {
    let result;
    if (mode === '2') {
      const filePath = await ask(rl, '  Enter path to cookie file: ');
      if (!filePath) {
        console.log('  [Error] File path cannot be empty.');
        return;
      }
      result = importCookiesFromFile(filePath.replace(/^["']|["']$/g, ''));
    } else {
      const raw = await askMultiline(
        rl,
        '  Paste cookies below (multi-line supported). Press Enter on a blank line (or type END) when done:'
      );
      if (!raw) {
        console.log('  [Error] Cookie input cannot be empty.');
        return;
      }
      // Convenience: if user pasted an existing file path in paste mode, read it
      const unquoted = raw.replace(/^["']|["']$/g, '');
      if (!raw.includes('\n') && !raw.includes('=') && fs.existsSync(unquoted)) {
        result = importCookiesFromFile(unquoted);
      } else {
        result = importCookieString(raw);
      }
    }

    console.log(`\n  Done. Imported ${result.count} cookie(s).`);
    if (result.hasCfClearance) {
      console.log('  [OK] cf_clearance cookie detected.');
    } else {
      console.log('  [Warning] cf_clearance cookie was NOT found in this import.');
      console.log('            If Cloudflare still blocks downloads, copy cookies from DevTools Network/Application or Cookie-Editor.');
    }
  } catch (err) {
    console.error(`  [Error] ${err.message}`);
  }
}

// --- Interactive Feature: Clear Session ---

async function handleClearSession(rl) {
  console.log('');
  const confirm = await ask(rl, '  Confirm delete saved cookies? (y/n): ');
  if (confirm.toLowerCase() === 'y') {
    clearSession();
  } else {
    console.log('  Cancelled.');
  }
}

// --- Interactive Feature: Manage Cache ---

async function handleManageCache(rl) {
  console.log('\n  -- CHAPTER CACHE --\n');
  const cached = listCachedNovels();
  if (cached.length === 0) {
    console.log('  No cached novels found.');
    return;
  }

  cached.forEach((item, idx) => {
    const failedText = item.failedCount > 0 ? `, ${item.failedCount} failed` : '';
    console.log(`    [${idx + 1}] ${item.title} (${item.cachedCount} ok${failedText})`);
  });

  console.log('');
  console.log('    [a] Clear ALL cached novels');
  console.log('    [0] Back');
  console.log('');

  const choice = await ask(rl, '  Enter novel number to clear, "a" for all, or 0 to go back: ');
  if (choice.toLowerCase() === 'a') {
    clearCache();
    console.log('  Cleared all cached novels.');
  } else if (/^\d+$/.test(choice)) {
    const idx = parseInt(choice, 10) - 1;
    if (idx >= 0 && idx < cached.length) {
      clearCache(cached[idx].novelId);
      console.log(`  Cleared cache for "${cached[idx].title}".`);
    }
  }
}

// --- Main Entrypoint ---

async function runInteractive() {
  const rl = createRL();

  let running = true;
  while (running) {
    printHeader();
    printMenu();

    const choice = await ask(rl, '  Enter choice: ');

    switch (choice) {
      case '1':
        try {
          await handleDownload(rl);
        } catch (err) {
          console.error(`\n  [Error] ${err.message}`);
        }
        console.log('');
        await ask(rl, '  Press Enter to return to menu...');
        break;

      case '2':
        await handleImportCookie(rl);
        console.log('');
        await ask(rl, '  Press Enter to return to menu...');
        break;

      case '3':
        await handleClearSession(rl);
        console.log('');
        await ask(rl, '  Press Enter to return to menu...');
        break;

      case '4':
        await handleManageCache(rl);
        console.log('');
        await ask(rl, '  Press Enter to return to menu...');
        break;

      case '0':
        running = false;
        console.log('\n  Goodbye.\n');
        break;

      default:
        console.log('\n  [Error] Invalid choice. Please enter 0-4.');
        await ask(rl, '  Press Enter to try again...');
        break;
    }
  }

  rl.close();
}

async function main() {
  const cliArgs = process.argv.slice(2);
  if (cliArgs.length > 0) {
    await runCliArgs(cliArgs);
  } else {
    await runInteractive();
  }
}

main().catch(err => {
  console.error('\n[Fatal Error]', err.message);
  process.exit(1);
});
