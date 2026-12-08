import { chromium } from '/opt/node-tools/node_modules/playwright/index.mjs';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const fake = () => {
  window.__scene = { id: 0, side: 80 };
  navigator.mediaDevices.getUserMedia = async () => {
    const c = document.createElement('canvas'); c.width = 1080; c.height = 1920; const x = c.getContext('2d'); const imgs = {};
    (function draw() { const s = window.__scene; x.fillStyle = '#888'; x.fillRect(0, 0, 1080, 1920);
      if (s.id && window.__lt) { x.fillStyle = '#fff'; x.fillRect(540 - s.side * .75, 960 - s.side * .75, s.side * 1.5, s.side * 1.5);
        if (!imgs[s.id]) { const im = new Image(); im.src = 'data:image/svg+xml,' + encodeURIComponent(window.__lt.markerSVG(s.id, 0).replace('width="100%"', 'width="400" height="400"')); imgs[s.id] = im; }
        if (imgs[s.id].complete) x.drawImage(imgs[s.id], 540 - s.side / 2, 960 - s.side / 2, s.side, s.side); }
      requestAnimationFrame(draw); })();
    return c.captureStream(30);
  };
};
async function phone(name) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(fake); const p = await ctx.newPage();
  p.on('pageerror', (e) => console.log(name, 'PAGEERROR', e.message));
  await p.goto('file:///tmp/lt/dist/index.html?peer=127.0.0.1:9000'); await p.fill('#name', name); return p;
}
const host = await phone('Hosty'), a = await phone('Ana'), b = await phone('Ben');
await host.click('#b-host');
await host.waitForFunction(() => document.getElementById('lobby-code').textContent !== '----', null, { timeout: 20000 });
const code = await host.textContent('#lobby-code'); console.log('code', code);
for (const p of [a, b]) { await p.click('#b-join'); await p.fill('#joincode', code); await p.click('#b-join-go'); await p.waitForSelector('#s-lobby.on', { timeout: 20000 }); }
await a.selectOption('#my-sheet', '5'); await b.selectOption('#my-gun', 'scatter');
await host.waitForTimeout(800);
console.log('lobby:', (await host.textContent('#lobby-players')));
await host.fill('#set-limit', '2'); await host.dispatchEvent('#set-limit', 'change');
await host.click('#b-start');
await a.waitForSelector('#play.on'); await host.waitForTimeout(1500);
// Ana aims at host (sheet 1), fires 4 times with cooldown
await a.evaluate(() => (window.__scene.id = 1));
await a.waitForTimeout(500);
for (let i = 0; i < 4; i++) { await a.click('#fire'); await a.waitForTimeout(600); console.log('Ana readout:', await a.textContent('#readout')); }
await host.waitForTimeout(800);
console.log('host dead overlay:', await host.isVisible('#dead'), await host.textContent('#dead-timer'));
// Ben (scatter) shoots Ana sheet 5 at long distance -> out of range
await b.evaluate(() => { window.__scene.id = 5; window.__scene.side = 25; }); await b.waitForTimeout(500);
await b.click('#fire'); await b.waitForTimeout(500); console.log('Ben readout:', await b.textContent('#readout'));
await b.evaluate(() => { window.__scene.side = 200; }); await b.waitForTimeout(1200);
await b.click('#fire'); await b.waitForTimeout(500); console.log('Ben close:', await b.textContent('#readout'));
// rapid fire check (cooldown) from Ana at nothing
await a.evaluate(() => (window.__scene.id = 0));
await a.click('#b-unfair');
await host.waitForTimeout(9000); // respawn
console.log('host alive again:', !(await host.isVisible('#dead')));
await a.evaluate(() => (window.__scene.id = 1)); await a.waitForTimeout(400);
for (let i = 0; i < 4; i++) { await a.click('#fire'); await a.waitForTimeout(600); }
await host.waitForTimeout(1500);
console.log('host screen:', await host.isVisible('#s-results.on') ? 'results' : 'still playing');
console.log(await host.textContent('#res-title'), '|', await host.textContent('#res-table'), '|', await host.textContent('#res-denied'), '|', await host.textContent('#res-unfair'));
console.log('Ana sees:', await a.textContent('#res-title'));
await a.screenshot({ path: '/tmp/lt/test/results.png' });
await host.click('#b-res-lobby'); await a.waitForTimeout(1000); console.log('Ana back in lobby:', await a.isVisible('#s-lobby.on'));
await browser.close();
