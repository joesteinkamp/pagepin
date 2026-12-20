// Runs at document_start on every page, before any page script, and does nothing until PagePin
// is switched on. It exists so PagePin's event isolation is registered FIRST on window: the
// page's own capture-phase shortcut, router and focus-trap handlers then can't see or eat
// keystrokes and clicks meant for PagePin's comment box.
(() => {
  const TYPES = ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'paste', 'copy', 'cut', 'focusin', 'focusout', 'compositionstart', 'compositionupdate', 'compositionend'];
  // Remember inputs that were ever type=password, so a "show password" toggle that flips them to
  // type=text before PagePin is opened still keeps the value out of exports.
  const everPassword = (globalThis.__pagepinEverPassword = new WeakSet());
  new MutationObserver((ms) => {
    for (const m of ms) if ((m.oldValue || '').toLowerCase() === 'password') everPassword.add(m.target);
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['type'], attributeOldValue: true });
  for (const t of TYPES) {
    addEventListener(t, (e) => { const f = globalThis.__pagepinIsolate; if (f) f(e); }, true);
  }

  // Strictly detect PagePin v2 snapshots in the top frame so recipients automatically enter reply
  // mode without letting hostile live pages spoof auto-activation.
  if (window === window.top) {
    const PREFIX = ' pagepin:v2 ';
    const SAFE_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
    const EXACT_CSP_RE = /^default-src 'none'; img-src data:; font-src data:; media-src data:; style-src 'unsafe-inline' data:; script-src 'sha256-[A-Za-z0-9+/=]{43,44}'; form-action 'none'; base-uri 'none'$/;
    function detectSnapshot() {
      const docEl = document.documentElement;
      if (!docEl || !docEl.hasAttribute('data-pagepin-snapshot')) return;
      const head = document.head;
      if (!head || head.children.length < 2) return;
      const first = head.children[0], second = head.children[1];
      if (first.tagName !== 'META' || (first.getAttribute('charset') || '').toLowerCase() !== 'utf-8') return;
      if (second.tagName !== 'META') return;
      const equiv = (second.getAttribute('http-equiv') || '').toLowerCase();
      const csp = second.getAttribute('content') || '';
      if (equiv !== 'content-security-policy' || !EXACT_CSP_RE.test(csp)) return;
      if (document.querySelectorAll('script').length !== 0) return;
      if (!document.body) return;
      const hits = [];
      for (const node of document.body.childNodes) {
        if (node.nodeType === 8 && node.data.startsWith(PREFIX)) hits.push(node);
      }
      if (hits.length !== 1) return;
      let parsed;
      try { parsed = JSON.parse(hits[0].data.slice(PREFIX.length)); } catch { return; }
      if (!parsed || parsed.v !== 2
        || typeof parsed.snapshotId !== 'string' || !SAFE_ID_RE.test(parsed.snapshotId)
        || typeof parsed.exportId !== 'string' || !SAFE_ID_RE.test(parsed.exportId)
        || !Number.isInteger(parsed.revision) || parsed.revision < 1
        || !Array.isArray(parsed.comments) || parsed.comments.length > 10000) return;
      try {
        const p = chrome.runtime.sendMessage({ type: 'pagepin:snapshot-detected', count: parsed.comments.length });
        if (p && p.catch) p.catch(() => {});
      } catch {}
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', detectSnapshot, { once: true });
    else detectSnapshot();
  }
})();
