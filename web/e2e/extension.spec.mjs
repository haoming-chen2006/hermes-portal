import { test, expect, chromium } from '@playwright/test';
import { cp, readFile, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const MOCK = 'http://127.0.0.1:4811';
const EXT = fileURLToPath(new URL('../../extension/dist', import.meta.url));
const UNDER_TEST = fileURLToPath(new URL('../test-results/ext-under-test', import.meta.url));
const SHOTS = fileURLToPath(new URL('./shots/', import.meta.url));
const ARTICLE = 'https://news.example.test/2026/11/agents';

test('extension: side panel UI, shortcut, page context', async ({ request }) => {
  // Same build, but with <all_urls> pre-granted so the optional-permission prompt (a native dialog) is skipped.
  await rm(UNDER_TEST, { recursive: true, force: true });
  await cp(EXT, UNDER_TEST, { recursive: true });
  const manifest = JSON.parse(await readFile(`${UNDER_TEST}/manifest.json`, 'utf8'));
  manifest.host_permissions = ['<all_urls>'];
  await writeFile(`${UNDER_TEST}/manifest.json`, JSON.stringify(manifest, null, 2));
  await request.post(`${MOCK}/__mock/reset`);

  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    viewport: { width: 400, height: 820 },
    args: [`--disable-extensions-except=${UNDER_TEST}`, `--load-extension=${UNDER_TEST}`],
  });
  try {
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker');
    const id = new URL(sw.url()).host;

    const behavior = await sw.evaluate(async () => {
      for (let i = 0; i < 20; i++) {
        const b = await chrome.sidePanel.getPanelBehavior();
        if (b.openPanelOnActionClick) return b;
        await new Promise((r) => setTimeout(r, 100));
      }
      return chrome.sidePanel.getPanelBehavior();
    });
    expect(behavior.openPanelOnActionClick).toBe(true);
    const commands = await sw.evaluate(() => chrome.commands.getAll());
    const action = commands.find((c) => c.name === '_execute_action');
    expect(action).toBeTruthy();
    console.log('extension id', id, 'shortcut', JSON.stringify(action.shortcut));
    const opts = await sw.evaluate(() => chrome.sidePanel.getOptions({}));
    expect(opts.path).toBe('index.html');

    const article = await ctx.newPage();
    await article.route(ARTICLE, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><title>Agents are eating the browser</title><main><h1>Agents are eating the browser</h1>
<p id="lede">Side panels let assistants see what you see.</p><p>${'Body text. '.repeat(50)}</p></main>`,
      }),
    );
    await article.goto(ARTICLE);
    await article.evaluate(() => getSelection().selectAllChildren(document.getElementById('lede')));

    const panel = await ctx.newPage();
    await panel.goto(`chrome-extension://${id}/index.html?base=${encodeURIComponent(MOCK)}`);
    await expect(panel.locator('#login-health')).toHaveAttribute('data-state', 'ok');
    await panel.waitForTimeout(400);
    await panel.screenshot({ path: `${SHOTS}20-ext-login.png` });
    await panel.fill('#login-password', 'hermes');
    await panel.click('#login-submit');
    await expect(panel.locator('#page-toggle')).toBeVisible();
    await expect(panel.locator('#app')).toHaveClass(/ext/);
    await expect(panel.locator('link[rel="manifest"]')).toHaveCount(0);
    await panel.waitForTimeout(400);
    await panel.screenshot({ path: `${SHOTS}21-ext-panel-empty.png` });

    await article.bringToFront();
    await panel.click('#page-toggle');
    await expect(panel.locator('#page-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.locator('#page-ctx .pc-title')).toHaveText('Agents are eating the browser');
    await expect(panel.locator('#page-ctx .pc-host')).toHaveText('news.example.test');
    await panel.fill('#input', 'Summarize this page in two lines');
    await panel.waitForTimeout(300);
    await panel.screenshot({ path: `${SHOTS}22-ext-page-toggle.png` });
    await panel.keyboard.press('Enter');
    await expect(panel.locator('.msg.user .msg-ctx')).toContainText('Agents are eating the browser');
    await expect(panel.locator('.msg.assistant.streaming')).toHaveCount(0, { timeout: 15000 });
    await expect(panel.locator('.msg.assistant .tool-name').nth(1)).toHaveText('read_page');
    await expect(panel.locator('#page-toggle')).toHaveAttribute('aria-pressed', 'false');
    const last = await (await request.get(`${MOCK}/__mock/last-chat`)).json();
    expect(last.page_context.url).toBe(ARTICLE);
    expect(last.page_context.title).toBe('Agents are eating the browser');
    expect(last.page_context.selection).toBe('Side panels let assistants see what you see.');
    expect(last.page_context.text).toContain('Body text.');
    expect(last.page_context.text.length).toBeLessThanOrEqual(12002);
    await panel.waitForTimeout(300);
    await panel.screenshot({ path: `${SHOTS}23-ext-panel-reply.png` });

    await panel.emulateMedia({ colorScheme: 'dark' });
    await panel.click('#sidebar-toggle');
    await panel.waitForTimeout(400);
    await panel.screenshot({ path: `${SHOTS}24-ext-drawer-dark.png` });
    await panel.keyboard.press('Escape');
    await expect(panel.locator('#app')).toHaveAttribute('data-drawer', 'closed');
    await panel.screenshot({ path: `${SHOTS}25-ext-panel-dark.png` });
  } finally {
    await ctx.close();
  }
});
