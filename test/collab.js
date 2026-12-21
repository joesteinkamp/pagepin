// Collaborative round-trip & v2 metadata suite:
// - install onboarding & settings (userId, name, autoOpenSnapshot)
// - "Me" vs teammate author display across Alice (r1) -> Bob (auto-reply + r2) -> Alice (r2)
// - single HTML comment metadata (pagepin:v2), breakout escaping, offline viewer
// - two-tab concurrency on same snapshot, ownership-gated deletes, viewer attach/detach
// - spoofed live page, cross-origin bucket isolation, javascript: URL defense, autoOpen off
// Run: CHROME_PATH=... NODE_PATH=$(npm root -g) node test/collab.js
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { exportAndCollect } = require('./lib');

const EXT = path.resolve(__dirname, '../extension');
const SITE = path.resolve(__dirname, 'site');
const OUT = process.env.OUT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'pagepin-collab-'));
const types = { '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml' };

const served = new Map();
function serveSite(port) {
  return new Promise((r) => {
    const s = http.createServer((req, res) => {
      const f = path.join(SITE, decodeURIComponent(req.url.split('?')[0]));
      if (!f.startsWith(SITE) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(res);
    }).listen(port, '127.0.0.1', () => r(s));
  });
}
function serveExports(port, host = '127.0.0.1') {
  return new Promise((r) => {
    const s = http.createServer((req, res) => {
      const name = decodeURIComponent(req.url.split('?')[0]).replace(/^\//, '');
      const html = served.get(name);
      if (html === undefined) { res.writeHead(404); return res.end('nf'); }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    }).listen(port, host, () => r(s));
  });
}

function extractMeta(html) {
  const m = html.match(/<!-- pagepin:v2 ([\s\S]*?) --><script>/);
  if (!m) return null;
  return { raw: m[1], data: JSON.parse(m[1]) };
}

let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); if (!ok) failures++; };

