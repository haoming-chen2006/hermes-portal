#!/usr/bin/env node
// Renders src/icons/mark.svg into the PNG sizes the PWA and extension need. Run once after editing the mark.
import { chromium } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ICONS = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'icons');
const svg = await readFile(join(ICONS, 'mark.svg'), 'utf8');
const inner = svg.replace(/<rect width="64"[^>]*\/>/, '').replace(/<rect x=".5"[^>]*\/>/, '');
const maskable = inner
  .replace('viewBox="0 0 64 64"', 'viewBox="-16 -16 96 96"')
  .replace('<path', '<rect x="-16" y="-16" width="96" height="96" fill="url(#bg)"/><path');

const browser = await chromium.launch();
const page = await browser.newPage();
async function render(markup, size, file, radius = false) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${markup.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  await writeFile(join(ICONS, file), await page.screenshot({ omitBackground: !radius, clip: { x: 0, y: 0, width: size, height: size } }));
}
for (const s of [16, 32, 48, 128, 192, 512]) await render(svg, s, `icon-${s}.png`);
await render(maskable, 180, 'icon-180.png', true);
await render(maskable, 512, 'maskable-512.png', true);
await browser.close();
console.log('icons written to', ICONS);
