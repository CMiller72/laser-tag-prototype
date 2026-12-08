/* Laser Tag gameplay prototype.
   Core loop from the GDD: printed marker -> join match -> aim + fire -> host validates -> feedback. */
'use strict';
(function () {
const $ = (id) => document.getElementById(id);
const now = () => Date.now();
const FT = 0.3048;

// ---------- marker dictionary: first 32 AprilTag 36h11 codes, ≤4 bit errors tolerated ----------
AR.DICTIONARIES.LT32 = { nBits: 36, tau: 5, codeList: AR.DICTIONARIES.APRILTAG_36h11.codeList.slice(0, 32) };
const MAX_SHEET = 30;

// ---------- settings ----------
const S = Object.assign({ markerIn: 7.1, focal: 0.75, detW: 800, debug: false, name: '' },
  JSON.parse(localStorage.getItem('lt-settings') || '{}'));
const saveS = () => localStorage.setItem('lt-settings', JSON.stringify(S));

// ---------- guns (host-owned; defaults are starting points for balancing) ----------
const DEFAULT_GUNS = {
  blaster:  { name: 'Blaster',  desc: 'Balanced starter gun.',                              dmg: 25, rangeFt: 50,  fireMs: 400,  mag: 12, reloadMs: 2000, reticle: 0.10, zoom: 1,   multi: 0 },
  scatter:  { name: 'Scatter',  desc: 'Wide reticle, short range, slow reload.',            dmg: 50, rangeFt: 20,  fireMs: 900,  mag: 4,  reloadMs: 3000, reticle: 0.22, zoom: 1,   multi: 0 },
  longshot: { name: 'Longshot', desc: 'Tight reticle, long range, 2.5x zoom.',              dmg: 60, rangeFt: 100, fireMs: 1500, mag: 3,  reloadMs: 3000, reticle: 0.05, zoom: 2.5, multi: 0 },
  pulse:    { name: 'Pulse',    desc: 'Hits every marker in the reticle at once.',          dmg: 20, rangeFt: 35,  fireMs: 700,  mag: 6,  reloadMs: 2500, reticle: 0.16, zoom: 1,   multi: 1 },
};
const STAT_COLS = [['dmg', 'Dmg'], ['rangeFt', 'Range ft'], ['fireMs', 'Fire ms'], ['mag', 'Mag'], ['reloadMs', 'Reload ms'], ['reticle', 'Reticle'], ['zoom', 'Zoom'], ['multi', 'Multi']];
const clone = (o) => JSON.parse(JSON.stringify(o));

// ---------- UI helpers ----------
function show(id) { document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('on', s.id === id)); $('play').classList.remove('on'); window.scrollTo(0, 0); }
let toastT;
function toast(msg, ms = 2200) { const t = $('toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => (t.style.display = 'none'), ms); }
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function download(name, text, type = 'text/plain') {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- audio / haptics ----------
let actx;
function audio() { if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} } if (actx && actx.state === 'suspended') actx.resume(); return actx; }
function beep(freq, dur, type = 'square', vol = 0.15, slide = 0) {
  const a = audio(); if (!a) return;
  const o = a.createOscillator(), g = a.createGain(); o.type = type; o.frequency.value = freq;
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), a.currentTime + dur);
  g.gain.setValueAtTime(vol, a.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + dur);
  o.connect(g).connect(a.destination); o.start(); o.stop(a.currentTime + dur);
}
const sfx = {
  fire: () => beep(900, 0.12, 'sawtooth', 0.12, -700),
  hit: () => { beep(1400, 0.08, 'square', 0.12); setTimeout(() => beep(1900, 0.1, 'square', 0.12), 70); },
  kill: () => { [0, 90, 180].forEach((d, i) => setTimeout(() => beep(900 + i * 400, 0.12, 'square', 0.14), d)); },
  hurt: () => beep(160, 0.35, 'sawtooth', 0.25, -80),
  empty: () => beep(300, 0.05, 'square', 0.08),
  denied: () => beep(220, 0.15, 'triangle', 0.12),
};
function vibrate(p) { try { navigator.vibrate && navigator.vibrate(p); } catch (e) {} }
function flash(color) { const f = $('flash'); f.style.transition = 'none'; f.style.background = color; f.style.opacity = '0.55'; requestAnimationFrame(() => { f.style.transition = 'opacity .45s'; f.style.opacity = '0'; }); }
function feed(html) { const d = document.createElement('div'); d.innerHTML = html; $('feed').prepend(d); setTimeout(() => d.remove(), 4000); while ($('feed').children.length > 5) $('feed').lastChild.remove(); }

// =====================================================================================
// CAMERA + DETECTION
// =====================================================================================
const cam = {
  stream: null, detector: null, canvas: document.createElement('canvas'), ctx: null,
  frames: [],            // ring buffer of {t, markers:[{id, ox, oy, rOff, side, distM, inRet}]}
  reticleFrac: 0.1, zoom: 1, running: false, lastMs: 0, fps: 0,
};
cam.ctx = cam.canvas.getContext('2d', { willReadFrequently: true });

async function startCamera() {
  if (cam.stream) return true;
  try {
    cam.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } });
  } catch (e) {
    $('cam-err').textContent = 'Camera error: ' + (e.message || e.name) + (location.protocol !== 'https:' && location.hostname !== 'localhost' ? ' (the page must be opened over https)' : '');
    $('startcam').style.display = 'flex';
    return false;
  }
  const v = $('video'); v.srcObject = cam.stream; await v.play().catch(() => {});
  $('startcam').style.display = 'none';
  cam.detector = new AR.Detector({ dictionaryName: 'LT32', maxHammingDistance: 5 });
  if (!cam.running) { cam.running = true; requestAnimationFrame(loop); }
  try { if (navigator.wakeLock) cam.wake = await navigator.wakeLock.request('screen'); } catch (e) {}
  return true;
}
function stopCamera() {
  cam.running = false;
  if (cam.stream) cam.stream.getTracks().forEach((t) => t.stop());
  cam.stream = null; $('video').srcObject = null;
  try { cam.wake && cam.wake.release(); } catch (e) {}
}

