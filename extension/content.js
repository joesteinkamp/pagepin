// PagePin content script: the live comment UI. The exporter lives in snapshot.js and the
// read-only viewer embedded in exports in viewer.js (both injected before this file).
(() => {
  if (window.__pagepinLoaded) return;
  window.__pagepinLoaded = true;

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

  const EXTRA_CSS = `
.confirm { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:8px 10px 8px 14px; background:#fff1f1; color:#a11; border-bottom:1px solid var(--line); font-size:12px; font-weight:600; }
@media (prefers-color-scheme: dark) { .confirm { background:#3a1d1f; color:#ffb4b4; } }
.btn.danger { background:#d92d20; }
`;
  const CSS_ALL = UI_CSS + EXTRA_CSS;
  const HOST_STYLE = 'position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;border:0!important;background:transparent!important;overflow:visible!important;pointer-events:none!important;z-index:2147483647!important;display:block!important;';

  // ---------- state ----------
  const state = {
    on: false, busy: false, mode: false, panel: false, showResolved: true,
    key: null, comments: [], deleted: new Set(), author: 'Me',
    openId: null, draft: null, confirmDelete: null, focusPop: false,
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
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const byId = (id) => state.comments.find((x) => x.id === id);

  // ---------- persistence ----------
  // Keyed per page; hash routes ("#/inbox", "#!/x") count as separate pages. Recomputed on
  // every load so SPA navigations (pushState) never file comments under the old route.
  const storeKey = () => {
    const h = /^#!?\//.test(location.hash) ? location.hash : '';
    return 'pagepin:' + location.origin + location.pathname + location.search + h;
  };
  async function load() {
    state.key = storeKey();
    const got = await chrome.storage.local.get([state.key, AUTHOR_KEY]);
    state.comments = got[state.key] || [];
    state.deleted = new Set();
    state.author = got[AUTHOR_KEY] || 'Me';
  }
  // Read-merge-write so two tabs on the same page don't overwrite each other.
  async function save() {
    const key = state.key;
    const got = await chrome.storage.local.get(key);
    const theirs = got[key] || [];
    const mine = new Map(state.comments.map((c) => [c.id, c]));
    for (const c of theirs) if (!mine.has(c.id) && !state.deleted.has(c.id)) mine.set(c.id, c);
    state.comments = [...mine.values()].sort((a, b) => a.n - b.n);
    lastWrite = JSON.stringify(state.comments);
    await chrome.storage.local.set({ [key]: state.comments });
  }
  let lastWrite = '';
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !state.on || !changes[state.key]) return;
    const nv = changes[state.key].newValue || [];
    if (JSON.stringify(nv) === lastWrite) return;
    state.comments = nv.filter((c) => !state.deleted.has(c.id));
    if (state.openId && !byId(state.openId)) state.openId = null;
    render();
  });

  // ---------- anchoring ----------
  const textOf = (el) => (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  const fingerprint = (el) => ({ tag: el.localName, text: textOf(el), src: el.getAttribute('src') || '' });
  const fpMatches = (el, fp) => el.localName === fp.tag && textOf(el) === fp.text && (el.getAttribute('src') || '') === fp.src;

  function cssPath(el) {
    if (!(el instanceof Element)) return null;
    const parts = [];
    while (el && el.nodeType === 1 && el !== document.documentElement) {
      // Skip framework-generated ids (React :r5:, ember123, mui-…) that change per session.
      const stableId = el.id && !/^:|^(ember|mui-|radix-|headlessui-)|\d{3,}/.test(el.id);
      if (stableId && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) {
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
    host.style.setProperty('display', 'none', 'important');
    let el = document.elementFromPoint(cx, cy);
    host.style.setProperty('display', 'block', 'important');
    if (!el || el === document.documentElement) el = document.body;
    return el;
  }

  // The UI host sits in the top layer, fixed to the viewport, so pins are drawn in viewport
  // coordinates (divided by <html> zoom, which the host inherits) and re-placed on scroll.
  // That also keeps pins on position:fixed/sticky anchors and inside scroll containers.
  const zoom = () => document.documentElement.currentCSSZoom || 1;
  const docOrigin = () => document.documentElement.getBoundingClientRect();

  function makeAnchor(cx, cy) {
    const el = elementAt(cx, cy);
    const r = el.getBoundingClientRect(), o = docOrigin();
    return {
      selector: cssPath(el),
      fp: fingerprint(el),
      rx: r.width ? (cx - r.left) / r.width : 0,
      ry: r.height ? (cy - r.top) / r.height : 0,
      x: cx - o.left, y: cy - o.top, // fallback: document position, if the element is gone
    };
  }

  function resolveAnchorEl(a) {
    let el = null;
    try { el = a.selector ? document.querySelector(a.selector) : null; } catch {}
    if (!a.fp || (el && fpMatches(el, a.fp))) return el;
    // The selector now points somewhere else (list re-rendered, etc.): look for the original.
    if (a.fp.text || a.fp.src) {
      for (const cand of document.getElementsByTagName(a.fp.tag)) {
        if (fpMatches(cand, a.fp)) return cand;
      }
    }
    return el; // content changed in place — the selector is still the best guess
  }

  function pinPos(a) {
    const el = resolveAnchorEl(a), z = zoom();
    if (el) {
      const r = el.getBoundingClientRect();
      if (r.width || r.height) return { x: (r.left + a.rx * r.width) / z, y: (r.top + a.ry * r.height) / z };
    }
    const o = docOrigin();
    return { x: (o.left + a.x) / z, y: (o.top + a.y) / z };
  }

  function popPos(p) {
    const W = 300, z = zoom(), vw = innerWidth / z, vh = innerHeight / z;
    let left = p.x + 40;
    if (left + W > vw - 12) left = Math.max(12, p.x - W - 12);
    return { left, top: Math.min(Math.max(12, p.y - 24), Math.max(12, vh - 360)) };
  }

  // ---------- DOM ----------
  // One host in the top layer (popover): transforms/filters/zoom tricks on <html> and the
  // page's own z-index wars can't bury or trap it.
  let host, root, ui;
  function mount() {
    host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('style', HOST_STYLE);
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS_ALL}</style><div class="pp"><div class="layer"></div><div class="pins"></div><div class="float"></div></div>`;
    // `change` is not composed, so it never reaches the window-capture isolator.
    root.addEventListener('change', onChange);
    ui = { layer: root.querySelector('.layer'), pins: root.querySelector('.pins'), float: root.querySelector('.float') };
  }
  function attach() {
    document.documentElement.append(host);
    if (host.showPopover) {
      host.setAttribute('popover', 'manual');
      try { host.showPopover(); } catch {}
    }
  }
  const inUi = (e) => e.composedPath().includes(host);
  const realTarget = (e) => e.composedPath()[0];
  const q = (sel) => root.querySelector(sel);

  function render() {
    if (!state.on) return;
    // Keep anything typed across re-renders.
    const draftTa = q('textarea[data-field="draft"]'), replyTa = q('textarea[data-field="reply"]');
    const keep = { draft: draftTa && draftTa.value, reply: replyTa && replyTa.value, replyFor: state.openId };
    const active = root.activeElement;
    const activeField = active && active.dataset && active.dataset.field;
    renderLayer();
    renderPins(keep);
    renderFloat();
    if (activeField && !state.focusPop) { const el = q(`[data-field="${activeField}"]`); if (el) el.focus({ preventScroll: true }); }
  }

  function renderLayer() {
    ui.layer.innerHTML = state.mode ? '<div class="capture" data-act="capture" title="Click anywhere to comment"></div>' : '';
  }

  const visible = () => state.comments.filter((c) => state.showResolved || !c.resolved || c.id === state.openId);

  function renderPins(keep = {}) {
    const html = visible().map((c) => {
      const p = pinPos(c.anchor);
      return `<button class="pin${c.resolved ? ' resolved' : ''}${state.openId === c.id ? ' active' : ''}" data-act="open" data-id="${esc(c.id)}"
        style="left:${p.x}px;top:${p.y}px" aria-label="Comment ${Number(c.n)}: ${esc(c.text.slice(0, 60))}">${Number(c.n)}</button>`;
    });
    if (state.draft) {
      const p = pinPos(state.draft.anchor);
      html.push(`<div class="pin draft" style="left:${p.x}px;top:${p.y}px">+</div>`);
    }
    ui.pins.innerHTML = html.join('') + popHtml();
    const draft = ui.pins.querySelector('textarea[data-field="draft"]');
    const reply = ui.pins.querySelector('textarea[data-field="reply"]');
    if (draft && keep.draft) { draft.value = keep.draft; ui.pins.querySelector('[data-act="post"]').disabled = !keep.draft.trim(); }
    if (reply && keep.reply && keep.replyFor === state.openId) { reply.value = keep.reply; ui.pins.querySelector('[data-act="reply"]').disabled = !keep.reply.trim(); }
    if (state.focusPop) {
      state.focusPop = false;
      const ta = draft || reply;
      if (ta) ta.focus({ preventScroll: true });
    }
  }

  function popHtml() {
    if (state.draft) {
      const pos = popPos(pinPos(state.draft.anchor));
      return `<div class="pop" style="left:${pos.left}px;top:${pos.top}px" role="dialog" aria-label="New comment">
        <div class="compose"><textarea data-field="draft" placeholder="Add a comment…" aria-label="Comment text"></textarea>
        <div class="row"><span class="hint">⌘/Ctrl+Enter to post · Esc to cancel</span>
        <span><button class="btn ghost" data-act="cancel-draft">Cancel</button> <button class="btn" data-act="post" disabled>Post</button></span></div></div></div>`;
    }
    const c = state.openId && byId(state.openId);
    if (!c) return '';
    const pos = popPos(pinPos(c.anchor));
    const msgs = [c, ...(c.replies || [])].map((m) => `<div class="msg"><div class="who"><span class="av">${esc(initials(m.author))}</span>
      <span class="name">${esc(m.author)}</span><span class="time">${ago(m.createdAt)}</span></div><div class="body">${esc(m.text)}</div></div>`).join('');
    const confirm = state.confirmDelete === c.id
      ? `<div class="confirm" role="alert">Delete this thread?<span><button class="btn ghost" data-act="cancel-delete">Cancel</button> <button class="btn danger" data-act="confirm-delete">Delete</button></span></div>` : '';
    return `<div class="pop" style="left:${pos.left}px;top:${pos.top}px" role="dialog" aria-label="Comment ${Number(c.n)}">
      <div class="head"><span class="t">#${Number(c.n)}${c.resolved ? ' · Resolved' : ''}</span><span class="icons">
      <button class="ib${c.resolved ? ' on' : ''}" data-act="resolve" title="${c.resolved ? 'Reopen' : 'Resolve'}" aria-label="${c.resolved ? 'Reopen' : 'Resolve'}">${ICON.check}</button>
      <button class="ib" data-act="delete" title="Delete thread" aria-label="Delete thread">${ICON.trash}</button>
      <button class="ib" data-act="close" title="Close" aria-label="Close">${ICON.x}</button></span></div>
      ${confirm}${msgs}
      <div class="compose"><textarea data-field="reply" placeholder="Reply…" aria-label="Reply"></textarea>
      <div class="row"><span class="hint">⌘/Ctrl+Enter to reply</span><button class="btn" data-act="reply" disabled>Reply</button></div></div></div>`;
  }

  function renderFloat() {
    const open = state.comments.filter((c) => !c.resolved).length;
    const bar = `<div class="bar" role="toolbar" aria-label="PagePin">
      <button data-act="mode" aria-pressed="${state.mode}" title="Comment mode (C)">${ICON.comment}Comment <span class="kbd">C</span></button>
      <button data-act="panel" aria-pressed="${state.panel}" title="All comments" aria-label="All comments, ${open} open">${ICON.list}<span class="count">${open}</span></button>
      <span class="sep"></span>
      <button class="primary" data-act="export" title="Download a self-contained HTML snapshot with comments">${ICON.download}Done · Export HTML</button>
      <button data-act="quit" title="Close PagePin (comments are kept)" aria-label="Close PagePin">${ICON.x}</button></div>`;
    let panel = '';
    if (state.panel) {
      const items = state.comments.filter((c) => state.showResolved || !c.resolved);
      panel = `<aside class="panel" aria-label="Comments"><header><h2>Comments</h2><div class="sub">${esc(location.host + location.pathname)}</div>
        <div class="tools"><label><input type="checkbox" data-field="show-resolved" ${state.showResolved ? 'checked' : ''}> Show resolved</label>
        <label>Name <input type="text" data-field="author" value="${esc(state.author)}" aria-label="Your name"></label></div></header>
        <div class="list">${items.length ? items.map((c) => `<div class="item${c.resolved ? ' resolved' : ''}${state.openId === c.id ? ' active' : ''}" tabindex="0" data-act="focus" data-id="${esc(c.id)}">
          <span class="num">${Number(c.n)}</span><div><div class="body">${esc(c.text)}</div>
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
  const typedText = () => [q('textarea[data-field="draft"]'), q('textarea[data-field="reply"]')].some((t) => t && t.value.trim());
  const okToDiscard = () => !typedText() || confirm('Discard what you typed?');

  function setMode(v) { if (v && !okToDiscard()) return; state.mode = v; if (v) { state.openId = null; state.draft = null; } render(); }

  async function post() {
    const ta = q('textarea[data-field="draft"]');
    const text = ta && ta.value.trim();
    if (!text || !state.draft) return;
    const n = state.comments.reduce((m, c) => Math.max(m, c.n), 0) + 1;
    state.comments.push({ id: uid(), n, text, author: state.author, createdAt: Date.now(), resolved: false, replies: [], anchor: state.draft.anchor });
    state.draft = null; state.openId = null;
    ta.value = '';
    await save(); render();
  }

  async function reply() {
    const ta = q('textarea[data-field="reply"]');
    const text = ta && ta.value.trim();
    const c = byId(state.openId);
    if (!text || !c) return;
    c.replies = c.replies || [];
    c.replies.push({ text, author: state.author, createdAt: Date.now() });
    ta.value = '';
    await save(); render();
  }

  function closePop() {
    const id = state.openId;
    state.openId = null; state.draft = null; state.confirmDelete = null;
    render();
    if (id) root.querySelector(`.pin[data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  }

  function onClick(e) {
    const t = realTarget(e).closest && realTarget(e).closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act, id = t.dataset.id;
    switch (act) {
      case 'capture':
        e.preventDefault();
        if (!okToDiscard()) return;
        state.draft = { anchor: makeAnchor(e.clientX, e.clientY) };
        state.openId = null; state.focusPop = true;
        render();
        break;
      case 'post': post(); break;
      case 'cancel-draft': state.draft = null; render(); break;
      case 'open':
        if (state.openId !== id && !okToDiscard()) return;
        state.draft = null; state.confirmDelete = null;
        state.openId = state.openId === id ? null : id;
        state.focusPop = !!state.openId;
        render();
        break;
      case 'focus': {
        if (state.openId !== id && !okToDiscard()) return;
        state.draft = null; state.openId = id; state.confirmDelete = null;
        render();
        root.querySelector('.pin.active')?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        break;
      }
      case 'close': closePop(); break;
      case 'resolve': {
        const c = byId(state.openId);
        if (c) { c.resolved = !c.resolved; save().then(render); }
        break;
      }
      case 'delete': state.confirmDelete = state.openId; render(); break;
      case 'cancel-delete': state.confirmDelete = null; render(); break;
      case 'confirm-delete': {
        const c = byId(state.confirmDelete);
        if (c) {
          state.deleted.add(c.id);
          state.comments = state.comments.filter((x) => x.id !== c.id);
          state.openId = null; state.confirmDelete = null;
          save().then(render);
        }
        break;
      }
      case 'reply': reply(); break;
      case 'mode': setMode(!state.mode); break;
      case 'panel': state.panel = !state.panel; render(); break;
      case 'export': exportHtml(); break;
      case 'quit': if (okToDiscard()) toggle(); break;
    }
  }

  function onInput(e) {
    const t = realTarget(e), f = t.dataset && t.dataset.field;
    if (f === 'draft') { const b = q('[data-act="post"]'); if (b) b.disabled = !t.value.trim(); }
    if (f === 'reply') { const b = q('[data-act="reply"]'); if (b) b.disabled = !t.value.trim(); }
    if (f === 'author') {
      state.author = t.value.trim() || 'Me';
      chrome.storage.local.set({ [AUTHOR_KEY]: state.author });
    }
  }

  function onChange(e) {
    const t = realTarget(e), f = t.dataset && t.dataset.field;
    if (f === 'show-resolved') { state.showResolved = t.checked; render(); }
  }

  function onUiKey(e) {
    const t = realTarget(e), f = t.dataset && t.dataset.field;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (f === 'draft') post();
      if (f === 'reply') reply();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (okToDiscard()) closePop();
    } else if (e.key === 'Enter' && t.dataset && t.dataset.act === 'focus') {
      t.click();
    }
  }

  function isTyping(e) {
    const t = realTarget(e);
    const editable = (el) => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
    if (editable(t)) return true;
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    if (editable(a)) return true;
    // Focus inside a closed shadow root (custom element with no public shadowRoot): assume typing.
    return !!(a && a.localName.includes('-') && !a.shadowRoot);
  }

  // Window-capture listeners run before the page's own handlers on every other node, so the
  // page's shortcuts/routers never see events meant for our UI.
  const ISOLATE = ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'change', 'click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'paste', 'copy', 'cut'];
  function isolate(e) {
    if (!state.on) return;
    if (!inUi(e)) {
      if (e.type === 'keydown') onPageKey(e);
      return;
    }
    if (e.type === 'keydown') onUiKey(e);
    else if (e.type === 'input') onInput(e);
    else if (e.type === 'change') onChange(e);
    else if (e.type === 'click') onClick(e);
    e.stopImmediatePropagation();
  }

  function onPageKey(e) {
    if (isTyping(e)) return;
    if ((e.key === 'c' || e.key === 'C') && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault(); e.stopImmediatePropagation(); setMode(!state.mode);
    } else if (e.key === 'Escape' && (state.mode || state.draft || state.openId)) {
      if (!okToDiscard()) return;
      state.draft = null; state.openId = null; state.mode = false; render();
    }
  }

  // Keep pins glued to their anchors as the page scrolls, reflows or navigates.
  let raf = 0;
  const schedule = () => { if (state.on && !raf) raf = requestAnimationFrame(() => { raf = 0; reposition(); }); };
  function reposition() {
    for (const b of ui.pins.querySelectorAll('.pin[data-id]')) {
      const c = byId(b.dataset.id);
      if (!c) continue;
      const p = pinPos(c.anchor);
      b.style.left = p.x + 'px'; b.style.top = p.y + 'px';
    }
    const cur = state.draft ? state.draft.anchor : state.openId && byId(state.openId)?.anchor;
    const pop = ui.pins.querySelector('.pop');
    if (cur && pop) {
      const p = pinPos(cur), pos = popPos(p);
      pop.style.left = pos.left + 'px'; pop.style.top = pos.top + 'px';
      const d = ui.pins.querySelector('.pin.draft');
      if (d) { d.style.left = p.x + 'px'; d.style.top = p.y + 'px'; }
    }
  }
  async function checkRoute() {
    if (!state.on || storeKey() === state.key) return;
    state.draft = null; state.openId = null; state.confirmDelete = null;
    await load();
    render();
  }
  const ro = new ResizeObserver(schedule);
  let tick = 0;

  async function toggle() {
    if (state.busy) return;
    state.busy = true;
    try {
      if (state.on) {
        state.on = false; state.mode = false; state.draft = null; state.openId = null; state.confirmDelete = null;
        if (host.hidePopover) { try { host.hidePopover(); } catch {} }
        host.remove();
        ro.disconnect(); clearInterval(tick);
        removeEventListener('resize', schedule);
        document.removeEventListener('scroll', schedule, true);
        removeEventListener('popstate', checkRoute);
        removeEventListener('hashchange', checkRoute);
        for (const t of ISOLATE) removeEventListener(t, isolate, true);
        return;
      }
      await load();
      if (!host) mount();
      attach();
      state.on = true;
      ro.observe(document.documentElement);
      if (document.body) ro.observe(document.body);
      tick = setInterval(() => { schedule(); checkRoute(); }, 1000);
      addEventListener('resize', schedule);
      document.addEventListener('scroll', schedule, true);
      addEventListener('popstate', checkRoute);
      addEventListener('hashchange', checkRoute);
      for (const t of ISOLATE) addEventListener(t, isolate, true);
      state.mode = state.comments.length === 0; // first visit: start ready to drop a pin
      render();
      if (state.mode) toast('Click anywhere to leave a comment · C toggles comment mode');
    } finally {
      state.busy = false;
    }
  }
  window.__pagepinToggle = toggle;

  // ---------- export ----------
  function pageUrlForExport() {
    // Query strings often carry tokens; keep origin + path (+ hash route) only.
    const h = /^#!?\//.test(location.hash) ? location.hash : '';
    return location.origin + location.pathname + h;
  }
  function localStamp() {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  }

  async function exportHtml() {
    const t = toast('Building snapshot…', 0);
    try {
      const html = await globalThis.__pagepin.buildSnapshot({
        comments: state.comments,
        resolveAnchorEl,
        hostIds: [HOST_ID],
        uiCss: CSS_ALL,
        viewerSrc: globalThis.__pagepinViewer.toString(),
        pageUrl: pageUrlForExport(),
      });
      const filename = `pagepin-${(location.hostname || 'page').replace(/[^a-z0-9.-]/gi, '_')}-${localStamp()}.html`;
      // The service worker downloads it, so the page never gets a handle on the file.
      const res = await chrome.runtime.sendMessage({ type: 'pagepin:download', html, filename });
      t.remove();
      if (!res || res.error) throw new Error(res ? res.error : 'no response from extension');
      toast(`Exported ${state.comments.length} comment${state.comments.length === 1 ? '' : 's'} · ${(html.length / 1024 / 1024).toFixed(1)} MB`);
    } catch (e) {
      console.error('PagePin export failed', e);
      t.remove();
      toast('Export failed: ' + (e && e.message || e), 6000);
    }
  }
  window.__pagepinBuildSnapshot = () => globalThis.__pagepin.buildSnapshot({
    comments: state.comments, resolveAnchorEl, hostIds: [HOST_ID], uiCss: CSS_ALL,
    viewerSrc: globalThis.__pagepinViewer.toString(), pageUrl: pageUrlForExport(),
  });
})();
