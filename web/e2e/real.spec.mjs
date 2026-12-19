import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const REAL = process.env.REAL_PORTAL_URL || 'http://127.0.0.1:4810';
const SHOTS = fileURLToPath(new URL('./shots/', import.meta.url));
const password = () =>
  process.env.REAL_PORTAL_PASSWORD || readFileSync(`${homedir()}/hermes-portal/.secrets/initial-password.txt`, 'utf8').trim();

test('real portal: login, models, history, streamed chat, voice, delete', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`./?base=${encodeURIComponent(REAL)}`);
  await expect(page.locator('#login-health')).toHaveAttribute('data-state', /ok|warn/);
  await page.fill('#login-password', password());
  await page.click('#login-submit');
  await expect(page.locator('.shell')).toBeVisible();
  await expect(page.locator('#sessions .sess').first()).toBeVisible({ timeout: 20000 });
  const sources = await page.locator('#sessions .badge').allTextContents();
  console.log('session sources:', [...new Set(sources)].join(', '), `(${sources.length} sessions)`);

  await page.click('#model-btn');
  const models = await page.locator('#model-menu .option').evaluateAll((els) =>
    els.map((e) => `${e.dataset.id}${e.disabled ? ' (unavailable)' : ''}`),
  );
  console.log('models:', models.join(', '));
  await page.keyboard.press('Escape');

  await page.fill('#input', 'Reply with exactly the word pong and nothing else. Do not use tools.');
  await page.keyboard.press('Enter');
  await expect(page.locator('.msg.assistant.streaming')).toHaveCount(0, { timeout: 180000 });
  const reply = page.locator('.msg.assistant').last();
  await expect(reply.locator('.msg-error')).toHaveCount(0);
  console.log('chat reply:', JSON.stringify(await reply.locator('.md').allTextContents()));
  await expect(reply.locator('.md')).toContainText(/pong/i);
  await page.screenshot({ path: `${SHOTS}30-real-chat.png` });

  await page.reload();
  await expect(page.locator('.msg.assistant .md').last()).toContainText(/pong/i, { timeout: 20000 });
  console.log('history reload: ok');

  const mic = page.locator('#mic');
  const box = await mic.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(2600);
  await page.mouse.up();
  const voiceUser = page.locator('.msg.user').last().locator('.bubble');
  await expect(voiceUser).not.toContainText('Transcribing', { timeout: 180000 });
  await expect(page.locator('.msg.assistant.streaming')).toHaveCount(0, { timeout: 180000 });
  console.log('voice transcript:', JSON.stringify(await voiceUser.textContent()));
  console.log('voice reply:', JSON.stringify(await page.locator('.msg.assistant').last().textContent()));
  await page.screenshot({ path: `${SHOTS}31-real-voice.png` });

  const active = page.locator('#sessions .sess.active');
  await active.hover();
  await active.locator('.sess-del').click();
  await active.locator('.sess-del').click();
  await expect(page.locator('.empty')).toBeVisible();
  console.log('deleted test session');
});
