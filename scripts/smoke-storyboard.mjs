/**
 * Storyboards, end to end in the real app, with real mouse and key events:
 *   1. images picked in an order become shots in that order, as copies;
 *   2. typing: click a caption, Tab from field to field and shot to shot;
 *   3. dragging a shot reorders it, and undo puts it back;
 *   4. changing template keeps every word and picture;
 *  4b. so does changing the picture shape, by name, typed or from the menu;
 *   5. a picture dragged out returns whole and leaves its text; dragged in, it
 *      fills the empty shot;
 *   6. Delete takes the open shot, never the storyboard around it;
 *   7. moving, resizing, nudging and crossing a group keep it in one piece;
 *   8. a picture can be slid inside its frame;
 *   9. save, reopen and session recovery bring all of it back;
 *  10. Copy shot list, the printable PDF, the Viewer and the PNG;
 *  11. shots and storyboards copy, and a shot moves between two storyboards;
 *  12. an empty storyboard from the Add panel fills up from dropped files;
 *  13. in split view, the bar and the text card stay in their own pane.
 *
 * Set REFBOARD_SMOKE_SHOT_DIR to save screenshots, REFBOARD_SMOKE_SIZE
 * (1024x700) for a window that size, and REFBOARD_SMOKE_PHOTOS to a folder of
 * six pictures to use instead of the generated ones.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { removeProfileDir } from './smoke-profile-cleanup.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packaged = process.env.REFBOARD_SMOKE_EXECUTABLE;
const electron = packaged || path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const profile = await mkdtemp(path.join(os.tmpdir(), 'refboard-storyboard-'));
const files = await mkdtemp(path.join(os.tmpdir(), 'refboard-storyboard-files-'));
const boardFile = path.join(files, 'storyboard.refboard');
const shotDir = process.env.REFBOARD_SMOKE_SHOT_DIR || '';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/* A picture whose left and right halves differ, so a crop can be checked. */
function makePng(w, h, left, right) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), ...Array.from({ length: w }, (_, x) => Buffer.from(x < w / 2 ? left : right))]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}
const COLORS = [[200, 60, 60], [60, 160, 80], [70, 90, 210], [210, 170, 40], [150, 70, 190], [40, 170, 180]];
const SIZES = [[600, 400], [400, 600], [600, 400], [500, 500], [800, 300], [600, 400]];
const pictures = process.env.REFBOARD_SMOKE_PHOTOS
  ? await Promise.all((await readdir(process.env.REFBOARD_SMOKE_PHOTOS)).filter(f => /\.(jpe?g|png)$/i.test(f)).slice(0, 6)
    .map(async f => [f, await readFile(path.join(process.env.REFBOARD_SMOKE_PHOTOS, f))]))
  : COLORS.map((c, i) => [`p${i}.png`, makePng(...SIZES[i], c, c.map(v => v >> 1))]);

const child = spawn(electron, [...(packaged ? [] : ['.']), '--remote-debugging-port=0', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion', `--user-data-dir=${profile}`], {
  cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
});
let stderr = '';
child.stderr.setEncoding('utf8');
child.stderr.on('data', chunk => { stderr += chunk; });

async function debuggerPort() {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (child.exitCode !== null) throw new Error(`Electron exited before smoke setup (${child.exitCode})\n${stderr}`);
    try {
      const [port] = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
      if (/^\d+$/.test(port)) return Number(port);
    } catch { /* wait for Chromium */ }
    await delay(100);
  }
  throw new Error(`Electron debugging port did not become ready\n${stderr}`);
}

async function attach(port) {
  let target = null;
  for (let attempt = 0; attempt < 100 && !target; attempt++) {
    try {
      target = (await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json()))
        .find(t => t.type === 'page' && /index\.html/i.test(t.url || '') && !/pane=secondary/i.test(t.url || ''));
    } catch { /* retry */ }
    if (!target) await delay(100);
  }
  if (!target) throw new Error('no board page target');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let nextId = 0;
  const pending = new Map();
  const thrown = [];
  socket.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (!msg.id) { if (msg.method === 'Runtime.exceptionThrown') thrown.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text); return; }
    const h = pending.get(msg.id);
    if (!h) return;
    pending.delete(msg.id);
    if (msg.error) h.reject(new Error(msg.error.message)); else h.resolve(msg.result);
  };
  socket.onclose = () => { for (const h of pending.values()) h.reject(new Error('CDP socket closed')); pending.clear(); };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const run = async expression => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    return res.result.value;
  };
  return { send, run, thrown, close: () => socket.close() };
}

