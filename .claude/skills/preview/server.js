// The server behind /preview. It reads the folder to show from a file on every
// request, so preview.js switches what is shown by rewriting that file, and the
// address, with the wordlists the browser stores under it, stays the same.
//
// Usage: node server.js <target-file> <port>

import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';

const [targetFile, port] = process.argv.slice(2);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.dict': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const stats = path => stat(path).catch(() => null);

function reply(res, status, text, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(text);
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://preview');
  // How preview.js tells its own server from anything else on the port.
  if (url.pathname === '/__preview') {
    return reply(res, 200, JSON.stringify({ app: 'grawlix-preview', pid: process.pid, target: targetFile }), { 'Content-Type': TYPES['.json'] });
  }

  const root = resolve((await readFile(targetFile, 'utf8')).trim());
  if (!await stats(root)) return reply(res, 404, 'The version shown here has been removed. Run /preview again.');

  let path = resolve(join(root, decodeURIComponent(url.pathname)));
  if (path !== root && !path.startsWith(root + sep)) return reply(res, 404, 'Not found');
  let info = await stats(path);
  if (info?.isDirectory()) {
    if (!url.pathname.endsWith('/')) return reply(res, 301, '', { Location: `${url.pathname}/${url.search}` });
    path = join(path, 'index.html');
    info = await stats(path);
  }
  if (!info?.isFile()) return reply(res, 404, 'Not found');

  res.writeHead(200, {
    'Content-Type': TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': info.size,
    'Cache-Control': 'no-store',
  });
  if (req.method === 'HEAD') return res.end();
  createReadStream(path).on('error', () => res.destroy()).pipe(res);
}

createServer((req, res) => {
  handle(req, res).catch(err => (res.headersSent ? res.destroy() : reply(res, 500, String(err))));
}).listen(Number(port), '0.0.0.0');
