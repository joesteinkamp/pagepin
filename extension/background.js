// PagePin service worker.
// 1. Toolbar click / Alt+Shift+C → inject the scripts (once) and toggle the UI.
// 2. Asset fetcher for the exporter (content scripts can't read cross-origin CSS/fonts/images).
// 3. Downloads the export, so the page never gets a handle (blob URL) on the file.

const MAX_ASSET_BYTES = 15 * 1024 * 1024;
const EXT_MIME = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', css: 'text/css' };

async function togglePagepin(tabId) {
  const [{ result: loaded } = {}] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => !!window.__pagepinLoaded,
  });
  if (!loaded) {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['snapshot.js', 'viewer.js', 'content.js'] });
  }
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => window.__pagepinToggle && window.__pagepinToggle(),
  });
}
self.togglePagepin = togglePagepin; // exposed for tests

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

async function fetchAsset(url, asText, cred) {
  // Credentials only for URLs the page itself loaded (or same-origin) — never let a page use
  // the extension to read authenticated cross-site data it couldn't read itself.
  const res = await fetch(url, { credentials: cred ? 'include' : 'omit', cache: 'force-cache', redirect: 'follow' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_ASSET_BYTES) throw new Error('asset too large');
  if (asText) return { text: await res.text() };
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_ASSET_BYTES) throw new Error('asset too large');
  return { dataUrl: `data:${mimeFor(url, res.headers.get('content-type'))};base64,${toBase64(buf)}` };
}

// ---- downloads via an offscreen document (service workers can't create blob URLs) ----
async function ensureOffscreen() {
  const has = await chrome.offscreen.hasDocument();
  if (!has) {
    await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['BLOBS'], justification: 'Create a blob URL for the exported HTML file' });
  }
}
async function download(html, filename) {
  await ensureOffscreen();
  const { url } = await chrome.runtime.sendMessage({ target: 'pagepin-offscreen', type: 'blob', html });
  try {
    const id = await chrome.downloads.download({ url, filename, saveAs: false, conflictAction: 'uniquify' });
    return { id };
  } finally {
    setTimeout(() => chrome.runtime.sendMessage({ target: 'pagepin-offscreen', type: 'revoke', url }).catch(() => {}), 60000);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === 'pagepin-offscreen') return;
  // Only our own content scripts (running in a tab) may use these.
  if (sender.id !== chrome.runtime.id || !sender.tab) return;
  if (msg.type === 'pagepin:fetch') {
    fetchAsset(msg.url, msg.asText, !!msg.cred).then(sendResponse).catch((e) => sendResponse({ error: String(e && e.message || e) }));
    return true;
  }
  if (msg.type === 'pagepin:download') {
    download(msg.html, msg.filename).then(sendResponse).catch((e) => sendResponse({ error: String(e && e.message || e) }));
    return true;
  }
});