async function launchProfile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-prof-'));
  const ctx = await chromium.launchPersistentContext(dir, {
    channel: 'chromium', headless: true, executablePath: process.env.CHROME_PATH, acceptDownloads: true,
    viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  return { ctx, sw, dir };
}

(async () => {
  const servers = [await serveSite(18911), await serveExports(18912, '127.0.0.1'), await serveExports(18913, '127.0.0.1')];
  const alice = await launchProfile();
  const bob = await launchProfile();
  try {
    const toggle = (sw, url) => sw.evaluate(async (u) => {
      const tabs = await chrome.tabs.query({});
      const t = tabs.filter((x) => x.url === u).pop();
      await self.togglePagepin(t.id);
    }, url);

    // ---- 1. Install onboarding & Settings ----
    await alice.sw.evaluate(() => new Promise((r) => setTimeout(r, 400)));
    const welcomePage = alice.ctx.pages().find((p) => p.url().includes('options.html?welcome=1'));
    check('onInstalled opens options.html?welcome=1', !!welcomePage, alice.ctx.pages().map((p) => p.url()).join(', '));
    const aliceOpts = welcomePage || await alice.ctx.newPage();
    if (!welcomePage) await aliceOpts.goto(`chrome-extension://${new URL(alice.sw.url()).host}/options.html?welcome=1`);
    await aliceOpts.locator('#author').waitFor();
    check('welcome heading shown on install', (await aliceOpts.locator('#heading').innerText()).includes('Welcome'));
    await aliceOpts.fill('#author', 'Alice');
    await aliceOpts.click('#save-btn');
    await aliceOpts.waitForTimeout(200);
    await aliceOpts.reload();
    await aliceOpts.locator('#author').waitFor();
    check('settings name persists across reload', await aliceOpts.locator('#author').inputValue() === 'Alice');
    const aliceStore = await alice.sw.evaluate(() => chrome.storage.local.get(['pagepin:userId', 'pagepin:author', 'pagepin:autoOpenSnapshot']));
    check('userId & autoOpenSnapshot initialized', /^u_[0-9a-f]{24}$/.test(aliceStore['pagepin:userId'] || '') && aliceStore['pagepin:autoOpenSnapshot'] === true, JSON.stringify(aliceStore));

    // ---- 2. Alice comments with breakout payload & exports r1 ----
    const siteUrl = 'http://127.0.0.1:18911/index.html';
    const ap = await alice.ctx.newPage();
    await ap.goto(siteUrl);
    await toggle(alice.sw, siteUrl);
    await ap.locator('#pagepin-root .bar').waitFor();
    const h1 = await ap.locator('h1.title').boundingBox();
    await ap.mouse.click(h1.x + 40, h1.y + 10);
    const payload = 'Fix --> --!> </script> <real> spacing';
    await ap.locator('#pagepin-root textarea[data-field="draft"]').fill(payload);
    await ap.keyboard.press('Control+Enter');
    await ap.waitForTimeout(200);
    await ap.locator('#pagepin-root .pin[data-id]').first().click();
    const aliceNameShown = await ap.locator('#pagepin-root .pop .name').first().innerText();
    check('Alice sees own live comment as "Me"', aliceNameShown === 'Me', aliceNameShown);
    await ap.locator('#pagepin-root [data-act="close"]').click();

    const r1File = await exportAndCollect(alice.sw, ap, OUT);
    const r1Html = fs.readFileSync(r1File, 'utf8');
    const r1Meta = extractMeta(r1Html);
    check('r1 has strictly one pagepin:v2 comment right before script', !!r1Meta);
    check('r1 breakout payload escaped cleanly inside comment', !!r1Meta && !r1Meta.raw.includes('-->') && !r1Meta.raw.includes('<real>') && !r1Meta.raw.includes('</script>'));
    check('r1 script carries no duplicated comment payload', (r1Html.match(/<script>([\s\S]*?)<\/script>/) || ['', ''])[1].includes(payload) === false);
    check('r1 metadata schema v2 fields valid', !!r1Meta && r1Meta.data.v === 2 && r1Meta.data.revision === 1 && r1Meta.data.parentExportId === null && r1Meta.data.comments[0].author === 'Alice' && r1Meta.data.comments[0].authorId === aliceStore['pagepin:userId'] && r1Meta.data.comments[0].text === payload, JSON.stringify(r1Meta && r1Meta.data.comments[0]));
    check('r1 has strictly one <script> tag', (r1Html.match(/<script/gi) || []).length === 1);

    // ---- 3. Standalone offline viewer (file://) ----
    await alice.sw.evaluate(() => chrome.storage.local.set({ 'pagepin:autoOpenSnapshot': false }));
    const offPage = await alice.ctx.newPage();
    const offReqs = [];
    await offPage.route('**/*', (r) => { const u = r.request().url(); if (u.startsWith('file:') || u.startsWith('data:')) return r.continue(); offReqs.push(u); r.abort(); });
    await offPage.goto('file://' + r1File);
    const vFloat = offPage.locator('[data-pp-viewer-host="float"]');
    await vFloat.locator('.panel').waitFor();
    check('standalone viewer shows "Alice" (not "Me")', (await vFloat.locator('.item .meta').first().innerText()).includes('Alice'));
    check('standalone viewer removes its own script', await offPage.evaluate(() => document.scripts.length === 0));
    check('standalone viewer shows file:// reply hint', (await vFloat.locator('.foot').innerText()).includes('Allow access to file URLs'));
    check('standalone viewer makes zero network requests', offReqs.length === 0, offReqs.join(', '));
    await offPage.close();
    await alice.sw.evaluate(() => chrome.storage.local.set({ 'pagepin:autoOpenSnapshot': true }));

    // ---- 4. Bob (different profile/userId) opens r1 over HTTP -> auto-upgrade ----
    await bob.sw.evaluate(() => chrome.storage.local.set({ 'pagepin:author': 'Bob' }));
    const bobStore = await bob.sw.evaluate(() => chrome.storage.local.get(['pagepin:userId', 'pagepin:author']));
    check('Bob has distinct userId from Alice', bobStore['pagepin:userId'] !== aliceStore['pagepin:userId']);

    served.set('r1.html', r1Html);
    const r1Url = 'http://127.0.0.1:18912/r1.html';
    const bp = await bob.ctx.newPage();
    await bp.goto(r1Url);
    await bp.locator('#pagepin-root .bar').waitFor({ timeout: 10000 });
    check('Bob auto-activates into reply mode', await bp.locator('#pagepin-root .capture').count() === 0 && await bp.locator('#pagepin-root .panel').isVisible());
    check('viewer hosts detached cleanly (no duplicate UI)', await bp.locator('[data-pp-viewer-host]').count() === 0 && await bp.locator('#pagepin-root .pin[data-id]').count() === 1);
    check('export button reads "Export updated HTML"', (await bp.locator('#pagepin-root [data-act="export"]').innerText()).includes('Export updated HTML'));

    await bp.locator('#pagepin-root .pin[data-id]').first().click();
    check('Bob sees Alice comment as "Alice"', (await bp.locator('#pagepin-root .pop .name').first().innerText()) === 'Alice');
    check('Bob cannot delete Alice thread (trash hidden)', await bp.locator('#pagepin-root .pop [data-act="delete"]').count() === 0);

    await bp.locator('#pagepin-root textarea[data-field="reply"]').fill('Bob reply 1');
    await bp.locator('#pagepin-root [data-act="reply"]').click();
    await bp.waitForTimeout(200);
    check('Bob sees own reply as "Me"', (await bp.locator('#pagepin-root .pop .name').nth(1).innerText()) === 'Me');
    check('Bob sees delete-reply on own reply only (not Alice root)', await bp.locator('#pagepin-root .pop [data-act="delete-reply"]').count() === 1 && await bp.locator('#pagepin-root .pop .msg').first().locator('[data-act="delete-reply"]').count() === 0);

    await bp.locator('#pagepin-root textarea[data-field="reply"]').fill('Bob temp reply');
    await bp.locator('#pagepin-root [data-act="reply"]').click();
    await bp.waitForTimeout(150);
    check('Bob sees 2 delete-reply buttons after second reply', await bp.locator('#pagepin-root .pop [data-act="delete-reply"]').count() === 2);
    await bp.locator('#pagepin-root .pop [data-act="delete-reply"]').nth(1).click();
    await bp.locator('#pagepin-root .pop [data-act="cancel-delete-reply"]').click();
    check('cancel-delete-reply keeps Bob temp reply', (await bp.locator('#pagepin-root .pop .body').allInnerTexts()).includes('Bob temp reply'));
    await bp.locator('#pagepin-root .pop [data-act="delete-reply"]').nth(1).click();
    await bp.locator('#pagepin-root .pop [data-act="confirm-delete-reply"]').click();
    await bp.waitForTimeout(200);
    const bobAfterDel = await bp.locator('#pagepin-root .pop .body').allInnerTexts();
    check('confirm-delete-reply removes Bob temp reply and keeps Bob reply 1', !bobAfterDel.includes('Bob temp reply') && bobAfterDel.includes('Bob reply 1'), JSON.stringify(bobAfterDel));

    // Bob resolves comment #1
    await bp.locator('#pagepin-root [data-act="resolve"]').click();
    await bp.waitForTimeout(150);
    check('Bob resolves Alice comment', await bp.locator('#pagepin-root .pin.resolved').count() === 1);

    // ---- 5. Two-tab concurrency on same snapshot (Bob tab A + tab B) ----
    const bp2 = await bob.ctx.newPage();
    await bp2.goto(r1Url);
    await bp2.locator('#pagepin-root .bar').waitFor({ timeout: 10000 });
    await bp2.locator('#pagepin-root .pin[data-id]').first().click();
    // Tab A adds reply while Tab B adds another reply + reopens
    await Promise.all([
      (async () => {
        await bp.locator('#pagepin-root textarea[data-field="reply"]').fill('From tab A');
        await bp.locator('#pagepin-root [data-act="reply"]').click();
      })(),
      (async () => {
        await bp2.locator('#pagepin-root textarea[data-field="reply"]').fill('From tab B');
        await bp2.locator('#pagepin-root [data-act="reply"]').click();
        await bp2.locator('#pagepin-root [data-act="resolve"]').click();
      })(),
    ]);
    await bp.waitForTimeout(500);
    await bp2.waitForTimeout(500);
    const msgsA = await bp.locator('#pagepin-root .pop .body').allInnerTexts();
    const msgsB = await bp2.locator('#pagepin-root .pop .body').allInnerTexts();
    const resA = await bp.locator('#pagepin-root .pin.resolved').count();
    const resB = await bp2.locator('#pagepin-root .pin.resolved').count();
    check('two-tab concurrency keeps all replies on both tabs', msgsA.includes('Bob reply 1') && msgsA.includes('From tab A') && msgsA.includes('From tab B') && msgsB.includes('From tab A') && msgsB.includes('From tab B') && !msgsB.includes('Bob temp reply'), JSON.stringify({ msgsA, msgsB }));
    check('two-tab concurrency converges on resolved state', resA === resB, `resA=${resA} resB=${resB}`);

    // Concurrent reply delete in Tab A + reply add in Tab B
    await bp.locator('#pagepin-root textarea[data-field="reply"]').fill('Race del reply');
    await bp.locator('#pagepin-root [data-act="reply"]').click();
    await bp2.locator('#pagepin-root .msg', { hasText: 'Race del reply' }).waitFor({ timeout: 5000 });
    await bp.locator('#pagepin-root .msg', { hasText: 'Race del reply' }).locator('[data-act="delete-reply"]').click();
    await Promise.all([
      bp.locator('#pagepin-root .msg', { hasText: 'Race del reply' }).locator('[data-act="confirm-delete-reply"]').click(),
      (async () => {
        await bp2.locator('#pagepin-root textarea[data-field="reply"]').fill('Race add reply');
        await bp2.locator('#pagepin-root [data-act="reply"]').click();
      })(),
    ]);
    await bp.waitForTimeout(500);
    await bp2.waitForTimeout(500);
    const raceMsgsA = await bp.locator('#pagepin-root .pop .body').allInnerTexts();
    const raceMsgsB = await bp2.locator('#pagepin-root .pop .body').allInnerTexts();
    check('concurrent reply delete and add converge on both tabs', !raceMsgsA.includes('Race del reply') && !raceMsgsB.includes('Race del reply') && raceMsgsA.includes('Race add reply') && raceMsgsB.includes('Race add reply'), JSON.stringify({ raceMsgsA, raceMsgsB }));
    // Clean up 'Race add reply' so r2 carries the expected 3 replies
    await bp.locator('#pagepin-root .msg', { hasText: 'Race add reply' }).locator('[data-act="delete-reply"]').click();
    await bp.locator('#pagepin-root .msg', { hasText: 'Race add reply' }).locator('[data-act="confirm-delete-reply"]').click();
    await bp.waitForTimeout(250);
    await bp2.close();

    // Bob drops new comment #2
    await bp.locator('#pagepin-root [data-act="close"]').click();
    await bp.keyboard.press('c');
    const pic = await bp.locator('#pic').boundingBox();
    await bp.mouse.click(pic.x + 30, pic.y + 30);
    await bp.locator('#pagepin-root textarea[data-field="draft"]').fill('Bob new pin');
    await bp.keyboard.press('Control+Enter');
    await bp.waitForTimeout(200);
    await bp.locator('#pagepin-root .pin[data-id]').nth(1).click();
    check('Bob sees own new pin as "Me" with delete button', (await bp.locator('#pagepin-root .pop .name').first().innerText()) === 'Me' && await bp.locator('#pagepin-root .pop [data-act="delete"]').count() === 1);
    await bp.locator('#pagepin-root [data-act="close"]').click();

    // Bob exports r2 (capture the suggested filename passed to chrome.downloads.download, since
    // Playwright's headless download dir renames completed files to UUIDs without .html)
    await bob.sw.evaluate(() => {
      self.__lastDownloadFilename = null;
      const orig = chrome.downloads.download.bind(chrome.downloads);
      chrome.downloads.download = (opts, ...rest) => { self.__lastDownloadFilename = opts && opts.filename; return orig(opts, ...rest); };
    });
    const r2File = await exportAndCollect(bob.sw, bp, OUT);
    const r2Name = await bob.sw.evaluate(() => self.__lastDownloadFilename || '');
    const r2Html = fs.readFileSync(r2File, 'utf8');
    const r2Meta = extractMeta(r2Html);
    const r2Markup = r2Html.replace(/<script>[\s\S]*?<\/script>/i, '');
    check('r2 filename includes original host and -r2-', /^pagepin-127\.0\.0\.1-r2-/.test(r2Name), r2Name);
    check('r2 preserves provenance and increments revision', !!r2Meta && r2Meta.data.snapshotId === r1Meta.data.snapshotId && r2Meta.data.revision === 2 && r2Meta.data.parentExportId === r1Meta.data.exportId && r2Meta.data.url === r1Meta.data.url && r2Meta.data.capturedAt === r1Meta.data.capturedAt && r2Meta.data.viewport.w === r1Meta.data.viewport.w && r2Meta.data.dropped === r1Meta.data.dropped && r2Meta.data.updatedBy === 'Bob', JSON.stringify(r2Meta && { snap: r2Meta.data.snapshotId, rev: r2Meta.data.revision, parent: r2Meta.data.parentExportId, url: r2Meta.data.url, by: r2Meta.data.updatedBy }));
    check('r2 contains no leaked viewer host elements', !r2Markup.includes('data-pp-viewer-host'));
    check('r2 carries all 2 comments and 3 replies', !!r2Meta && r2Meta.data.comments.length === 2 && r2Meta.data.comments[0].replies.length === 3);

    // ---- 6. Alice opens r2 -> round-trip identity & quit restores viewer ----
    served.set('r2.html', r2Html);
    const ap2 = await alice.ctx.newPage();
    await ap2.goto('http://127.0.0.1:18912/r2.html');
    await ap2.locator('#pagepin-root .bar').waitFor({ timeout: 10000 });
    await ap2.locator('#pagepin-root .pin[data-id]').first().click();
    const aliceR2Names1 = await ap2.locator('#pagepin-root .pop .name').allInnerTexts();
    check('Alice opens r2: own comment "Me" + Bob replies "Bob"', aliceR2Names1[0] === 'Me' && aliceR2Names1.slice(1).every((n) => n === 'Bob') && await ap2.locator('#pagepin-root .pop [data-act="delete"]').count() === 1, JSON.stringify(aliceR2Names1));
    check('Alice cannot delete Bob replies on her own thread', await ap2.locator('#pagepin-root .pop [data-act="delete-reply"]').count() === 0);
    await ap2.locator('#pagepin-root .pin[data-id]').nth(1).click();
    check('Alice opens r2: Bob comment #2 shows "Bob" with delete hidden', (await ap2.locator('#pagepin-root .pop .name').first().innerText()) === 'Bob' && await ap2.locator('#pagepin-root .pop [data-act="delete"]').count() === 0);
    await ap2.locator('#pagepin-root textarea[data-field="reply"]').fill('Alice reply on Bob thread');
    await ap2.locator('#pagepin-root [data-act="reply"]').click();
    await ap2.waitForTimeout(200);
    check('Alice can see delete-reply on her own reply on Bob thread', await ap2.locator('#pagepin-root .pop [data-act="delete-reply"]').count() === 1);
    await ap2.locator('#pagepin-root .pop [data-act="delete-reply"]').click();
    await ap2.locator('#pagepin-root .pop [data-act="confirm-delete-reply"]').click();
    await ap2.waitForTimeout(200);
    check('Alice deletes own reply leaving Bob thread intact with 0 replies', await ap2.locator('#pagepin-root .pop .msg').count() === 1 && (await ap2.locator('#pagepin-root .pop .body').first().innerText()) === 'Bob new pin');
    await ap2.locator('#pagepin-root [data-act="quit"]').click();
    await ap2.waitForTimeout(300);
    check('closing PagePin restores standalone viewer cleanly', await ap2.locator('#pagepin-root').count() === 0 && await ap2.locator('[data-pp-viewer-host="pins"]').count() === 1 && await ap2.locator('[data-pp-viewer-host="float"]').count() === 1);
    await ap2.close();

    // ---- 6b. Bob opens r2, deletes baked-in reply from r1, reloads, and exports r3 ----
    const bp3 = await bob.ctx.newPage();
    await bp3.goto('http://127.0.0.1:18912/r2.html');
    await bp3.locator('#pagepin-root .bar').waitFor({ timeout: 10000 });
    await bp3.locator('#pagepin-root .pin[data-id]').first().click();
    check('Bob sees delete-reply on baked-in replies in r2', await bp3.locator('#pagepin-root .pop [data-act="delete-reply"]').count() === 3);
    const deletedReplyId = await bp3.locator('#pagepin-root .msg', { hasText: 'From tab A' }).getAttribute('data-rid');
    await bp3.locator('#pagepin-root .msg', { hasText: 'From tab A' }).locator('[data-act="delete-reply"]').click();
    await bp3.locator('#pagepin-root .msg', { hasText: 'From tab A' }).locator('[data-act="confirm-delete-reply"]').click();
    await bp3.waitForTimeout(250);
    await bp3.reload();
    await bp3.locator('#pagepin-root .bar').waitFor({ timeout: 10000 });
    await bp3.locator('#pagepin-root .pin[data-id]').first().click();
    const r2AfterReloadMsgs = await bp3.locator('#pagepin-root .pop .body').allInnerTexts();
    check('deleted baked-in reply stays deleted across reload', !r2AfterReloadMsgs.includes('From tab A') && r2AfterReloadMsgs.includes('Bob reply 1') && r2AfterReloadMsgs.includes('From tab B'), JSON.stringify(r2AfterReloadMsgs));
    const r3File = await exportAndCollect(bob.sw, bp3, OUT);
    const r3Meta = extractMeta(fs.readFileSync(r3File, 'utf8'));
    const r3CommentId = r3Meta && r3Meta.data.comments[0] && r3Meta.data.comments[0].id;
    const r3TombKey = r3CommentId && deletedReplyId ? 'r:' + r3CommentId + ':' + deletedReplyId : '';
    check('r3 removes deleted reply and keeps its tombstone', !!r3Meta && r3Meta.data.revision === 3 && r3Meta.data.comments[0].replies.length === 2 && r3Meta.data.comments[0].replies.every((r) => r.text !== 'From tab A') && !!r3TombKey && Number(r3Meta.data.tombstones[r3TombKey]) > 0, JSON.stringify(r3Meta && { rev: r3Meta.data.revision, replies: r3Meta.data.comments[0].replies.map((r) => r.text), deletedReplyId, r3TombKey, tomb: r3Meta.data.tombstones[r3TombKey] }));
    await bp3.close();

    // ---- 7. Security & auto-open toggle edge cases ----
    // 7a. Spoofed live page (has data-pagepin-snapshot + v2 comment, but live script / no CSP)
    const spoofLive = `<!DOCTYPE html><html data-pagepin-snapshot=""><head><meta charset="utf-8"><title>spoof</title></head><body><h1>Spoof</h1><script>window.__live=1;</script><!-- pagepin:v2 ${JSON.stringify(r1Meta.data)} --></body></html>`;
    served.set('spoof-live.html', spoofLive);
    const sp1 = await bob.ctx.newPage();
    await sp1.goto('http://127.0.0.1:18912/spoof-live.html');
    await sp1.waitForTimeout(700);
    check('hostile live page does NOT auto-activate', await sp1.locator('#pagepin-root').count() === 0);
    await sp1.close();

    // 7b. Cross-origin spoof copying r1 snapshotId/exportId cannot read/pollute r1 bucket or live storage
    served.set('spoof-xo.html', r1Html);
    const sp2 = await bob.ctx.newPage();
    await sp2.goto('http://localhost:18913/spoof-xo.html');
    await sp2.locator('#pagepin-root .bar').waitFor({ timeout: 10000 });
    await sp2.locator('#pagepin-root .pin[data-id]').first().click();
    const xoMsgs = await sp2.locator('#pagepin-root .pop .body').allInnerTexts();
    const bobAll = await bob.sw.evaluate(() => chrome.storage.local.get(null));
    const liveKeysForSite = Object.keys(bobAll).filter((k) => k.startsWith('pagepin:c:') && bobAll[k] && bobAll[k].page && bobAll[k].page.includes('18911'));
    check('cross-origin copy cannot read r1 origin bucket', !xoMsgs.includes('From tab A') && !xoMsgs.includes('Bob reply 1'), JSON.stringify(xoMsgs));
    check('snapshot auto-activation never writes to live page storage', liveKeysForSite.length === 0, JSON.stringify(liveKeysForSite));
    await sp2.close();

    // 7c. Tampered javascript: URL in metadata comment never becomes an <a href>
    const badMeta = { ...r1Meta.data, url: 'javascript:alert(1)' };
    const badHtml = r1Html.replace(/<!-- pagepin:v2 [\s\S]*? --><script>/, `<!-- pagepin:v2 ${JSON.stringify(badMeta).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/--/g, '\\u002d\\u002d')} --><script>`);
    served.set('bad-url.html', badHtml);
    const sp3 = await alice.ctx.newPage();
    await sp3.goto('http://127.0.0.1:18912/bad-url.html');
    await sp3.locator('#pagepin-root .bar').waitFor({ timeout: 10000 });
    const badHrefExt = await sp3.locator('#pagepin-root a[href^="javascript" i]').count();
    await sp3.locator('#pagepin-root [data-act="quit"]').click();
    await sp3.waitForTimeout(300);
    const badHrefView = await sp3.locator('[data-pp-viewer-host="float"] a[href^="javascript" i]').count();
    check('javascript: URL in metadata never renders clickable link (extension or viewer)', badHrefExt === 0 && badHrefView === 0, `ext=${badHrefExt} viewer=${badHrefView}`);
    await sp3.close();

    // 7d. autoOpenSnapshot = false skips auto-activation and sets badge
    await bob.sw.evaluate(() => chrome.storage.local.set({ 'pagepin:autoOpenSnapshot': false }));
    const sp4 = await bob.ctx.newPage();
    await sp4.goto(r1Url);
    await sp4.waitForTimeout(700);
    const badgeText = await bob.sw.evaluate(async (u) => {
      const tabs = await chrome.tabs.query({});
      const t = tabs.filter((x) => x.url === u).pop();
      return chrome.action.getBadgeText({ tabId: t.id });
    }, r1Url);
    check('autoOpenSnapshot=false prevents auto-activation and sets badge', await sp4.locator('#pagepin-root').count() === 0 && await sp4.locator('[data-pp-viewer-host="float"]').count() === 1 && badgeText === '1', `badge=${badgeText}`);
    await sp4.close();

    // 7e. Unattributed reply (authorId: null) in snapshot cannot be deleted
    const unattrMeta = JSON.parse(JSON.stringify(r1Meta.data));
    unattrMeta.exportId = 'exp_unattr_reply_test_01';
    unattrMeta.comments[0].replies = [{ id: 'r_unattr_1', text: 'Legacy reply', author: 'Someone', authorId: null, createdAt: Date.now() }];
    const unattrHtml = r1Html.replace(/<!-- pagepin:v2 [\s\S]*? --><script>/, `<!-- pagepin:v2 ${JSON.stringify(unattrMeta).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/--/g, '\\u002d\\u002d')} --><script>`);
    served.set('unattr-reply.html', unattrHtml);
    const sp5 = await alice.ctx.newPage();
    await sp5.goto('http://127.0.0.1:18912/unattr-reply.html');
    await sp5.locator('#pagepin-root .bar').waitFor({ timeout: 10000 });
    await sp5.locator('#pagepin-root .pin[data-id]').first().click();
    check('unattributed reply in snapshot cannot be deleted', await sp5.locator('#pagepin-root .pop .msg').count() === 2 && await sp5.locator('#pagepin-root .pop [data-act="delete-reply"]').count() === 0);
    await sp5.close();
  } finally {
    await alice.ctx.close();
    await bob.ctx.close();
    fs.rmSync(alice.dir, { recursive: true, force: true });
    fs.rmSync(bob.dir, { recursive: true, force: true });
    for (const s of servers) s.close();
  }
  console.log(`\n${failures ? failures + ' FAILED' : 'ALL PASSED'} · artifacts in ${OUT}`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
