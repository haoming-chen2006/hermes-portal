#!/usr/bin/env node
// Builds the shared UI in src/ into two outputs (no bundler; plain ES modules):
//   web/dist/         static site for /gateway/ (PWA: manifest + service worker)
//   extension/dist/   unpacked Chrome MV3 extension (side panel = the same index.html)
// Usage: node build.mjs [--watch]
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { watch } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = dirname(fileURLToPath(import.meta.url));
const SRC = join(WEB, 'src');
const WEB_OUT = join(WEB, 'dist');
const EXT_SRC = join(WEB, '..', 'extension');
const EXT_OUT = join(EXT_SRC, 'dist');
const EXT_FILES = ['manifest.json', 'background.js', 'mic.html', 'mic.js'];
const WEB_ONLY = ['sw.js', 'manifest.webmanifest'];

async function walk(dir) {
  const out = [];
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.name.startsWith('.')) continue;
    if (ent.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

async function build() {
  const t0 = performance.now();
  const { version } = JSON.parse(await readFile(join(WEB, 'package.json'), 'utf8'));
  const files = (await walk(SRC)).map((p) => relative(SRC, p)).sort();
  const hash = createHash('sha256');
  for (const f of files) hash.update(f).update(await readFile(join(SRC, f)));
  const buildId = hash.digest('hex').slice(0, 10);

  await rm(WEB_OUT, { recursive: true, force: true });
  await rm(EXT_OUT, { recursive: true, force: true });
  await mkdir(WEB_OUT, { recursive: true });
  await mkdir(EXT_OUT, { recursive: true });

  const html = await readFile(join(SRC, 'index.html'), 'utf8');
  for (const f of files) {
    const dests = [];
    if (f !== 'index.html' && f !== 'sw.js') dests.push(join(WEB_OUT, f));
    if (f !== 'index.html' && !WEB_ONLY.includes(f)) dests.push(join(EXT_OUT, f));
    for (const d of dests) {
      await mkdir(dirname(d), { recursive: true });
      await cp(join(SRC, f), d);
    }
  }

  await writeFile(join(WEB_OUT, 'index.html'), html.replace(/<!--\/?WEB_ONLY-->/g, ''));
  await writeFile(join(EXT_OUT, 'index.html'), html.replace(/<!--WEB_ONLY-->[\s\S]*?<!--\/WEB_ONLY-->\n?/g, ''));

  const shell = ['./', ...files.filter((f) => f !== 'sw.js' && f !== 'index.html' && !/icon-(16|32|48|128)\.png$/.test(f))];
  const sw = (await readFile(join(SRC, 'sw.js'), 'utf8'))
    .replace('__BUILD__', buildId)
    .replace('__FILES__', JSON.stringify(shell));
  await writeFile(join(WEB_OUT, 'sw.js'), sw);

  for (const f of EXT_FILES) {
    let body = await readFile(join(EXT_SRC, f), 'utf8');
    if (f === 'manifest.json') body = body.replace('__VERSION__', version);
    await writeFile(join(EXT_OUT, f), body);
  }

  const ms = Math.round(performance.now() - t0);
  console.log(`build ${buildId}: web/dist (${files.length} files) + extension/dist in ${ms} ms`);
}

await build();

if (process.argv.includes('--watch')) {
  let timer = 0;
  const kick = (_e, name) => {
    if (name && (name.startsWith('dist') || name.includes('node_modules'))) return;
    clearTimeout(timer);
    timer = setTimeout(() => build().catch((e) => console.error('build failed:', e.message)), 80);
  };
  watch(SRC, { recursive: true }, kick);
  for (const f of EXT_FILES) watch(join(EXT_SRC, f), kick);
  console.log('watching src/ and extension/ …');
}
