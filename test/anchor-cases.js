// Pins on awkward pages: backdrops, look-alike slides and tabs, clipping boxes, and list items that
// have to bring a pin back into view. Run: NODE_PATH=$(npm root -g) node test/anchor-cases.js
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { exportAndCollect } = require('./lib');

const EXT = path.resolve(__dirname, '../extension');
const PORT = 18832;
const OUT = process.env.OUT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'pagepin-anchor-cases-'));
let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra && !ok ? '  — ' + extra : ''}`); if (!ok) failures++; };

const lines = (n) => Array.from({ length: n }, (_, i) => `<p id="p${i}" style="height:20px;margin:20px 0">Line ${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${i} words</p>`).join('');
const doc = (css, body) => `<!doctype html><title>t</title><style>body{margin:0}${css}</style>${body}`;
const PAGES = {
  shell: fs.readFileSync(path.join(__dirname, 'hostile-site/shell.html'), 'utf8'),
  backdrop: doc('', `<div style="position:fixed;inset:0;z-index:0;background:linear-gradient(#eef,#fee)"></div><main style="position:relative;z-index:1;width:600px;margin:60px auto">${lines(40)}</main>`),
  hero: doc('', '<section style="position:sticky;top:0;height:400px;background:#234">Hero</section><section style="position:relative;z-index:1;background:#fff;margin:0 100px;height:2500px"><h2 id="h" style="margin:0;height:30px">Section title</h2></section>'),
  header: doc('', `<header style="position:sticky;top:0;height:60px;background:#fff">Head</header><main>${lines(60)}</main>`),
  clip: doc('html,body{height:100%}', `<div style="overflow-x:clip;height:100vh"><div>${lines(60)}</div></div>`),
  box: doc('', `<div style="height:100px">Above</div><div id="sc" style="height:400px;overflow:auto"><div>${lines(60)}</div></div>`),
  slides: doc('', '<div style="position:relative"><div class="slide"><h3>Plan 1 costs $10</h3><button>Choose</button></div><div class="slide" hidden style="padding:200px 0 0 500px"><h3>Plan 2 costs $20</h3><button>Choose</button></div></div>'),
  toggle: doc('', ['10', '100'].map((n, i) => `<div class="slide" ${i ? 'hidden style="padding:200px 0 0 500px"' : ''}><h3>Pro costs $${n}</h3><button>Choose</button><ul><li>Unlimited projects and comments for the whole team</li><li>Priority support by email and chat</li></ul></div>`).join('')),
  tabset: doc('', ['10', '100'].map((n, i) => `<div class="slide" role="tabpanel" ${i ? 'hidden style="padding:200px 0 0 500px"' : ''}><h3>Pro costs $${n}</h3><button>Choose</button><p>Unlimited projects and comments for the whole team</p></div>`).join('')),
  steps: doc('', '<div id="w"><div class="slide"><h3>Step 1 of 3</h3><p>Fill in the form below and press the button to carry on</p><button>Continue</button></div></div>'),
  panels: doc('', ['Invoice', 'Member'].map((n, i) => `<div class="slide" role="tabpanel" ${i ? 'hidden' : ''}><div class="sc" style="height:300px;overflow:auto"><div>${Array.from({ length: 30 }, (_, j) => `<p style="height:20px;margin:20px 0">${n} row ${j}</p>`).join('')}</div></div></div>`).join('')),
  sticky: doc('', `${lines(50)}<section><h2 id="st" style="position:sticky;top:0;height:40px;margin:0">Sticky heading</h2>${lines(50)}</section>`),
  zoomed: doc('html{zoom:1.5}', `<main>${lines(60)}</main>`),
  scripted: doc('html,body{height:100%;overflow:hidden}', `<div id="sc" style="height:600px;overflow:hidden"><div>${lines(80)}</div></div>`),
  disabled: doc('', '<div style="position:fixed;inset:0;z-index:0;background:linear-gradient(#eef,#fee)"></div><main style="position:relative;z-index:1;width:600px;margin:60px auto;height:2000px"><button id="d" style="margin:40px 0 0 500px;width:100px;height:30px">Save it</button></main>'),
  drawer: doc('html,body{height:100%;overflow:hidden}', '<div id="app" style="height:100vh;overflow:hidden;position:relative"><div style="height:50px">Top bar</div><button id="b" style="position:absolute;left:1150px;top:300px;width:100px">Buy now</button><div style="position:absolute;left:1280px;top:0;width:500px;height:1500px">drawer</div></div>'),
  overlay: doc('', `<main>${lines(40)}</main><div id="ov" hidden style="position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:50">Dialog</div>`),
};
const LIVE = '#pagepin-root', VIEW = '[data-pp-viewer-host="pins"]';

(async () => {
  const server = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(PAGES[new URL(q.url, 'http://x').pathname.slice(1)] || ''); });
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true, executablePath: process.env.CHROME_PATH, acceptDownloads: true, viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  ctx.setDefaultTimeout(8000);
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  await sw.evaluate(() => chrome.storage.local.set({ 'pagepin:autoOpenSnapshot': false }));

  const open = async (u, before) => {
    const p = await ctx.newPage(), url = `http://127.0.0.1:${PORT}/${u}`;
    await p.goto(url);
    if (before) await p.evaluate(before);
    await sw.evaluate(async (url) => { const t = (await chrome.tabs.query({})).filter((x) => x.url === url).pop(); await self.togglePagepin(t.id); }, url);
    p.ui = p.locator(LIVE);
    await p.ui.locator('.bar').waitFor();
    return p;
  };
  const pinAt = async (p, x, y) => {
    if (!(await p.ui.locator('.capture').count())) await p.keyboard.press('c');
    await p.mouse.click(x, y);
    await p.ui.locator('textarea[data-field="draft"]').fill('t');
    await p.ui.locator('textarea[data-field="draft"]').press('Control+Enter');
    await p.waitForTimeout(150);
    await p.keyboard.press('Escape');
    await p.waitForTimeout(150);
  };
  const box = (p, sel) => p.evaluate((sel) => { const e = [...document.querySelectorAll(sel)].find((x) => x.getClientRects().length), r = e.getBoundingClientRect(); return { x: r.left, y: r.top, r: r.right, b: r.bottom }; }, sel);
  const pin = async (p, host = LIVE) => {
    await p.waitForTimeout(300);
    return p.evaluate((host) => { const b = document.querySelector(host).shadowRoot.querySelector('.pin[data-id]'), r = b.getBoundingClientRect(), cs = getComputedStyle(b); return { x: Math.round(r.left), y: Math.round(r.bottom), hidden: cs.visibility === 'hidden', clip: cs.clipPath }; }, host);
  };
  const whole = (s) => !s.hidden && s.clip === 'none';
  const near = (s, x, y) => Math.hypot(s.x - x, s.y - y) <= 3;
  const exported = async (p) => { const f = await exportAndCollect(sw, p, OUT), v = await ctx.newPage(); await v.goto('file://' + f); await v.locator(VIEW).waitFor({ state: 'attached' }); return v; };
  const scroll = (p, sel, y) => p.evaluate(([sel, y]) => { const e = sel ? [...document.querySelectorAll(sel)].find((x) => x.getClientRects().length) : document.scrollingElement; e.scrollTop = y; }, [sel, y]);
  const clickItem = async (p) => {
    if (p.ui && !(await p.ui.locator('.item').count())) await p.ui.locator('[data-act="panel"]').first().click();
    await p.locator('.item').first().click();
    await p.waitForTimeout(900);
  };
  const S = JSON.stringify;

  const cases = {
    async backdrop() {
      const p = await open('backdrop'), b = await box(p, '#p3');
      await pinAt(p, b.r - 10, b.y + 10);
      check('a fixed backdrop behind the content does not hide pins', whole(await pin(p)), S(await pin(p)));
      const v = await exported(p);
      check('same in the export', whole(await pin(v, VIEW)));
    },
    async hero() {
      const p = await open('hero'), b = await box(p, '#h');
      await pinAt(p, b.x + 50, b.y + 10);
      await scroll(p, null, 200);
      check('a section sliding over a sticky hero keeps its pins', whole(await pin(p)), S(await pin(p)));
    },
    async header() {
      const p = await open('header'), b = await box(p, '#p5');
      await pinAt(p, b.x + 50, b.y + 10);
      await scroll(p, null, b.y + 10 - 75);
      const a = await pin(p);
      check('a pin is trimmed under a sticky header when the page itself scrolls', !a.hidden && /inset/.test(a.clip), S(a));
      await scroll(p, null, b.y + 10 - 30);
      check('and hidden once it is fully under', (await pin(p)).hidden);
    },
    async clip() {
      const p = await open('clip');
      await scroll(p, null, 1000);
      const b = await box(p, '#p30');
      await pinAt(p, b.x + 20, b.y + 10);
      check('overflow-x: clip does not hide pins below the box', whole(await pin(p)), S(await pin(p)));
    },
    async box() {
      const p = await open('box'), b = await box(p, '#p5');
      await pinAt(p, b.x + 20, b.y + 10);
      await scroll(p, '#sc', b.y + 10 - 60);
      check('a pin scrolled out of the top of its box is hidden', (await pin(p)).hidden, S(await pin(p)));
      await p.evaluate(() => { document.querySelector('#sc').style.height = '200px'; });
      await scroll(p, '#sc', 0);
      check('a pin past the bottom of its box is hidden', (await pin(p)).hidden, S(await pin(p)));
      await p.evaluate(() => { document.querySelector('#sc').style.height = '400px'; });
      await scroll(p, '#sc', 1000);
      await clickItem(p);
      const a = await pin(p);
      check('its list item brings it back into the box', whole(a) && a.y > 100 && a.y < 500, S(a));
    },
    async slides() {
      for (const page of ['slides', 'toggle']) {
        const p = await open(page), b = await box(p, '.slide button');
        await pinAt(p, b.x + 20, b.y + 10);
        await p.evaluate(() => { const [a, c] = document.querySelectorAll('.slide'); a.hidden = true; c.hidden = false; });
        await p.waitForTimeout(900);
        const n = await box(p, '.slide button'), s = await pin(p);
        check(`a pin stays off the look-alike button on the next slide (${page})`, !near(s, n.x + 20, n.y + 10), S([s, n]));
      }
    },
    async reopened() {
      // The other slide or tab was already showing when PagePin was turned on.
      for (const page of ['slides', 'tabset']) {
        const first = await open(page + '?again'), b = await box(first, '.slide button');
        await pinAt(first, b.x + 20, b.y + 10);
        await first.close();
        const p = await open(page + '?again', () => { const [a, c] = document.querySelectorAll('.slide'); a.hidden = true; c.hidden = false; });
        const n = await box(p, '.slide button'), s = await pin(p);
        check(`opened on another slide, a pin stays off its look-alike button (${page})`, !near(s, n.x + 20, n.y + 10), S([s, n]));
      }
    },
    async tabs() {
      const p = await open('shell?v=t');
      await p.evaluate(() => { const [m, y] = document.querySelectorAll('[role=tabpanel]'); m.hidden = false; y.hidden = true; m.scrollIntoView(); });
      const b = await box(p, '[role=tabpanel] i');
      await pinAt(p, b.x + 10, b.y + 5);
      await p.evaluate(() => { const [m, y] = document.querySelectorAll('[role=tabpanel]'); m.hidden = true; y.hidden = false; y.style.marginLeft = '400px'; m.querySelector('b').textContent = 'Plan monthly 2'; });
      await p.waitForTimeout(900);
      const n = await box(p, '[role=tabpanel] i'), s = await pin(p);
      check('a pin in a closed tab whose label changed does not jump tabs', !near(s, n.x + 10, n.y + 5), S([s, n]));
    },
    async returning() {
      // [what changed on return, target, scroll positions, must the pin be on the fresh element itself?]
      for (const [label, sel, ys, exact] of [['numbers changed', '.card:nth-child(2) h3', [0, 100], true], ['wording changed', '.card:nth-child(2) h3', [0, 100], false], ['inside an open tab panel', '[role=tabpanel] b', [1590, 1450], true]]) {
        const p = await open('shell?r=' + label.length);
        await scroll(p, '.view', ys[0]);
        const b = await box(p, sel);
        await pinAt(p, b.x + 12, b.y + 8);
        await p.evaluate(() => go('b'));
        await p.waitForTimeout(1300);
        await p.evaluate(() => { setTimeout(() => history.back(), 0); });
        await p.waitForTimeout(500);
        if (label === 'wording changed') await p.evaluate(() => { [...document.querySelectorAll('.view')].pop().querySelectorAll('.ago').forEach((e) => { e.textContent = 'updated just now'; }); });
        await p.waitForTimeout(1200);
        const off = [];
        for (const y of ys) { await scroll(p, '.view', y); const s = await pin(p), n = await box(p, sel); off.push([s.x - n.x - 12, s.y - n.y - 8].map(Math.round)); }
        check(`back on the page, ${label}: the pin is on its element while scrolling`, off.flat().every((d) => Math.abs(d) <= 2), S(off));
        if (exact) {
          const v = await exported(p);
          check(`back on the page, ${label}: the export pins the element itself`, await v.evaluate((sel) => { const a = document.querySelector('[data-pp-anchor]'); return !!a && a.matches(sel) && a.getClientRects().length > 0; }, sel));
          await v.close();
        }
        await p.close();
      }
    },
    async older() {
      // Comments saved before scroll-box offsets existed.
      const p = await open('box?older');
      await scroll(p, '#sc', 1000);
      const b = await box(p, '#p28');
      await pinAt(p, b.x + 20, b.y + 10);
      await sw.evaluate(async () => { const all = await chrome.storage.local.get(null); for (const k in all) if (all[k] && all[k].anchor) { delete all[k].anchor.sc; await chrome.storage.local.set({ [k]: all[k] }); } });
      await p.waitForTimeout(900);
      await p.evaluate(() => { const e = document.querySelector('#p28'); e.style.visibility = 'hidden'; e.style.cssText = 'width:0;height:0;margin:0 0 60px'; e.textContent = ''; });
      await p.waitForTimeout(900);
      const a = await pin(p);
      await scroll(p, '#sc', 950);
      const c = await pin(p);
      check('an older comment keeps its spot and scrolls after its element goes', near(a, b.x + 20, b.y + 10) && near(c, b.x + 20, b.y + 60), S([b, a, c]));
    },
    async steps() {
      const p = await open('steps'), b = await box(p, '.slide button');
      await pinAt(p, b.x + 20, b.y + 10);
      await p.evaluate(() => { const a = document.querySelector('.slide'), c = a.cloneNode(true); a.hidden = true; c.style.cssText = 'padding:200px 0 0 500px'; c.querySelector('h3').textContent = 'Step 2 of 3'; a.after(c); });
      await p.waitForTimeout(1200);
      const n = await box(p, '.slide button'), s = await pin(p);
      check('a pin stays off the same button on a step added later', !near(s, n.x + 20, n.y + 10), S([s, n]));
    },
    async refreshed() {
      // The page fades in an identical copy of a view and hides the old one, without navigating.
      const p = await open('shell?f=1'), sel = '.card:nth-child(2) h3', b = await box(p, sel);
      await pinAt(p, b.x + 12, b.y + 8);
      await p.evaluate(() => { const a = document.querySelector('.view'), c = a.cloneNode(true); a.after(c); setTimeout(() => { a.hidden = true; }, 300); });
      await p.waitForTimeout(1500);
      await scroll(p, '.view', 100);
      const s = await pin(p), n = await box(p, sel);
      check('a pin follows its view when the page swaps in an identical copy', near(s, n.x + 12, n.y + 8), S([s, n]));
    },
    async panels() {
      const p = await open('panels');
      await pinAt(p, 30, 190);
      await p.evaluate(() => { const [a, c] = document.querySelectorAll('.slide'); a.hidden = true; c.hidden = false; });
      await p.waitForTimeout(1200);
      const a = await pin(p);
      await scroll(p, '.sc', 60);
      check("a closed tab's pin does not scroll with the open tab", (await pin(p)).y === a.y, S([a, await pin(p)]));
    },
    async reveal() {
      for (const [page, sel, from] of [['sticky', '#st', null], ['zoomed', '#p50', null], ['scripted', '#p60', '#sc']]) {
        const p = await open(page);
        await p.evaluate((sel) => document.querySelector(sel).scrollIntoView({ block: 'center' }), sel);
        await p.waitForTimeout(200);
        const b = await box(p, sel);
        await pinAt(p, b.x + 20, b.y + 10);
        const v = page !== 'scripted' && await exported(p);
        for (const [label, pg, host] of [['live', p, LIVE], ...(v ? [['export', v, VIEW]] : [])]) {
          await scroll(pg, from, 0);
          await clickItem(pg);
          const s = await pin(pg, host);
          check(`${label}: a list item brings a far-off pin into view (${page})`, whole(s) && s.y > 30 && s.y < 790, S(s));
        }
      }
    },
    async disabled() {
      const p = await open('disabled'), b = await box(p, '#d');
      await pinAt(p, b.r - 10, b.y + 10);
      await p.evaluate(() => { document.querySelector('#d').style.pointerEvents = 'none'; });
      await p.waitForTimeout(1200);
      check('a disabled button over a backdrop keeps its pin', whole(await pin(p)), S(await pin(p)));
    },
    async drawer() {
      const p = await open('drawer'), b = await box(p, '#b');
      await pinAt(p, b.x + 20, b.y + 10);
      const v = await exported(p);
      await clickItem(v);
      check('a list item never shifts a layout the reader cannot scroll back', (await v.evaluate(() => document.querySelector('#app').scrollLeft)) === 0);
    },
    async overlay() {
      const p = await open('overlay'), b = await box(p, '#p5');
      await pinAt(p, b.x + 200, b.y + 10);
      await p.evaluate(() => { document.querySelector('#ov').hidden = false; });
      await p.waitForTimeout(1100);
      const live = await pin(p);
      check('an overlay covers the pins behind it', live.hidden, S(live));
      const v = await exported(p);
      await clickItem(v);
      check('an export with an overlay open can still show the pin from the list', whole(await pin(v, VIEW)));
    },
    async gaps() {
      const p = await open('shell?g=1');
      await p.evaluate(() => { document.querySelector('.view').style.paddingLeft = '80px'; });
      await pinAt(p, 30, 300);
      const v = await exported(p);
      for (const [label, pg, host] of [['live', p, LIVE], ['export', v, VIEW]]) {
        await scroll(pg, '.view', 1200);
        await clickItem(pg);
        const s = await pin(pg, host);
        check(`${label}: a list item reaches a pin on the scroll box background`, whole(s) && s.y > 40 && s.y < 800, S(s));
      }
    },
  };
  try {
    const only = process.argv.slice(2);
    for (const [name, run] of Object.entries(cases)) {
      if (only.length && !only.includes(name)) continue;
      try { await run(); } catch (e) { check(name + ' ran', false, e.message.slice(0, 300)); }
      for (const pg of ctx.pages().slice(1)) await pg.close();
    }
  } finally {
    await ctx.close();
    server.close();
  }
  console.log(`\n${failures ? failures + ' FAILED' : 'ALL PASSED'} · artifacts in ${OUT}`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