// geometry of the cover-fitted, zoomed video on screen
function geom() {
  const v = $('video'), W = innerWidth, H = innerHeight, vw = v.videoWidth, vh = v.videoHeight;
  if (!vw) return null;
  const scale = Math.max(W / vw, H / vh) * cam.zoom;               // screen px per video px
  const retR = cam.reticleFrac * Math.min(W, H);                   // reticle radius, screen px
  return { W, H, vw, vh, scale, retR };
}

function loop() {
  if (!cam.running) return;
  requestAnimationFrame(loop);
  const v = $('video'); const g = geom();
  if (!g || v.readyState < 2) return;
  const t0 = performance.now();
  // Crop a region around the reticle at native resolution (better range than scaling the whole frame).
  const halfScreen = Math.max(g.retR * 2.4, Math.min(g.W, g.H) * 0.32);
  let half = halfScreen / g.scale;
  half = Math.min(half, g.vw / 2, g.vh / 2);
  const sx = g.vw / 2 - half, sy = g.vh / 2 - half, sw = half * 2;
  // Small crops are upscaled: thresholding a marker with ~3 px cells works better at 2x.
  const cw = Math.min(Math.round(sw * 2), Math.max(+S.detW, Math.round(sw)));
  const k = sw / cw;                                               // video px per canvas px
  if (cam.canvas.width !== cw) { cam.canvas.width = cw; cam.canvas.height = cw; }
  cam.ctx.drawImage(v, sx, sy, sw, sw, 0, 0, cw, cw);
  let found = [];
  try { found = cam.detector.detect(cam.ctx.getImageData(0, 0, cw, cw)); } catch (e) { }
  const focalPx = S.focal * Math.max(g.vw, g.vh);
  const markerM = S.markerIn * 0.0254;
  const markers = found.filter((m) => m.id >= 1 && m.id <= MAX_SHEET).map((m) => {
    const c = m.corners.map((p) => ({ x: sx + p.x * k, y: sy + p.y * k }));
    const cx = (c[0].x + c[1].x + c[2].x + c[3].x) / 4, cy = (c[0].y + c[1].y + c[2].y + c[3].y) / 4;
    let side = 0; for (let i = 0; i < 4; i++) { const a = c[i], b = c[(i + 1) % 4]; side += Math.hypot(a.x - b.x, a.y - b.y) / 4; }
    const ox = (cx - g.vw / 2) * g.scale, oy = (cy - g.vh / 2) * g.scale; // screen offset from center
    const rOff = Math.hypot(ox, oy);
    return { id: m.id, ox, oy, rOff, side, distM: markerM * focalPx / side, inRet: rOff <= g.retR, corners: c };
  });
  const t = now();
  cam.frames.push({ t, markers });
  while (cam.frames.length && cam.frames[0].t < t - 1500) cam.frames.shift();
  const dt = performance.now() - t0; cam.fps = cam.fps * 0.9 + (1000 / Math.max(16, performance.now() - (cam.lastMs || t0))) * 0.1; cam.lastMs = performance.now();
  drawOverlay(g, markers, { sx, sy, sw }, dt);
  if (game.onFrame) game.onFrame(markers);
}

function drawOverlay(g, markers, crop, dt) {
  const c = $('overlay'), dpr = devicePixelRatio || 1;
  if (c.width !== g.W * dpr || c.height !== g.H * dpr) { c.width = g.W * dpr; c.height = g.H * dpr; }
  const x = c.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, g.W, g.H);
  const cx = g.W / 2, cy = g.H / 2, lock = markers.some((m) => m.inRet);
  x.strokeStyle = lock ? '#3ee6a0' : '#ffffffd0'; x.lineWidth = 2.5;
  x.beginPath(); x.arc(cx, cy, g.retR, 0, Math.PI * 2); x.stroke();
  const tick = Math.max(8, g.retR * 0.35);
  x.beginPath(); x.moveTo(cx - g.retR - tick, cy); x.lineTo(cx - g.retR + 4, cy); x.moveTo(cx + g.retR + tick, cy); x.lineTo(cx + g.retR - 4, cy);
  x.moveTo(cx, cy - g.retR - tick); x.lineTo(cx, cy - g.retR + 4); x.moveTo(cx, cy + g.retR + tick); x.lineTo(cx, cy + g.retR - 4); x.stroke();
  x.fillStyle = x.strokeStyle; x.beginPath(); x.arc(cx, cy, 2.5, 0, Math.PI * 2); x.fill();
  if (S.debug) {
    x.strokeStyle = '#ffffff40'; x.lineWidth = 1;
    const h = crop.sw / 2 * g.scale; x.strokeRect(cx - h, cy - h, h * 2, h * 2);
    markers.forEach((m) => {
      x.strokeStyle = m.inRet ? '#3ee6a0' : '#ffc24d'; x.lineWidth = 2; x.beginPath();
      m.corners.forEach((p, i) => { const X = cx + (p.x - g.vw / 2) * g.scale, Y = cy + (p.y - g.vh / 2) * g.scale; i ? x.lineTo(X, Y) : x.moveTo(X, Y); });
      x.closePath(); x.stroke();
      x.fillStyle = '#fff'; x.font = '600 13px ui-monospace,monospace';
      x.fillText('#' + m.id + ' ' + (m.distM / FT).toFixed(0) + 'ft', cx + m.ox + 6, cy + m.oy - 6);
    });
    x.fillStyle = '#fff9'; x.font = '11px ui-monospace,monospace';
    x.fillText(g.vw + 'x' + g.vh + ' det ' + dt.toFixed(0) + 'ms ' + cam.fps.toFixed(0) + 'fps', 8, g.H - 130);
  }
}

// Collect what the camera saw in a window around the trigger pull.
function resolveShot(tTrigger, windowMs) {
  return new Promise((res) => setTimeout(() => {
    const fr = cam.frames.filter((f) => f.t >= tTrigger - windowMs && f.t <= tTrigger + windowMs);
    const best = {}; let seen = {};
    fr.forEach((f) => f.markers.forEach((m) => {
      seen[m.id] = Math.min(seen[m.id] ?? 1e9, m.rOff);
      if (m.inRet && (!best[m.id] || m.rOff < best[m.id].rOff)) best[m.id] = m;
    }));
    const hits = Object.values(best).sort((a, b) => a.rOff - b.rOff).map((m) => ({ sheet: m.id, distFt: +(m.distM / FT).toFixed(1), off: +m.rOff.toFixed(0) }));
    res({ hits, frames: fr.length, framesWithAny: fr.filter((f) => f.markers.length).length, seen });
  }, windowMs + 20));
}

