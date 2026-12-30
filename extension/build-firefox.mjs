/*
 * Builds the Firefox / Zen package (.xpi) and its update manifest from the Chrome extension.
 * Usage: node extension/build-firefox.mjs <output folder>
 */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SITE = 'https://kraigurinrin.github.io/lightnovels_dowloader';
const ADDON_ID = 'docln-downloader@kraigurinrin.github.io';
const XPI_NAME = 'docln-downloader.xpi';
const JSZip = createRequire(import.meta.url)('./lib/jszip.min.js');

const outDir = path.resolve(process.argv[2] || '.');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf-8'));
const worker = manifest.background.service_worker;
const libs = [...fs.readFileSync(path.join(ROOT, worker), 'utf-8').matchAll(/importScripts\('\.\.\/(.+?)'\)/g)];

manifest.background = { scripts: [...libs.map((m) => m[1]), worker] };
manifest.browser_specific_settings = {
  gecko: {
    id: ADDON_ID,
    strict_min_version: '128.0',
    update_url: `${SITE}/firefox-updates.json`,
    data_collection_permissions: { required: ['none'] }
  }
};

const zip = new JSZip();
zip.file('manifest.json', JSON.stringify(manifest, null, 2));
for (const dir of ['background', 'content', 'lib', 'popup']) {
  for (const name of fs.readdirSync(path.join(ROOT, dir))) {
    zip.file(`${dir}/${name}`, fs.readFileSync(path.join(ROOT, dir, name)));
  }
}

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, XPI_NAME),
  await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
);
const update = { version: manifest.version, update_link: `${SITE}/${XPI_NAME}` };
fs.writeFileSync(
  path.join(outDir, 'firefox-updates.json'),
  JSON.stringify({ addons: { [ADDON_ID]: { updates: [update] } } }, null, 2)
);
console.log(`Built ${XPI_NAME} ${manifest.version}`);
