/**
 * The audio editor, end to end in the real app, with real mouse and key events:
 *   1. Edit opens the panel over the board, with the card clear of it;
 *   2. dragging across the sound selects a part and zooms to it, and the one
 *      playhead plays that part, or from wherever it is put;
 *   3. cut, trim, fade, bend, undo and redo, without the board hearing the keys;
 *   4. Extract puts the part beside the card, sample for sample;
 *   5. Replace swaps the card's sound, and undo brings the old one back;
 *   6. Save as new writes the cuts and the fades into the file;
 *   7. a storyboard's clip is edited in place, and a full shot overflows to the board;
 *   8. closing keeps an unsaved edit, a deleted card closes the panel, and the
 *      board file holds only the sounds still in use.
 *
 * Silent. REFBOARD_SMOKE_SHOT_DIR saves screenshots, REFBOARD_SMOKE_SIZE
 * (1024x700) sets the size of the window's content, and --reduced-motion runs
 * it as Windows with animations off.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { removeProfileDir } from './smoke-profile-cleanup.mjs';
import { fadeLevel } from './audio-edit.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packaged = process.env.REFBOARD_SMOKE_EXECUTABLE;
const electron = packaged || path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const profile = await mkdtemp(path.join(os.tmpdir(), 'refboard-audio-editor-'));
const files = await mkdtemp(path.join(os.tmpdir(), 'refboard-audio-editor-files-'));
const boardFile = path.join(files, 'Edited.refboard');
const shotDir = process.env.REFBOARD_SMOKE_SHOT_DIR || '';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a}, not ${b}`);

/* Every second is a steady level of its own, so any sample says where it came from. */
const RATE = 44100, SECS = 20;
const levelOf = t => 0.1 + 0.04 * Math.floor(t);
function makeWav(secs, shift = 0) {
  const n = Math.round(secs * RATE), out = Buffer.alloc(44 + n * 4);
  out.write('RIFF', 0, 'latin1'); out.writeUInt32LE(36 + n * 4, 4); out.write('WAVEfmt ', 8, 'latin1');
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(2, 22); out.writeUInt32LE(RATE, 24);
  out.writeUInt32LE(RATE * 4, 28); out.writeUInt16LE(4, 32); out.writeUInt16LE(16, 34); out.write('data', 36, 'latin1'); out.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.round((levelOf(i / RATE) + shift) * 32767);
    out.writeInt16LE(v, 44 + i * 4); out.writeInt16LE(-v, 46 + i * 4);
  }
  return out;
}
const SONG = 'Rain theme.wav', VOICE = 'Voice.wav';
const pathOf = name => path.join(files, name);
await writeFile(pathOf(SONG), makeWav(SECS));
for (const [i, name] of [VOICE, 'B.wav', 'C.wav', 'D.wav'].entries()) await writeFile(pathOf(name), makeWav(4 + i, 0.02));
await writeFile(pathOf('Old demo.wma'), Buffer.concat([Buffer.from('3026b2758e66cf11a6d900aa0062ce6c', 'hex'), Buffer.alloc(400, 7)]));

let child = null, stderr = '', about = async () => '';
async function launch() {
  await rm(path.join(profile, 'DevToolsActivePort'), { force: true });
  child = spawn(electron, [...(packaged ? [] : ['.']), '--remote-debugging-port=0', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion',
    ...(process.argv.includes('--reduced-motion') ? ['--force-prefers-reduced-motion'] : []), `--user-data-dir=${profile}`], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  let port = 0;
  for (let attempt = 0; attempt < 150 && !port; attempt++) {
    if (child.exitCode !== null) throw new Error(`Electron exited before smoke setup (${child.exitCode})\n${stderr}`);
    try { port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0]) || 0; } catch { /* wait for Chromium */ }
    if (!port) await delay(100);
  }
  let target = null;
  for (let attempt = 0; attempt < 100 && !target; attempt++) {
    try { target = (await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json())).find(t => t.type === 'page' && /index\.html/i.test(t.url || '') && !/pane=secondary/i.test(t.url || '')); } catch { /* retry */ }
    if (!target) await delay(100);
  }
  if (!target) throw new Error('no board page target');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let nextId = 0;
  const pending = new Map(), thrown = [];
  socket.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (!msg.id) { if (msg.method === 'Runtime.exceptionThrown') thrown.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text); return; }
    const h = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) h?.reject(new Error(msg.error.message)); else h?.resolve(msg.result);
  };
  socket.onclose = () => { for (const h of pending.values()) h.reject(new Error('CDP socket closed')); pending.clear(); };
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++nextId; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  const run = async expression => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    return res.result.value;
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  const wanted = /^(\d+)x(\d+)$/.exec(process.env.REFBOARD_SMOKE_SIZE || '');
  if (wanted) await send('Emulation.setDeviceMetricsOverride', { width: Number(wanted[1]), height: Number(wanted[2]), deviceScaleFactor: 0, mobile: false });
  await until('startup', () => run('!!window.RefBoard?.startupComplete').catch(() => false));
  await run('RefBoard.audioElForTest.muted=true;RefBoard.audioEditor.mutedForTest=true;1');
  return { send, run, thrown };
}
async function until(what, probe, tries = 150) {
  for (let i = 0; i < tries; i++) { const value = await probe(); if (value) return value; await delay(60); }
  throw new Error(`timed out waiting for ${what}`);
}