async function until(what, probe, tries = 150) {
  for (let i = 0; i < tries; i++) {
    const value = await probe();
    if (value) return value;
    await delay(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const step = name => console.log(`  ok  ${name}`);
let failed = null;
let thrown = [];
try {
  const page = await attach(await debuggerPort());
  const { send, run } = page;
  thrown = page.thrown;
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  await until('startup', () => run('!!window.RefBoard?.startupComplete').catch(() => false));
  const wanted = /^(\d+)x(\d+)$/.exec(process.env.REFBOARD_SMOKE_SIZE || '');
  if (wanted) {
    await send('Emulation.setDeviceMetricsOverride', { width: Number(wanted[1]), height: Number(wanted[2]), deviceScaleFactor: 0, mobile: false });
    await delay(500);
  }
  console.log(`  window ${await run('innerWidth+"x"+innerHeight')}`);
  if (shotDir) await mkdir(shotDir, { recursive: true });

  const shoot = async name => {
    if (!shotDir) return;
    await delay(700);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(shotDir, name), Buffer.from(shot.data, 'base64'));
  };
  const mouse = (type, [x, y], { clickCount = 1, held = false, modifiers = 0 } = {}) => send('Input.dispatchMouseEvent', {
    type, x, y, clickCount, modifiers, button: type === 'mouseMoved' && !held ? 'none' : 'left', buttons: type === 'mousePressed' || held ? 1 : 0,
  });
  const press = async (at, { clicks = 1, modifiers = 0 } = {}) => {
    await mouse('mouseMoved', at);
    for (let n = 1; n <= clicks; n++) { await mouse('mousePressed', at, { clickCount: n, modifiers }); await mouse('mouseReleased', at, { clickCount: n, modifiers }); }
    await delay(120);
  };
  const drag = async (from, to, before = null) => {
    await mouse('mouseMoved', from);
    await mouse('mousePressed', from);
    for (let i = 1; i <= 10; i++) await mouse('mouseMoved', [from[0] + (to[0] - from[0]) * i / 10, from[1] + (to[1] - from[1]) * i / 10], { held: true });
    if (before) await before();
    await mouse('mouseReleased', to);
    await delay(150);
  };
  const KEYS = { Tab: 9, Enter: 13, Escape: 27, Delete: 46, ArrowRight: 39, ArrowLeft: 37, z: 90, a: 65 };
  const key = async (name, modifiers = 0) => {
    const e = { key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: KEYS[name], modifiers };
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...e });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...e });
    await delay(100);
  };
  const CTRL = 2, SHIFT = 8;
  const type = async text => { await send('Input.insertText', { text }); await delay(60); };
  const click = async selector => {
    const at = await run(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;const r=e.getBoundingClientRect();return r.width?[r.left+r.width/2,r.top+r.height/2]:null;})()`);
    assert.ok(at, `${selector} is on screen`);
    await press(at);
  };
  /* Board rectangle to a client point; fx, fy are where in it (0..1). */
  const on = (r, fx = 0.5, fy = 0.5) => run(`(()=>{const v=RefBoard.state.view,b=document.querySelector('#board').getBoundingClientRect();
    return [b.left+v.tx+(${r.x}+${r.w}*${fx})*v.s, b.top+v.ty+(${r.y}+${r.h}*${fy})*v.s];})()`);
  const boards = () => run('RefBoard.storyboardsForTest()');
  const board = async () => (await boards())[0];
  const items = () => run('RefBoard.state.items.map(i=>({...i}))');
  const undo = async () => { await key('z', CTRL); await delay(150); };
  const settle = () => delay(500);               // the view animates to a new storyboard
  const texts = b => b.shots.map(s => [s.camera, s.sec, s.action, s.talk]);
  const addPictures = list => run(`(async()=>{const list=${JSON.stringify(list.map(([n, b]) => [n, b.toString('base64')]))};
    const fs=list.map(([n,b])=>new File([Uint8Array.from(atob(b),c=>c.charCodeAt(0))],n,{type:/png$/i.test(n)?'image/png':'image/jpeg'}));
    await RefBoard.addFiles(fs,null);})()`);
  /* Every picture sits exactly in its frame, filling it without distortion. */
  const checkFrames = async (what, b) => {
    b ||= await board();
    const all = await items();
    for (const [i, s] of b.shots.entries()) {
      if (!s.itemId) continue;
      const it = all.find(x => x.id === s.itemId);
      for (const k of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(it[k] - s.pic[k]) < 0.01, `${what}: shot ${i + 1} ${k} ${it[k]} vs ${s.pic[k]}`);
      const size = await run(`(()=>{const m=RefBoard.images.get(${JSON.stringify(it.imgId)});return [m.w,m.h];})()`);
      const shape = ((it.crop.r - it.crop.l) * size[0]) / ((it.crop.b - it.crop.t) * size[1]);
      assert.ok(Math.abs(shape / (it.w / it.h) - 1) < 0.001, `${what}: shot ${i + 1} is not stretched`);
    }
    return b;
  };

  await run(`(async()=>{document.querySelector('#rwNewBoard').click();for(let i=0;i<100&&RefBoard.onLanding;i++)await new Promise(r=>setTimeout(r,50));})()`);
  await delay(400);

  /* 1 ---------------------------------------------------------------- */
  await addPictures(pictures);
  await run('RefBoard.fitAll()');
  await settle();
  const originals = await items();
  assert.equal(originals.length, 6);
  const order = [2, 0, 5, 1, 4, 3].map(i => originals[i]);
  await key('Escape');
  for (const [i, it] of order.entries()) await press(await on(it), { modifiers: i ? SHIFT : 0 });
  await click('#sStoryboard');
  await shoot('1-pick.png');
  await click('#sbPop [data-sb-make="wide"]');
  await settle();
  let b = await checkFrames('made');
  assert.equal((await boards()).length, 1);
  assert.deepEqual(b.shots.map(s => s.imgId), order.map(it => it.imgId), 'shots follow the order the images were picked');
  assert.deepEqual((await items()).filter(i => originals.some(o => o.id === i.id)), originals, 'the originals have not moved');
  assert.equal(await run('RefBoard.images.size'), 6, 'copies share the stored pictures');
  assert.ok(b.y > Math.max(...originals.map(i => i.y + i.h)), 'it lands clear of the originals');
  assert.match(await run('document.querySelector("#toast").textContent'), /made from 6 images/);
  assert.equal(b.active, b.shots[0].id, 'the first shot is open');
  await shoot('2-made.png');
  step('picked images become shots in that order');

  /* 2 ---------------------------------------------------------------- */
  await press(await on(b.shots[1].cap, 0.5, 0.45));
  assert.equal(await run('document.activeElement.dataset.f'), 'action', 'a click on an empty caption starts with what happens');
  await press(await on(b.shots[0].pic));
  await key('Enter');
  assert.equal(await run('document.activeElement.dataset.f'), 'action', 'so does Enter on an open shot');
  const story = [
    ['Extreme wide, slow push in', '5', 'An empty road curls under the cliffs. Mist sits on the ridge.', 'I left before anyone was awake.'],
    ['Wide, locked off', '4', 'The valley floor. Only the water moves.', ''],
    ['Drone, rising over the falls', '6', 'The falls drop into the trees. Their roar takes over the sound.', 'You hear it long before you see it.'],
    ['Close-up, handheld', '3', 'Red blossom on a clear sky. The roar cuts to wind.', ''],
    ['Low angle, static', '5', 'Last sun on the rock. Shadows climb.', 'By evening I had stopped checking the time.'],
    ['Wide, slow pull back', '8', 'People at the edge, tiny above the fjord. Hold, then cut to black.', 'That was the whole point.'],
  ];
  await key('Tab', SHIFT);
  await key('Tab', SHIFT);
  assert.equal(await run('document.activeElement.dataset.f'), 'camera');
  for (const shot of story) for (const field of shot) { if (field) await type(field); await key('Tab'); }
  b = await checkFrames('typed');
  assert.deepEqual(texts(b), story, 'Tab carried the typing through every field of every shot');
  await key('Escape');
  await key('Escape');
  assert.equal((await board()).active, null);
  assert.equal(await run('getComputedStyle(document.querySelector("#sbEditor")).display'), 'none');
  await press(await on(b.title, 0.1));
  await type('Into the quiet');
  await key('Enter');
  assert.equal((await board()).name, 'Into the quiet');
  assert.equal(await run('getComputedStyle(document.querySelector("#sbTitleEdit")).display'), 'none');
  await shoot('3-wide.png');
  // One field, one undo step.
  await press(await on(b.shots[1].cap, 0.3, 0.75));
  const field = await run('document.activeElement.dataset.f');
  assert.equal(field, 'action');
  await type(' More.');
  await type(' And more.');
  await key('Escape');
  await undo();
  assert.deepEqual(texts(await board()), story, `undo takes back the whole visit to ${field}`);
  step('typing, Tab and undo');

  /* 3 ---------------------------------------------------------------- */
  b = await board();
  const ids = x => x.shots.map(s => s.id);
  const was = ids(b);
  await drag(await on(b.shots[4].pic), await on(b.shots[0].pic, 0.1, 0.5), () => shoot('4-reorder.png'));
  b = await checkFrames('reordered');
  assert.deepEqual(ids(b), [was[4], was[0], was[1], was[2], was[3], was[5]]);
  assert.equal(b.shots[0].action, story[4][2], 'its text went with it');
  await undo();
  b = await checkFrames('order undone');
  assert.deepEqual(ids(b), was);
  await press(await on(b.shots[1].pic));
  await click('#sSbLater');
  assert.deepEqual(ids(await board()), [was[0], was[2], was[1], was[3], was[4], was[5]]);
  await undo();
  step('dragging and the arrows reorder shots');

  /* 4 ---------------------------------------------------------------- */
  const imgs = b.shots.map(s => s.imgId);
  for (const tpl of ['vertical', 'list', 'wide']) {
    await press(await on(b.shots[2].pic));
    await click(`#selbar [data-sb-tpl="${tpl}"]`);
    b = await checkFrames(tpl);
    assert.equal(b.tpl, tpl);
    assert.deepEqual(texts(b), story, `${tpl} keeps the text`);
    assert.deepEqual(b.shots.map(s => s.imgId), imgs, `${tpl} keeps the pictures`);
    await run('RefBoard.fitAll()');
    await run(`(()=>{const g=RefBoard.storyboardsForTest()[0],c=document.querySelector('#board').getBoundingClientRect(),s=Math.min(c.width*.86/g.w,(c.height-170)/g.h);
      Object.assign(RefBoard.state.view,{s,tx:c.width/2-(g.x+g.w/2)*s,ty:80-g.y*s});RefBoard.invalidate();})()`);
    await delay(100);
    await key('Escape');
    await press(await on(b.shots[2].cap, tpl === 'list' ? 0.1 : 0.5, 0.5));
    assert.equal(await run('document.activeElement.closest("#sbEditor")?.id'), 'sbEditor', `${tpl}: a click on text edits it`);
    if (tpl === 'list') assert.equal(await run('document.activeElement.dataset.f'), 'action', 'the column that was clicked');
    await shoot(`5-${tpl}.png`);
    await key('Escape');
  }
  step('templates swap without losing anything');

  /* The card with the open shot's text: one size, on screen, beside the picture. */
  const card = () => run(`(()=>{const e=document.querySelector('#sbEditor'),r=e.getBoundingClientRect(),c=document.querySelector('#board').getBoundingClientRect(),
    bar=document.querySelector('#selbar').getBoundingClientRect();
    return {shown:getComputedStyle(e).display!=='none',l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height,
      pane:{l:c.left,t:Math.max(c.top,bar.bottom),r:innerWidth,b:innerHeight}};})()`);
  /* Zooms so one storyboard unit is `zoom` pixels, with the picture's centre at fx, fy of the window. */
  const look = async (pic, zoom, fx, fy) => {
    await run(`(()=>{const v=RefBoard.state.view,k=RefBoard.storyboardsForTest()[0].scale,s=${zoom}/k;
      Object.assign(v,{s,tx:innerWidth*${fx}-(${pic.x + pic.w / 2})*s,ty:innerHeight*${fy}-(${pic.y + pic.h / 2})*s});RefBoard.invalidate();})()`);
    await delay(80);
    const [l, t] = await on(pic, 0, 0), [r, b2] = await on(pic, 1, 1);
    return { l, t, r, b: b2 };
  };
  const checkCard = (what, c, pic) => {
    const { pane } = c;
    assert.ok(c.shown, `${what}: the card is shown`);
    assert.ok(c.l >= pane.l && c.t >= pane.t && c.r <= pane.r && c.b <= pane.b, `${what}: the card is on screen (${JSON.stringify(c)})`);
    const roomX = pane.r - pane.l >= c.w + 16, roomY = pane.b - pane.t >= c.h + 16;
    const room = (roomX && (pane.b - pic.b >= c.h + 16 || pic.t - pane.t >= c.h + 16)) || (roomY && (pane.r - pic.r >= c.w + 16 || pic.l - pane.l >= c.w + 16));
    const over = Math.min(c.r, pic.r) - Math.max(c.l, pic.l) > 1 && Math.min(c.b, pic.b) - Math.max(c.t, pic.t) > 1;
    assert.ok(!room || !over, `${what}: the card leaves the picture clear (card ${JSON.stringify(c)}, picture ${JSON.stringify(pic)})`);
  };
  const fields = () => run(`[...document.querySelectorAll('#sbEditor [data-f]')].map(e=>e.dataset.f)`);
  let size = null;
  for (const tpl of ['vertical', 'list', 'wide']) {
    await run('RefBoard.fitAll()');
    await settle();
    await key('Escape'); await key('Escape');
    b = await board();
    await press(await on(b.shots[2].pic));
    await click(`#selbar [data-sb-tpl="${tpl}"]`);
    b = await board();
    assert.deepEqual(await fields(), ['camera', 'sec', 'action', 'talk'], 'one field order everywhere');
    // Shot 3 ends a row of the wide template, and is an ordinary one in the others.
    for (const zoom of [0.15, 0.4, 1, 2.5]) {
      for (const [where, fx, fy] of [['middle', 0.5, 0.45], ['right edge', 0.93, 0.4], ['left edge', 0.07, 0.4], ['bottom edge', 0.5, 0.93], ['corner', 0.93, 0.93]]) {
        const what = `${tpl} at ${zoom * 100}%, ${where}`;
        const pic = await look(b.shots[2].pic, zoom, fx, fy);
        const c = await card();
        checkCard(what, c, pic);
        size ||= c;
        assert.ok(Math.abs(c.w - 340) < 0.5 && Math.abs(c.h - size.h) < 0.5, `${what}: ${c.w}x${c.h}, not one size`);
        if (where === 'middle' || (where === 'corner' && zoom === 0.4)) await shoot(`5-${tpl}-${zoom * 100}-${where}.png`);
      }
    }
    // Under the picture where there is room; a list row has its text beside it.
    const pic = await look(b.shots[2].pic, 0.4, 0.4, 0.3);
    const c = await card();
    if (tpl === 'list') assert.ok(c.l >= pic.r && Math.abs(c.t - pic.t) < 8, `list: the card starts at the text (${JSON.stringify([c, pic])})`);
    else assert.ok(Math.abs(c.l - pic.l) < 1.5 && Math.abs(c.t - pic.b - 8) < 1.5, `${tpl}: the card is under the picture (${JSON.stringify([c, pic])})`);
  }
  // The last shot, at the edges of the window.
  b = await board();
  await look(b.shots[5].pic, 0.4, 0.5, 0.5);
  await key('Escape'); await key('Escape');
  await press(await on(b.shots[5].pic));
  for (const [fx, fy] of [[0.9, 0.9], [0.5, 0.95], [0.95, 0.5]]) checkCard(`last shot at ${fx}, ${fy}`, (await look(b.shots[5].pic, 0.4, fx, fy), await card()), await look(b.shots[5].pic, 0.4, fx, fy));
  // Off screen it goes with its shot, unless something is being typed.
  await look(b.shots[5].pic, 0.4, 0.5, 3);
  assert.equal((await card()).shown, false, 'scrolled away, the card goes too');
  await key('Enter');
  checkCard('Enter on a shot out of view', await card(), { l: 0, t: 1e6, r: 0, b: 1e6 });
  assert.equal(await run('document.activeElement.dataset.f'), 'action');
  await look(b.shots[5].pic, 0.4, -2, 0.5);
  checkCard('typing out of view', await card(), { l: -1e6, t: 0, r: -1e6, b: 0 });
  await type(' Kept.');
  assert.equal((await board()).shots[5].action, `${story[5][2]} Kept.`);
  await key('Escape');
  await delay(80);
  assert.equal((await card()).shown, false, 'done typing, it goes');
  await undo();
  assert.deepEqual(texts(await board()), story);
  // Typing more lines never moves the card to another side; a long text scrolls inside.
  let at = await look(b.shots[5].pic, 0.4, 0.5, 0.5);
  const tall = (await card()).h;
  const height = await run('innerHeight');
  at = await look(b.shots[5].pic, 0.4, 0.4, (height - 8 - tall - 8 - 10 - (at.b - at.t) / 2) / height);
  await key('Enter');
  const start = await card();
  assert.ok(start.t >= at.b, 'under the picture, with 10px to spare');
  for (let i = 0; i < 12; i++) {
    await type('\nline');
    const c = await card();
    assert.ok(Math.abs(c.l - start.l) < 0.5, `line ${i + 1} left the card on its side`);
    assert.ok(c.b <= height && c.t >= c.pane.t, `line ${i + 1} left it on screen`);
  }
  const area = () => run(`(()=>{const e=document.querySelector('#sbEditor [data-f="action"]');return {h:e.offsetHeight,top:e.scrollTop,room:e.scrollHeight-e.clientHeight,zoom:RefBoard.state.view.s};})()`);
  let long = await area();
  assert.ok(long.h <= 160 && long.room > 20 && long.top > long.room - 25, `a long text scrolls in its field (${JSON.stringify(long)})`);
  await shoot('5-long.png');
  const wheel = async deltaY => {
    const p = await run(`(()=>{const r=document.querySelector('#sbEditor [data-f="action"]').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2];})()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p[0], y: p[1], deltaX: 0, deltaY });
    await delay(350);
    return area();
  };
  const up = await wheel(-400);
  assert.ok(up.top < 1 && up.zoom === long.zoom, `the wheel scrolls the text (${JSON.stringify(up)})`);
  assert.ok((await wheel(-40)).zoom > long.zoom, 'and zooms the board once the text is at its end');
  await key('Escape');
  await undo();
  assert.deepEqual(texts(await board()), story);
  // The storyboard's name is typed at one size too.
  await key('Escape');
  for (const zoom of [0.4, 1, 2.5]) {
    await look(b.title, zoom, 0.4, 0.4);
    await press(await on(b.title, 0.1));
    const t = await run(`(()=>{const e=document.querySelector('#sbTitleEdit'),r=e.getBoundingClientRect();return {w:r.width,h:r.height,l:r.left,r:r.right,mid:r.top+r.height/2,on:document.activeElement===e};})()`);
    const name = await on(b.title, 0, 0.5);
    assert.ok(t.on && Math.abs(t.w - 300) < 0.5 && Math.abs(t.h - 30) < 0.5, `the name field at ${zoom}: ${JSON.stringify(t)}`);
    assert.ok(Math.abs(t.mid - name[1]) < 1.5 && Math.abs(t.l - Math.max(8, name[0] - 8)) < 1.5, `is at the name (${JSON.stringify([t, name])})`);
    if (zoom === 0.4) await shoot('5-name.png');
    await key('Escape');
  }
  await key('Escape');
  await run('RefBoard.fitAll()');
  await settle();
  step('the text card keeps one size and stays beside its picture');

  /* 4b --------------------------------------------------------------- */
  const lookAll = () => run(`(()=>{const g=RefBoard.storyboardsForTest()[0],c=document.querySelector('#board').getBoundingClientRect(),s=Math.min(c.width*.86/g.w,(c.height-170)/g.h);
    Object.assign(RefBoard.state.view,{s,tx:c.width/2-(g.x+g.w/2)*s,ty:80-g.y*s});RefBoard.invalidate();})()`);
  const across = x => x.shots.filter(s => Math.abs(s.pic.y - x.shots[0].pic.y) < 1).length;
  const shapeText = () => run('document.querySelector("#sSbShape span").textContent');
  const shapeOpen = () => run('document.querySelector("#sbShapePop").classList.contains("open")');
  const shaped = async (what, tpl, ratio, cols, aspect) => {
    b = await checkFrames(what);
    assert.deepEqual([b.tpl, b.ratio, across(b)], [tpl, ratio, cols], what);
    assert.ok(Math.abs(b.shots[0].pic.w / b.shots[0].pic.h / aspect - 1) < 1e-6, `${what}: shape`);
    assert.deepEqual(texts(b), story, `${what} keeps the text`);
    assert.deepEqual(b.shots.map(s => s.imgId), imgs, `${what} keeps the pictures`);
  };
  const pick = async ratio => { await click('#sSbShape'); await click(`#sbShapePop [data-ratio="${ratio}"]`); assert.equal(await shapeOpen(), false); };
  const typeShape = async text => {
    await click('#sSbShape');
    await click('#sbShapePop input');
    await key('a', CTRL);
    await type(text);
  };
  // Only a key press that carries its character submits a form.
  const submit = async () => {
    const e = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...e });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...e });
    await delay(100);
  };
  b = await board();
  const plainShape = b;
  await press(await on(b.shots[2].pic));
  assert.equal(await shapeText(), '16:9');
  // A picture slid in its frame stays where it was slid to.
  await run(`(()=>{const it=RefBoard.state.items.find(i=>i.id===${JSON.stringify(b.shots[1].itemId)});it.sbPos={x:.2,y:.8};RefBoard.syncGroupFramesForTest();})()`);
  const posOf = async () => (await items()).find(i => i.id === b.shots[1].itemId).sbPos;
  const slidCrop = (await board()).shots[1].crop;

  await click('#sSbShape');
  await shoot('4b-shape-pop.png');
  await key('Escape');
  assert.deepEqual([await shapeOpen(), (await board()).active], [false, b.shots[2].id], 'Esc closes only the menu');
  await pick('21:9');
  await shaped('21:9', 'wide', '21:9', 3, 21 / 9);
  assert.equal(await shapeText(), '21:9');
  await lookAll();
  await press(await on(b.shots[1].cap, 0.5, 0.5));
  await shoot('4b-21x9.png');
  await key('Escape');
  // Reordering works on the new grid.
  await drag(await on(b.shots[4].pic), await on(b.shots[0].pic, 0.1, 0.5));
  assert.deepEqual(ids(await checkFrames('21:9 reordered')), [was[4], was[0], was[1], was[2], was[3], was[5]]);
  await undo();
  await shaped('21:9 again', 'wide', '21:9', 3, 21 / 9);

  await press(await on(b.shots[2].pic));
  await typeShape('1920x800');
  await submit();
  await shaped('1920x800', 'wide', '2.4:1', 3, 2.4);
  await undo();
  await shaped('typed shape undone', 'wide', '21:9', 3, 21 / 9);
  await press(await on(b.shots[2].pic));
  for (const bad of ['9:1', 'wide']) {
    await typeShape(bad);
    await click('#sbShapePop form button');
    assert.equal(await shapeOpen(), true);
    assert.match(await run('document.querySelector("#sbShapePop .sb-shapes-error").textContent'), /1:4 and 4:1/);
    if (bad === '9:1') await shoot('4b-refused.png');
    await key('Escape');
    assert.equal(await shapeOpen(), false, 'Esc works from the field');
    await shaped(`${bad} refused`, 'wide', '21:9', 3, 21 / 9);
  }
  // Tall belongs to Vertical, wide to Wide, each in one undo step.
  await pick('4:5');
  await shaped('4:5', 'vertical', '4:5', 5, 4 / 5);
  await lookAll();
  await press(await on(b.shots[1].cap, 0.5, 0.5));
  await shoot('4b-4x5.png');
  await key('Escape');
  await undo();
  await shaped('4:5 undone', 'wide', '21:9', 3, 21 / 9);
  await pick('9:16');
  await shaped('9:16', 'vertical', null, 6, 9 / 16);
  await pick('1:1');
  await shaped('1:1', 'wide', '1:1', 4, 1);
  await lookAll();
  await press(await on(b.shots[2].pic));
  await shoot('4b-1x1.png');
  await click('#selbar [data-sb-tpl="list"]');
  await shaped('list 1:1', 'list', '1:1', 1, 1);
  await lookAll();
  await shoot('4b-list-1x1.png');
  await click('#selbar [data-sb-tpl="vertical"]');
  await shaped('Vertical drops 1:1', 'vertical', null, 6, 9 / 16);
  await undo();
  await shaped('template undone', 'list', '1:1', 1, 1);
  await click('#selbar [data-sb-tpl="wide"]');
  await shaped('Wide keeps 1:1', 'wide', '1:1', 4, 1);

  // From the right-click menu, and with the keyboard alone.
  const menuItem = async (root, text) => press(await run(`(()=>{const r=[...document.querySelectorAll('${root} .mi')].find(e=>e.textContent.startsWith(${JSON.stringify(text)})).getBoundingClientRect();return [r.left+20,r.top+r.height/2];})()`));
  const openMenu = async () => {
    const at = await on(b.shots[1].pic);
    for (const kind of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type: kind, x: at[0], y: at[1], button: 'right', buttons: kind === 'mousePressed' ? 2 : 0, clickCount: 1 });
    await delay(150);
    await menuItem('#ctxmenu', 'Picture shape');
  };
  await openMenu();
  await shoot('4b-menu.png');
  await menuItem('#ctxSub', '2.39:1');
  await shaped('menu 2.39:1', 'wide', '2.39:1', 3, 2.39);
  await openMenu();
  await menuItem('#ctxSub', 'Custom');
  assert.equal(await run('document.activeElement===document.querySelector("#sbShapePop input")'), true, 'Custom goes straight to the field');
  await type('4:1');
  await submit();
  await shaped('4:1', 'wide', '4:1', 2, 4);
  await run('document.querySelector("#sSbShape").focus()');
  await key('Enter');
  assert.equal(await run('document.activeElement===document.querySelector("#sbShapePop input")'), true);
  await key('Tab', SHIFT);
  assert.equal(await run('document.activeElement.dataset.ratio'), '9:16');
  await key('Escape');
  assert.equal(await run('document.activeElement.id'), 'sSbShape', 'Esc gives the focus back');

  // Locked: the shape cannot be changed.
  await click('#sGroupLock');
  assert.equal(await run('document.querySelector("#sSbShape").disabled'), true);
  await click('#sGroupLock');

  // The bar has to fit a split pane, with the longest shape still readable.
  await press(await on(b.shots[1].pic));
  await pick('2.39:1');
  await shaped('2.39:1', 'wide', '2.39:1', 3, 2.39);
  const win = await run('[innerWidth,innerHeight]');
  await send('Emulation.setDeviceMetricsOverride', { width: 680, height: win[1], deviceScaleFactor: 0, mobile: false });
  await delay(400);
  const bar = await run(`(()=>{const e=document.querySelector('#selbar'),r=e.getBoundingClientRect(),s=document.querySelector('#sSbShape span').getBoundingClientRect();return {l:r.left,r:r.right,over:e.lastElementChild.getBoundingClientRect().right-r.right,text:s.width};})()`);
  assert.ok(bar.l >= 0 && bar.r <= 680 && bar.over <= 0 && bar.text > 15, `the bar fits 680 px (${JSON.stringify(bar)})`);
  await click('#sSbShape');
  const pop = await run(`(()=>{const r=document.querySelector('#sbShapePop').getBoundingClientRect();return [r.left,r.right];})()`);
  assert.ok(pop[0] >= 0 && pop[1] <= 680);
  await shoot('4b-680.png');
  await key('Escape');
  if (wanted) await send('Emulation.setDeviceMetricsOverride', { width: win[0], height: win[1], deviceScaleFactor: 0, mobile: false });
  else await send('Emulation.clearDeviceMetricsOverride');
  await delay(400);

  // Saved and opened again.
  await pick('21:9');
  await shaped('21:9 to save', 'wide', '21:9', 3, 21 / 9);
  const shapeFile = path.join(files, 'shape.refboard');
  const savedShape = await board();
  assert.equal(await run(`RefBoard.saveBoardFile({filePath:${JSON.stringify(shapeFile)},silent:true})`), true);
  await run(`(async()=>{document.querySelector('#sidebarHome').click();for(let i=0;i<100&&!RefBoard.onLanding;i++)await new Promise(r=>setTimeout(r,50));
    document.querySelector('#rwNewBoard').click();for(let i=0;i<100&&RefBoard.onLanding;i++)await new Promise(r=>setTimeout(r,50));await new Promise(r=>setTimeout(r,300));
    await RefBoard.openBoardFromPath(${JSON.stringify(shapeFile)});})()`);
  await settle();
  await shaped('21:9 reopened', 'wide', '21:9', 3, 21 / 9);
  assert.deepEqual(b.shots, savedShape.shots);

  // A second storyboard, made at 21:9 in one click.
  await run(`(()=>{RefBoard.state.sel=new Set(${JSON.stringify(order.map(i => i.id))});RefBoard.updateSelBarForTest();RefBoard.fitAll();})()`);
  await settle();
  await click('#sStoryboard');
  await shoot('4b-make-pop.png');
  await click('#sbPop [data-ratio="21:9"]');
  await settle();
  const made = (await boards()).find(x => x.id !== b.id);
  assert.deepEqual([made.tpl, made.ratio, across(made), made.shots.length], ['wide', '21:9', 3, 6]);
  await checkFrames('made at 21:9', made);
  await undo();
  assert.equal((await boards()).length, 1);

  // Back to 16:9, and everything is where it was.
  b = await board();
  await lookAll();
  await press(await on(b.shots[2].pic));
  await pick('16:9');
  await shaped('16:9 again', 'wide', null, 3, 16 / 9);
  assert.deepEqual(await posOf(), { x: 0.2, y: 0.8 });
  assert.deepEqual(b.shots[1].crop, slidCrop);
  await run(`(()=>{const it=RefBoard.state.items.find(i=>i.id===${JSON.stringify(b.shots[1].itemId)});it.sbPos={x:.5,y:.5};RefBoard.syncGroupFramesForTest();})()`);
  assert.deepEqual((await board()).shots, plainShape.shots, 'nothing is left of the other shapes');
  step('picture shapes');

  /* 5 ---------------------------------------------------------------- */
  b = await board();
  const taken = b.shots[1];
  const before = await items();
  await drag(await on(taken.pic), await on({ x: b.x, y: b.y, w: b.w, h: b.h }, 1.04, 0.6));
  b = await checkFrames('picture out');
  assert.equal(b.shots.length, 6);
  assert.equal(b.shots[1].itemId, null, 'the shot is empty');
  assert.equal(b.shots[1].action, story[1][2], 'and keeps its text');
  const free = (await items()).find(i => i.id === taken.itemId);
  assert.equal(free.groupId, null);
  assert.deepEqual(free.crop, { l: 0, t: 0, r: 1, b: 1 }, 'the picture is whole again');
  assert.equal('panelId' in free || 'sbBase' in free, false);
  await shoot('6-out.png');
  await key('Escape');                           // the open shot's card floats over whatever is beside it
  await drag(await on(free), await on(b.shots[1].pic), () => shoot('7-in.png'));
  b = await checkFrames('picture in');
  assert.equal(b.shots.length, 6, 'it filled the empty shot instead of adding one');
  assert.equal(b.shots[1].itemId, taken.itemId);
  // Dropped between two filled shots it becomes a new one.
  const loose = (await items()).find(i => i.id === originals[0].id);
  await run('RefBoard.fitAll()');
  await delay(200);
  await key('Escape'); await key('Escape');
  await drag(await on(loose), await on(b.shots[1].pic, 0.05, 0.5));
  b = await checkFrames('new shot');
  assert.equal(b.shots.length, 7);
  assert.equal(b.shots[1].itemId, loose.id);
  assert.deepEqual([b.shots[0].action, b.shots[2].action], [story[0][2], story[1][2]]);
  await undo();
  assert.deepEqual((await items()).find(i => i.id === loose.id), loose, 'undo gives it back exactly');
  b = await checkFrames('new shot undone');
  assert.equal(b.shots.length, 6);
  // Held near its end, its middle stays outside: the pointer decides.
  const edge = b.shots[0].pic.x + b.shots[0].pic.w * 0.1;
  assert.ok(edge - loose.w * 0.45 < b.x, 'the middle is outside the storyboard');
  await drag(await on(loose, 0.95), await on(b.shots[0].pic, 0.1, 0.5), () => shoot('7-by-its-end.png'));
  b = await checkFrames('held by its end');
  assert.equal(b.shots.length, 7);
  assert.equal(b.shots[0].itemId, loose.id, 'it goes where the pointer is');
  await undo();
  // Only touching the storyboard, with pointer and middle outside, it stays loose.
  await drag(await on(loose, 0.05), await on({ x: b.x - loose.w * 0.6, y: b.y, w: 0, h: b.h }, 0, 0.5));
  b = await checkFrames('only touching');
  assert.equal(b.shots.length, 6);
  const beside = (await items()).find(i => i.id === loose.id);
  assert.ok(!beside.groupId && beside.x + beside.w > b.x && beside.x < b.x, 'overlapping is not enough');
  await undo();
  assert.deepEqual((await items()).find(i => i.id === loose.id), loose);
  b = await board();
  step('pictures go in and out');

  /* 6 ---------------------------------------------------------------- */
  await press(await on(b.shots[3].pic));
  await key('Delete');
  b = await checkFrames('shot removed');
  assert.deepEqual(ids(b), was.filter((_, i) => i !== 3), 'only that shot went');
  await undo();
  b = await checkFrames('shot back');
  assert.deepEqual(ids(b), was);
  assert.deepEqual(texts(b), story);
  assert.ok(b.shots.every(s => s.itemId), 'its picture came back too');
  await press(await on(b.shots[0].pic));
  await key('ArrowRight');
  assert.equal((await board()).active, was[1], 'arrow keys walk the shots');
  // Esc backs out one step at a time: the menu, the picture's own tools, the shot.
  const target = await on(b.shots[1].pic);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: target[0], y: target[1], button: 'right', buttons: type === 'mousePressed' ? 2 : 0, clickCount: 1 });
  await delay(150);
  const menu = () => run('document.querySelector("#ctxmenu").classList.contains("show")');
  assert.equal(await menu(), true);
  await key('Escape');
  assert.deepEqual([await menu(), (await board()).active], [false, was[1]], 'Esc closes the menu and leaves the shot open');
  await click('#sSbPicture');
  assert.deepEqual(await run('[...RefBoard.state.sel]'), [b.shots[1].itemId], 'Picture tools selects the picture itself');
  await key('Escape');
  assert.equal((await board()).active, was[1], 'and Esc goes back to its shot');
  step('Delete takes one shot');

  /* 7 ---------------------------------------------------------------- */
  await key('Escape');
  b = await board();
  // By the gap between two rows of shots.
  const gap = await on({ x: b.x + b.w * 0.66, y: b.title.y, w: 1, h: b.title.h });
  await drag(gap, [gap[0] + 60, gap[1] + 40]);
  let now = await checkFrames('moved');
  assert.ok(now.x > b.x && now.y > b.y, 'the title bar moves the whole storyboard');
  await press(await on(now, 0.7, 0.03));
  const corner = await on(now, 1, 1);
  await drag(corner, [corner[0] - 60, corner[1] - 40]);
  let small = await checkFrames('resized');
  assert.ok(small.scale < now.scale * 0.98, `the corner scales it (${now.scale} to ${small.scale})`);
  assert.ok(Math.abs(small.x - now.x) < now.w * 0.02 && Math.abs(small.y - now.y) < now.h * 0.02, 'from the opposite corner');
  await undo(); await undo();
  b = await checkFrames('move undone');
  // Dropped on a plain group, it stays a storyboard and so does the group.
  await run(`(()=>{const [p,q]=${JSON.stringify([originals[0].id, originals[1].id])};RefBoard.state.sel=new Set([p,q]);RefBoard.updateSelBarForTest();})()`);
  await key('g', CTRL).catch(() => {});
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'g', code: 'KeyG', windowsVirtualKeyCode: 71, modifiers: CTRL });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'g', code: 'KeyG', windowsVirtualKeyCode: 71, modifiers: CTRL });
  await delay(150);
  const plain = (await items()).find(i => i.kind === 'group' && !i.storyboard);
  assert.ok(plain, 'there is a plain group to cross');
  await run('RefBoard.fitAll()'); await delay(150);
  await key('Escape'); await key('Escape');
  const grip = await on({ x: b.x + b.w * 0.66, y: b.title.y, w: 1, h: b.title.h });
  const overGroup = await on(plain);
  const half = await on({ x: b.x + b.w * 0.66, y: b.y + b.h / 2, w: 0, h: 0 });
  await drag(grip, [overGroup[0], overGroup[1] - (half[1] - grip[1])]);
  b = await checkFrames('over a group');
  assert.ok(b.shots.every(s => s.itemId), 'every picture is still in the storyboard');
  assert.equal((await items()).filter(i => i.groupId === plain.id).length, 2, 'and the group kept its own');
  await undo();
  // Select all then delete must take the storyboard, not hollow it out.
  await key('a', CTRL);
  await key('Delete');
  assert.deepEqual(await items(), [], 'select all and delete clears the board');
  await undo();
  b = await checkFrames('all back');
  assert.deepEqual(texts(b), story);
  step('moving, resizing and other gestures keep it whole');

  /* 8 ---------------------------------------------------------------- */
  const wide = b.shots.find(s => s.crop.l > 0.01 || s.crop.t > 0.01);
  assert.ok(wide, 'one picture is cropped by its frame');
  await press(await on(wide.pic), { clicks: 2 });
  assert.match(await run('document.querySelector("#toast").textContent'), /Drag the picture/);
  const centre = await on(wide.pic);
  await drag(centre, [centre[0] + 400, centre[1] + 400]);
  b = await checkFrames('reframed');
  const slid = b.shots.find(s => s.id === wide.id).crop;
  assert.ok(slid.l < 1e-6 && slid.t < 1e-6, `dragged right and down, its top left shows (${JSON.stringify(slid)})`);
  assert.deepEqual(ids(b), was, 'sliding a picture does not reorder shots');
  await key('Escape');
  await undo();
  assert.deepEqual((await board()).shots.find(s => s.id === wide.id).crop, wide.crop);
  step('a picture slides inside its frame');

  /* 9 ---------------------------------------------------------------- */
  const saved = await board();
  assert.equal(await run(`RefBoard.saveBoardFile({filePath:${JSON.stringify(boardFile)},silent:true})`), true);
  await run(`(async()=>{document.querySelector('#sidebarHome').click();for(let i=0;i<100&&!RefBoard.onLanding;i++)await new Promise(r=>setTimeout(r,50));
    document.querySelector('#rwNewBoard').click();for(let i=0;i<100&&RefBoard.onLanding;i++)await new Promise(r=>setTimeout(r,50));await new Promise(r=>setTimeout(r,300));
    await RefBoard.openBoardFromPath(${JSON.stringify(boardFile)});})()`);
  await settle();
  const strip = x => ({ ...x, active: null });
  assert.deepEqual(strip(await checkFrames('reopened')), strip(saved), 'the file holds all of it');
  assert.equal(await run('RefBoard.boardFileDirtyForTest'), false, 'opening it is not a change');
  step('save and reopen');

  /* 10 --------------------------------------------------------------- */
  b = await board();
  await run(`navigator.clipboard.writeText=async t=>{window.copiedForTest=t;}`);
  await press(await on(b.shots[0].pic));
  await click('#sSbCopy');
  const copied = await run('window.copiedForTest');
  assert.match(copied, /^Into the quiet \(6 shots, 0:31\)\n\n1 \[0:00-0:05\] Extreme wide, slow push in\nAn empty road/);
  assert.match(copied, /6 \[0:23-0:31\] Wide, slow pull back\nPeople at the edge.*\nDialogue: "That was the whole point\."$/);

  const exportTo = async (name, start) => {
    const out = path.join(files, name);
    await run(`RefBoard.boardExportSaveTargetForTest=()=>${JSON.stringify(out)}`);
    await start();
    const done = await until(`${name}`, async () => { const r = await run('RefBoard.lastBoardExportForTest'); return r && (r.filePath === out || r.error) && r; }, 600);
    assert.ok(!done.error, `${name}: ${done.error}`);
    if (shotDir) await writeFile(path.join(shotDir, name), await readFile(out));
    return { done, bytes: await readFile(out) };
  };
  const pages = bytes => (bytes.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g) || []).length;
  let pdf = await exportTo('wide.pdf', () => click('#sSbPdf'));
  assert.equal(pages(pdf.bytes), 1, 'six shots print on one page');
  assert.match(pdf.bytes.toString('latin1'), /\/MediaBox\s*\[\s*0\s+0\s+84[12](?:\.\d+)?\s+59[456](?:\.\d+)?\s*\]/, 'A4, on its side');
  assert.equal(pdf.done.images, 6);
  for (const tpl of ['vertical', 'list']) {
    await click(`#selbar [data-sb-tpl="${tpl}"]`);
    pdf = await exportTo(`${tpl}.pdf`, () => click('#sSbPdf'));
    assert.equal(pages(pdf.bytes), 1, `${tpl} prints six shots on one page`);
  }
  await click('#selbar [data-sb-tpl="wide"]');
  // Five across, the sixth 4:5 shot starts a second row, which goes to the next page whole.
  for (const [ratio, count] of [['4:5', 2], ['21:9', 1]]) {
    await click('#sSbShape');
    await click(`#sbShapePop [data-ratio="${ratio}"]`);
    pdf = await exportTo(`shape-${ratio.replace(':', 'x')}.pdf`, () => click('#sSbPdf'));
    assert.equal(pages(pdf.bytes), count, `${ratio} pages`);
    assert.equal(pdf.done.images, 6);
  }
  await click('#sSbShape');
  await click('#sbShapePop [data-ratio="16:9"]');

  const viewer = await exportTo('board.html', async () => {
    await key('Escape'); await key('Escape');
    await run(`(()=>{document.querySelector('#btnExport').click();document.querySelector('#exportModal [data-tab="board"]')?.click();})()`);
    await run(`(()=>{const v=[...document.querySelectorAll('#exportModal button,#exportModal [role=radio],#exportModal label')].find(e=>/^Viewer/.test(e.textContent.trim()));v.click();document.querySelector('#expGo').click();})()`);
  });
  const data = JSON.parse(/id="rb-payload">([\s\S]*?)<\/script>/.exec(viewer.bytes.toString('utf8'))[1]);
  const inViewer = data.items.find(i => i.sb);
  assert.ok(inViewer, 'the Viewer gets the storyboard');
  assert.equal(inViewer.sb.texts.filter(t => /Mist sits on the ridge|whole point/.test(t.s)).length, 2, 'with its text');

  const png = await run(`(async()=>{let blob;RefBoard.boardExportSinkForTest=async b=>{blob=b;};
    document.querySelector('#btnExport').click();[...document.querySelectorAll('#exportModal button,#exportModal [role=radio],#exportModal label')].find(e=>/^PNG/.test(e.textContent.trim())).click();
    document.querySelector('#expGo').click();for(let i=0;i<200&&!blob;i++)await new Promise(r=>setTimeout(r,50));RefBoard.boardExportSinkForTest=null;
    const m=await createImageBitmap(blob);const g=RefBoard.storyboardsForTest()[0],k=2;
    // The storyboard is the last thing down and to the right, 48 units from the edge.
    const x0=g.x+g.w+48-m.width/k,y0=g.y+g.h+48-m.height/k;
    const c=new OffscreenCanvas(m.width,m.height),q=c.getContext('2d',{willReadFrequently:true});q.drawImage(m,0,0);
    const cap=g.shots[0].cap,d=q.getImageData((cap.x-x0)*k,(cap.y-y0)*k,Math.max(1,cap.w*k),Math.max(1,cap.h*k)).data;let light=0,opaque=0;
    for(let i=0;i<d.length;i+=4){if(d[i+3]>=250)opaque++;if(d[i]>170&&d[i+1]>170)light++;}
    const small=new OffscreenCanvas(Math.round(m.width/8),Math.round(m.height/8));small.getContext('2d').drawImage(m,0,0,small.width,small.height);
    const u8=new Uint8Array(await (await small.convertToBlob()).arrayBuffer());let bin='';for(const v of u8)bin+=String.fromCharCode(v);
    return {light,share:opaque/(d.length/4),preview:btoa(bin)};})()`);
  if (shotDir) await writeFile(path.join(shotDir, 'board.png'), Buffer.from(png.preview, 'base64'));
  delete png.preview;
  assert.ok(png.light > 40 && png.share > 0.99, `the PNG has the caption on a solid background (${JSON.stringify(png)})`);
  await key('Escape');
  step('shot list, PDF, Viewer and PNG');

  /* 11 --------------------------------------------------------------- */
  // Copies: one shot, the whole storyboard, and a shot moved between the two.
  const chord = async (name, code) => {
    const e = { key: name, code: `Key${name.toUpperCase()}`, windowsVirtualKeyCode: code, modifiers: CTRL };
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...e });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...e });
    await delay(200);
  };
  await run('RefBoard.fitAll()');
  await delay(200);
  b = await board();
  await press(await on(b.shots[2].pic));
  await chord('d', 68);
  b = await checkFrames('shot copied');
  assert.deepEqual(texts(b), [...story.slice(0, 3), story[2], ...story.slice(3)], 'Ctrl+D copies the open shot, right after it');
  assert.equal(b.shots[3].imgId, b.shots[2].imgId);
  assert.notEqual(b.shots[3].itemId, b.shots[2].itemId);
  await undo();
  b = await board();
  await press(await on(b, 0.7, 0.03));
  await chord('d', 68);
  let two = await boards();
  assert.equal(two.length, 2, 'with no shot open it copies the storyboard');
  const copy = two.find(x => x.id !== b.id);
  await checkFrames('the copy', copy);
  assert.deepEqual(texts(copy), story);
  await run(`(()=>{const s=RefBoard.state,g=s.items.find(i=>i.id===${JSON.stringify(copy.id)});g.x+=g.w*1.1;RefBoard.syncGroupFramesForTest();RefBoard.fitAll();})()`);
  await delay(250);
  await key('Escape'); await key('Escape');
  two = await boards();
  const [left, other] = [two.find(x => x.id === b.id), two.find(x => x.id === copy.id)];
  await drag(await on(left.shots[1].pic), await on(other.shots[0].pic, 0.1, 0.5));
  two = await boards();
  const [gave, got] = [two.find(x => x.id === b.id), two.find(x => x.id === copy.id)];
  assert.deepEqual([gave.shots.length, got.shots.length], [5, 7], 'a shot can move to another storyboard');
  assert.equal(got.shots[0].action, story[1][2]);
  assert.equal(got.shots[0].itemId, left.shots[1].itemId, 'with its own picture');
  await checkFrames('gave', gave);
  await checkFrames('got', got);
  await undo(); await undo();
  assert.equal((await boards()).length, 1);
  await checkFrames('copies undone');
  step('copying and moving between storyboards');

  /* 12 --------------------------------------------------------------- */
  await run(`(async()=>{document.querySelector('#sidebarHome').click();await new Promise(r=>setTimeout(r,300));})()`);
  await run(`(async()=>{for(let i=0;i<100&&!RefBoard.onLanding;i++){document.querySelector('#unsavedDiscard,#unsavedDont')?.click();await new Promise(r=>setTimeout(r,50));}
    document.querySelector('#rwNewBoard').click();for(let i=0;i<100&&RefBoard.onLanding;i++)await new Promise(r=>setTimeout(r,50));await new Promise(r=>setTimeout(r,400));})()`);
  if (await run(`getComputedStyle(document.querySelector('#toolbarEdgeHandle')).display!=='none'&&document.querySelector('#toolbar').getBoundingClientRect().right<=0`)) await click('#toolbarEdgeHandle');
  await delay(400);
  await click('#btnAdd');
  await delay(400);
  await shoot('8-add-panel.png');
  await click('#addStoryboardBtn');
  await settle();
  b = await board();
  assert.equal(b.shots.length, 6);
  assert.ok(b.shots.every(s => !s.itemId));
  await shoot('9-empty.png');
  const paths = [];
  for (const [name, bytes] of pictures.slice(0, 3)) { const f = path.join(files, name); await writeFile(f, bytes); paths.push(f); }
  const spot = await on(b.shots[1].pic);
  for (const kind of ['dragEnter', 'dragOver', 'drop']) {
    await send('Input.dispatchDragEvent', { type: kind, x: spot[0], y: spot[1], data: { items: [], files: paths, dragOperationsMask: 1 } });
  }
  b = await until('the dropped files', async () => { const x = await board(); return x.shots.filter(s => s.itemId).length === 3 && x; });
  assert.deepEqual(b.shots.map(s => !!s.itemId), [false, true, true, true, false, false], 'they fill from the shot they were dropped on');
  await checkFrames('files dropped');
  await run('RefBoard.fitAll()');
  await shoot('10-dropped.png');
  // The last picture out does not take the storyboard with it.
  await undo();
  assert.equal((await board()).shots.length, 6);
  assert.equal((await items()).length, 1);
  step('an empty storyboard fills from dropped files');

  /* 13 --------------------------------------------------------------- */
  await click('#splitToggle');
  await until('split view', () => run('document.body.classList.contains("split-active")&&!document.body.classList.contains("split-animating")'));
  await delay(600);
  await run('RefBoard.fitAll()');
  await delay(200);
  b = await board();
  for (const n of [0, 2, 4]) {
    await press(await on(b.shots[n].pic));
    const at = await run(`(()=>{const r=s=>{const x=document.querySelector(s).getBoundingClientRect();return [x.left,x.right];};return {pane:r('#board'),card:r('#sbEditor'),bar:r('#selbar')};})()`);
    for (const part of ['card', 'bar']) assert.ok(at[part][0] >= at.pane[0] && at[part][1] <= at.pane[1] + 0.5, `shot ${n + 1}: the ${part} fits its split pane (${JSON.stringify(at)})`);
  }
  await shoot('11-split.png');
  step('split view keeps the bar and the card in their own pane');

  assert.deepEqual(thrown, [], 'nothing threw in the page');
  assert.equal(await run('RefBoard.lastBoardRenderErrorForTest||""').catch(() => ''), '');
  console.log('storyboard smoke passed');
} catch (err) {
  failed = err;
} finally {
  if (child.exitCode === null) { child.kill(); await Promise.race([once(child, 'exit'), delay(5000)]); }
  await removeProfileDir(profile).catch(() => {});
  await rm(files, { recursive: true, force: true }).catch(() => {});
}
if (failed) { console.error(failed); if (thrown.length) console.error('thrown in the page:', thrown); process.exit(1); }