// =====================================================================================
// NETWORK (PeerJS / WebRTC). Host is authoritative; host's own player uses a local loopback.
// =====================================================================================
const net = { peer: null, conns: {}, hostConn: null, isHost: false, code: '' };
const PEER_PREFIX = 'lt-proto-7c80-';
// Signaling server: free public PeerJS cloud by default; ?peer=host:port uses your own PeerServer instead.
const PEER_OPTS = (() => { const q = new URLSearchParams(location.search).get('peer'); if (!q) return { debug: 1 };
  const [host, port] = q.split(':'); return { debug: 1, host, port: +(port || 443), path: '/', secure: (port || '443') === '443' }; })();
function randCode() { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; let s = ''; for (let i = 0; i < 4; i++) s += A[Math.floor(Math.random() * A.length)]; return s; }

function hostSend(pid, msg) { if (pid === 'host') onClientMsg(msg); else { const c = net.conns[pid]; if (c && c.open) c.send(msg); } }
function hostBroadcast(msg) { onClientMsg(msg); Object.values(net.conns).forEach((c) => c.open && c.send(msg)); }
function clientSend(msg) { if (net.isHost) onHostMsg('host', msg); else if (net.hostConn && net.hostConn.open) net.hostConn.send(msg); }

function startHosting() {
  return new Promise((resolve, reject) => {
    const code = randCode();
    const peer = new Peer(PEER_PREFIX + code, PEER_OPTS);
    peer.on('open', () => { net.peer = peer; net.isHost = true; net.code = code; resolve(code); });
    peer.on('connection', (conn) => {
      conn.on('open', () => { net.conns[conn.peer] = conn; });
      conn.on('data', (d) => onHostMsg(conn.peer, d));
      conn.on('close', () => { delete net.conns[conn.peer]; hostDrop(conn.peer); });
    });
    peer.on('error', (e) => { if (e.type === 'unavailable-id') { peer.destroy(); startHosting().then(resolve, reject); } else { toast('Network: ' + e.type); if (!net.peer) reject(e); } });
    peer.on('disconnected', () => { try { peer.reconnect(); } catch (e) {} });
  });
}
function joinHost(code) {
  return new Promise((resolve, reject) => {
    const peer = new Peer(PEER_OPTS);
    let done = false;
    peer.on('open', () => {
      const conn = peer.connect(PEER_PREFIX + code, { reliable: true });
      conn.on('open', () => { done = true; net.peer = peer; net.hostConn = conn; net.isHost = false; net.code = code; resolve(); });
      conn.on('data', onClientMsg);
      conn.on('close', () => { toast('Disconnected from host', 4000); });
    });
    peer.on('error', (e) => { if (!done) { peer.destroy(); reject(e); } else toast('Network: ' + e.type); });
    setTimeout(() => { if (!done) { peer.destroy(); reject(new Error('timeout')); } }, 12000);
  });
}
function leaveNet() { try { net.peer && net.peer.destroy(); } catch (e) {} Object.assign(net, { peer: null, conns: {}, hostConn: null, isHost: false, code: '' }); clearInterval(H.tick); }

// =====================================================================================
// HOST: match state + hit validation
// =====================================================================================
const H = { m: null, tick: null, dirty: false };
function newMatch() {
  return { status: 'lobby', mode: 'ffa', minutes: 5, limit: 15, respawnS: 8, hp: 100, windowMs: 120, spawnProtectMs: 2000,
    guns: clone(DEFAULT_GUNS), players: {}, startAt: 0, endAt: 0, log: [], winner: '' };
}
function hpub() {
  const m = H.m;
  return { status: m.status, mode: m.mode, minutes: m.minutes, limit: m.limit, respawnS: m.respawnS, hp: m.hp, windowMs: m.windowMs,
    guns: m.guns, startAt: m.startAt, endAt: m.endAt, winner: m.winner, hostNow: now(),
    players: Object.fromEntries(Object.entries(m.players).map(([id, p]) => [id, {
      name: p.name, sheet: p.sheet, team: p.team, gun: p.gun, hp: p.hp, alive: p.alive, respawnAt: p.respawnAt, kills: p.kills, deaths: p.deaths,
      shots: p.shots, hits: p.hits, ammo: p.ammo, reloadUntil: p.reloadUntil, denied: p.denied, unfair: p.unfair }])) };
}
function hlog(type, data) { H.m.log.push(Object.assign({ t: now(), type }, data)); }
function freeSheet() { const used = new Set(Object.values(H.m.players).map((p) => p.sheet)); for (let i = 1; i <= MAX_SHEET; i++) if (!used.has(i)) return i; return 0; }
function teamCount(t) { return Object.values(H.m.players).filter((p) => p.team === t).length; }

function onHostMsg(pid, msg) {
  const m = H.m; if (!m) return;
  const p = m.players[pid];
  switch (msg.t) {
    case 'hello': {
      if (!p) {
        const want = +msg.sheet; const taken = Object.values(m.players).some((q) => q.sheet === want);
        m.players[pid] = { name: String(msg.name || 'Player').slice(0, 14), sheet: want && !taken ? want : freeSheet(), team: teamCount('red') <= teamCount('blue') ? 'red' : 'blue',
          gun: m.guns[msg.gun] ? msg.gun : 'blaster', hp: m.hp, alive: true, respawnAt: 0, protectUntil: 0, kills: 0, deaths: 0, shots: 0, hits: 0,
          ammo: 0, reloadUntil: 0, lastShotAt: 0, denied: {}, unfair: 0 };
        m.players[pid].ammo = m.guns[m.players[pid].gun].mag;
        hlog('join', { pid, name: m.players[pid].name });
        if (m.status === 'live') hostSend(pid, { t: 'begin', you: pid });
      }
      hostSend(pid, { t: 'welcome', you: pid });
      break;
    }
    case 'setup': {
      if (!p) return;
      if (msg.sheet != null) { const s = +msg.sheet; const taken = Object.entries(m.players).some(([id, q]) => id !== pid && q.sheet === s); if (s >= 1 && s <= MAX_SHEET && !taken) p.sheet = s; else hostSend(pid, { t: 'note', text: 'Sheet #' + s + ' is taken' }); }
      if (msg.gun && m.guns[msg.gun] && (m.status !== 'live' || !p.alive)) { p.gun = msg.gun; p.ammo = m.guns[p.gun].mag; }
      if (msg.team === 'red' || msg.team === 'blue') { if (m.status !== 'live') p.team = msg.team; }
      break;
    }
    case 'shot': hostShot(pid, msg); break;
    case 'reload': {
      if (!p || p.reloadUntil > now()) return;
      const g = m.guns[p.gun]; if (p.ammo >= g.mag) return;
      p.reloadUntil = now() + g.reloadMs; hlog('reload', { pid });
      break;
    }
    case 'unfair': if (p) { p.unfair++; hlog('unfair', { pid, name: p.name, note: msg.note || '', lastShot: msg.lastShot || null }); hostBroadcast({ t: 'feed', html: '😤 ' + esc(p.name) + ' says that felt unfair' }); } break;
  }
  H.dirty = true;
}
function hostDrop(pid) { if (H.m && H.m.players[pid]) { hlog('leave', { pid, name: H.m.players[pid].name }); if (H.m.status !== 'live') delete H.m.players[pid]; H.dirty = true; } }