const started = Date.now();
const step = name => console.log(`  ok  ${name}`);
let failed = null;
try {
  const { send, run, thrown } = await launch();
  if (shotDir) await mkdir(shotDir, { recursive: true });
  const shoot = async name => { if (shotDir) { await delay(450); await writeFile(path.join(shotDir, name), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); } };
  // A real click or key that lands on this window looks like a fault of the app's, so they are counted.
  let sent = 0;
  await run("window.__heard=0;for(const t of ['pointerdown','keydown'])addEventListener(t,()=>{window.__heard++;},true)");
  const mouse = (type, [x, y], held = false, clickCount = 1) => (type === 'mousePressed' && sent++, send('Input.dispatchMouseEvent', { type, x, y, clickCount, button: type === 'mouseMoved' && !held ? 'none' : 'left', buttons: type === 'mousePressed' || held ? 1 : 0 }));
  const press = async at => { await mouse('mouseMoved', at); await mouse('mousePressed', at); await mouse('mouseReleased', at); await delay(90); };
  const drag = async (from, to, { before = null } = {}) => {
    await mouse('mouseMoved', from);
    await mouse('mousePressed', from);
    for (let i = 1; i <= 8; i++) await mouse('mouseMoved', [from[0] + (to[0] - from[0]) * i / 8, from[1] + (to[1] - from[1]) * i / 8], true);
    if (before) await before();
    await mouse('mouseReleased', to);
    await delay(90);
  };
  const CODES = { Escape: 27, Delete: 46, Home: 36, End: 35, ArrowRight: 39, ArrowLeft: 37, ' ': 32, z: 90, y: 89, d: 68 };
  const key = async (name, modifiers = 0) => {
    sent++;
    const e = { key: name, code: name === ' ' ? 'Space' : name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: CODES[name], modifiers };
    await send('Input.dispatchKeyEvent', { type: name === ' ' ? 'keyDown' : 'rawKeyDown', ...e, ...(name === ' ' ? { text: ' ' } : {}) });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...e });
    await delay(90);
  };
  const CTRL = 2;
  const boxOf = selector => run(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;const r=e.getBoundingClientRect();return r.width?{x:r.left,y:r.top,w:r.width,h:r.height,at:[r.left+r.width/2,r.top+r.height/2]}:null;})()`);
  // On top, too: the cover of an opening board fades for a moment after it is done.
  const click = async selector => {
    const at = await until(`${selector} to be there to click`, async () => {
      const b = await boxOf(selector);
      return b && await run(`!!document.elementFromPoint(${b.at})?.closest(${JSON.stringify(selector)})`) && b.at;
    }, 50);
    await press(at);
  };
  const does = name => click(`#audioEditor [data-do="${name}"]`);
  const handle = async name => (await boxOf(`#audioEditor [data-h="${name}"]`))?.at;
  const ed = () => run('RefBoard.audioEditor.stateForTest()');
  const still = () => until('the timeline to settle', async () => { const e = await ed(); return e && !e.gliding && e; });
  const ready = () => until('the sound to be read', async () => { const e = await ed(); return e && !e.loading && e; });
  const stage = () => boxOf('#audioEditor .ae-stage');
  const spot = async (t, down = 0.62) => { const b = await stage(), e = await ed(); return [b.x + (t - e.view[0]) / (e.view[1] - e.view[0]) * b.w, b.y + 40 + 156 * down]; };
  const on = (r, fx = 0.5, fy = 0.5) => run(`(()=>{const v=RefBoard.state.view,b=document.querySelector('#board').getBoundingClientRect();return [b.left+v.tx+(${r.x}+${r.w}*${fx})*v.s,b.top+v.ty+(${r.y}+${r.h}*${fy})*v.s];})()`);
  const items = () => run('RefBoard.state.items.map(i=>({...i}))');
  const cards = async () => (await items()).filter(i => i.audioId);
  const named = async name => (await cards()).find(i => i.name === name);
  const board = async () => (await run('RefBoard.storyboardsForTest()'))[0];
  const toastText = () => run('document.querySelector("#toast").textContent');
  const says = re => until(`word of ${re}`, async () => re.test(await toastText()));
  const selected = () => run('[...RefBoard.state.sel]');
  const drop = async (at, ...names) => { for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, x: at[0], y: at[1], data: { items: [], files: names.map(pathOf), dragOperationsMask: 1 } }); };
  /* A stored sound as its samples. */
  const sound = async id => {
    const b = Buffer.from(await run(`(async()=>{const a=new Uint8Array(await RefBoard.documents.get(${JSON.stringify(id)}).blob.arrayBuffer());let s='';for(let i=0;i<a.length;i+=32768)s+=String.fromCharCode(...a.subarray(i,i+32768));return btoa(s);})()`), 'base64');
    assert.equal(b.toString('latin1', 0, 4), 'RIFF');
    const channels = b.readUInt16LE(22), rate = b.readUInt32LE(24);
    return { channels, rate, secs: (b.length - 44) / (rate * channels * 2), at: (t, c = 0) => b.readInt16LE(44 + (Math.round(t * rate) * channels + c) * 2) / 32767 };
  };

  await run(`(async()=>{document.querySelector('#rwNewBoard').click();for(let i=0;i<100&&RefBoard.onLanding;i++)await new Promise(r=>setTimeout(r,50));await new Promise(r=>setTimeout(r,300));})()`);
  const [vw, vh] = await run('[innerWidth,innerHeight]');
  about = async () => `${JSON.stringify(await ed())}\n${await toastText()}\n${thrown.join('\n')}\n${await run('__heard') - sent} clicks or keys came from outside this test`;

  /* 1 ---------------------------------------------------------------- */
  await drop([vw / 2, vh * 0.7], SONG);
  let song = await until('the card', () => named(SONG));
  await until('the card to be selected', async () => (await selected())[0] === song.id);
  const original = song.audioId;
  await click('#sAudioEdit');
  let e = await ready();
  assert.deepEqual([e.rate, e.channels, e.name], [RATE, 2, SONG], 'opened at its own rate');
  near(e.secs, SECS, 0.001, 'its length');
  assert.ok(await run('document.querySelector("#sAudioEdit").classList.contains("on")'));
  await delay(150);
  const panel = await boxOf('#audioEditor');
  assert.ok(panel.x >= 8 && panel.x + panel.w <= vw - 8 && panel.y > 90 && panel.y + panel.h <= vh, `the panel fits: ${JSON.stringify(panel)}`);
  assert.ok((await on(song, 0.5, 1))[1] <= panel.y, 'the card is clear of it');
  assert.ok((await on(song, 0.5, 0))[1] >= (await boxOf('#selbar')).y + (await boxOf('#selbar')).h, 'and of the bar');
  assert.equal(await boxOf('#audioEditor [data-do="cut"]'), null, 'nothing to cut yet');
  assert.equal(await boxOf('#audioEditor .ae-map canvas'), null, 'no overview while all of it shows');
  assert.ok(await run('document.querySelector("#audioEditor [data-do=replace]").disabled'), 'nothing to replace yet');
  await shoot('1-open.png');
  step('Edit opens the panel, clear of the card');

  /* 2 ---------------------------------------------------------------- */
  const view0 = await run('({...RefBoard.state.view})');
  await drag(await spot(4), await spot(8));
  e = await still();
  near(e.sel[0], 4, 0.06, 'selected from'); near(e.sel[1], 8, 0.06, 'to');
  assert.ok(e.view[0] > 3 && e.view[0] < 4 && e.view[1] > 8 && e.view[1] < 9, `it fills the timeline: ${e.view}`);
  near(e.head, e.sel[0], 0.001, 'the playhead waits at its start');
  assert.ok(await boxOf('#audioEditor [data-do="cut"]') && await boxOf('#audioEditor .ae-map canvas'));
  await shoot('2-zoomed.png');
  const s1 = await handle('s1');
  await drag(s1, [s1[0] - 260, s1[1]]);
  e = await ed();
  assert.ok(e.sel[1] < 7.2 && e.sel[1] > 6, `its end can be moved: ${e.sel}`);
  await key(' ');
  await until('it to play', async () => { const n = await ed(); return n.playing && n.head > e.sel[0] + 0.3; });
  await until('the end of the part', async () => !(await ed()).playing);
  near((await ed()).head, e.sel[0], 0.001, 'and back at its start');
  await press(await spot(4.6));
  e = await ed();
  assert.equal(e.sel, null, 'a click lets go of the selection');
  near(e.head, 4.6, 0.02, 'and puts the playhead there');
  await key(' ');
  await until('it to run', async () => (await ed()).head > 4.75);
  await press(await spot(6));
  e = await until('it to go on from there', async () => { const n = await ed(); return n.playing && n.head > 6.05 && n; });
  assert.ok(e.head < 7, 'a click while it plays jumps there');
  await key(' ');
  assert.equal((await ed()).playing, false);
  const h0 = await handle('head');
  await drag(h0, [h0[0] - 200, h0[1]]);
  assert.ok((await ed()).head < e.head - 0.5, 'the playhead can be dragged');
  await key('Escape');
  e = await still();
  assert.ok(e.view[0] < 0 && e.view[1] > SECS, 'Esc shows all of it again');
  assert.deepEqual(await run('({...RefBoard.state.view})'), view0, 'Space never panned the board');
  step('a selection zooms in, and the playhead plays from anywhere');

  /* 3 ---------------------------------------------------------------- */
  const wheelAt = await spot(15);
  for (let i = 0; i < 5; i++) await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: wheelAt[0], y: wheelAt[1], deltaX: 0, deltaY: -120 });
  await delay(100);
  e = await ed();
  assert.ok(e.view[1] - e.view[0] < 10 && e.view[0] < 15 && e.view[1] > 15, `the wheel zooms where it points: ${e.view}`);
  await does('all');
  await still();
  await drag(await spot(10), await spot(12));
  await still();
  await key('Delete');
  e = await still();
  assert.ok(await named(SONG), 'Delete cut the part and not the card');
  near(e.length, 18, 0.1, 'what is left'); assert.equal(e.edit.cuts.length, 1);
  const [cutFrom, cutTo] = e.edit.cuts[0];
  await key('z', CTRL);
  assert.equal((await ed()).edit.cuts.length, 0, 'Ctrl+Z undoes the cut');
  assert.ok(await named(SONG), 'and nothing on the board');
  await key('y', CTRL);
  assert.equal((await ed()).edit.cuts.length, 1);
  await click('#audioEditor .ae-back');
  assert.equal((await ed()).edit.cuts.length, 0, 'a cut can be put back');
  await does('undo');
  assert.equal((await ed()).edit.cuts.length, 1);
  await key('d');
  assert.ok(!await run('document.querySelector("#drawToggle,#btnDraw")?.classList.contains("on")||false'), 'letters are not board shortcuts in here');
  for (const [name, by] of [['a', 60], ['b', -60], ['fi', 110], ['fo', -140]]) {
    const at = await handle(name);
    await drag(at, [at[0] + by, at[1]], name === 'fi' ? { before: async () => assert.match(await run('document.querySelector("#audioEditor .ae-tip").textContent'), /^\d\.\d s$/) } : {});
  }
  const ring = await handle('bi');
  await drag(ring, [ring[0] + 30, ring[1] + 50]);
  e = await ed();
  assert.ok(e.edit.a > 0.5 && e.edit.b < SECS - 0.5 && e.edit.fi > 1 && e.edit.fo > 1.5, JSON.stringify(e.edit));
  assert.ok(e.edit.bi < 0.2, `the curve bends with the ring: ${e.edit.bi}`);
  assert.equal(await boxOf('#audioEditor .ae-tip'), null);
  await shoot('3-edited.png');
  // The drawn curve and the handle agree with each other.
  const edited = e;
  step('cut, trim, fade and bend, each one undo step');

  /* 4 ---------------------------------------------------------------- */
  await drag(await spot(14), await spot(16));
  e = await still();
  const part = e.sel;
  await does('extract');
  const clip = await until('the extract', () => named('Rain theme (clip 1).wav'));
  await says(/^Added Rain theme \(clip 1\)\.wav$/);
  song = await named(SONG);
  assert.ok(Math.abs(clip.w - song.w) < 0.01 && Math.abs(clip.h - song.h) < 0.01, 'at the size of the card');
  assert.ok(clip.x >= song.x + song.w && Math.abs(clip.y - song.y) < 0.01, 'beside it');
  assert.deepEqual(await selected(), [song.id], 'the selection stays');
  e = await ed();
  assert.ok(e && !e.busy && e.sel, 'and so does the panel, for the next one');
  let wav = await sound(clip.audioId);
  assert.deepEqual([wav.rate, wav.channels], [RATE, 2]);
  near(wav.secs, part[1] - part[0], 0.001, 'its length');
  near(wav.at(0.5), levelOf(part[0] + 0.5), 0.001, 'the same samples'); near(wav.at(0.5, 1), -levelOf(part[0] + 0.5), 0.001, 'on both sides');
  await does('extract');
  const second = await until('another', () => named('Rain theme (clip 2).wav'));
  assert.ok(second.x >= clip.x + clip.w || second.y >= clip.y + clip.h, 'next to the first, not on it');
  await shoot('4-extracted.png');
  await key('Escape');
  await still();
  step('Extract makes a new card from the part');

  /* 5 ---------------------------------------------------------------- */
  await does('replace');
  song = await until('the swap', async () => (await cards()).find(i => i.id === song.id && i.audioId !== original));
  assert.equal(await ed(), null, 'the panel is done');
  wav = await sound(song.audioId);
  near(wav.secs, edited.length, 0.001, 'the whole edit'); near(song.audioSecs, edited.length, 0.02, 'and the card says so');
  await says(/^Replaced with Rain theme\.wav/);
  await click('#toast .toast-action');
  await until('the old sound', async () => (await named(SONG))?.audioId === original);
  step('Replace swaps the sound, and undo brings it back');

  /* 6 ---------------------------------------------------------------- */
  await press(await on(song, 0.6, 0.3));
  await click('#sAudioEdit');
  e = await ready();
  assert.deepEqual(e.edit, edited.edit, 'the edit is still there');
  await does('new');
  const made = await until('the new card', () => named('Rain theme (clip 3).wav'));
  await until('the panel to go', async () => (await ed()) === null);
  assert.deepEqual(await selected(), [made.id]);
  wav = await sound(made.audioId);
  const { a, fi, fo, bi, bo } = edited.edit;
  near(wav.secs, edited.length, 0.001, 'length');
  for (const u of [0.1, 0.4, 0.8]) near(wav.at(fi * u), levelOf(a + fi * u) * fadeLevel(u, bi), 0.004, `fades in, ${u} of the way`);
  for (const u of [0.1, 0.5, 0.9]) near(wav.at(wav.secs - fo * u), levelOf(edited.edit.b - fo * u) * fadeLevel(u, bo), 0.004, `fades out, ${u} of the way`);
  const join = cutFrom - a;
  near(wav.at(join - 0.1), levelOf(cutFrom - 0.1), 0.002, 'up to the cut'); near(wav.at(join + 0.1), levelOf(cutTo + 0.1), 0.002, 'and on after it');
  step('Save as new has the cuts and the fades in it');

  /* 7 ---------------------------------------------------------------- */
  await run('RefBoard.state.sel.clear();RefBoard.fitAll()');
  await run("document.querySelector('#addStoryboardBtn').click()");   // the toolbar hides itself
  let sb = await until('a storyboard', board);
  await delay(500);
  await run(`(()=>{const g=RefBoard.storyboardsForTest()[0],s=Math.min(innerWidth*0.5/g.w,innerHeight*0.55/g.h);Object.assign(RefBoard.state.view,{s,tx:innerWidth*0.1-g.x*s,ty:90-g.y*s});RefBoard.invalidate();})()`);
  await delay(200);
  sb = await board();
  await drop(await on(sb.shots[0].pic), VOICE);
  await until('the clip', async () => (await board()).shots[0].audio?.length === 1);
  const clips = async () => (await board()).shots[0].audio;
  const [voice] = await clips();
  await click('#sbeAudio [data-act="edit0"]');
  await ready();
  const box = await boxOf('#sbEditor'), over = await boxOf('#audioEditor');
  assert.ok(box && box.y + box.h <= over.y + 1, `the shot's box stays above the panel: ${JSON.stringify([box, over])}`);
  await shoot('5-shot.png');
  await drag(await spot(1), await spot(2));
  await still();
  await does('extract');
  await until('it on the shot', async () => (await clips()).length === 2);
  assert.equal((await clips())[1].name, 'Voice (clip 1).wav');
  await does('keep');
  e = await still();
  near(e.length, 1, 0.06, 'kept'); assert.ok(e.view[0] > 0 && e.view[1] < 3, 'and the timeline fits it');
  await does('replace');
  await until('the clip swapped', async () => (await clips())[0].id !== voice.id);
  near((await clips())[0].secs, 1, 0.06, 'shorter now');
  assert.equal((await clips()).length, 2);
  await key('z', CTRL);
  await until('undo', async () => (await clips())[0].id === voice.id);
  await drop(await on((await board()).shots[0].pic), 'B.wav', 'C.wav');
  await until('a full shot', async () => (await clips()).length === 4);
  await click('#sbeAudio [data-act="edit0"]');
  await ready();
  const count = (await cards()).length;
  await does('new');
  await until('the overflow on the board', async () => (await cards()).length === count + 1);
  const spare = (await cards()).at(-1);
  sb = await board();
  assert.ok(spare.x >= sb.x + sb.w || spare.y >= sb.y + sb.h, 'beside the storyboard');
  assert.equal((await clips()).length, 4);
  step('a clip on a shot is edited in place');

  /* 8 ---------------------------------------------------------------- */
  await run(`(()=>{const c=RefBoard.state.items.find(i=>i.id===${JSON.stringify(song.id)});const s=420/c.w;Object.assign(RefBoard.state.view,{s,tx:innerWidth/2-c.x*s-210,ty:110-c.y*s});RefBoard.state.sel=new Set([c.id]);RefBoard.invalidate();})()`);
  await delay(150);
  await press(await on(song, 0.6, 0.3));
  await click('#sAudioEdit');
  await ready();
  await does('close');
  assert.equal(await ed(), null);
  assert.ok(!await run('document.body.classList.contains("audio-edit-open")||document.querySelector("#sAudioEdit").classList.contains("on")'));
  await click('#sAudioEdit');
  await ready();
  await press(await on(song, 0.6, 0.3));
  await run('document.activeElement?.blur()');
  await key('Delete');
  await until('the panel to go with its card', async () => (await ed()) === null);
  assert.ok(!(await named(SONG)));
  await drop([vw / 2, 130], 'Old demo.wma');
  const wma = await until('the odd one', () => named('Old demo.wma'));
  await says(/can't play \.wma/);
  await press(await on(wma, 0.6, 0.3));
  await click('#sAudioEdit');
  await says(/^RefBoard can't edit Old demo\.wma, because it can't play it$/);
  assert.equal(await ed(), null);
  await run(`RefBoard.saveBoardFile({filePath:${JSON.stringify(boardFile)},silent:true})`);
  const { openContainer } = (await import('./board-container.js')).default;
  const saved = await openContainer(boardFile, { write: false });
  await saved.handle.close();
  const ids = saved.index.images.filter(i => /^audio\//.test(i.type)).map(i => i.id);
  const used = new Set([...(await cards()).map(i => i.audioId), ...(await board()).shots.flatMap(s => (s.audio || []).map(c => c.id))]);
  assert.deepEqual(ids.sort(), [...used].sort(), 'the file holds the sounds in use, and no others');
  step('closing, deleting and saving leave nothing behind');

  assert.deepEqual(thrown, [], 'nothing threw');
  assert.equal(await run('__heard'), sent, 'every click and key was this test\'s own');
  console.log(`AUDIO_EDITOR_SMOKE_OK in ${((Date.now() - started) / 1000).toFixed(1)} s`);
} catch (error) {
  failed = error;
  console.error(await about().catch(() => ''));
} finally {
  if (child && child.exitCode === null) { child.kill(); await Promise.race([once(child, 'exit'), delay(5000)]); }
  await removeProfileDir(profile);
  await rm(files, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
if (failed) { console.error(failed); if (stderr) console.error(stderr.slice(-2000)); process.exit(1); }
