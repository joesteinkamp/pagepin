// Renders extension/icons/*.png from an inline SVG. Run: NODE_PATH=$(npm root -g) node test/make-icons.js
const { chromium } = require('playwright');
const path = require('path');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
<path d="M64 10a50 50 0 0 1 50 50a50 50 0 0 1-50 50H18a8 8 0 0 1-8-8V60a50 50 0 0 1 54-50z" fill="#5b4bff"/>
<path d="M64 10a50 50 0 0 1 50 50a50 50 0 0 1-50 50H18a8 8 0 0 1-8-8V60A54 54 0 0 1 64 10z" fill="#5b4bff" stroke="#fff" stroke-width="6"/>
<circle cx="46" cy="62" r="7" fill="#fff"/><circle cx="66" cy="62" r="7" fill="#fff"/><circle cx="86" cy="62" r="7" fill="#fff"/></svg>`;
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const p = await b.newPage();
  for (const s of [16, 32, 48, 128]) {
    await p.setViewportSize({ width: s, height: s });
    await p.setContent(`<style>html,body{margin:0;background:transparent}</style><img src="data:image/svg+xml,${encodeURIComponent(svg)}" width="${s}" height="${s}" style="display:block">`);
    await p.screenshot({ path: path.join(__dirname, '../extension/icons', s + '.png'), omitBackground: true });
  }
  await b.close();
})();