function deny(pid, p, reason, extra) { p.denied[reason] = (p.denied[reason] || 0) + 1; hlog('denied', Object.assign({ pid, reason }, extra || {})); hostSend(pid, { t: 'shot-result', ok: false, reason }); }

function hostShot(pid, msg) {
  const m = H.m, p = m.players[pid], t = now();
  if (!p || m.status !== 'live') return;
  if (!p.alive) return deny(pid, p, 'dead');
  const g = m.guns[p.gun];
  if (t - p.lastShotAt < g.fireMs - 120) return deny(pid, p, 'cooldown');   // small tolerance for network jitter
  if (p.reloadUntil > t) return deny(pid, p, 'reloading');
  if (p.ammo <= 0) return deny(pid, p, 'empty');
  p.ammo--; p.shots++; p.lastShotAt = t;
  if (p.ammo === 0) p.reloadUntil = t + g.reloadMs;
  const results = [];
  let cands = (msg.hits || []).slice(0, 6);
  if (!g.multi) cands = cands.slice(0, 1);     // closest-to-center marker only
  for (const h of cands) {
    const entry = Object.entries(m.players).find(([, q]) => q.sheet === h.sheet);
    if (!entry) { results.push({ sheet: h.sheet, ok: false, why: 'no player on sheet #' + h.sheet }); continue; }
    const [tid, tp] = entry;
    if (tid === pid) { results.push({ sheet: h.sheet, ok: false, why: 'that is your own marker' }); continue; }
    if (m.mode === 'tdm' && tp.team === p.team) { results.push({ sheet: h.sheet, ok: false, why: 'teammate' }); continue; }
    if (!tp.alive) { results.push({ sheet: h.sheet, ok: false, why: tp.name + ' is already out' }); continue; }
    if (tp.protectUntil > t) { results.push({ sheet: h.sheet, ok: false, why: tp.name + ' just respawned' }); continue; }
    if (h.distFt > g.rangeFt) { results.push({ sheet: h.sheet, ok: false, why: 'out of range (' + Math.round(h.distFt) + ' ft > ' + g.rangeFt + ')' }); p.denied.range = (p.denied.range || 0) + 1; continue; }
    tp.hp = Math.max(0, tp.hp - g.dmg); p.hits++;
    let killed = false;
    if (tp.hp <= 0) {
      killed = true; tp.alive = false; tp.deaths++; tp.respawnAt = t + m.respawnS * 1000; p.kills++;
      hostBroadcast({ t: 'feed', html: '<b>' + esc(p.name) + '</b> tagged out <b>' + esc(tp.name) + '</b> · ' + esc(g.name) + ' · ' + Math.round(h.distFt) + ' ft' });
    }
    hlog('hit', { pid, tid, gun: p.gun, distFt: h.distFt, off: h.off, dmg: g.dmg, killed });
    hostSend(tid, { t: 'you-hit', by: p.name, dmg: g.dmg, hp: tp.hp, killed, respawnAt: tp.respawnAt, hostNow: t });
    results.push({ sheet: h.sheet, ok: true, name: tp.name, killed, distFt: h.distFt });
  }
  hlog('shot', { pid, gun: p.gun, cands: (msg.hits || []).length, frames: msg.frames, framesWithAny: msg.framesWithAny });
  hostSend(pid, { t: 'shot-result', ok: true, results, ammo: p.ammo });
  checkEnd();
}

function scoreOf(key) {
  const m = H.m;
  if (m.mode === 'tdm') { const s = { red: 0, blue: 0 }; Object.values(m.players).forEach((p) => s[p.team] += p.kills); return s; }
  return Object.fromEntries(Object.entries(m.players).map(([id, p]) => [id, p.kills]));
}
function checkEnd(force) {
  const m = H.m; if (m.status !== 'live') return;
  const sc = scoreOf(); const top = Math.max(0, ...Object.values(sc));
  if (force || top >= m.limit || now() >= m.endAt) {
    m.status = 'over';
    if (m.mode === 'tdm') m.winner = sc.red === sc.blue ? 'Draw' : (sc.red > sc.blue ? 'Red team' : 'Blue team');
    else { const ids = Object.keys(sc).filter((k) => sc[k] === top); m.winner = ids.length === 1 ? m.players[ids[0]].name : 'Draw'; }
    hlog('end', { winner: m.winner });
    hostBroadcast({ t: 'state', m: hpub() }); hostBroadcast({ t: 'over' });
  }
}
function hostTick() {
  const m = H.m, t = now(); if (!m) return;
  if (m.status === 'live') {
    Object.values(m.players).forEach((p) => {
      if (p.reloadUntil && p.reloadUntil <= t) { p.ammo = m.guns[p.gun].mag; p.reloadUntil = 0; H.dirty = true; }
      if (!p.alive && p.respawnAt <= t) { p.alive = true; p.hp = m.hp; p.protectUntil = t + m.spawnProtectMs; p.ammo = m.guns[p.gun].mag; p.reloadUntil = 0; H.dirty = true; }
    });
    checkEnd();
  }
  if (H.dirty || (m.status === 'live' && t % 1000 < 260)) { H.dirty = false; hostBroadcast({ t: 'state', m: hpub() }); }
}
function hostStart() {
  const m = H.m;
  m.mode = $('set-mode').value; m.minutes = +$('set-min').value || 5; m.limit = +$('set-limit').value || 15; m.respawnS = +$('set-respawn').value || 0;
  m.hp = +$('set-hp').value || 100; m.windowMs = Math.min(500, Math.max(0, +$('set-window').value || 0));
  Object.values(m.players).forEach((p) => Object.assign(p, { hp: m.hp, alive: true, respawnAt: 0, protectUntil: 0, kills: 0, deaths: 0, shots: 0, hits: 0, ammo: m.guns[p.gun].mag, reloadUntil: 0, lastShotAt: 0, denied: {}, unfair: 0 }));
  m.status = 'live'; m.startAt = now(); m.endAt = m.startAt + m.minutes * 60000; m.winner = ''; m.log = [];
  hlog('start', { mode: m.mode, guns: m.guns, players: Object.fromEntries(Object.entries(m.players).map(([k, p]) => [k, { name: p.name, sheet: p.sheet, team: p.team, gun: p.gun }])) });
  hostBroadcast({ t: 'state', m: hpub() });
  Object.keys(m.players).forEach((pid) => hostSend(pid, { t: 'begin', you: pid }));
}

