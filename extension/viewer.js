// Read-only viewer embedded in every export. It is serialized with Function.prototype.toString,
// so it must be fully self-contained: no closures, no extension APIs.
globalThis.__pagepinViewer = function pagepinViewer(CSS) {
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
      if (r.width || r.height) return { x: (r.left - o.left + num(a.rx) * r.width) / z, y: (r.top - o.top + num(a.ry) * r.height) / z };
    }
    return { x: num(a.x), y: num(a.y) };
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
      return `<button class="pin${c.resolved ? ' resolved' : ''}${S.open === c.id ? ' active' : ''}" data-id="${esc(c.id)}" style="left:${p.x}px;top:${p.y}px" aria-label="Comment ${Number(c.n)}">${Number(c.n)}</button>`;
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
    for (const b of pinsEl.querySelectorAll('.pin')) {
      const c = DATA.comments.find((x) => x.id === b.dataset.id);
      if (!c) continue;
      const p = pos(c);
      b.style.left = p.x + 'px'; b.style.top = p.y + 'px';
    }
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
    if (b) b.scrollIntoView({ block: 'center', inline: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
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
