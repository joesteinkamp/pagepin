// Shared test helpers.
const fs = require('fs');
const path = require('path');

// Exports go through chrome.downloads in the service worker, so watch that, not page events.
async function exportAndCollect(sw, page, outDir, timeout = 20000) {
  const since = new Date(Date.now() - 1000).toISOString();
  await page.locator('#pagepin-root').locator('[data-act="export"]').click();
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const items = await sw.evaluate((since) => chrome.downloads.search({ startedAfter: since, orderBy: ['-startTime'] }), since);
    const done = items.find((d) => d.state === 'complete');
    if (done) {
      const name = (done.filename && path.basename(done.filename)) || 'export.html';
      const dest = path.join(outDir, /\.html$/.test(name) ? name : 'export-' + Date.now() + '.html');
      fs.copyFileSync(done.filename, dest);
      return dest;
    }
    if (items.some((d) => d.state === 'interrupted')) throw new Error('download interrupted: ' + JSON.stringify(items));
    await page.waitForTimeout(200);
  }
  return null;
}
module.exports = { exportAndCollect };
