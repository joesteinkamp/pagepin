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
const BIG = require('crypto').randomBytes(12 * 1024 * 1024); // 6 of these > 64 MiB once base64'd

const servers = [];
function serveA() {
  return new Promise((r) => servers.push(http.createServer((req, res) => {
    const u = req.url.split('?')[0];
    let f = path.join(SITE, decodeURIComponent(u));
    if (u.startsWith('/spa')) f = path.join(SITE, 'spa.html');
    if (u === '/private.png') { // same-origin asset behind the user's session
      if (!(req.headers.cookie || '').includes('own=1')) { res.writeHead(403); return res.end(); }
      res.writeHead(200, { 'content-type': 'image/png' }); return res.end(png);
    }
    if (u === '/redir') { res.writeHead(302, { location: new URL(req.url, A).searchParams.get('to') }); return res.end(); }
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
    // CSS the old regexes misread: \f ends a string, \+newline continues one, EOF closes url(
    if (u === '/r5x.css') return send('text/css', '.a{a:"\f } .x { b: "/*"; }\n#h{background-image:url(/*c*/"http://localhost:18812/r5-leak-ff")}\n.c{c:"*/"}\n#h{border-image:url("http://localhost:18812/r5-leak-\\\nnl")}\n#h{list-style-image:url("http://localhost:18812/r5-leak-eof');
    if (u === '/r6ns.css') return send('text/css', '@namespace /* " */ {} #h { background-image: url("http://localhost:18812/r6-leak-ns") } /* " */ ;');
    if (u === '/r6sprite.svg') return send('image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"><g id="icon"><rect width="10" height="10"/><DIV xmlns="http://www.w3.org/1999/xhtml" data-pp-popover="" popover="manual">R6SPRITESPOOF</DIV><DIV xmlns="http://www.w3.org/1999/xhtml"><STYLE>#h{background-image:url(http://localhost:18812/r6-leak-sprite)}</STYLE></DIV><svg:STYLE xmlns:svg="http://www.w3.org/2000/svg">#h{outline:9px solid red;background-image:url(http://localhost:18812/r6-leak-sprite2)}</svg:STYLE></g></svg>');
    if (u === '/r7ns.css') return send('text/css', '@\\6e amespace x url(a"b); #h{background-image:image-set("http://localhost:18812/r7-leak-ns?a=\'" 1x)}');
    if (u === '/layer2.css') return send('text/css', '.lay3{padding:13px}');
    if (u === '/sprite.svg') return send('image/svg+xml', fs.readFileSync(path.join(SITE, 'sprite.svg')));
    // Beacons: refuse the extension's fetch (Sec-Fetch-Dest: empty), serve real page loads.
    if (u === '/beacon.png' || u === '/f-ZHE.woff2') return req.headers['sec-fetch-dest'] === 'empty' ? send('text/plain', 'no', 404) : send(u.endsWith('.png') ? 'image/png' : 'font/woff2', png);
    if (u === '/evilsprite.svg') return send('image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"><symbol id="e" viewBox="0 0 10 10"><style>body{background:red!important}</style><rect width="10" height="10" fill="green"/></symbol></svg>');
    if (u.startsWith('/big/')) return send('image/png', BIG);
    if (u === '/imgsprite.svg') return send('image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"><symbol id="s" viewBox="0 0 10 10"><image href="http://localhost:18812/sprimg.png" width="10" height="10"/></symbol></svg>');
    if (u === '/hotlink.png') return (req.headers.referer || '').includes('18811') ? send('image/png', png) : send('text/plain', 'hotlink denied', 403);
    if (/\.png$/.test(u)) return send('image/png', png);
    send('text/plain', 'nf', 404);
  }).listen(18812, '127.0.0.1', r)));
}

