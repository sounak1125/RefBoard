/**
 * Documents, end to end in the real app, with real mouse and key events:
 *   1. a PDF becomes one card with its page count, and nothing else;
 *   2. double-click opens the reader beside the board, which gives up the room;
 *   3. the reader is walled off: no RefBoardAPI, no board, no network;
 *   4. selected text becomes a wrapped note that knows its page, and undoes;
 *   5. a boxed area becomes a sharp picture with the right pixels;
 *   6. save, reopen: the document is still in the one .refboard file;
 *   7. "Show in document" goes back to the page;
 *   8. session recovery after a reload keeps the document;
 *   9. deleting the card takes the document's bytes out of the saved file;
 *  10. .docx, .txt and .md open too; a script in a .docx does not run;
 *  11. files RefBoard cannot use are refused with a reason, not ignored.
 *
 * Set REFBOARD_SMOKE_SHOT_DIR to save screenshots, and REFBOARD_SMOKE_SIZE
 * (1024x700) to run it in a window that size: CI's is smaller than most.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { removeProfileDir } from './smoke-profile-cleanup.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packaged = process.env.REFBOARD_SMOKE_EXECUTABLE;
const electron = packaged || path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const profile = await mkdtemp(path.join(os.tmpdir(), 'refboard-documents-'));
const files = await mkdtemp(path.join(os.tmpdir(), 'refboard-documents-files-'));
const boardFile = process.env.REFBOARD_SMOKE_KEEP_BOARD || path.join(files, 'documents.refboard');
const shotDir = process.env.REFBOARD_SMOKE_SHOT_DIR || '';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const MARKER = 'MARKER-only-in-the-pdf-7313';

/* ---------- fixtures ---------- */

