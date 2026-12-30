// Pin placement: leaving a view and coming back, inner scroll boxes, and pins under sticky elements.
// Run: NODE_PATH=$(npm root -g) node test/anchors.js   (SHOTS=<dir> also saves screenshots)
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { exportAndCollect } = require('./lib');

const EXT = path.resolve(__dirname, '../extension');
const A = 'http://127.0.0.1:18831';
const OUT = process.env.OUT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'pagepin-anchors-'));
let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra && !ok ? '  — ' + extra : ''}`); if (!ok) failures++; };

(async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(fs.readFileSync(path.join(__dirname, 'hostile-site/shell.html')));
  });
  await new Promise((r) => server.listen(18831, '127.0.0.1', r));
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true, executablePath: process.env.CHROME_PATH, acceptDownloads: true, viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  ctx.setDefaultTimeout(8000);
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const toggle = (url) => sw.evaluate(async (url) => { const tabs = await chrome.tabs.query({}); const t = tabs.filter((x) => x.url === url).pop(); await self.togglePagepin(t.id); }, url);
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
    // ---- R8: pins after leaving a view and coming back, and pins under sticky elements ----
    {
      const p = await ctx.newPage();
      await p.goto(A + '/shell.html');
      await toggle(A + '/shell.html');
      const ui = p.locator('#pagepin-root');
      await ui.locator('.bar').waitFor();
      const add = async (sel) => {
        if (!(await ui.locator('.capture').count())) await p.keyboard.press('c');
        const b = await p.locator(sel).first().boundingBox();
        await p.mouse.click(b.x + 12, b.y + b.height / 2);
        await ui.locator('textarea[data-field="draft"]').fill(sel);
        await ui.locator('textarea[data-field="draft"]').press('Control+Enter');
        await p.waitForTimeout(150);
        await p.keyboard.press('Escape');
      };
      await add('.view .card:nth-child(2) h3'); // 1: ordinary content
      await add('.view .card:nth-child(2) .ago'); // 2: its text changes on every mount
      await add('.view .filter'); // 3: on the sticky header
      const SEL = ['.card:nth-child(2) h3', '.card:nth-child(2) .ago', '.filter'];
      // Per pin: distance from its element's middle, hidden?, clip-path; after scrolling to y.
      const at = async (pg, hostSel, y) => {
        await pg.evaluate((y) => { [...document.querySelectorAll('.view')].find((v) => v.getClientRects().length).scrollTop = y; }, y);
        await pg.waitForTimeout(300);
        return pg.evaluate(([hostSel, SEL]) => {
          const view = [...document.querySelectorAll('.view')].find((v) => v.getClientRects().length);
          return [...document.querySelector(hostSel).shadowRoot.querySelectorAll('.pin[data-id]')].map((b, i) => {
            const r = view.querySelector(SEL[i]).getBoundingClientRect(), q = b.getBoundingClientRect(), cs = getComputedStyle(b);
            return { d: Math.round(q.bottom - (r.top + r.height / 2)), hidden: cs.visibility === 'hidden', clip: cs.clipPath };
          });
        }, [hostSel, SEL]);
      };
      const glued = (r) => r.length === 3 && r.every((x) => Math.abs(x.d) <= 2);
      const suite = async (label, pg, hostSel) => {
        const r0 = await at(pg, hostSel, 0), r1 = await at(pg, hostSel, 200), r2 = await at(pg, hostSel, 245);
        if (process.env.SHOTS) { await at(pg, hostSel, 200); await pg.screenshot({ path: path.join(process.env.SHOTS, label.replace(/ /g, '-') + '.png') }); }
        check(`${label}: pins stay on their elements as the inner box scrolls`, [r0, r1, r2].every(glued), JSON.stringify([r0, r1, r2].map((r) => r.map((x) => x.d))));
        check(`${label}: nothing is trimmed at rest`, r0.every((x) => !x.hidden && x.clip === 'none'), JSON.stringify(r0));
        check(`${label}: a pin passing under the sticky header is trimmed`, !!r1[0] && !r1[0].hidden && /inset/.test(r1[0].clip), JSON.stringify(r1));
        check(`${label}: a pin fully under the sticky header is hidden`, !!r2[0] && r2[0].hidden, JSON.stringify(r2));
        check(`${label}: the pin on the sticky header itself stays whole`, [r0, r1, r2].every((r) => r[2] && !r[2].hidden && r[2].clip === 'none'));
      };
      await suite('live', p, '#pagepin-root');
      await p.evaluate(() => { document.querySelector('.view').scrollTop = 0; go('b'); });
      await p.waitForTimeout(1300);
      check('the other view shows none of these pins', (await ui.locator('.pin[data-id]').count()) === 0);
      await p.evaluate(() => { setTimeout(() => history.back(), 0); });
      await p.waitForTimeout(1500);
      await suite('live after leaving and returning', p, '#pagepin-root');
      await ui.locator('.item, [data-act="panel"]').first().click();
      await ui.locator('.item').first().click();
      await p.waitForTimeout(900);
      const f = (await at(p, '#pagepin-root', await p.evaluate(() => [...document.querySelectorAll('.view')].find((v) => v.getClientRects().length).scrollTop)))[0];
      check('sidebar item brings a covered pin back out', !f.hidden, JSON.stringify(f));
      await p.keyboard.press('Escape');
      const file = await exportAndCollect(sw, p, OUT);
      const reply = (await offline(file)).v; // with PagePin installed, an export opens in reply mode
      await reply.locator('#pagepin-root .bar').waitFor();
      await suite('export in reply mode', reply, '#pagepin-root');
      await reply.close();
      await sw.evaluate(() => chrome.storage.local.set({ 'pagepin:autoOpenSnapshot': false }));
      const { v, errs } = await offline(file);
      await suite('export', v, '[data-pp-viewer-host="pins"]');
      check('export viewer has no errors', errs.length === 0, errs.join(';'));
      await v.close();
      await p.close();

      // A pin in a closed tab must not move to the look-alike control in the open one.
      const q = await ctx.newPage();
      await q.goto(A + '/shell.html?v=t');
      await q.evaluate(() => { const [m, y] = document.querySelectorAll('[role=tabpanel]'); m.hidden = false; y.hidden = true; m.scrollIntoView(); });
      await toggle(A + '/shell.html?v=t');
      const qu = q.locator('#pagepin-root');
      await qu.locator('.capture').waitFor();
      const ib = await q.locator('[role=tabpanel]:not([hidden]) i').boundingBox();
      await q.mouse.click(ib.x + 10, ib.y + 5);
      await qu.locator('textarea[data-field="draft"]').fill('t');
      await qu.locator('textarea[data-field="draft"]').press('Control+Enter');
      await q.evaluate(() => { const [m, y] = document.querySelectorAll('[role=tabpanel]'); m.hidden = true; y.hidden = false; y.style.marginTop = '-90px'; y.style.marginLeft = '400px'; });
      await q.waitForTimeout(1300);
      const jump = await q.evaluate(() => { const b = document.querySelector('#pagepin-root').shadowRoot.querySelector('.pin[data-id]').getBoundingClientRect(), i = document.querySelectorAll('[role=tabpanel] i')[1].getBoundingClientRect(); return Math.hypot(b.left - i.left, b.bottom - i.top); });
      check('a pin in a closed tab does not jump to the open tab', jump > 100, String(Math.round(jump)));
      await q.close();

      // Clicked on the scroll box itself (its padding), or the element was deleted: still scrolls with the content.
      const g = await ctx.newPage();
      await g.goto(A + '/shell.html?v=g');
      await toggle(A + '/shell.html?v=g');
      const gu = g.locator('#pagepin-root');
      await gu.locator('.capture').waitFor();
      const drift = async (label) => {
        const ys = [];
        for (const y of [0, 100]) {
          await g.evaluate((y) => { document.querySelector('.view').scrollTop = y; }, y);
          await g.waitForTimeout(300);
          ys.push(await g.evaluate(() => document.querySelector('#pagepin-root').shadowRoot.querySelector('.pin[data-id]').getBoundingClientRect().bottom));
        }
        check(label, Math.abs(ys[0] - ys[1] - 100) <= 2, JSON.stringify(ys));
        return ys[0];
      };
      const post = async (x, y) => {
        await g.mouse.click(x, y);
        await gu.locator('textarea[data-field="draft"]').fill('g');
        await gu.locator('textarea[data-field="draft"]').press('Control+Enter');
        await g.waitForTimeout(150);
      };
      await g.evaluate(() => { document.querySelector('.view').style.paddingLeft = '80px'; });
      await post(30, 400);
      const y0 = await drift('a pin on the scroll box background scrolls with the content');
      check('a pin on the scroll box background sits where it was clicked', Math.abs(y0 - 400) <= 2, String(y0));
      await gu.locator('.pin[data-id]').click();
      await gu.locator('[data-act="delete"]').click();
      await gu.locator('[data-act="confirm-delete"]').click();
      await g.evaluate(() => { document.querySelector('.view').scrollTop = 150; });
      await g.waitForTimeout(200);
      if (!(await gu.locator('.capture').count())) await g.keyboard.press('c');
      const h3 = await g.locator('.card:nth-child(4) h3').boundingBox();
      await post(h3.x + 5, h3.y + 5);
      await g.evaluate(() => { const c = document.querySelector('.card:nth-child(4)'); c.style.height = c.offsetHeight + 'px'; c.innerHTML = ''; });
      await g.waitForTimeout(900);
      const y1 = await drift('a pin whose element was deleted scrolls with the content');
      check('a pin whose element was deleted keeps its spot', Math.abs(y1 - 150 - (h3.y + 5)) <= 2, `${y1 - 150} vs ${h3.y + 5}`);
      await g.close();
    }
  } finally {
    await ctx.close();
    server.close();
  }
  console.log(`\n${failures ? failures + ' FAILED' : 'ALL PASSED'} · artifacts in ${OUT}`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
