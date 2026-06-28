import fs from 'fs';
import path from 'path';

/**
 * Exports novel data to a single beautiful HTML file with CSS styling and navigation.
 * @param {object} novelMetadata 
 * @param {Array<object>} chapters 
 * @param {string} outputPath 
 */
export function exportToHtml(novelMetadata, chapters, outputPath) {
  const safeTitle = novelMetadata.title.replace(/[\\/:*?"<>|]/g, '_');
  const filename = `${safeTitle}.html`;
  const fileFullPath = path.join(outputPath, filename);
  
  // Build sidebar table of contents links
  let tocItems = '';
  let chapterSections = '';

  chapters.forEach((chap, idx) => {
    const sectionId = `chapter-${idx + 1}`;
    tocItems += `<a href="#${sectionId}" class="toc-link">
      <span class="toc-vol">${chap.volumeTitle}</span>
      <span class="toc-title">${chap.title}</span>
    </a>`;

    // Try to convert paragraph arrays to structured HTML if htmlContent is missing or clean it
    let bodyHtml = '';
    if (chap.htmlContent) {
      bodyHtml = chap.htmlContent;
    } else if (chap.paragraphs) {
      bodyHtml = chap.paragraphs.map(p => `<p>${p}</p>`).join('\n');
    }

    chapterSections += `
      <section id="${sectionId}" class="chapter-section card">
        <div class="chapter-meta">
          <span class="badge">${chap.volumeTitle}</span>
        </div>
        <h2 class="chapter-heading">${chap.title}</h2>
        <hr class="divider" />
        <div class="chapter-body">
          ${bodyHtml}
        </div>
      </section>
    `;
  });

  const htmlContent = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${novelMetadata.title} - Light Novel Offline</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Lora:ital,wght@0,400;0,700;1,400&family=Outfit:wght@300;400;600;700&display=swap" rel="stylesheet">
  <style>
    :root {
      --bg-color: #0f172a;
      --panel-bg: rgba(30, 41, 59, 0.7);
      --border-color: rgba(255, 255, 255, 0.1);
      --text-main: #f1f5f9;
      --text-muted: #94a3b8;
      --primary: #38bdf8;
      --primary-hover: #0ea5e9;
      --accent: #ec4899;
      --card-bg: #1e293b;
      --font-heading: 'Outfit', sans-serif;
      --font-body: 'Lora', serif;
    }

    /* Light Theme Styles */
    @media (prefers-color-scheme: light) {
      :root {
        --bg-color: #f8fafc;
        --panel-bg: rgba(255, 255, 255, 0.8);
        --border-color: rgba(0, 0, 0, 0.08);
        --text-main: #1e293b;
        --text-muted: #64748b;
        --primary: #0284c7;
        --primary-hover: #0369a1;
        --accent: #db2777;
        --card-bg: #ffffff;
      }
    }

    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }

    body {
      background-color: var(--bg-color);
      color: var(--text-main);
      font-family: var(--font-body);
      font-size: 1.15rem;
      line-height: 1.8;
      display: flex;
      height: 100vh;
      overflow: hidden;
      transition: background-color 0.3s ease, color 0.3s ease;
    }

    /* Scrollbars */
    ::-webkit-scrollbar {
      width: 8px;
    }
    ::-webkit-scrollbar-track {
      background: transparent;
    }
    ::-webkit-scrollbar-thumb {
      background: var(--border-color);
      border-radius: 4px;
    }
    ::-webkit-scrollbar-thumb:hover {
      background: var(--text-muted);
    }

    /* Layout */
    .sidebar {
      width: 320px;
      background-color: var(--panel-bg);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      border-right: 1px solid var(--border-color);
      display: flex;
      flex-direction: column;
      height: 100%;
      flex-shrink: 0;
      z-index: 10;
    }

    .main-content {
      flex-grow: 1;
      height: 100%;
      overflow-y: auto;
      scroll-behavior: smooth;
      padding: 2rem;
      display: flex;
      justify-content: center;
    }

    .container {
      max-width: 800px;
      width: 100%;
      padding-bottom: 5rem;
    }

    /* Sidebar Novel Header */
    .novel-header {
      padding: 1.5rem;
      border-bottom: 1px solid var(--border-color);
    }

    .novel-title {
      font-family: var(--font-heading);
      font-size: 1.4rem;
      font-weight: 700;
      color: var(--text-main);
      margin-bottom: 0.5rem;
      line-height: 1.3;
    }

    .novel-author {
      font-family: var(--font-heading);
      font-size: 0.9rem;
      color: var(--text-muted);
    }

    /* Sidebar TOC */
    .toc {
      overflow-y: auto;
      flex-grow: 1;
      padding: 0.5rem;
    }

    .toc-title-header {
      font-family: var(--font-heading);
      font-size: 0.8rem;
      text-transform: uppercase;
      letter-spacing: 0.1em;
      color: var(--text-muted);
      padding: 1rem 1rem 0.5rem 1rem;
    }

    .toc-link {
      display: flex;
      flex-direction: column;
      padding: 0.8rem 1rem;
      border-radius: 8px;
      color: var(--text-main);
      text-decoration: none;
      font-size: 0.9rem;
      transition: all 0.2s ease;
      margin-bottom: 0.2rem;
      border: 1px solid transparent;
    }

    .toc-link:hover {
      background-color: var(--border-color);
      border-color: rgba(255, 255, 255, 0.05);
    }

    .toc-link.active {
      background-color: var(--primary);
      color: #ffffff;
    }

    .toc-link.active .toc-muted,
    .toc-link.active .toc-vol {
      color: rgba(255, 255, 255, 0.8);
    }

    .toc-vol {
      font-family: var(--font-heading);
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--accent);
      text-transform: uppercase;
      margin-bottom: 0.2rem;
    }

    .toc-title {
      font-family: var(--font-heading);
      font-weight: 500;
    }

    /* Introduction/Cover section */
    .intro-section {
      text-align: center;
      margin-bottom: 4rem;
      padding: 2rem;
    }

    .cover-container {
      margin-bottom: 2rem;
    }

    .novel-cover {
      max-width: 240px;
      border-radius: 12px;
      box-shadow: 0 10px 25px rgba(0, 0, 0, 0.3);
      border: 1px solid var(--border-color);
    }

    .intro-title {
      font-family: var(--font-heading);
      font-size: 2.5rem;
      font-weight: 700;
      margin-bottom: 0.5rem;
    }

    .intro-author {
      font-family: var(--font-heading);
      font-size: 1.2rem;
      color: var(--text-muted);
      margin-bottom: 2rem;
    }

    .summary-box {
      background-color: var(--card-bg);
      border: 1px solid var(--border-color);
      border-radius: 12px;
      padding: 2rem;
      text-align: left;
      margin-top: 2rem;
    }

    .summary-title {
      font-family: var(--font-heading);
      font-weight: 600;
      margin-bottom: 1rem;
      color: var(--primary);
    }

    /* Chapters Content */
    .card {
      background-color: var(--card-bg);
      border: 1px solid var(--border-color);
      border-radius: 16px;
      padding: 3rem;
      box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06);
    }

    .chapter-section {
      margin-bottom: 4rem;
      scroll-margin-top: 2rem;
    }

    .chapter-meta {
      margin-bottom: 0.8rem;
    }

    .badge {
      display: inline-block;
      font-family: var(--font-heading);
      font-size: 0.75rem;
      font-weight: 600;
      background-color: var(--border-color);
      color: var(--accent);
      padding: 0.3rem 0.8rem;
      border-radius: 20px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    .chapter-heading {
      font-family: var(--font-heading);
      font-size: 2rem;
      font-weight: 700;
      margin-bottom: 1.5rem;
      line-height: 1.3;
    }

    .divider {
      border: 0;
      height: 1px;
      background: linear-gradient(to right, var(--primary), transparent);
      margin-bottom: 2rem;
    }

    .chapter-body p {
      margin-bottom: 1.5rem;
      text-align: justify;
    }

    .chapter-body img {
      max-width: 100%;
      height: auto;
      display: block;
      margin: 2rem auto;
      border-radius: 8px;
      box-shadow: 0 4px 15px rgba(0, 0, 0, 0.15);
    }

    /* Responsive */
    @media (max-width: 768px) {
      body {
        flex-direction: column;
      }
      .sidebar {
        width: 100%;
        height: 60px;
        flex-direction: row;
        align-items: center;
        justify-content: space-between;
        padding: 0 1rem;
        box-shadow: 0 2px 10px rgba(0,0,0,0.1);
      }
      .novel-header {
        padding: 0;
        border-bottom: 0;
      }
      .novel-author {
        display: none;
      }
      .novel-title {
        font-size: 1.1rem;
        margin-bottom: 0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 200px;
      }
      .toc-title-header {
        display: none;
      }
      .toc {
        display: none; /* simple mobile bypass */
      }
      .main-content {
        padding: 1rem;
      }
      .card {
        padding: 1.5rem;
      }
      .intro-title {
        font-size: 1.8rem;
      }
    }
  </style>
</head>
<body>

  <!-- Sidebar -->
  <aside class="sidebar">
    <div class="novel-header">
      <div class="novel-title">${novelMetadata.title}</div>
      <div class="novel-author">Tác giả: ${novelMetadata.author}</div>
    </div>
    <div class="toc-title-header">Mục lục</div>
    <nav class="toc">
      ${tocItems}
    </nav>
  </aside>

  <!-- Main Content -->
  <main class="main-content">
    <div class="container">
      
      <!-- Intro Section -->
      <div class="intro-section">
        ${novelMetadata.coverUrl ? `
        <div class="cover-container">
          <img class="novel-cover" src="${novelMetadata.coverUrl}" alt="Bìa truyện" />
        </div>` : ''}
        <h1 class="intro-title">${novelMetadata.title}</h1>
        <div class="intro-author">Tác giả: ${novelMetadata.author}</div>
        
        ${novelMetadata.description ? `
        <div class="summary-box">
          <h3 class="summary-title">Tóm tắt</h3>
          <p>${novelMetadata.description.replace(/\n/g, '<br>')}</p>
        </div>` : ''}
      </div>

      <!-- Chapters Section -->
      ${chapterSections}

    </div>
  </main>

  <script>
    // Sidebar highlight on scroll
    const sections = document.querySelectorAll('.chapter-section');
    const navLinks = document.querySelectorAll('.toc-link');
    const mainContent = document.querySelector('.main-content');

    mainContent.addEventListener('scroll', () => {
      let current = '';
      
      sections.forEach(section => {
        const sectionTop = section.offsetTop;
        const sectionHeight = section.clientHeight;
        if (mainContent.scrollTop >= (sectionTop - 100)) {
          current = section.getAttribute('id');
        }
      });

      navLinks.forEach(link => {
        link.classList.remove('active');
        if (link.getAttribute('href').substring(1) === current) {
          link.classList.add('active');
          // Scroll link into view inside sidebar if not visible
          link.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      });
    });
  </script>
</body>
</html>`;

  fs.writeFileSync(fileFullPath, htmlContent, 'utf-8');
  console.log(`[Export] Đã xuất file HTML thành công: ${fileFullPath}`);
  return fileFullPath;
}
