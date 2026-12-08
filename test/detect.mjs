import { chromium } from '/opt/node-tools/node_modules/playwright/index.mjs';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await ctx.addInitScript(() => {
  window.__scene = { id: 3, side: 120, dx: 0, dy: 0, blur: 0 };
  navigator.mediaDevices.getUserMedia = async () => {
    const c = document.createElement('canvas'); c.width = 1080; c.height = 1920; const x = c.getContext('2d');
    const imgs = {};
    function draw() {
      const s = window.__scene; x.filter = 'none'; x.fillStyle = '#8a8f96'; x.fillRect(0, 0, c.width, c.height);
      x.fillStyle = '#fff'; x.fillRect(540 + s.dx - s.side * 0.75, 960 + s.dy - s.side * 0.75, s.side * 1.5, s.side * 1.5);
      if (window.__lt) {
        const key = s.id; if (!imgs[key]) { const im = new Image(); im.src = 'data:image/svg+xml,' + encodeURIComponent(window.__lt.markerSVG(s.id, 0).replace('width="100%"', 'width="400" height="400"')); imgs[key] = im; }
        if (imgs[key].complete) { x.imageSmoothingEnabled = true; x.filter = s.blur ? 'blur(' + s.blur + 'px)' : 'none'; x.drawImage(imgs[key], 540 + s.dx - s.side / 2, 960 + s.dy - s.side / 2, s.side, s.side); }
      }
      requestAnimationFrame(draw);
    }
    draw();
    return c.captureStream(30);
  };
});
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await page.goto('file:///tmp/lt/dist/index.html');
await page.click('#b-range');
await page.waitForTimeout(1500);
const sample = async (label) => { await page.waitForTimeout(700); const r = await page.evaluate(() => { const f = __lt.cam.frames.slice(-10); const ms = f.flatMap((x) => x.markers); return { frames: f.length, det: f.filter((x) => x.markers.length).length, m: ms[0] && { id: ms[0].id, inRet: ms[0].inRet, side: +ms[0].side.toFixed(1), ft: +(ms[0].distM / 0.3048).toFixed(1) } }; }); console.log(label, JSON.stringify(r)); };
for (const side of [300, 120, 60, 40, 30, 24, 20, 16]) { await page.evaluate((s) => (window.__scene.side = s), side); await sample('side=' + side); }
await page.evaluate(() => Object.assign(window.__scene, { side: 60, dx: 150 })); await sample('off-center dx=150 (outside reticle?)');
await page.evaluate(() => Object.assign(window.__scene, { side: 60, dx: 40 })); await sample('dx=40');
await page.evaluate(() => Object.assign(window.__scene, { side: 60, dx: 0, blur: 2 })); await sample('blur2');
await page.evaluate(() => Object.assign(window.__scene, { side: 60, dx: 0, blur: 0 }));
await page.click('#fire'); await page.waitForTimeout(600);
console.log('readout', await page.textContent('#readout'));
await page.screenshot({ path: '/tmp/lt/test/range.png' });
await page.click('#b-rg-sum'); await page.waitForTimeout(300);
console.log(await page.textContent('#rsum-table'));
await browser.close();
