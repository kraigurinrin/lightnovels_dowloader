'use strict';

const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');

const LIBS = [
  {
    name: 'jszip',
    url: 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',
    dest: path.join(__dirname, 'extension', 'lib', 'jszip.min.js')
  },
  {
    name: 'turndown',
    url: 'https://cdn.jsdelivr.net/npm/turndown@7.2.0/dist/turndown.js',
    dest: path.join(__dirname, 'extension', 'lib', 'turndown.js')
  }
];

const MAX_REDIRECTS = 5;

function downloadFile(url, dest, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > MAX_REDIRECTS) {
      reject(new Error(`Too many redirects for ${url}`));
      return;
    }

    const dir = path.dirname(dest);
    fs.mkdirSync(dir, { recursive: true });

    const client = url.startsWith('https:') ? https : http;
    const req = client.get(url, { timeout: 20000 }, (response) => {
      const { statusCode, headers } = response;

      if ([301, 302, 303, 307, 308].includes(statusCode) && headers.location) {
        response.resume();
        const nextUrl = new URL(headers.location, url).toString();
        downloadFile(nextUrl, dest, redirectCount + 1).then(resolve).catch(reject);
        return;
      }

      if (statusCode !== 200) {
        response.resume();
        reject(new Error(`HTTP ${statusCode} while downloading ${url}`));
        return;
      }

      const tempDest = `${dest}.tmp`;
      const file = fs.createWriteStream(tempDest);
      let bytes = 0;

      response.on('data', (chunk) => {
        bytes += chunk.length;
      });

      response.pipe(file);

      file.on('finish', () => {
        file.close((closeErr) => {
          if (closeErr) {
            fs.rmSync(tempDest, { force: true });
            reject(closeErr);
            return;
          }
          if (bytes === 0) {
            fs.rmSync(tempDest, { force: true });
            reject(new Error(`Downloaded file is empty: ${url}`));
            return;
          }
          fs.renameSync(tempDest, dest);
          console.log(`[Downloaded] ${url} -> ${dest} (${bytes} bytes)`);
          resolve();
        });
      });

      file.on('error', (err) => {
        fs.rmSync(tempDest, { force: true });
        reject(err);
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out for ${url}`));
    });

    req.on('error', (err) => {
      reject(err);
    });
  });
}

async function main() {
  console.log('Downloading extension libraries...');
  let failed = 0;

  for (const lib of LIBS) {
    try {
      await downloadFile(lib.url, lib.dest);
    } catch (err) {
      failed++;
      console.error(`[Error] Failed to download ${lib.name}: ${err.message}`);
    }
  }

  if (failed > 0) {
    process.exitCode = 1;
  } else {
    console.log('All libraries downloaded successfully.');
  }
}

main();
