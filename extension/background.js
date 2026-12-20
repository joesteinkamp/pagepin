// PagePin service worker.
// 1. Toolbar click / Alt+Shift+C → inject the scripts (once) and toggle the UI.
// 2. Asset fetcher for the exporter (content scripts can't read cross-origin CSS/fonts/images).
// 3. Downloads the export, so the page never gets a handle (blob URL) on the file.

const MAX_ASSET_BYTES = 15 * 1024 * 1024;
const USER_ID_KEY = 'pagepin:userId';
const AUTO_OPEN_KEY = 'pagepin:autoOpenSnapshot';
const EXT_MIME = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', css: 'text/css' };

function randomHex(bytes = 12) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return [...arr].map((b) => b.toString(16).padStart(2, '0')).join('');
}

let defaultsQueue = Promise.resolve();

function ensureDefaults() {
  const run = defaultsQueue.then(async () => {
    const res = await chrome.storage.local.get([USER_ID_KEY, AUTO_OPEN_KEY]);
    if (!res[USER_ID_KEY]) {
      const uid = 'u_' + randomHex(12);
      await chrome.storage.local.set({ [USER_ID_KEY]: uid });
      res[USER_ID_KEY] = uid;
    }
    return res;
  });
  defaultsQueue = run.catch(() => {});
  return run;
}

chrome.runtime.onInstalled.addListener((details) => {
  ensureDefaults().catch(() => {});
  if (details && details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('options.html?welcome=1') }).catch(() => {});
  }
});

chrome.runtime.onStartup.addListener(() => {
  ensureDefaults().catch(() => {});
});

async function ensureInjected(tabId) {
  const [{ result: loaded } = {}] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => !!window.__pagepinLoaded,
  });
  if (!loaded) {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['snapshot.js', 'viewer.js', 'content.js'] });
  }
}

async function togglePagepin(tabId) {
  await ensureInjected(tabId);
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => window.__pagepinToggle && window.__pagepinToggle(),
  });
}
self.togglePagepin = togglePagepin; // exposed for tests

async function activateSnapshot(tabId) {
  await ensureInjected(tabId);
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => window.__pagepinToggle && window.__pagepinToggle({ autoSnapshot: true }),
  });
}
self.activateSnapshot = activateSnapshot; // exposed for tests

async function flagUnavailable(tabId, why) {
  await chrome.action.setBadgeBackgroundColor({ tabId, color: '#d92d20' });
  await chrome.action.setBadgeText({ tabId, text: '!' });
  await chrome.action.setTitle({ tabId, title: 'PagePin can’t run on this page: ' + why });
  setTimeout(() => {
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    chrome.action.setTitle({ tabId, title: 'PagePin: comment on this page (Alt+Shift+C)' }).catch(() => {});
  }, 4000);
}

chrome.action.onClicked.addListener((tab) => {
  if (!tab.id) return;
  if (!/^(https?|file):/.test(tab.url || '')) return flagUnavailable(tab.id, 'browser pages and the Web Store are off-limits to extensions');
  togglePagepin(tab.id).catch((e) => {
    console.warn('PagePin: cannot run on this page', e);
    flagUnavailable(tab.id, /file/.test(tab.url) ? 'enable “Allow access to file URLs” for PagePin' : String(e && e.message || e));
  });
});

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(bin);
}

function mimeFor(url, header) {
  const type = (header || '').split(';')[0].trim().toLowerCase();
  if (type && type !== 'application/octet-stream' && type !== 'text/plain' && type !== 'binary/octet-stream') return type;
  const ext = (new URL(url).pathname.split('.').pop() || '').toLowerCase();
  return EXT_MIME[ext] || type || 'application/octet-stream';
}

async function fetchAsset(url, asText) {
  // Never send cookies and never touch the HTTP cache: a page must not be able to use the
  // extension to read authenticated data (directly, via a redirect, or via a cached response).
  // Anything that needs the user's session is read back from what the page already rendered.
  const res = await fetch(url, { credentials: 'omit', cache: 'no-store', redirect: 'follow', referrerPolicy: 'no-referrer' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_ASSET_BYTES) throw new Error('asset too large');
  if (asText) return { text: await res.text() };
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_ASSET_BYTES) throw new Error('asset too large');
  return { dataUrl: `data:${mimeFor(url, res.headers.get('content-type'))};base64,${toBase64(buf)}` };
}

// ---- downloads via an offscreen document (service workers can't create blob URLs) ----
// The content script streams the HTML in chunks over a port straight to the offscreen document
// (runtime messages cap at 64 MiB), gets back a blob: URL, and asks us to download it.
let offscreenReady = null;
function ensureOffscreen() {
  if (!offscreenReady) {
    offscreenReady = (async () => {
      if (!(await chrome.offscreen.hasDocument())) {
        await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['BLOBS'], justification: 'Assemble the exported HTML file as a blob for chrome.downloads' });
      }
    })().catch((e) => { offscreenReady = null; throw e; });
  }
  return offscreenReady;
}

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return toBase64(buf);
}

const OWN_BLOB = `blob:chrome-extension://${chrome.runtime.id}/`;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === 'pagepin-offscreen') return;
  // Only our own content scripts (running in a tab) may use these.
  if (sender.id !== chrome.runtime.id || !sender.tab) return;
  const reply = (p) => { p.then(sendResponse).catch((e) => sendResponse({ error: String(e && e.message || e) })); return true; };
  if (msg.type === 'pagepin:fetch') return reply(fetchAsset(msg.url, msg.asText));
  if (msg.type === 'pagepin:sha256') return reply(sha256(msg.text).then((hash) => ({ hash })));
  if (msg.type === 'pagepin:prepare-download') return reply(ensureOffscreen().then(() => ({ ok: true })));
  if (msg.type === 'pagepin:ensure-defaults') return reply(ensureDefaults());
  if (msg.type === 'pagepin:open-options') {
    return reply(chrome.runtime.openOptionsPage().then(() => ({ ok: true })));
  }
  if (msg.type === 'pagepin:snapshot-detected') {
    if (sender.frameId !== 0) return;
    return reply((async () => {
      const defaults = await ensureDefaults();
      if (defaults[AUTO_OPEN_KEY] !== false) {
        await activateSnapshot(sender.tab.id);
        return { activated: true };
      }
      const n = Number(msg.count);
      const badge = n > 0 ? String(Math.min(n, 999)) : '•';
      await chrome.action.setBadgeBackgroundColor({ tabId: sender.tab.id, color: '#5b4bff' });
      await chrome.action.setBadgeText({ tabId: sender.tab.id, text: badge });
      await chrome.action.setTitle({ tabId: sender.tab.id, title: 'PagePin snapshot detected — click to reply' });
      return { activated: false };
    })());
  }
  if (msg.type === 'pagepin:download') {
    if (typeof msg.url !== 'string' || !msg.url.startsWith(OWN_BLOB)) return reply(Promise.reject(new Error('bad download url')));
    return reply((async () => {
      const id = await chrome.downloads.download({ url: msg.url, filename: msg.filename, saveAs: false, conflictAction: 'uniquify' });
      setTimeout(() => chrome.runtime.sendMessage({ target: 'pagepin-offscreen', type: 'revoke', url: msg.url }).catch(() => {}), 120000);
      return { id };
    })());
  }
});
