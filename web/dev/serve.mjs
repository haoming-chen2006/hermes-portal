#!/usr/bin/env node
// Serves web/dist under /gateway/ exactly as GitHub Pages will. Usage: node dev/serve.mjs [--port 5810]
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const argPort = process.argv.indexOf('--port');
const PORT = Number(argPort > 0 ? process.argv[argPort + 1] : process.env.PORT || 5810);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json',
};

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/gateway/')) {
    res.writeHead(302, { Location: '/gateway/' + url.search });
    return res.end();
  }
  let rel = normalize(decodeURIComponent(url.pathname.slice('/gateway/'.length))).replace(/^(\.\.[/\\])+/, '');
  if (rel === '.' || !rel || rel.endsWith('/')) rel = (rel === '.' ? '' : rel) + 'index.html';
  const file = join(DIST, rel);
  try {
    if (!(await stat(file)).isFile()) throw new Error();
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  }
}).listen(PORT, 'localhost', () => console.log(`web on http://localhost:${PORT}/gateway/`));
