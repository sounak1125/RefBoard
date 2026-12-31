/**
 * NEW YEAR GIFT, RefBoard 2.6.0 only, end to end in the real app:
 *   1. after updating to 2.6.0 the box waits on Home, blinking, and What's New
 *      waits behind it; with less motion asked for it holds still;
 *   2. it opens to the note, the note to the game, and the game is played to
 *      the end with real key presses;
 *   3. the tag is a picture that can be copied, and closing it lets What's New
 *      take its turn;
 *   4. the corner of Home plays it again, and a restart does not wrap it again;
 *   5. "Not now" puts it in the corner, and a board opening hides it all;
 *   6. a fresh install gets no gift, and neither does 2.6.1, even with one
 *      still written down.
 *
 * The app under test is this checkout, started through a stand-in package.json
 * so it believes it is the version asked for. Set REFBOARD_SMOKE_EXECUTABLE for
 * a packaged 2.6.0 (step 6's 2.6.1 is skipped), REFBOARD_SMOKE_SHOTS=<folder>
 * for screenshots and REFBOARD_SMOKE_SIZE=1024x700 for a page that size.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import gift from './new-year-gift.js';
import { MONTHS, STRIDE } from './new-year-run.mjs';
import { PANEL_W } from './new-year-art.mjs';
import { removeProfileDir } from './smoke-profile-cleanup.mjs';

const { GIFT_VERSION } = gift;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packaged = process.env.REFBOARD_SMOKE_EXECUTABLE;
const electron = packaged || path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const shots = process.env.REFBOARD_SMOKE_SHOTS || '';
const size = (process.env.REFBOARD_SMOKE_SIZE || '').split('x').map(Number);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const made = [];
const tempDir = async name => { const dir = await mkdtemp(path.join(os.tmpdir(), `refboard-gift-${name}-`)); made.push(dir); return dir; };

async function profileWith(store) {
  const dir = await tempDir('profile');
  if (store) await writeFile(path.join(dir, 'whats-new.json'), JSON.stringify(store));
  return dir;
}
const storeOf = async dir => JSON.parse(await readFile(path.join(dir, 'whats-new.json'), 'utf8'));

let child = null;
let page = null;
let stderr = '';

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let nextId = 0;
  const pending = new Map();
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    const handlers = pending.get(message.id);
    if (!handlers) return;
    pending.delete(message.id);
    if (message.error) handlers.reject(new Error(message.error.message)); else handlers.resolve(message.result);
  };
  socket.onclose = () => { for (const h of pending.values()) h.reject(new Error('CDP socket closed')); pending.clear(); };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    if (socket.readyState !== 1) { reject(new Error('CDP socket closed')); return; }
    pending.set(++nextId, { resolve, reject });
    socket.send(JSON.stringify({ id: nextId, method, params }));
  });
  const run = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  return { send, run, close: () => { try { socket.close(); } catch { /* gone */ } } };
}

async function waitFor(check, what, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(40);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function start(profile, version = GIFT_VERSION) {
  let entry = null;
  if (!packaged) {
    entry = await tempDir('app');
    await writeFile(path.join(entry, 'package.json'), JSON.stringify({ name: 'refboard', productName: 'RefBoard', version, main: 'main.js' }));
    await writeFile(path.join(entry, 'main.js'), `require('electron').app.setAppPath(${JSON.stringify(root)});\nrequire(${JSON.stringify(path.join(root, 'main.js'))});\n`);
  }
  stderr = '';
  child = spawn(electron, [...(entry ? [entry] : []), '--remote-debugging-port=0', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion',
    `--user-data-dir=${profile}`], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  const port = await waitFor(async () => {
    if (child.exitCode !== null) throw new Error(`Electron exited early (${child.exitCode})\n${stderr}`);
    const [line] = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).trim().split(/\r?\n/);
    return /^\d+$/.test(line) ? Number(line) : 0;
  }, 'a debugging port', 20000);
  const target = await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json()).catch(() => []))
    .find(t => t.type === 'page' && /index\.html/.test(t.url) && !/pane=secondary/.test(t.url)), 'the app window', 20000);
  page = await connect(target.webSocketDebuggerUrl);
  await page.send('Page.enable');
  if (size.length === 2) await page.send('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 0, mobile: false });
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  await waitFor(() => page.run('!!(window.RefBoard && window.RefBoard.startupComplete)').catch(() => false), 'startup', 15000);
  if (!packaged) assert.equal((await page.run('window.RefBoardAPI.getAppInfo()')).version, version, 'the app believes it is this version');
}

async function stop() {
  page?.close();
  page = null;
  if (child && child.exitCode === null) {
    const gone = once(child, 'exit');
    child.kill();
    await Promise.race([gone, delay(4000)]);
  }
}
async function restart(profile, version) {
  await stop();
  await removeProfileDir(path.join(profile, 'DevToolsActivePort'));
  await start(profile, version);
}

