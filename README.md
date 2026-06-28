# DocLN Light Novel Downloader

This toolkit is designed to download offline Light Novel files from the **docln.net** platform (and its mirrors like `ln.hako.vn`, `docln.sbs`). It is built specifically with rate-limiting and anti-ban mechanisms to avoid IP bans during batch downloading.

The project contains two distinct download solutions:
1. **CLI Script (Node.js + Playwright)**: A powerful command-line interface that controls an instance of the Edge browser to bypass Cloudflare protection and persist session authentication.
2. **Edge Extension (Manifest V3)**: A browser extension installed directly in Microsoft Edge, offering an inline download button overlay and a control modal directly inside the webpage.

Both tools support exporting to **EPUB**, **TXT**, **HTML**, and **Markdown (MD)** formats simultaneously.

---

## Anti-Ban Mechanism

To prevent Cloudflare security checks and avoid IP rate-limiting, the tools employ the following strategies:
- **Real Browser Automation**: Commands execute through a real Edge browser instance, presenting valid browser TLS/JA3 fingerprints.
- **Random Delays**: Random sleep intervals (e.g., 3s - 8s) are injected between chapter downloads to simulate natural reading behaviors.
- **Human-like Scrolling**: The browser scrolls down pages at varying rates and pauses periodically before extracting text.
- **Session / Cookie Reuse**: Session cookies generated from the initial bypass check are saved and reused, reducing the frequency of Cloudflare challenges.
- **Batch Pause**: The download pipeline pauses for an extended period (30s - 60s) after every batch of 10 chapters.

---

## 1. CLI Script Guide (Node.js)

Directory: `cli/`

### Installation
1. Ensure **Node.js** (v18 or higher recommended) is installed on your computer.
2. Open your terminal in the `cli/` directory and run the following command to install dependencies:
   ```bash
   npm.cmd install
   ```
3. Install browser binaries required by Playwright (if not already installed):
   ```bash
   npx playwright install chromium
   ```

### Usage
Start a download by running the `download` command with the novel URL:
```bash
node src/index.js download <NOVEL_URL> [options]
```

**Examples:**
```bash
# Download the complete novel and export to all 4 formats (EPUB, TXT, HTML, MD)
node src/index.js download https://docln.net/truyen/12345-novel-slug

# Export only EPUB and TXT, downloading chapters 1 to 50
node src/index.js download https://docln.net/truyen/12345-novel-slug -f epub,txt -c 1-50

# Run in headless mode (recommended after session cookies have been saved from a previous run)
node src/index.js download https://docln.net/truyen/12345-novel-slug --headless

# Customize random delays to range between 5 to 10 seconds between chapters
node src/index.js download https://docln.net/truyen/12345-novel-slug -d 5000-10000

# Clear old saved cookies to log in or solve Cloudflare again
node src/index.js download https://docln.net/truyen/12345-novel-slug --clear-session
```

**Available Options:**
- `-f, --format <types>`: Output format selection (default: `epub,txt,html,md`, comma-separated).
- `-c, --chapters <range>`: Selection of chapters to download (e.g., `1-50` to download chapters 1 to 50).
- `-d, --delay <range>`: Random delay range in milliseconds (default: `3000-8000`).
- `--headless`: Run the browser in headless mode (no visual window).
- `--no-images`: Skip downloading chapter images to speed up retrieval and reduce file size.
- `--clear-session`: Delete previously saved cookies in the `cookies/` folder before running.

---

## 2. Edge Extension Guide

Directory: `extension/`

### How to Install in Microsoft Edge
1. Open **Microsoft Edge**.
2. Navigate to the extension management page:
   ```text
   edge://extensions/
   ```
3. Toggle the **Developer mode** switch at the bottom-left corner of the page.
4. Click the **Load unpacked** button at the top-left corner.
5. Select the `extension/` directory of your project folder (`get ln/extension`).
6. The extension named **DocLN Downloader** will be added to your browser toolbar.

### How to Use
You can trigger downloads in two ways:

#### Option A: Download via Extension Popup
1. Navigate to the table of contents page of the novel on `docln.net`.
2. Click the **DocLN Downloader** icon in the Edge toolbar.
3. Select your output format (EPUB / TXT / HTML / MD).
4. Specify the download range (All chapters or select a range).
5. Adjust the **Speed & Anti-Ban** slider (recommended setting: 4s - 6s).
6. Click **Start Download** and monitor the progress.

#### Option B: Download Directly on the Page (Recommended)
1. On a novel's main page, a floating action button labeled **Download Novel** will appear at the bottom-right corner.
2. Click the **Download Novel** button.
3. An inline configuration modal will appear on the page.
4. Select format options, chapter ranges, and delays.
5. Click **Start Download**. The download progress bar will update directly on the page, and the browser will save the finished file automatically.

---

## Output Folder

- **CLI Script**: Downloaded files are saved to `cli/downloads/` inside the project folder.
- **Edge Extension**: Downloaded files are saved to your browser's default **Downloads** directory.
