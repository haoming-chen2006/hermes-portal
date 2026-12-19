import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const MOCK = 'http://127.0.0.1:4811';
const SHOTS = fileURLToPath(new URL('./shots/', import.meta.url));
const shot = async (page, name) => { await page.waitForTimeout(400); await page.screenshot({ path: `${SHOTS}${name}.png` }); };

async function login(page, { url = `./?base=${encodeURIComponent(MOCK)}`, password = 'hermes' } = {}) {
  await page.goto(url);
  await expect(page.locator('#login-health')).toHaveAttribute('data-state', 'ok');
  await page.fill('#login-password', password);
  await page.click('#login-submit');
}

async function signedIn(page) {
  await login(page);
  await expect(page.locator('.shell')).toBeVisible();
  await expect(page.locator('#sessions .sess').first()).toBeVisible();
}

test.beforeEach(async ({ request }) => {
  await request.post(`${MOCK}/__mock/reset`);
});

test('login: health probe, wrong password, then success', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto(`./?base=${encodeURIComponent(MOCK)}`);
  await expect(page.locator('#login-health-text')).toContainText('agent online');
  await shot(page, '01-login-light');
  await page.fill('#login-password', 'nope');
  await page.click('#login-submit');
  await expect(page.locator('#login-error')).toHaveText('Wrong password.');
  await page.fill('#login-password', 'hermes');
  await page.click('#login-submit');
  await expect(page.locator('.shell')).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('hermes.token'));
  expect(token).toBeTruthy();
  await expect(page.locator('#sessions .sess')).toHaveCount(9);
  await expect(page.locator('#sessions .badge.src-discord').first()).toHaveText('Discord');
  await expect(page.locator('.empty h2')).toBeVisible();
  await shot(page, '02-empty-light');
});

test('model picker: unavailable greyed, switch is sent with the message', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await signedIn(page);
  await page.click('#model-btn');
  const menu = page.locator('#model-menu');
  await expect(menu).toBeVisible();
  await expect(menu.locator('[data-id="spark-deepseek"]')).toBeDisabled();
  await expect(menu.locator('[data-id="spark-deepseek"]')).toContainText('offline');
  await shot(page, '03-model-menu');
  await menu.locator('[data-id="openai"]').click();
  await expect(menu).toBeHidden();
  await expect(page.locator('#model-btn .model-label')).toHaveText('OpenAI');
  await page.fill('#input', 'which model are you? no tools');
  await page.keyboard.press('Enter');
  await expect(page.locator('.msg.assistant .md')).toContainText('answering as OpenAI');
  await expect(page.locator('.msg.assistant.streaming')).toHaveCount(0, { timeout: 15000 });
  expect((await (await request.get(`${MOCK}/__mock/last-chat`)).json()).model).toBe('openai');
  await page.keyboard.press('Alt+Digit1');
  await expect(page.locator('#model-btn .model-label')).toHaveText('Claude');
  await page.keyboard.press('Alt+Digit3');
  await expect(page.locator('#model-btn .model-label')).toHaveText('Claude');
  await page.reload();
  await expect(page.locator('.msg.assistant .md')).toContainText('answering as OpenAI');
  await expect(page.locator('#model-btn .model-label')).toHaveText('OpenAI');
});

