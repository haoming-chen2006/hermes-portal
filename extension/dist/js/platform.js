// Environment glue: the same UI runs as a web page / PWA and as the Chrome side panel.

export const isExtension = location.protocol === 'chrome-extension:' && !!globalThis.chrome?.runtime?.id;

const MAX_TEXT = 12000;
const ALL_URLS = { origins: ['<all_urls>'] };

function grabPage(maxText) {
  const sel = String(getSelection?.() || '').trim();
  const pick = document.querySelector('article, main, [role="main"]') || document.body;
  let text = (pick?.innerText || '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length > maxText) text = text.slice(0, maxText) + '\n…';
  return { url: location.href, title: document.title, selection: sel.slice(0, 4000), text };
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

export const page = {
  // Ask once for page access (needs a user gesture). Returns true when granted.
  async ensureAccess() {
    if (!isExtension) return false;
    try {
      if (await chrome.permissions.contains(ALL_URLS)) return true;
      return await chrome.permissions.request(ALL_URLS);
    } catch {
      return false;
    }
  },

  async info() {
    if (!isExtension) return null;
    const tab = await activeTab();
    if (!tab) return null;
    return { id: tab.id, url: tab.url || '', title: tab.title || '', favIconUrl: tab.favIconUrl || '' };
  },

  async context() {
    const tab = await activeTab();
    if (!tab) throw new Error('No active tab');
    const fallback = { url: tab.url || '', title: tab.title || '' };
    if (!/^(https?|file):/.test(tab.url || '')) return fallback;
    try {
      const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: grabPage, args: [MAX_TEXT] });
      const ctx = res?.result || fallback;
      if (!ctx.selection) delete ctx.selection;
      if (!ctx.text) delete ctx.text;
      return ctx;
    } catch {
      return fallback;
    }
  },

  onChange(cb) {
    if (!isExtension) return;
    chrome.tabs.onActivated.addListener(() => cb());
    chrome.tabs.onUpdated.addListener((_id, change, tab) => {
      if (tab.active && (change.title || change.url || change.status === 'complete')) cb();
    });
    chrome.windows?.onFocusChanged?.addListener(() => cb());
  },
};

export function closeSurface() {
  if (isExtension) window.close();
}

export function openMicPermissionPage() {
  if (isExtension) chrome.tabs.create({ url: chrome.runtime.getURL('mic.html') });
}

export function registerServiceWorker() {
  if (isExtension || !('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