// =====================================================================================
// CLIENT: what every phone (including the host's) shows
// =====================================================================================
const game = { me: null, st: null, skew: 0, mode: '', ammoLocal: null, lastShotAt: 0, lastShotInfo: null, onFrame: null, rangeLog: [] };
const myP = () => game.st && game.st.players[game.me];
const myGun = () => { const p = myP(); return p && game.st.guns[p.gun]; };

function onClientMsg(msg) {
  switch (msg.t) {
    case 'welcome': game.me = msg.you; break;
    case 'state':
      game.st = msg.m; game.skew = msg.m.hostNow - now();
      if (game.mode === 'results' && msg.m.status === 'lobby') { game.mode = 'lobby'; show('s-lobby'); }
      if (game.mode === 'lobby' || game.mode === 'results') renderLobby();
      if (game.mode === 'match') renderHud();
      break;
    case 'begin': enterMatch(); break;
    case 'over': game.mode = 'results'; stopCamera(); renderResults(); break;
    case 'note': toast(msg.text); break;
    case 'feed': if (game.mode === 'match') feed(msg.html); break;
    case 'you-hit':
      flash('#ff0020'); sfx.hurt(); vibrate(msg.killed ? [300, 100, 300] : 180);
      feed('Hit by <b>' + esc(msg.by) + '</b> −' + msg.dmg);
      break;
    case 'shot-result': {
      if (!msg.ok) { sfx.denied(); readout(msg.reason === 'cooldown' ? 'too fast' : msg.reason); break; }
      game.ammoLocal = msg.ammo;
      const good = msg.results.filter((r) => r.ok), bad = msg.results.filter((r) => !r.ok);
      if (good.length) { good.some((r) => r.killed) ? sfx.kill() : sfx.hit(); hitMarker(); readout(good.map((r) => (r.killed ? 'TAGGED OUT ' : 'HIT ') + r.name + ' · ' + Math.round(r.distFt) + 'ft').join('  ')); }
      else if (bad.length) readout(bad[0].why);
      else readout('miss');
      if (game.lastShotInfo) game.lastShotInfo.result = msg.results;
      renderHud();
      break;
    }
  }
}

let readT;
function readout(text, ms = 1400) { $('readout').textContent = text; clearTimeout(readT); readT = setTimeout(() => ($('readout').textContent = ''), ms); }
function hitMarker() { const c = $('readout'); c.animate([{ transform: 'scale(1.3)' }, { transform: 'scale(1)' }], 200); }

function fillSelects() {
  const sheetSel = $('my-sheet'); sheetSel.innerHTML = '';
  for (let i = 1; i <= MAX_SHEET; i++) sheetSel.add(new Option('#' + i, i));
  const guns = (game.st && game.st.guns) || DEFAULT_GUNS;
  [$('my-gun'), $('rg-gun')].forEach((sel) => { const v = sel.value; sel.innerHTML = ''; Object.entries(guns).forEach(([k, g]) => sel.add(new Option(g.name, k))); if (v) sel.value = v; });
}

function renderLobby() {
  const st = game.st; if (!st) return;
  if (game.mode === 'results') return;
  $('lobby-code').textContent = net.code;
  $('lobby-role').textContent = net.isHost ? 'You are hosting' : 'Joined';
  $('lobby-mode').textContent = (st.mode === 'tdm' ? 'Team deathmatch' : 'Free-for-all') + ' · ' + st.minutes + ' min · first to ' + st.limit;
  $('team-wrap').style.display = st.mode === 'tdm' ? '' : 'none';
  const me = myP();
  if (me) {
    if (document.activeElement !== $('my-sheet')) $('my-sheet').value = me.sheet;
    if ($('my-gun').options.length !== Object.keys(st.guns).length) fillSelects();
    if (document.activeElement !== $('my-gun')) $('my-gun').value = me.gun;
    if (document.activeElement !== $('my-team')) $('my-team').value = me.team;
    const g = st.guns[me.gun]; $('gun-desc').textContent = g ? g.desc + ' ' + g.dmg + ' dmg, ' + g.rangeFt + ' ft, ' + g.mag + ' shots.' : '';
  }
  const rows = Object.entries(st.players).map(([id, p]) => '<tr><td>' + esc(p.name) + (id === game.me ? ' (you)' : '') + '</td><td>Sheet #' + p.sheet + '</td><td>' + esc(st.guns[p.gun].name) + '</td>' +
    (st.mode === 'tdm' ? '<td class="t-' + p.team + '">' + p.team + '</td>' : '') + '</tr>').join('');
  $('lobby-players').innerHTML = rows || '<tr><td class="mut">Nobody yet</td></tr>';
  $('host-settings').style.display = net.isHost ? '' : 'none';
  $('lobby-wait').style.display = net.isHost ? 'none' : '';
  if (net.isHost) renderGunTable();
}
function renderGunTable() {
  const tbl = $('gun-table'); if (tbl.dataset.built) return; tbl.dataset.built = 1;
  const guns = H.m.guns;
  tbl.innerHTML = '<tr><th></th>' + STAT_COLS.map(([, l]) => '<th>' + l + '</th>').join('') + '</tr>' +
    Object.entries(guns).map(([k, g]) => '<tr><td>' + esc(g.name) + '</td>' + STAT_COLS.map(([s]) => '<td><input type="number" step="any" data-gun="' + k + '" data-stat="' + s + '" value="' + g[s] + '"></td>').join('') + '</tr>').join('');
  tbl.querySelectorAll('input').forEach((inp) => inp.addEventListener('change', () => { H.m.guns[inp.dataset.gun][inp.dataset.stat] = +inp.value; H.dirty = true; }));
}