test('streaming: tool chips, live markdown, stop, error event', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await signedIn(page);
  await page.fill('#input', 'Give me a markdown demo');
  await page.keyboard.press('Enter');
  await expect(page.locator('.msg.assistant .tool.running')).toBeVisible();
  await expect(page.locator('#send')).toHaveClass(/stop/);
  await expect(page.locator('.msg.assistant.streaming .md')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}04-streaming.png` });
  await expect(page.locator('.msg.assistant.streaming')).toHaveCount(0, { timeout: 15000 });
  const bot = page.locator('.msg.assistant').last();
  await expect(bot.locator('.tool.done .tool-name')).toHaveText('terminal');
  await expect(bot.locator('.code .code-lang')).toHaveText('python');
  await expect(bot.locator('.code code')).toContainText('Path("~/hermes-portal")');
  await expect(bot.locator('table th').first()).toHaveText('Model');
  await expect(bot.locator('ul ul li')).toHaveText('like this one');
  await expect(bot.locator('a[href="https://example.com"]')).toHaveAttribute('target', '_blank');
  await expect(page.locator('#topbar-title')).toContainText('Give me a markdown demo');
  await shot(page, '05-streamed-light');

  await page.fill('#input', 'say something long');
  await page.keyboard.press('Enter');
  await expect(page.locator('#send')).toHaveClass(/stop/);
  await page.click('#send');
  await expect(page.locator('.msg.assistant').last().locator('.msg-note')).toHaveText('Stopped');

  await page.fill('#input', 'this will fail');
  await page.keyboard.press('Enter');
  await expect(page.locator('.msg.assistant').last().locator('.msg-error')).toContainText('529');

  await page.locator('#input').focus();
  await page.keyboard.type('line one');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('line two');
  await expect(page.locator('#input')).toHaveValue('line one\nline two');
});

test('history: reload restores the open chat; Discord session; delete; Cmd+K', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await signedIn(page);
  await page.fill('#input', 'remember this: blue pelican');
  await page.keyboard.press('Enter');
  await expect(page.locator('.msg.assistant.streaming')).toHaveCount(0, { timeout: 15000 });
  await page.reload();
  await expect(page.locator('.msg.user .bubble')).toHaveText('remember this: blue pelican');
  await expect(page.locator('.msg.assistant .md')).toContainText('mock portal');
  await expect(page.locator('#sessions .sess.active .sess-title')).toHaveText('remember this: blue pelican');

  await page.locator('#sessions .sess', { hasText: 'Rebalance the Spark' }).click();
  await expect(page.locator('#topbar-title .badge')).toHaveText('Discord');
  await expect(page.locator('.msg.assistant .tool-name')).toHaveText('terminal');
  await expect(page.locator('.msg.assistant .tool-sum')).toHaveText('ssh spark ollama ps');
  await expect(page.locator('.msg.assistant .md strong')).toHaveText('qwen3:32b');
  await shot(page, '06-history-discord');

  const victim = page.locator('#sessions .sess', { hasText: 'Kingsroad netcode' });
  await victim.hover();
  await victim.locator('.sess-del').click();
  await expect(victim.locator('.sess-del')).toHaveText('Delete');
  await victim.locator('.sess-del').click();
  await expect(page.locator('#sessions .sess', { hasText: 'Kingsroad netcode' })).toHaveCount(0);

  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  await expect(page.locator('.empty')).toBeVisible();
  await expect(page.locator('#input')).toBeFocused();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+b' : 'Control+b');
  await expect(page.locator('#app')).toHaveAttribute('data-sidebar', 'closed');
});

test('voice: push-to-talk uploads audio and plays the reply', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await signedIn(page);
  const mic = page.locator('#mic');
  const box = await mic.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(page.locator('#rec-bar')).toBeVisible();
  await page.waitForTimeout(1600);
  await shot(page, '07-recording');
  const audioReq = page.waitForRequest((r) => r.url().includes('/api/voice/audio/') && r.url().includes('t='));
  await page.mouse.up();
  await expect(page.locator('.msg.user .bubble')).toContainText('What is on my calendar today?');
  await expect(page.locator('.msg.assistant .md strong')).toHaveText('lab meeting at 11');
  await audioReq;
  const last = (await (await request.get(`${MOCK}/__mock/last-chat`)).json()).voice;
  expect(last.bytes).toBeGreaterThan(2000);
  expect(last.filename).toMatch(/^voice\.(webm|m4a)$/);
  expect(last.tts).toBe('1');
  expect(last.model).toBe('claude');
  await expect(page.locator('#sessions .sess.active .badge')).toHaveText('Voice');
});

test('voice mode (#voice): hold Space, transcript + reply, Esc back to chat', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await signedIn(page);
  await page.click('#voice-btn');
  await expect(page).toHaveURL(/#voice$/);
  await expect(page.locator('#voice')).toBeVisible();
  await shot(page, '08-voice-idle');
  await page.keyboard.down('Space');
  await expect(page.locator('#orb')).toHaveAttribute('data-state', 'listening');
  await page.waitForTimeout(1500);
  await page.keyboard.up('Space');
  await expect(page.locator('.vturn.user .vtext')).toHaveText('What is on my calendar today?');
  await expect(page.locator('.vturn.assistant .vtext')).toContainText('lab meeting at 11');
  await shot(page, '09-voice-reply');
  const first = (await (await request.get(`${MOCK}/__mock/last-chat`)).json()).voice;
  expect(first.session_id).toBeNull();
  await expect(page.locator('#orb')).toHaveAttribute('data-state', /speaking|idle/);
  await page.keyboard.down('Space');
  await page.waitForTimeout(900);
  await page.keyboard.up('Space');
  await expect(page.locator('.vturn.user')).toHaveCount(2);
  const second = (await (await request.get(`${MOCK}/__mock/last-chat`)).json()).voice;
  expect(second.session_id).toMatch(/^sess_/);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.shell')).toBeVisible();
});

test('mobile + dark: drawer, PWA voice deep link', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: 'dark', hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await login(page, { url: `./?base=${encodeURIComponent(MOCK)}#voice` });
  await expect(page.locator('#voice')).toBeVisible();
  await shot(page, '10-mobile-voice-dark');
  await page.locator('#voice-back').tap();
  await expect(page.locator('.shell')).toBeVisible();
  await page.fill('#input', 'Give me a markdown demo');
  await page.locator('#send').tap();
  await expect(page.locator('.msg.assistant.streaming')).toHaveCount(0, { timeout: 15000 });
  await shot(page, '11-mobile-chat-dark');
  await page.locator('#sidebar-toggle').tap();
  await expect(page.locator('#app')).toHaveAttribute('data-drawer', 'open');
  await page.waitForTimeout(300);
  await shot(page, '12-mobile-drawer-dark');
  await page.locator('#scrim').tap({ position: { x: 370, y: 400 } });
  await expect(page.locator('#app')).toHaveAttribute('data-drawer', 'closed');
  const manifest = await (await page.request.get('manifest.webmanifest')).json();
  expect(manifest.start_url).toBe('./#voice');
  const sw = await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.scope || null);
  expect(sw).toContain('/gateway/');
  await ctx.close();
});

test('desktop dark screenshots', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  await page.request.post(`${MOCK}/__mock/reset`);
  await login(page);
  await expect(page.locator('#sessions .sess').first()).toBeVisible();
  await shot(page, '13-empty-dark');
  await page.fill('#input', 'Give me a markdown demo');
  await page.keyboard.press('Enter');
  await expect(page.locator('.msg.assistant.streaming')).toHaveCount(0, { timeout: 15000 });
  await shot(page, '14-streamed-dark');
  await page.click('#settings-btn');
  await expect(page.locator('#settings-menu')).toBeVisible();
  await shot(page, '15-settings-dark');
  await page.keyboard.press('Escape');
  await expect(page.locator('#settings-menu')).toBeHidden();
  await page.locator('#settings-btn').click();
  await page.locator('[data-act="logout"]').click();
  await expect(page.locator('#login')).toBeVisible();
  await ctx.close();
});