let shotN = 0;
async function shot(name) {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  const s = await page.send('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(shots, `${String(++shotN).padStart(2, '0')}-${name}.png`), Buffer.from(s.data, 'base64'));
}

const showing = () => page.run('window.RefBoard.newYearGift?.showing ?? null');
const whatsNewOpen = () => page.run(`document.getElementById('whatsNewModal').classList.contains('show')`);
const cornerShown = () => page.run(`(()=>{const c=document.getElementById('newYearGiftCorner');return !!c&&c.getClientRects().length>0;})()`);

/** A real click on something inside the gift, refused if anything covers it. */
async function click(selector, hostId = 'newYearGift') {
  const at = await page.run(`(()=>{const host=${hostId ? `document.getElementById('${hostId}')` : 'null'};const scope=host?host.shadowRoot:document;
    const el=scope.querySelector(${JSON.stringify(selector)});const r=el?.getBoundingClientRect();if(!r?.width)return null;
    const x=r.x+r.width/2,y=r.y+r.height/2;const top=host?(document.elementFromPoint(x,y)===host&&scope.elementFromPoint(x,y)):document.elementFromPoint(x,y);
    return top&&el.contains(top)?[x,y]:null;})()`);
  assert.ok(at, `${selector} is on screen and nothing covers it`);
  const [x, y] = at;
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}
const KEYS = { Space: [' ', 32], Escape: ['Escape', 27] };
const key = (type, code) => page.send('Input.dispatchKeyEvent', { type, code, key: KEYS[code][0], windowsVirtualKeyCode: KEYS[code][1], ...(type === 'keyDown' && code === 'Space' ? { text: ' ' } : {}) });
const tap = async code => { await key('keyDown', code); await key('keyUp', code); };

/** How many different pictures the box shows over a second and a half. */
async function looks(motion) {
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: motion }] });
  await delay(150);
  const count = await page.run(`(async()=>{const c=document.getElementById('newYearGift').shadowRoot.querySelector('.fx');const seen=new Set();
    for(let i=0;i<15;i++){seen.add(c.toDataURL());await new Promise(r=>setTimeout(r,100));}return seen.size;})()`);
  await page.send('Emulation.setEmulatedMedia', { features: [] });
  return count;
}