function enterMatch() {
  game.mode = 'match'; game.ammoLocal = null; $('feed').innerHTML = '';
  document.querySelectorAll('.screen').forEach((s) => s.classList.remove('on'));
  $('play').classList.add('on'); $('rangepanel').style.display = 'none'; $('b-unfair').style.display = '';
  game.onFrame = null;
  applyGunView(); renderHud();
  startCamera().then((ok) => { if (!ok) $('startcam').style.display = 'flex'; });
}
function applyGunView() { const g = game.mode === 'range' ? DEFAULT_GUNS[$('rg-gun').value] : myGun(); if (!g) return; cam.reticleFrac = g.reticle; cam.zoom = g.zoom || 1; $('video').style.transform = 'scale(' + cam.zoom + ')'; $('gunname').textContent = g.name; }

function renderHud() {
  const st = game.st, p = myP(); if (!st || !p) return;
  const g = st.guns[p.gun]; applyGunView();
  $('hud-name').textContent = p.name + ' · #' + p.sheet;
  $('hud-team').innerHTML = st.mode === 'tdm' ? '<span class="t-' + p.team + '">' + p.team.toUpperCase() + '</span>' : '';
  $('hpfill').style.width = (100 * p.hp / st.hp) + '%'; $('hpfill').style.background = p.hp / st.hp > 0.35 ? 'var(--acc)' : 'var(--red)';
  if (st.mode === 'tdm') { const s = { red: 0, blue: 0 }; Object.values(st.players).forEach((q) => s[q.team] += q.kills); $('hud-score').innerHTML = '<span class="t-red">Red ' + s.red + '</span> · <span class="t-blue">Blue ' + s.blue + '</span> · to ' + st.limit; }
  else { const lead = Object.values(st.players).sort((a, b) => b.kills - a.kills)[0]; $('hud-score').textContent = 'You ' + p.kills + ' · lead ' + (lead ? lead.name + ' ' + lead.kills : '') + ' · to ' + st.limit; }
  const hn = now() + game.skew;
  const reloading = p.reloadUntil > hn;
  $('ammo').textContent = reloading ? 'RELOAD' : (p.ammo + '/' + g.mag);
  const dead = !p.alive;
  $('dead').style.display = dead ? 'flex' : 'none';
  if (dead) { $('dead-msg').textContent = 'Tagged out!'; $('dead-timer').textContent = Math.max(0, Math.ceil((p.respawnAt - hn) / 1000)); }
}
setInterval(() => {
  if (game.mode === 'match' && game.st) {
    const left = Math.max(0, game.st.endAt - (now() + game.skew)); $('hud-clock').textContent = Math.floor(left / 60000) + ':' + String(Math.floor(left / 1000) % 60).padStart(2, '0');
    renderHud();
  }
}, 250);

async function fire() {
  audio();
  if (game.mode === 'range') return rangeFire();
  if (game.mode !== 'match') return;
  const p = myP(), g = myGun(); if (!p || !g || !p.alive) return;
  const hn = now() + game.skew;
  if (p.reloadUntil > hn) { sfx.empty(); readout('reloading'); return; }
  if (now() - game.lastShotAt < g.fireMs) { sfx.empty(); return; }
  if (p.ammo <= 0) { sfx.empty(); clientSend({ t: 'reload' }); return; }
  game.lastShotAt = now(); p.ammo--; renderHud(); sfx.fire(); vibrate(30);
  const r = await resolveShot(now(), game.st.windowMs);
  game.lastShotInfo = { at: now(), hits: r.hits, seen: r.seen };
  clientSend({ t: 'shot', hits: r.hits, frames: r.frames, framesWithAny: r.framesWithAny });
}

function renderResults() {
  show('s-results');
  const st = game.st; if (!st) return;
  $('res-title').textContent = st.winner && st.winner !== 'Draw' ? st.winner + ' wins' : 'Draw';
  $('res-sub').textContent = (st.mode === 'tdm' ? 'Team deathmatch' : 'Free-for-all');
  const ps = Object.values(st.players).sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
  $('res-table').innerHTML = '<tr><th>Player</th><th>Tags</th><th>Outs</th><th>Shots</th><th>Hits</th><th>Acc.</th></tr>' + ps.map((p) => '<tr><td class="t-' + (st.mode === 'tdm' ? p.team : '') + '">' + esc(p.name) + '</td><td>' + p.kills + '</td><td>' + p.deaths + '</td><td>' + p.shots + '</td><td>' + p.hits + '</td><td>' + (p.shots ? Math.round(100 * p.hits / p.shots) + '%' : '–') + '</td></tr>').join('');
  const reasons = {}; ps.forEach((p) => Object.entries(p.denied || {}).forEach(([k, v]) => reasons[k] = (reasons[k] || 0) + v));
  const label = { cooldown: 'Fired faster than the gun allows', reloading: 'Fired while reloading', empty: 'Out of ammo', dead: 'Fired while tagged out', range: 'Target beyond gun range' };
  $('res-denied').innerHTML = Object.keys(reasons).length ? Object.entries(reasons).map(([k, v]) => '<tr><td>' + (label[k] || k) + '</td><td>' + v + '</td></tr>').join('') : '<tr><td class="mut">None</td></tr>';
  const unf = ps.filter((p) => p.unfair).map((p) => esc(p.name) + ': ' + p.unfair).join(' · ');
  $('res-unfair').innerHTML = unf || '<span class="mut">None</span>';
  $('b-res-export').style.display = net.isHost ? '' : 'none';
  $('b-res-lobby').style.display = net.isHost ? '' : 'none';
}

