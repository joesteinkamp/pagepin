// PagePin content script: the live comment UI. The exporter lives in snapshot.js and the
// read-only viewer embedded in exports in viewer.js (both injected before this file).
(() => {
  if (window.__pagepinLoaded) return;
  window.__pagepinLoaded = true;

  const AUTHOR_KEY = 'pagepin:author';
  const USER_ID_KEY = 'pagepin:userId';
  const HOST_ID = 'pagepin-root';
  const META_PREFIX = ' pagepin:v2 ';
  const isHttpUrl = (u) => /^https?:\/\//i.test(String(u || ''));
  const fmtDate = (t) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const randomHex = (bytes = 12) => {
    const arr = new Uint8Array(bytes);
    crypto.getRandomValues(arr);
    return [...arr].map((b) => b.toString(16).padStart(2, '0')).join('');
  };
  // ---------- shared visual language (used live AND in the exported viewer) ----------
  const UI_CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.pp { --accent:#5b4bff; --accent-ink:#fff; --ink:#1b1b1f; --muted:#6b6b76; --line:#e4e4ea;
  --surface:#fff; --surface-2:#f6f6f9; --resolved:#71717c; --shadow:0 8px 28px rgba(15,15,30,.18),0 1px 3px rgba(15,15,30,.12);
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
.pop { position:absolute; width:300px; max-height:calc(100vh - 24px); background:var(--surface); border:1px solid var(--line); border-radius:12px;
  box-shadow:var(--shadow); pointer-events:auto; z-index:2; overflow:auto; overscroll-behavior:contain; }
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
/* Live UI only (the exported viewer has no compose box or toolbar): stop above the toolbar. */
.pop:has(.compose) { max-height:calc(100vh - 88px); }
.compose { padding:10px; display:flex; flex-direction:column; gap:8px; }
.compose textarea { all:unset; box-sizing:border-box; display:block; width:100%; field-sizing:content; min-height:60px; max-height:min(480px, calc(100vh - 204px)); padding:8px 10px; border:1px solid var(--line);
  border-radius:8px; background:var(--surface); color:var(--ink); font:13px/1.45 ui-sans-serif, system-ui, sans-serif; white-space:pre-wrap; overflow:auto; }
.compose textarea:focus { border-color:var(--accent); box-shadow:0 0 0 3px rgba(91,75,255,.2); }
.row { display:flex; justify-content:space-between; align-items:center; gap:8px; }
.hint { color:var(--muted); font-size:11px; min-width:0; }
.actions { display:inline-flex; align-items:center; gap:4px; flex:none; white-space:nowrap; }
.btn { all:unset; flex:none; white-space:nowrap; padding:6px 12px; border-radius:7px; background:var(--accent); color:#fff; font-weight:600; cursor:pointer; font-size:12px; }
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
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  };

  const EXTRA_CSS = `
.confirm { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:8px 10px 8px 14px; background:#fff1f1; color:#a11; border-bottom:1px solid var(--line); font-size:12px; font-weight:600; }
@media (prefers-color-scheme: dark) { .confirm { background:#3a1d1f; color:#ffb4b4; } }
.btn.danger { background:#d92d20; }
.who .name { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.who .time { flex:none; white-space:nowrap; }
.ib.sm { width:24px; height:24px; margin-left:auto; flex:none; }
.ib.sm svg { width:14px; height:14px; }
.confirm.reply-confirm { margin:8px -14px -12px; padding:8px 10px 8px 14px; border-top:1px solid var(--line); border-bottom:0; }
.msg:last-of-type .confirm.reply-confirm { border-bottom:1px solid var(--line); }
.panel .sub.warn { color:#b54708; margin-top:4px; }
@media (prefers-color-scheme: dark) { .panel .sub.warn { color:#fdb022; } }
.src { color:var(--accent); text-decoration:none; }
.src:hover { text-decoration:underline; }
`;
  const CSS_ALL = UI_CSS + EXTRA_CSS;
  const HOST_STYLE = 'position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;border:0!important;background:transparent!important;overflow:visible!important;pointer-events:none!important;z-index:2147483647!important;display:block!important;';

  // ---------- state ----------
  const state = {
    on: false, busy: false, mode: false, panel: false, showResolved: true,
    key: null, comments: [], author: '', userId: null,
    snapshot: null, snapBucketKey: null, tombstones: Object.create(null), unlockedScroll: [],
    openId: null, draft: null, confirmDelete: null, confirmDeleteReply: null, focusPop: false,
  };

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const initials = (n) => (n || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const displayAuthor = (m) => {
    if (m && m.authorId && state.userId && m.authorId === state.userId) return 'Me';
    if ((!m || !m.authorId) && !state.snapshot) return 'Me';
    return (m && m.author) || 'Anonymous';
  };
  const exportAuthorName = () => (state.author || '').trim() || 'Anonymous';
  const canDeleteComment = (c) => !state.snapshot || !!(c && c.authorId && state.userId && c.authorId === state.userId);
  const canDeleteReply = (r) => !!(r && ((r.authorId && state.userId && r.authorId === state.userId) || (!state.snapshot && !r.authorId)));
  const replyTombKey = (cid, rid) => 'r:' + cid + ':' + rid;
  const assignReplyIds = (cid, replies) => {
    const used = new Set();
    for (const r of replies) if (r && r.id) used.add(String(r.id));
    return replies.map((r, i) => {
      if (!r) return r;
      if (r.id) return { ...r, id: String(r.id) };
      let id = `r_${cid}_${i}`, n = 1;
      while (used.has(id)) id = `r_${cid}_${i}_${++n}`;
      used.add(id);
      return { ...r, id };
    });
  };
  const ensureReplyIds = (c) => {
    if (c && Array.isArray(c.replies)) c.replies = assignReplyIds(c.id, c.replies);
    return c;
  };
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
  // Each comment is its own storage key ("pagepin:c:<id>", value carries its page), so two tabs
  // never overwrite each other and a delete is a single key removal (no resurrection races).
  const PREFIX = 'pagepin:c:';
  const TOMB = 'pagepin:t:';
  const deletedHere = new Set();
  const SAFE_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
  const snapPrefix = () => 'pagepin:snap:' + state.snapBucketKey + ':';

  function readSnapshotMeta() {
    if (!document.documentElement || !document.documentElement.hasAttribute('data-pagepin-snapshot')) return null;
    if (!document.body) return { legacyV1: true };
    const hits = [];
    for (const node of document.body.childNodes) {
      if (node.nodeType === 8 && node.data.startsWith(META_PREFIX)) hits.push(node);
    }
    if (hits.length !== 1) return { legacyV1: true };
    let raw;
    try { raw = JSON.parse(hits[0].data.slice(META_PREFIX.length)); } catch { return { legacyV1: true }; }
    if (!raw || raw.v !== 2 || typeof raw.snapshotId !== 'string' || !SAFE_ID_RE.test(raw.snapshotId)
      || typeof raw.exportId !== 'string' || !SAFE_ID_RE.test(raw.exportId)
      || !Number.isInteger(raw.revision) || raw.revision < 1
      || !Array.isArray(raw.comments) || raw.comments.length > 10000) {
      return { legacyV1: true };
    }
    const tombstones = Object.create(null);
    if (raw.tombstones && typeof raw.tombstones === 'object' && !Array.isArray(raw.tombstones)) {
      for (const [k, v] of Object.entries(raw.tombstones)) {
        const ts = Number(v);
        if (k && Number.isFinite(ts) && ts > 0) tombstones[k] = ts;
      }
    }
    const comments = raw.comments.filter((c) => c && typeof c.id === 'string' && c.id).map((c) => ({
      id: String(c.id),
      n: Number(c.n) || 1,
      text: String(c.text || ''),
      author: String(c.author || 'Anonymous'),
      authorId: c.authorId ? String(c.authorId) : null,
      createdAt: Number(c.createdAt) || 0,
      resolved: !!c.resolved,
      resolvedAt: c.resolvedAt ? Number(c.resolvedAt) : null,
      resolvedBy: c.resolvedBy ? String(c.resolvedBy) : null,
      resolvedById: c.resolvedById ? String(c.resolvedById) : null,
      anchor: c.anchor && typeof c.anchor === 'object'
        ? { rx: Number(c.anchor.rx) || 0, ry: Number(c.anchor.ry) || 0, x: Number(c.anchor.x) || 0, y: Number(c.anchor.y) || 0 }
        : { rx: 0, ry: 0, x: 0, y: 0 },
      replies: Array.isArray(c.replies) ? assignReplyIds(String(c.id), c.replies.filter((r) => r && typeof r === 'object').map((r) => ({
        id: r.id ? String(r.id) : '',
        text: String(r.text || ''),
        author: String(r.author || 'Anonymous'),
        authorId: r.authorId ? String(r.authorId) : null,
        createdAt: Number(r.createdAt) || 0,
      }))) : [],
    }));
    const vp = raw.viewport && typeof raw.viewport === 'object'
      ? { w: Number(raw.viewport.w) || innerWidth, h: Number(raw.viewport.h) || innerHeight }
      : { w: innerWidth, h: innerHeight };
    return {
      v: 2,
      snapshotId: raw.snapshotId,
      revision: raw.revision,
      exportId: raw.exportId,
      parentExportId: typeof raw.parentExportId === 'string' ? raw.parentExportId : null,
      url: typeof raw.url === 'string' ? raw.url : '',
      title: typeof raw.title === 'string' ? raw.title : '',
      capturedAt: Number(raw.capturedAt) || Date.now(),
      updatedAt: Number(raw.updatedAt) || Number(raw.capturedAt) || Date.now(),
      updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : '',
      viewport: vp,
      dropped: Number(raw.dropped) || 0,
      tombstones,
      comments,
    };
  }

  function pickResolution(a, b) {
    if (!a) return b;
    if (!b) return a;
    const ta = Number(a.resolvedAt) || 0, tb = Number(b.resolvedAt) || 0;
    if (ta !== tb) return tb > ta ? b : a;
    const ua = String(a.resolvedById || ''), ub = String(b.resolvedById || '');
    if (ua !== ub) return ub > ua ? b : a;
    return (b.resolved ? 1 : 0) > (a.resolved ? 1 : 0) ? b : a;
  }

  function mergeSnapshot(meta, allStorage) {
    const sp = snapPrefix();
    const tombstones = Object.assign(Object.create(null), meta.tombstones || null);
    const roots = new Map();
    const repliesByComment = new Map();
    const resByComment = new Map();

    const addReply = (cid, r) => {
      if (!r || !r.id) return;
      if (!repliesByComment.has(cid)) repliesByComment.set(cid, new Map());
      repliesByComment.get(cid).set(r.id, r);
    };

    for (const c of meta.comments) {
      roots.set(c.id, {
        id: c.id, n: c.n, text: c.text, author: c.author, authorId: c.authorId,
        createdAt: c.createdAt, anchor: c.anchor,
      });
      resByComment.set(c.id, {
        resolved: !!c.resolved,
        resolvedAt: c.resolvedAt || null,
        resolvedBy: c.resolvedBy || null,
        resolvedById: c.resolvedById || null,
      });
      for (const r of assignReplyIds(c.id, c.replies || [])) {
        addReply(c.id, r);
      }
    }

    for (const [k, v] of Object.entries(allStorage || {})) {
      if (!k.startsWith(sp)) continue;
      const rest = k.slice(sp.length);
      if (rest.startsWith('t:')) {
        const id = rest.slice(2);
        const ts = Number(v) || 0;
        if (id && ts > (Object.hasOwn(tombstones, id) ? tombstones[id] : 0)) tombstones[id] = ts;
      } else if (rest.startsWith('c:') && v && typeof v === 'object' && v.id) {
        roots.set(v.id, v);
      } else if (rest.startsWith('r:') && v && typeof v === 'object' && v.id) {
        const sep = rest.lastIndexOf(':');
        const cid = (typeof v.commentId === 'string' && v.commentId) ? v.commentId : (sep > 2 ? rest.slice(2, sep) : '');
        if (cid) addReply(cid, v);
      } else if (rest.startsWith('s:') && v && typeof v === 'object') {
        const cid = rest.slice(2);
        resByComment.set(cid, pickResolution(resByComment.get(cid), v));
      }
    }

    const merged = [];
    for (const [id, root] of roots) {
      if (Object.hasOwn(tombstones, id) && tombstones[id] >= (Number(root.createdAt) || 0)) continue;
      const res = resByComment.get(id) || { resolved: false, resolvedAt: null, resolvedBy: null, resolvedById: null };
      const rMap = repliesByComment.get(id);
      const replies = [];
      if (rMap) {
        for (const r of rMap.values()) {
          const tk = replyTombKey(id, r.id);
          if (Object.hasOwn(tombstones, tk) && tombstones[tk] >= (Number(r.createdAt) || 0)) continue;
          replies.push(r);
        }
        replies.sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      }
      merged.push({
        ...root,
        resolved: !!res.resolved,
        resolvedAt: res.resolvedAt || null,
        resolvedBy: res.resolvedBy || null,
        resolvedById: res.resolvedById || null,
        replies,
      });
    }
    merged.sort((a, b) => (Number(a.n) || 0) - (Number(b.n) || 0) || (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { comments: merged, tombstones };
  }

  async function ensureUserId(all) {
    if (all && all[USER_ID_KEY]) { state.userId = all[USER_ID_KEY]; return; }
    try {
      const defaults = await chrome.runtime.sendMessage({ type: 'pagepin:ensure-defaults' });
      if (defaults && defaults[USER_ID_KEY]) { state.userId = defaults[USER_ID_KEY]; return; }
    } catch {}
    const id = 'u_' + randomHex(12);
    state.userId = id;
    await chrome.storage.local.set({ [USER_ID_KEY]: id });
  }

  // Only tracking params are ignored: anything else (?p=123, ?t=topic, ?tab=…) can be the
  // page's identity. Typed drafts are protected from URL changes separately (checkRoute).
  const VOLATILE_PARAM = /^(utm_[a-z]+|fbclid|gclid|dclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|_ga|_gl|igshid|yclid|twclid|ttclid|li_fat_id|mkt_tok|_hsenc|_hsmi|si)$/i;
  function pageKey(href = location.href) {
    const loc = new URL(href);
    const params = new URLSearchParams(loc.search);
    const kept = [...params].filter(([k]) => !VOLATILE_PARAM.test(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const q = kept.length ? '?' + new URLSearchParams(kept).toString() : '';
    const h = /^#!?\//.test(loc.hash) ? loc.hash : ''; // hash routes count as pages
    return loc.origin + loc.pathname + q + h;
  }
  async function load() {
    const all = await chrome.storage.local.get(null);
    await ensureUserId(all);
    state.author = typeof all[AUTHOR_KEY] === 'string' && all[AUTHOR_KEY] !== 'Me' ? all[AUTHOR_KEY] : '';
    if (state.snapshot) {
      state.snapBucketKey = (location.protocol === 'file:' ? 'file' : location.origin) + ':' + state.snapshot.exportId;
      state.key = null;
      const merged = mergeSnapshot(state.snapshot, all);
      state.comments = merged.comments;
      state.tombstones = merged.tombstones;
      return;
    }
    state.snapBucketKey = null;
    state.tombstones = Object.create(null);
    state.key = pageKey();
    // Migrate the v0.1/0.2 format (one array per page) for this origin, each filed under the
    // page its own URL maps to.
    const legacy = Object.keys(all).filter((k) => k.startsWith('pagepin:' + location.origin) && Array.isArray(all[k]));
    if (legacy.length) {
      const put = {};
      for (const k of legacy) {
        let page;
        try { page = pageKey(k.slice('pagepin:'.length)); } catch { continue; }
        for (const c of all[k]) put[PREFIX + c.id] = { ...c, page };
      }
      await chrome.storage.local.set(put);
      await chrome.storage.local.remove(legacy);
      Object.assign(all, put);
    }
    state.comments = Object.entries(all)
      .filter(([k, v]) => k.startsWith(PREFIX) && v && v.page === state.key)
      .map(([, v]) => ensureReplyIds(v))
      .sort((a, b) => a.n - b.n || a.createdAt - b.createdAt);
  }
  // Deletes leave a tombstone so a concurrent resolve/reply in another tab can't resurrect it.
  async function saveOne(c) {
    c.page = c.page || state.key;
    const t = await chrome.storage.local.get(TOMB + c.id);
    if (t[TOMB + c.id]) { state.comments = state.comments.filter((x) => x.id !== c.id); render(); return; }
    await chrome.storage.local.set({ [PREFIX + c.id]: c });
  }
  async function removeOne(id) {
    await chrome.storage.local.set({ [TOMB + id]: Date.now() });
    await chrome.storage.local.remove(PREFIX + id);
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !state.on) return;
    let dirty = false;
    if (changes[USER_ID_KEY] && changes[USER_ID_KEY].newValue) {
      state.userId = changes[USER_ID_KEY].newValue;
      dirty = true;
    }
    if (changes[AUTHOR_KEY]) {
      const active = root && root.activeElement;
      const editingAuthor = active && active.dataset && active.dataset.field === 'author';
      if (!editingAuthor) {
        const next = typeof changes[AUTHOR_KEY].newValue === 'string' && changes[AUTHOR_KEY].newValue !== 'Me' ? changes[AUTHOR_KEY].newValue : '';
        if (next !== state.author) { state.author = next; dirty = true; }
      }
    }
    if (state.snapshot) {
      const sp = snapPrefix();
      if (Object.keys(changes).some((k) => k.startsWith(sp))) {
        chrome.storage.local.get(null).then((all) => {
          if (!state.on || !state.snapshot) return;
          const merged = mergeSnapshot(state.snapshot, all);
          state.comments = merged.comments;
          state.tombstones = merged.tombstones;
          if (state.openId && !byId(state.openId)) {
            state.openId = null;
            state.confirmDelete = null;
            state.confirmDeleteReply = null;
          } else if (state.confirmDeleteReply) {
            const oc = state.openId && byId(state.openId);
            if (!oc || !(oc.replies || []).some((r) => r.id === state.confirmDeleteReply)) state.confirmDeleteReply = null;
          }
          render();
        }).catch(() => {});
        return;
      }
      if (dirty) render();
      return;
    }
    for (const [k, ch] of Object.entries(changes)) {
      if (k.startsWith(TOMB) && ch.newValue) {
        const id = k.slice(TOMB.length);
        const i = state.comments.findIndex((c) => c.id === id);
        if (i >= 0) {
          state.comments.splice(i, 1);
          if (state.openId === id) { state.openId = null; state.confirmDelete = null; state.confirmDeleteReply = null; }
          dirty = true;
        }
        continue;
      }
      if (!k.startsWith(PREFIX)) continue;
      const id = k.slice(PREFIX.length);
      const i = state.comments.findIndex((c) => c.id === id);
      if (ch.newValue && ch.newValue.page === state.key && !deletedHere.has(id)) {
        const next = ensureReplyIds(ch.newValue);
        if (i >= 0) state.comments[i] = next; else state.comments.push(next);
        dirty = true;
      } else if (!ch.newValue && i >= 0) {
        state.comments.splice(i, 1);
        if (state.openId === id) { state.openId = null; state.confirmDelete = null; state.confirmDeleteReply = null; }
        dirty = true;
      }
    }
    if (dirty) {
      if (state.confirmDeleteReply) {
        const oc = state.openId && byId(state.openId);
        if (!oc || !(oc.replies || []).some((r) => r.id === state.confirmDeleteReply)) state.confirmDeleteReply = null;
      }
      state.comments.sort((a, b) => a.n - b.n || a.createdAt - b.createdAt);
      render();
    }
  });

  // ---------- anchoring ----------
  const textOf = (el) => (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  const labelOf = (el) => el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('name') || el.getAttribute('placeholder') || '';
  // Context = text of the nearest ancestor that says more than the element itself (e.g. the
  // table row around an "Edit" button), so repeated labels can be told apart.
  function contextOf(el) {
    const own = textOf(el);
    let a = el.parentElement;
    for (let i = 0; a && i < 6; i++, a = a.parentElement) {
      const t = (a.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 120);
      if (t && t !== own) return t;
    }
    return '';
  }
  const ctxTokens = (t) => new Set(t.toLowerCase().replace(/\d+/g, '#').split(/[^\p{L}#]+/u).filter((w) => w.length > 1 && w !== '#'));
  function similarity(a, b) {
    const A = ctxTokens(a), B = ctxTokens(b);
    if (!A.size || !B.size) return 0;
    let n = 0;
    for (const w of A) if (B.has(w)) n++;
    return n / (A.size + B.size - n);
  }
  const fingerprint = (el) => ({ tag: el.localName, text: textOf(el), src: el.getAttribute('src') || '', label: labelOf(el), ctx: contextOf(el) });
  const fpMatches = (el, fp) => el.localName === fp.tag && textOf(el) === fp.text && (el.getAttribute('src') || '') === fp.src && labelOf(el) === (fp.label || '');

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

  const hasBox = (el) => { const r = el.getBoundingClientRect(); return !!(r.width || r.height); };
  const rendered = (el) => hasBox(el) && (!el.checkVisibility || el.checkVisibility({ visibilityProperty: true }));

  // Nearest box (el included) that scrolls its content separately from the document.
  function scrollerOf(el) {
    for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if ((/auto|scroll|overlay/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1)
        || (/auto|scroll|overlay/.test(cs.overflowX) && n.scrollWidth > n.clientWidth + 1)) return n;
    }
    return null;
  }
  // A scroll box's own rect stays put while its content moves, so measure from its content instead.
  function contentOf(scroller) {
    let best = null, area = 0;
    for (const c of scroller.children) {
      const r = c.getBoundingClientRect();
      if (r.width * r.height > area && !/fixed|sticky/.test(getComputedStyle(c).position) && rendered(c)) { best = c; area = r.width * r.height; }
    }
    return best;
  }

  const inScroller = (sc, x, y) => {
    const r = sc.getBoundingClientRect(), z = zoom();
    return { x: (x - r.left) / z + sc.scrollLeft, y: (y - r.top) / z + sc.scrollTop };
  };

  function makeAnchor(cx, cy) {
    let el = elementAt(cx, cy);
    const sc = scrollerOf(el);
    if (sc === el) el = contentOf(sc) || el;
    const r = el.getBoundingClientRect(), o = docOrigin();
    return {
      selector: cssPath(el),
      fp: fingerprint(el),
      rx: r.width ? (cx - r.left) / r.width : 0,
      ry: r.height ? (cy - r.top) / r.height : 0,
      x: cx - o.left, y: cy - o.top, // fallback: document position, if the element is gone
      ...(sc && { sc: inScroller(sc, cx, cy) }), // same, inside its scroll box
    };
  }

  // Resolution is cached briefly so pins on changing content (clocks, prices) don't rescan the
  // whole DOM on every scroll frame.
  const anchorCache = new WeakMap();
  let shownAt = new WeakMap(); // anchor element → when it was last seen on screen
  const addedAt = new WeakMap(); // element → when the page inserted it, if that was while we ran
  let movedAt = 0; // when the page last navigated without reloading
  const age = (el) => { let t = 0; for (let n = el; n; n = n.parentElement) t = Math.max(t, addedAt.get(n) || 0); return t; };
  function resolveAnchorEl(a, commentId) {
    if (state.snapshot && commentId) {
      const matches = [];
      for (const el of document.querySelectorAll('[data-pp-anchor]')) {
        if ((host && host.contains(el)) || el.closest('[data-pp-viewer-host]')) continue;
        if (el.getAttribute('data-pp-anchor').split(' ').includes(commentId)) matches.push(el);
      }
      if (matches.length === 1) return matches[0];
    }
    if (!a) return null;
    const hit = anchorCache.get(a);
    if (hit && hit.el && hit.el.isConnected && performance.now() - hit.t < (hit.shown ? 750 : 150) && (!hit.shown || hasBox(hit.el))) {
      if (hit.shown) shownAt.set(hit.el, performance.now());
      return hit.el;
    }
    const el = resolveAnchorUncached(a), shown = !!el && hasBox(el);
    anchorCache.set(a, { el, t: performance.now(), shown });
    if (shown) {
      shownAt.set(el, performance.now());
      // Comments saved before `sc` existed get one while their element can still be measured.
      const sc = !a.sc && a.selector && scrollerOf(el);
      if (sc) { const r = el.getBoundingClientRect(); a.sc = inScroller(sc, r.left + a.rx * r.width, r.top + a.ry * r.height); }
    }
    return el;
  }
  function resolveAnchorUncached(a) {
    const el = matchAnchor(a);
    return el && !rendered(el) ? visibleTwin(el, a.fp) || el : el;
  }
  function bestByContext(cands, ctx, min) {
    let best = null, bestScore = -1, second = -1;
    for (const c of cands) {
      const sc = similarity(contextOf(c), ctx);
      if (sc > bestScore) { second = bestScore; bestScore = sc; best = c; } else if (sc > second) second = sc;
    }
    return best && bestScore >= min && bestScore > second ? best : null;
  }
  // The outermost ancestor that is hidden along with el.
  function hiddenView(el) {
    let view = el;
    while (view.parentElement && !hasBox(view.parentElement)) view = view.parentElement;
    return view.parentElement ? view : null;
  }
  const pathIn = (view, el) => { const path = []; for (let n = el; n !== view; n = n.parentElement) path.unshift([...n.parentElement.children].indexOf(n)); return path; };
  const follow = (path, from) => path.reduce((m, i) => m && m.children[i], from);
  const wordsOf = (el) => new Set((el.textContent || '').slice(0, 20000).toLowerCase().split(/\s+/).filter(Boolean));
  // Is `twin` a fresh copy of el, or a different slide, step or plan that merely looks like it?
  // A copy is made after the original was last on screen, when the page navigates back to it.
  // Something that was already there, or came without navigating (a next step), is something else.
  function madeOnReturn(el, twin) {
    const seen = shownAt.get(el);
    return seen === undefined ? undefined : movedAt > seen && age(twin) > seen;
  }
  // A refresh can also swap in a copy without navigating; then every word has to match.
  function sameView(el, view, other) {
    const A = wordsOf(view), B = wordsOf(other);
    let both = 0;
    for (const w of A) if (B.has(w)) both++;
    return both / (A.size + B.size - both) >= (madeOnReturn(el, other) === false ? 1 : 0.5);
  }
  // Context ignores numbers, so also compare the whole views, numbers included.
  function isCopy(el, view, twin, fp) {
    const fresh = madeOnReturn(el, twin);
    if (view === el) return fresh !== false && (fresh || contextOf(twin) === fp.ctx);
    let other = twin;
    for (let n = el; n !== view && other.parentElement && other.parentElement !== document.body; n = n.parentElement) other = other.parentElement;
    return sameView(el, view, other);
  }
  // Coming back to a view, some routers keep the old copy hidden and mount a fresh one, so the
  // saved selector finds the hidden copy. Move to the visible copy, but only when its surroundings
  // agree: a pin inside a closed tab must not jump to a similar control in the open one.
  function visibleTwin(el, fp) {
    const view = fp && fp.ctx && hiddenView(el);
    // Hidden because its tab is closed, rather than because the whole view was put away.
    if (!view || view.closest('[role="tabpanel"]')) return null;
    if (fp.text || fp.src || fp.label) {
      const twin = bestByContext([...document.getElementsByTagName(fp.tag)].filter((c) => fpMatches(c, fp) && !host.contains(c) && rendered(c)), fp.ctx, 0.8);
      if (twin && isCopy(el, view, twin, fp)) return twin;
    }
    // Text changed too (timestamps, prices): same place inside a visible sibling of the hidden view.
    if (view === el) return null;
    const path = pathIn(view, el), twins = [];
    for (const sib of view.parentElement.children) {
      if (sib === view || sib === host || sib.localName !== view.localName || (view.id && sib.id && sib.id !== view.id)) continue;
      const n = follow(path, sib);
      if (n && n.localName === el.localName && rendered(n)) twins.push(n);
    }
    const twin = bestByContext(twins, fp.ctx, 0.8);
    return twin && isCopy(el, view, twin, fp) ? twin : null;
  }
  // The visible counterpart of the scroll box el sits in, when the whole view around it is hidden.
  function twinScroller(el) {
    const view = hiddenView(el);
    if (!view || view.closest('[role="tabpanel"]')) return null;
    let box = el;
    while (box !== view && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    const path = pathIn(view, box);
    for (const sib of view.parentElement.children) {
      const n = sib !== view && sib !== host && follow(path, sib);
      if (n && n.localName === box.localName && rendered(n) && scrollerOf(n) === n && sameView(el, view, sib)) return n;
    }
    return null;
  }
  function matchAnchor(a) {
    let el = null;
    try { el = a.selector ? document.querySelector(a.selector) : null; } catch {}
    const fp = a.fp;
    if (!fp) return el;
    if (el && fpMatches(el, fp) && (!fp.ctx || contextOf(el) === fp.ctx)) return el;
    // The selector now points somewhere else (list re-rendered, timestamps ticked…): pick the
    // candidate whose surroundings are most similar (numbers ignored, word overlap).
    if (fp.text || fp.src || fp.label) {
      const cands = [...document.getElementsByTagName(fp.tag)].filter((c) => fpMatches(c, fp) && !host.contains(c));
      if (cands.length === 1) return cands[0];
      if (cands.length > 1 && fp.ctx) {
        const best = bestByContext(cands, fp.ctx, 0.5);
        if (best) return best;
      }
      if (el && fpMatches(el, fp)) return el;
      // A hidden old copy and the visible one tie: take the visible one.
      const best = cands.length > 1 && fp.ctx && bestByContext(cands.filter(rendered), fp.ctx, 0.8);
      if (best) return best;
    }
    return el; // content changed in place: the selector is still the best guess
  }

  // Where a comment sits right now: an element plus a relative offset, or null when only the saved
  // document position is left. If the element is gone or hidden but its page scrolls in an inner
  // box, hold on to that box's content; a document position there would float over the page.
  function place(a, commentId) {
    const el = resolveAnchorEl(a, commentId);
    if (el && hasBox(el)) return { el, rx: a.rx, ry: a.ry };
    if (!a || (!el && !a.selector)) return null;
    let near = el;
    if (el) while (near && !hasBox(near)) near = near.parentElement;
    else {
      for (const parts = a.selector.split(' > ').slice(0, -1); parts.length && !(near && hasBox(near)); parts.pop()) {
        try { near = document.querySelector(parts.join(' > ')); } catch {}
      }
    }
    const scroller = (near && scrollerOf(near)) || (el && twinScroller(el)), ref = scroller && contentOf(scroller);
    if (!ref) return null;
    const s = scroller.getBoundingClientRect(), r = ref.getBoundingClientRect(), o = docOrigin(), z = zoom();
    // Comments saved before `sc` existed: assume the box was scrolled to its start.
    const sc = a.sc || { x: (a.x + o.left - s.left) / z, y: (a.y + o.top - s.top) / z };
    return { el: ref, scroller, rx: (s.left + (sc.x - scroller.scrollLeft) * z - r.left) / r.width, ry: (s.top + (sc.y - scroller.scrollTop) * z - r.top) / r.height };
  }

  function pinPos(a, commentId) {
    const at = place(a, commentId), z = zoom();
    if (at) {
      const r = at.el.getBoundingClientRect();
      return { el: at.el, x: (r.left + at.rx * r.width) / z, y: (r.top + at.ry * r.height) / z };
    }
    const o = docOrigin();
    return { el: null, x: (o.left + a.x) / z, y: (o.top + a.y) / z };
  }
  const clipOf = (p) => { const z = zoom(); return globalThis.__pagepinClip(p.el, p.x * z, p.y * z, 30 * z, [host]); };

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
    // On an element, not the shadow root: Chrome makes root-level wheel listeners passive, and the
    // page has already scrolled by the time they run.
    ui.layer.addEventListener('wheel', onCaptureWheel, { passive: false });
  }
  function attach(parent = document.documentElement) {
    if (host.showPopover && host.matches(':popover-open')) { try { host.hidePopover(); } catch {} }
    parent.append(host);
    if (host.showPopover) {
      host.setAttribute('popover', 'manual');
      try { host.showPopover(); } catch {}
    }
  }
  // An open modal <dialog> makes everything outside it inert, our popover included, so live
  // inside the topmost modal while one is open.
  function syncModal() {
    if (!state.on) return;
    const modals = [...document.querySelectorAll('dialog')].filter((d) => d.matches(':modal'));
    const target = modals[modals.length - 1] || document.documentElement;
    if (host.parentNode !== target) attach(target);
  }
  const inUi = (e) => e.composedPath().includes(host)
    || ((e.type === 'focusin' || e.type === 'focusout') && e.relatedTarget && (e.relatedTarget === host || host.contains(e.relatedTarget)));
  const realTarget = (e) => e.composedPath()[0];
  const q = (sel) => root.querySelector(sel);

  function render() {
    if (!state.on) return;
    // Keep anything typed across re-renders.
    const draftTa = q('textarea[data-field="draft"]'), replyTa = q('textarea[data-field="reply"]');
    const prevPop = q('.pop');
    const keep = {
      draft: draftTa && draftTa.value,
      reply: replyTa && replyTa.value,
      replyFor: state.openId,
      popScroll: prevPop && prevPop.dataset.id === state.openId ? prevPop.scrollTop : 0,
    };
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
      const p = pinPos(c.anchor, c.id);
      return `<button class="pin${c.resolved ? ' resolved' : ''}${state.openId === c.id ? ' active' : ''}" data-act="open" data-id="${esc(c.id)}"
        style="left:${p.x}px;top:${p.y}px;${clipOf(p)}" aria-label="Comment ${Number(c.n)}: ${esc(c.text.slice(0, 60))}">${Number(c.n)}</button>`;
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
    // After the text is back: it sets the textarea's height, and so the popover's.
    fitPop();
    const newPop = ui.pins.querySelector('.pop');
    if (newPop && keep.popScroll && newPop.dataset.id === state.openId) newPop.scrollTop = keep.popScroll;
    if (state.focusPop) {
      state.focusPop = false;
      const ta = draft || reply;
      if (ta) ta.focus({ preventScroll: true });
    }
  }

  // popPos guesses before the popover exists; once rendered, pull it up so its bottom clears the toolbar
  // (76px, like .panel).
  function fitPop() {
    const pop = ui.pins.querySelector('.pop');
    if (!pop) return;
    const vh = innerHeight / zoom(), top = parseFloat(pop.style.top) || 0;
    const fit = Math.max(12, Math.min(top, vh - pop.offsetHeight - 76));
    if (fit !== top) pop.style.top = fit + 'px';
  }

  function popHtml() {
    if (state.draft) {
      const pos = popPos(pinPos(state.draft.anchor));
      return `<div class="pop" style="left:${pos.left}px;top:${pos.top}px" role="dialog" aria-label="New comment">
        <div class="compose"><textarea data-field="draft" placeholder="Add a comment…" aria-label="Comment text"></textarea>
        <div class="row"><span class="hint">⌘/Ctrl+Enter to post · Esc to cancel</span>
        <span class="actions"><button class="btn ghost" data-act="cancel-draft">Cancel</button><button class="btn" data-act="post" disabled>Post</button></span></div></div></div>`;
    }
    const c = state.openId && byId(state.openId);
    if (!c) return '';
    const pos = popPos(pinPos(c.anchor, c.id));
    const rootMsg = `<div class="msg"><div class="who"><span class="av">${esc(initials(displayAuthor(c)))}</span>
      <span class="name">${esc(displayAuthor(c))}</span><span class="time">${ago(c.createdAt)}</span></div><div class="body">${esc(c.text)}</div></div>`;
    const replyMsgs = (c.replies || []).map((r) => {
      const allowReplyDel = canDeleteReply(r);
      const rDelBtn = allowReplyDel
        ? `<button class="ib sm" data-act="delete-reply" data-rid="${esc(r.id)}" title="Delete reply" aria-label="Delete reply">${ICON.trash}</button>`
        : '';
      const rConfirm = allowReplyDel && state.confirmDeleteReply === r.id
        ? `<div class="confirm reply-confirm" role="alert">Delete this reply?<span class="actions"><button class="btn ghost" data-act="cancel-delete-reply">Cancel</button><button class="btn danger" data-act="confirm-delete-reply" data-rid="${esc(r.id)}">Delete</button></span></div>`
        : '';
      return `<div class="msg" data-rid="${esc(r.id)}"><div class="who"><span class="av">${esc(initials(displayAuthor(r)))}</span>
        <span class="name">${esc(displayAuthor(r))}</span><span class="time">${ago(r.createdAt)}</span>${rDelBtn}</div><div class="body">${esc(r.text)}</div>${rConfirm}</div>`;
    }).join('');
    const msgs = rootMsg + replyMsgs;
    const allowDel = canDeleteComment(c);
    const confirm = allowDel && state.confirmDelete === c.id
      ? `<div class="confirm" role="alert">Delete this thread?<span class="actions"><button class="btn ghost" data-act="cancel-delete">Cancel</button><button class="btn danger" data-act="confirm-delete">Delete</button></span></div>` : '';
    const delBtn = allowDel ? `<button class="ib" data-act="delete" title="Delete thread" aria-label="Delete thread">${ICON.trash}</button>` : '';
    return `<div class="pop" data-id="${esc(c.id)}" style="left:${pos.left}px;top:${pos.top}px" role="dialog" aria-label="Comment ${Number(c.n)}">
      <div class="head"><span class="t">#${Number(c.n)}${c.resolved ? ' · Resolved' : ''}</span><span class="icons">
      <button class="ib${c.resolved ? ' on' : ''}" data-act="resolve" title="${c.resolved ? 'Reopen' : 'Resolve'}" aria-label="${c.resolved ? 'Reopen' : 'Resolve'}">${ICON.check}</button>
      ${delBtn}
      <button class="ib" data-act="close" title="Close" aria-label="Close">${ICON.x}</button></span></div>
      ${confirm}${msgs}
      <div class="compose"><textarea data-field="reply" placeholder="Reply…" aria-label="Reply"></textarea>
      <div class="row"><span class="hint">⌘/Ctrl+Enter to reply</span><button class="btn" data-act="reply" disabled>Reply</button></div></div></div>`;
  }

  function renderFloat() {
    const open = state.comments.filter((c) => !c.resolved).length;
    const exportLabel = state.snapshot ? 'Export updated HTML' : 'Done · Export HTML';
    const bar = `<div class="bar" role="toolbar" aria-label="PagePin">
      <button data-act="mode" aria-pressed="${state.mode}" title="Comment mode (C)">${ICON.comment}Comment <span class="kbd">C</span></button>
      <button data-act="panel" aria-pressed="${state.panel}" title="All comments" aria-label="All comments, ${open} open">${ICON.list}<span class="count">${open}</span></button>
      <span class="sep"></span>
      <button class="primary" data-act="export" title="Download a self-contained HTML snapshot with comments">${ICON.download}${exportLabel}</button>
      <button data-act="quit" title="Close PagePin (comments are kept)" aria-label="Close PagePin">${ICON.x}</button></div>`;
    let panel = '';
    if (state.panel) {
      const items = state.comments.filter((c) => state.showResolved || !c.resolved);
      const subHtml = state.snapshot
        ? `${isHttpUrl(state.snapshot.url)
            ? `<div class="sub"><a class="src" href="${esc(state.snapshot.url)}" target="_blank" rel="noopener noreferrer">${esc(state.snapshot.title || state.snapshot.url)}</a></div>`
            : `<div class="sub">${esc(state.snapshot.title || state.snapshot.url || 'Exported snapshot')}</div>`}
           <div class="sub">Rev ${Number(state.snapshot.revision)} · Captured ${fmtDate(state.snapshot.capturedAt)}</div>`
        : `<div class="sub">${esc(location.host + location.pathname)}</div>`;
      const nameWarn = !state.author.trim() ? '<div class="sub warn">Set your name so others see who commented</div>' : '';
      panel = `<aside class="panel" aria-label="Comments"><header>
        <div class="row"><h2>Comments</h2><button class="ib" data-act="settings" title="Settings" aria-label="Settings">${ICON.settings}</button></div>
        ${subHtml}${nameWarn}
        <div class="tools"><label><input type="checkbox" data-field="show-resolved" ${state.showResolved ? 'checked' : ''}> Show resolved</label>
        <label>Name <input type="text" data-field="author" value="${esc(state.author)}" placeholder="Your name" aria-label="Your name"></label></div></header>
        <div class="list">${items.length ? items.map((c) => `<div class="item${c.resolved ? ' resolved' : ''}${state.openId === c.id ? ' active' : ''}" tabindex="0" data-act="focus" data-id="${esc(c.id)}">
          <span class="num">${Number(c.n)}</span><div><div class="body">${esc(c.text)}</div>
          <div class="meta">${esc(displayAuthor(c))} · ${ago(c.createdAt)}${(c.replies || []).length ? ' · ' + c.replies.length + ' repl' + (c.replies.length > 1 ? 'ies' : 'y') : ''}${c.resolved ? ' · Resolved' : ''}</div></div></div>`).join('')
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

  function setMode(v) { if (v && !okToDiscard()) return; state.mode = v; if (v) { state.openId = null; state.draft = null; state.confirmDelete = null; state.confirmDeleteReply = null; } render(); }

  async function post() {
    const ta = q('textarea[data-field="draft"]');
    const text = ta && ta.value.trim();
    if (!text || !state.draft) return;
    // Lowest free number: deleting a comment releases its number, existing comments never renumber.
    const used = new Set(state.comments.map((c) => Number(c.n)));
    let n = 1;
    while (used.has(n)) n++;
    const now = Date.now();
    const author = exportAuthorName();
    const c = { id: uid(), n, text, author, authorId: state.userId, createdAt: now, resolved: false, resolvedAt: null, resolvedBy: null, resolvedById: null, replies: [], anchor: state.draft.anchor };
    state.comments.push(c);
    state.comments.sort((a, b) => a.n - b.n || a.createdAt - b.createdAt);
    state.draft = null; state.openId = null;
    ta.value = '';
    render();
    if (state.snapshot) {
      const { replies, resolved, resolvedAt, resolvedBy, resolvedById, ...root } = c;
      await chrome.storage.local.set({ [snapPrefix() + 'c:' + c.id]: root });
      return;
    }
    await saveOne(c);
    if (pageKey() !== state.key) { toast('Saved on the previous page (the URL changed while you typed)', 4000); checkRoute(); }
  }

  async function reply() {
    const ta = q('textarea[data-field="reply"]');
    const text = ta && ta.value.trim();
    const c = byId(state.openId);
    if (!text || !c) return;
    const r = { id: 'r_' + uid(), text, author: exportAuthorName(), authorId: state.userId, createdAt: Date.now() };
    c.replies = c.replies || [];
    c.replies.push(r);
    ta.value = '';
    render();
    if (state.snapshot) {
      await chrome.storage.local.set({ [snapPrefix() + 'r:' + c.id + ':' + r.id]: { ...r, commentId: c.id } });
      return;
    }
    await saveOne(c);
  }

  function closePop() {
    const id = state.openId;
    state.openId = null; state.draft = null; state.confirmDelete = null; state.confirmDeleteReply = null;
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
        state.openId = null; state.confirmDelete = null; state.confirmDeleteReply = null; state.focusPop = true;
        render();
        break;
      case 'post': post(); break;
      case 'cancel-draft': state.draft = null; render(); break;
      case 'open':
        if (state.openId !== id && !okToDiscard()) return;
        state.draft = null; state.confirmDelete = null; state.confirmDeleteReply = null;
        state.openId = state.openId === id ? null : id;
        state.focusPop = !!state.openId;
        render();
        break;
      case 'focus': {
        if (state.openId !== id && !okToDiscard()) return;
        state.draft = null; state.openId = id; state.confirmDelete = null; state.confirmDeleteReply = null;
        render();
        // Pins live in a fixed top-layer host, so scrolling the pin itself moves nothing: scroll
        // its anchor (or, with the anchor gone, the saved document position) into view.
        const c = byId(id), behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
        const at = c && place(c.anchor, c.id);
        if (at) globalThis.__pagepinReveal(at.el, at.rx, at.ry, zoom(), !state.snapshot);
        else if (c) scrollTo({ top: Math.max(0, c.anchor.y - innerHeight / 2), behavior });
        break;
      }
      case 'close': closePop(); break;
      case 'resolve': {
        const c = byId(state.openId);
        if (c) {
          c.resolved = !c.resolved;
          c.resolvedAt = Math.max(Date.now(), (Number(c.resolvedAt) || 0) + 1);
          c.resolvedBy = exportAuthorName();
          c.resolvedById = state.userId;
          render();
          if (state.snapshot) {
            chrome.storage.local.set({ [snapPrefix() + 's:' + c.id]: { resolved: c.resolved, resolvedAt: c.resolvedAt, resolvedBy: c.resolvedBy, resolvedById: c.resolvedById } });
          } else saveOne(c);
        }
        break;
      }
      case 'delete': {
        const c = byId(state.openId);
        if (c && canDeleteComment(c)) { state.confirmDelete = state.openId; state.confirmDeleteReply = null; render(); }
        break;
      }
      case 'cancel-delete': state.confirmDelete = null; render(); break;
      case 'confirm-delete': {
        const c = byId(state.confirmDelete);
        if (c && canDeleteComment(c)) {
          state.comments = state.comments.filter((x) => x.id !== c.id);
          state.openId = null; state.confirmDelete = null; state.confirmDeleteReply = null;
          deletedHere.add(c.id);
          render();
          if (state.snapshot) {
            const ts = Math.max(Date.now(), (Number(c.createdAt) || 0) + 1, (Number(state.tombstones[c.id]) || 0) + 1);
            state.tombstones[c.id] = ts;
            const sp = snapPrefix();
            chrome.storage.local.get(null).then(async (all) => {
              const delKeys = [sp + 'c:' + c.id, sp + 's:' + c.id];
              const rPrefix = sp + 'r:' + c.id + ':';
              for (const k of Object.keys(all)) if (k.startsWith(rPrefix)) delKeys.push(k);
              await chrome.storage.local.set({ [sp + 't:' + c.id]: ts });
              await chrome.storage.local.remove(delKeys);
            }).catch(() => {});
          } else removeOne(c.id);
        }
        break;
      }
      case 'delete-reply': {
        const c = byId(state.openId);
        const rid = t.dataset.rid;
        const r = c && (c.replies || []).find((x) => x.id === rid);
        if (r && canDeleteReply(r)) {
          state.confirmDelete = null;
          state.confirmDeleteReply = rid;
          render();
        }
        break;
      }
      case 'cancel-delete-reply':
        state.confirmDeleteReply = null;
        render();
        break;
      case 'confirm-delete-reply': {
        const c = byId(state.openId);
        const rid = t.dataset.rid;
        const r = c && state.confirmDeleteReply === rid && (c.replies || []).find((x) => x.id === rid);
        if (c && r && canDeleteReply(r)) {
          c.replies = (c.replies || []).filter((x) => x.id !== rid);
          state.confirmDeleteReply = null;
          render();
          if (state.snapshot) {
            const tk = replyTombKey(c.id, r.id);
            const prevTomb = Object.hasOwn(state.tombstones, tk) ? state.tombstones[tk] : 0;
            const ts = Math.max(Date.now(), (Number(r.createdAt) || 0) + 1, (Number(prevTomb) || 0) + 1);
            state.tombstones[tk] = ts;
            const sp = snapPrefix();
            chrome.storage.local.set({ [sp + 't:' + tk]: ts })
              .then(() => chrome.storage.local.remove(sp + 'r:' + c.id + ':' + r.id))
              .catch(() => {});
          } else {
            saveOne(c);
          }
        }
        break;
      }
      case 'reply': reply(); break;
      case 'mode': setMode(!state.mode); break;
      case 'panel': state.panel = !state.panel; render(); break;
      case 'settings': {
        const p = chrome.runtime.sendMessage({ type: 'pagepin:open-options' });
        if (p && p.catch) p.catch(() => {});
        break;
      }
      case 'export':
        if (state.exporting) return;
        if (typedText() && !confirm('Export without the comment you\'re typing? It stays here so you can post it after.')) return;
        exportHtml();
        break;
      case 'quit': if (okToDiscard()) toggle(); break;
    }
  }

  function onInput(e) {
    const t = realTarget(e), f = t.dataset && t.dataset.field;
    if (f === 'draft') { const b = q('[data-act="post"]'); if (b) b.disabled = !t.value.trim(); }
    if (f === 'reply') { const b = q('[data-act="reply"]'); if (b) b.disabled = !t.value.trim(); }
    if (f === 'draft' || f === 'reply') {
      reposition(); // the textarea grows with its text; keep the popover on screen
      // In a thread taller than the screen, keep the Reply button in view under the growing text.
      const pop = q('.pop');
      if (pop && t.selectionEnd === t.value.length) pop.scrollTop = pop.scrollHeight;
    }
    if (f === 'author') {
      state.author = t.value;
      chrome.storage.local.set({ [AUTHOR_KEY]: t.value.trim() });
    }
  }

  // In comment mode a full-screen capture layer covers the page, so wheel events would only ever
  // scroll the document. Hand them to the innermost scroll box under the pointer instead.
  function onCaptureWheel(e) {
    const t = realTarget(e);
    if (!t.classList || !t.classList.contains('capture')) return;
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerHeight : 1;
    const dx = e.deltaX * k, dy = e.deltaY * k;
    const under = document.elementsFromPoint(e.clientX, e.clientY).find((n) => n !== host && !host.contains(n));
    const top = document.scrollingElement || document.documentElement;
    for (let n = under; n && n !== top && n !== document.body; n = n.parentElement || (n.getRootNode() && n.getRootNode().host)) {
      const cs = getComputedStyle(n);
      const can = (ov, size, client, pos, d) => d && /(auto|scroll|overlay)/.test(ov) && size > client + 1 && (d > 0 ? pos + client < size - 1 : pos > 0);
      if (can(cs.overflowY, n.scrollHeight, n.clientHeight, n.scrollTop, dy) || can(cs.overflowX, n.scrollWidth, n.clientWidth, n.scrollLeft, dx)) {
        e.preventDefault();
        n.scrollBy(dx, dy);
        return;
      }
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
    } else if ((e.key === 'c' || e.key === 'C') && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e)) {
      e.preventDefault();
      setMode(!state.mode);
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
  // early.js (document_start) registers the same listeners before any page script, so on pages
  // loaded after install even the page's own window-capture handlers come second.
  const ISOLATE = ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'change', 'click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'paste', 'copy', 'cut', 'focusin', 'focusout', 'compositionstart', 'compositionupdate', 'compositionend'];
  const seen = new WeakSet();
  function isolate(e) {
    if (!state.on || seen.has(e)) return;
    seen.add(e);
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
      state.draft = null; state.openId = null; state.confirmDelete = null; state.confirmDeleteReply = null; state.mode = false; render();
    }
  }

  // Keep pins glued to their anchors as the page scrolls, reflows or navigates.
  let raf = 0;
  const schedule = () => { if (state.on && !raf) raf = requestAnimationFrame(() => { raf = 0; reposition(); }); };
  function reposition() {
    // Measure everything first, then write, so each pin doesn't force a fresh layout.
    const moves = [];
    for (const b of ui.pins.querySelectorAll('.pin[data-id]')) {
      const c = byId(b.dataset.id);
      if (!c) continue;
      const p = pinPos(c.anchor, c.id);
      moves.push([b, `left:${p.x}px;top:${p.y}px;${clipOf(p)}`]);
    }
    for (const [b, css] of moves) b.style.cssText = css;
    const openC = state.openId && byId(state.openId);
    const cur = state.draft ? state.draft.anchor : openC?.anchor;
    const pop = ui.pins.querySelector('.pop');
    if (cur && pop) {
      const p = pinPos(cur, state.draft ? null : openC?.id), pos = popPos(p);
      pop.style.left = pos.left + 'px'; pop.style.top = pos.top + 'px';
      fitPop();
      const d = ui.pins.querySelector('.pin.draft');
      if (d) { d.style.left = p.x + 'px'; d.style.top = p.y + 'px'; }
    }
  }
  const onMoved = () => { movedAt = performance.now(); };
  async function checkRoute() {
    if (!state.on || state.snapshot || pageKey() === state.key) return;
    if (typedText()) return; // finish (or cancel) the comment first; it stays on this page
    state.draft = null; state.openId = null; state.confirmDelete = null; state.confirmDeleteReply = null;
    await load();
    render();
  }
  const ro = new ResizeObserver(schedule);
  let tick = 0, modalTick = 0;
  const everPassword = new WeakSet();
  const notePasswords = () => document.querySelectorAll('input[type="password" i]').forEach((i) => everPassword.add(i));
  const pwObserver = new MutationObserver((ms) => {
    for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) addedAt.set(n, performance.now());
    for (const m of ms) if (m.target.localName === 'input' && (m.oldValue || '').toLowerCase() === 'password') everPassword.add(m.target);
    if (ms.some((m) => m.type === 'attributes')) notePasswords();
  });

  function unlockScroll() {
    state.unlockedScroll = [];
    for (const el of [document.documentElement, document.body]) {
      if (el && getComputedStyle(el).overflowY === 'hidden') {
        state.unlockedScroll.push([el, el.style.getPropertyValue('overflow-y'), el.style.getPropertyPriority('overflow-y')]);
        el.style.setProperty('overflow-y', 'auto', 'important');
      }
    }
  }
  function restoreScroll() {
    for (const [el, val, pri] of state.unlockedScroll) {
      if (val) el.style.setProperty('overflow-y', val, pri);
      else el.style.removeProperty('overflow-y');
    }
    state.unlockedScroll = [];
  }

  async function toggle(opts = {}) {
    if (state.busy) return;
    if (opts && opts.autoSnapshot && state.on) return;
    state.busy = true;
    try {
      if (state.on) {
        const wasSnap = !!state.snapshot;
        state.on = false; state.mode = false; state.draft = null; state.openId = null; state.confirmDelete = null; state.confirmDeleteReply = null;
        if (host.hidePopover) { try { host.hidePopover(); } catch {} }
        host.remove();
        ro.disconnect(); clearInterval(tick); clearInterval(modalTick); pwObserver.disconnect();
        shownAt = new WeakMap(); // insertions go unseen while off, so ages can't be compared across it
        globalThis.__pagepinIsolate = null;
        removeEventListener('resize', schedule);
        removeEventListener('popstate', onMoved);
        if (globalThis.navigation) navigation.removeEventListener('currententrychange', onMoved);
        document.removeEventListener('scroll', schedule, true);
        removeEventListener('popstate', checkRoute);
        removeEventListener('hashchange', checkRoute);
        for (const t of ISOLATE) removeEventListener(t, isolate, true);
        if (wasSnap) {
          restoreScroll();
          state.snapshot = null;
          state.snapBucketKey = null;
          state.tombstones = Object.create(null);
          document.dispatchEvent(new CustomEvent('pagepin:ext-detach'));
        }
        return;
      }
      const snapMeta = readSnapshotMeta();
      if (snapMeta && snapMeta.legacyV1) {
        if (!(opts && opts.autoSnapshot)) {
          if (!host) mount();
          attach();
          const t = toast('This snapshot was exported with an older version of PagePin and is read-only', 4000);
          setTimeout(() => { t.remove(); if (!state.on && host.parentNode) { if (host.hidePopover) { try { host.hidePopover(); } catch {} } host.remove(); } }, 4100);
        }
        return;
      }
      let prevOpenId = null;
      if (snapMeta) {
        const vh = document.querySelector('[data-pp-viewer-host="pins"]');
        prevOpenId = (vh && vh.getAttribute('data-pp-open-id')) || null;
        state.snapshot = snapMeta;
        document.dispatchEvent(new CustomEvent('pagepin:ext-attach'));
        unlockScroll();
      } else {
        state.snapshot = null;
      }
      await load();
      if (!host) mount();
      attach();
      state.on = true;
      syncModal();
      ro.observe(document.documentElement);
      if (document.body) ro.observe(document.body);
      tick = setInterval(() => { schedule(); checkRoute(); }, 1000);
      modalTick = setInterval(syncModal, 250);
      notePasswords();
      pwObserver.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['type'], attributeOldValue: true });
      globalThis.__pagepinIsolate = isolate;
      addEventListener('resize', schedule);
      addEventListener('popstate', onMoved);
      if (globalThis.navigation) navigation.addEventListener('currententrychange', onMoved);
      document.addEventListener('scroll', schedule, true);
      addEventListener('popstate', checkRoute);
      addEventListener('hashchange', checkRoute);
      for (const t of ISOLATE) addEventListener(t, isolate, true);
      if (state.snapshot) {
        state.mode = false;
        state.panel = !(window.matchMedia && matchMedia('(max-width: 599px)').matches);
        state.openId = prevOpenId && byId(prevOpenId) ? prevOpenId : null;
        state.focusPop = !!state.openId;
      } else {
        state.mode = state.comments.length === 0; // first visit: start ready to drop a pin
      }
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
  function exportFilename() {
    if (state.snapshot) {
      let hostName = 'page';
      try { hostName = new URL(state.snapshot.url).hostname || 'page'; } catch {}
      return `pagepin-${hostName.replace(/[^a-z0-9.-]/gi, '_')}-r${state.snapshot.revision + 1}-${localStamp()}.html`;
    }
    return `pagepin-${(location.hostname || 'page').replace(/[^a-z0-9.-]/gi, '_')}-${localStamp()}.html`;
  }

  async function exportHtml() {
    if (state.exporting) return;
    state.exporting = true;
    const t = toast('Building snapshot…', 0);
    const hadUnlocked = state.unlockedScroll.length > 0;
    try {
      if (hadUnlocked) restoreScroll();
      const { html, dropped } = await snapshot();
      const filename = exportFilename();
      const res = await deliver(html, filename);
      t.remove();
      if (!res || res.error) throw new Error(res ? res.error : 'no response from extension');
      const base = `Exported ${state.comments.length} comment${state.comments.length === 1 ? '' : 's'} · ${(html.length / 1024 / 1024).toFixed(1)} MB`;
      // Say when something couldn't be saved, so a blank image or unstyled section in the file
      // isn't a surprise later.
      if (dropped) toast(`${base} · ${dropped} asset${dropped === 1 ? '' : 's'} couldn't be saved`, 7000);
      else toast(base);
    } catch (e) {
      console.error('PagePin export failed', e);
      t.remove();
      toast('Export failed: ' + (e && e.message || e), 6000);
    } finally {
      if (hadUnlocked && state.on && state.snapshot) unlockScroll();
      state.exporting = false;
    }
  }
  async function sha256(text) {
    const r = await chrome.runtime.sendMessage({ type: 'pagepin:sha256', text });
    if (!r || r.error) throw new Error('hash failed: ' + (r && r.error));
    return r.hash;
  }
  function snapshot() {
    const realAuthor = exportAuthorName();
    // The export has no selectors to fall back on, so save the placement that is on screen now.
    const placed = new Map(state.comments.map((c) => [c.id, place(c.anchor, c.id)]));
    const prepared = state.comments.map(({ page, ...saved }) => {
      const at = placed.get(saved.id);
      const c = at ? { ...saved, anchor: { ...saved.anchor, rx: at.rx, ry: at.ry } } : saved;
      if (state.snapshot) return c;
      const author = (!c.authorId || !c.author || c.author === 'Me') ? realAuthor : c.author;
      const authorId = c.authorId || state.userId;
      const replies = (c.replies || []).map((r, idx) => ({
        ...r,
        id: r.id || `r_${c.id}_${idx}`,
        author: (!r.authorId || !r.author || r.author === 'Me') ? realAuthor : r.author,
        authorId: r.authorId || state.userId,
      }));
      return { ...c, author, authorId, replies };
    });
    return globalThis.__pagepin.buildSnapshot({
      comments: prepared,
      resolveAnchorEl: (a, id) => (placed.get(id) || {}).el || resolveAnchorEl(a, id), hostIds: [HOST_ID], uiCss: CSS_ALL,
      viewerSrc: `(css) => (${globalThis.__pagepinViewer})(css, ${globalThis.__pagepinClip}, ${globalThis.__pagepinReveal})`, pageUrl: pageUrlForExport(), sha256,
      wasPassword: (el) => everPassword.has(el) || !!(globalThis.__pagepinEverPassword && globalThis.__pagepinEverPassword.has(el)),
      sourceSnapshot: state.snapshot,
      updatedBy: realAuthor,
      tombstones: state.tombstones,
    });
  }
  // Stream the file in chunks to the extension's offscreen document (runtime messages cap at
  // 64 MiB), then have the service worker download the blob. The page never sees the file.
  async function deliver(html, filename) {
    const prep = await chrome.runtime.sendMessage({ type: 'pagepin:prepare-download' });
    if (!prep || prep.error) throw new Error(prep ? prep.error : 'extension unavailable');
    const port = chrome.runtime.connect({ name: 'pagepin-export' });
    const url = await new Promise((resolve, reject) => {
      port.onMessage.addListener((m) => { if (m && m.url) resolve(m.url); });
      port.onDisconnect.addListener(() => reject(new Error((chrome.runtime.lastError && chrome.runtime.lastError.message) || 'export channel closed')));
      const CHUNK = 8 * 1024 * 1024;
      for (let i = 0; i < html.length; i += CHUNK) port.postMessage({ chunk: html.slice(i, i + CHUNK) });
      port.postMessage({ done: true });
    });
    port.disconnect();
    return chrome.runtime.sendMessage({ type: 'pagepin:download', url, filename });
  }
})();
