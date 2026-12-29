// Pins are drawn above the whole page, so page z-index can't tuck them under anything. This works
// out what the page would cover: a sticky/fixed element painted over the pin, or the edge of the
// scroll box its anchor scrolled past. Returns CSS that hides that part of the pin ('' = all shown).
// Shared by the live UI and the exported viewer (serialized), so it must be self-contained too.
// x, y (the pin's tip) and size are viewport pixels.
globalThis.__pagepinClip = function pagepinClip(el, x, y, size, hosts) {
  if (!el || !el.isConnected || !Number.isFinite(x + y)) return '';
  if (x > innerWidth || x + size < 0 || y < 0 || y - size > innerHeight) return ''; // off screen: skip the hit tests
  const HIDDEN = 'visibility:hidden;', root = document.documentElement;
  const box = { l: x, t: y - size, r: x + size, b: y };
  let hidden = false;
  // Pins are small and covers are bars or panels, so trimming one side is enough. A cover that only
  // reaches a corner hides the pin if it covers the tip, and is ignored otherwise.
  const cut = (c) => {
    if (c.l >= box.r || c.r <= box.l || c.t >= box.b || c.b <= box.t) return;
    const wide = c.l <= box.l + 2 && c.r >= box.r - 2, tall = c.t <= box.t + 2 && c.b >= box.b - 2;
    if (wide && tall) hidden = true;
    else if (wide && c.t <= box.t) box.t = c.b;
    else if (wide && c.b >= box.b) box.b = c.t;
    else if (tall && c.l <= box.l) box.l = c.r;
    else if (tall && c.r >= box.r) box.r = c.l;
    else if (c.l <= x + 1 && c.r > x + 1 && c.t < y - 1 && c.b >= y - 1) hidden = true;
  };

  // 1. Scroll boxes and clipping boxes around the anchor.
  const moved = (n) => !!n && (n.scrollTop !== 0 || n.scrollLeft !== 0); // left is negative in RTL
  let scrolled = moved(root) || moved(document.body);
  let stuck = false, everStuck = false, abs = false, inner = false;
  for (let n = el; n && n !== root; n = n.parentElement) {
    const cs = getComputedStyle(n);
    if (n !== el && !(n === document.body && getComputedStyle(root).overflowY === 'visible') && !(abs && cs.position === 'static')
      && (cs.overflowX !== 'visible' || cs.overflowY !== 'visible')) {
      const r = n.getBoundingClientRect();
      if (r.width && r.height) {
        // `overflow-x: clip` leaves the other axis open, so check each on its own.
        if (cs.overflowX !== 'visible' && (x < r.left - 1 || x > r.right + 1)) return HIDDEN;
        if (cs.overflowY !== 'visible' && (y < r.top - 1 || y > r.bottom + 1)) return HIDDEN;
        // Pins stand above their anchor, so at rest they may poke out of the box; trim only once it scrolls.
        if (moved(n)) scrolled = inner = true;
        if (n.scrollTop > 0 && !stuck) cut({ l: -Infinity, r: Infinity, t: -Infinity, b: r.top });
        if (/auto|scroll/.test(cs.overflowY)) stuck = false;
      }
    }
    if (cs.position !== 'static') abs = cs.position === 'absolute';
    // Only what holds the anchor still counts: an app shell that is itself fixed can scroll inside.
    if (cs.position === 'sticky') { stuck = true; everStuck = everStuck || !inner; }
    if (cs.position === 'fixed') { everStuck = everStuck || !inner; break; }
  }

  // 2. Sticky and fixed elements painted over the pin.
  const painted = (n, cs) => !/^(transparent|rgba\(.*, 0\))$/.test(cs.backgroundColor) || cs.backgroundImage !== 'none'
    || (cs.backdropFilter && cs.backdropFilter !== 'none') || !!n.shadowRoot;
  const stackAt = (px, py) => document.elementsFromPoint(px, py).filter((n) => !hosts.includes(n));
  // Fixed and sticky elements can also sit behind the content (page backdrops, a hero the page
  // slides over). Compare paint order where both are: at the tip, else where the anchor or an
  // ancestor overlaps the cover. Undecided means a neighbour, such as a bar the anchor is nearing.
  const isAbove = (cover, r, tipIn) => {
    const order = (n, px, py) => {
      // Both have to be there: hit tests skip pointer-events:none, which says nothing about paint.
      const stack = stackAt(px, py), c = stack.findIndex((h) => cover.contains(h));
      const a = stack.findIndex((h) => n.contains(h) && !cover.contains(h));
      return c < 0 || a < 0 ? 0 : c < a ? 1 : -1;
    };
    let o = tipIn ? order(el, x + 1, y - 1) : 0;
    for (let n = el; !o && n && !n.contains(cover); n = n.parentElement) {
      const b = n.getBoundingClientRect();
      const l = Math.max(b.left, r.left, 0), t = Math.max(b.top, r.top, 0);
      const rt = Math.min(b.right, r.right, innerWidth), bt = Math.min(b.bottom, r.bottom, innerHeight);
      if (rt - l > 1 && bt - t > 1) o = order(n, (l + rt) / 2, (t + bt) / 2);
    }
    return o >= 0;
  };
  const seen = new Set();
  // The tip and the opposite corner: a bar over any side of the pin covers one of them.
  for (const d of [2, size - 2]) {
    const top = stackAt(x + d, y - d)[0];
    let paint = null, cover = null;
    // Stops at the anchor when the cover is inside it, e.g. a pin on <main> under main's own header.
    for (let n = top; n && !n.contains(el); n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (painted(n, cs)) paint = n;
      if (cs.position === 'fixed' || cs.position === 'sticky') cover = paint;
    }
    if (!cover || seen.has(cover)) continue;
    seen.add(cover);
    const r = cover.getBoundingClientRect();
    // At rest, or pinned to something that itself stays put, a pin may overlap its neighbours:
    // it goes under them only when the spot it points at does.
    const tipUnder = x + 1 > r.left && x + 1 < r.right && y - 1 > r.top && y - 1 < r.bottom;
    if (((scrolled && !everStuck) || tipUnder) && isAbove(cover, r, tipUnder)) cut({ l: r.left, t: r.top, r: r.right, b: r.bottom });
  }

  if (hidden || box.r - box.l < 1 || box.b - box.t < 1) return HIDDEN;
  // Untrimmed sides keep room for the pin's shadow and focus ring.
  const side = (d) => (d > 0 ? (d / size) * 100 + '%' : '-24px');
  const edges = [box.t - (y - size), x + size - box.r, y - box.b, box.l - x];
  return edges.some((d) => d > 0) ? `clip-path:inset(${edges.map(side).join(' ')});` : '';
};

