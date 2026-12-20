// End-to-end: load the extension, drop + reply + resolve comments, export, then open the export offline.
// Run: NODE_PATH=$(npm root -g) node test/e2e.js
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { exportAndCollect } = require('./lib');

const EXT = path.resolve(__dirname, '../extension');
const SITE = path.resolve(__dirname, 'site');
const OUT = process.env.OUT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'pagepin-'));
const types = { '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml' };

function serve(port) {
  return new Promise((r) => {
    const s = http.createServer((req, res) => {
      const f = path.join(SITE, decodeURIComponent(req.url.split('?')[0]));
      if (!f.startsWith(SITE) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(res);
    }).listen(port, '127.0.0.1', () => r(s));
  });
}

let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); if (!ok) failures++; };

(async () => {
  const servers = [await serve(18791), await serve(18792)];
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true, executablePath: process.env.CHROME_PATH, acceptDownloads: true, viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  try {
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker');
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('http://127.0.0.1:18791/index.html');
    await page.fill('#name', 'typed value');

    const toggle = () => sw.evaluate(async (url) => {
      const [tab] = await chrome.tabs.query({ url });
      await self.togglePagepin(tab.id);
    }, 'http://127.0.0.1:18791/index.html');
    await toggle();

    const host = page.locator('#pagepin-root');
    const float = page.locator('#pagepin-root');
    await float.locator('.bar').waitFor();
    check('toolbar renders', await float.locator('.bar').isVisible());
    check('starts in comment mode with no comments', await float.locator('.capture').count() === 1);

    // Comment 1 on the headline
    const h1 = await page.locator('h1.title').boundingBox();
    await page.mouse.click(h1.x + 40, h1.y + 10);
    await host.locator('textarea[data-field="draft"]').fill('Headline is too loose — tighten tracking');
    await host.locator('textarea[data-field="draft"]').press('Control+Enter');
    check('comment 1 posted', await host.locator('.pin[data-id]').count() === 1);

    // Comment 2 on the image (still in comment mode)
    const pic = await page.locator('#pic').boundingBox();
    await page.mouse.click(pic.x + 60, pic.y + 40);
    await host.locator('textarea[data-field="draft"]').fill('Swap for <real> photo & check "quotes"');
    await host.locator('[data-act="post"]').click();
    check('comment 2 posted', await host.locator('.pin[data-id]').count() === 2);

    // Leave comment mode, open pin 1, reply + resolve
    await page.keyboard.press('c');
    check('C toggles comment mode off', await float.locator('.capture').count() === 0);
    await host.locator('.pin[data-id]').first().click();
    await host.locator('textarea[data-field="reply"]').fill('Agreed, will fix');
    await host.locator('[data-act="reply"]').click();
    await host.locator('[data-act="resolve"]').click();
    check('reply + resolve shows resolved pin', await host.locator('.pin.resolved').count() === 1);

    // Pin follows its anchor when layout shifts
    const before = await host.locator('.pin[data-id]').nth(1).boundingBox();
    const picBefore = (await page.locator('#pic').boundingBox()).y;
    await page.evaluate(() => { document.querySelector('main').insertAdjacentHTML('afterbegin', '<div style="height:100px"></div>'); });
    await page.waitForTimeout(1200);
    const after = await host.locator('.pin[data-id]').nth(1).boundingBox();
    const shift = (await page.locator('#pic').boundingBox()).y - picBefore;
    check('pin tracks anchor on reflow', shift > 50 && Math.abs(after.y - before.y - shift) < 2, `pin moved ${Math.round(after.y - before.y)}px, image moved ${Math.round(shift)}px`);

    // Persistence across reload
    await page.reload();
    await toggle();
    await float.locator('.bar').waitFor();
    check('comments persist across reload', await host.locator('.pin[data-id]').count() === 2);
    await page.fill('#name', 'typed value');

    // Panel
    await float.locator('[data-act="panel"]').click();
    check('panel lists both comments', await float.locator('.item').count() === 2);

    await page.screenshot({ path: path.join(OUT, 'live.png') });

    // Export
    const file = await exportAndCollect(sw, page, OUT);
    if (!file) throw new Error('no download');
    const html = fs.readFileSync(file, 'utf8');
    check('export downloaded', html.length > 1000, `${path.basename(file)} ${(html.length / 1024).toFixed(0)} KB`);
    check('no page scripts / handlers', !/onclick=|insertRule\(/.test(html) && (html.match(/<script/g) || []).length === 1);
    check('no extension UI in snapshot', !html.includes('id="pagepin-root"'));
    check('image inlined', /<img[^>]+id="pic"[^>]+src="data:image\/svg\+xml/.test(html) || /<img[^>]+src="data:image\/svg\+xml[^>]+id="pic"/.test(html));
    check('CSS-in-JS rule captured', html.includes('.jsrule'));
    check('cross-origin CSS captured', html.includes('.cross'));
    check('@import inlined', html.includes('letter-spacing: 3px'));
    check('css url() inlined', /\.hero[^}]+url\("data:image\/svg\+xml/.test(html));
    check('form value frozen', html.includes('value="typed value"'));
    check('canvas → img', /<img(?=[^>]+id="cv")[^>]+src="data:image\/png/.test(html));
    check('relative link absolutized', html.includes('href="http://127.0.0.1:18791/other.html"'));
    check('comment HTML escaped in data', !html.includes('<real>'));
    check('no external http refs left (except links)', !/(src|url\()["']?http/.test(html.replace(/<a [^>]*>/g, '')));
    check('no page errors on live page', errors.length === 0, errors.join('; '));

    // Open the export with the network OFF (standalone viewer, without auto-upgrading into the extension)
    for (const s of servers) s.close();
    await sw.evaluate(() => chrome.storage.local.set({ 'pagepin:autoOpenSnapshot': false }));
    const view = await ctx.newPage();
    const verrs = [];
    view.on('pageerror', (e) => verrs.push(e.message));
    const external = [];
    await view.route('**/*', (r) => { const u = r.request().url(); if (u.startsWith('file:') || u.startsWith('data:')) return r.continue(); external.push(u); r.abort(); });
    await view.goto('file://' + file);
    const vhosts = view.locator('div[style*="2147483647"]');
    const vhost = vhosts.nth(0), vfloat = vhosts.nth(1);
    await vhost.locator('.pin').first().waitFor();
    check('viewer shows 2 pins', await vhost.locator('.pin').count() === 2);
    check('viewer panel lists replies', (await vfloat.locator('.item').first().innerText()).includes('Agreed, will fix'));
    check('viewer escapes comment text', (await vfloat.locator('.item').nth(1).innerText()).includes('<real> photo & check "quotes"'));
    const vh1 = await view.locator('h1.title').boundingBox();
    const vpin = await vhost.locator('.pin').first().boundingBox();
    check('viewer pin sits on its anchor', Math.abs(vpin.x - (vh1.x + 40)) < 4 && Math.abs(vpin.y + vpin.height - (vh1.y + 10)) < 8, `pin ${Math.round(vpin.x)},${Math.round(vpin.y + vpin.height)} vs ${Math.round(vh1.x + 40)},${Math.round(vh1.y + 10)}`);
    check('styles applied offline (letter-spacing)', await view.locator('h1.title').evaluate((e) => getComputedStyle(e).letterSpacing) === '3px');
    check('styles applied offline (CSS-in-JS border)', await view.locator('.jsrule').evaluate((e) => getComputedStyle(e).borderTopWidth) === '7px');
    check('styles applied offline (cross-origin padding)', await view.locator('.cross').evaluate((e) => getComputedStyle(e).paddingTop) === '11px');
    await vhost.locator('.pin').nth(1).click();
    check('viewer pin opens thread', await vhost.locator('.pop').count() === 1);
    check('zero network requests from export', external.length === 0, external.join(', '));
    check('no viewer errors', verrs.length === 0, verrs.join('; '));
    await view.setViewportSize({ width: 1280, height: 800 });
    await view.screenshot({ path: path.join(OUT, 'export.png') });

    // Narrow viewport: pins still follow anchors in the export
    await view.setViewportSize({ width: 420, height: 800 });
    await view.waitForTimeout(300);
    const nh1 = await view.locator('h1.title').boundingBox();
    const npin = await vhost.locator('.pin').first().boundingBox();
    check('viewer pin follows anchor at 420px', npin.x >= nh1.x - 2 && npin.x <= nh1.x + nh1.width + 2);
  } finally {
    await ctx.close();
    for (const s of servers) s.close();
  }
  console.log(`\n${failures ? failures + ' FAILED' : 'ALL PASSED'} · artifacts in ${OUT}`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
