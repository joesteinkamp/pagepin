// Regression suite for hostile and awkward pages — every case here was a reproduced bug.
// Run: CHROME_PATH=/path/to/chromium NODE_PATH=$(npm root -g) node test/hostile.js
// Origins: site A = http://127.0.0.1:18811 (the page), site B = http://localhost:18812 (cross-site).
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { exportAndCollect } = require('./lib');

const EXT = path.resolve(__dirname, '../extension');
const SITE = path.resolve(__dirname, 'hostile-site');
const OUT = process.env.OUT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'pagepin-hostile-'));
const A = 'http://127.0.0.1:18811', B = 'http://localhost:18812';
const types = { '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const logB = [];
const png = fs.readFileSync(path.join(SITE, 'small.png'));

const servers = [];
function serveA() {
  return new Promise((r) => servers.push(http.createServer((req, res) => {
    const u = req.url.split('?')[0];
    let f = path.join(SITE, decodeURIComponent(u));
    if (u.startsWith('/spa')) f = path.join(SITE, 'spa.html');
    if (!f.startsWith(SITE) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  }).listen(18811, '127.0.0.1', r)));
}
function serveB() {
  return new Promise((r) => servers.push(http.createServer((req, res) => {
    const u = req.url.split('?')[0];
    logB.push({ u, cookie: req.headers.cookie || '' });
    const send = (ct, body, code = 200) => { res.writeHead(code, { 'content-type': ct }); res.end(body); };
    if (u === '/secret.png') return send('application/json', (req.headers.cookie || '').includes('sess=abc') ? 'SECRET-ACCOUNT-DATA-42' : 'NO-COOKIE');
    if (u === '/evil.css') return send('text/css', '.a::after{content:"</style><img src=x onerror=window.__p1=1>"}');
    if (u === '/xo.css') return send('text/css', '@import url("layer2.css") layer(base);\n.isx{background-image:image-set("http://localhost:18812/is.png" 1x)}\n@namespace foo url(http://localhost:18812/ns);');
    if (u === '/layer2.css') return send('text/css', '.lay3{padding:13px}');
    if (u === '/sprite.svg') return send('image/svg+xml', fs.readFileSync(path.join(SITE, 'sprite.svg')));
    if (u === '/hotlink.png') return (req.headers.referer || '').includes('18811') ? send('image/png', png) : send('text/plain', 'hotlink denied', 403);
    if (/\.png$/.test(u)) return send('image/png', png);
    send('text/plain', 'nf', 404);
  }).listen(18812, '127.0.0.1', r)));
}

let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); if (!ok) failures++; };
const seedComment = (sel, extra = {}) => [{ id: 'aaa', n: 1, text: 'hi', author: 'Me', createdAt: Date.now(), resolved: false, replies: [], anchor: { selector: sel, rx: 0.1, ry: 0.5, x: 50, y: 50 }, ...extra }];

