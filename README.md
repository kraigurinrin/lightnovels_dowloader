# DocLN Light Novel Downloader

[![Install for Zen](https://img.shields.io/badge/Install-Zen_Browser-f76f53?style=for-the-badge)](https://kraigurinrin.github.io/lightnovels_dowloader/docln-downloader.xpi)
[![Download for Edge or Chrome](https://img.shields.io/badge/Download-Edge_/_Chrome_(.zip)-005fb8?style=for-the-badge)](https://github.com/kraigurinrin/lightnovels_dowloader/releases/latest/download/docln-downloader-extension.zip)
[![Open Web UI](https://img.shields.io/badge/Open-Web_UI-0f7b0f?style=for-the-badge)](https://kraigurinrin.github.io/lightnovels_dowloader/)

Toolkit for downloading Light Novels offline from **docln.net** and its mirrors (**docln.sbs**, **ln.hako.vn**).

Includes three ways to download:
1. **Web UI (`npm run ui` / `start-ui.bat`)**: Drag-and-drop or paste any DocLN novel link (or multiple links), choose the volumes you want, and it fetches the chapters, embeds offline cover/illustrations, and downloads the exported file.
2. **CLI Tool (`cli/`)**: Interactive terminal menu & scriptable CLI flags with local chapter cache & resume, failed-chapter retry, volume selection/splitting, and offline image embedding.
3. **Edge / Chrome Extension (`extension/`)**: Manifest V3 browser extension with toolbar popup and on-page download modal, `#chapter-c-protected` decryption, cover embedding, and background downloading.

Supported export formats: **EPUB**, **HTML** (self-contained offline reader with dark/sepia/light themes, font controls, search & mobile TOC drawer), **TXT**, and **Markdown (MD)**.

---

## 1. Web UI (Drop Link → Auto-Download)

- **Online, no server:** https://kraigurinrin.github.io/lightnovels_dowloader/
  1. Click **Download extension** on that page and unzip the file.
  2. Open `edge://extensions` or `chrome://extensions`, turn on **Developer mode**, select **Load unpacked** and choose the unzipped folder.
  3. Reload the page. It shows **Using extension** and is ready to use.

  **Zen Browser:** open `about:config`, set `xpinstall.signatures.required` to `false` once, then click [Install](https://kraigurinrin.github.io/lightnovels_dowloader/docln-downloader.xpi). No unzipping, and updates arrive automatically. Regular Firefox only accepts add-ons signed by Mozilla, so this file does not install there.

  The extension is required because DocLN does not let other websites read its pages. Keep the tab open while downloading. If a local or hosted server (see `render.yaml`) is running, the page uses that instead.
- **Local Launcher (Windows):** Double-click **`start-ui.bat`**
- **Terminal:**
  ```bash
  cd cli
  npm run ui
  ```
  *(Or `node cli/src/server.js` from the repo root. Pass `--no-open` to skip opening the browser automatically.)*

Your browser will open **`http://127.0.0.1:3456`**:
1. **Drop or paste** any novel link — e.g. `https://docln.net/truyen/9193-kurasu-de-nibanme-ni-kawaii-onna-no-ko-to-tomodachi-ni-natta` — anywhere on the page (chapter links are automatically converted to the full novel TOC, and multiple links per line are queued).
2. Pick the volumes or chapter range and select **Download selected**, or select **Download all**. To skip this step, turn on **Start automatically**.
3. When finished, files are saved in `cli/downloads/` and automatically downloaded in your browser (plus 1-click **Read HTML** / **Open Folder** buttons).
4. Click the top-right **Cookies** pill to import Cloudflare cookies (paste JSON/header/table or drop a `cookies.json` file) or manage cached novels.

> **Forks and other hosts:** the backend only accepts requests from localhost, its own address, and this project's GitHub Pages site. To use a UI hosted elsewhere, set `CORS_ORIGIN` to its origin, e.g. `CORS_ORIGIN=https://you.github.io`.

---

## 2. CLI Tool (Node.js)

Directory: `cli/`

### Installation
1. Install **Node.js v18+**
2. Install dependencies:
   ```bash
   cd cli
   npm install
   ```
   *(On Windows PowerShell if execution policy blocks `npm`, run `npm.cmd install`.)*

### Interactive Mode

```bash
npm start
# or from repo root:
node cli/src/index.js
```

Menu options:
- `[1] Download a novel` — choose mirror mode, format(s), scope (all / chapter range / specific volumes), per-volume splitting, offline image embedding, resume cache, and concurrency.
- `[2] Import cookies` — paste JSON (Cookie-Editor), DevTools Application > Cookies table (multi-line supported), raw `Cookie:` header, or point to a `.json`/`.txt` cookie file.
- `[3] Clear saved session/cookies`
- `[4] Manage chapter cache` — inspect or clear cached novels.

### Command-Line Flags (Non-Interactive Mode)

```bash
node cli/src/index.js <novel-url> [options]
```

| Flag | Description |
| :--- | :--- |
| `-f, --format <list>` | Export format(s): `epub`, `txt`, `html`, `md` (comma-separated, default: `epub`) |
| `-c, --chapters <range>` | Chapter selection: e.g. `1-50`, `10-`, `-20`, `1-5,10-15` |
| `-v, --volumes <range>` | Volume selection: e.g. `1`, `1-3`, `2,4` |
| `--split-volumes` | Export separate file(s) per volume |
| `-n, --concurrency <num>` | Concurrent chapter downloads (`1`–`15`, default: `5`) |
| `-m, --mirror <mode>` | `auto` (default, auto-fallback), `original`, `docln.sbs`, `docln.net`, `ln.hako.vn` |
| `--no-images` | Skip downloading/embedding offline cover & chapter images |
| `--no-cache` | Ignore cached chapters and re-download fresh |
| `-o, --output <dir>` | Custom output directory (default: `cli/downloads/`) |
| `--import-cookies <file>` | Import cookies from a JSON/text file |
| `--clear-cookies` | Delete saved cookies |
| `--clear-cache` | Clear local chapter & image cache |
| `-h, --help` | Show help message |

Examples:
```bash
# Download full novel as EPUB + offline HTML with 5 concurrent workers
node cli/src/index.js https://docln.net/truyen/12345-example -f epub,html -n 5

# Download Volumes 1 to 2 and export one EPUB per volume
node cli/src/index.js https://docln.net/truyen/12345-example -v 1-2 --split-volumes

# Import cookies exported from Cookie-Editor
node cli/src/index.js --import-cookies ./cookies.json
```

### Importing Cookies (Bypassing Cloudflare)

> **Important:** Cloudflare's `cf_clearance` cookie is `HttpOnly`, so `document.cookie` in the Console **cannot** read it.

Use one of these methods instead:
1. **Cookie-Editor extension** (easiest): visit `docln.net` (or `docln.sbs`), solve any check, click **Export → JSON**, then import via option `[2]` or `--import-cookies`.
2. **DevTools Network tab**: open `F12` → **Network**, reload the page, click the main document request → **Request Headers**, copy the full `Cookie:` value, and paste into option `[2]`.
3. **DevTools Application tab**: open `F12` → **Application → Cookies**, select all rows, copy, and paste the multi-line table into option `[2]`.

Cookies are stored locally in `cli/cookies/docln_cookies.json` (git-ignored).

### Running Tests

```bash
cd cli
npm test
```

---

## 3. Browser Extension (Edge / Chrome — Manifest V3)

Directory: `extension/`

### Installation
1. Open `edge://extensions/` (or `chrome://extensions/`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `extension/` folder.

*(Optional: to re-download bundled extension libraries `jszip` and `turndown`, run `node download-libs.js` from the repo root.)*

### Usage
- **On-page button**: Open any novel table-of-contents page (`/truyen/<slug>`) and click **Download novel** at the bottom-right corner.
- **Toolbar popup**: Click the **DocLN Downloader** extension icon on any novel page.
- Choose **EPUB**, **HTML**, **TXT**, or **MD**, select **All**, a **Single Volume**, or a **Custom Chapter Range**, adjust request delay (`0s`–`10s`), and click **Start download**. Downloads continue in the background even if you close the popup or switch tabs.

---

## Output Locations

- **CLI**: `cli/downloads/<YYYY-MM-DD>_<Novel Title>/` (or `--output <dir>`)
- **CLI Cache**: `cli/.cache/` (git-ignored; enables resume, failed-chapter retries, and fast re-exports)
- **Extension**: Your browser's default Downloads folder (with Save As prompt)
