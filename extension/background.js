// PagePin service worker.
// 1. Toolbar click / Alt+Shift+C → inject the content script (once) and toggle the UI.
// 2. Asset fetcher for the exporter: content scripts can't read cross-origin CSS,
//    fonts or images, so they ask us and we return a data: URL.

const MAX_ASSET_BYTES = 15 * 1024 * 1024;

async function togglePagepin(tabId) {
  const [{ result: loaded } = {}] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => !!window.__pagepinLoaded,
  });
  if (!loaded) {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
  }
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => window.__pagepinToggle && window.__pagepinToggle(),
  });
}
self.togglePagepin = togglePagepin; // exposed for tests

chrome.action.onClicked.addListener((tab) => {
  if (!tab.id || !/^(https?|file):/.test(tab.url || '')) return;
  togglePagepin(tab.id).catch((e) => console.warn('PagePin: cannot run on this page', e));
});

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  }
  return btoa(bin);
}

async function fetchAsset(url, asText) {
  const res = await fetch(url, { credentials: 'include', cache: 'force-cache' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_ASSET_BYTES) throw new Error('asset too large');
  if (asText) return { text: await res.text() };
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_ASSET_BYTES) throw new Error('asset too large');
  const type = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim();
  return { dataUrl: `data:${type};base64,${toBase64(buf)}` };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'pagepin:fetch') {
    fetchAsset(msg.url, msg.asText)
      .then(sendResponse)
      .catch((e) => sendResponse({ error: String(e && e.message || e) }));
    return true; // async
  }
});
