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
  const DROP_ELEMENTS = 'script, noscript, template, xmp, noembed, noframes, iframe, frame, object, embed, applet, portal, base, meta[http-equiv], audio, track, source:not(picture > source)';
  const SECRET_AUTOCOMPLETE = /cc-|one-time-code|current-password|new-password/i;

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
    let active = 0;
    const queue = [];
    const pump = () => {
      while (active < MAX_PARALLEL && queue.length) {
        const job = queue.shift();
        active++;
        job().finally(() => { active--; pump(); });
      }
    };
    return function fetchAsset(url, asText = false) {
      if (!url || !/^(https?|file):/i.test(url)) return Promise.resolve(null);
      const key = (asText ? 'T|' : 'B|') + url;
      if (cache.has(key)) return cache.get(key);
      let sameOrigin = false;
      try { sameOrigin = new URL(url).origin === location.origin; } catch {}
      // Cross-origin assets are fetched without cookies: that is what the page itself got for
      // SameSite=Lax/Strict cookies, and it keeps a page from using us to read authenticated
      // cross-site data.
      const cred = sameOrigin;
      const p = new Promise((resolve) => {
        queue.push(() => new Promise((done) => {
          chrome.runtime.sendMessage({ type: 'pagepin:fetch', url, asText, cred }, (res) => {
            done();
            if (chrome.runtime.lastError || !res || res.error) return resolve(null);
            resolve(asText ? res.text : res.dataUrl);
          });
        }));
        pump();
      });
      cache.set(key, p);
      return p;
    };
  }

  // ---------------- CSS ----------------
  const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
  const IMAGE_SET_STR_RE = /((?:-webkit-)?image-set\()([^;{}]*?)\)/gi;

  async function inlineCssUrls(css, base, fetchAsset) {
    const urls = new Set();
    css.replace(CSS_URL_RE, (all, q, u) => { u = u.trim(); if (!isData(u) && !isFragment(u)) urls.add(u); return all; });
    // image-set("a.png" 1x) — bare strings, not wrapped in url()
    css.replace(IMAGE_SET_STR_RE, (all, fn, inner) => { inner.replace(/(['"])([^'"]+)\1/g, (a, q, u) => { if (!isData(u) && !isFragment(u)) urls.add(u.trim()); return a; }); return all; });
    const map = new Map();
    await Promise.all([...urls].map(async (u) => {
      const a = abs(u, base);
      const d = a && await fetchAsset(a);
      map.set(u, d || a);
    }));
    const swap = (u) => map.get(u.trim());
    return css
      .replace(CSS_URL_RE, (all, q, u) => (isData(u) || isFragment(u) || !swap(u)) ? all : `url("${swap(u)}")`)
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
  function sanitizeTree(doc, keepIds) {
    doc.querySelectorAll(DROP_ELEMENTS).forEach((n) => n.remove());
    doc.querySelectorAll('link').forEach((l) => {
      const rel = (l.getAttribute('rel') || '').toLowerCase();
      if (!/icon/.test(rel) || !isData(l.getAttribute('href') || '')) l.remove();
    });
    doc.querySelectorAll('animate, set, animateMotion, animateTransform').forEach((a) => {
      if (/href/i.test(a.getAttribute('attributeName') || '') || a.localName === 'animateMotion') a.remove();
    });
    for (const id of keepIds) doc.getElementById(id)?.remove();
    for (const el of doc.querySelectorAll('*')) {
      for (const at of [...el.attributes]) {
        const name = at.name.toLowerCase();
        if (name.startsWith('on') || name === 'srcdoc' || name === 'formtarget') { el.removeAttribute(at.name); continue; }
        if (URL_ATTRS.includes(name)) {
          const proto = protocolOf(at.value);
          const navigates = NAV_ATTRS.has(name) && /^(a|area|form|button|input)$/.test(el.localName);
          if (proto === 'javascript' || proto === 'vbscript' || (navigates && proto === 'data')) el.removeAttribute(at.name);
        }
        if (name === 'http-equiv') el.removeAttribute(at.name);
      }
    }
  }

  function serializeDoc(doc, standards) {
    return (standards ? '<!DOCTYPE html>\n' : '') + doc.documentElement.outerHTML;
  }

  function sanitizeUntilStable(html, standards, keepIds) {
    let cur = html;
    for (let i = 0; i < 5; i++) {
      const doc = new DOMParser().parseFromString(cur, 'text/html');
      sanitizeTree(doc, keepIds);
      const next = serializeDoc(doc, standards);
      if (next === cur) return doc;
      cur = next;
    }
    throw new Error('snapshot did not sanitize to a stable form');
  }

  // ---------------- main ----------------
  NS.buildSnapshot = async function buildSnapshot({ comments, resolveAnchorEl, hostIds, uiCss, viewerSrc, pageUrl }) {
    const doc = document;
    const fetchAsset = makeFetcher();
    const marks = [];
    const mark = (el, k, v) => { el.setAttribute(k, v); marks.push([el, k]); };

    // 1. Tag originals so we can find their twins in the clone.
    comments.forEach((c) => {
      const el = resolveAnchorEl(c.anchor);
      if (el) mark(el, 'data-pp-anchor', ((el.getAttribute('data-pp-anchor') || '') + ' ' + c.id).trim());
    });
    const sheets = [...doc.styleSheets];
    sheets.forEach((s, i) => { if (s.ownerNode && s.ownerNode.nodeType === 1) mark(s.ownerNode, 'data-pp-sheet', i); });
    const imgs = [...doc.querySelectorAll('img, input[type="image" i]')];
    imgs.forEach((img, i) => mark(img, 'data-pp-img', i));
    const canv = [...doc.querySelectorAll('canvas')];
    canv.forEach((c, i) => mark(c, 'data-pp-canvas', i));
    const fields = [...doc.querySelectorAll('input, textarea, select')];
    fields.forEach((f, i) => mark(f, 'data-pp-field', i));

    // 2. Inert clone: no custom-element upgrades, no resource loads, no page code.
    const inert = doc.implementation.createHTMLDocument('');
    let clone;
    try { clone = inert.importNode(doc.documentElement, true); }
    finally { marks.forEach(([el, k]) => el.removeAttribute(k)); }
    inert.replaceChild(clone, inert.documentElement);
    const $$ = (sel) => [...clone.querySelectorAll(sel)];

    for (const id of hostIds) clone.querySelector('#' + CSS.escape(id))?.remove();
    $$('meta[charset], meta[name*="csrf" i], meta[name*="token" i], meta[name*="nonce" i]').forEach((n) => n.remove());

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
      const secret = type === 'password' || type === 'hidden' || type === 'file' || SECRET_AUTOCOMPLETE.test(o.getAttribute('autocomplete') || '');
      if (secret) { f.removeAttribute('value'); if (o.tagName === 'TEXTAREA') f.textContent = ''; return; }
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
        const d = (/^blob:/i.test(src) ? null : await fetchAsset(src)) || rasterize(o);
        if (d) await apply(d);
        else img.setAttribute('src', src); // last resort: remote URL (not self-contained)
      })());
    });
    $$('picture > source').forEach((s) => s.remove());
    $$('video').forEach((v) => {
      const poster = v.getAttribute('poster');
      v.removeAttribute('src'); v.removeAttribute('autoplay');
      v.querySelectorAll('source, track').forEach((s) => s.remove());
      if (poster) jobs.push(fetchAsset(abs(poster, doc.baseURI)).then((d) => (d ? v.setAttribute('poster', d) : v.removeAttribute('poster'))));
    });
    $$('iframe, object, embed').forEach((f) => {
      const ph = inert.createElement('div');
      const src = f.getAttribute('src') || f.getAttribute('data') || '';
      const w = f.getAttribute('width'), h = f.getAttribute('height');
      ph.setAttribute('style', `${f.getAttribute('style') || ''};display:flex;align-items:center;justify-content:center;background:#f1f1f4;color:#777;font:12px system-ui;border:1px dashed #ccc;box-sizing:border-box;width:${w ? (/%$/.test(w) ? w : w + 'px') : '100%'};height:${h ? (/%$/.test(h) ? h : h + 'px') : '150px'}`);
      for (const k of ['class', 'id', 'data-pp-anchor']) if (f.hasAttribute(k)) ph.setAttribute(k, f.getAttribute(k));
      ph.textContent = 'Embedded content' + (src ? ': ' + src.slice(0, 80) : '');
      f.replaceWith(ph);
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
        const node = inert.importNode(sym, true);
        node.setAttribute('id', id);
        spriteDefs.appendChild(node);
        u.setAttribute('href', '#' + id);
      }));
    });
    // Inline style="" with url() (any case)
    $$('[style]').forEach((el) => {
      const s = el.getAttribute('style');
      if (/url\(|image-set\(/i.test(s)) jobs.push(inlineCssUrls(s, doc.baseURI, fetchAsset).then((x) => el.setAttribute('style', x)));
    });
    // All icons
    $$('link[rel*="icon" i]').forEach((l) => {
      const h = abs(l.getAttribute('href') || '', doc.baseURI);
      jobs.push((h ? fetchAsset(h) : Promise.resolve(null)).then((d) => (d ? l.setAttribute('href', d) : l.remove())));
    });

    // 6. Stylesheets, in document order, replaced in place.
    const sheetCss = await Promise.all(sheets.map((s) => (s.disabled ? '' : sheetText(s, fetchAsset))));
    const adoptedCss = await Promise.all((doc.adoptedStyleSheets || []).map((s) => sheetText(s, fetchAsset)));
    await Promise.all(jobs);
    $$('[data-pp-sheet]').forEach((n) => {
      const i = +n.getAttribute('data-pp-sheet');
      const svg = n.namespaceURI === 'http://www.w3.org/2000/svg';
      const st = svg ? inert.createElementNS(n.namespaceURI, 'style') : inert.createElement('style');
      const media = sheets[i].media && sheets[i].media.mediaText;
      if (media && media !== 'all') st.setAttribute('media', media);
      st.textContent = cssForStyle(sheetCss[i] || '', svg);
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
      st.textContent = cssForStyle(adoptedCss.join('\n'), false);
      body.appendChild(st);
    }
    const meta = inert.createElement('meta');
    meta.setAttribute('charset', 'utf-8');
    head.prepend(meta);
    if (!clone.querySelector('meta[name="viewport"]')) {
      const vp = inert.createElement('meta');
      vp.setAttribute('name', 'viewport'); vp.setAttribute('content', 'width=device-width, initial-scale=1');
      head.appendChild(vp);
    }
    clone.setAttribute('data-pagepin-snapshot', '');

    // 7. Sanitize what the recipient's parser will actually build.
    const standards = doc.compatMode === 'CSS1Compat';
    const safe = sanitizeUntilStable(serializeDoc(inert, standards), standards, hostIds);

    // 8. Our viewer, appended after sanitizing.
    const data = {
      v: 1,
      url: pageUrl,
      title: doc.title,
      capturedAt: Date.now(),
      viewport: { w: innerWidth, h: innerHeight },
      comments: comments.map((c) => ({ ...c, anchor: { rx: c.anchor.rx, ry: c.anchor.ry, x: c.anchor.x, y: c.anchor.y } })),
    };
    const jsonSafe = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
    const s = safe.createElement('script');
    s.textContent = `(${viewerSrc})(${jsonSafe(data)}, ${jsonSafe(uiCss)});`;
    (safe.body || safe.documentElement).appendChild(s);

    const banner = `<!-- Saved by PagePin from ${pageUrl.replace(/--/g, '%2D%2D').replace(/>/g, '%3E')} on ${new Date().toISOString()} -->`;
    return (standards ? '<!DOCTYPE html>\n' : '') + banner + '\n' + safe.documentElement.outerHTML;
  };
})();