// =====================================================================================
// RANGE TEST (solo)
// =====================================================================================
const RKEY = 'lt-range-log';
game.rangeLog = JSON.parse(localStorage.getItem(RKEY) || '[]');
let rangeLast = 0;
function enterRange() {
  game.mode = 'range'; fillSelects(); $('rg-gun').value = $('rg-gun').value || 'blaster';
  document.querySelectorAll('.screen').forEach((s) => s.classList.remove('on'));
  $('play').classList.add('on'); $('rangepanel').style.display = ''; $('b-unfair').style.display = 'none';
  $('hud-name').textContent = 'Range test'; $('hud-team').textContent = ''; $('hud-score').textContent = 'Aim at any sheet and fire'; $('hpfill').style.width = '100%';
  $('dead').style.display = 'none'; $('hud-clock').textContent = ''; $('ammo').textContent = '∞';
  applyGunView(); updateRangeStats();
  // live readout of whatever is in the reticle, to help calibrate
  let rateBuf = [];
  game.onFrame = (markers) => {
    const inr = markers.filter((m) => m.inRet).sort((a, b) => a.rOff - b.rOff)[0];
    rateBuf.push(markers.length ? 1 : 0); if (rateBuf.length > 60) rateBuf.shift();
    const rate = Math.round(100 * rateBuf.reduce((a, b) => a + b, 0) / rateBuf.length);
    if (now() - rangeLast > 900) $('readout').textContent = inr ? '#' + inr.id + ' · ' + (inr.distM / FT).toFixed(1) + ' ft · seen ' + rate + '% of frames' : (markers.length ? 'marker nearby, not in reticle · ' + rate + '%' : '');
  };
  startCamera();
}
async function rangeFire() {
  const g = DEFAULT_GUNS[$('rg-gun').value]; if (now() - rangeLast < 250) return;
  rangeLast = now(); sfx.fire(); vibrate(30);
  const r = await resolveShot(now(), 120);
  const hit = r.hits[0];
  const seenIds = Object.keys(r.seen);
  const entry = { t: new Date().toISOString(), distFt: +$('rg-dist').value, move: $('rg-move').value, place: $('rg-place').value, gun: g.name,
    hit: !!hit, sheet: hit ? hit.sheet : (seenIds[0] ? +seenIds[0] : ''), estFt: hit ? hit.distFt : '', seen: seenIds.length > 0, frames: r.frames, framesWithMarker: r.framesWithAny };
  game.rangeLog.push(entry); localStorage.setItem(RKEY, JSON.stringify(game.rangeLog));
  if (hit) { sfx.hit(); readout('HIT #' + hit.sheet + ' · est ' + hit.distFt + ' ft'); } else readout(entry.seen ? 'MISS (marker seen, outside reticle)' : 'MISS (no marker decoded)');
  updateRangeStats();
}
function rangeGroups() {
  const gr = {};
  game.rangeLog.forEach((e) => { const k = e.distFt + ' ft · ' + e.move + ' · ' + e.place + ' · ' + e.gun; (gr[k] = gr[k] || []).push(e); });
  return gr;
}
function updateRangeStats() {
  const k = $('rg-dist').value + ' ft · ' + $('rg-move').value + ' · ' + $('rg-place').value + ' · ' + DEFAULT_GUNS[$('rg-gun').value].name;
  const arr = rangeGroups()[k] || []; const hits = arr.filter((e) => e.hit).length;
  $('rg-stats').innerHTML = 'This setup: <b>' + hits + '/' + arr.length + '</b>' + (arr.length ? ' (' + Math.round(100 * hits / arr.length) + '%)' : '');
}
function renderRangeSummary() {
  const gr = rangeGroups();
  $('rsum-table').innerHTML = '<tr><th>Setup</th><th>Shots</th><th>Hit %</th><th>Seen %</th><th>Avg est.</th></tr>' + Object.entries(gr).map(([k, a]) => {
    const h = a.filter((e) => e.hit); const est = h.length ? (h.reduce((s, e) => s + e.estFt, 0) / h.length).toFixed(1) + ' ft' : '–';
    return '<tr><td>' + esc(k) + '</td><td>' + a.length + '</td><td>' + Math.round(100 * h.length / a.length) + '%</td><td>' + Math.round(100 * a.filter((e) => e.seen).length / a.length) + '%</td><td>' + est + '</td></tr>';
  }).join('');
  show('s-rsum');
}
function calibrate() {
  const f = cam.frames.slice(-10).flatMap((x) => x.markers.filter((m) => m.inRet));
  if (!f.length) { toast('Put a marker in the reticle first'); return; }
  const side = f.reduce((s, m) => s + m.side, 0) / f.length; const v = $('video');
  const trueM = +$('rg-dist').value * FT;
  S.focal = +(trueM * side / (S.markerIn * 0.0254) / Math.max(v.videoWidth, v.videoHeight)).toFixed(3); saveS();
  toast('Calibrated: focal factor ' + S.focal + ' (assumes you are exactly ' + $('rg-dist').value + ' ft away)', 3500);
}

// =====================================================================================
// MARKER SHEETS
// =====================================================================================
const dict = new AR.Dictionary('LT32');
function markerSVG(id, sizeIn) {
  const code = dict.codeList[id], n = 6; let r = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (code[y * n + x] === '1') r += '<rect x="' + (x + 1) + '" y="' + (y + 1) + '" width="1.02" height="1.02" fill="#fff"/>';
  const w = sizeIn ? 'width="' + sizeIn + 'in" height="' + sizeIn + 'in"' : 'width="100%"';
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" ' + w + ' shape-rendering="crispEdges"><rect width="8" height="8" fill="#000"/>' + r + '</svg>';
}
function buildPrint(preview) {
  const a = Math.max(1, Math.min(MAX_SHEET, +$('pr-from').value || 1)), b = Math.max(a, Math.min(MAX_SHEET, +$('pr-to').value || a));
  const size = +$('pr-size').value, both = $('pr-both').checked;
  if (preview) { $('pr-preview').innerHTML = ''; for (let i = a; i <= b; i++) $('pr-preview').insertAdjacentHTML('beforeend', '<div style="width:72px;background:#fff;padding:6px;border-radius:6px;color:#000;text-align:center;font-size:11px">' + markerSVG(i) + '#' + i + '</div>'); return; }
  let html = '';
  for (let i = a; i <= b; i++) (both ? ['CHEST', 'BACK'] : ['']).forEach((side) => {
    html += '<div class="sheet">' + markerSVG(i, size) + '<div class="lbl">SHEET #' + i + (side ? ' · ' + side : '') + '</div><div class="sub">Keep flat and uncovered. Print at 100% scale; marker should measure ' + size + ' in edge to edge.</div></div>';
  });
  $('printarea').innerHTML = html; S.markerIn = size; saveS(); settingsSummary();
  setTimeout(() => window.print(), 100);
}

