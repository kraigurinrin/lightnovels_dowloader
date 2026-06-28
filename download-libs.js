import https from 'https';
import fs from 'fs';
import path from 'path';

const LIBS = [
  {
    url: 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',
    dest: './extension/lib/jszip.min.js'
  },
  {
    url: 'https://cdn.jsdelivr.net/npm/turndown/dist/turndown.js',
    dest: './extension/lib/turndown.js'
  }
];

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    const dir = path.dirname(dest);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const file = fs.createWriteStream(dest);
    https.get(url, (response) => {
      if (response.statusCode === 302 || response.statusCode === 301) {
        // Handle redirect
        downloadFile(response.headers.location, dest).then(resolve).catch(reject);
        return;
      }
      
      response.pipe(file);
      file.on('finish', () => {
        file.close();
        console.log(`[Downloaded] ${url} -> ${dest}`);
        resolve();
      });
    }).on('error', (err) => {
      fs.unlink(dest, () => {});
      console.error(`[Error Downloading] ${url}:`, err.message);
      reject(err);
    });
  });
}

async function main() {
  console.log('Downloading extension libraries...');
  for (const lib of LIBS) {
    try {
      await downloadFile(lib.url, lib.dest);
    } catch (e) {
      console.error('Failed to download library:', lib.url);
    }
  }
}

main();
