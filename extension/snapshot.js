// PagePin exporter: turns the live page into one self-contained, script-free HTML file.
//
// Safety model (each step exists because a reproduced attack got past the step before it):
//  1. Clone into an INERT document (no custom-element registry, no loading), so page code
//     never runs against the clone and nothing is fetched while we work on it.
//  2. Inline assets through the service worker; cross-origin requests never carry cookies.
//  3. Serialize, re-parse with DOMParser, sanitize the PARSED tree, and repeat until the output
//     is stable — so the sanitizer judges exactly what the recipient's browser will build.
//  4. Only then append our own viewer script.
(() => {
  const NS = (globalThis.__pagepin = globalThis.__pagepin || {});

  const MAX_PARALLEL = 8;
  const URL_ATTRS = ['href', 'xlink:href', 'src', 'action', 'formaction', 'data', 'poster', 'background', 'ping', 'lowsrc', 'dynsrc', 'cite', 'longdesc', 'manifest', 'codebase', 'to', 'from', 'values', 'by'];
  const NAV_ATTRS = new Set(['href', 'xlink:href', 'action', 'formaction']);
  // A <template> survives only as a declarative shadow root, and its content is sanitized too.
  const DSD = 'template[shadowrootmode="open" i], template[shadowrootmode="closed" i]';
  const DROP_ELEMENTS = 'script, noscript, template:not([shadowrootmode="open" i]):not([shadowrootmode="closed" i]), xmp, noembed, noframes, plaintext, iframe, frame, object, embed, applet, portal, base, audio, track, source:not(picture > source)';
  const SECRET_AUTOCOMPLETE = /cc-|one-time-code|password/i;
  const SECRET_TOKENS = new Set(['pass', 'password', 'passwd', 'passcode', 'pwd', 'pw', 'secret', 'token', 'otp', 'totp', 'mfa', 'cvv', 'cvc', 'csc', 'ssn', 'pin', 'csrf', 'xsrf', 'nonce', 'apikey', 'key']);
  const tokensOf = (str) => String(str).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const looksSecret = (el) => tokensOf((el.name || '') + ' ' + (el.id || '')).some((t) => SECRET_TOKENS.has(t));
  const TRANSPARENT = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

  const abs = (u, base) => { try { return new URL(u, base).href; } catch { return null; } };
  const isFragment = (u) => /^\s*#/.test(u);
  const isData = (u) => /^\s*data:/i.test(u);

  function protocolOf(v) {
    // Mirror the URL parser: strip leading/trailing C0+space and all tab/newline before judging.
    const cleaned = String(v).replace(/[\u0000- ]+$/g, '').replace(/^[\u0000- ]+/g, '').replace(/[\t\n\r]/g, '');
    const m = /^([a-z][a-z0-9+.-]*):/i.exec(cleaned);
    return m ? m[1].toLowerCase() : '';
  }

  // ---------------- asset fetching ----------------
  function makeFetcher() {
    const cache = new Map();
    const failed = new Set(); // URLs that came back empty; reported to the user after export
    let active = 0;
    const queue = [];
    const pump = () => {
      while (active < MAX_PARALLEL && queue.length) {
        const job = queue.shift();
        active++;
        job().finally(() => { active--; pump(); });
      }
    };
    const fetchAsset = function fetchAsset(url, asText = false) {
      if (!url || !/^(https?|file):/i.test(url)) return Promise.resolve(null);
      const key = (asText ? 'T|' : 'B|') + url;
      if (cache.has(key)) return cache.get(key);
      // Same-origin: fetched here with the page's own session (the page can read these anyway;
      // a cross-origin redirect drops cookies and then needs CORS). Cross-origin: the service
      // worker fetches WITHOUT cookies and without the HTTP cache (see background.js).
      let sameOrigin = false;
      try { sameOrigin = new URL(url).origin === location.origin; } catch {}
      const viaWorker = () => new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: 'pagepin:fetch', url, asText }, (res) => {
          if (chrome.runtime.lastError || !res || res.error) return resolve(null);
          resolve(asText ? res.text : res.dataUrl);
        });
      });
      const p = new Promise((resolve) => {
        queue.push(async () => {
          let out = null;
          if (sameOrigin) out = await fetchSameOrigin(url, asText).catch(() => null);
          if (out == null) out = await viaWorker();
          if (out == null) failed.add(url);
          resolve(out);
        });
        pump();
      });
      cache.set(key, p);
      return p;
    };
    fetchAsset.failed = failed;
    return fetchAsset;
  }

  async function fetchSameOrigin(url, asText) {
    const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store', redirect: 'follow' });
    if (!res.ok || new URL(res.url).origin !== location.origin) return null;
    if (asText) return res.text();
    const blob = await res.blob();
    if (blob.size > 15 * 1024 * 1024) return null;
    return new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => resolve(null); r.readAsDataURL(blob); });
  }

  // ---------------- CSS ----------------
  // url("…") / url('…') may contain ) and the other quote; url(…) unquoted may not.
  const CSS_URL_RE = /url\(\s*(?:"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|([^'"()\s]*))\s*\)/gi;
  const urlOf = (dq, sq, bare) => (dq ?? sq ?? bare ?? '');
  const IMAGE_SET_STR_RE = /((?:-webkit-)?image-set\()([^;{}]*?)\)/gi;

  async function inlineCssUrls(css, base, fetchAsset) {
    const urls = new Set();
    css.replace(CSS_URL_RE, (all, dq, sq, bare) => { const u = urlOf(dq, sq, bare).trim(); if (u && !isData(u) && !isFragment(u)) urls.add(u); return all; });
    // image-set("a.png" 1x) — bare strings, not wrapped in url()
    css.replace(IMAGE_SET_STR_RE, (all, fn, inner) => { inner.replace(/(['"])([^'"]+)\1/g, (a, q, u) => { if (!isData(u) && !isFragment(u)) urls.add(u.trim()); return a; }); return all; });
    const map = new Map();
    await Promise.all([...urls].map(async (u) => {
      const a = abs(u, base);
      const d = a && await fetchAsset(a);
      map.set(u, d || 'data:,'); // never leave a remote URL behind
    }));
    const swap = (u) => map.get(u.trim());
    return css
      .replace(CSS_URL_RE, (all, dq, sq, bare) => { const u = urlOf(dq, sq, bare); return (!u.trim() || isData(u) || isFragment(u) || !swap(u)) ? all : `url("${swap(u)}")`; })
      .replace(IMAGE_SET_STR_RE, (all, fn, inner) => fn + inner.replace(/(['"])([^'"]+)\1/g, (a, q, u) => (swap(u) ? `"${swap(u)}"` : a)) + ')');
  }

  function wrapImport(inner, { layer, supports, media }) {
    let out = inner;
    if (media && media !== 'all') out = `@media ${media}{${out}}`;
    if (supports) out = `@supports (${supports}){${out}}`;
    if (layer !== null && layer !== undefined) out = `@layer${layer ? ' ' + layer : ''}{${out}}`;
    return out;
  }

  function splitNamespaces(css) {
    const ns = [];
    const rest = css.replace(/@namespace[^;]*;/gi, (m) => { ns.push(m); return ''; });
    return { ns: ns.join('\n'), rest };
  }

  async function cssFromText(txt, base, depth, fetchAsset) {
    const re = /@import\s+(?:url\(\s*(['"]?)([^'")]+)\1\s*\)|(['"])([^'"]+)\3)([^;]*);/gi;
    const parts = [];
    let last = 0, m;
    while ((m = re.exec(txt))) {
      parts.push(txt.slice(last, m.index));
      last = re.lastIndex;
      const href = abs(m[2] || m[4], base);
      if (!href || depth >= 4) continue;
      let tail = m[5] || '';
      let layer = null, supports = null;
      tail = tail.replace(/\blayer\(([^)]*)\)/i, (a, n) => { layer = n.trim(); return ''; });
      tail = tail.replace(/(^|\s)layer(?=\s|$)/i, () => { layer = ''; return ' '; });
      tail = tail.replace(/\bsupports\(((?:[^()]|\([^()]*\))*)\)/i, (a, s) => { supports = s.trim(); return ''; });
      const inner = await fetchAsset(href, true);
      if (inner) parts.push(wrapImport(await cssFromText(inner, href, depth + 1, fetchAsset), { layer, supports, media: tail.trim() }));
    }
    parts.push(txt.slice(last));
    const { ns, rest } = splitNamespaces(parts.join(''));
    return ns + '\n' + await inlineCssUrls(rest, base, fetchAsset);
  }

  // Serialize via CSSOM so CSS-in-JS (insertRule) and constructed sheets are captured.
  async function sheetText(sheet, fetchAsset, depth = 0) {
    const base = sheet.href || document.baseURI;
    let rules;
    try { rules = sheet.cssRules; } catch { rules = null; }
    if (!rules) {
      if (!sheet.href) return '';
      const txt = await fetchAsset(sheet.href, true);
      return txt ? cssFromText(txt, sheet.href, depth, fetchAsset) : '';
    }
    const ns = [], out = [];
    for (const r of rules) {
      if (r instanceof CSSImportRule) {
        if (depth >= 4 || !r.styleSheet) continue;
        const inner = await sheetText(r.styleSheet, fetchAsset, depth + 1);
        out.push(wrapImport(inner, { layer: r.layerName, supports: r.supportsText, media: r.media && r.media.mediaText }));
      } else if (typeof CSSNamespaceRule !== 'undefined' && r instanceof CSSNamespaceRule) {
        ns.push(r.cssText);
      } else {
        out.push(r.cssText);
      }
    }
    return ns.join('\n') + '\n' + await inlineCssUrls(out.join('\n'), base, fetchAsset);
  }

  // Make CSS safe to place inside a <style> element.
  function cssForStyle(css, svg) {
    css = css.replace(/<\/(style)/gi, '<\\/$1');
    // In SVG (foreign content) <style> text is parsed as markup: escape < and & as CSS escapes.
    if (svg) css = css.replace(/</g, '\\3c ').replace(/&/g, '\\26 ');
    return css;
  }

  // ---------------- sanitizer (runs on a DOMParser-parsed tree) ----------------
  // Returns how many dangerous things it removed; 0 means the tree was already safe.
  function sanitizeTree(doc, { keepIds = [], csp = null } = {}) {
    let removed = 0;
    const kill = (n) => { n.remove(); removed++; };
    doc.querySelectorAll(DROP_ELEMENTS).forEach(kill);
    doc.querySelectorAll('meta[http-equiv]').forEach((m) => {
      const ours = csp && m.getAttribute('http-equiv').toLowerCase() === 'content-security-policy' && m.getAttribute('content') === csp;
      if (!ours) kill(m);
    });
    doc.querySelectorAll('link').forEach((l) => {
      const rel = (l.getAttribute('rel') || '').toLowerCase();
      if (!/icon/.test(rel) || !isData(l.getAttribute('href') || '')) kill(l);
    });
    doc.querySelectorAll('animate, set, animateMotion, animateTransform').forEach((a) => {
      if (/href/i.test(a.getAttribute('attributeName') || '') || a.localName === 'animateMotion') kill(a);
    });
    for (const id of keepIds) { const n = doc.getElementById(id); if (n) kill(n); }
    // Comments are harmless but can hide markup-looking text; drop them (not counted).
    const tw = (doc.ownerDocument || doc).createTreeWalker(doc, NodeFilter.SHOW_COMMENT); // doc may be a template's content
    const comments = [];
    while (tw.nextNode()) comments.push(tw.currentNode);
    comments.forEach((c) => c.remove());
    // No remote resource may survive: anything not data:/fragment is removed (counted), so
    //    structural surprises can never turn into requests when the export is opened.
    doc.querySelectorAll('style').forEach((st) => {
      const t = st.textContent;
      if (hasRemoteCss(t) || hasRemoteCss(decodeCssEscapes(t))) kill(st);
    });
    for (const el of doc.querySelectorAll('[style]')) {
      const raw = el.getAttribute('style');
      if (hasRemoteCss(raw) || hasRemoteCss(decodeCssEscapes(raw)) || hasRemoteCss(el.style ? el.style.cssText : '')) { el.removeAttribute('style'); removed++; }
    }
    for (const el of doc.querySelectorAll('*')) {
      const tag = el.localName;
      for (const at of [...el.attributes]) {
        const name = at.name.toLowerCase();
        if (RESOURCE_ATTRS.has(name) && !(NAVIGATING.test(tag) && (name === 'href' || name === 'xlink:href'))) {
          const vals = name === 'srcset' ? srcsetUrls(at.value) : [at.value];
          if (vals.some((v) => v.trim() && !isData(v) && !isFragment(v))) { el.removeAttribute(at.name); removed++; continue; }
        }
      }
      for (const at of [...el.attributes]) {
        const name = at.name.toLowerCase();
        if (name.startsWith('on') || name === 'srcdoc' || name === 'formtarget' || name === 'ping') { el.removeAttribute(at.name); removed++; continue; }
        if (URL_ATTRS.includes(name)) {
          const proto = protocolOf(at.value);
          const navigates = NAV_ATTRS.has(name) && /^(a|area|form|button|input)$/.test(el.localName);
          if (proto === 'javascript' || proto === 'vbscript' || (navigates && proto === 'data')) { el.removeAttribute(at.name); removed++; }
        }
      }
    }
    // Declarative shadow roots: DOMParser keeps them as inert templates and querySelectorAll
    // never enters template content, but the recipient's browser attaches and renders them. So
    // their content gets the same treatment, recursively.
    for (const t of doc.querySelectorAll(DSD)) {
      if (!t.content || t.namespaceURI !== 'http://www.w3.org/1999/xhtml') { t.remove(); removed++; continue; } // foreign-content <template>
      removed += sanitizeTree(t.content, { keepIds, csp: null });
    }
    return removed;
  }

  const RESOURCE_ATTRS = new Set(['src', 'srcset', 'poster', 'background', 'data', 'lowsrc', 'dynsrc', 'href', 'xlink:href', 'codebase', 'manifest', 'icon', 'archive']);
  const NAVIGATING = /^(a|area)$/;
  // srcset candidate URLs per the HTML spec (data: URLs contain commas, so don't split on ",").
  function srcsetUrls(v) {
    const out = [];
    let i = 0;
    while (i < v.length) {
      while (i < v.length && /[\s,]/.test(v[i])) i++;
      if (i >= v.length) break;
      let j = i;
      while (j < v.length && !/\s/.test(v[j])) j++;
      let url = v.slice(i, j);
      const trailing = /,+$/.test(url);
      url = url.replace(/,+$/, '');
      out.push(url);
      i = j;
      if (!trailing) { let depth = 0; while (i < v.length && !(v[i] === ',' && depth === 0)) { if (v[i] === '(') depth++; if (v[i] === ')' && depth > 0) depth--; i++; } }
    }
    return out;
  }
  // An escape in CSS only ever produces part of a name, never syntax: `\75rl(` is the function
  // url(, but `\(` is a literal paren inside an identifier. So decode name characters and turn
  // anything else into "_". Tailwind's `.bg-\[url\(\'/x.svg\'\)\]` then reads as a name, not a load,
  // while `\75rl(…)` and `@\69mport` still decode to what the browser will act on.
  function decodeCssEscapes(t) {
    const nameChar = (ch) => /[A-Za-z0-9_-]/.test(ch) || ch.codePointAt(0) >= 0x80;
    return String(t).replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\([^\n\r\f0-9a-fA-F])/g, (m, hex, ch) => {
      if (hex) { const cp = parseInt(hex, 16); ch = cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '\ufffd'; }
      return nameChar(ch) ? ch : '_';
    });
  }
  // Drop comments and @namespace statements (neither loads anything), but only outside strings:
  // `content:"/*"` … `"*/"` must not swallow the rules in between.
  function skipString(t, i) {
    const q = t[i];
    let j = i + 1;
    while (j < t.length && t[j] !== q && t[j] !== '\n') j += t[j] === '\\' ? 2 : 1;
    return j + 1;
  }
  function stripCssNonLoads(t) {
    let out = '', i = 0;
    while (i < t.length) {
      const c = t[i];
      if (c === '"' || c === "'") {
        const j = skipString(t, i);
        out += t.slice(i, j); i = j;
      } else if (c === '/' && t[i + 1] === '*') {
        const e = t.indexOf('*/', i + 2); i = e < 0 ? t.length : e + 2;
      } else if (c === '@' && /^@namespace\b/i.test(t.slice(i, i + 11))) {
        let j = i;
        while (j < t.length && t[j] !== ';') j = (t[j] === '"' || t[j] === "'") ? skipString(t, j) : j + 1;
        i = j + 1;
      } else { out += c; i++; }
    }
    return out;
  }
  function hasRemoteCss(t) {
    if (!t) return false;
    t = stripCssNonLoads(String(t));
    if (/@import/i.test(t)) return true;
    const urls = [];
    t.replace(CSS_URL_RE, (a, dq, sq, bare) => { urls.push(urlOf(dq, sq, bare)); return a; });
    t.replace(/image-set\(([^;{}]*)\)/gi, (a, inner) => { inner.replace(/(['"])([^'"]+)\1/g, (b, q, u) => { urls.push(u); return b; }); return a; });
    return urls.some((u) => u.trim() && !isData(u) && !isFragment(u));
  }

  // The parser puts anything outside <head>/<body> into <body> (a node before <head> drags the
  // head's metas, incl. our CSP, into body where Chrome ignores them). Do it ourselves, first.
  function normalizeRoot(doc) {
    const root = doc.documentElement;
    let head = doc.head, body = doc.body;
    if (!head) { head = doc.createElement('head'); root.prepend(head); }
    if (!body) { body = doc.createElement('body'); root.append(body); }
    const before = [], after = [];
    let seenBody = false;
    for (const n of [...root.childNodes]) {
      if (n === head) continue;
      if (n === body) { seenBody = true; continue; }
      (seenBody ? after : before).push(n);
    }
    body.prepend(...before);
    body.append(...after);
    root.prepend(head);
    root.append(body);
  }

  // Chrome's serializer doesn't emit the extra newline after <pre>/<textarea>/<listing>, and the
  // parser eats one, so compensate before every serialization.
  function protectLeadingNewlines(doc) {
    for (const el of doc.querySelectorAll('pre, textarea, listing')) {
      const f = el.firstChild;
      if (f && f.nodeType === 3 && f.data.startsWith('\n')) f.data = '\n' + f.data;
    }
  }

  function serializeDoc(doc, doctype) {
    normalizeRoot(doc);
    protectLeadingNewlines(doc);
    return doctype + doc.documentElement.outerHTML;
  }

  // Emit HTML only once the recipient's parse of it needs no sanitizing at all.
  function sanitizeToSafeHtml(doc, doctype, opts) {
    sanitizeTree(doc, opts);
    for (let i = 0; i < 6; i++) {
      const html = serializeDoc(doc, doctype);
      const parsed = new DOMParser().parseFromString(html, 'text/html');
      if (sanitizeTree(parsed, opts) === 0) return html;
      doc = parsed;
    }
    throw new Error('snapshot did not sanitize to a safe form');
  }

  // Constant doctypes only (never echo page-controlled strings).
  function doctypeFor(doc) {
    if (doc.compatMode === 'BackCompat') return '';
    const dt = doc.doctype;
    if (dt && /transitional|frameset/i.test(dt.publicId) && dt.systemId) {
      return /xhtml/i.test(dt.publicId)
        ? '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">\n'
        : '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN" "http://www.w3.org/TR/html4/loose.dtd">\n';
    }
    return '<!DOCTYPE html>\n';
  }

  // Imported SVG symbols: no styles/scripts, ids prefixed so they can't collide or go global.
  function scopeSymbol(node, prefix) {
    node.querySelectorAll('style, script, foreignObject, foreignobject').forEach((n) => n.remove());
    const ids = new Map();
    for (const el of [node, ...node.querySelectorAll('[id]')]) {
      const id = el.getAttribute('id');
      if (id && el !== node) { ids.set(id, prefix + id); el.setAttribute('id', prefix + id); }
    }
    for (const el of [node, ...node.querySelectorAll('*')]) {
      for (const at of [...el.attributes]) {
        let v = at.value;
        v = v.replace(/url\(\s*(['"]?)#([^'")]+)\1\s*\)/g, (a, q, id) => (ids.has(id) ? `url(#${ids.get(id)})` : 'none'));
        if ((at.name === 'href' || at.name === 'xlink:href') && v.startsWith('#')) v = ids.has(v.slice(1)) ? '#' + ids.get(v.slice(1)) : '';
        if (/url\(/i.test(v) && !/url\(#/i.test(v)) v = v.replace(/url\([^)]*\)/gi, 'none'); // external refs inside a sprite
        if (v !== at.value) el.setAttribute(at.name, v);
      }
    }
    return node;
  }

  // ---------------- main ----------------
  NS.buildSnapshot = async function buildSnapshot({ comments, resolveAnchorEl, hostIds, uiCss, viewerSrc, pageUrl, sha256, wasPassword }) {
    const doc = document;
    const fetchAsset = makeFetcher();
    const marks = [];
    const mark = (el, k, v) => { el.setAttribute(k, v); marks.push([el, k]); };

    // Open shadow roots, pre-order (a host comes before hosts inside its root). Closed roots are
    // left alone: they are how other extensions (password managers among them) keep their UI
    // private. Only elements that can carry an author root count.
    const SHADOW_HOST = /^(article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/;
    const rootOf = (el) => el.shadowRoot;
    // Marker names the page can't predict, so it can't plant a fake host or shadow box.
    const nonce = Math.random().toString(36).slice(2, 10);
    const HOST_MARK = 'data-pp-host-' + nonce, BOX = 'pp-shadow-' + nonce;
    const hosts = [];
    const findHosts = (scope) => {
      for (const el of scope.querySelectorAll('*')) {
        if (hostIds.includes(el.id) || !(el.localName.includes('-') || SHADOW_HOST.test(el.localName))) continue;
        const r = rootOf(el);
        if (r) { hosts.push({ el, root: r }); findHosts(r); }
      }
    };
    findHosts(doc);
    const scopes = [doc, ...hosts.map((h) => h.root)];
    const qsaDeep = (sel) => { try { return scopes.flatMap((sc) => [...sc.querySelectorAll(sel)]); } catch { return []; } };

    // 1. Tag originals so we can find their twins in the clone.
    comments.forEach((c) => {
      const el = resolveAnchorEl(c.anchor);
      if (el) mark(el, 'data-pp-anchor', ((el.getAttribute('data-pp-anchor') || '') + ' ' + c.id).trim());
    });
    const sheets = [...doc.styleSheets, ...hosts.flatMap((h) => [...h.root.styleSheets])];
    sheets.forEach((s, i) => { if (s.ownerNode && s.ownerNode.nodeType === 1) mark(s.ownerNode, 'data-pp-sheet', i); });
    const imgs = qsaDeep('img, input[type="image" i]');
    imgs.forEach((img, i) => mark(img, 'data-pp-img', i));
    const canv = qsaDeep('canvas');
    canv.forEach((c, i) => mark(c, 'data-pp-canvas', i));
    const fields = qsaDeep('input, textarea, select');
    fields.forEach((f, i) => mark(f, 'data-pp-field', i));
    const frames = qsaDeep('iframe, frame, object, embed');
    frames.forEach((f, i) => mark(f, 'data-pp-frame', i));
    hosts.forEach((h, i) => mark(h.el, HOST_MARK, i));
    // Top-layer state is lost in a static copy: remember open popovers and modal dialogs.
    qsaDeep(':popover-open').forEach((el) => mark(el, 'data-pp-popover', ''));
    qsaDeep('dialog:modal').forEach((el) => mark(el, 'data-pp-modal', ''));

    // 2. Inert clone: no custom-element upgrades, no resource loads, no page code.
    const inert = doc.implementation.createHTMLDocument('');
    let clone;
    try {
      clone = inert.importNode(doc.documentElement, true);
      // Each shadow root's children go into a stand-in element inside its host, so every pass
      // below (secrets, images, styles, frames) reaches them. They become
      // <template shadowrootmode> at the end.
      hosts.forEach((h, i) => {
        const twin = clone.querySelector(`[${HOST_MARK}="${i}"]`);
        if (!twin) return;
        twin.removeAttribute(HOST_MARK);
        const box = inert.createElement(BOX);
        box.setAttribute('data-mode', h.root.mode === 'closed' ? 'closed' : 'open');
        box.setAttribute('data-host', String(i));
        for (const n of h.root.childNodes) box.appendChild(inert.importNode(n, true));
        twin.prepend(box);
      });
    } finally { marks.forEach(([el, k]) => el.removeAttribute(k)); }
    inert.replaceChild(clone, inert.documentElement);
    const $$ = (sel) => [...clone.querySelectorAll(sel)];
    // Any <template> still in the tree was inert on the page (a parsed declarative root would
    // already be a shadow root): it rendered nothing, and its content skips every pass below.
    $$('template').forEach((t) => t.remove());

    for (const id of hostIds) clone.querySelector('#' + CSS.escape(id))?.remove();
    $$('meta[charset], meta[name*="csrf" i], meta[name*="token" i], meta[name*="nonce" i]').forEach((n) => n.remove());
    // <plaintext> would swallow everything after it on re-parse; page CSP metas would fight ours.
    $$('plaintext, meta[http-equiv]').forEach((n) => n.remove());

    // Links stay clickable: absolutize them (sanitizer later drops javascript:).
    $$('a[href], area[href]').forEach((a) => {
      const raw = a.getAttribute('href');
      if (isFragment(raw)) return;
      const h = abs(raw, doc.baseURI);
      if (h) a.setAttribute('href', h);
    });
    $$('form[action]').forEach((f) => { const h = abs(f.getAttribute('action'), doc.baseURI); if (h) f.setAttribute('action', h); });

    // 3. Form state — never secrets.
    $$('[data-pp-field]').forEach((f) => {
      const o = fields[+f.getAttribute('data-pp-field')];
      f.removeAttribute('data-pp-field');
      if (!o) return;
      const type = (o.type || '').toLowerCase();
      const secret = type === 'password' || type === 'hidden' || type === 'file'
        || SECRET_AUTOCOMPLETE.test(o.getAttribute('autocomplete') || '')
        || (wasPassword && wasPassword(o)) // a show-password toggle flipped it to type=text
        || looksSecret(o);
      // Inside a shadow root the field's name/autocomplete usually live on the host, and the
      // show-password tracker can't see in, so typed text is never exported from there.
      const inShadow = o.getRootNode() !== doc;
      if (secret || (inShadow && !/^(checkbox|radio)$/.test(type) && o.tagName !== 'SELECT')) { f.removeAttribute('value'); if (o.tagName === 'TEXTAREA') f.textContent = ''; return; }
      if (o.tagName === 'TEXTAREA') f.textContent = o.value;
      else if (o.tagName === 'SELECT') [...f.options].forEach((opt, i) => opt.toggleAttribute('selected', !!(o.options[i] && o.options[i].selected)));
      else if (type === 'checkbox' || type === 'radio') f.toggleAttribute('checked', o.checked);
      else f.setAttribute('value', o.value);
    });

    // 4. Canvases → images.
    $$('[data-pp-canvas]').forEach((c) => {
      const o = canv[+c.getAttribute('data-pp-canvas')];
      c.removeAttribute('data-pp-canvas');
      try {
        const img = inert.createElement('img');
        img.setAttribute('src', o.toDataURL());
        for (const at of c.attributes) img.setAttribute(at.name, at.value);
        const r = o.getBoundingClientRect();
        img.style.width = r.width + 'px'; img.style.height = r.height + 'px';
        c.replaceWith(img);
      } catch { /* tainted canvas: leave the empty element */ }
    });

    // 5. Images: what the browser actually displayed.
    const jobs = [];
    // Decode locally (no network, no page CSP involvement) to learn the true pixel width.
    const pixelWidth = async (dataUrl) => {
      try {
        const [head, b64] = dataUrl.split(',');
        if (!/;base64$/.test(head) || /svg/.test(head)) return 0;
        const bin = atob(b64), bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const bmp = await createImageBitmap(new Blob([bytes], { type: head.slice(5, -7) }));
        const w = bmp.width; bmp.close();
        return w;
      } catch { return 0; }
    };
    const rasterize = (o) => {
      try {
        if (!o.complete || !o.naturalWidth) return null;
        const cv = document.createElement('canvas');
        cv.width = o.naturalWidth; cv.height = o.naturalHeight;
        cv.getContext('2d').drawImage(o, 0, 0);
        return cv.toDataURL();
      } catch { return null; }
    };
    $$('[data-pp-img]').forEach((img) => {
      const o = imgs[+img.getAttribute('data-pp-img')];
      img.removeAttribute('data-pp-img');
      if (!o) return;
      const hadSrcset = o.hasAttribute('srcset') || !!o.closest('picture');
      img.removeAttribute('srcset'); img.removeAttribute('sizes'); img.removeAttribute('loading');
      const src = o.currentSrc || o.src;
      if (!src) return;
      const apply = async (d) => {
        img.setAttribute('src', d);
        // Keep the density the browser picked (naturalWidth is already density-corrected),
        // so a "2x" candidate still renders at half its pixel size.
        if (hadSrcset && o.naturalWidth) {
          const px = await pixelWidth(d);
          const dpr = px / o.naturalWidth;
          if (px && isFinite(dpr) && Math.abs(dpr - 1) > 0.01) img.setAttribute('srcset', `${d} ${dpr.toFixed(3)}x`);
        }
      };
      jobs.push((async () => {
        if (isData(src)) return apply(src);
        const fetched = /^blob:/i.test(src) ? null : await fetchAsset(src);
        const d = fetched || rasterize(o);
        // Not a loss if we rescued the pixels, or if the image was already broken on the page.
        if (!fetched && (d || !o.complete || !o.naturalWidth)) fetchAsset.failed.delete(src);
        if (d) return apply(d);
        // Never leave a remote URL (it would phone home when the export is opened): keep the box.
        const r = o.getBoundingClientRect();
        img.setAttribute('src', TRANSPARENT);
        if (r.width && r.height) { img.style.width = r.width + 'px'; img.style.height = r.height + 'px'; }
      })());
    });
    $$('picture > source').forEach((s) => s.remove());
    $$('video').forEach((v) => {
      const poster = v.getAttribute('poster');
      v.removeAttribute('src'); v.removeAttribute('autoplay');
      v.querySelectorAll('source, track').forEach((s) => s.remove());
      if (poster) jobs.push(fetchAsset(abs(poster, doc.baseURI)).then((d) => (d ? v.setAttribute('poster', d) : v.removeAttribute('poster'))));
    });
    // Embeds can't be captured, so each becomes a box of its live size naming the host only (a
    // full URL can carry tokens). Hidden and 0×0 ones (trackers, payment and captcha frames) go.
    $$('iframe, frame, object, embed').forEach((f) => {
      const o = frames[+f.getAttribute('data-pp-frame')];
      const cs = o && getComputedStyle(o);
      if (!o || cs.display === 'none' || !o.offsetWidth || !o.offsetHeight) { f.remove(); return; }
      let where = '';
      try { where = new URL(o.getAttribute('src') || o.getAttribute('data') || '', doc.baseURI).hostname; } catch {}
      const ph = inert.createElement('div');
      ph.setAttribute('style', `${f.getAttribute('style') || ''};display:${/inline/.test(cs.display) ? 'inline-flex' : 'flex'};align-items:center;justify-content:center;background:#f1f1f4;color:#777;font:12px system-ui;border:1px dashed #ccc;box-sizing:border-box;overflow:hidden;width:${o.offsetWidth}px;height:${o.offsetHeight}px;max-width:100%${cs.visibility === 'hidden' ? ';visibility:hidden' : ''}`);
      for (const k of ['class', 'id', 'data-pp-anchor']) if (f.hasAttribute(k)) ph.setAttribute(k, f.getAttribute(k));
      ph.textContent = 'Embedded content' + (where ? ' · ' + where : '');
      f.replaceWith(ph);
    });
    // Modal dialogs: keep them open, centred and above the page, without making the viewer inert.
    $$('[data-pp-modal]').forEach((d) => {
      d.removeAttribute('data-pp-modal');
      d.setAttribute('open', '');
      d.setAttribute('style', `${d.getAttribute('style') || ''};position:fixed;inset:0;margin:auto;max-width:calc(100% - 6px - 2em);max-height:calc(100% - 6px - 2em);overflow:auto;z-index:2147483646`);
    });
    // SVG <image>/<feImage> hrefs
    $$('image, feImage, feimage').forEach((im) => {
      const h = im.getAttribute('href') || im.getAttribute('xlink:href');
      if (h && !isData(h) && !isFragment(h)) jobs.push(fetchAsset(abs(h, doc.baseURI)).then((d) => {
        im.removeAttribute('xlink:href');
        if (d) im.setAttribute('href', d); else im.removeAttribute('href');
      }));
    });
    // External SVG sprites: <use href="sprite.svg#icon"> → inline the symbol.
    let spriteDefs = null, spriteN = 0;
    $$('use').forEach((u) => {
      const h = u.getAttribute('href') || u.getAttribute('xlink:href');
      if (!h || isFragment(h)) return;
      const url = abs(h, doc.baseURI);
      if (!url) return;
      const [file, frag] = url.split('#');
      jobs.push(fetchAsset(file, true).then((txt) => {
        u.removeAttribute('xlink:href'); u.removeAttribute('href');
        if (!txt || !frag) return;
        const sdoc = new DOMParser().parseFromString(txt, 'image/svg+xml');
        const sym = sdoc.getElementById(decodeURIComponent(frag));
        if (!sym) return;
        if (!spriteDefs) {
          const svg = inert.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden');
          svg.setAttribute('aria-hidden', 'true');
          spriteDefs = inert.createElementNS('http://www.w3.org/2000/svg', 'defs');
          svg.appendChild(spriteDefs);
          (clone.querySelector('body') || clone).prepend(svg);
        }
        const id = 'pp-sprite-' + (++spriteN);
        const node = scopeSymbol(inert.importNode(sym, true), id + '-');
        node.setAttribute('id', id);
        spriteDefs.appendChild(node);
        u.setAttribute('href', '#' + id);
      }));
    });
    // Inline style="": use the parsed, normalized declarations (resolves CSS escapes like \75rl()).
    $$('[style]').forEach((el) => {
      const raw = el.getAttribute('style');
      const s = el.style.cssText || raw;
      if (/url\(|image-set\(/i.test(s) || /\\/.test(raw)) jobs.push(inlineCssUrls(s, doc.baseURI, fetchAsset).then((x) => el.setAttribute('style', x)));
    });
    // Legacy background="" attributes
    $$('[background]').forEach((el) => {
      const h = abs(el.getAttribute('background'), doc.baseURI);
      const p = !h ? Promise.resolve(null) : isData(h) ? Promise.resolve(h) : fetchAsset(h);
      jobs.push(p.then((d) => (d ? el.setAttribute('background', d) : el.removeAttribute('background'))));
    });
    // All icons
    $$('link[rel*="icon" i]').forEach((l) => {
      const h = abs(l.getAttribute('href') || '', doc.baseURI);
      jobs.push((h ? fetchAsset(h) : Promise.resolve(null)).then((d) => (d ? l.setAttribute('href', d) : l.remove())));
    });

    // 6. Stylesheets, in document order, replaced in place.
    const textCache = new Map(); // web components share one adopted sheet across instances
    const textOf = (s) => { if (!textCache.has(s)) textCache.set(s, sheetText(s, fetchAsset)); return textCache.get(s); };
    const sheetCss = await Promise.all(sheets.map((s) => (s.disabled ? '' : textOf(s))));
    const adoptedCss = await Promise.all((doc.adoptedStyleSheets || []).map(textOf));
    const hostAdopted = await Promise.all(hosts.map((h) => Promise.all((h.root.adoptedStyleSheets || []).map(textOf))));
    // A sheet that would still load something remote is emptied here (the sanitizer would drop
    // it anyway) and counted, so the user hears about it.
    let lostSheets = 0;
    const safeCss = (css) => { if (hasRemoteCss(css) || hasRemoteCss(decodeCssEscapes(css))) { lostSheets++; return ''; } return css; };
    await Promise.all(jobs);
    $$('style:not([data-pp-sheet])').forEach((n) => n.remove()); // no sheet = not CSS we can vouch for
    $$('[data-pp-sheet]').forEach((n) => {
      const i = +n.getAttribute('data-pp-sheet');
      const svg = n.namespaceURI === 'http://www.w3.org/2000/svg';
      const st = svg ? inert.createElementNS(n.namespaceURI, 'style') : inert.createElement('style');
      const media = sheets[i].media && sheets[i].media.mediaText;
      if (media && media !== 'all') st.setAttribute('media', media);
      st.textContent = cssForStyle(safeCss(sheetCss[i] || ''), svg);
      n.replaceWith(st);
    });
    $$('link[rel~="stylesheet" i]').forEach((n) => n.remove()); // disabled / alternate leftovers
    let head = clone.querySelector('head');
    if (!head) { head = inert.createElement('head'); clone.prepend(head); }
    let body = clone.querySelector('body');
    if (!body) { body = inert.createElement('body'); clone.appendChild(body); }
    if (adoptedCss.length) {
      // Adopted sheets cascade after every <style>/<link>, so they go last.
      const st = inert.createElement('style');
      st.textContent = cssForStyle(safeCss(adoptedCss.join('\n')), false);
      body.appendChild(st);
    }
    // Shadow roots: adopted sheets cascade last inside their root; then each stand-in becomes a
    // declarative shadow root, innermost first so nested roots travel inside their parent's.
    for (const box of $$(BOX)) {
      const css = (hostAdopted[+box.getAttribute('data-host')] || []).join('\n');
      if (css.trim()) { const st = inert.createElement('style'); st.textContent = cssForStyle(safeCss(css), false); box.appendChild(st); }
    }
    for (const box of $$(BOX).reverse()) {
      const t = inert.createElement('template');
      t.setAttribute('shadowrootmode', box.getAttribute('data-mode') === 'closed' ? 'closed' : 'open');
      while (box.firstChild) t.content.appendChild(box.firstChild);
      box.replaceWith(t);
    }
    const meta = inert.createElement('meta');
    meta.setAttribute('charset', 'utf-8');
    if (!clone.querySelector('meta[name="viewport"]')) {
      const vp = inert.createElement('meta');
      vp.setAttribute('name', 'viewport'); vp.setAttribute('content', 'width=device-width, initial-scale=1');
      head.appendChild(vp);
    }
    clone.setAttribute('data-pagepin-snapshot', '');

    // 7. Our viewer script + a CSP that only allows that exact script and inline data. The CSP
    //    turns any future inlining miss into a broken asset instead of a request home.
    const data = {
      v: 1,
      url: pageUrl,
      title: doc.title,
      capturedAt: Date.now(),
      viewport: { w: innerWidth, h: innerHeight },
      dropped: fetchAsset.failed.size + lostSheets,
      comments: comments.map((c) => ({ ...c, anchor: { rx: c.anchor.rx, ry: c.anchor.ry, x: c.anchor.x, y: c.anchor.y } })),
    };
    const jsonSafe = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
    // The parser normalizes CRLF in script text; normalize first so the CSP hash matches.
    const scriptText = `(${viewerSrc})(${jsonSafe(data)}, ${jsonSafe(uiCss)});`.replace(/\r\n?/g, '\n');
    const csp = `default-src 'none'; img-src data:; font-src data:; media-src data:; style-src 'unsafe-inline' data:; script-src 'sha256-${await sha256(scriptText)}'; form-action 'none'; base-uri 'none'`;
    const cspMeta = inert.createElement('meta');
    cspMeta.setAttribute('http-equiv', 'Content-Security-Policy');
    cspMeta.setAttribute('content', csp);
    head.prepend(cspMeta);
    head.prepend(meta); // charset first, CSP right after

    // 8. Sanitize what the recipient's parser will actually build.
    const doctype = doctypeFor(doc);
    const opts = { keepIds: hostIds, csp };
    let html = sanitizeToSafeHtml(inert, doctype, opts);

    // 9. Insert the viewer textually, then prove the result: exactly one script (ours) and
    //    nothing else the sanitizer would touch.
    const at = html.lastIndexOf('</body>');
    if (at < 0) throw new Error('snapshot has no body');
    html = html.slice(0, at) + '<script>' + scriptText + '</script>' + html.slice(at);
    const verify = new DOMParser().parseFromString(html, 'text/html');
    const scripts = verify.querySelectorAll('script');
    if (scripts.length !== 1 || scripts[0].textContent !== scriptText) throw new Error('viewer script did not survive intact');
    if (scripts[0].parentNode !== verify.body) throw new Error('viewer script misplaced');
    const first = verify.head.children;
    if (!(first[0] && first[0].matches('meta[charset]') && first[1] && first[1].getAttribute('http-equiv') === 'Content-Security-Policy' && first[1].getAttribute('content') === csp)) {
      throw new Error('CSP is not at the top of <head>');
    }
    scripts[0].remove();
    if (sanitizeTree(verify, opts) !== 0) throw new Error('snapshot failed final safety check');

    const banner = `<!-- Saved by PagePin from ${pageUrl.replace(/--/g, '%2D%2D').replace(/>/g, '%3E')} on ${new Date().toISOString()} -->`;
    return { html: doctype + banner + '\n' + html.slice(doctype.length), dropped: data.dropped };
  };
})();