// Scroll the spot a pin points at into view, by the pin's own position, since its anchor can be
// taller than the screen. Boxes with overflow:hidden are scrolled only on a live page, whose scripts
// may scroll them back; in an export that would shift the layout for good. Self-contained too.
globalThis.__pagepinReveal = function pagepinReveal(el, rx, ry, zoom, live) {
  const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  const root = document.documentElement, r = el.getBoundingClientRect();
  let x = r.left + rx * r.width, y = r.top + ry * r.height, held = false;
  if (!Number.isFinite(x + y)) return;
  const by = (n, box, z) => {
    let top = y - (box.top + box.bottom) / 2, left = x < box.left || x > box.right ? x - (box.left + box.right) / 2 : 0;
    const maxY = (n.scrollHeight - n.clientHeight) * z, maxX = (n.scrollWidth - n.clientWidth) * z, rtl = getComputedStyle(n).direction === 'rtl';
    top = Math.max(-n.scrollTop * z, Math.min(top, maxY - n.scrollTop * z));
    left = Math.max((rtl ? -maxX : 0) - n.scrollLeft * z, Math.min(left, (rtl ? 0 : maxX) - n.scrollLeft * z));
    n.scrollBy({ top: top / z, left: left / z, behavior });
    x -= left; y -= top;
  };
  const within = (b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
  // `held`: inside something sticky. Once in view it may be stuck, and scrolling wouldn't move it.
  for (let n = el; n && n !== root; n = n.parentElement) {
    const cs = getComputedStyle(n);
    const flow = cs.overflowY + cs.overflowX, free = /auto|scroll/.test(flow);
    if (n !== el && !(n === document.body && getComputedStyle(root).overflowY === 'visible') && (free || (live && /hidden/.test(flow)))) {
      const b = n.getBoundingClientRect();
      if ((free && !held) || !within(b)) by(n, b, zoom);
      if (free) held = false;
    }
    if (cs.position === 'fixed') return;
    if (cs.position === 'sticky') held = true;
  }
  const view = { top: 0, left: 0, right: innerWidth, bottom: innerHeight };
  // The page's own scroller counts in viewport pixels, whatever the zoom on <html>.
  if (!held || !within(view)) by(document.scrollingElement || root, view, 1);
};

// Read-only viewer embedded in every export. It is serialized with Function.prototype.toString,
// so it must be fully self-contained: no closures, no extension APIs.
globalThis.__pagepinViewer = function pagepinViewer(CSS, clip, reveal) {
  // Remove our own script element right away so page CSS can't render (and leak) anything.
  if (document.currentScript) document.currentScript.remove();
  // Read the single source of truth metadata comment directly inside <body>.
  const META_PREFIX = ' pagepin:v2 ';
  let DATA = null;
  if (document.body) {
    const hits = [];
    for (const node of document.body.childNodes) {
      if (node.nodeType === 8 && node.data.startsWith(META_PREFIX)) hits.push(node);
    }
    if (hits.length === 1) {
      try { DATA = JSON.parse(hits[0].data.slice(META_PREFIX.length)); } catch { DATA = null; }
    }
  }
  if (!DATA || DATA.v !== 2 || !Array.isArray(DATA.comments)) return;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const initials = (n) => (n || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const fmt = (t) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const isHttpUrl = (u) => /^https?:\/\//i.test(String(u || ''));
  const CHAT = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>';
  const X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const S = { open: null, showResolved: true, hidden: false, panel: !(window.matchMedia && matchMedia('(max-width: 599px)').matches) };
  let paused = false;
  const VIEW_CSS = `
    .panel { bottom:16px; width:min(320px, calc(100vw - 32px)); }
    .panel .sub.warn { color:#b54708; }
    @media (prefers-color-scheme: dark) { .panel .sub.warn { color:#fdb022; } }
    .panel .foot { padding:8px 14px; border-top:1px solid var(--line); font-size:11px; color:var(--muted); background:var(--surface-2); }
    .item .who { margin:0; }
    .src { color:var(--accent); text-decoration:none; }
    .src:hover { text-decoration:underline; }
    .open-btn { all:unset; position:fixed; top:16px; right:16px; display:flex; align-items:center; gap:8px; padding:8px 12px; background:#18181c; color:#fff; border-radius:10px; cursor:pointer; box-shadow:var(--shadow); pointer-events:auto; font:500 13px/1 ui-sans-serif,system-ui,sans-serif; z-index:3; }
    .open-btn:focus-visible { outline:2px solid #ffbf00; }
    .reply { margin-top:8px; padding-left:10px; border-left:2px solid var(--line); }
    .badge { display:inline-block; font-size:11px; font-weight:600; padding:1px 6px; border-radius:4px; background:var(--surface-2); color:var(--muted); margin-left:6px; }`;
  const PIN_HOST = 'position:absolute!important;top:0!important;left:0!important;width:0!important;height:0!important;margin:0!important;padding:0!important;border:0!important;z-index:2147483647!important;pointer-events:none!important;display:block!important;overflow:visible!important;background:transparent!important;inset:0 auto auto 0!important;';
  const FLOAT_HOST = 'position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;border:0!important;background:transparent!important;overflow:visible!important;pointer-events:none!important;z-index:2147483647!important;display:block!important;';

  const pinHost = document.createElement('div');
  pinHost.setAttribute('data-pp-viewer-host', 'pins');
  pinHost.setAttribute('style', PIN_HOST);
  const pinRoot = pinHost.attachShadow({ mode: 'open' });
  pinRoot.innerHTML = `<style>${CSS}${VIEW_CSS}</style><div class="pp"><div class="pins"></div></div>`;
  const floatHost = document.createElement('div');
  floatHost.setAttribute('data-pp-viewer-host', 'float');
  floatHost.setAttribute('style', FLOAT_HOST);
  const floatRoot = floatHost.attachShadow({ mode: 'open' });
  floatRoot.innerHTML = `<style>${CSS}${VIEW_CSS}</style><div class="pp"><div class="float"></div></div>`;
  document.documentElement.append(pinHost, floatHost);
  for (const el of document.querySelectorAll('[data-pp-popover]')) { try { el.showPopover(); } catch {} }
  // Reopened page popovers sit in the top layer; ours go there after them, pins then the panel.
  // In the top layer the pin host is still absolute at the document origin, so positions hold.
  for (const h of [pinHost, floatHost]) if (h.showPopover) { h.setAttribute('popover', 'manual'); try { h.showPopover(); } catch {} }
  const pinsEl = pinRoot.querySelector('.pins'), floatEl = floatRoot.querySelector('.float');

  // Unlock pages that froze scrolling (open modals etc.) so every pin is reachable, and remember
  // originals so extension attach restores them cleanly.
  let savedScroll = [];
  function unlockScroll() {
    savedScroll = [];
    for (const el of [document.documentElement, document.body]) {
      if (el && getComputedStyle(el).overflowY === 'hidden') {
        savedScroll.push([el, el.style.getPropertyValue('overflow-y'), el.style.getPropertyPriority('overflow-y')]);
        el.style.setProperty('overflow-y', 'auto', 'important');
      }
    }
  }
  function restoreScroll() {
    for (const [el, val, pri] of savedScroll) {
      if (val) el.style.setProperty('overflow-y', val, pri);
      else el.style.removeProperty('overflow-y');
    }
    savedScroll = [];
  }
  unlockScroll();

  const zoom = () => document.documentElement.currentCSSZoom || 1;
  function anchorEl(c) {
    for (const el of document.querySelectorAll('[data-pp-anchor]')) {
      if (el.getAttribute('data-pp-anchor').split(' ').includes(c.id)) return el;
    }
    return null;
  }
  // Positions are relative to the pin host, so scroll, html transforms and zoom all cancel out.
  function pos(c) {
    const el = anchorEl(c), a = c.anchor || {}, z = zoom(), o = pinHost.getBoundingClientRect();
    if (el) {
      const r = el.getBoundingClientRect();
      if (r.width || r.height) return { el, x: (r.left - o.left + num(a.rx) * r.width) / z, y: (r.top - o.top + num(a.ry) * r.height) / z };
    }
    return { el: null, x: num(a.x), y: num(a.y) };
  }
  // The open pin is never tucked away: an overlay captured in the export can't be closed, so its
  // list item has to be able to bring a pin behind it out.
  function pinCss(p, id) {
    const z = zoom(), o = pinHost.getBoundingClientRect();
    return `left:${p.x}px;top:${p.y}px;${id === S.open ? '' : clip(p.el, o.left + p.x * z, o.top + p.y * z, 30 * z, [pinHost, floatHost])}`;
  }
  function popPos(p) {
    const W = 300, z = zoom(), o = pinHost.getBoundingClientRect();
    const minX = -o.left / z + 12, maxX = (document.documentElement.clientWidth - o.left) / z - 12;
    let left = p.x + 40;
    if (left + W > maxX) left = Math.max(minX, p.x - W - 12);
    return { left, top: Math.max(-o.top / z + 12, p.y - 24) };
  }
  const vis = () => DATA.comments.filter((c) => S.showResolved || !c.resolved);
  const thread = (c) => [c, ...(c.replies || [])].map((m) => `<div class="msg"><div class="who"><span class="av">${esc(initials(m.author))}</span>
    <span class="name">${esc(m.author)}</span><span class="time">${fmt(m.createdAt)}</span></div><div class="body">${esc(m.text)}</div></div>`).join('');

  function renderPins() {
    if (S.open) pinHost.setAttribute('data-pp-open-id', S.open);
    else pinHost.removeAttribute('data-pp-open-id');
    const pins = S.hidden ? [] : vis().map((c) => {
      const p = pos(c);
      return `<button class="pin${c.resolved ? ' resolved' : ''}${S.open === c.id ? ' active' : ''}" data-id="${esc(c.id)}" style="${pinCss(p, c.id)}" aria-label="Comment ${Number(c.n)}">${Number(c.n)}</button>`;
    });
    const c = !S.hidden && DATA.comments.find((x) => x.id === S.open);
    if (c) {
      const pp = popPos(pos(c));
      pins.push(`<div class="pop" role="dialog" aria-label="Comment ${Number(c.n)}" style="left:${pp.left}px;top:${pp.top}px">
        <div class="head"><span class="t">#${Number(c.n)}${c.resolved ? ' · Resolved' : ''}</span><span class="icons">
        <button class="ib" data-act="close" aria-label="Close">${X}</button></span></div>${thread(c)}</div>`);
    }
    pinsEl.innerHTML = pins.join('');
  }
  // popPos guesses before the popover exists; once rendered, keep it on screen and clear of the pill.
  function fitPop() {
    const pop = pinsEl.querySelector('.pop');
    if (!pop) return;
    const z = zoom(), o = pinHost.getBoundingClientRect(), top = parseFloat(pop.style.top) || 0, left = parseFloat(pop.style.left) || 0;
    let minTop = -o.top / z + 12;
    const btn = floatEl.querySelector('.open-btn');
    const b = btn && btn.getBoundingClientRect();
    if (b && b.width && (b.left - o.left) / z < left + pop.offsetWidth && (b.right - o.left) / z > left) minTop = Math.max(minTop, (b.bottom - o.top) / z + 8);
    pop.style.maxHeight = Math.max(120, (innerHeight - o.top) / z - 12 - minTop) + 'px';
    const fit = Math.max(minTop, Math.min(top, (innerHeight - o.top) / z - pop.offsetHeight - 12));
    if (fit !== top) pop.style.top = fit + 'px';
  }
  function reposition() {
    const moves = [];
    for (const b of pinsEl.querySelectorAll('.pin')) {
      const c = DATA.comments.find((x) => x.id === b.dataset.id);
      if (!c) continue;
      moves.push([b, pinCss(pos(c), c.id)]);
    }
    for (const [b, css] of moves) b.style.cssText = css;
    const pop = pinsEl.querySelector('.pop'), c = DATA.comments.find((x) => x.id === S.open);
    if (pop && c) { const pp = popPos(pos(c)); pop.style.left = pp.left + 'px'; pop.style.top = pp.top + 'px'; fitPop(); }
  }
  function renderPanel() {
    if (!S.panel) {
      floatEl.innerHTML = `<button class="open-btn" data-act="panel">${CHAT}${DATA.comments.length} comment${DATA.comments.length === 1 ? '' : 's'}</button>`;
      return;
    }
    const items = vis();
    const open = DATA.comments.filter((x) => !x.resolved).length;
    const revPrefix = Number(DATA.revision) > 1 ? `Rev ${Number(DATA.revision)} · ` : '';
    const srcHtml = isHttpUrl(DATA.url)
      ? `<a class="src" href="${esc(DATA.url)}" target="_blank" rel="noopener noreferrer">${esc(DATA.title || DATA.url)}</a>`
      : `<span>${esc(DATA.title || DATA.url || '')}</span>`;
    const fileFoot = location.protocol === 'file:'
      ? '<div class="foot">Have PagePin? Enable “Allow access to file URLs” or click the toolbar icon to reply.</div>'
      : '';
    const vpW = (DATA.viewport && Number.isFinite(Number(DATA.viewport.w))) ? Number(DATA.viewport.w) : innerWidth;
    floatEl.innerHTML = `<aside class="panel" aria-label="Comments"><header>
      <div class="row"><h2>Comments <span class="badge">${open} open · ${DATA.comments.length - open} resolved</span></h2>
      <button class="ib" data-act="panel" aria-label="Collapse panel" title="Collapse">${X}</button></div>
      <div class="sub">${srcHtml}</div>
      <div class="sub">${revPrefix}Captured ${fmt(DATA.capturedAt)} at ${vpW}px wide</div>
      ${DATA.dropped ? `<div class="sub warn" title="Images or styles that couldn't be downloaded appear blank">${Number(DATA.dropped)} asset${DATA.dropped === 1 ? '' : 's'} couldn't be saved</div>` : ''}
      <div class="tools"><label><input type="checkbox" data-act="resolved" ${S.showResolved ? 'checked' : ''}> Show resolved</label>
      <label><input type="checkbox" data-act="hide" ${S.hidden ? 'checked' : ''}> Hide pins</label></div></header>
      <div class="list">${items.length ? items.map((c) => `<div class="item${c.resolved ? ' resolved' : ''}${S.open === c.id ? ' active' : ''}" tabindex="0" data-act="focus" data-id="${esc(c.id)}">
        <span class="num">${Number(c.n)}</span><div style="min-width:0"><div class="body">${esc(c.text)}</div>
        <div class="meta">${esc(c.author)} · ${fmt(c.createdAt)}${c.resolved ? ' · Resolved' : ''}</div>
        ${(c.replies || []).map((r) => `<div class="reply"><div class="meta"><b>${esc(r.author)}</b></div><div class="body">${esc(r.text)}</div></div>`).join('')}</div></div>`).join('')
        : '<div class="empty">No comments to show.</div>'}</div>${fileFoot}</aside>`;
  }
  function render() { renderPins(); renderPanel(); fitPop(); }

  function focus(id) {
    const c = DATA.comments.find((x) => x.id === id);
    if (!c) return;
    S.open = id; S.hidden = false;
    render();
    const b = pinsEl.querySelector('.pin.active');
    // The pin can't scroll an inner scroll box; its anchor can.
    const el = pos(c).el;
    if (el) reveal(el, num(c.anchor.rx), num(c.anchor.ry), zoom());
    else if (b) b.scrollIntoView({ block: 'center', inline: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    const item = floatEl.querySelector(`.item[data-id="${CSS_ESC(id)}"]`);
    if (item) item.focus({ preventScroll: true });
  }
  const CSS_ESC = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s);

  pinRoot.addEventListener('click', (e) => {
    const pin = e.target.closest('.pin');
    if (pin) { S.open = S.open === pin.dataset.id ? null : pin.dataset.id; render(); return; }
    if (e.target.closest('[data-act="close"]')) { S.open = null; render(); }
  });
  floatRoot.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    if (t.dataset.act === 'panel') { S.panel = !S.panel; renderPanel(); }
    else if (t.dataset.act === 'focus') focus(t.dataset.id);
  });
  floatRoot.addEventListener('change', (e) => {
    const a = e.target.dataset.act;
    if (a === 'resolved') S.showResolved = e.target.checked;
    if (a === 'hide') S.hidden = e.target.checked;
    render();
  });
  floatRoot.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset.act === 'focus') focus(e.target.dataset.id); });
  document.addEventListener('keydown', (e) => {
    if (paused) return;
    if (e.target !== document.body && e.target !== document.documentElement && !floatHost.contains(e.target) && !pinHost.contains(e.target)) return;
    const list = vis();
    if (e.key === 'Escape') { S.open = null; render(); }
    if ((e.key === 'j' || e.key === 'k') && list.length) {
      const i = list.findIndex((c) => c.id === S.open);
      const next = e.key === 'j' ? list[(i + 1) % list.length] : list[(i - 1 + list.length) % list.length];
      focus(next.id);
    }
  });
  let raf = 0;
  const sched = () => { if (paused) return; if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (!paused) reposition(); }); };
  addEventListener('resize', sched);
  document.addEventListener('scroll', sched, true);
  addEventListener('load', sched);
  if (document.fonts) document.fonts.ready.then(sched);
  document.addEventListener('pagepin:ext-attach', () => {
    if (paused) return;
    paused = true;
    for (const h of [pinHost, floatHost]) {
      if (h.hidePopover) { try { h.hidePopover(); } catch {} }
      h.remove();
    }
    restoreScroll();
  });
  document.addEventListener('pagepin:ext-detach', () => {
    if (!paused) return;
    paused = false;
    document.documentElement.append(pinHost, floatHost);
    for (const h of [pinHost, floatHost]) if (h.showPopover) { h.setAttribute('popover', 'manual'); try { h.showPopover(); } catch {} }
    unlockScroll();
    render();
  });
  render();
};