const report = {};
let step = '';
try {
  step = 'the box, after an update';
  const updated = await profileWith({ lastSeenVersion: '2.4.0' });
  await start(updated);
  await waitFor(async () => await showing() === 'box', 'the box on Home');
  assert.equal(await whatsNewOpen(), false, "What's New waits its turn");
  assert.equal((await storeOf(updated)).newYearGift.state, 'wrapped');
  const moving = await looks('no-preference');
  const still = await looks('reduce');
  assert.ok(moving >= 2, `the box blinks (${moving} looks)`);
  assert.equal(still, 1, 'and holds still for someone who asked for less motion');
  await shot('box');

  step = 'the note';
  await click('.box');
  await waitFor(async () => await showing() === 'note', 'the note');
  // Saved in the background, so it can land after the note is already up.
  await waitFor(async () => (await storeOf(updated)).newYearGift.state === 'opened', 'the gift to be saved as opened');
  await delay(300);
  await shot('note');

  step = 'the game';
  await click('[data-do="play"]');
  await waitFor(async () => await showing() === 'play', 'the game');
  await delay(300);
  assert.equal(await page.run('window.RefBoard.newYearGift.run.started'), false, 'it waits for the first press');
  await shot('game-ready');
  await click('[data-do="sound"]');
  assert.equal(await page.run(`document.getElementById('newYearGift').shadowRoot.querySelector('[data-do="sound"]').textContent`), 'Sound off');
  await tap('Space');
  const began = Date.now();
  const state = () => page.run(`(()=>{const g=window.RefBoard.newYearGift;const r=g.run;return r&&{x:r.x,y:r.y,takes:r.takes,stars:r.stars.size,playing:r.playing,showing:g.showing};})()`);
  assert.equal((await state()).playing, true, 'Space starts it');
  let last = await state();
  const pictured = new Set();
  while (Date.now() - began < 120000) {
    const now = await state();
    if (!now || now.showing !== 'play') break;
    last = now;
    const month = Math.floor(now.x / STRIDE);
    const at = now.x - month * STRIDE;
    if (at > 95 && !pictured.has(month) && now.y > 5) { pictured.add(month); await shot(`game-${MONTHS[month].name.toLowerCase()}`); continue; }
    const near = MONTHS[month].obstacles.some(x => x > at && x - at < 26) || (month < MONTHS.length - 1 && at <= PANEL_W && PANEL_W - at < 16);
    if (now.y === 0 && near) { await key('keyDown', 'Space'); await delay(170); await key('keyUp', 'Space'); }
  }
  await waitFor(async () => await showing() === 'tag', 'the tag at the end', 5000);
  Object.assign(report, { seconds: Math.round((Date.now() - began) / 1000), takes: last.takes, stars: last.stars });

  step = 'the tag';
  await delay(300);
  const tag = await page.run(`(async()=>{const r=document.getElementById('newYearGift').shadowRoot;const c=r.querySelector('.picture');
    const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;const colors=new Set();for(let i=0;i<d.length;i+=4*97)colors.add(d[i]<<16|d[i+1]<<8|d[i+2]);
    return {label:c.getAttribute('aria-label'),w:c.width,h:c.height,colors:colors.size};})()`);
  assert.match(tag.label, /^My RefBoard tag for 2026: (One-take wonder|Second-take pro|Director of happy accidents)\. \d+ of 17 stars, \d+ takes?\.$/);
  assert.deepEqual([tag.w, tag.h], [1280, 720]);
  assert.ok(tag.colors > 40, `the picture is drawn (${tag.colors} colours)`);
  report.tag = tag.label;
  await shot('tag');
  // The clipboard is the person's own, so what would go into it is caught here.
  await page.run(`navigator.clipboard.write=async items=>{const b=await items[0].getType('image/png');window.__copied=[b.type,b.size];};true`);
  await click('[data-do="copy"]');
  const copied = await waitFor(() => page.run('window.__copied'), 'the tag to be copied');
  assert.equal(copied[0], 'image/png');
  assert.ok(copied[1] > 5000);

  step = "What's New takes its turn";
  await click('.tag [data-do="close"]');
  await waitFor(whatsNewOpen, "What's New to open once the gift is closed");
  assert.equal(await showing(), null);
  await click('#whatsNewGotIt', null);
  await waitFor(async () => !(await whatsNewOpen()), "What's New to close");
  await waitFor(cornerShown, 'the gift in the corner');
  await delay(300);
  await shot('corner');

  step = 'again from the corner';
  await click('button', 'newYearGiftCorner');
  await waitFor(async () => await showing() === 'play', 'the game again');
  assert.equal(await cornerShown(), false);
  await tap('Escape');
  await waitFor(async () => await showing() === null, 'Esc to close it');
  await delay(300);
  assert.equal(await whatsNewOpen(), false, "What's New was seen and stays away");

  step = 'a board hides the corner';
  await page.run(`document.getElementById('rwNewBoard').click(),true`);
  await waitFor(() => page.run(`document.body.classList.contains('board-active')`), 'a board');
  assert.equal(await cornerShown(), false, 'nothing of it shows over a board');

  step = 'a restart';
  await restart(updated);
  await waitFor(cornerShown, 'the corner after a restart');
  assert.equal(await showing(), null, 'and it is not wrapped again');

  step = 'Not now';
  await stop();
  const busy = await profileWith({ lastSeenVersion: '2.4.0' });
  await start(busy);
  await waitFor(async () => await showing() === 'box', 'the box');
  // A board opened from outside, over the box: it steps aside, still wrapped.
  await page.run(`document.getElementById('rwNewBoard').click(),true`);
  await waitFor(() => page.run(`document.body.classList.contains('board-active')`), 'a board over the box');
  assert.equal(await showing(), null);
  assert.equal((await storeOf(busy)).newYearGift.state, 'wrapped');
  await restart(busy);
  await waitFor(async () => await showing() === 'box', 'the box again, since nobody touched it');
  await click('.not-now');
  await waitFor(whatsNewOpen, "What's New after Not now");
  await waitFor(async () => (await storeOf(busy)).newYearGift.state === 'tucked', 'the box to be put aside');
  await click('#whatsNewGotIt', null);
  await waitFor(cornerShown, 'the box in the corner');
  await click('button', 'newYearGiftCorner');
  await waitFor(async () => await showing() === 'note', 'the corner to open it');
  await tap('Escape');

  step = 'the next version';
  if (!packaged) {
    await restart(busy, '2.6.1');
    await delay(500);
    assert.equal(await page.run('window.RefBoard.newYearGift'), null, '2.6.1 loads nothing of it');
    assert.equal(await cornerShown(), false);
  }

  step = 'a fresh install';
  await stop();
  await start(await profileWith(null));
  await delay(500);
  assert.equal(await page.run('window.RefBoard.newYearGift'), null, 'a new user is not thanked for the past months');

  console.log('new year gift smoke ok', JSON.stringify(report));
} catch (error) {
  console.error(`new year gift smoke failed at: ${step}`);
  if (page) await shot('failure').catch(() => {});
  throw error;
} finally {
  await stop();
  for (const dir of made) await removeProfileDir(dir);
}
