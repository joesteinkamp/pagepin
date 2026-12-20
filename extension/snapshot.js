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
  const DSD = 'template[shadowrootmode="open" i]';
  const DROP_ELEMENTS = 'script, noscript, template:not([shadowrootmode="open" i]), xmp, noembed, noframes, plaintext, iframe, frame, object, embed, applet, portal, base, audio, track, source:not(picture > source)';
  const SECRET_AUTOCOMPLETE = /cc-|one-time-code|password/i;
  const SECRET_TOKENS = new Set(['pass', 'password', 'passwd', 'passcode', 'pwd', 'pw', 'secret', 'token', 'otp', 'totp', 'mfa', 'cvv', 'cvc', 'csc', 'ssn', 'pin', 'csrf', 'xsrf', 'nonce', 'apikey', 'key', 'card', 'cc', 'ccnum', 'cardnumber', 'cardno', 'creditcard', 'pan', 'iban', 'cvv2', 'cid', 'expiry', 'exp']);
  const tokensOf = (str) => String(str).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const looksSecret = (el) => tokensOf((el.name || '') + ' ' + (el.id || '')).some((t) => SECRET_TOKENS.has(t));
  const TRANSPARENT = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

  const abs = (u, base) => { try { return new URL(u, base).href; } catch { return null; } };
  const isFragment = (u) => /^\s*#/.test(u);
  const isData = (u) => /^\s*data:/i.test(u);
  const randId = (prefix) => prefix + [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
  // Escape sequences that could close an HTML comment (-->/--!>) or embed </script>, plus line
  // separators. Never escape single '-' so negative JSON numbers stay valid.
  const commentJsonSafe = (v) => JSON.stringify(v)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/--/g, '\\u002d\\u002d')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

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
  function sanitizeTree(doc, { keepIds = [], csp = null, rootMark = null } = {}) {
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
    doc.querySelectorAll('animate, set, animateMotion, animateTransform, animateColor').forEach((a) => {
      const vals = ['to', 'from', 'values', 'by'].map((k) => a.getAttribute(k) || '');
      if (/href/i.test(a.getAttribute('attributeName') || '') || a.localName === 'animateMotion'
        || vals.some((v) => /url|image|\\/i.test(v) || hasRemoteCss(v))) kill(a);
    });
    for (const id of keepIds) doc.querySelectorAll('#' + CSS.escape(id)).forEach(kill);
    doc.querySelectorAll('[data-pp-viewer-host]').forEach(kill);
    // Secrets, judged again on what the recipient's parser builds.
    doc.querySelectorAll('meta[name*="csrf" i], meta[name*="token" i], meta[name*="nonce" i]').forEach(kill);
    for (const f of doc.querySelectorAll('input[value]')) {
      if (/^(password|hidden|file)$/i.test(f.getAttribute('type') || '') || SECRET_AUTOCOMPLETE.test(f.getAttribute('autocomplete') || '')
        || tokensOf((f.getAttribute('name') || '') + ' ' + (f.getAttribute('id') || '')).some((x) => SECRET_TOKENS.has(x))) { f.removeAttribute('value'); removed++; }
    }
    // Comments are harmless but can hide markup-looking text; drop them (not counted).
    const tw = (doc.ownerDocument || doc).createTreeWalker(doc, NodeFilter.SHOW_COMMENT); // doc may be a template's content
    const comments = [];
    while (tw.nextNode()) comments.push(tw.currentNode);
    comments.forEach((c) => c.remove());
    // No remote resource may survive: anything not data:/fragment is removed (counted), so
    //    structural surprises can never turn into requests when the export is opened.
    doc.querySelectorAll('style').forEach((st) => {
      const t = st.textContent;
      if (hasRemoteCss(t)) kill(st);
    });
    for (const el of doc.querySelectorAll('[style]')) {
      const raw = el.getAttribute('style');
      if (hasRemoteCss(raw) ||hasRemoteCss(el.style ? el.style.cssText : '')) { el.removeAttribute('style'); removed++; }
    }
    for (const el of doc.querySelectorAll('*')) {
      const tag = el.localName;
      for (const at of [...el.attributes]) {
        const name = at.name.toLowerCase();
        if (RESOURCE_ATTRS.has(name) && !(NAVIGATING.test(tag) && (name === 'href' || name === 'xlink:href'))) {
          const bad = name === 'srcset' ? !OUR_SRCSET.test(at.value.trim()) : (at.value.trim() && !isData(at.value) && !isFragment(at.value));
          if (bad) { el.removeAttribute(at.name); removed++; continue; }
        }
      }
      for (const at of [...el.attributes]) {
        const name = at.name.toLowerCase();
        if (name.startsWith('on') || name === 'srcdoc' || name === 'formtarget' || name === 'ping' || name === 'attributionsrc') { el.removeAttribute(at.name); removed++; continue; }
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
      // foreign-content <template>, or a declarative root the exporter didn't make
      if (!t.content || t.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !rootMark || t.getAttribute('data-pp-root') !== rootMark) { t.remove(); removed++; continue; }
      removed += sanitizeTree(t.content, { keepIds, csp: null, rootMark });
    }
    return removed;
  }

  const RESOURCE_ATTRS = new Set(['src', 'srcset', 'poster', 'background', 'data', 'lowsrc', 'dynsrc', 'href', 'xlink:href', 'codebase', 'manifest', 'icon', 'archive']);
  const NAVIGATING = /^(a|area)$/;
  // The only srcset the exporter writes: one data: candidate with a density. Anything else goes,
  // so no srcset parser has to agree with the browser's.
  const OUR_SRCSET = /^data:\S+\s+\d+(\.\d+)?x$/;

  // Does this CSS load anything that isn't data:/#fragment? A small CSS tokenizer, not a regex, and
  // deliberately over-approximate: strings end where CSS ends them (quote, newline, \f, EOF),
  // escapes are decoded the way the browser decodes them (so `\75rl(` is url( but Tailwind's
  // `.bg-\[url\(…\)\]` is one identifier), @namespace is skipped only at the top level, every string
  // inside url()/image-set()/src()/image()/cross-fade() counts as a URL, and so does any var()/env()/
  // attr() there (a custom property can hold a URL string). Whatever the rewriter misses, this drops.
  const LOAD_FNS = new Set(['url', 'image-set', '-webkit-image-set', 'src', 'image', 'cross-fade', '-webkit-cross-fade']);
  const SUBST_FNS = new Set(['var', 'env', 'attr']);
  function cssLoadsRemote(raw) {
    const t = String(raw).replace(/\r\n?|\f/g, '\n').replace(/\0/g, '\ufffd');
    if (/@import/i.test(t)) return true;
    const n = t.length;
    const isNameStart = (c) => c !== undefined && (/[A-Za-z_]/.test(c) || c.charCodeAt(0) >= 0x80);
    const isName = (c) => c !== undefined && (/[A-Za-z0-9_-]/.test(c) || c.charCodeAt(0) >= 0x80);
    let i = 0;
    const escape = () => { // t[i] === '\\'
      i++;
      const h = /^[0-9a-fA-F]{1,6}/.exec(t.slice(i, i + 6));
      if (h) { i += h[0].length; if (/[ \t\n]/.test(t[i] || '')) i++; const cp = parseInt(h[0], 16); return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '\ufffd'; }
      return i < n ? t[i++] : '';
    };
    const validEsc = (k) => t[k] === '\\' && k + 1 < n && t[k + 1] !== '\n';
    const ident = () => { let s = ''; while (i < n) { if (isName(t[i])) s += t[i++]; else if (validEsc(i)) s += escape(); else break; } return s; };
    const string = () => { // \ + newline continues a string; a bare newline ends it
      const q = t[i++]; let s = '';
      while (i < n && t[i] !== q && t[i] !== '\n') { if (t[i] === '\\' && t[i + 1] === '\n') i += 2; else s += t[i] === '\\' ? escape() : t[i++]; }
      if (t[i] === q) i++;
      return s;
    };
    const urls = [];
    const stack = []; // open functions / parens
    let braces = 0;
    const inLoad = () => stack.some((f) => LOAD_FNS.has(f));
    while (i < n) {
      const c = t[i];
      if (c === '/' && t[i + 1] === '*') { const e = t.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
      if (c === '"' || c === "'") { const s = string(); if (inLoad()) urls.push(s); continue; }
      if (c === '@') {
        i++;
        const name = ident().toLowerCase();
        if (name === 'import') return true;
        if (name === 'namespace' && braces === 0 && !stack.length) { // top-level statement: its URL isn't a load
          while (i < n && t[i] !== ';' && t[i] !== '{') {
            if (t[i] === '/' && t[i + 1] === '*') { const e = t.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; } else if (t[i] === '"' || t[i] === "'") string();
            else if (isName(t[i]) || validEsc(i)) {
              // An unquoted url( here is one token up to ")": a quote or "(" inside makes it a
              // bad-url whose end we'd have to guess, so don't (`\6e amespace x url(a"b)`).
              if (ident().toLowerCase() === 'url' && t[i] === '(') {
                i++;
                while (/[ \t\n]/.test(t[i] || '')) i++;
                if (t[i] !== '"' && t[i] !== "'") { while (i < n && t[i] !== ')') { if (t[i] === '"' || t[i] === "'" || t[i] === '(') return true; if (t[i] === '\\') escape(); else i++; } i++; }
              }
            } else if (t[i] === '\\') escape(); else i++;
          }
          i++;
        }
        continue;
      }
      // A number with its unit (`0url`) and a hash (`#url`) are single tokens, never functions.
      const num = /[\d+.-]/.test(c) && /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(t.slice(i, i + 64));
      if (num && !(c === '-' && (isNameStart(t[i + 1]) || t[i + 1] === '-'))) {
        i += num[0].length;
        if (isNameStart(t[i]) || validEsc(i) || (t[i] === '-' && (isNameStart(t[i + 1]) || t[i + 1] === '-' || validEsc(i + 1)))) ident();
        continue;
      }
      if (c === '#') { i++; if (isName(t[i]) || validEsc(i)) ident(); continue; }
      if (isNameStart(c) || validEsc(i) || (c === '-' && (isNameStart(t[i + 1]) || t[i + 1] === '-' || validEsc(i + 1)))) {
        const name = ident().toLowerCase();
        if (t[i] !== '(') continue;
        i++;
        if (name === 'url') {
          while (/[ \t\n]/.test(t[i] || '')) i++;
          if (t[i] !== '"' && t[i] !== "'") { // unquoted url(…): everything up to ) or EOF
            let s = '';
            while (i < n && t[i] !== ')') {
              // A quote, "(" or inner whitespace makes this a bad-url token; don't guess, treat it as remote.
              if (t[i] === '"' || t[i] === "'" || t[i] === '(') return true;
              if (/[ \t\n]/.test(t[i])) { while (/[ \t\n]/.test(t[i] || '')) i++; if (i < n && t[i] !== ')') return true; break; }
              s += t[i] === '\\' ? escape() : t[i++];
            }
            i++;
            urls.push(s);
            continue;
          }
        }
        if ((SUBST_FNS.has(name) || name.startsWith('--')) && inLoad()) return true; // var(), custom @function
        stack.push(name);
        continue;
      }
      if (c === '(') stack.push('');
      else if (c === ')') stack.pop();
      else if (c === '{') braces++;
      else if (c === '}') braces = Math.max(0, braces - 1);
      else if (c === '\\') { escape(); continue; }
      i++;
    }
    return urls.some((u) => u.trim() && !isData(u) && !isFragment(u));
  }
  const hasRemoteCss = (t) => !!t && cssLoadsRemote(t);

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
    [...node.querySelectorAll('*')].filter((n) => /^(style|script|foreignobject)$/.test(n.localName.toLowerCase())).forEach((n) => n.parentNode && n.parentNode.removeChild(n));
    for (const el of [node, ...node.querySelectorAll('*')]) for (const at of [...el.attributes]) if (/^data-pp-/i.test(at.name)) el.removeAttribute(at.name);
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
  NS.buildSnapshot = async function buildSnapshot({ comments, resolveAnchorEl, hostIds, uiCss, viewerSrc, pageUrl, sha256, wasPassword, sourceSnapshot = null, updatedBy = '', tombstones = {} }) {
    const doc = document;
    const noopFetch = Object.assign(() => Promise.resolve(null), { failed: new Set() });
    const fetchAsset = sourceSnapshot ? noopFetch : makeFetcher();
    // Open shadow roots, pre-order (a host comes before hosts inside its root). Closed roots are
    // left alone: they are how other extensions (password managers among them) keep their UI
    // private. Only elements that can carry an author root count.
    const SHADOW_HOST = /^(article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/;
    const hosts = [];
    const findHosts = (scope) => {
      for (const el of scope.querySelectorAll('*')) {
        if (hostIds.includes(el.id) || el.hasAttribute('data-pp-viewer-host') || !(el.localName.includes('-') || SHADOW_HOST.test(el.localName))) continue;
        const r = el.shadowRoot; // open roots only
        if (r) { hosts.push({ el, root: r }); findHosts(r); }
      }
    };
    findHosts(doc);
    const scopes = [doc, ...hosts.map((h) => h.root)];
    const qsaDeep = (sel) => { try { return scopes.flatMap((sc) => [...sc.querySelectorAll(sel)]); } catch { return []; } };
    const sheets = [...doc.styleSheets, ...hosts.flatMap((h) => [...h.root.styleSheets])];
    const imgs = qsaDeep('img, input[type="image" i]');
    const canv = qsaDeep('canvas');
    const fields = qsaDeep('input, textarea, select');
    const frames = qsaDeep('iframe, frame, object, embed');
    // Top-layer state is lost in a static copy: remember open popovers and modal dialogs.
    const popovers = sourceSnapshot
      ? qsaDeep(':popover-open, [data-pp-popover]').filter((el) => !hostIds.includes(el.id) && !el.hasAttribute('data-pp-viewer-host'))
      : qsaDeep(':popover-open');
    const modals = qsaDeep('dialog:modal');
    const anchors = comments.map((c) => [resolveAnchorEl(c.anchor, c.id), c.id]);
    // Read before the first await, so the page can't swap them once it sees the export start.
    const docAdopted = [...(doc.adoptedStyleSheets || [])], rootAdopted = hosts.map((h) => [...(h.root.adoptedStyleSheets || [])]);
    const sheetMedia = sheets.map((s) => s.media && s.media.mediaText), pageTitle = doc.title;

    // 1. Inert clone: no custom-element upgrades, no resource loads, no page code. The live page is
    //    never written to (a custom element can watch attributes being set and react synchronously),
    //    so originals are paired with their copies by walking both trees in the same order.
    let inert = doc.implementation.createHTMLDocument('');
    const twinOf = new Map();
    const pair = (orig, copy) => {
      const wa = doc.createTreeWalker(orig, NodeFilter.SHOW_ELEMENT), wb = inert.createTreeWalker(copy, NodeFilter.SHOW_ELEMENT);
      for (let a = orig, b = copy; a && b; a = wa.nextNode(), b = wb.nextNode()) twinOf.set(a, b);
    };
    const nonce = [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, '0')).join('');
    const BOX = 'pp-shadow-' + nonce;
    let clone = inert.importNode(doc.documentElement, true);
    pair(doc.documentElement, clone);
    // Each shadow root's children go into a stand-in element inside its host, so every pass below
    // (secrets, images, styles, frames) reaches them. They become <template shadowrootmode> at the end.
    hosts.forEach((h, i) => {
      const twin = twinOf.get(h.el);
      if (!twin) return;
      const box = inert.createElement(BOX);
      box.setAttribute('data-host', String(i));
      for (const n of h.root.childNodes) { const c = inert.importNode(n, true); box.appendChild(c); if (n.nodeType === 1) pair(n, c); }
      twin.prepend(box);
      // Nothing typed in a shadow root is exported (the host holds the field's name, so secrets
      // can't be told apart): editable regions, CSS-editable ones included, and <output> go blank.
      for (const el of h.root.querySelectorAll('*')) if (el.isContentEditable || el.localName === 'output' || /^read-write/.test(getComputedStyle(el).webkitUserModify || '')) { const c = twinOf.get(el); if (c) c.textContent = ''; }
    });
    inert.replaceChild(clone, inert.documentElement);
    // Marks live on the copy only, under names the page can't know. Page-placed data-pp-* attributes
    // go first: the viewer reads data-pp-anchor and data-pp-popover.
    for (const el of clone.querySelectorAll('*')) for (const at of [...el.attributes]) if (/^data-pp-/i.test(at.name)) el.removeAttribute(at.name);
    const M = Object.fromEntries(['sheet', 'img', 'canvas', 'field', 'frame', 'modal', 'popover', 'anchor'].map((k) => [k, `data-pp-${k}-${nonce}`]));
    const markAll = (list, k) => list.forEach((o, i) => { const c = o && twinOf.get(o); if (c) c.setAttribute(M[k], i); });
    markAll(sheets.map((s) => s.ownerNode), 'sheet');
    markAll(imgs, 'img'); markAll(canv, 'canvas'); markAll(fields, 'field'); markAll(frames, 'frame'); markAll(modals, 'modal');
    // The viewer's markers travel under nonce names too: a </style> breakout re-parses into
    // elements carrying whatever data-pp-* the page wrote, and those must not reach the viewer.
    popovers.forEach((o) => twinOf.get(o)?.setAttribute(M.popover, ''));
    for (const [el, id] of anchors) {
      const c = el && twinOf.get(el);
      if (c) c.setAttribute(M.anchor, ((c.getAttribute(M.anchor) || '') + ' ' + id).trim());
    }
    // Elements the HTML parser can't produce (createElementNS(html, 'INPUT') and the like) would turn
    // into real ones in the recipient's browser while skipping every selector below.
    const dropNode = (n) => n.parentNode && n.parentNode.removeChild(n);
    // Same for foreign elements outside <svg>/<math> (an SVG-namespace PLAINTEXT or textarea in <body>).
    const HTMLNS = 'http://www.w3.org/1999/xhtml', SVGNS = 'http://www.w3.org/2000/svg', MATHNS = 'http://www.w3.org/1998/Math/MathML';
    [...clone.querySelectorAll('*')].filter((el) => {
      const ns = el.namespaceURI, parentHtml = !el.parentElement || el.parentElement.namespaceURI === HTMLNS;
      if (ns === HTMLNS) return el.localName !== el.localName.toLowerCase();
      if (ns === SVGNS) return parentHtml && el.localName !== 'svg';
      if (ns === MATHNS) return parentHtml && el.localName !== 'math';
      return true;
    }).forEach(dropNode);
    // <plaintext> would swallow everything after it on re-parse.
    [...clone.querySelectorAll('*')].filter((el) => el.localName.toLowerCase() === 'plaintext').forEach(dropNode);
    // Shadow content travels through the re-parse inside a <template>, as it will in the export:
    // a template is a parsing boundary, so <div> in a <p> host's root can't close the <p> around it.
    const WRAP = 'data-pp-box-' + nonce;
    for (const box of [...clone.querySelectorAll(BOX)].reverse()) {
      const t = inert.createElement('template');
      t.setAttribute(WRAP, '');
      while (box.firstChild) t.content.appendChild(box.firstChild);
      box.appendChild(t);
    }
    // Re-parse now, so every pass below sees exactly the elements the recipient's parser will build
    // (foreign-namespace oddities, </style> breakouts). Our marks are attributes, so they survive.
    protectLeadingNewlines(inert);
    const work = new DOMParser().parseFromString(doctypeFor(doc) + clone.outerHTML, 'text/html');
    clone = work.documentElement;
    inert = work;
    for (let t; (t = clone.querySelector(`template[${WRAP}]`));) { t.parentNode.insertBefore(t.content, t); dropNode(t); } // outer first, exposing inner ones
    const $$ = (sel) => [...clone.querySelectorAll(sel)];
    // The re-parse can build elements from page text (a breakout); only our nonce marks are ours.
    for (const el of $$('*')) for (const at of [...el.attributes]) if (/^data-pp-/i.test(at.name) && !at.name.endsWith('-' + nonce)) el.removeAttribute(at.name);
    // Any <template> still in the tree was inert on the page (a parsed declarative root would
    // already be a shadow root): it rendered nothing, and its content skips every pass below.
    $$('template').forEach(dropNode);
    // Whatever the re-parse created that we never marked is untrusted: no values, no image URLs.
    const scrubField = (f) => {
      f.removeAttribute('value');
      if (f.localName === 'textarea') f.textContent = '';
      f.querySelectorAll('option').forEach((o) => o.removeAttribute('selected'));
    };
    $$(`input:not([${M.field}]), textarea:not([${M.field}]), select:not([${M.field}])`).forEach(scrubField);
    $$(`img:not([${M.img}]), input[type="image" i]:not([${M.img}])`).forEach((im) => { ['srcset', 'sizes'].forEach((k) => im.removeAttribute(k)); if (im.hasAttribute('src')) im.setAttribute('src', TRANSPARENT); });
    // Shadow content can't say which fields are secret (that's on the host), so nothing typed there
    // is exported: editable regions and <output> lose their text, custom-element hosts their value.
    $$(`${BOX} [contenteditable]:not([contenteditable="false" i]), ${BOX} output`).forEach((n) => { n.textContent = ''; });
    $$('*').forEach((el) => { if (el.localName.includes('-') && el.localName !== BOX) el.removeAttribute('value'); });

    for (const id of hostIds) $$('#' + CSS.escape(id)).forEach(dropNode);
    $$('[data-pp-viewer-host]').forEach(dropNode);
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
    $$(`[${M.field}]`).forEach((f) => {
      const o = fields[+f.getAttribute(M.field)];
      f.removeAttribute(M.field);
      if (!o) { scrubField(f); return; }
      const type = (o.type || '').toLowerCase();
      const secret = type === 'password' || type === 'hidden' || type === 'file'
        || SECRET_AUTOCOMPLETE.test(o.getAttribute('autocomplete') || '')
        || (wasPassword && wasPassword(o)) // a show-password toggle flipped it to type=text
        || looksSecret(o);
      // Inside a shadow root the field's name/autocomplete usually live on the host, and the
      // show-password tracker can't see in, so typed text is never exported from there.
      const inShadow = o.getRootNode() !== doc;
      if (secret || (inShadow && !/^(checkbox|radio)$/.test(type))) { scrubField(f); return; }
      if (o.tagName === 'TEXTAREA') f.textContent = o.value;
      else if (o.tagName === 'SELECT') [...f.options].forEach((opt, i) => opt.toggleAttribute('selected', !!(o.options[i] && o.options[i].selected)));
      else if (type === 'checkbox' || type === 'radio') f.toggleAttribute('checked', o.checked);
      else f.setAttribute('value', o.value);
    });

    // 4. Canvases → images.
    $$(`[${M.canvas}]`).forEach((c) => {
      const o = canv[+c.getAttribute(M.canvas)];
      c.removeAttribute(M.canvas);
      try {
        const img = inert.createElement('img');
        img.setAttribute('src', o.toDataURL());
        for (const at of c.attributes) img.setAttribute(at.name, at.value);
        if (!img.hasAttribute('alt')) img.setAttribute('alt', c.getAttribute('aria-label') || '');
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
    $$(`[${M.img}]`).forEach((img) => {
      const o = imgs[+img.getAttribute(M.img)];
      img.removeAttribute(M.img);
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
      if (poster && !isData(poster)) jobs.push(fetchAsset(abs(poster, doc.baseURI)).then((d) => (d ? v.setAttribute('poster', d) : v.removeAttribute('poster'))));
    });
    // Embeds can't be captured, so each becomes a box of its live size naming the host only (a
    // full URL can carry tokens). Hidden and 0×0 ones (trackers, payment and captcha frames) go.
    $$('iframe, frame, object, embed').forEach((f) => {
      const o = frames[+f.getAttribute(M.frame)];
      const cs = o && getComputedStyle(o);
      if (!o || cs.display === 'none' || !o.offsetWidth || !o.offsetHeight) { f.remove(); return; }
      let where = '';
      try { where = new URL(o.getAttribute('src') || o.getAttribute('data') || '', doc.baseURI).hostname; } catch {}
      const ph = inert.createElement('div');
      ph.setAttribute('style', `${f.getAttribute('style') || ''};display:${/inline/.test(cs.display) ? 'inline-flex' : 'flex'};align-items:center;justify-content:center;background:#f1f1f4;color:#555;font:12px system-ui;border:1px dashed #ccc;box-sizing:border-box;overflow:hidden;width:${o.offsetWidth}px;height:${o.offsetHeight}px;max-width:100%${cs.visibility === 'hidden' ? ';visibility:hidden' : ''}`);
      for (const k of ['class', 'id', M.anchor]) if (f.hasAttribute(k)) ph.setAttribute(k, f.getAttribute(k));
      ph.textContent = 'Embedded content' + (where ? ' · ' + where : '');
      f.replaceWith(ph);
    });
    // Modal dialogs: keep them open, centred and above the page, without making the viewer inert.
    $$(`[${M.modal}]`).forEach((d) => {
      d.removeAttribute(M.modal);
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
        let symId;
        try { symId = decodeURIComponent(frag); } catch { return; }
        const found = sdoc.getElementById(symId);
        if (!found) return;
        // Re-parse the symbol the way the export will be parsed (HTML, inside <svg>): XHTML
        // elements break out and are left behind, so nothing un-normalized enters the clone.
        const hp = new DOMParser().parseFromString('<svg>' + new XMLSerializer().serializeToString(found) + '</svg>', 'text/html');
        const sym = hp.body.firstElementChild && hp.body.firstElementChild.firstElementChild;
        if (!sym || sym.namespaceURI !== 'http://www.w3.org/2000/svg') return;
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
      const raw = l.getAttribute('href') || '';
      if (isData(raw)) return;
      const h = abs(raw, doc.baseURI);
      jobs.push((h ? fetchAsset(h) : Promise.resolve(null)).then((d) => (d ? l.setAttribute('href', d) : l.remove())));
    });

    // 6. Stylesheets, in document order, replaced in place.
    const textCache = new Map(); // web components share one adopted sheet across instances
    const textOf = (s) => { if (!textCache.has(s)) textCache.set(s, sheetText(s, fetchAsset)); return textCache.get(s); };
    const sheetCss = await Promise.all(sheets.map((s) => (s.disabled ? '' : textOf(s))));
    const adoptedCss = await Promise.all(docAdopted.map(textOf));
    const hostAdopted = await Promise.all(rootAdopted.map((list) => Promise.all(list.map(textOf))));
    // A sheet that would still load something remote is emptied here (the sanitizer would drop
    // it anyway) and counted, so the user hears about it.
    let lostSheets = 0;
    const safeCss = (css) => { if (hasRemoteCss(css)) { lostSheets++; return ''; } return css; };
    await Promise.all(jobs);
    $$(`style:not([${M.sheet}])`).forEach(dropNode); // no sheet = not CSS we can vouch for
    $$(`[${M.sheet}]`).forEach((n) => {
      const i = +n.getAttribute(M.sheet);
      if (!sheets[i]) { dropNode(n); return; }
      const foreign = n.namespaceURI !== 'http://www.w3.org/1999/xhtml'; // SVG or MathML: the text is parsed as markup there
      const st = foreign ? inert.createElementNS(n.namespaceURI, 'style') : inert.createElement('style');
      const media = sheetMedia[i];
      if (media && media !== 'all') st.setAttribute('media', media);
      st.textContent = cssForStyle(safeCss(sheetCss[i] || ''), foreign);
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
    // Only now, before shadow content goes into templates, do the viewer's markers get the names it reads.
    for (const [k, name] of [['popover', 'data-pp-popover'], ['anchor', 'data-pp-anchor']]) {
      $$(`[${M[k]}]`).forEach((el) => { el.setAttribute(name, el.getAttribute(M[k])); el.removeAttribute(M[k]); });
    }

    // Made only now, long after the page last ran, so nothing on the page can have copied it.
    const rootMark = [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, '0')).join('');
    // Shadow roots: adopted sheets cascade last inside their root; then each stand-in becomes a
    // declarative shadow root, innermost first so nested roots travel inside their parent's.
    for (const box of $$(BOX)) {
      const css = (hostAdopted[+box.getAttribute('data-host')] || []).join('\n');
      if (css.trim()) { const st = inert.createElement('style'); st.textContent = cssForStyle(safeCss(css), false); box.appendChild(st); }
    }
    for (const box of $$(BOX).reverse()) {
      const t = inert.createElement('template');
      t.setAttribute('shadowrootmode', 'open');
      t.setAttribute('data-pp-root', rootMark); // the sanitizer keeps no declarative root without it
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
    const now = Date.now();
    const data = {
      v: 2,
      snapshotId: sourceSnapshot ? sourceSnapshot.snapshotId : randId('snap_'),
      revision: sourceSnapshot ? sourceSnapshot.revision + 1 : 1,
      exportId: randId('exp_'),
      parentExportId: sourceSnapshot ? sourceSnapshot.exportId : null,
      url: sourceSnapshot ? sourceSnapshot.url : pageUrl,
      title: sourceSnapshot ? sourceSnapshot.title : pageTitle,
      capturedAt: sourceSnapshot ? sourceSnapshot.capturedAt : now,
      updatedAt: now,
      updatedBy: updatedBy || '',
      viewport: sourceSnapshot ? sourceSnapshot.viewport : { w: innerWidth, h: innerHeight },
      dropped: sourceSnapshot ? sourceSnapshot.dropped : (fetchAsset.failed.size + lostSheets),
      tombstones: tombstones || {},
      comments: comments.map((c) => ({
        id: String(c.id),
        n: Number(c.n),
        text: String(c.text || ''),
        author: String(c.author || 'Anonymous'),
        authorId: c.authorId ? String(c.authorId) : null,
        createdAt: Number(c.createdAt) || now,
        resolved: !!c.resolved,
        resolvedAt: c.resolvedAt ? Number(c.resolvedAt) : null,
        resolvedBy: c.resolvedBy ? String(c.resolvedBy) : null,
        resolvedById: c.resolvedById ? String(c.resolvedById) : null,
        anchor: { rx: Number(c.anchor.rx) || 0, ry: Number(c.anchor.ry) || 0, x: Number(c.anchor.x) || 0, y: Number(c.anchor.y) || 0 },
        replies: (c.replies || []).map((r, idx) => ({
          id: r.id ? String(r.id) : `r_${c.id}_${idx}`,
          text: String(r.text || ''),
          author: String(r.author || 'Anonymous'),
          authorId: r.authorId ? String(r.authorId) : null,
          createdAt: Number(r.createdAt) || now,
        })),
      })),
    };
    const jsonSafe = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
    const metaCommentData = ' pagepin:v2 ' + commentJsonSafe(data) + ' ';
    // The parser normalizes CRLF in script text; normalize first so the CSP hash matches.
    const scriptText = `(${viewerSrc})(${jsonSafe(uiCss)});`.replace(/\r\n?/g, '\n');
    const csp = `default-src 'none'; img-src data:; font-src data:; media-src data:; style-src 'unsafe-inline' data:; script-src 'sha256-${await sha256(scriptText)}'; form-action 'none'; base-uri 'none'`;
    const cspMeta = inert.createElement('meta');
    cspMeta.setAttribute('http-equiv', 'Content-Security-Policy');
    cspMeta.setAttribute('content', csp);
    head.prepend(cspMeta);
    head.prepend(meta); // charset first, CSP right after

    // 8. Sanitize what the recipient's parser will actually build.
    const doctype = doctypeFor(doc);
    const opts = { keepIds: hostIds, csp, rootMark };
    let html = sanitizeToSafeHtml(inert, doctype, opts);

    // 9. Insert the metadata comment + viewer textually, then prove the result: strictly one
    //    metadata comment, strictly one script (ours), CSP at top of <head>, and nothing else the
    //    sanitizer would touch.
    const at = html.lastIndexOf('</body>');
    if (at < 0) throw new Error('snapshot has no body');
    html = html.slice(0, at) + '<!--' + metaCommentData + '--><script>' + scriptText + '</script>' + html.slice(at);
    const verify = new DOMParser().parseFromString(html, 'text/html');
    const scripts = verify.querySelectorAll('script');
    if (scripts.length !== 1 || scripts[0].textContent !== scriptText) throw new Error('viewer script did not survive intact');
    if (scripts[0].parentNode !== verify.body) throw new Error('viewer script misplaced');
    const first = verify.head.children;
    if (!(first[0] && first[0].matches('meta[charset]') && first[1] && first[1].getAttribute('http-equiv') === 'Content-Security-Policy' && first[1].getAttribute('content') === csp)) {
      throw new Error('CSP is not at the top of <head>');
    }
    const commentNodes = [];
    const cw = verify.createTreeWalker(verify, NodeFilter.SHOW_COMMENT);
    while (cw.nextNode()) commentNodes.push(cw.currentNode);
    if (commentNodes.length !== 1 || commentNodes[0].parentNode !== verify.body || commentNodes[0].data !== metaCommentData) {
      throw new Error('metadata comment did not survive intact');
    }
    if (JSON.parse(commentNodes[0].data.slice(' pagepin:v2 '.length)).v !== 2) {
      throw new Error('metadata comment invalid');
    }
    scripts[0].remove();
    commentNodes[0].remove();
    if (sanitizeTree(verify, opts) !== 0) throw new Error('snapshot failed final safety check');

    const bannerUrl = String(data.url || '').replace(/--/g, '%2D%2D').replace(/>/g, '%3E');
    const banner = `<!-- Saved by PagePin from ${bannerUrl} on ${new Date().toISOString()} -->`;
    return { html: doctype + banner + '\n' + html.slice(doctype.length), dropped: data.dropped, meta: data };
  };
})();
