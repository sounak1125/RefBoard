/**
 * Audio on boards and storyboards, end to end in the real app, with real mouse,
 * key, drop and clipboard events:
 *   1. dropped files become cards, and what cannot be used is refused plainly;
 *   2. play, pause and progress, one at a time, with nothing left running;
 *   3. onto a shot by drop, by the file picker and by dragging a card; four at most;
 *   4. Copy shot list, the printable PDF and the Viewer name the clips;
 *   5. Copy audio puts the real file on the Windows clipboard: PowerShell reads
 *      it back, another window pastes it, and pasting it here stores nothing new;
 *   6. drag-out hands over the file, not the card's picture;
 *   7. save and reopen keep every byte; deleted means gone from the file, and
 *      undo brings it back;
 *   8. a killed app recovers the sounds with the session.
 *
 * Silent: the app's one audio element is muted. The text that was on the
 * clipboard is put back at the end. REFBOARD_SMOKE_SHOT_DIR saves screenshots,
 * and REFBOARD_SMOKE_SIZE (1024x700) sets the size of the window's content.
 */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { removeProfileDir } from './smoke-profile-cleanup.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packaged = process.env.REFBOARD_SMOKE_EXECUTABLE;
const devElectron = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const electron = packaged || devElectron;
const profile = await mkdtemp(path.join(os.tmpdir(), 'refboard-audio-'));
const files = await mkdtemp(path.join(os.tmpdir(), 'refboard-audio-files-'));
const boardFile = path.join(files, 'Sound board.refboard');
const shotDir = process.env.REFBOARD_SMOKE_SHOT_DIR || '';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const onWindows = process.platform === 'win32';

/* ---------- sounds ---------- */

/* A swelling tone, so the waveform has a shape and every file is different. */
function makeWav(secs, hz, rate = 8000) {
  const n = Math.round(secs * rate);
  const out = Buffer.alloc(44 + n * 2);
  out.write('RIFF', 0, 'latin1'); out.writeUInt32LE(36 + n * 2, 4); out.write('WAVEfmt ', 8, 'latin1');
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36, 'latin1'); out.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const loud = 0.15 + 0.8 * Math.abs(Math.sin(t * 1.7) * Math.sin(t * 0.6 + hz / 300));
    out.writeInt16LE(Math.round(Math.sin(t * hz * Math.PI * 2) * loud * 26000), 44 + i * 2);
  }
  return out;
}
const SOUNDS = {
  'Rain on glass.wav': makeWav(12, 220),
  'Riya voiceover, take 2.wav': makeWav(5, 330),
  'Drums.wav': makeWav(3, 110),
  'Wind.wav': makeWav(4, 140),
  'Bells.wav': makeWav(2, 520),
  '光の歌.wav': makeWav(6, 262),
};
const pathOf = name => path.join(files, name);
for (const [name, bytes] of Object.entries(SOUNDS)) await writeFile(pathOf(name), bytes);
await writeFile(pathOf('broken.mp3'), 'this is only text');
await writeFile(pathOf('empty.mp3'), '');
// A Windows Media header: real audio elsewhere, but not something Chromium plays.
await writeFile(pathOf('Old demo.wma'), Buffer.concat([Buffer.from('3026b2758e66cf11a6d900aa0062ce6c', 'hex'), Buffer.alloc(400, 7)]));
const huge = pathOf('Too long.wav');
{
  const { open } = await import('node:fs/promises');
  const h = await open(huge, 'w');
  await h.truncate(101 * 1024 * 1024);
  await h.close();
}

/* ---------- PowerShell, for the clipboard as Windows sees it ---------- */

const exec = promisify(execFile);
async function powershell(script) {
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Sta', '-EncodedCommand',
    Buffer.from(`$ProgressPreference='SilentlyContinue';${script}`, 'utf16le').toString('base64')], { windowsHide: true });
  return stdout.trim();
}
const fromBase64 = s => Buffer.from(s, 'base64').toString('utf8');
const clipboardText = async () => fromBase64(await powershell('$t=Get-Clipboard -Raw;if($t){[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t))}'));
const clipboardFiles = async () => fromBase64(await powershell('$f=(Get-Clipboard -Format FileDropList|%{$_.FullName}) -join "`n";if($f){[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($f))}')).split('\n').filter(Boolean);
const hadText = onWindows ? await clipboardText() : '';

/* ---------- the app ---------- */