(async () => {
  await serveA(); await serveB();
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true, executablePath: process.env.CHROME_PATH, viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const toggle = (url) => sw.evaluate(async (url) => { const tabs = await chrome.tabs.query({}); const t = tabs.filter((x) => x.url === url).pop(); await self.togglePagepin(t.id); }, url);
  const seed = (key, c) => sw.evaluate(([k, v]) => chrome.storage.local.set({ [k]: v }), [key, c]);
  const store = (key) => sw.evaluate((k) => chrome.storage.local.get(k).then((r) => r[k] || []), key);
  async function open(url, comments) {
    if (comments) await seed('pagepin:' + url, comments);
    const p = await ctx.newPage();
    await p.goto(url);
    await p.waitForTimeout(300);
    await toggle(url);
    await p.locator('#pagepin-root .bar').waitFor();
    return p;
  }
  async function offline(file) {
    const v = await ctx.newPage();
    const reqs = [], errs = [];
    v.on('pageerror', (e) => errs.push(e.message));
    await v.route('**/*', (r) => { const u = r.request().url(); if (u === 'file://' + file || u.startsWith('data:')) return r.continue(); reqs.push(u); r.abort(); });
    await v.goto('file://' + file);
    await v.waitForTimeout(600);
    return { v, reqs, errs };
  }

  try {
    await ctx.addCookies([{ name: 'sess', value: 'abc', domain: 'localhost', path: '/', sameSite: 'Lax' }]);

    // ---- C1: confused-deputy read of cross-site authenticated data ----
    {
      const p = await open(A + '/exfil.html', seedComment('#h'));
      const file = await exportAndCollect(sw, p, OUT);
      await p.waitForTimeout(1200);
      check('C1 export downloads without a page-visible blob link', !!file && (await p.evaluate(() => window.__exfil)) === null);
      check('C1 SW never sends cross-site cookies', !logB.some((x) => x.u === '/secret.png' && x.cookie.includes('sess=abc')));
      check('C1 export holds no secret', !fs.readFileSync(file, 'utf8').includes(Buffer.from('SECRET-ACCOUNT-DATA-42').toString('base64')));
      await p.close();
    }

    // ---- C2–C4: script execution in the export ----
    {
      const p = await open(A + '/xss.html', seedComment('#h'));
      const file = await exportAndCollect(sw, p, OUT);
      const html = fs.readFileSync(file, 'utf8');
      check('C3 page custom-element code never touched the clone', !html.includes('ce-injected'));
      check('C4f doctype is fixed', html.startsWith('<!DOCTYPE html>\n<!--'));
      check('export has exactly one script (the viewer)', (html.match(/<script/gi) || []).length === 1);
      const markup = html.replace(/<script[\s\S]*<\/script>/i, '').replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
      check('no on* handlers in export markup', !/<[^>]+\son[a-z]+\s*=/i.test(markup));
      check('no javascript: URLs in export', !/javascript:/i.test(html.replace(/<script[\s\S]*<\/script>/i, '')));
      const { v, errs } = await offline(file);
      check('form/button lost their javascript: actions', await v.evaluate(() => !document.getElementById('f1').hasAttribute('action') && !document.getElementById('b1').hasAttribute('formaction')));
      for (const id of ['l1', 'l2']) await v.evaluate((id) => document.getElementById(id)?.click(), id);
      await v.evaluate(() => document.getElementById('sl')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
      await v.waitForTimeout(400);
      const flags = await v.evaluate(() => ['__p1', '__p1b', '__p2', '__p2b', '__pf', '__pfa', '__psvg', '__p3', '__p4', '__p4b', '__p5', '__p6'].filter((k) => window[k]));
      check('C2–C4 no attacker script ran in the export (incl. after clicking links/buttons)', flags.length === 0, flags.join(','));
      check('viewer still works (pin rendered)', await v.locator('div[style*="2147483647"]').first().locator('.pin').count() === 1, errs.join(';'));
      await v.close(); await p.close();
    }

    // ---- M1–M5: offline fidelity + privacy ----
    {
      const p = await open(A + '/leaks.html', seedComment('#fixedhdr'));
      const live = await p.evaluate(() => ({
        ord: getComputedStyle(document.querySelector('.ord')).color,
        lay: getComputedStyle(document.getElementById('lay')).color,
        lay3: getComputedStyle(document.querySelector('.lay3')).paddingTop,
        dens: document.getElementById('dens').getBoundingClientRect().width,
      }));
      // M8 live: pin stays on the fixed header after scrolling
      await p.mouse.wheel(0, 500); await p.waitForTimeout(400);
      const hdr = await p.locator('#fixedhdr').boundingBox();
      const lpin = await p.locator('#pagepin-root .pin[data-id]').boundingBox();
      check('M8 live pin stays on fixed header after scroll', Math.abs(lpin.y + lpin.height - (hdr.y + hdr.height / 2)) < 6, `pin bottom ${Math.round(lpin.y + lpin.height)} vs header mid ${Math.round(hdr.y + hdr.height / 2)}`);
      const file = await exportAndCollect(sw, p, OUT);
      const html = fs.readFileSync(file, 'utf8');
      check('M5 no password / CSRF / card number in export', !/hunter2|CSRF-SECRET-123|META-CSRF-456|4111111111111111/.test(html));
      check('M1 fragment url(#id) kept local', html.includes('url(#c)') && !/leaks\.html#c|same\.css#grad/.test(html));
      const { v, reqs } = await offline(file);
      const other = reqs.filter((u) => !u.includes('hotlink.png'));
      check('M2 no network requests offline (except the documented hotlink-protected image)', other.length === 0, other.join(', '));
      const got = await v.evaluate(() => ({
        ord: getComputedStyle(document.querySelector('.ord')).color,
        lay: getComputedStyle(document.getElementById('lay')).color,
        lay3: getComputedStyle(document.querySelector('.lay3')).paddingTop,
        dens: document.getElementById('dens').getBoundingClientRect().width,
        blob: document.getElementById('blobimg').naturalWidth,
        sprite: !!document.querySelector('use[href^="#pp-sprite-"]'),
      }));
      check('M3a adopted sheet wins like live', got.ord === live.ord, `${got.ord} vs ${live.ord}`);
      check('M3b @import layer() kept (CSSOM path)', got.lay === live.lay, `${got.lay} vs ${live.lay}`);
      check('M3c @import layer() kept (text path)', got.lay3 === live.lay3, `${got.lay3} vs ${live.lay3}`);
      check('M4 srcset image keeps its rendered size', Math.abs(got.dens - live.dens) < 1, `${got.dens} vs ${live.dens}`);
      check('M2 blob: image captured', got.blob > 0);
      check('M2 external <use> sprite inlined', got.sprite);
      await v.mouse.wheel(0, 600); await v.waitForTimeout(400);
      const vh = await v.locator('#fixedhdr').boundingBox();
      const vp = await v.locator('div[style*="2147483647"]').first().locator('.pin').boundingBox();
      check('M8 viewer pin stays on fixed header after scroll', Math.abs(vp.y + vp.height - (vh.y + vh.height / 2)) < 6);
      await v.close(); await p.close();
    }

    // ---- M6: SPA routes keep their own comments ----
    {
      const p = await open(A + '/spa-a', []);
      const li = await p.locator('li').nth(1).boundingBox();
      await p.mouse.click(li.x + 5, li.y + 5);
      await p.locator('#pagepin-root textarea[data-field="draft"]').fill('comment on route A');
      await p.keyboard.press('Control+Enter');
      await p.evaluate(() => history.pushState({}, '', '/spa-b'));
      await p.waitForTimeout(1300);
      check('M6 route A pin not shown on route B', await p.locator('#pagepin-root .pin[data-id]').count() === 0);
      const a = await store(A + '/spa-a'.replace(A, A));
      check('M6 route A comment stored under route A', (await store('pagepin:' + A + '/spa-a')).length === 1 && (await store('pagepin:' + A + '/spa-b')).length === 0, JSON.stringify(a).slice(0, 0));

      // ---- M7: anchor survives a list re-render ----
      await p.evaluate(() => history.pushState({}, '', '/spa-a'));
      await p.waitForTimeout(1300);
      await p.evaluate(() => document.getElementById('list').insertAdjacentHTML('afterbegin', '<li>Zero</li>'));
      await p.waitForTimeout(1200);
      const two = await p.locator('li', { hasText: 'Two' }).boundingBox();
      const pin = await p.locator('#pagepin-root .pin[data-id]').boundingBox();
      check('M7 pin follows "Two" after a new item is inserted above', Math.abs(pin.y + pin.height - (two.y + 5)) < 4, `pin ${Math.round(pin.y + pin.height)} vs item ${Math.round(two.y + 5)}`);

      // ---- M11: two tabs don't clobber each other ----
      const p2 = await open(A + '/spa-a');
      await p2.keyboard.press('c');
      const h = await p2.locator('li').nth(2).boundingBox();
      await p2.mouse.click(h.x + 5, h.y + 5);
      await p2.locator('#pagepin-root textarea[data-field="draft"]').fill('from tab B');
      await p2.keyboard.press('Control+Enter');
      await p.waitForTimeout(400);
      const texts = (await store('pagepin:' + A + '/spa-a')).map((c) => c.text);
      check('M11 both tabs\' comments kept', texts.includes('comment on route A') && texts.includes('from tab B'), JSON.stringify(texts));
      check('M11 other tab sees the new comment live', await p.locator('#pagepin-root .pin[data-id]').count() === 2);
      await p2.close(); await p.close();
    }

    // ---- M10 + minors: key isolation, draft preservation, closed shadow input, delete, router hijack ----
    {
      const p = await open(A + '/keys.html', []);
      const h = await p.locator('#h').boundingBox();
      await p.mouse.click(h.x + 5, h.y + 5);
      const ta = p.locator('#pagepin-root textarea[data-field="draft"]');
      await ta.click();
      await p.keyboard.type('jk ok');
      check('M10 typing in the composer is not eaten by page shortcuts', (await ta.inputValue()) === 'jk ok', JSON.stringify(await ta.inputValue()));
      check('M10 page shortcut did not fire while typing', (await p.evaluate(() => window.__hotj + window.__kd)) === 0);
      await p.locator('#pagepin-root [data-act="panel"]').click();
      check('draft text survives panel toggle', (await ta.inputValue()) === 'jk ok');
      await ta.press('Control+Enter');
      await p.locator('#pagepin-root [data-act="panel"]').click();
      await p.keyboard.press('c'); // leave comment mode
      await p.evaluate(() => window.__closedInput.focus());
      await p.keyboard.type('cat');
      check('typing "c" in a closed-shadow input is not swallowed', (await p.evaluate(() => window.__closedInput.value)) === 'cat');
      await p.evaluate(() => window.__closedInput.blur());
      await p.locator('#pagepin-root .pin[data-id]').click();
      await p.locator('#pagepin-root [data-act="delete"]').click();
      check('delete asks inline first', await p.locator('#pagepin-root [data-act="confirm-delete"]').count() === 1 && await p.locator('#pagepin-root .pin[data-id]').count() === 1);
      await p.locator('#pagepin-root [data-act="confirm-delete"]').click();
      await p.waitForTimeout(200);
      check('delete removes the thread', await p.locator('#pagepin-root .pin[data-id]').count() === 0 && (await store('pagepin:' + A + '/keys.html')).length === 0);
      const clicks = await p.evaluate(() => window.__clicks);
      const file = await exportAndCollect(sw, p, OUT);
      check('M12 export works on a page that intercepts clicks', !!file);
      check('page click handlers never saw our UI clicks', (await p.evaluate(() => window.__clicks)) === clicks);
      await p.close();
    }

    // ---- M9: zoom and transformed <html> ----
    {
      const p = await open(A + '/zoom.html', []);
      const h = await p.locator('#h').boundingBox();
      const cx = h.x + 20, cy = h.y + 10;
      await p.mouse.click(cx, cy);
      const d = await p.locator('#pagepin-root .pin.draft').boundingBox();
      check('M9 draft pin lands on the click under html zoom', Math.abs(d.x - cx) < 4 && Math.abs(d.y + d.height - cy) < 6, `pin ${Math.round(d.x)},${Math.round(d.y + d.height)} vs ${Math.round(cx)},${Math.round(cy)}`);
      await p.close();
      const t = await open(A + '/transform.html', []);
      await t.mouse.wheel(0, 1500); await t.waitForTimeout(300);
      const bar = await t.locator('#pagepin-root .bar').boundingBox();
      check('M9 toolbar stays in the viewport with transformed html', bar && bar.y > 0 && bar.y + bar.height <= 800, bar && `y=${Math.round(bar.y)}`);
      await t.close();
    }
  } finally {
    await ctx.close();
    for (const s of servers) s.close();
  }
  console.log(`\n${failures ? failures + ' FAILED' : 'ALL PASSED'} · artifacts in ${OUT}`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