/** A plain, uncompressed PDF. Page 1 has a red box at (100,300)-(300,440) in PDF units. */
function makePdf(pageCount) {
  const objects = [];
  const kids = [];
  for (let n = 1; n <= pageCount; n++) {
    const lines = n === 1
      ? ['Lighting brief', 'The warm key light comes from the left and a soft fill', 'lifts the shadows on the right side of the face so the', 'eyes stay readable. Keep the background two stops down.']
      : [`Page ${n} heading`, `Body text of page ${n}.`];
    const text = lines.map((l, i) => `BT /F1 ${i ? 16 : 28} Tf 72 ${700 - i * 30} Td (${l}) Tj ET`).join('\n');
    const stream = `${text}\n${n === 1 ? '0.8 0.1 0.1 rg 100 300 200 140 re f' : ''}\n% ${MARKER}`;
    const page = 4 + (n - 1) * 2;
    kids.push(`${page} 0 R`);
    objects[page] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${page + 1} 0 R >>`;
    objects[page + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  }
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pageCount} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  let out = '%PDF-1.4\n';
  const offsets = [];
  for (let i = 1; i < objects.length; i++) { offsets[i] = out.length; out += `${i} 0 obj\n${objects[i]}\nendobj\n`; }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n${offsets.slice(1).map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

function makePng(w, h, [r, g, b]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: w }, () => Buffer.from([r, g, b])))]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

function makeZip(entries) {
  const parts = [], central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content), id = Buffer.from(name, 'utf8');
    const meta = Buffer.alloc(26);
    meta.writeUInt16LE(20, 0); meta.writeUInt32LE(crc32(data), 10);
    meta.writeUInt32LE(data.length, 14); meta.writeUInt32LE(data.length, 18); meta.writeUInt16LE(id.length, 22);
    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), meta, id, data]);
    const tail = Buffer.alloc(14); tail.writeUInt32LE(offset, 10);
    central.push(Buffer.concat([Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), meta, tail, id]));
    parts.push(local); offset += local.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

function makeDocx() {
  const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
  const p = (text, style = '') => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const link = `<w:p><w:hyperlink r:id="rId3"><w:r><w:t>A bad link</w:t></w:r></w:hyperlink></w:p>`;
  const picture = '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="1905000" cy="1270000"/><wp:docPr id="1" name="p"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="p"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId2"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
  const rel = (id, type, target, mode = '') => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"${mode}/>`;
  const rels = body => `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
  return makeZip({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': rels(rel('rId1', 'officeDocument', 'word/document.xml')),
    'word/_rels/document.xml.rels': rels(rel('rId2', 'image', 'media/image1.png') + rel('rId3', 'hyperlink', 'javascript:window.hacked=1', ' TargetMode="External"')),
    'word/media/image1.png': makePng(60, 40, [30, 160, 80]),
    'word/document.xml': `<?xml version="1.0"?><w:document ${w}><w:body>${p('Scene one', 'Heading1')}${p('Riya walks in from the rain &lt;script&gt;window.hacked=1&lt;/script&gt; and shakes her umbrella.')}${link}${picture}</w:body></w:document>`,
  });
}

/* ---------- the app ---------- */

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

async function attach(port, matches) {
  let target = null;
  for (let attempt = 0; attempt < 100 && !target; attempt++) {
    try { target = (await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json())).find(matches); } catch { /* retry */ }
    if (!target) await delay(100);
  }
  if (!target) throw new Error('no matching page target');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let nextId = 0;
  const pending = new Map();
  const events = [];
  socket.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (!msg.id) { if (msg.method === 'Runtime.exceptionThrown') events.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text); return; }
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
  return { send, run, events, close: () => socket.close() };
}

const isBoard = t => t.type === 'page' && /index\.html/i.test(t.url || '') && !/pane=secondary/i.test(t.url || '');
const isReader = t => /^refboard-doc:/.test(t.url || '');

async function until(what, probe, tries = 150) {
  for (let i = 0; i < tries; i++) {
    const value = await probe();
    if (value) return value;
    await delay(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const passed = [];
const step = name => { passed.push(name); console.log(`  ok  ${name}`); };

let failed = null;
try {
  const port = await debuggerPort();
  let board = await attach(port, isBoard);
  const prepare = async () => {
    await board.send('Page.enable');
    await board.send('Runtime.enable');
    await board.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    await until('startup', () => board.run('!!window.RefBoard?.startupComplete').catch(() => false));
  };
  await prepare();
  const wanted = /^(\d+)x(\d+)$/.exec(process.env.REFBOARD_SMOKE_SIZE || '');
  if (wanted) {
    await board.send('Emulation.setDeviceMetricsOverride', { width: Number(wanted[1]), height: Number(wanted[2]), deviceScaleFactor: 0, mobile: false });
    await delay(500);
  }
  console.log(`  window ${await board.run('innerWidth+"x"+innerHeight')}`);
  if (shotDir) await mkdir(shotDir, { recursive: true });

  const shoot = async name => {
    if (!shotDir) return;
    await delay(250);
    const shot = await board.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(shotDir, name), Buffer.from(shot.data, 'base64'));
  };
  const mouse = (type, x, y, { clickCount = 1, held = false } = {}) => board.send('Input.dispatchMouseEvent', {
    type, x, y, clickCount, button: type === 'mouseMoved' && !held ? 'none' : 'left', buttons: type === 'mousePressed' || held ? 1 : 0,
  });
  const press = async (x, y, clickCount = 1) => {
    await mouse('mouseMoved', x, y);
    for (let n = 1; n <= clickCount; n++) { await mouse('mousePressed', x, y, { clickCount: n }); await mouse('mouseReleased', x, y, { clickCount: n }); }
    await delay(150);
  };
  const drag = async (from, to) => {
    await mouse('mouseMoved', ...from);
    await mouse('mousePressed', ...from);
    for (let i = 1; i <= 12; i++) await mouse('mouseMoved', from[0] + (to[0] - from[0]) * i / 12, from[1] + (to[1] - from[1]) * i / 12, { held: true });
    await mouse('mouseReleased', ...to);
    await delay(150);
  };
  const addFile = (name, bytes, type = '') => board.run(`(async()=>{
    const u8=Uint8Array.from(atob(${JSON.stringify(Buffer.from(bytes).toString('base64'))}),c=>c.charCodeAt(0));
    await RefBoard.addFiles([new File([u8],${JSON.stringify(name)},{type:${JSON.stringify(type)}})],null);
    return document.querySelector('#toast').firstChild?.textContent||'';})()`);
  const items = () => board.run('RefBoard.state.items.map(i=>({...i,natural:RefBoard.images.get(i.imgId)&&[RefBoard.images.get(i.imgId).w,RefBoard.images.get(i.imgId).h]}))');
  const screenOf = it => board.run(`(()=>{const v=RefBoard.state.view,r=document.querySelector('#board').getBoundingClientRect();
    return [r.left+v.tx+(${it.x}+${it.w}/2)*v.s, r.top+v.ty+(${it.y}+${it.h}/2)*v.s];})()`);
  const readerBox = () => board.run(`(()=>{const r=document.querySelector('#docPanel iframe').getBoundingClientRect();return [r.left,r.top,r.width,r.height];})()`);
  const openReader = async () => {
    await until('the reader to open', () => board.run('!!RefBoard.docReaderStateForTest()?.opened'));
    const reader = await attach(port, isReader);
    await reader.send('Runtime.enable');
    return reader;
  };
  const menuItem = async (it, label) => {
    const [x, y] = await screenOf(it);
    await board.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', buttons: 2, clickCount: 1 });
    await board.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', clickCount: 1 });
    await delay(150);
    const at = await board.run(`(()=>{const el=[...document.querySelectorAll('#ctxmenu .mi')].find(e=>e.firstChild.textContent===${JSON.stringify(label)});
      if(!el)return null;const r=el.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2];})()`);
    assert.ok(at, `the menu has "${label}"`);
    await press(...at);
  };

  // 1. one card
  await board.run(`(async()=>{document.querySelector('#rwNewBoard').click();for(let i=0;i<100&&RefBoard.onLanding;i++)await new Promise(r=>setTimeout(r,50));})()`);
  await delay(500);
  const pdf = makePdf(12);
  const said = await addFile('Lighting brief.pdf', pdf, 'application/pdf');
  let all = await items();
  assert.equal(all.length, 1, `one card, got ${all.length} (${said})`);
  const card = all[0];
  assert.ok(card.docId && card.docPages === 12 && card.name === 'Lighting brief.pdf');
  assert.match(said, /Added Lighting brief\.pdf\. Double-click it to read/);
  assert.equal(await board.run('document.querySelectorAll("iframe").length'), 0, 'the frame that drew the card is gone');
  step('a PDF becomes one card');
  await shoot('1-card.png');

  // 2. reader beside the board
  const before = await board.run('document.querySelector("#board").getBoundingClientRect().width');
  await press(...await screenOf(card), 2);
  let reader = await openReader();
  const after = await board.run('document.querySelector("#board").getBoundingClientRect().width');
  const panel = await readerBox();
  assert.ok(Math.abs(after + panel[2] - before) <= 2, `board ${after} + reader ${panel[2]} = ${before}`);
  assert.equal(await reader.run('document.querySelector("#pages").textContent'), '/ 12');
  await until('page 1 to be drawn', () => reader.run('!!document.querySelector(".page canvas") && document.querySelectorAll(".textLayer span").length>3'));
  const drawn = await reader.run('document.querySelectorAll(".page canvas").length');
  assert.ok(drawn < 6, `only the pages near the view are drawn, not all 12 (${drawn})`);
  step('double-click opens the reader beside the board');
  await shoot('2-reader.png');

  // 3. walled off
  const wall = await reader.run(`(async()=>{const o={};const t=async(k,f)=>{try{o[k]=await f();}catch(e){o[k]='blocked';}};
    await t('api',()=>typeof window.RefBoardAPI);await t('board',()=>typeof parent.RefBoard);
    await t('net',async()=>{await fetch('https://example.com');return 'open';});
    await t('disk',async()=>{await fetch('file:///C:/Windows/win.ini');return 'open';});
    await t('other',async()=>(await fetch('/main.js')).status);return o;})()`);
  assert.deepEqual(wall, { api: 'undefined', board: 'blocked', net: 'blocked', disk: 'blocked', other: 404 });
  // DevTools lifts the policy for its own evaluations unless told not to.
  const evil = await reader.send('Runtime.evaluate', { expression: `new Function('return 1')()`, allowUnsafeEvalBlockedByCSP: false });
  assert.match(evil.exceptionDetails?.exception?.description || '', /Content Security Policy/, 'text can never become code');
  step('the reader cannot reach the board, the disk or the network');

  // 4. text
  const [px, py] = panel;
  const lines = await reader.run(`[...document.querySelectorAll('.page[data-page-number="1"] .textLayer span')].filter(s=>s.textContent.trim()).map(s=>{const r=s.getBoundingClientRect();return [s.textContent,r.left,r.top,r.right,r.bottom];})`);
  const firstLine = lines.find(l => l[0].startsWith('The warm')), lastLine = lines.find(l => l[0].startsWith('eyes stay'));
  await drag([px + firstLine[1] + 1, py + (firstLine[2] + firstLine[4]) / 2], [px + lastLine[3] - 0.25, py + (lastLine[2] + lastLine[4]) / 2]);
  const pick = await until('the Add to board button', () => reader.run(`(()=>{const p=document.querySelector('#pick');if(p.hidden)return null;const r=document.querySelector('#pickAdd').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2];})()`));
  await shoot('3-selection.png');
  await press(px + pick[0], py + pick[1]);
  all = await until('the note', async () => { const now = await items(); return now.length === 2 && now; });
  const note = all[1];
  assert.equal(note.kind, 'note');
  assert.equal(note.text.replace(/\n/g, ' '), 'The warm key light comes from the left and a soft fill lifts the shadows on the right side of the face so the eyes stay readable. Keep the background two stops down.');
  assert.ok(note.text.split('\n').length > 1 && note.text.split('\n').every(l => l.length <= 64), 'the note is wrapped');
  assert.equal(note.clipDocId, card.docId);
  assert.equal(note.clipAt, 1);
  assert.ok(note.x > card.x + card.w && Math.abs(note.y - card.y) < 1, `the first clip sits beside the card, level with its top (${note.y} vs ${card.y})`);
  const onScreen = it => board.run(`(()=>{const v=RefBoard.state.view,r=document.querySelector('#board').getBoundingClientRect(),i=RefBoard.state.items.find(i=>i.id===${JSON.stringify(it.id)});
    const l=i.x*v.s+v.tx,t=i.y*v.s+v.ty;return l>=0&&t>=0&&(l+i.w*v.s<=r.width+1||i.w*v.s>r.width)&&(t+i.h*v.s<=r.height+1||i.h*v.s>r.height);})()`);
  assert.equal(await onScreen(note), true, 'the note is in sight');
  step('selected text becomes a wrapped note');

  // 5. a picture
  const clipBtn = await reader.run(`(()=>{const r=document.querySelector('#clip').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2];})()`);
  await press(px + clipBtn[0], py + clipBtn[1]);
  const box = await reader.run(`(()=>{const r=document.querySelector('.page[data-page-number="1"] canvas').getBoundingClientRect();const k=r.width/612;
    return [r.left+110*k, r.top+(792-430)*k, r.left+290*k, r.top+(792-310)*k];})()`);
  await drag([px + box[0], py + box[1]], [px + box[2], py + box[3]]);
  all = await until('the picture', async () => { const now = await items(); return now.length === 3 && now; });
  const picture = all[2];
  assert.ok(Math.abs(picture.natural[0] - 180 * 300 / 72) < 12, `a clip is at print resolution, got ${picture.natural}`);
  assert.equal(picture.clipDocId, card.docId);
  assert.equal(picture.name, 'Lighting brief p1');
  const colour = await board.run(`(async()=>{const im=RefBoard.images.get(${JSON.stringify(picture.imgId)});const b=im.bitmap||await createImageBitmap(im.blob);
    const c=new OffscreenCanvas(b.width,b.height),g=c.getContext('2d');g.drawImage(b,0,0);
    return [[4,4],[b.width>>1,b.height>>1],[b.width-5,b.height-5]].map(p=>[...g.getImageData(p[0],p[1],1,1).data]);})()`);
  for (const c of colour) assert.ok(c[0] > 190 && c[1] < 45 && c[2] < 45, `the boxed area, and only it: ${colour}`);
  assert.ok(Math.abs(picture.x - note.x) < 1 && picture.y > note.y + note.h && picture.y < note.y + note.h * 2.5, 'the next one goes right under it');
  for (const [a, b] of [[card, note], [card, picture], [note, picture]]) {
    assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, 'clips land clear of each other and the card');
  }
  assert.equal(await onScreen(picture), true, 'the picture is in sight');
  step('a boxed area becomes a sharp picture');
  await shoot('4-clips.png');

  // Ctrl+Z pressed in the reader takes back the last clip.
  await reader.run(`dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true}))`);
  await until('undo', async () => (await items()).length === 2);
  assert.ok((await items())[1].clipDocId, 'the note is still whole');
  step('undo from the reader');

  // 6. one file
  const save = () => board.run(`RefBoard.saveBoardFile({filePath:${JSON.stringify(boardFile)},silent:true})`);
  assert.equal(await save(), true);
  const count = async () => { const buf = await readFile(boardFile); let n = 0, i = -1; while ((i = buf.indexOf(MARKER, i + 1)) >= 0) n++; return n; };
  assert.equal(await count(), 12, 'the whole PDF is in the .refboard file, once');
  await board.run('RefBoard.state.items[1].x+=1;RefBoard.invalidateLayout()');
  assert.equal(await save(), true);
  assert.equal(await count(), 12, 'saving again does not write it again');
  reader.close();
  const reopen = () => board.run(`(async()=>{document.querySelector('#sidebarHome').click();for(let i=0;i<100&&!RefBoard.onLanding;i++)await new Promise(r=>setTimeout(r,50));
    document.querySelector('#rwNewBoard').click();for(let i=0;i<100&&RefBoard.onLanding;i++)await new Promise(r=>setTimeout(r,50));await new Promise(r=>setTimeout(r,300));
    const empty=[RefBoard.state.items.length,RefBoard.documents.size,!!RefBoard.docReaderStateForTest()];
    await RefBoard.openBoardFromPath(${JSON.stringify(boardFile)});return empty;})()`);
  assert.deepEqual(await reopen(), [0, 0, false], 'leaving a board closes the reader and lets the document go');
  assert.deepEqual(await board.run('[RefBoard.state.items.length,RefBoard.documents.size,RefBoard.images.size]'), [2, 1, 1]);
  step('save and reopen from one file');

  // 7. back to the page
  await board.run('RefBoard.state.items[1].clipAt=9');
  await board.run('RefBoard.fitAll()');
  await delay(500);
  await menuItem((await items())[1], 'Show in document');
  reader = await openReader();
  assert.equal(await reader.run('document.querySelector("#page").value'), '9');
  await until('page 9', () => reader.run('!!document.querySelector(".page[data-page-number=\\"9\\"] canvas")'));
  step('a clip leads back to its page');
  await shoot('5-show-in-document.png');
  reader.close();

  // 8. recovery
  await board.run('RefBoard.closeDocReader();RefBoard.state.items[1].x+=5;RefBoard.runAutosaveTick()');
  await delay(1500);
  const recovered = await board.run(`(async()=>{const open=indexedDB.open('refboard');const db=await new Promise((r,j)=>{open.onsuccess=()=>r(open.result);open.onerror=()=>j(open.error);});
    const blob=await new Promise(r=>{const q=db.transaction('blobs').objectStore('blobs').get(${JSON.stringify(card.docId)});q.onsuccess=()=>r(q.result);q.onerror=()=>r(null);});db.close();return blob&&[blob.type,blob.size];})()`).catch(err => String(err));
  assert.deepEqual(recovered, ['application/pdf', pdf.length], 'the recovery store holds the document');
  step('session recovery keeps the document');

  // 9. gone means gone
  const cardNow = (await items()).find(i => i.docId);
  await board.run(`RefBoard.state.sel=new Set([${JSON.stringify(cardNow.id)}]);RefBoard.invalidate()`);
  await press(...await screenOf(cardNow));
  await board.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
  await board.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
  await until('the card to go', async () => !(await items()).some(i => i.docId));
  assert.equal(await save(), true);
  assert.equal(await count(), 0, 'no trace of the PDF is left in the file');
  await board.run('RefBoard.undo()');
  await until('the card to come back', async () => (await items()).some(i => i.docId));
  assert.equal(await save(), true);
  assert.equal(await count(), 12, 'undo and save puts it back');
  step('a deleted document leaves the file');

  // 10. Word and text
  await addFile('Scene one.docx', makeDocx());
  await addFile('Notes.txt', Buffer.from(`Shot list\n\n${'A long line of plain text that a note would never wrap by itself. '.repeat(4)}\n- first\n- second`));
  await addFile('Plan.md', Buffer.from('# Plan\n\nThree days.'));
  all = await items();
  assert.deepEqual(all.filter(i => i.docId).map(i => i.name), ['Lighting brief.pdf', 'Scene one.docx', 'Notes.txt', 'Plan.md']);
  await board.run('RefBoard.fitAll()');
  await delay(600);
  await shoot('6-all-cards.png');
  const docx = all.find(i => i.name === 'Scene one.docx');
  await board.run(`RefBoard.openDocReader(RefBoard.state.items.find(i=>i.id===${JSON.stringify(docx.id)}))`);
  reader = await openReader();
  assert.equal(await reader.run('document.querySelector("#paper h1")?.textContent'), 'Scene one');
  assert.match(await reader.run('document.querySelector("#paper").textContent'), /<script>window\.hacked=1<\/script> and shakes/);
  assert.deepEqual(await reader.run('[typeof window.hacked, document.querySelectorAll("#paper a,#paper script").length, document.querySelectorAll("#paper img").length]'), ['undefined', 0, 1]);
  await shoot('7-docx.png');
  const had = (await items()).length;
  const img = await reader.run('(()=>{const r=document.querySelector("#paper img").getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2];})()');
  const [dx, dy] = await readerBox();
  await press(dx + img[0], dy + img[1]);
  all = await until('the Word picture', async () => { const now = await items(); return now.length === had + 1 && now; });
  assert.deepEqual(all.at(-1).natural, [60, 40]);
  reader.close();
  const txt = all.find(i => i.name === 'Notes.txt');
  await board.run(`RefBoard.openDocReader(RefBoard.state.items.find(i=>i.id===${JSON.stringify(txt.id)}))`);
  await until('the other document', () => board.run(`RefBoard.docReaderStateForTest()?.docId===${JSON.stringify(txt.docId)}&&RefBoard.docReaderStateForTest().opened`));
  reader = await openReader();
  await reader.run('getSelection().selectAllChildren(document.querySelector("#paper"));dispatchEvent(new PointerEvent("pointerup"))');
  await delay(200);
  await shoot('8-text.png');
  await reader.run('document.querySelector("#pickAdd").click()');
  all = await until('the text note', async () => { const now = await items(); return now.length === had + 2 && now; });
  assert.match(all.at(-1).text, /^Shot list\n\nA long line/);
  assert.match(all.at(-1).text, /\n- first\n- second$/);
  assert.ok(all.at(-1).text.split('\n').every(l => l.length <= 64));
  step('Word and text files');

  // A picture and documents dropped together, as real files, sit side by side.
  const paths = [['a.png', makePng(400, 300, [90, 60, 200])], ['b.pdf', makePdf(1)], ['c.txt', Buffer.from('three')]].map(([name, data]) => [path.join(files, name), data]);
  for (const [file, data] of paths) await writeFile(file, data);
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await board.send('Input.dispatchDragEvent', { type, x: 200, y: 400, data: { items: [], files: paths.map(p => p[0]), dragOperationsMask: 1 } });
  }
  const dropped = await until('the dropped files', async () => { const now = (await items()).filter(i => /^(a\.png|b\.pdf|c\.txt)$/.test(i.name)); return now.length === 3 && now; });
  await delay(200);
  const row = (await items()).filter(i => dropped.some(d => d.id === i.id));
  assert.deepEqual(row.map(i => [i.name, !!i.docId]), [['a.png', false], ['b.pdf', true], ['c.txt', true]]);
  assert.ok(row[0].x + row[0].w < row[1].x && row[1].x + row[1].w < row[2].x, 'nothing dropped together covers anything else');
  step('a mixed drop lines up');

  // Esc in the reader closes it and gives the board its width back.
  // The reader is gone before it could answer, so do not wait for one.
  await reader.run(`dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))`).catch(() => {});
  await until('the reader to close', async () => (await board.run('RefBoard.docReaderStateForTest()')) === null);
  assert.equal(await board.run('document.querySelector("#board").getBoundingClientRect().width'), before);
  assert.equal(await board.run('document.querySelectorAll("iframe").length'), 0);
  step('Esc closes the reader');

  // 11. refusals
  const n = (await items()).length;
  assert.match(await addFile('stuff.zip', Buffer.from('PK')), /can't open \.zip files/);
  assert.match(await addFile('old.doc', Buffer.from('x')), /saving as \.docx/);
  assert.match(await addFile('broken.pdf', Buffer.from('this is not a pdf')), /broken\.pdf could not be read/);
  assert.match(await addFile('huge.pdf', makePdf(201)), /has 201 pages\. RefBoard takes PDFs up to 200 pages/);
  assert.match(await addFile('empty.txt', Buffer.alloc(0)), /empty/);
  assert.equal((await items()).length, n, 'nothing was added');
  assert.equal(await board.run('document.querySelectorAll("iframe").length'), 0);
  step('files RefBoard cannot use are refused with a reason');

  assert.deepEqual(board.events, [], `errors on the board page: ${board.events.join('\n')}`);
  reader.close();
  board.close();
  console.log(`DOCUMENTS_SMOKE_OK (${passed.length} checks)`);
} catch (error) {
  failed = error;
  console.error(`after: ${passed.at(-1) || 'start'}\n${error?.stack || error}`);
  if (stderr) console.error(stderr.split('\n').slice(-12).join('\n'));
} finally {
  const gone = once(child, 'exit');
  child.kill();
  await Promise.race([gone, delay(5000)]);
  await removeProfileDir(profile);
  await rm(files, { recursive: true, force: true }).catch(() => {});
}
process.exitCode = failed ? 1 : 0;
