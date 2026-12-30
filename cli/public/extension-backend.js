/*
 * Lets the Web UI run without a server by using the DocLN Downloader browser extension.
 * It answers the same job routes as cli/src/server.js; the extension fetches the chapters,
 * builds the files and saves them through the browser.
 */
(() => {
  const DELAY_BY_CONCURRENCY = { 3: 2000, 5: 1000, 10: 0 };

  function createExtensionBackend({ onReady, onJob, onRemove }) {
    const pending = new Map();
    const jobs = new Map();
    const novels = new Map();
    let nextId = 1;
    let activeJob = null;

    function request(type, payload) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        window.postMessage({ source: 'docln-page', id, type, payload }, window.location.origin);
      });
    }

    window.addEventListener('message', (event) => {
      if (event.source !== window || event.data?.source !== 'docln-extension') return;
      const { type, id, data, error, version } = event.data;
      if (type === 'ready') onReady(version);
      if (type === 'progress') handleProgress(data);
      if (type === 'reply' && pending.has(id)) {
        const { resolve, reject } = pending.get(id);
        pending.delete(id);
        if (error) reject(new Error(error));
        else resolve(data);
      }
    });
    window.postMessage({ source: 'docln-page', type: 'hello' }, window.location.origin);

    window.addEventListener('beforeunload', (event) => {
      if (activeJob) event.preventDefault();
    });

    function update(job, patch, log) {
      Object.assign(job, patch);
      if (log) {
        const time = new Date().toLocaleTimeString('en-GB', { hour12: false });
        job.logs = [...job.logs, { time, text: log }].slice(-40);
      }
      if (jobs.has(job.id)) onJob({ ...job });
    }

    function finish(job, status, message) {
      update(job, { status, phase: status, message, error: status === 'failed' ? message : null }, message);
      if (activeJob === job) activeJob = null;
      runNext();
    }

    function handleProgress(state) {
      const job = activeJob;
      if (!job?.started) return;
      if (state.status === 'completed') {
        update(job, { current: job.total, failedCount: state.failedCount || 0 });
        finish(job, 'completed', state.chapterTitle);
      } else if (state.status === 'error') {
        finish(job, 'failed', state.chapterTitle);
      } else if (state.status === 'cancelled') {
        finish(job, 'cancelled', 'Download cancelled.');
      } else {
        update(job, {
          phase: state.status === 'compiling' ? 'exporting' : 'downloading',
          current: state.current,
          failedCount: state.failedCount || 0,
          chapterTitle: state.chapterTitle,
          message: state.chapterTitle
        });
      }
    }

    async function loadNovel(url, mirror) {
      const key = `${mirror}|${url}`;
      if (!novels.has(key)) novels.set(key, await request('inspect', { url, mirror }));
      return novels.get(key);
    }

    function selectChapters(novel, options) {
      if (options.volumes) {
        const wanted = new Set(String(options.volumes).split(',').map((v) => Number(v) - 1));
        return novel.volumes
          .filter((_, idx) => wanted.has(idx))
          .flatMap((v) => novel.chapters.slice(v.startIndex, v.endIndex + 1));
      }
      if (!options.chapters) return novel.chapters;

      const selected = new Set();
      for (const part of String(options.chapters).split(',').map((p) => p.trim()).filter(Boolean)) {
        const match = part.match(/^(\d+)$|^(\d*)-(\d*)$/);
        if (!match || part === '-') throw new Error(`Invalid chapter range: "${part}"`);
        const from = Number(match[1] || match[2] || 1);
        const to = Math.min(Number(match[1] || match[3] || novel.chapters.length), novel.chapters.length);
        for (let n = Math.max(1, from); n <= to; n++) selected.add(n - 1);
      }
      if (selected.size === 0) throw new Error('That range contains no chapters.');
      return novel.chapters.filter((_, idx) => selected.has(idx));
    }

    async function runNext() {
      if (activeJob) return;
      const job = [...jobs.values()].find((j) => j.status === 'queued');
      if (!job) return;
      activeJob = job;
      update(job, { status: 'running', phase: 'fetching_metadata', message: 'Loading chapter list...' }, 'Starting download...');
      try {
        const novel = await loadNovel(job.url, job.options.mirror);
        if (job.status !== 'running') return;
        const chapters = selectChapters(novel, job.options);
        update(
          job,
          {
            novel: { title: novel.title, author: novel.author, coverUrl: novel.coverUrl, host: novel.host },
            total: chapters.length
          },
          `Loaded "${novel.title}" (${chapters.length} chapters, ${novel.host})`
        );
        job.started = true;
        await request('start', {
          novelMetadata: { ...novel, chapters },
          format: job.options.format,
          startIndex: 0,
          endIndex: chapters.length - 1,
          delay: DELAY_BY_CONCURRENCY[job.options.concurrency] ?? 1000,
          paced: job.options.concurrency > 3,
          images: job.options.images,
          splitByVolume: job.options.splitByVolume
        });
      } catch (err) {
        if (job.status === 'running') finish(job, 'failed', err.message);
      }
    }

    function enqueue(url, options) {
      const job = {
        id: crypto.randomUUID(),
        url,
        status: 'queued',
        phase: 'queued',
        message: 'Waiting to start',
        novel: null,
        current: 0,
        total: 0,
        chapterTitle: '',
        cachedCount: 0,
        failedCount: 0,
        outputFiles: [],
        options,
        logs: [],
        started: false
      };
      jobs.set(job.id, job);
      update(job, {}, `Added: ${url}`);
      setTimeout(runNext, 0);
      return job;
    }

    async function cancel(job) {
      if (job.status === 'queued') {
        finish(job, 'cancelled', 'Cancelled before start.');
      } else if (job.status === 'running') {
        // The extension reports "cancelled" once started; before that, stop here
        if (job.started) await request('cancel');
        else finish(job, 'cancelled', 'Download cancelled.');
      }
    }

    /** Same contract as the server's JSON API. */
    async function api(path, options = {}) {
      const method = options.method || 'GET';
      const body = options.body ? JSON.parse(options.body) : {};

      if (path === '/api/inspect') {
        const novel = await loadNovel(body.url, body.mirror || 'auto');
        return {
          finalUrl: novel.sourceUrl,
          host: novel.host,
          normalizedFromChapter: novel.normalizedFromChapter,
          cachedCount: 0,
          title: novel.title,
          author: novel.author,
          coverUrl: novel.coverUrl,
          description: novel.description,
          totalChapters: novel.chapters.length,
          volumes: novel.volumes.map((v, idx) => ({ index: idx + 1, title: v.title, chapterCount: v.chapterCount }))
        };
      }

      if (path === '/api/download') {
        const jobOptions = { ...body, format: body.formats.join(',') };
        delete jobOptions.urls;
        return { jobs: body.urls.map((url) => enqueue(url, jobOptions)) };
      }

      const match = path.match(/^\/api\/jobs\/([^/]+)(?:\/(cancel|retry))?$/);
      const job = match && jobs.get(decodeURIComponent(match[1]));
      if (job && match[2] === 'cancel') {
        await cancel(job);
        return { job };
      }
      if (job && match[2] === 'retry') return { job: enqueue(job.url, job.options) };
      if (job && method === 'DELETE') {
        if (job.status === 'running') throw new Error('Cancel the running job before removing it.');
        jobs.delete(job.id);
        onRemove(job.id);
        return { ok: true };
      }
      throw new Error('This needs the local server.');
    }

    return { api };
  }

  window.createExtensionBackend = createExtensionBackend;
})();