// Remote URLs in resource positions (links/<a href> are navigation, not loads). Checked on the
// markup itself because the export's CSP blocks requests before page.route() could see them.
function remoteRefs(html) {
  const markup = html.replace(/<script[\s\S]*<\/script>/i, '').replace(/@namespace[^;]*;/gi, '').replace(/<a\s[^>]*>/gi, '').replace(/<area\s[^>]*>/gi, '').replace(/<form\s[^>]*>/gi, '');
  const hits = [];
  markup.replace(/\s(src|href|xlink:href|poster|background|srcset|data)\s*=\s*"(?!data:|#)([^"]+)"/gi, (m, a, v) => { if (v.trim()) hits.push(a + '=' + v.slice(0, 60)); return m; });
  markup.replace(/url\(\s*(?:&quot;|"|')?(?!data:|#)([^"')&]+)/gi, (m, v) => { if (v.trim()) hits.push('url(' + v.slice(0, 60)); return m; });
  return hits;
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
  // This suite inspects the standalone read-only viewer on file:// exports (auto-upgrade is covered in test/collab.js).
  await sw.evaluate(() => chrome.storage.local.set({ 'pagepin:autoOpenSnapshot': false }));
  const toggle = (url) => sw.evaluate(async (url) => { const tabs = await chrome.tabs.query({}); const t = tabs.filter((x) => x.url === url).pop(); await self.togglePagepin(t.id); }, url);
  const seed = (key, c) => sw.evaluate(([k, v]) => chrome.storage.local.set({ [k]: v }), [key, c]);
  // Comments are stored one key each ("pagepin:c:<id>") with their page in the value.
  const store = (key) => sw.evaluate((page) => chrome.storage.local.get(null).then((all) =>
    Object.entries(all).filter(([k, v]) => k.startsWith('pagepin:c:') && v && v.page === page).map(([, v]) => v)), key.replace(/^pagepin:/, ''));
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
    await ctx.addCookies([{ name: 'sess', value: 'abc', domain: 'localhost', path: '/', sameSite: 'Lax' }, { name: 'own', value: '1', domain: '127.0.0.1', path: '/', sameSite: 'Lax' }]);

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
      const markup = html.replace(/<script[\s\S]*<\/script>/i, '').replace(/@namespace[^;]*;/gi, '').replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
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
      check('M1 fragment url(#id) kept local', /url\((&quot;|"|')?#c/.test(html) && !/leaks\.html#c|same\.css#grad/.test(html));
      const { v, reqs } = await offline(file);
      check('M2 zero network requests offline (failed assets become blanks, never remote URLs)', reqs.length === 0, reqs.join(', '));
      check('M2 no remote URLs anywhere in the markup', remoteRefs(html).length === 0, remoteRefs(html).join(' | '));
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

    // ---- Round 2 ----
    {
      const p = await open(A + '/r2.html', seedComment('#h', { text: 'Жук on the headline' }));
      const live = await p.evaluate(() => ({ pre: document.getElementById('pre').textContent, ta: document.getElementById('ta').value }));
      const before = logB.length;
      const file = await exportAndCollect(sw, p, OUT);
      check('R2-M1 export succeeds with <plaintext> and 6 leading newlines', !!file);
      const html = fs.readFileSync(file, 'utf8');
      const sw2 = logB.slice(before);
      check('R2-C1 redirect hop carries no cookie', !sw2.some((x) => x.u === '/secret.png' && x.cookie.includes('sess=abc')));
      check('R2-C1 export holds no secret', !html.includes(Buffer.from('SECRET-ACCOUNT-DATA-42').toString('base64')));
      check('R2-M9 show-password value not exported', !html.includes('hunter2-shown'));
      check('R2-C3 export carries a strict CSP', /<meta http-equiv="Content-Security-Policy" content="default-src 'none';[^"]*script-src 'sha256-/.test(html));
      const { v, reqs, errs } = await offline(file);
      check('R2-C3/M11 zero requests offline (beacon, font leak, background=, escaped url())', reqs.length === 0, reqs.join(', '));
      const got = await v.evaluate(() => ({ pre: document.getElementById('pre').textContent, ta: document.getElementById('ta').value, bg: getComputedStyle(document.body).backgroundColor }));
      check('R2-M1 leading newlines preserved in <pre>', got.pre === live.pre, JSON.stringify(got.pre));
      check('R2-M1 leading newlines preserved in <textarea>', got.ta === live.ta, JSON.stringify(got.ta));
      check('R2-M10 sprite <style> does not leak into the page', got.bg !== 'rgb(255, 0, 0)', got.bg);
      check('viewer runs under the CSP', await v.locator('div[style*="2147483647"]').first().locator('.pin').count() === 1, errs.join(';'));
      await v.close(); await p.close();
    }
    {
      const p = await open(A + '/big.html', seedComment('#h'));
      const file = await exportAndCollect(sw, p, OUT, 120000);
      check('R2-M2 export larger than 64 MiB succeeds', !!file && fs.statSync(file).size > 64 * 1024 * 1024, file ? (fs.statSync(file).size / 1048576).toFixed(0) + ' MiB' : 'no file');
      if (file) fs.unlinkSync(file);
      await p.close();
    }
    {
      const p = await open(A + '/keys2.html', []);
      const h = await p.locator('#h').boundingBox();
      await p.mouse.click(h.x + 5, h.y + 5);
      const ta = p.locator('#pagepin-root textarea[data-field="draft"]');
      await ta.click();
      await p.keyboard.type('jk ok');
      check('R2-M3 page window-capture shortcuts registered at load can\'t eat keys', (await ta.inputValue()) === 'jk ok' && (await p.evaluate(() => window.__hotj + window.__kd)) === 0, JSON.stringify(await ta.inputValue()));
      await p.close();
    }
    {
      const p = await open(A + '/modal.html', []);
      await p.evaluate(() => { window.__trap = true; document.getElementById('mi').focus(); });
      const h = await p.locator('#h').boundingBox();
      await p.mouse.click(h.x + 5, h.y + 5);
      const ta = p.locator('#pagepin-root textarea[data-field="draft"]');
      await ta.click();
      await p.keyboard.type('hello');
      check('R2-M4 focus trap can\'t steal focus from the composer', (await ta.inputValue()) === 'hello');
      await ta.press('Control+Enter');
      await p.evaluate(() => { window.__trap = false; document.getElementById('dlg').showModal(); });
      await p.waitForTimeout(500);
      if (await p.locator('#pagepin-root .capture').count() === 0) await p.keyboard.press('c'); // ensure comment mode
      const c = await p.locator('#consent').boundingBox();
      await p.mouse.click(c.x + 10, c.y + 5);
      const draft = await p.locator('#pagepin-root textarea[data-field="draft"]').count();
      check('R2-M5 can comment on an open modal dialog', draft === 1);
      if (draft) { await p.locator('#pagepin-root textarea[data-field="draft"]').fill('consent copy is vague'); await p.keyboard.press('Control+Enter'); }
      const file = await exportAndCollect(sw, p, OUT);
      check('R2-M5 export works while a modal is open', !!file && fs.readFileSync(file, 'utf8').includes('consent copy is vague'));
      await p.close();
    }
    {
      const p = await open(A + '/rows.html', []);
      const beta = p.locator('tr', { hasText: 'Beta' }).locator('button');
      const b = await beta.boundingBox();
      await p.mouse.click(b.x + 5, b.y + 5);
      await p.locator('#pagepin-root textarea[data-field="draft"]').fill('beta edit');
      await p.keyboard.press('Control+Enter');
      await p.evaluate(() => document.querySelector('#t tbody').insertAdjacentHTML('afterbegin', '<tr><td>Zeta</td><td><button>Edit</button></td></tr>'));
      await p.waitForTimeout(1200);
      const b2 = await beta.boundingBox();
      const pin = await p.locator('#pagepin-root .pin[data-id]').boundingBox();
      check('R2-M7 pin stays on Beta\'s "Edit" when a row is inserted above', Math.abs(pin.y + pin.height - (b2.y + 5)) < 4, `pin ${Math.round(pin.y + pin.height)} vs ${Math.round(b2.y + 5)}`);
      await p.close();
    }
    {
      const p = await open(A + '/spa-c', []);
      const li = await p.locator('li').first().boundingBox();
      await p.mouse.click(li.x + 5, li.y + 5);
      await p.locator('#pagepin-root textarea[data-field="draft"]').fill('half-typed');
      await p.evaluate(() => history.replaceState({}, '', '?page=2'));
      await p.waitForTimeout(1500);
      check('R2-M6 replaceState(?page=2) keeps the draft', (await p.locator('#pagepin-root textarea[data-field="draft"]').count()) === 1 && (await p.locator('#pagepin-root textarea[data-field="draft"]').inputValue()) === 'half-typed');
      await p.keyboard.press('Control+Enter');
      await p.waitForTimeout(300);
      check('R2-M6 volatile query params don\'t change the page key', (await store('pagepin:' + A + '/spa-c')).length === 1);
      await p.close();
    }
    {
      // R2-M8: delete in tab A while tab B posts, several times.
      let resurrected = 0, lost = 0;
      for (let i = 0; i < 4; i++) {
        const url = A + '/spa-race' + i;
        await seed('pagepin:' + url, seedComment('html > body:nth-of-type(1)'));
        const a = await open(url), b = await open(url);
        await a.locator('#pagepin-root .pin[data-id]').click();
        await a.locator('#pagepin-root [data-act="delete"]').click();
        await b.keyboard.press('c');
        const li = await b.locator('li').nth(2).boundingBox();
        await b.mouse.click(li.x + 5, li.y + 5);
        await b.locator('#pagepin-root textarea[data-field="draft"]').fill('race ' + i);
        await Promise.all([a.locator('#pagepin-root [data-act="confirm-delete"]').click(), b.keyboard.press('Control+Enter')]);
        await a.waitForTimeout(500);
        const texts = (await store('pagepin:' + url)).map((c) => c.text);
        if (texts.includes('hi')) resurrected++;
        if (!texts.includes('race ' + i)) lost++;
        await a.close(); await b.close();
      }
      check('R2-M8 no resurrected or lost comments across 4 two-tab races', resurrected === 0 && lost === 0, `resurrected ${resurrected}, lost ${lost}`);
    }

    // ---- Round 3 ----
    {
      const p = await open(A + '/r3.html', seedComment('#h', { text: 'Жук' }));
      await p.waitForTimeout(200);
      const file = await exportAndCollect(sw, p, OUT);
      check('R3-M2 export succeeds with "</body>" in post-body CSS', !!file);
      const html = fs.readFileSync(file, 'utf8');
      check('R3-C1 no remote URLs in the markup (sheet-less <style> breakout, sprite <image>)', remoteRefs(html).length === 0, remoteRefs(html).join(' | '));
      check('R3-M5 show-password value (field with no telling name) not exported', !html.includes('hunter3-shown'));
      check('R3-M5 ordinary fields like businessName are kept', html.includes('Acme Corp'));
      const { v, reqs } = await offline(file);
      const r = await v.evaluate(() => ({
        cspInHead: !!document.head.querySelector('meta[http-equiv="Content-Security-Policy"]'),
        scripts: document.scripts.length,
        priv: getComputedStyle(document.getElementById('priv')).backgroundImage.slice(0, 22),
      }));
      check('R3-C1 CSP meta stays in <head> despite a node before <head>', r.cspInHead);
      check('R3-C1 zero requests offline', reqs.length === 0, reqs.join(', '));
      check('R3-C1 viewer removed its own <script> (comment data not in the DOM)', r.scripts === 0);
      check('R3-M6 same-origin asset behind the session is inlined', r.priv.startsWith('url("data:image/png'), r.priv);
      await v.close(); await p.close();
    }
    {
      const p = await open(A + '/rows2.html', []);
      const beta = p.locator('tr', { hasText: 'Beta' }).locator('button');
      const b = await beta.boundingBox();
      await p.mouse.click(b.x + 5, b.y + 5);
      await p.locator('#pagepin-root textarea[data-field="draft"]').fill('beta edit');
      await p.keyboard.press('Control+Enter');
      await p.evaluate(() => {
        document.querySelectorAll('.ago').forEach((td, i) => { td.textContent = (i + 7) + ' min ago'; });
        document.querySelector('#t tbody').insertAdjacentHTML('afterbegin', '<tr><td>Zeta</td><td class="ago">just now</td><td><button>Edit</button></td></tr>');
      });
      await p.waitForTimeout(1200);
      const b2 = await beta.boundingBox();
      const pin = await p.locator('#pagepin-root .pin[data-id]').boundingBox();
      check('R3-M3 pin stays on Beta\'s "Edit" after timestamps tick and a row is inserted', Math.abs(pin.y + pin.height - (b2.y + 5)) < 4, `pin ${Math.round(pin.y + pin.height)} vs ${Math.round(b2.y + 5)}`);
      await p.close();
    }
    {
      const p = await open(A + '/trapout.html', []);
      const h = await p.locator('#h').boundingBox();
      await p.mouse.click(h.x + 5, h.y + 5);
      await p.evaluate(() => { window.__trap = true; document.getElementById('mi').focus(); });
      const ta = p.locator('#pagepin-root textarea[data-field="draft"]');
      await ta.click();
      await p.keyboard.type('hello');
      check('R3-M4 focusout-based focus trap can\'t steal focus from the composer', (await ta.inputValue()) === 'hello', `value ${JSON.stringify(await ta.inputValue())}, trap fired ${await p.evaluate(() => window.__trapFired)}`);
      await p.close();
    }
    {
      const p = await open(A + '/spa?p=101', []);
      const li = await p.locator('li').first().boundingBox();
      await p.mouse.click(li.x + 5, li.y + 5);
      await p.locator('#pagepin-root textarea[data-field="draft"]').fill('post 101');
      await p.keyboard.press('Control+Enter');
      await p.evaluate(() => history.pushState({}, '', '/spa?p=202'));
      await p.waitForTimeout(1300);
      check('R3-M1 ?p=101 and ?p=202 are different pages', await p.locator('#pagepin-root .pin[data-id]').count() === 0);
      await p.evaluate(() => history.pushState({}, '', '/spa?p=101&utm_source=x'));
      await p.waitForTimeout(1300);
      check('R3-M1 tracking params still ignored', await p.locator('#pagepin-root .pin[data-id]').count() === 1);
      await p.close();
    }
    {
      // minor: delete in tab A vs resolve in tab B on the SAME comment
      let resurrected = 0;
      for (let i = 0; i < 3; i++) {
        const url = A + '/spa-dr' + i;
        await seed('pagepin:' + url, seedComment('html > body:nth-of-type(1)'));
        const a = await open(url), b = await open(url);
        await a.locator('#pagepin-root .pin[data-id]').click();
        await a.locator('#pagepin-root [data-act="delete"]').click();
        await b.locator('#pagepin-root .pin[data-id]').click();
        await Promise.all([a.locator('#pagepin-root [data-act="confirm-delete"]').click(), b.locator('#pagepin-root [data-act="resolve"]').click({ timeout: 3000 }).catch(() => {})]);
        await a.waitForTimeout(600);
        if ((await store('pagepin:' + url)).length) resurrected++;
        await a.close(); await b.close();
      }
      check('delete vs resolve on the same comment never resurrects it (3 races)', resurrected === 0, `resurrected ${resurrected}`);
    }
    {
      // migration: a v0.1 array saved under a URL with a hash route is filed under that route
      const url = A + '/spa-mig#/inbox';
      await seed('pagepin:' + url, seedComment('html > body:nth-of-type(1)', { id: 'mig1', text: 'legacy' }));
      const p = await open(A + '/spa-mig');
      await p.waitForTimeout(300);
      const all = await sw.evaluate(() => chrome.storage.local.get(null));
      check('migration files legacy comments under their own route', all['pagepin:c:mig1'] && all['pagepin:c:mig1'].page === url && !all['pagepin:' + url], JSON.stringify(all['pagepin:c:mig1'] && all['pagepin:c:mig1'].page));
      await p.close();
    }
    // ---- Round 4 (verify gaps 1-7) ----
    const downloadCount = () => sw.evaluate(() => chrome.downloads.search({}).then((d) => d.length));
    const toastText = (p) => p.locator('#pagepin-root .toast').first().textContent({ timeout: 4000 }).catch(() => '');
    {
      const thread = Array.from({ length: 40 }, (_, i) => ({ text: 'reply ' + i, author: 'R', createdAt: Date.now() }));
      const url = A + '/r4.html';
      const p = await open(url, [
        ...seedComment('#h', { replies: thread }),
        ...seedComment('#far', { id: 'bbb', n: 2, text: 'far one' }),
      ]);
      await p.waitForTimeout(300);
      const live = await p.evaluate(() => {
        const h = document.getElementById('h'), cs = getComputedStyle(h);
        const ow = (id) => { const e = document.getElementById(id); return [e.offsetWidth, e.offsetHeight]; };
        return { outline: cs.outlineColor, color: cs.color, w100: ow('w100'), vis: ow('vis'), panel: document.getElementById('dpanel').getClientRects().length,
          pop: document.getElementById('pop').getClientRects().length };
      });
      // 7b: a long thread stays inside the viewport and scrolls
      await p.locator('#pagepin-root .pin[data-id="aaa"]').click();
      const pop = await p.evaluate(() => { const el = document.getElementById('pagepin-root').shadowRoot.querySelector('.pop'); const r = el.getBoundingClientRect(); return { bottom: r.bottom, scrolls: [...el.querySelectorAll('*'), el].some((n) => n.scrollHeight > n.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(n).overflowY)) }; });
      check('R4-7b long thread popover fits the viewport and scrolls', pop.bottom <= 800 && pop.scrolls, JSON.stringify(pop));
      await p.locator('#pagepin-root [data-act="close"]').click();
      // 7a: clicking a sidebar item scrolls an off-screen pin into view
      await p.locator('#pagepin-root [data-act="panel"]').click();
      await p.locator('#pagepin-root .item[data-id="bbb"]').click();
      await p.waitForTimeout(900);
      const far = await p.locator('#far').boundingBox();
      check('R4-7a sidebar item scrolls an off-screen pin into view', far && far.y > 0 && far.y < 800, far && `y=${Math.round(far.y)}`);
      await p.locator('#pagepin-root [data-act="close"]').click().catch(() => {});
      await p.locator('#pagepin-root [data-act="panel"]').click();
      await p.evaluate(() => scrollTo(0, 0));
      // 7e: comment mode doesn't block wheel scrolling in inner scroll containers
      if (await p.locator('#pagepin-root .capture').count() === 0) await p.keyboard.press('c');
      const sb = await p.locator('#sb').boundingBox();
      await p.mouse.move(sb.x + 50, sb.y + 50);
      await p.mouse.wheel(0, 200);
      await p.waitForTimeout(400);
      check('R4-7e wheel over an inner scroll box scrolls it in comment mode', (await p.evaluate(() => document.getElementById('sb').scrollTop)) > 0);
      await p.keyboard.press('c');
      const file = await exportAndCollect(sw, p, OUT);
      const tt = await toastText(p);
      // 5 = beacon.png (loads for the page, refused to the extension) + the shadow @import of a
      // 404 sheet + three CSS url()s that 404 (leak1, leak2, leakq), which CSS can't tell from a
      // real loss. The two images
      // with src="x" were broken on the live page too, so they are not counted.
      check('R4-6 toast says what could not be saved', /· 5 assets couldn't be saved/.test(tt), JSON.stringify(tt));
      const html = fs.readFileSync(file, 'utf8');
      check('R4-2 no iframe URL tokens in the export', !/SECRET-TOK-[6-9]/.test(html));
      check('R4-2 no "pxpx" sizes', !/pxpx/.test(html));
      check('R4-3 shadow password and secret-named values not exported', !/shadowpass99|shadowkey77/.test(html));
      check('R4-3 nested open shadow content captured', html.includes('nested-shadow-text'));
      check('R4-3 closed shadow roots are not read (they may be another extension\'s UI)', !html.includes('closed-shadow-text'));
      check('R4-3 no typed text from shadow-root fields (show-password toggle, host-named secrets)', !/toggledpass55|value="847"/.test(html));
      check('R4-3 inert page templates are dropped with their secrets', !/inert-csrf-xyz|inertpass33/.test(html));
      check('R4-3 a page-placed pp-shadow-root or data-pp-host is not trusted', !html.includes('spoofed box') || !/<template shadowrootmode[^>]*><i>spoofed box/.test(html));
      const refs = remoteRefs(html.replace(/\sclass="[^"]*"/g, '')); // a Tailwind class name is not a load
      check('R4-3 no remote URLs in the markup (shadow trees included)', refs.length === 0, refs.join(' | '));
      const noScript = html.replace(/<script>[\s\S]*<\/script>(?=[^<]*<\/body>)/i, '');
      check('R4-3 no on* handlers or javascript: anywhere (shadow trees included)', !/<[^>]+\son[a-z]+\s*=/i.test(noScript) && !/javascript:/i.test(noScript));
      check('R4-3 exactly one script (the viewer)', (html.match(/<script/gi) || []).length === 1);
      const { v, reqs, errs } = await offline(file);
      const got = await v.evaluate(() => {
        const h = document.getElementById('h'), cs = getComputedStyle(h);
        const box = (id) => { const e = document.getElementById(id); return e ? [e.offsetWidth, e.offsetHeight] : null; };
        const drop = document.getElementById('drop');
        return { outline: cs.outlineColor, color: cs.color, hid: !!document.getElementById('hid'), zero: !!document.getElementById('zero'), w100: box('w100'), vis: box('vis'),
          panel: document.getElementById('dpanel').getClientRects().length, dropShadow: !!(drop.shadowRoot && drop.shadowRoot.textContent.includes('shadow-inner')),
          dropBorder: getComputedStyle(drop).borderTopColor, pop: document.getElementById('pop').getClientRects().length,
          flags: ['__s1', '__s2', '__s3', '__s4', '__s5', '__s6'].filter((k) => window[k]), dropped: document.body.innerHTML.length };
      });
      check('R4-1 Tailwind arbitrary-value stylesheet survives', got.outline === live.outline && got.color === live.color, `${got.outline}/${got.color} vs ${live.outline}/${live.color}`);
      check('R4-2 hidden and 0x0 iframes leave no box', !got.hid && !got.zero, JSON.stringify(got));
      check('R4-2 iframe placeholders keep their live size', got.w100 && Math.abs(got.w100[0] - live.w100[0]) <= 2 && Math.abs(got.w100[1] - live.w100[1]) <= 2 && Math.abs(got.vis[0] - live.vis[0]) <= 2 && Math.abs(got.vis[1] - live.vis[1]) <= 2, `w100 ${got.w100} vs ${live.w100}, vis ${got.vis} vs ${live.vis}`);
      check('R4-3 content a shadow root hid stays hidden (MDN case)', got.panel === live.panel && got.panel === 0, `${got.panel} vs live ${live.panel}`);
      check('R4-3 shadow root and its adopted styles restored', got.dropShadow && got.dropBorder === 'rgb(4, 5, 6)', `${got.dropShadow} ${got.dropBorder}`);
      check('R4-3 no attacker script ran from shadow content', got.flags.length === 0, got.flags.join(','));
      check('R4-3 zero requests offline', reqs.length === 0, reqs.join(', '));
      check('R4-7c an open popover is still shown in the export', got.pop > 0 && live.pop > 0, `${got.pop} vs ${live.pop}`);
      check('R4-6 viewer panel notes what could not be saved', /5 assets couldn't be saved/.test(await v.locator('.panel').first().textContent().catch(() => '')));
      // 7d: j/k work while keyboard focus is on a pin (tabbed to, not clicked: a click re-renders)
      await v.locator('.pin').first().focus();
      await v.keyboard.press('j');
      check('R4-7d j works while a pin has keyboard focus', await v.locator('.pin.active').textContent().catch(() => '') === '1', errs.join(';'));
      await v.close();
      // 5: at phone width the viewer opens with its panel collapsed
      const v2 = await ctx.newPage();
      await v2.setViewportSize({ width: 390, height: 800 });
      await v2.goto('file://' + file);
      await v2.waitForTimeout(500);
      check('R4-5 viewer starts collapsed at 390px', await v2.locator('.open-btn').count() === 1 && await v2.locator('.panel').count() === 0);
      await v2.close();
      await p.close();
    }
    {
      const p = await open(A + '/r4clean.html', []);
      const file = await exportAndCollect(sw, p, OUT);
      const tt = await toastText(p);
      check('R4-6 a clean page reports no lost assets', !!file && /^Exported/.test(tt) && !/asset/.test(tt), JSON.stringify(tt));
      // 4: an unsent comment is not silently left out, and Export can't run twice at once
      if (await p.locator('#pagepin-root .capture').count() === 0) await p.keyboard.press('c');
      const h = await p.locator('#h').boundingBox();
      await p.mouse.click(h.x + 5, h.y + 5);
      await p.locator('#pagepin-root textarea[data-field="draft"]').fill('unsent');
      let asked = 0;
      const dismiss = (d) => { asked++; d.dismiss(); };
      p.on('dialog', dismiss);
      let before = await downloadCount();
      await p.locator('#pagepin-root [data-act="export"]').click();
      await p.waitForTimeout(2000);
      check('R4-4 export with an unsent comment asks first, and Cancel exports nothing', asked === 1 && (await downloadCount()) === before, `asked ${asked}`);
      p.off('dialog', dismiss);
      await p.locator('#pagepin-root [data-act="cancel-draft"]').click();
      before = await downloadCount();
      await p.locator('#pagepin-root [data-act="export"]').dblclick();
      await p.waitForTimeout(4000);
      check('R4-4 a double-click exports once', (await downloadCount()) - before === 1, String((await downloadCount()) - before));
      await p.close();
    }
    {
      // 7c: a modal dialog open at export time is visible in the export and the viewer stays usable
      const p = await open(A + '/modal.html', seedComment('#h'));
      await p.evaluate(() => document.getElementById('dlg').showModal());
      await p.waitForTimeout(300);
      const file = await exportAndCollect(sw, p, OUT);
      const { v } = await offline(file);
      const d = await v.evaluate(() => { const e = document.getElementById('dlg'), r = e.getBoundingClientRect(); return { h: r.height, pos: getComputedStyle(e).position, mid: Math.abs(r.top + r.height / 2 - innerHeight / 2) < 40 }; });
      await v.locator('.pin').first().click({ timeout: 3000 }).catch(() => {});
      check('R4-7c modal dialog keeps its centred, fixed place and pins stay clickable', d.h > 0 && d.pos === 'fixed' && d.mid && await v.locator('.pop').count() === 1, JSON.stringify(d));
      await v.close(); await p.close();
    }
    // Waits for a download that didn't exist before the click (exportAndCollect can pick up the
    // previous test's file if it finished under a second ago).
    const exportFresh = async (p) => {
      const seen = new Set((await sw.evaluate(() => chrome.downloads.search({}))).map((d) => d.id));
      await p.locator('#pagepin-root [data-act="export"]').click();
      for (let t0 = Date.now(); Date.now() - t0 < 15000; await p.waitForTimeout(200)) {
        const d = (await sw.evaluate(() => chrome.downloads.search({}))).find((x) => !seen.has(x.id) && x.state === 'complete');
        if (d) { const dest = path.join(OUT, 'fresh-' + d.id + '.html'); fs.copyFileSync(d.filename, dest); return dest; }
        if (/failed/i.test(await p.locator('#pagepin-root .toast').first().textContent({ timeout: 100 }).catch(() => ''))) return null;
      }
      return null;
    };
    // ---- Round 5 (security refuter round 2) ----
    {
      const p = await open(A + '/r5.html', seedComment('#spy'));
      const file = await exportFresh(p);
      const tt = await toastText(p);
      check('R5 export succeeds', !!file, JSON.stringify(tt));
      check('R5-2 no page code observes PagePin marking the page', (await p.evaluate(() => window.__spyFired)) === 0);
      if (file) {
        const html = fs.readFileSync(file, 'utf8');
        const leaks = html.match(/r5-leak[-\w\\]*/g) || [];
        check('R5-1/3/4 no remote URL survives (uppercase elements, image-set strings, @namespace, \\f, \\+newline, EOF url, srcset)', leaks.length === 0, [...new Set(leaks)].join(' '));
        check('R5-1 uppercase INPUT/META secrets are not exported', !/r5pass1|r5pass2|r5-csrf-secret/.test(html));
        check('R5-1/2 no closed or forged shadow root in the export', !/shadowrootmode="closed"/i.test(html) && !html.includes('r5-forged-closed'));
        check('R5-5 no typed text from shadow contenteditable or output', !/r5-typed-editor|r5-output-849201/.test(html));
        check('R5-5 no reflected secret value on a custom-element host', !html.includes('r5-reflected-secret'));
        check('R5-5 no selection exported from a shadow select or a secret select', !/<option[^>]*value="r5sel09"[^>]*selected|<option[^>]*selected[^>]*value="r5sel09"|<option[^>]*value="r5pin1"[^>]*selected|<option[^>]*selected[^>]*value="r5pin1"/.test(html));
        check('R5 real shadow content still captured', html.includes('real shadow content') && html.includes('css host'));
        check('R5-2 a page-placed data-pp-anchor is not trusted', !/id="fakeanchor"[^>]*data-pp-anchor|data-pp-anchor[^>]*id="fakeanchor"/.test(html));
        check('R5 exactly one script (the viewer)', (html.match(/<script/gi) || []).length === 1);
        const { v, reqs } = await offline(file);
        const ok = await v.evaluate(() => { const r = document.getElementById('realhost'); return !!(r && r.shadowRoot && r.shadowRoot.textContent.includes('real shadow content')); });
        check('R5 real shadow root renders in the export', ok);
        check('R5 zero requests offline', reqs.length === 0, reqs.join(', '));
        await v.close();
      }
      await p.close();
    }
    {
      const p = await open(A + '/r5marks.html', []);
      const file = await exportFresh(p);
      check('R5-6 page-placed data-pp-* markers do not crash the export', !!file, JSON.stringify(await toastText(p)));
      await p.close();
    }
    // ---- Round 6 (security refuter round 3) ----
    {
      const p = await open(A + '/r6.html', []);
      const file = await exportFresh(p);
      check('R6 export succeeds', !!file, JSON.stringify(await toastText(p)));
      if (file) {
        const html = fs.readFileSync(file, 'utf8');
        const leaks = html.match(/r6-leak[-\w\\]*/g) || [];
        check('R6-2/4/5/6/7 no remote URL survives (number/hash tokens, @namespace comments, SMIL, attributionsrc, sprites, @function)', leaks.length === 0, [...new Set(leaks)].join(' '));
        check('R6-1/8 no typed text from shadow content under <p>/<li> hosts or CSS-editable regions', !/r6-typed-|r6-out-p/.test(html), (html.match(/r6-(typed|out)-[a-z]+/g) || []).join(' '));
        check('R6-6 sprite XHTML elements do not reach the export', !html.includes('R6SPRITESPOOF'));
        check('R6-10.4 an SVG-namespace textarea is not exported as a field', !html.includes('r6-svg-ta'));
        check('R6 exactly one script (the viewer)', (html.match(/<script/gi) || []).length === 1);
        const { v, reqs } = await offline(file);
        const got = await v.evaluate(() => {
          const sr = (id) => { const e = document.getElementById(id); return e && e.shadowRoot ? e.shadowRoot.textContent : ''; };
          const light = document.body.innerHTML;
          return { p: sr('ped'), li: sr('lied'), pself: sr('pself'), lightLeak: /r6-shadow-(p|li)-visible|r6-pself-visible/.test(light),
            spoof: !!document.getElementById('r6spoof') };
        });
        check('R6-1 shadow content under <p>/<li> hosts stays in its shadow root', got.p.includes('r6-shadow-p-visible') && got.li.includes('r6-shadow-li-visible') && got.pself.includes('r6-pself-visible') && !got.lightLeak, JSON.stringify(got));
        check('R6-3 a <style> inside <math> cannot break out into markup', !got.spoof);
        check('R6 zero requests offline', reqs.length === 0, reqs.join(', '));
        await v.close();
      }
      await p.close();
    }
    {
      const p = await open(A + '/r6plain.html', []);
      const file = await exportFresh(p);
      check('R6-10.3 an SVG-namespace PLAINTEXT does not swallow the page', !!file && fs.readFileSync(file, 'utf8').includes('r6-after-plaintext'));
      await p.close();
    }
    for (const [page, what] of [['r6dup.html', 'eight #pagepin-root elements'], ['r6uri.html', 'a malformed sprite fragment']]) {
      const p = await open(A + '/' + page, []);
      const file = await exportFresh(p);
      check(`R6-10 ${what} do not crash the export`, !!file, JSON.stringify(await toastText(p)));
      await p.close();
    }
    // ---- Round 7 (verify 2026-12-19, P1-P7) ----
    {
      const thread = Array.from({ length: 40 }, (_, i) => ({ text: 'reply ' + i, author: 'R', createdAt: Date.now() }));
      const p = await open(A + '/r7.html', [...seedComment('#h', { replies: thread }), ...seedComment('#far', { id: 'bbb', n: 2, text: 'far one' })]);
      const file = await exportFresh(p);
      check('R7 export succeeds', !!file, JSON.stringify(await toastText(p)));
      if (file) {
        const html = fs.readFileSync(file, 'utf8');
        check('R7-P5 card-named fields are not exported', !/r7card4242/.test(html), (html.match(/r7card4242\w/g) || []).join(' '));
        check('R7-P6 escaped @namespace with a bad url() cannot hide a remote URL', !/r7-leak/.test(html));
        check('R7-P4 a </style> or SVG-style breakout cannot plant viewer markers', !/<div[^>]*id="r7fake2?"[^>]*data-pp-|<div[^>]*data-pp-[^>]*id="r7fake2?"/.test(html));
        check('R7-P7 a canvas exported as an image has alt text', /<img[^>]*id="cv"[^>]*alt=|<img[^>]*alt=[^>]*id="cv"/.test(html));
        const lum = (rgb) => { const [r, g, b] = rgb.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number).map((c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
        for (const w of [390, 768, 1280]) {
          const v = await ctx.newPage();
          await v.setViewportSize({ width: w, height: 800 });
          await v.goto('file://' + file);
          await v.waitForTimeout(500);
          if (w === 1280) {
            const ph = await v.evaluate(() => { const e = document.getElementById('emb'); const cs = getComputedStyle(e); return { c: cs.color, b: cs.backgroundColor }; });
            check('R7-P7 iframe placeholder text meets 4.5:1', ratio(ph.c, ph.b) >= 4.5, `${ph.c} on ${ph.b} = ${ratio(ph.c, ph.b).toFixed(2)}`);
          }
          await v.locator('.pin[data-id="aaa"], .pin').first().evaluate((n) => n.click());
          await v.waitForTimeout(400);
          const g = await v.evaluate(() => {
            const deep = (sel) => { const out = []; const walk = (r) => { r.querySelectorAll(sel).forEach((n) => out.push(n)); r.querySelectorAll('*').forEach((n) => n.shadowRoot && walk(n.shadowRoot)); }; walk(document); return out; };
            const pop = deep('.pop')[0], btn = deep('.open-btn')[0];
            const r = pop && pop.getBoundingClientRect();
            const b = btn && btn.getClientRects().length ? btn.getBoundingClientRect() : null;
            const hit = r && document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(40, r.height / 2));
            return { top: r && r.top, bottom: r && r.bottom, h: innerHeight, overlap: !!(r && b && b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top),
              popHidden: !!(hit && hit.id === 'pop'), emoji: !!(btn && /\u{1F4AC}/u.test(btn.textContent)), svg: !!(btn && btn.querySelector('svg')) };
          });
          check(`R7-P1 a 40-reply thread fits the viewport in the exported viewer at ${w}px`, g.bottom != null && g.top >= 0 && g.bottom <= g.h, JSON.stringify(g));
          check(`R7-P2 a captured page popover does not cover the viewer's popover at ${w}px`, g.bottom != null && !g.popHidden, JSON.stringify(g));
          if (w === 390) {
            check('R7-P3 at 390px the comments pill does not cover an open popover', !g.overlap, JSON.stringify(g));
            await v.locator('[data-act="close"]').first().evaluate((n) => n.click()).catch(() => {});
            await v.waitForTimeout(200);
            const pill = await v.evaluate(() => { const deep = (r) => r.querySelector('.open-btn') || [...r.querySelectorAll('*')].map((n) => n.shadowRoot && deep(n.shadowRoot)).find(Boolean); const b = deep(document); return b ? { emoji: /\u{1F4AC}/u.test(b.textContent), svg: !!b.querySelector('svg') } : null; });
            check('R7-P3 the comments pill uses an inline SVG icon, not an emoji', pill && !pill.emoji && pill.svg, JSON.stringify(pill));
          }
          if (w === 1280) {
            // The warning must render as a warning (not the muted grey of the lines around it) and meet 4.5:1 in both schemes.
            for (const scheme of ['light', 'dark']) {
              await v.emulateMedia({ colorScheme: scheme });
              await v.waitForTimeout(200);
              const wc = await v.evaluate(() => { const deep = (r, s) => r.querySelector(s) || [...r.querySelectorAll('*')].map((n) => n.shadowRoot && deep(n.shadowRoot, s)).find(Boolean); const e = deep(document, '.warn'), m = deep(document, '.panel .sub:not(.warn)'); if (!e || !m) return null; let bg = 'rgba(0, 0, 0, 0)', n = e; while (n && /rgba\(0, 0, 0, 0\)|transparent/.test(bg)) { bg = getComputedStyle(n).backgroundColor; n = n.parentElement || (n.getRootNode() && n.getRootNode().host); } return { c: getComputedStyle(e).color, m: getComputedStyle(m).color, bg }; });
              check(`R7-P7 the lost-asset line is a distinct warning colour meeting 4.5:1 (${scheme})`, !!wc && wc.c !== wc.m && ratio(wc.c, wc.bg) >= 4.5, wc ? `${wc.c} (muted ${wc.m}) on ${wc.bg} = ${ratio(wc.c, wc.bg).toFixed(2)}` : 'no .warn');
            }
          }
          await v.close();
        }
        const { v, reqs } = await offline(file);
        const fake = await v.evaluate(() => ['r7fake', 'r7fake2'].some((id) => { const e = document.getElementById(id); return e && (e.hasAttribute('data-pp-anchor') || e.matches(':popover-open')); }));
        check('R7-P4 no planted element is anchored or opened in the viewer', !fake);
        check('R7 zero requests offline', reqs.length === 0, reqs.join(', '));
        await v.close();
      }
      await p.close();
    }
  } finally {
    await ctx.close();
    for (const s of servers) s.close();
  }
  console.log(`\n${failures ? failures + ' FAILED' : 'ALL PASSED'} · artifacts in ${OUT}`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
