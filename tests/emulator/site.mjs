// Builds the app the way the real site is built, but connected to the local Firebase emulators
// (firebase-config.json in this folder), and serves it on this computer for the browser tests.
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml' };

export async function serveApp() {
  const dir = await mkdtemp(path.join(tmpdir(), 'doelenboek-site-'));
  execFileSync('python', ['tools/build.py', 'src/doelenboek.html', path.join(dir, 'index.html'), 'tests/emulator/firebase-config.json'], { cwd: ROOT, stdio: 'pipe' });
  const server = http.createServer(async (req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html');
    const file = path.join(dir, rel);
    try {
      if (!file.startsWith(dir)) throw new Error('outside the site');
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(data);
    } catch (e) { res.writeHead(404); res.end('Not found'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    async close() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    },
  };
}