// =====================================================================================
// WIRING
// =====================================================================================
function settingsSummary() { $('settings-sum').textContent = 'Marker ' + S.markerIn + ' in · focal ' + S.focal + ' · detect ' + S.detW + ' px'; }
function needName() { const n = $('name').value.trim(); if (!n) { toast('Enter your name first'); $('name').focus(); return null; } S.name = n; saveS(); return n; }

$('name').value = S.name; settingsSummary(); fillSelects();

$('b-host').onclick = async () => {
  const n = needName(); if (!n) return; audio();
  toast('Creating match…', 8000);
  try {
    H.m = newMatch(); $('gun-table').dataset.built = '';
    const code = await startHosting();
    game.mode = 'lobby'; onHostMsg('host', { t: 'hello', name: n, sheet: 1, gun: 'blaster' });
    clearInterval(H.tick); H.tick = setInterval(hostTick, 250);
    show('s-lobby'); toast('Match ' + code + ' is open');
    hostBroadcast({ t: 'state', m: hpub() });
  } catch (e) { toast('Could not reach the matchmaking server: ' + (e.type || e.message), 5000); }
};
$('b-join').onclick = () => { if (needName()) show('s-join'); };
$('b-join-back').onclick = () => show('s-home');
$('b-join-go').onclick = async () => {
  const code = $('joincode').value.trim().toUpperCase(); if (code.length !== 4) return toast('Codes are 4 letters');
  audio(); $('join-status').textContent = 'Connecting…';
  try { await joinHost(code); game.mode = 'lobby'; clientSend({ t: 'hello', name: S.name, sheet: 0, gun: 'blaster' }); show('s-lobby'); $('join-status').textContent = ''; }
  catch (e) { $('join-status').textContent = 'Could not join ' + code + ' (' + (e.type || e.message) + '). Check the code and that the host is on the lobby screen.'; }
};
$('my-sheet').onchange = () => clientSend({ t: 'setup', sheet: +$('my-sheet').value });
$('my-gun').onchange = () => clientSend({ t: 'setup', gun: $('my-gun').value });
$('my-team').onchange = () => clientSend({ t: 'setup', team: $('my-team').value });
$('set-mode').onchange = () => { H.m.mode = $('set-mode').value; H.dirty = true; };
['set-min', 'set-limit'].forEach((id) => ($(id).onchange = () => { H.m.minutes = +$('set-min').value; H.m.limit = +$('set-limit').value; H.dirty = true; }));
$('b-start').onclick = () => { if (Object.keys(H.m.players).length < 1) return; hostStart(); };
$('b-leave').onclick = () => { leaveNet(); stopCamera(); game.mode = ''; show('s-home'); };

$('b-range').onclick = () => enterRange();
$('b-print').onclick = () => { show('s-print'); buildPrint(true); };
['pr-from', 'pr-to'].forEach((id) => $(id).addEventListener('input', () => buildPrint(true)));
$('b-pr-back').onclick = () => show('s-home');
$('b-pr-go').onclick = () => buildPrint(false);
$('b-settings').onclick = () => { $('st-size').value = S.markerIn; $('st-focal').value = S.focal; $('st-det').value = S.detW; $('st-debug').checked = S.debug; show('s-settings'); };
$('b-st-back').onclick = () => { S.markerIn = +$('st-size').value || 7.1; S.focal = +$('st-focal').value || 0.75; S.detW = +$('st-det').value; S.debug = $('st-debug').checked; saveS(); settingsSummary(); show('s-home'); };

$('b-cam').onclick = () => startCamera();
$('fire').addEventListener('pointerdown', (e) => { e.preventDefault(); fire(); });
// Tap anywhere on the camera view also fires (lets a clip-on shell's conductive trigger work at any screen position).
$('overlay').parentElement.addEventListener('pointerdown', (e) => { if (e.target.closest('button,select,input,#rangepanel,#hud-top')) return; if (e.target.id === 'fire') return; fire(); });
$('b-unfair').onclick = () => { clientSend({ t: 'unfair', lastShot: game.lastShotInfo }); toast('Logged. Talk it over after the match.'); };
$('b-exit').onclick = () => {
  if (game.mode === 'range') { stopCamera(); game.mode = ''; game.onFrame = null; show('s-home'); return; }
  if (net.isHost && H.m && H.m.status === 'live') { checkEnd(true); return; }
  leaveNet(); stopCamera(); game.mode = ''; show('s-home');
};
['rg-dist', 'rg-move', 'rg-place', 'rg-gun'].forEach((id) => $(id).addEventListener('change', () => { applyGunView(); updateRangeStats(); }));
$('b-rg-cal').onclick = calibrate;
$('b-rg-sum').onclick = () => { stopCamera(); renderRangeSummary(); };
$('b-rsum-back').onclick = () => enterRange();
$('b-rsum-clear').onclick = () => { game.rangeLog = []; localStorage.removeItem(RKEY); renderRangeSummary(); };
$('b-rsum-csv').onclick = () => {
  const cols = ['t', 'distFt', 'move', 'place', 'gun', 'hit', 'sheet', 'estFt', 'seen', 'frames', 'framesWithMarker'];
  download('range-test.csv', cols.join(',') + '\n' + game.rangeLog.map((e) => cols.map((c) => e[c]).join(',')).join('\n'), 'text/csv');
};
$('b-res-export').onclick = () => download('match-' + net.code + '-' + new Date().toISOString().slice(0, 16).replace(':', '') + '.json', JSON.stringify({ settings: hpub(), log: H.m.log }, null, 1), 'application/json');
$('b-res-lobby').onclick = () => { H.m.status = 'lobby'; game.mode = 'lobby'; H.dirty = true; show('s-lobby'); renderLobby(); };

// test hooks for automated checks
window.__lt = { cam, game, H, net, S, markerSVG, resolveShot, onHostMsg };
})();
