// PagePin content script: comment UI on the live page + self-contained HTML exporter.
(() => {
  if (window.__pagepinLoaded) return;
  window.__pagepinLoaded = true;

  const STORE_KEY = 'pagepin:' + location.origin + location.pathname + location.search;
  const AUTHOR_KEY = 'pagepin:author';
  const HOST_ID = 'pagepin-root';

  // ---------- shared visual language (used live AND in the exported viewer) ----------
  const UI_CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.pp { --accent:#5b4bff; --accent-ink:#fff; --ink:#1b1b1f; --muted:#6b6b76; --line:#e4e4ea;
  --surface:#fff; --surface-2:#f6f6f9; --resolved:#9a9aa6; --shadow:0 8px 28px rgba(15,15,30,.18),0 1px 3px rgba(15,15,30,.12);
  font: 13px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--ink); }
@media (prefers-color-scheme: dark) {
  .pp { --ink:#ececf1; --muted:#a2a2ad; --line:#34343d; --surface:#1d1d22; --surface-2:#26262d; --resolved:#6f6f7a; }
}
.pins { position:absolute; top:0; left:0; width:0; height:0; }
.pin { position:absolute; width:30px; height:30px; margin:-30px 0 0 0; padding:0; border:2px solid #fff;
  border-radius:50% 50% 50% 4px; background:var(--accent); color:var(--accent-ink); cursor:pointer;
  font:600 12px/26px ui-sans-serif, system-ui, sans-serif; text-align:center; box-shadow:0 2px 8px rgba(0,0,0,.3);
  transition: transform .12s ease; pointer-events:auto; }
.pin:hover, .pin.active { transform: scale(1.12); transform-origin: 0 100%; }
.pin:focus-visible { outline:3px solid #ffbf00; outline-offset:2px; }
.pin.resolved { background:var(--resolved); }
.pin.draft { background:#fff; color:var(--accent); border-color:var(--accent); }
.capture { position:fixed; inset:0; cursor:crosshair; pointer-events:auto; background:rgba(91,75,255,.04); }
.bar { position:fixed; left:50%; bottom:20px; transform:translateX(-50%); display:flex; align-items:center; gap:2px;
  padding:5px; background:#18181c; color:#fff; border-radius:12px; box-shadow:var(--shadow); pointer-events:auto; z-index:3; }
.bar button { all:unset; display:inline-flex; align-items:center; gap:6px; height:32px; padding:0 11px; border-radius:8px;
  cursor:pointer; color:#e8e8ee; font:500 13px/1 ui-sans-serif, system-ui, sans-serif; white-space:nowrap; }
.bar button:hover { background:#2c2c33; }
.bar button:focus-visible { outline:2px solid #ffbf00; }
.bar button[aria-pressed="true"] { background:var(--accent); color:#fff; }
.bar button.primary { background:#fff; color:#18181c; }
.bar button.primary:hover { background:#e9e9f0; }
.bar .sep { width:1px; height:20px; background:#3a3a42; margin:0 4px; }
.bar .count { min-width:18px; height:18px; padding:0 5px; border-radius:9px; background:#3a3a42; font-size:11px; line-height:18px; text-align:center; }
.bar svg { width:16px; height:16px; }
.kbd { opacity:.55; font-size:11px; }
.pop { position:absolute; width:300px; background:var(--surface); border:1px solid var(--line); border-radius:12px;
  box-shadow:var(--shadow); pointer-events:auto; z-index:2; overflow:hidden; }
.msg { padding:12px 14px; border-bottom:1px solid var(--line); }
.msg:last-of-type { border-bottom:0; }
.who { display:flex; align-items:center; gap:8px; margin-bottom:4px; }
.av { width:22px; height:22px; border-radius:50%; background:var(--accent); color:#fff; font:600 10px/22px ui-sans-serif,system-ui,sans-serif; text-align:center; flex:none; }
.name { font-weight:600; }
.time { color:var(--muted); font-size:12px; }
.body { white-space:pre-wrap; word-wrap:break-word; }
.head { display:flex; align-items:center; justify-content:space-between; padding:8px 8px 8px 14px; background:var(--surface-2); border-bottom:1px solid var(--line); }
.head .t { font-weight:600; font-size:12px; color:var(--muted); }
.icons { display:flex; gap:2px; }
.ib { all:unset; width:28px; height:28px; display:inline-flex; align-items:center; justify-content:center; border-radius:6px; cursor:pointer; color:var(--muted); }
.ib:hover { background:var(--line); color:var(--ink); }
.ib:focus-visible { outline:2px solid var(--accent); }
.ib.on { color:var(--accent); }
.ib svg { width:16px; height:16px; }
.compose { padding:10px; display:flex; flex-direction:column; gap:8px; }
.compose textarea { all:unset; display:block; width:100%; min-height:60px; max-height:200px; padding:8px 10px; border:1px solid var(--line);
  border-radius:8px; background:var(--surface); color:var(--ink); font:13px/1.45 ui-sans-serif, system-ui, sans-serif; white-space:pre-wrap; overflow:auto; }
.compose textarea:focus { border-color:var(--accent); box-shadow:0 0 0 3px rgba(91,75,255,.2); }
.row { display:flex; justify-content:space-between; align-items:center; gap:8px; }
.hint { color:var(--muted); font-size:11px; }
.btn { all:unset; padding:6px 12px; border-radius:7px; background:var(--accent); color:#fff; font-weight:600; cursor:pointer; font-size:12px; }
.btn:disabled { opacity:.4; cursor:default; }
.btn.ghost { background:transparent; color:var(--muted); }
.btn:focus-visible { outline:2px solid #ffbf00; }
.panel { position:fixed; top:16px; right:16px; bottom:76px; width:320px; display:flex; flex-direction:column; background:var(--surface);
  border:1px solid var(--line); border-radius:14px; box-shadow:var(--shadow); pointer-events:auto; z-index:3; overflow:hidden; }
.panel header { padding:14px 14px 10px; border-bottom:1px solid var(--line); }
.panel h2 { margin:0 0 2px; font-size:14px; }
.panel .sub { color:var(--muted); font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.panel .tools { display:flex; align-items:center; justify-content:space-between; margin-top:10px; gap:8px; }
.panel label { display:flex; align-items:center; gap:6px; white-space:nowrap; color:var(--muted); font-size:12px; cursor:pointer; }
.panel input[type=text] { all:unset; width:90px; padding:4px 8px; border:1px solid var(--line); border-radius:6px; font-size:12px; color:var(--ink); }
.panel input[type=text]:focus { border-color:var(--accent); }
.list { overflow:auto; flex:1; }
.item { display:flex; gap:10px; padding:12px 14px; border-bottom:1px solid var(--line); cursor:pointer; }
.item:hover, .item.active { background:var(--surface-2); }
.item:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
.item .num { width:22px; height:22px; flex:none; border-radius:50% 50% 50% 3px; background:var(--accent); color:#fff; font:600 11px/22px ui-sans-serif,system-ui,sans-serif; text-align:center; }
.item.resolved .num { background:var(--resolved); }
.item.resolved .body { color:var(--muted); }
.item .meta { color:var(--muted); font-size:12px; margin-top:2px; }
.empty { padding:28px 18px; color:var(--muted); text-align:center; }
.toast { position:fixed; left:50%; bottom:76px; transform:translateX(-50%); background:#18181c; color:#fff; padding:8px 14px; border-radius:8px; font-size:12px; pointer-events:none; z-index:4; box-shadow:var(--shadow); }
@media (prefers-reduced-motion: reduce) { .pin { transition:none; } }
`;

  const ICON = {
    comment: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M4 20V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8z"/></svg>',
    list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
  };

  // ---------- state ----------
  const state = {
    on: false, mode: false, panel: false, showResolved: true,
    comments: [], author: 'Me', openId: null, draft: null,
  };

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const initials = (n) => (n || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const ago = (t) => {
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    return new Date(t).toLocaleDateString();
  };
  const uid = () => Math.random().toString(36).slice(2, 10);

  // ---------- persistence ----------
  async function load() {
    const got = await chrome.storage.local.get([STORE_KEY, AUTHOR_KEY]);
    state.comments = got[STORE_KEY] || [];
    state.author = got[AUTHOR_KEY] || 'Me';
  }
  const save = () => chrome.storage.local.set({ [STORE_KEY]: state.comments });

  // ---------- anchoring ----------
  function cssPath(el) {
    if (!(el instanceof Element)) return null;
    const parts = [];
    while (el && el.nodeType === 1 && el !== document.documentElement) {
      if (el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) {
        parts.unshift('#' + CSS.escape(el.id));
        break;
      }
      let i = 1, sib = el;
      while ((sib = sib.previousElementSibling)) if (sib.localName === el.localName) i++;
      parts.unshift(CSS.escape(el.localName) + ':nth-of-type(' + i + ')');
      el = el.parentElement;
    }
    if (!parts.length || !parts[0].startsWith('#')) parts.unshift('html');
    return parts.join(' > ');
  }

  function elementAt(cx, cy) {
    const host = document.getElementById(HOST_ID);
    const prev = host && host.style.display;
    if (host) host.style.display = 'none';
    let el = document.elementFromPoint(cx, cy);
    if (host) host.style.display = prev;
    if (!el || el === document.documentElement) el = document.body;
    return el;
  }

  function makeAnchor(cx, cy) {
    const el = elementAt(cx, cy);
    const r = el.getBoundingClientRect();
    return {
      selector: cssPath(el),
      rx: r.width ? (cx - r.left) / r.width : 0,
      ry: r.height ? (cy - r.top) / r.height : 0,
      x: cx + scrollX, y: cy + scrollY,
    };
  }

  function resolveAnchorEl(a) {
    try { return a.selector ? document.querySelector(a.selector) : null; } catch { return null; }
  }

  function pinPos(a) {
    const el = resolveAnchorEl(a);
    if (el) {
      const r = el.getBoundingClientRect();
      if (r.width || r.height) return { x: r.left + scrollX + a.rx * r.width, y: r.top + scrollY + a.ry * r.height };
    }
    return { x: a.x, y: a.y };
  }

  // ---------- DOM ----------
  let host, root, ui;
  function mount() {
    host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('style', 'position:absolute!important;top:0!important;left:0!important;width:0!important;height:0!important;z-index:2147483647!important;pointer-events:none!important;display:block!important;');
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${UI_CSS}</style><div class="pp"><div class="layer"></div><div class="pins"></div><div class="float"></div></div>`;
    ui = {
      layer: root.querySelector('.layer'),
      pins: root.querySelector('.pins'),
      float: root.querySelector('.float'),
    };
    document.documentElement.appendChild(host);
    root.addEventListener('click', onClick);
    root.addEventListener('keydown', onRootKey);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onChange);
  }

  function render() {
    if (!state.on) return;
    renderLayer();
    renderPins();
    renderFloat();
  }

  function renderLayer() {
    ui.layer.innerHTML = state.mode ? '<div class="capture" data-act="capture" title="Click anywhere to comment"></div>' : '';
  }

  const visible = () => state.comments.filter((c) => state.showResolved || !c.resolved || c.id === state.openId);

  function renderPins() {
    const html = visible().map((c) => {
      const p = pinPos(c.anchor);
      return `<button class="pin${c.resolved ? ' resolved' : ''}${state.openId === c.id ? ' active' : ''}" data-act="open" data-id="${c.id}"
        style="left:${p.x}px;top:${p.y}px" aria-label="Comment ${c.n}: ${esc(c.text.slice(0, 60))}">${c.n}</button>`;
    });
    if (state.draft) {
      const p = pinPos(state.draft.anchor);
      html.push(`<div class="pin draft" style="left:${p.x}px;top:${p.y}px">+</div>`);
    }
    ui.pins.innerHTML = html.join('');
    renderPop();
  }

  function popPos(p) {
    const W = 300, vw = document.documentElement.clientWidth;
    let left = p.x + 40;
    if (left + W > scrollX + vw - 12) left = Math.max(scrollX + 12, p.x - W - 12);
    return { left, top: Math.max(scrollY + 12, p.y - 24) };
  }

  function renderPop() {
    ui.pins.querySelector('.pop')?.remove();
    let html = '';
    if (state.draft) {
      const pos = popPos(pinPos(state.draft.anchor));
      html = `<div class="pop" style="left:${pos.left}px;top:${pos.top}px" role="dialog" aria-label="New comment">
        <div class="compose"><textarea data-field="draft" placeholder="Add a comment…" aria-label="Comment text"></textarea>
        <div class="row"><span class="hint">⌘/Ctrl+Enter to post · Esc to cancel</span>
        <span><button class="btn ghost" data-act="cancel-draft">Cancel</button> <button class="btn" data-act="post" disabled>Post</button></span></div></div></div>`;
    } else if (state.openId) {
      const c = state.comments.find((x) => x.id === state.openId);
      if (!c) return;
      const pos = popPos(pinPos(c.anchor));
      const msgs = [c, ...(c.replies || [])].map((m) => `<div class="msg"><div class="who"><span class="av">${esc(initials(m.author))}</span>
        <span class="name">${esc(m.author)}</span><span class="time">${ago(m.createdAt)}</span></div><div class="body">${esc(m.text)}</div></div>`).join('');
      html = `<div class="pop" style="left:${pos.left}px;top:${pos.top}px" role="dialog" aria-label="Comment ${c.n}">
        <div class="head"><span class="t">#${c.n}${c.resolved ? ' · Resolved' : ''}</span><span class="icons">
        <button class="ib${c.resolved ? ' on' : ''}" data-act="resolve" title="${c.resolved ? 'Reopen' : 'Resolve'}" aria-label="${c.resolved ? 'Reopen' : 'Resolve'}">${ICON.check}</button>
        <button class="ib" data-act="delete" title="Delete thread" aria-label="Delete thread">${ICON.trash}</button>
        <button class="ib" data-act="close" title="Close" aria-label="Close">${ICON.x}</button></span></div>
        ${msgs}
        <div class="compose"><textarea data-field="reply" placeholder="Reply…" aria-label="Reply"></textarea>
        <div class="row"><span class="hint">⌘/Ctrl+Enter to reply</span><button class="btn" data-act="reply" disabled>Reply</button></div></div></div>`;
    }
    if (html) {
      ui.pins.insertAdjacentHTML('beforeend', html);
      const ta = ui.pins.querySelector('.pop textarea');
      if (ta && state.draft) ta.focus({ preventScroll: true });
    }
  }

  function renderFloat() {
    const open = state.comments.filter((c) => !c.resolved).length;
    const bar = `<div class="bar" role="toolbar" aria-label="PagePin">
      <button data-act="mode" aria-pressed="${state.mode}" title="Comment mode (C)">${ICON.comment}Comment <span class="kbd">C</span></button>
      <button data-act="panel" aria-pressed="${state.panel}" title="All comments">${ICON.list}<span class="count">${open}</span></button>
      <span class="sep"></span>
      <button class="primary" data-act="export" title="Download a self-contained HTML snapshot with comments">${ICON.download}Done · Export HTML</button>
      <button data-act="quit" title="Close PagePin (comments are kept)" aria-label="Close PagePin">${ICON.x}</button></div>`;
    let panel = '';
    if (state.panel) {
      const items = state.comments.filter((c) => state.showResolved || !c.resolved);
      panel = `<aside class="panel" aria-label="Comments"><header><h2>Comments</h2><div class="sub">${esc(location.host + location.pathname)}</div>
        <div class="tools"><label><input type="checkbox" data-field="show-resolved" ${state.showResolved ? 'checked' : ''}> Show resolved</label>
        <label>Name <input type="text" data-field="author" value="${esc(state.author)}" aria-label="Your name"></label></div></header>
        <div class="list">${items.length ? items.map((c) => `<div class="item${c.resolved ? ' resolved' : ''}${state.openId === c.id ? ' active' : ''}" tabindex="0" data-act="focus" data-id="${c.id}">
          <span class="num">${c.n}</span><div><div class="body">${esc(c.text)}</div>
          <div class="meta">${esc(c.author)} · ${ago(c.createdAt)}${(c.replies || []).length ? ' · ' + c.replies.length + ' repl' + (c.replies.length > 1 ? 'ies' : 'y') : ''}</div></div></div>`).join('')
          : '<div class="empty">No comments yet.<br>Press <b>C</b>, then click anywhere on the page.</div>'}</div></aside>`;
    }
    const keepToast = ui.float.querySelector('.toast');
    ui.float.innerHTML = bar + panel;
    if (keepToast) ui.float.appendChild(keepToast);
  }

  function toast(msg, ms = 2400) {
    ui.float.querySelector('.toast')?.remove();
    const t = document.createElement('div');
    t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    ui.float.appendChild(t);
    if (ms) setTimeout(() => t.remove(), ms);
    return t;
  }

  // ---------- actions ----------
  function setMode(v) { state.mode = v; if (v) state.openId = null; render(); }

  function post() {
    const ta = root.querySelector('textarea[data-field="draft"]');
    const text = ta && ta.value.trim();
    if (!text || !state.draft) return;
    const n = state.comments.reduce((m, c) => Math.max(m, c.n), 0) + 1;
    const c = { id: uid(), n, text, author: state.author, createdAt: Date.now(), resolved: false, replies: [], anchor: state.draft.anchor };
    state.comments.push(c);
    state.draft = null;
    state.openId = null;
    save(); render();
  }

  function reply() {
    const ta = root.querySelector('textarea[data-field="reply"]');
    const text = ta && ta.value.trim();
    const c = state.comments.find((x) => x.id === state.openId);
    if (!text || !c) return;
    c.replies = c.replies || [];
    c.replies.push({ text, author: state.author, createdAt: Date.now() });
    save(); render();
  }

  function onClick(e) {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act, id = t.dataset.id;
    e.stopPropagation();
    switch (act) {
      case 'capture':
        e.preventDefault();
        state.draft = { anchor: makeAnchor(e.clientX, e.clientY) };
        state.openId = null;
        render();
        break;
      case 'post': post(); break;
      case 'cancel-draft': state.draft = null; render(); break;
      case 'open': state.draft = null; state.openId = state.openId === id ? null : id; render(); break;
      case 'focus': {
        state.draft = null; state.openId = id;
        const c = state.comments.find((x) => x.id === id);
        const p = pinPos(c.anchor);
        window.scrollTo({ top: Math.max(0, p.y - innerHeight / 3), left: Math.max(0, p.x - innerWidth / 2), behavior: 'smooth' });
        render();
        break;
      }
      case 'close': state.openId = null; render(); break;
      case 'resolve': {
        const c = state.comments.find((x) => x.id === state.openId);
        if (c) { c.resolved = !c.resolved; save(); render(); }
        break;
      }
      case 'delete': {
        const c = state.comments.find((x) => x.id === state.openId);
        if (c && confirm(`Delete comment #${c.n} and its replies?`)) {
          state.comments = state.comments.filter((x) => x.id !== c.id);
          state.openId = null; save(); render();
        }
        break;
      }
      case 'reply': reply(); break;
      case 'mode': setMode(!state.mode); break;
      case 'panel': state.panel = !state.panel; render(); break;
      case 'export': exportHtml(); break;
      case 'quit': toggle(); break;
    }
  }

  function onInput(e) {
    const f = e.target.dataset && e.target.dataset.field;
    if (f === 'draft') root.querySelector('[data-act="post"]').disabled = !e.target.value.trim();
    if (f === 'reply') root.querySelector('[data-act="reply"]').disabled = !e.target.value.trim();
  }

  function onChange(e) {
    const f = e.target.dataset && e.target.dataset.field;
    if (f === 'show-resolved') { state.showResolved = e.target.checked; render(); }
    if (f === 'author') {
      state.author = e.target.value.trim() || 'Me';
      chrome.storage.local.set({ [AUTHOR_KEY]: state.author });
    }
  }

  function onRootKey(e) {
    e.stopPropagation(); // don't let the page's shortcuts fire while typing in our UI
    const f = e.target.dataset && e.target.dataset.field;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (f === 'draft') post();
      if (f === 'reply') reply();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      state.draft = null; state.openId = null; render();
    } else if (e.key === 'Enter' && e.target.dataset.act === 'focus') {
      e.target.click();
    }
  }

  function onDocKey(e) {
    if (!state.on) return;
    const t = e.composedPath()[0];
    const typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    if (typing) return;
    if ((e.key === 'c' || e.key === 'C') && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault(); e.stopPropagation(); setMode(!state.mode);
    } else if (e.key === 'Escape' && (state.mode || state.draft || state.openId)) {
      state.draft = null; state.openId = null; state.mode = false; render();
    }
  }

  // Keep pins glued to their anchors as the page reflows.
  let raf = 0;
  const schedule = () => { if (state.on && !raf) raf = requestAnimationFrame(() => { raf = 0; renderPinsOnly(); }); };
  function renderPinsOnly() {
    // Re-position without destroying the open textarea (which would lose what's typed).
    for (const b of ui.pins.querySelectorAll('.pin[data-id]')) {
      const c = state.comments.find((x) => x.id === b.dataset.id);
      if (!c) continue;
      const p = pinPos(c.anchor);
      b.style.left = p.x + 'px'; b.style.top = p.y + 'px';
    }
    const cur = state.draft ? state.draft.anchor : state.openId && state.comments.find((x) => x.id === state.openId)?.anchor;
    const pop = ui.pins.querySelector('.pop');
    if (cur && pop) {
      const pos = popPos(pinPos(cur));
      pop.style.left = pos.left + 'px'; pop.style.top = pos.top + 'px';
      const d = ui.pins.querySelector('.pin.draft');
      if (d) { const p = pinPos(cur); d.style.left = p.x + 'px'; d.style.top = p.y + 'px'; }
    }
  }
  const ro = new ResizeObserver(schedule);
  let tick = 0;

  async function toggle() {
    if (state.on) {
      state.on = false; state.mode = false; state.draft = null; state.openId = null;
      host.remove();
      ro.disconnect(); clearInterval(tick);
      removeEventListener('resize', schedule);
      document.removeEventListener('keydown', onDocKey, true);
      return;
    }
    await load();
    if (!host) mount(); else document.documentElement.appendChild(host);
    state.on = true;
    ro.observe(document.documentElement);
    if (document.body) ro.observe(document.body);
    tick = setInterval(schedule, 1000);
    addEventListener('resize', schedule);
    document.addEventListener('keydown', onDocKey, true);
    state.mode = state.comments.length === 0; // first visit: start ready to drop a pin
    render();
    if (state.mode) toast('Click anywhere to leave a comment · C toggles comment mode');
  }
  window.__pagepinToggle = toggle;

  // =====================================================================
  //  EXPORT — self-contained HTML snapshot with comments baked in
  // =====================================================================
  const assetCache = new Map();
  function fetchAsset(url, asText = false) {
    const key = (asText ? 'T|' : 'B|') + url;
    if (!assetCache.has(key)) {
      assetCache.set(key, new Promise((resolve) => {
        if (!/^(https?|file):/.test(url)) return resolve(null);
        chrome.runtime.sendMessage({ type: 'pagepin:fetch', url, asText }, (res) => {
          if (chrome.runtime.lastError || !res || res.error) return resolve(null);
          resolve(asText ? res.text : res.dataUrl);
        });
      }));
    }
    return assetCache.get(key);
  }

  const abs = (u, base) => { try { return new URL(u, base).href; } catch { return null; } };

  // Rewrite every url(...) in a CSS string to a data: URL. @import is handled before this.
  async function inlineCssUrls(css, base) {
    const re = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
    const urls = new Set();
    let m;
    while ((m = re.exec(css))) if (!/^(data:|#)/.test(m[2].trim())) urls.add(m[2].trim());
    const map = new Map();
    await Promise.all([...urls].map(async (u) => {
      const a = abs(u, base);
      const d = a && await fetchAsset(a);
      if (d) map.set(u, d);
    }));
    return css.replace(re, (all, q, u) => {
      const d = map.get(u.trim());
      return d ? `url("${d}")` : (abs(u.trim(), base) ? `url("${abs(u.trim(), base)}")` : all);
    });
  }

  // Serialize a CSSStyleSheet via CSSOM (captures CSS-in-JS insertRule styles that have no text).
  async function sheetText(sheet, depth = 0) {
    const base = sheet.href || document.baseURI;
    let rules;
    try { rules = sheet.cssRules; } catch { rules = null; }
    if (!rules) {
      // Cross-origin sheet: fetch its source text instead.
      if (!sheet.href) return '';
      const txt = await fetchAsset(sheet.href, true);
      if (!txt) return '';
      return inlineCssUrls(await resolveImportsInText(txt, sheet.href, depth), sheet.href);
    }
    const out = [];
    for (const r of rules) {
      if (r instanceof CSSImportRule) {
        if (depth > 4) continue;
        let inner = '';
        if (r.styleSheet) inner = await sheetText(r.styleSheet, depth + 1);
        const media = r.media && r.media.mediaText;
        out.push(media && media !== 'all' ? `@media ${media}{${inner}}` : inner);
      } else {
        out.push(r.cssText);
      }
    }
    return inlineCssUrls(out.join('\n'), base);
  }

  async function resolveImportsInText(txt, base, depth) {
    const re = /@import\s+(?:url\()?\s*['"]?([^'")\s;]+)['"]?\s*\)?([^;]*);/g;
    const parts = [];
    let last = 0, m;
    while ((m = re.exec(txt))) {
      parts.push(txt.slice(last, m.index));
      const href = abs(m[1], base);
      let inner = href && depth < 4 ? await fetchAsset(href, true) : null;
      if (inner) inner = await inlineCssUrls(await resolveImportsInText(inner, href, depth + 1), href);
      const media = m[2].trim();
      parts.push(inner ? (media ? `@media ${media}{${inner}}` : inner) : '');
      last = re.lastIndex;
    }
    parts.push(txt.slice(last));
    return parts.join('');
  }

  async function exportHtml() {
    const t = toast('Building snapshot…', 0);
    try {
      const html = await buildSnapshot();
      const name = `pagepin-${(location.hostname || 'page').replace(/[^a-z0-9.-]/gi, '_')}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.html`;
      const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
      const a = document.createElement('a');
      a.href = url; a.download = name; a.style.display = 'none';
      document.documentElement.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      t.remove();
      toast(`Exported ${state.comments.length} comment${state.comments.length === 1 ? '' : 's'} · ${(html.length / 1024 / 1024).toFixed(1)} MB`);
    } catch (e) {
      console.error('PagePin export failed', e);
      t.remove();
      toast('Export failed: ' + (e && e.message || e), 5000);
    }
  }
  window.__pagepinBuildSnapshot = () => buildSnapshot(); // for tests

  async function buildSnapshot() {
    const doc = document;
    const marks = [];
    const mark = (el, k, v) => { el.setAttribute(k, v); marks.push([el, k]); };

    // 1. Tag originals so we can find their twins in the clone.
    state.comments.forEach((c) => { const el = resolveAnchorEl(c.anchor); if (el) mark(el, 'data-pp-anchor', (el.getAttribute('data-pp-anchor') ? el.getAttribute('data-pp-anchor') + ' ' : '') + c.id); });
    const sheets = [...doc.styleSheets];
    sheets.forEach((s, i) => { if (s.ownerNode && s.ownerNode.nodeType === 1) mark(s.ownerNode, 'data-pp-sheet', i); });
    const imgs = [...doc.images];
    imgs.forEach((img, i) => mark(img, 'data-pp-img', i));
    const canv = [...doc.querySelectorAll('canvas')];
    canv.forEach((c, i) => mark(c, 'data-pp-canvas', i));
    const fields = [...doc.querySelectorAll('input, textarea, select')];
    fields.forEach((f, i) => mark(f, 'data-pp-field', i));

    let clone;
    try { clone = doc.documentElement.cloneNode(true); }
    finally { marks.forEach(([el, k]) => el.removeAttribute(k)); }

    // 2. Strip our UI and anything executable / network-bound.
    clone.querySelector('#' + HOST_ID)?.remove();
    clone.querySelectorAll('script, noscript, link[rel~="preload"], link[rel~="modulepreload"], link[rel~="prefetch"], link[rel~="preconnect"], link[rel~="dns-prefetch"], link[rel~="manifest"], base, meta[http-equiv]').forEach((n) => n.remove());
    clone.querySelectorAll('meta[charset]').forEach((n) => n.remove());
    for (const el of clone.querySelectorAll('*')) {
      for (const at of [...el.attributes]) {
        if (/^on/i.test(at.name)) el.removeAttribute(at.name);
        else if ((at.name === 'href' || at.name === 'src' || at.name === 'action') && /^\s*javascript:/i.test(at.value)) el.removeAttribute(at.name);
      }
    }
    // Links stay clickable: absolutize them.
    clone.querySelectorAll('a[href]').forEach((a) => { const h = abs(a.getAttribute('href'), doc.baseURI); if (h && !h.startsWith(location.href.split('#')[0] + '#')) a.setAttribute('href', h); });
    clone.querySelectorAll('form[action]').forEach((f) => f.setAttribute('action', abs(f.getAttribute('action'), doc.baseURI) || ''));

    // 3. Form state.
    clone.querySelectorAll('[data-pp-field]').forEach((f) => {
      const o = fields[+f.getAttribute('data-pp-field')];
      f.removeAttribute('data-pp-field');
      if (!o) return;
      if (o.tagName === 'TEXTAREA') f.textContent = o.value;
      else if (o.tagName === 'SELECT') [...f.options].forEach((opt, i) => opt.toggleAttribute('selected', o.options[i] && o.options[i].selected));
      else if (o.type === 'checkbox' || o.type === 'radio') f.toggleAttribute('checked', o.checked);
      else if (o.type !== 'password' && o.type !== 'file') f.setAttribute('value', o.value);
    });

    // 4. Canvases → images.
    clone.querySelectorAll('[data-pp-canvas]').forEach((c) => {
      const o = canv[+c.getAttribute('data-pp-canvas')];
      try {
        const img = doc.createElement('img');
        img.src = o.toDataURL();
        for (const at of c.attributes) if (at.name !== 'data-pp-canvas') img.setAttribute(at.name, at.value);
        img.style.width = o.getBoundingClientRect().width + 'px';
        img.style.height = o.getBoundingClientRect().height + 'px';
        c.replaceWith(img);
      } catch { c.removeAttribute('data-pp-canvas'); }
    });

    // 5. Images → data URLs (what the browser actually displayed).
    const jobs = [];
    clone.querySelectorAll('[data-pp-img]').forEach((img) => {
      const o = imgs[+img.getAttribute('data-pp-img')];
      img.removeAttribute('data-pp-img');
      img.removeAttribute('srcset'); img.removeAttribute('sizes'); img.removeAttribute('loading');
      const src = o && (o.currentSrc || o.src);
      if (!src) return;
      if (src.startsWith('data:')) { img.setAttribute('src', src); return; }
      jobs.push(fetchAsset(src).then((d) => img.setAttribute('src', d || src)));
    });
    clone.querySelectorAll('picture source').forEach((s) => s.remove());
    clone.querySelectorAll('video').forEach((v) => {
      const poster = v.getAttribute('poster');
      v.removeAttribute('src'); v.querySelectorAll('source, track').forEach((s) => s.remove());
      v.removeAttribute('autoplay');
      if (poster) jobs.push(fetchAsset(abs(poster, doc.baseURI)).then((d) => d && v.setAttribute('poster', d)));
    });
    clone.querySelectorAll('audio, embed, object').forEach((n) => n.remove());
    clone.querySelectorAll('iframe').forEach((f) => {
      const ph = doc.createElement('div');
      const src = f.getAttribute('src') || '';
      ph.setAttribute('style', `${f.getAttribute('style') || ''};display:flex;align-items:center;justify-content:center;background:#f1f1f4;color:#777;font:12px system-ui;border:1px dashed #ccc;width:${f.getAttribute('width') ? f.getAttribute('width') + 'px' : '100%'};height:${f.getAttribute('height') ? f.getAttribute('height') + 'px' : '150px'}`);
      if (f.className) ph.className = f.className;
      ph.textContent = 'Embedded frame' + (src ? ': ' + src.slice(0, 80) : '');
      f.replaceWith(ph);
    });
    // SVG <image> hrefs
    clone.querySelectorAll('image').forEach((im) => {
      const h = im.getAttribute('href') || im.getAttribute('xlink:href');
      if (h && !h.startsWith('data:')) jobs.push(fetchAsset(abs(h, doc.baseURI)).then((d) => { if (d) { im.setAttribute('href', d); im.removeAttribute('xlink:href'); } }));
    });
    // Inline style="" with url()
    clone.querySelectorAll('[style*="url("]').forEach((el) => {
      jobs.push(inlineCssUrls(el.getAttribute('style'), doc.baseURI).then((s) => el.setAttribute('style', s)));
    });

    // 6. Stylesheets, in document order, replaced in place.
    const sheetJobs = sheets.map((s) => (s.disabled ? Promise.resolve('') : sheetText(s)));
    const adopted = (doc.adoptedStyleSheets || []).map((s) => sheetText(s));
    const [sheetCss, adoptedCss] = await Promise.all([Promise.all(sheetJobs), Promise.all(adopted), Promise.all(jobs)]);
    clone.querySelectorAll('[data-pp-sheet]').forEach((n) => {
      const i = +n.getAttribute('data-pp-sheet');
      const st = doc.createElement('style');
      const media = sheets[i].media && sheets[i].media.mediaText;
      if (media && media !== 'all') st.setAttribute('media', media);
      st.textContent = sheetCss[i] || '';
      n.replaceWith(st);
    });
    clone.querySelectorAll('link[rel~="stylesheet"]').forEach((n) => n.remove()); // disabled/alternate leftovers
    let head = clone.querySelector('head');
    if (!head) { head = doc.createElement('head'); clone.insertBefore(head, clone.firstChild); }
    if (adoptedCss.length) {
      const st = doc.createElement('style');
      st.textContent = adoptedCss.join('\n');
      head.appendChild(st);
    }
    // Favicon
    const icon = clone.querySelector('link[rel~="icon"]');
    if (icon) { const d = await fetchAsset(abs(icon.getAttribute('href'), doc.baseURI)); if (d) icon.setAttribute('href', d); else icon.remove(); }

    const meta = doc.createElement('meta');
    meta.setAttribute('charset', 'utf-8');
    head.insertBefore(meta, head.firstChild);
    const vp = clone.querySelector('meta[name="viewport"]');
    if (!vp) head.insertAdjacentHTML('beforeend', '<meta name="viewport" content="width=device-width, initial-scale=1">');

    // Preserve scroll-locked pages: the snapshot must scroll so every pin is reachable.
    clone.setAttribute('data-pagepin-snapshot', '');

    // 7. Comment data + read-only viewer.
    const data = {
      v: 1,
      url: location.href,
      title: doc.title,
      capturedAt: Date.now(),
      viewport: { w: innerWidth, h: innerHeight },
      comments: state.comments.map((c) => ({ ...c, anchor: { ...c.anchor, selector: undefined } })),
    };
    const json = JSON.stringify(data).replace(/</g, '\\u003c');
    const viewer = doc.createElement('script');
    viewer.textContent = `(${viewerMain.toString()})(${json}, ${JSON.stringify(UI_CSS).replace(/</g, '\\u003c')});`;
    (clone.querySelector('body') || clone).appendChild(viewer);

    const dt = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}${doc.doctype.publicId ? ` PUBLIC "${doc.doctype.publicId}"` : ''}${doc.doctype.systemId ? ` "${doc.doctype.systemId}"` : ''}>` : '<!DOCTYPE html>';
    const banner = `<!-- Saved by PagePin from ${location.href.replace(/--/g, '%2D%2D')} on ${new Date().toISOString()} -->`;
    return `${dt}\n${banner}\n${clone.outerHTML}`;
  }

  // ---------- viewer: runs inside the exported file (no extension APIs!) ----------
  function viewerMain(DATA, CSS) {
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const initials = (n) => (n || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
    const fmt = (t) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    const S = { open: null, showResolved: true, hidden: false, panel: true };
    const VIEW_CSS = `
      .panel { bottom:16px; }
      .panel.min { bottom:auto; }
      .panel.min .list, .panel.min .tools { display:none; }
      .item .who { margin:0; }
      .src { color:var(--accent); text-decoration:none; }
      .src:hover { text-decoration:underline; }
      .open-btn { all:unset; position:fixed; top:16px; right:16px; display:flex; align-items:center; gap:8px; padding:8px 12px; background:#18181c; color:#fff; border-radius:10px; cursor:pointer; box-shadow:var(--shadow); pointer-events:auto; font:500 13px/1 ui-sans-serif,system-ui,sans-serif; z-index:3; }
      .open-btn:focus-visible { outline:2px solid #ffbf00; }
      .reply { margin-top:8px; padding-left:10px; border-left:2px solid var(--line); }
      .badge { display:inline-block; font-size:11px; font-weight:600; padding:1px 6px; border-radius:4px; background:var(--surface-2); color:var(--muted); margin-left:6px; }
      .pop .msg:last-child { border-bottom:0; }`;
    const host = document.createElement('div');
    host.setAttribute('style', 'position:absolute!important;top:0!important;left:0!important;width:0!important;height:0!important;z-index:2147483647!important;pointer-events:none!important;display:block!important;');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}${VIEW_CSS}</style><div class="pp"><div class="pins"></div><div class="float"></div></div>`;
    document.documentElement.appendChild(host);
    const pinsEl = root.querySelector('.pins'), floatEl = root.querySelector('.float');

    // Unlock pages that froze scrolling (modals etc.) so every pin is reachable.
    for (const el of [document.documentElement, document.body]) {
      if (el && getComputedStyle(el).overflowY === 'hidden') el.style.setProperty('overflow-y', 'auto', 'important');
    }

    function anchorEl(c) {
      for (const el of document.querySelectorAll('[data-pp-anchor]')) {
        if (el.getAttribute('data-pp-anchor').split(' ').includes(c.id)) return el;
      }
      return null;
    }
    function pos(c) {
      const el = anchorEl(c), a = c.anchor;
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.width || r.height) return { x: r.left + scrollX + a.rx * r.width, y: r.top + scrollY + a.ry * r.height };
      }
      return { x: a.x, y: a.y };
    }
    const vis = () => DATA.comments.filter((c) => S.showResolved || !c.resolved);
    const thread = (c) => [c, ...(c.replies || [])].map((m) => `<div class="msg"><div class="who"><span class="av">${esc(initials(m.author))}</span>
      <span class="name">${esc(m.author)}</span><span class="time">${fmt(m.createdAt)}</span></div><div class="body">${esc(m.text)}</div></div>`).join('');

    function render() {
      const pins = S.hidden ? [] : vis().map((c) => {
        const p = pos(c);
        return `<button class="pin${c.resolved ? ' resolved' : ''}${S.open === c.id ? ' active' : ''}" data-id="${c.id}" style="left:${p.x}px;top:${p.y}px" aria-label="Comment ${c.n}">${c.n}</button>`;
      });
      const c = !S.hidden && DATA.comments.find((x) => x.id === S.open);
      if (c) {
        const p = pos(c), W = 300, vw = document.documentElement.clientWidth;
        let left = p.x + 40;
        if (left + W > scrollX + vw - 12) left = Math.max(scrollX + 12, p.x - W - 12);
        pins.push(`<div class="pop" role="dialog" aria-label="Comment ${c.n}" style="left:${left}px;top:${Math.max(12, p.y - 24)}px">
          <div class="head"><span class="t">#${c.n}${c.resolved ? ' · Resolved' : ''}</span><span class="icons">
          <button class="ib" data-act="close" aria-label="Close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></span></div>${thread(c)}</div>`);
      }
      pinsEl.innerHTML = pins.join('');
      if (!S.panel) {
        floatEl.innerHTML = `<button class="open-btn" data-act="panel">💬 ${DATA.comments.length} comment${DATA.comments.length === 1 ? '' : 's'}</button>`;
        return;
      }
      const items = vis();
      const open = DATA.comments.filter((x) => !x.resolved).length;
      floatEl.innerHTML = `<aside class="panel" aria-label="Comments"><header>
        <div class="row"><h2>Comments <span class="badge">${open} open · ${DATA.comments.length - open} resolved</span></h2>
        <button class="ib" data-act="panel" aria-label="Collapse panel" title="Collapse"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
        <div class="sub"><a class="src" href="${esc(DATA.url)}" target="_blank" rel="noopener">${esc(DATA.title || DATA.url)}</a></div>
        <div class="sub">Captured ${fmt(DATA.capturedAt)} at ${DATA.viewport.w}px wide</div>
        <div class="tools"><label><input type="checkbox" data-act="resolved" ${S.showResolved ? 'checked' : ''}> Show resolved</label>
        <label><input type="checkbox" data-act="hide" ${S.hidden ? 'checked' : ''}> Hide pins</label></div></header>
        <div class="list">${items.length ? items.map((c) => `<div class="item${c.resolved ? ' resolved' : ''}${S.open === c.id ? ' active' : ''}" tabindex="0" data-act="focus" data-id="${c.id}">
          <span class="num">${c.n}</span><div style="min-width:0"><div class="body">${esc(c.text)}</div>
          <div class="meta">${esc(c.author)} · ${fmt(c.createdAt)}${c.resolved ? ' · Resolved' : ''}</div>
          ${(c.replies || []).map((r) => `<div class="reply"><div class="meta"><b>${esc(r.author)}</b></div><div class="body">${esc(r.text)}</div></div>`).join('')}</div></div>`).join('')
          : '<div class="empty">No comments to show.</div>'}</div></aside>`;
    }

    function focus(id) {
      const c = DATA.comments.find((x) => x.id === id);
      if (!c) return;
      S.open = id; S.hidden = false;
      const p = pos(c);
      scrollTo({ top: Math.max(0, p.y - innerHeight / 3), left: Math.max(0, p.x - innerWidth / 2), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      render();
    }

    root.addEventListener('click', (e) => {
      const pin = e.target.closest('.pin');
      if (pin) { S.open = S.open === pin.dataset.id ? null : pin.dataset.id; render(); return; }
      const t = e.target.closest('[data-act]');
      if (!t) return;
      const a = t.dataset.act;
      if (a === 'close') { S.open = null; render(); }
      else if (a === 'panel') { S.panel = !S.panel; render(); }
      else if (a === 'focus') focus(t.dataset.id);
    });
    root.addEventListener('change', (e) => {
      const a = e.target.dataset.act;
      if (a === 'resolved') S.showResolved = e.target.checked;
      if (a === 'hide') S.hidden = e.target.checked;
      render();
    });
    root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset.act === 'focus') focus(e.target.dataset.id); });
    document.addEventListener('keydown', (e) => {
      if (e.target !== document.body && e.target !== document.documentElement) return;
      const list = vis();
      if (e.key === 'Escape') { S.open = null; render(); }
      if ((e.key === 'j' || e.key === 'k') && list.length) {
        const i = list.findIndex((c) => c.id === S.open);
        const next = e.key === 'j' ? list[(i + 1) % list.length] : list[(i - 1 + list.length) % list.length];
        focus(next.id);
      }
    });
    let raf = 0;
    const sched = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); };
    addEventListener('resize', sched);
    addEventListener('load', sched);
    if (document.fonts) document.fonts.ready.then(sched);
    render();
  }
})();