let child = null;
let stderr = '';
let thrown = [];

async function launch() {
  await rm(path.join(profile, 'DevToolsActivePort'), { force: true });
  child = spawn(electron, [...(packaged ? [] : ['.']), '--remote-debugging-port=0', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion', `--user-data-dir=${profile}`], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  let port = 0;
  for (let attempt = 0; attempt < 150 && !port; attempt++) {
    if (child.exitCode !== null) throw new Error(`Electron exited before smoke setup (${child.exitCode})\n${stderr}`);
    try {
      const [line] = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
      if (/^\d+$/.test(line)) port = Number(line);
    } catch { /* wait for Chromium */ }
    if (!port) await delay(100);
  }
  if (!port) throw new Error(`Electron debugging port did not become ready\n${stderr}`);
  const page = await attach(port);
  thrown = page.thrown;
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  const wanted = /^(\d+)x(\d+)$/.exec(process.env.REFBOARD_SMOKE_SIZE || '');
  if (wanted) await page.send('Emulation.setDeviceMetricsOverride', { width: Number(wanted[1]), height: Number(wanted[2]), deviceScaleFactor: 0, mobile: false });
  await until('startup', () => page.run('!!window.RefBoard?.startupComplete').catch(() => false));
  await page.run('RefBoard.audioElForTest.muted=true');
  return page;
}

async function quit() {
  if (child && child.exitCode === null) { child.kill(); await Promise.race([once(child, 'exit'), delay(5000)]); }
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
  const events = [];
  const errors = [];
  socket.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (!msg.id) {
      if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
      else if (msg.method === 'Page.fileChooserOpened') events.push(msg);
      return;
    }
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
  return { send, run, events, thrown: errors, close: () => socket.close() };
}

async function until(what, probe, tries = 150) {
  for (let i = 0; i < tries; i++) {
    const value = await probe();
    if (value) return value;
    await delay(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/* A window of another program: a page with a paste listener, focused, and the
   same paste a user's Ctrl+V makes. Its own process and profile. */
async function pasteElsewhere() {
  const dir = await mkdtemp(path.join(files, 'target-'));
  const out = path.join(dir, 'out.json');
  await writeFile(path.join(dir, 'page.html'), `<!doctype html><textarea id="t" autofocus></textarea><script>
    window.got=new Promise(done=>document.addEventListener('paste',async e=>{e.preventDefault();const f=[...e.clipboardData.files];
      done(await Promise.all(f.map(async x=>({name:x.name,type:x.type,size:x.size,sum:[...new Uint8Array(await crypto.subtle.digest('SHA-256',await x.arrayBuffer()))].map(v=>v.toString(16).padStart(2,'0')).join('')}))));}));
  </script>`);
  await writeFile(path.join(dir, 'main.cjs'), `const {app,BrowserWindow}=require('electron');const fs=require('fs');
    app.setPath('userData',${JSON.stringify(path.join(dir, 'profile'))});
    app.whenReady().then(async()=>{const w=new BrowserWindow({show:false,webPreferences:{sandbox:true}});await w.loadFile(${JSON.stringify(path.join(dir, 'page.html'))});
      w.webContents.focus();await w.webContents.executeJavaScript('document.querySelector("#t").focus()');w.webContents.paste();
      const got=await Promise.race([w.webContents.executeJavaScript('window.got'),new Promise(r=>setTimeout(()=>r('no paste event'),8000))]);
      fs.writeFileSync(${JSON.stringify(out)},JSON.stringify(got));app.exit(0);});`);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const other = spawn(devElectron, [path.join(dir, 'main.cjs')], { windowsHide: true, stdio: 'ignore', env });
  await Promise.race([once(other, 'exit'), delay(20000)]);
  if (other.exitCode === null) other.kill();
  return JSON.parse(await readFile(out, 'utf8'));
}

const { createHash } = await import('node:crypto');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const started = Date.now();
const step = name => console.log(`  ok  ${name}`);
let failed = null;
try {
  let page = await launch();
  let send = page.send, run = page.run;
  if (shotDir) await mkdir(shotDir, { recursive: true });
  const shoot = async (name, wait = 500) => {
    if (!shotDir) return;
    await delay(wait);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(shotDir, name), Buffer.from(shot.data, 'base64'));
  };
  const mouse = (type, [x, y], { clickCount = 1, held = false, button = 'left' } = {}) => send('Input.dispatchMouseEvent', {
    type, x, y, clickCount, button: type === 'mouseMoved' && !held ? 'none' : button, buttons: type === 'mousePressed' || held ? (button === 'right' ? 2 : 1) : 0,
  });
  const press = async (at, { clicks = 1, button = 'left' } = {}) => {
    await mouse('mouseMoved', at);
    for (let n = 1; n <= clicks; n++) { await mouse('mousePressed', at, { clickCount: n, button }); await mouse('mouseReleased', at, { clickCount: n, button }); }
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
  const KEYS = { Tab: 9, Enter: 13, Escape: 27, Delete: 46, ArrowRight: 39, ' ': 32, z: 90, a: 65, c: 67, v: 86 };
  const key = async (name, modifiers = 0, commands = []) => {
    const e = { key: name, code: name === ' ' ? 'Space' : name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: KEYS[name], modifiers };
    const text = name === ' ' ? ' ' : name === 'Enter' ? '\r' : undefined;
    await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...e, ...(text ? { text } : {}), commands });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...e });
    await delay(100);
  };
  const CTRL = 2, SHIFT = 8;
  const paste = () => key('v', CTRL, ['paste']);
  const boxOf = selector => run(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;const r=e.getBoundingClientRect();return r.width?[r.left+r.width/2,r.top+r.height/2]:null;})()`);
  const click = async selector => {
    const at = await boxOf(selector);
    assert.ok(at, `${selector} is on screen`);
    await press(at);
  };
  const on = (r, fx = 0.5, fy = 0.5) => run(`(()=>{const v=RefBoard.state.view,b=document.querySelector('#board').getBoundingClientRect();
    return [b.left+v.tx+(${r.x}+${r.w}*${fx})*v.s, b.top+v.ty+(${r.y}+${r.h}*${fy})*v.s];})()`);
  const items = () => run('RefBoard.state.items.map(i=>({...i}))');
  const cards = async () => (await items()).filter(i => i.audioId);
  const board = async () => (await run('RefBoard.storyboardsForTest()'))[0];
  const stored = () => run('[...RefBoard.documents.values()].map(d=>[d.id,d.name,d.type,d.blob.size])');
  const now = () => run('RefBoard.audioStateForTest()');
  const toastText = () => run('document.querySelector("#toast").textContent');
  const undo = async () => { await key('z', CTRL); await delay(200); };
  const drop = async (at, ...names) => {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await send('Input.dispatchDragEvent', { type, x: at[0], y: at[1], data: { items: [], files: names.map(pathOf), dragOperationsMask: 1 } });
    }
  };
  const settled = () => until('the import', async () => !/^Adding/.test(await toastText()) || !(await run('document.querySelector("#toast").classList.contains("show")')));
  const PLAY = 44 / 420;
  const newBoard = `document.querySelector('#rwNewBoard').click();for(let i=0;i<100&&RefBoard.onLanding;i++)await new Promise(r=>setTimeout(r,50));await new Promise(r=>setTimeout(r,300));`;
  await run(`(async()=>{${newBoard}})()`);

  /* 1 ---------------------------------------------------------------- */
  const middle = await run('[innerWidth/2,innerHeight/2]');
  await drop(middle, 'Rain on glass.wav');
  await until('the first card', async () => (await cards()).length === 1);
  let [rain] = await cards();
  assert.equal(rain.name, 'Rain on glass.wav');
  assert.ok(Math.abs(rain.audioSecs - 12) < 0.05, `length ${rain.audioSecs}`);
  const zoom = await run('RefBoard.state.view.s');
  assert.ok(Math.abs(rain.w * zoom - 420) < 1 && Math.abs(rain.h * zoom - 120) < 1, 'it is 420 by 120 on screen');
  assert.deepEqual(await run(`(()=>{const m=RefBoard.images.get(${JSON.stringify(rain.imgId)});return [m.w,m.h];})()`), [840, 240]);
  assert.deepEqual((await stored()).map(d => d.slice(1)), [['Rain on glass.wav', 'audio/wav', SOUNDS['Rain on glass.wav'].length]]);
  for (const [name, says] of [['broken.mp3', /^broken\.mp3 can't be played/], ['empty.mp3', /^empty\.mp3 is empty$/], ['Too long.wav', /is 101 MB\. RefBoard takes audio files up to 100 MB/]]) {
    await drop(middle, name);
    await until(`word about ${name}`, async () => says.test(await toastText()));
  }
  assert.equal((await cards()).length, 1);
  assert.equal((await stored()).length, 1, 'nothing refused was kept');
  await run('RefBoard.state.sel.clear();RefBoard.fitAll()');
  await delay(400);
  await run(`(()=>{const c=RefBoard.state.items[0];const s=420/c.w;Object.assign(RefBoard.state.view,{s,tx:innerWidth/2-c.x*s-210,ty:100-c.y*s});RefBoard.invalidate();})()`);
  await drop([middle[0], 470], 'Riya voiceover, take 2.wav', 'Drums.wav', 'Old demo.wma');
  await until('three more', async () => (await cards()).length === 4);
  await settled();
  assert.match(await toastText(), /can't play \.wma files, but copying the file still works/);
  let all = await cards();
  await shoot('1-cards.png');
  for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.name} and ${b.name} are apart: ${JSON.stringify([a, b].map(i => [i.x, i.y, i.w, i.h]))}`);
  await undo();
  assert.equal((await cards()).length, 1, 'one drop is one undo step');
  await drop([middle[0], 470], 'Riya voiceover, take 2.wav', 'Drums.wav', 'Old demo.wma');
  await until('them again', async () => (await cards()).length === 4);
  await settled();
  assert.equal((await stored()).length, 4, 'the same files again are not stored again');
  step('dropped files become cards, the rest is refused');

  /* 2 ---------------------------------------------------------------- */
  all = await cards();
  [rain] = all;
  const drums = all.find(i => i.name === 'Drums.wav');
  assert.equal(await now(), null, 'nothing plays by itself');
  await press(await on(rain, PLAY));
  await until('it to play', async () => (await now())?.time > 0.25);
  let s = await now();
  assert.deepEqual([s.itemId, s.paused, s.timer], [rain.id, false, true]);
  assert.equal(await run('document.querySelector("#sAudioPlay span").textContent'), 'Pause');
  await shoot('2-playing.png', 1200);
  await press(await on(rain, PLAY));
  s = await now();
  assert.deepEqual([s.paused, s.timer], [true, false], 'the same place pauses it, and the repainting stops');
  await delay(400);
  await press(await on(rain, PLAY), { clicks: 2 });
  assert.equal((await now()).paused, false, 'two quick clicks are one press');
  await press(await on(drums, 0.7, 0.5), { clicks: 2 });
  await until('the other', async () => (await now())?.time > 0);
  assert.equal((await now()).itemId, drums.id, 'a double-click plays, and stops the first');
  await until('its end', async () => (await now()) === null, 60);
  await press(await on(rain, 0.7, 0.5));
  await click('#sAudioPlay');
  await until('the bar button', async () => (await now())?.itemId === rain.id);
  const xy = [rain.x, rain.y];
  await key('Delete');
  assert.equal(await now(), null, 'deleting it stops it');
  await undo();
  assert.deepEqual((await cards()).filter(i => i.id === rain.id).map(i => [i.x, i.y]), [xy]);
  await press(await on(all.find(i => /wma$/.test(i.name)), PLAY));
  await until('a word about it', async () => /can't play \.wma/.test(await toastText()));
  assert.equal(await now(), null);
  // Tools for pictures stay away from a sound.
  await press(await on(rain, 0.7, 0.5));
  const shown = await run(`['sFill','sPalette','sOrig','sCopy','sAudioPlay','sAudioCopy','sDragOut'].filter(id=>getComputedStyle(document.getElementById(id)).display!=='none')`);
  assert.deepEqual(shown, ['sAudioPlay', 'sAudioCopy', 'sDragOut']);
  await press(await on(rain, 0.7, 0.5), { button: 'right' });
  const menu = await run('[...document.querySelectorAll("#ctxmenu .mi>span:first-child")].map(e=>e.textContent)');
  for (const l of ['Play', 'Copy audio', 'Save audio as…']) assert.ok(menu.includes(l), `the menu has ${l}`);
  assert.ok(!menu.some(l => /palette|Remove object|Export image|storyboard$/i.test(l) && l !== 'Empty storyboard'), menu.join(', '));
  await shoot('3-menu.png', 200);
  await key('Escape');
  step('one sound at a time, and nothing left running');

  /* 3 ---------------------------------------------------------------- */
  await press([middle[0], 620], { button: 'right' });
  await run(`[...document.querySelectorAll('#ctxmenu .mi')].find(e=>e.textContent.startsWith('Empty storyboard')).click()`);
  await delay(600);
  let b = await board();
  assert.equal(b.shots.length, 6);
  await key('Escape');
  await drop(await on(b.shots[1].pic), 'Riya voiceover, take 2.wav');
  await until('the clip', async () => (await board()).shots[1].audio?.length === 1);
  b = await board();
  assert.equal(b.active, b.shots[1].id, 'its shot opens');
  assert.equal((await stored()).length, 4, 'and it shares the copy the card has');
  assert.match(await toastText(), /to shot 2$/);
  await drop(await on(b, 0.95, 0.02), 'Bells.wav');
  await until('the nearest shot', async () => (await board()).shots[2].audio?.length === 1);
  await undo();
  b = await board();
  assert.deepEqual(b.shots.map(x => x.audio?.length || 0), [0, 1, 0, 0, 0, 0]);
  // By the picker, from the open shot.
  await press(await on(b.shots[1].pic));
  await send('Page.setInterceptFileChooserDialog', { enabled: true });
  const pick = async (...names) => {
    page.events.length = 0;
    await click('#sbeAudio [data-act="add"]');
    const chooser = await until('the file picker', () => page.events.at(-1));
    assert.equal(chooser.params.mode, 'selectMultiple');
    await send('DOM.setFileInputFiles', { files: names.map(pathOf), backendNodeId: chooser.params.backendNodeId });
  };
  await pick('Wind.wav');
  await until('the picked clip', async () => (await board()).shots[1].audio.length === 2);
  await pick('Bells.wav', '光の歌.wav', 'Drums.wav');
  await until('a full shot', async () => (await board()).shots[1].audio.length === 4);
  await until('the refusal', async () => /up to 4 audio clips/.test(await toastText()));
  assert.equal(await boxOf('#sbeAudio [data-act="add"]'), null, 'a full shot does not offer more');
  await shoot('4-box.png');
  // Keyboard: Esc leaves the text, Tab goes on to the buttons.
  await press(await on(b.shots[1].pic));
  await run(`document.querySelector('#sbEditor [data-f="talk"]').focus()`);
  await key('Escape');
  await key('Tab');
  assert.equal(await run('document.activeElement.dataset.act'), 'play0', 'Tab reaches the buttons');
  await key(' ');
  await until('Space on the button', async () => (await now())?.shotId === b.shots[1].id);
  assert.match(await run('document.activeElement.getAttribute("aria-label")'), /^Pause Riya/, 'the button keeps the focus');
  await key('Tab');
  assert.match(await run('document.activeElement.getAttribute("aria-label")'), /^Edit Riya/);
  await key('Tab'); await key('Tab');
  assert.match(await run('document.activeElement.getAttribute("aria-label")'), /^Remove Riya/);
  await key('Enter');
  assert.equal((await board()).shots[1].audio.length, 3);
  assert.equal((await board()).shots.length, 6, 'and only the clip went');
  assert.equal(await now(), null, 'taken off, it stops');
  await undo();
  assert.equal((await board()).shots[1].audio.length, 4);
  // A card dragged onto another shot becomes its clip, in one undo step.
  await run('RefBoard.fitAll()');
  await delay(400);
  await key('Escape'); await key('Escape');
  b = await board();
  const before = await items();
  await drag(await on(rain, 0.8), await on(b.shots[3].pic), () => shoot('5-drag-card.png', 100));
  b = await board();
  assert.deepEqual(b.shots[3].audio, [{ id: rain.audioId, name: 'Rain on glass.wav', secs: 12 }]);
  assert.equal(b.shots[3].itemId, null, 'never as its picture');
  assert.equal((await cards()).some(i => i.id === rain.id), false, 'the card is gone');
  await undo();
  const places = list => list.map(i => [i.id, i.x, i.y]).sort();
  assert.deepEqual(places(await items()), places(before), 'one undo puts the card back');
  assert.equal((await board()).shots[3].audio, undefined);
  // Held near its right end, the card's middle never reaches the storyboard:
  // the pointer decides, as it does for which shot.
  await drag(await on(rain, 0.95), await on(b.shots[3].pic, 0.1));
  assert.equal((await board()).shots[3].audio?.[0]?.id, rain.audioId, 'the shot under the pointer takes it');
  // The line on the shot plays, and the rest of it opens the shot.
  await key('Escape'); await key('Escape');
  b = await board();
  await press(await on(b.shots[3].clips[0].icon));
  await until('the line to play', async () => (await now())?.time > 0.1);
  assert.equal((await board()).active, null, 'without opening the shot');
  await shoot('6-line-playing.png', 900);
  await press(await on(b.shots[3].clips[0], 0.7));
  assert.equal((await board()).active, b.shots[3].id);
  await key('Escape');
  step('onto shots by drop, picker and drag');

  /* 4 ---------------------------------------------------------------- */
  await run(`(()=>{const sb=RefBoard.state.items.find(i=>i.storyboard);sb.name='Rain scene';const s=sb.storyboard.shots;
    Object.assign(s[0],{camera:'Wide',sec:'4',action:'Rain on the window. Nobody moves.',talk:'It has not stopped since Tuesday.'});
    Object.assign(s[1],{camera:'Close-up, handheld',sec:'5',action:'Riya looks up.',talk:'Did you hear that?'});
    Object.assign(s[3],{action:'The street, empty.'});RefBoard.invalidate();RefBoard.fitAll();})()`);
  for (const tpl of ['vertical', 'list', 'wide']) {
    b = await board();
    await press(await on(b.shots[3].pic));
    await click(`#selbar [data-sb-tpl="${tpl}"]`);
    await run('RefBoard.fitAll()');
    await delay(300);
    b = await board();
    assert.equal(b.shots[1].clips.length, 4, tpl);
    await key('Escape');
    await run(`(()=>{const g=RefBoard.storyboardsForTest()[0],s=Math.min(innerWidth*.9/g.w,(innerHeight-110)/g.h);Object.assign(RefBoard.state.view,{s,tx:innerWidth/2-(g.x+g.w/2)*s,ty:50-g.y*s});RefBoard.state.sel.clear();RefBoard.updateSelBarForTest();RefBoard.invalidate();})()`);
    await shoot(`7-${tpl}.png`);
    if (shotDir) {
      await press(await on((await board()).shots[1].pic));
      await shoot(`7-${tpl}-open.png`);
      await key('Escape');
    }
  }
  await run('window.realWrite=navigator.clipboard.writeText.bind(navigator.clipboard);navigator.clipboard.writeText=async t=>{window.copiedForTest=t;}');
  b = await board();
  await press(await on(b.shots[0].pic));
  await click('#sSbCopy');
  assert.match(await run('window.copiedForTest'), /2 \[0:04-0:09\] Close-up, handheld\nRiya looks up\.\nDialogue: "Did you hear that\?"\nAudio: Riya voiceover, take 2\.wav \(0:05\)\nAudio: Wind\.wav \(0:04\)\n/);
  const exportTo = async (name, start) => {
    const out = path.join(files, name);
    await run(`RefBoard.boardExportSaveTargetForTest=()=>${JSON.stringify(out)}`);
    await start();
    const done = await until(name, async () => { const r = await run('RefBoard.lastBoardExportForTest'); return r && (r.filePath === out || r.error) && r; }, 300);
    assert.ok(!done.error, `${name}: ${done.error}`);
    if (shotDir) await writeFile(path.join(shotDir, name), await readFile(out));
    return readFile(out);
  };
  assert.ok((await exportTo('sheet.pdf', () => click('#sSbPdf'))).length > 2000);
  await key('Escape'); await key('Escape');
  const viewer = (await exportTo('viewer.html', async () => {
    await run(`(()=>{document.querySelector('#btnExport').click();document.querySelector('#exportModal [data-tab="board"]')?.click();})()`);
    // Cards are pictures only to the board: there is no image here to export.
    assert.match(await until('the count', () => run('document.querySelector("#expImgCount").textContent')), /no images to export/);
    await run(`(()=>{const v=[...document.querySelectorAll('#exportModal button,#exportModal [role=radio],#exportModal label')].find(e=>/^Viewer/.test(e.textContent.trim()));v.click();document.querySelector('#expGo').click();})()`);
  })).toString('utf8');
  assert.ok(viewer.includes('Rain on glass.wav') && viewer.includes('"clips":'), 'the Viewer names the clips');
  assert.ok(!viewer.includes('audio/wav'), 'and does not carry the sound');
  await key('Escape');
  step('copied, printed and shared text names the clips');

  /* 5 ---------------------------------------------------------------- */
  await run('RefBoard.fitAll()');
  await delay(400);
  if (onWindows) {
    const drumsNow = (await cards()).find(i => i.name === 'Drums.wav');
    await press(await on(drumsNow, 0.7));
    await click('#sAudioCopy');
    await until('the copy', async () => /^Copied Drums\.wav/.test(await toastText()));
    const [onDisk, ...others] = await clipboardFiles();
    assert.deepEqual([path.basename(onDisk), others.length], ['Drums.wav', 0], 'one file, by its own name');
    assert.deepEqual(await readFile(onDisk), SOUNDS['Drums.wav'], 'byte for byte');
    assert.deepEqual(await pasteElsewhere(), [{ name: 'Drums.wav', type: 'audio/wav', size: SOUNDS['Drums.wav'].length, sum: sha(SOUNDS['Drums.wav']) }], 'a page gets it from Ctrl+V');
    // Ctrl+C is the same, with a name from any language.
    const had = await stored();
    await press(await on((await board()).shots[1].pic));
    const at = (await board()).shots[1].audio.findIndex(c => c.name === '光の歌.wav');
    await click(`#sbeAudio [data-act="copy${at}"]`);
    await until('the clip copied', async () => /^Copied 光の歌\.wav/.test(await toastText()));
    assert.equal(path.basename((await clipboardFiles())[0]), '光の歌.wav');
    await key('Escape');
    await press(await on(drumsNow, 0.7));
    await run('document.querySelector("#toast").textContent=""');
    await key('c', CTRL);
    await until('Ctrl+C', async () => /^Copied Drums\.wav/.test(await toastText()));
    const n = (await cards()).length;
    await mouse('mouseMoved', await on(drumsNow, -0.6, 0.5));
    await paste();
    await until('the paste', async () => (await cards()).length === n + 1);
    await settled();
    const twin = (await cards()).at(-1);
    assert.deepEqual([twin.audioId, twin.imgId, twin.name], [drumsNow.audioId, drumsNow.imgId, 'Drums.wav'], 'pasted back it is the same sound and picture');
    assert.deepEqual(await stored(), had, 'stored once');
    await undo();
    // The staged copy is refused for anything but audio.
    for (const bad of ['["run.exe",new ArrayBuffer(4)]', '["a.mp3",new ArrayBuffer(0)]', '["a.mp3","text"]', '["a.mp3",new ArrayBuffer(101*1048576)]']) {
      assert.deepEqual(await run(`RefBoardAPI.copyFileToClipboard(...${bad})`), { copied: false }, bad);
    }
    step('Copy audio puts the real file on the clipboard');
  }

  /* 6 ---------------------------------------------------------------- */
  const staged = await run(`RefBoard.stageDragOutForTest(RefBoard.state.items.filter(i=>i.audioId))`);
  assert.equal(staged.what, 'audio file');
  for (const p of staged.paths) if (SOUNDS[path.basename(p)]) assert.deepEqual(await readFile(p), SOUNDS[path.basename(p)], `${path.basename(p)} is the file`);
  assert.ok(staged.paths.some(p => p.endsWith('Drums.wav')) && staged.paths.some(p => p.endsWith('Old demo.wma')));
  step('dragging out hands over the file');

  /* 7 ---------------------------------------------------------------- */
  const save = () => run(`RefBoard.saveBoardFile({filePath:${JSON.stringify(boardFile)},silent:true})`);
  const inFile = async name => { const buf = await readFile(boardFile); let n = 0, i = -1; while ((i = buf.indexOf(SOUNDS[name], i + 1)) >= 0) n++; return n; };
  // Two sounds of the same bytes as another board must not be confused, so every one is counted.
  assert.equal(await save(), true);
  for (const name of Object.keys(SOUNDS)) assert.equal(await inFile(name), 1, `${name} is in the file once`);
  const size = (await stat(boardFile)).size;
  await run('RefBoard.state.items[0].x+=1;RefBoard.invalidateLayout()');
  assert.equal(await save(), true);
  assert.ok((await stat(boardFile)).size - size < 100000, 'saving again does not write them again');
  const was = { items: await items(), stored: (await stored()).sort() };
  await run(`(async()=>{document.querySelector('#sidebarHome').click();for(let i=0;i<100&&!RefBoard.onLanding;i++)await new Promise(r=>setTimeout(r,50));
    ${newBoard}window.emptyForTest=RefBoard.documents.size;await RefBoard.openBoardFromPath(${JSON.stringify(boardFile)});})()`);
  await delay(500);
  assert.equal(await run('window.emptyForTest'), 0, 'leaving a board lets them go');
  assert.deepEqual({ items: await items(), stored: (await stored()).sort() }, was, 'all of it comes back');
  assert.equal(await run('RefBoard.boardFileDirtyForTest'), false, 'opening is not a change');
  assert.equal(await now(), null);
  const digest = `(async()=>{const o={};for(const d of RefBoard.documents.values())o[d.name]=[...new Uint8Array(await crypto.subtle.digest('SHA-256',await d.blob.arrayBuffer()))].map(v=>v.toString(16).padStart(2,'0')).join('');return o;})()`;
  const sums = await run(digest);
  for (const [name, bytes] of Object.entries(SOUNDS)) assert.equal(sums[name], sha(bytes), `${name} is unchanged`);
  // Deleted from the board, it is gone from the file; undone, it is back.
  await run('RefBoard.fitAll()');
  await delay(400);
  b = await board();
  await press(await on(b.shots[1].pic));
  const wind = b.shots[1].audio.findIndex(c => c.name === 'Wind.wav');
  await click(`#sbeAudio [data-act="remove${wind}"]`);
  await key('Escape');
  assert.deepEqual((await board()).shots[1].audio.map(c => c.name), b.shots[1].audio.map(c => c.name).filter(x => x !== 'Wind.wav'));
  assert.equal(await save(), true);
  assert.equal(await inFile('Wind.wav'), 0, 'no trace of a removed clip');
  assert.equal(await inFile('Bells.wav'), 1);
  await undo();
  assert.equal(await save(), true);
  assert.equal(await inFile('Wind.wav'), 1, 'undo and save put it back');
  step('saved, reopened, deleted and undone');

  /* 8 ---------------------------------------------------------------- */
  await key('Escape');
  await press(await on((await cards())[0], 0.7));
  await key('ArrowRight');
  await delay(1500);
  const last = await items();
  page.close();
  assert.deepEqual(thrown, [], 'nothing threw in the page');
  await quit();
  page = await launch();
  ({ send, run } = page);
  await until('the recovered board', () => run(`(async()=>{if(!RefBoard.onLanding)return RefBoard.state.items.length>0;document.querySelector('#rwRestoreConfirm')?.click();return false;})()`), 80);
  await delay(300);
  assert.deepEqual((await items()).map(i => i.id), last.map(i => i.id));
  const recovered = await run(digest);
  for (const [name, bytes] of Object.entries(SOUNDS)) assert.equal(recovered[name], sha(bytes), `${name} survived the crash`);
  b = await board();
  await run('RefBoard.fitAll()');
  await delay(300);
  await press(await on((await cards()).find(i => i.name === 'Drums.wav'), PLAY));
  await until('a recovered sound to play', async () => (await now())?.time > 0);
  step('a killed app brings them back');

  if (shotDir) {
    await press(await on((await cards()).find(i => i.name === 'Riya voiceover, take 2.wav'), 0.7), { clicks: 2 });
    for (const theme of ['black', 'pine']) {
      await run(`document.querySelector('.theme-swatch[data-theme="${theme}"]').click()`);
      await delay(200);
      await run(`(()=>{const g=RefBoard.storyboardsForTest()[0];const s=innerWidth*.62/g.w;Object.assign(RefBoard.state.view,{s,tx:innerWidth*.19-g.x*s,ty:innerHeight-60-(g.y+g.h)*s});RefBoard.invalidate();})()`);
      await shoot(`8-${theme}.png`);
    }
  }
  assert.deepEqual(thrown, [], 'nothing threw in the page');
  assert.equal(await run('RefBoard.lastBoardRenderErrorForTest||""').catch(() => ''), '');
  console.log(`audio smoke passed in ${Math.round((Date.now() - started) / 1000)} s`);
} catch (err) {
  failed = err;
} finally {
  await quit();
  if (onWindows) {
    const b64 = Buffer.from(hadText, 'utf8').toString('base64');
    await powershell(hadText ? `Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')))` : 'Set-Clipboard -Value $null').catch(err => console.warn('[smoke] clipboard not put back:', err.message));
  }
  await removeProfileDir(profile).catch(() => {});
  await rm(files, { recursive: true, force: true }).catch(() => {});
}
if (failed) { console.error(failed); if (thrown.length) console.error('thrown in the page:', thrown); process.exit(1); }
