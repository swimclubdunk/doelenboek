// A headless Chrome for the tests, driven over its DevTools connection: just enough to open the app and
// act in it like a parent would. Needs Chrome on this computer (or its path in the CHROME variable); no packages.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROMES = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
];
const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function launch() {
  const exe = CHROMES.find(p => p && existsSync(p));
  if (!exe) throw new Error('Chrome not found. Set the CHROME variable to the path of chrome.');
  const dir = await mkdtemp(path.join(tmpdir(), 'doelenboek-chrome-'));
  const proc = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', 'about:blank']);
  const wsUrl = await new Promise((resolve, reject) => {
    let err = '';
    proc.stderr.on('data', d => { err += d; const m = err.match(/DevTools listening on (ws:\/\/\S+)/); if (m) resolve(m[1]); });
    proc.on('exit', code => reject(new Error(`Chrome stopped (${code}): ${err}`)));
    setTimeout(() => reject(new Error('Chrome did not start: ' + err)), 20000).unref();
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('no DevTools connection')); });
  let last = 0;
  const waiting = new Map(), watchers = new Map();   // watchers: per page, what to do with a request it watches
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data), w = waiting.get(m.id);
    if (m.method === 'Fetch.requestPaused') watchers.get(m.sessionId)?.(m.params);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error) w.reject(new Error(m.error.message)); else w.resolve(m.result);
  };
  // A browser that is gone answers nothing any more: whoever still waits for an answer hears so, instead of waiting for ever.
  ws.onclose = () => { for (const w of waiting.values()) w.reject(new Error('the browser is gone')); waiting.clear(); };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++last;
    waiting.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

  /** Opens URL in a window of its own, with nothing remembered from other windows (like a private window).
      With BESIDE (a page opened earlier) it is a second tab next to that page instead, sharing what it remembers.
      With CLOCK the page's repeating timers run that many times faster, so a test need not sit out a minute. */
  async function open(url, { clock = 1, beside } = {}) {
    const browserContextId = beside ? beside.context : (await send('Target.createBrowserContext')).browserContextId;
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    if (clock !== 1) await send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const real = setInterval; window.setInterval = (f, ms, ...a) => real(f, ms / ${clock}, ...a); }` }, sessionId);
    const page = {
      context: browserContextId,
      /** Runs FN(...ARGS) in the page and returns what it returns (a promise is awaited). */
      async run(fn, ...args) {
        const r = await send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true }, sessionId);
        if (r.exceptionDetails) throw new Error('in the page: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
        return r.result.value;
      },
      /** Waits until FN(...ARGS) returns something truthy in the page, and returns it. */
      until: (what, fn, ...args) => page.within(20000, what, fn, ...args),
      /** The same, but gives up after MS milliseconds. */
      async within(ms, what, fn, ...args) {
        const end = Date.now() + ms;
        for (;;) {
          let v = null;
          try { v = await page.run(fn, ...args); } catch (e) { /* the page is loading */ }
          if (v) return v;
          if (Date.now() > end) throw new Error(`waited in vain for: ${what}. On screen: ${await page.run(() => document.body.innerText.slice(0, 600)).catch(() => '?')}`);
          await sleep(100);
        }
      },
      goto: to => send('Page.navigate', { url: to }, sessionId),
      /** From now on the page's requests to addresses containing PART get no answer (a server that hangs). */
      hold: part => send('Fetch.enable', { patterns: [{ urlPattern: `*${part}*` }] }, sessionId),
      /** Watches what the page posts to addresses containing PART and returns the list these requests are added
          to ({ url, headers, body }, header names in lower case). REPLY may answer in the server's place, for
          errors the emulators cannot be made to give: it gets the request and returns { status, json }, or
          nothing to let the request through. */
      async watch(part, reply = () => null) {
        const seen = [];
        watchers.set(sessionId, p => {
          const posted = p.request.method === 'POST';   // the browser's own question before it (OPTIONS) just goes through
          const req = { url: p.request.url, body: p.request.postData || '', headers: Object.fromEntries(Object.entries(p.request.headers).map(([k, v]) => [k.toLowerCase(), v])) };
          if (posted) seen.push(req);
          const r = posted && reply(req);
          (r ? send('Fetch.fulfillRequest', {
            requestId: p.requestId, responseCode: r.status, body: Buffer.from(JSON.stringify(r.json)).toString('base64'),
            responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }],
          }, sessionId) : send('Fetch.continueRequest', { requestId: p.requestId }, sessionId)).catch(() => {});
        });
        await send('Fetch.enable', { patterns: [{ urlPattern: `*${part}*` }] }, sessionId);
        return seen;
      },
      /** Saves a picture of the page as it looks in a window WIDTH wide, to look at when a test puzzles. */
      async shot(file, width = 1100, height = 900) {
        await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
        await writeFile(file, Buffer.from((await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId)).data, 'base64'));
      },
      close: () => beside ? send('Target.closeTarget', { targetId }) : send('Target.disposeBrowserContext', { browserContextId }),
    };
    await page.goto(url);
    // Only once the page is there: what is asked of the browser while it is still on its way (watch, hold) gets lost.
    await page.until('the page to load', () => location.href !== 'about:blank' && document.readyState === 'complete');
    return page;
  }

  async function close() {
    const gone = new Promise(r => { proc.on('exit', r); setTimeout(r, 3000).unref(); });
    send('Browser.close').catch(() => {});   // Chrome may be gone before it answers
    await gone;
    if (proc.exitCode === null) proc.kill();
    ws.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
  return { open, close };
}
