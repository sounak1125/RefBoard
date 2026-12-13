/**
 * Palette extraction: pull the dominant colours out of a reference image.
 *
 * Checks colour accuracy, usable swatch notes, and the transient source guide.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { removeProfileDir } from './smoke-profile-cleanup.mjs';
import { evaluate } from './smoke-cdp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const profile = await mkdtemp(path.join(os.tmpdir(), 'refboard-palette-'));
const emptyPath = path.join(profile, 'empty.refboard');
await writeFile(emptyPath, JSON.stringify({ app:'refboard', version:3, items:[], images:[] }));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const child = spawn(electron, ['.', '--remote-debugging-port=0', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion', `--user-data-dir=${profile}`], {
  cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
});
let stderr = '';
child.stderr.setEncoding('utf8');
child.stderr.on('data', chunk => { stderr += chunk; });

async function debuggerPort() {
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`Electron exited before smoke setup (${child.exitCode})\n${stderr}`);
    try {
      const [port] = (await readFile(portFile, 'utf8')).trim().split(/\r?\n/);
      if (/^\d+$/.test(port)) return Number(port);
    } catch { /* wait for Chromium */ }
    await delay(100);
  }
  throw new Error(`Electron debugging port did not become ready\n${stderr}`);
}

const smokeExpression = `(async()=>{
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const frame=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  for(let attempt=0;attempt<200&&!window.RefBoard;attempt++)await wait(50);
  if(!window.RefBoard)throw new Error('RefBoard API unavailable');
  // init() ends by navigating to the landing view; anything done before
  // that point gets torn down again. Wait for startup to finish.
  for(let attempt=0;attempt<300&&!window.RefBoard.startupComplete;attempt++)await wait(50);
  if(!window.RefBoard.startupComplete)throw new Error('RefBoard startup did not complete');
  document.querySelectorAll('.modal.show').forEach(el=>el.classList.remove('show'));
  document.querySelector('#rwNewBoard')?.click();
  for(let attempt=0;attempt<100&&!document.body.classList.contains('board-active');attempt++)await wait(50);
  if(!document.body.classList.contains('board-active'))throw new Error('New board did not open');
  await wait(250);
  document.querySelectorAll('.modal.show').forEach(el=>el.classList.remove('show'));

  // Four equal blocks of known, well-separated colours.
  const want=[[220,30,40],[30,180,70],[40,70,220],[240,235,225]];
  const c=document.createElement('canvas');c.width=240;c.height=240;
  const g=c.getContext('2d');
  want.forEach((rgb,i)=>{
    g.fillStyle='rgb('+rgb.join(',')+')';
    g.fillRect((i%2)*120,Math.floor(i/2)*120,120,120);
  });
  const blob=await new Promise(r=>c.toBlob(r,'image/png'));
  const added=await window.RefBoard.addImages([new File([blob],'palette-source.png',{type:'image/png'})]);
  await wait(500);
  const image=added[0];

  const before=window.RefBoard.state.items.length;
  const extract=document.querySelector('#selbar #sPalette');
  if(!extract?.offsetWidth)throw new Error('Palette tool missing for a selected image');
  extract.click();
  extract.click(); // A fast double-click must not start two extractions.
  for(let i=0;i<100&&window.RefBoard.state.items.length===before;i++)await wait(25);
  await wait(300); await frame();
  if(!extract.offsetWidth || extract.dataset.tip!=='Hide palette guide')
    throw new Error('Palette toggle unavailable after extraction');

  const items=window.RefBoard.state.items;
  const swatches=items.filter(it=>it.kind==='note'&&/^#[0-9a-f]{6}$/i.test(String(it.text||'')));
  const hexes=swatches.map(s=>s.text.toLowerCase());
  const colors=swatches.map(s=>String(s.color||'').toLowerCase());
  const inks=swatches.map(s=>String(s.textColor||'').toLowerCase());
  const belowImage=swatches.every(s=>s.y>image.y+image.h-1);
  const selected=window.RefBoard.state.sel.size===1 && window.RefBoard.state.sel.has(image.id);
  const guide=document.querySelector('#paletteGuide');
  extract.click();
  if(!guide.hidden || !extract.offsetWidth)throw new Error('Immediate toggle did not hide the guide');
  extract.click();
  if(guide.hidden || window.RefBoard.state.items.length!==before+swatches.length)throw new Error('Immediate toggle did not restore the guide');
  const buttons=[...guide.querySelectorAll('.palette-source')];
  const guideMatches=guide.offsetWidth>0 && buttons.length===hexes.length &&
    buttons.every((b,i)=>b.textContent===String(i+1)+hexes[i]);
  const api=window.RefBoard,view=api.state.view;
  const board=document.querySelector('#board'),ctx=board.getContext('2d');
  // Inspect screen-space marker positions, including the canvas transform.
  const oldView={...view};
  function markersAt(width){
    const s=width/image.w;
    Object.assign(view,{s,tx:innerWidth/2-s*(image.x+image.w/2),ty:innerHeight/2-s*(image.y+image.h/2)});
    const markers=[],draw=ctx.fillText;
    ctx.fillText=function(text,x,y,...args){
      if(/^[1-4]$/.test(text)){
        const m=this.getTransform(),p=m.transformPoint({x,y});
        markers.push({x:p.x/devicePixelRatio,y:p.y/devicePixelRatio,scale:m.a/devicePixelRatio});
      }
      return draw.call(this,text,x,y,...args);
    };
    try { api.benchDrawForTest(1); } finally { ctx.fillText=draw; }
    return markers;
  }
  const large=markersAt(450),small=markersAt(120),tiny=markersAt(40);
  buttons[0].dispatchEvent(new PointerEvent('pointerenter'));
  const highlighted=markersAt(40);
  buttons[0].dispatchEvent(new PointerEvent('pointerleave'));
  Object.assign(view,oldView);
  const addedCount=items.length-before;
  document.querySelector('#paletteGuideClose').click();
  const closed=guide.hidden && window.RefBoard.state.items.length===before+addedCount;
  function guideMenu(item,label){
    const r=board.getBoundingClientRect(),v=api.state.view;
    board.dispatchEvent(new MouseEvent('contextmenu',{
      bubbles:true,cancelable:true,button:2,
      clientX:r.left+v.tx+(item.x+item.w/2)*v.s,
      clientY:r.top+v.ty+(item.y+item.h/2)*v.s
    }));
    const entry=[...document.querySelectorAll('#ctxmenu .mi')].find(e=>e.textContent.trim()===label);
    if(!entry)throw new Error('Missing '+label+' for '+item.kind);
    entry.click();
  }
  const unchanged=JSON.stringify(api.state.items);
  guideMenu(swatches[0],'Show palette guide');
  if(guide.hidden)throw new Error('Swatch did not reopen the guide');
  guideMenu(image,'Hide palette guide');
  if(!guide.hidden)throw new Error('Image did not hide the guide');
  guideMenu(image,'Show palette guide');
  document.querySelector('#paletteGuideClose').click();
  if(extract.dataset.tip!=='Show palette guide')throw new Error('Toolbar did not switch to the saved guide');
  extract.click();
  if(guide.hidden || extract.dataset.tip!=='Hide palette guide' || extract.getAttribute('aria-pressed')!=='true')
    throw new Error('Toolbar did not reflect the visible guide');
  extract.click();
  if(!guide.hidden || extract.dataset.tip!=='Show palette guide' || extract.getAttribute('aria-pressed')!=='false' || markersAt(450).length)
    throw new Error('Toolbar did not hide the guide and markers');
  extract.click();
  await frame();
  const restored=!guide.hidden && JSON.stringify(api.state.items)===unchanged &&
    JSON.stringify(markersAt(450))===JSON.stringify(large);
  Object.assign(view,oldView);

  // Undo must remove the whole palette in one step.
  window.RefBoard.undoForTest();
  await wait(200);
  const afterUndo=window.RefBoard.state.items.length;

  // Cropping to the right half leaves only green and off-white.
  const source=api.state.items.find(it=>it.id===image.id);
  source.crop={l:.5,t:0,r:1,b:1};
  source.flipX=true;
  source.flipY=true;
  source.rot=90;
  await api.extractPaletteForTest(source);
  await frame();
  const cropped=api.state.items.filter(it=>it.kind==='note').map(it=>it.color);
  const reopened=!guide.hidden;
  document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  const escaped=guide.hidden && api.state.sel.size===1 && api.state.sel.has(source.id);
  api.undoForTest();
  await frame();
  await api.extractPaletteForTest(api.state.items.find(it=>it.id===image.id));
  await frame();
  const openBeforeUndo=!guide.hidden;
  api.undoForTest();
  await frame();
  const undoCloses=openBeforeUndo&&guide.hidden;

  const sizes=[];
  // Use the same source at different zooms, then change its board width
  // and rotate it. The row follows the displayed bounds, including gaps.
  for(const [zoom,width,rotation] of [[.125,960,0],[1,960,0],[2.5,960,0],[1,120,0],[1,120,90]]){
    view.s=zoom;
    const ref=api.state.items.find(it=>it.id===image.id);
    Object.assign(ref,{w:width,h:240,rot:rotation,crop:null});
    api.invalidateLayout();
    await api.extractPaletteForTest(ref);
    api.reconcileNotesForTest();
    const row=api.state.items.filter(it=>it.kind==='note');
    const first=row[0],last=row.at(-1);
    const span=last.x+last.w-first.x;
    sizes.push({
      ratio:span/(rotation?ref.h:ref.w),
      centerError:first.x+span/2-(ref.x+ref.w/2),
      squares:row.length===4 && row.every(n=>n.y===first.y && n.w===n.h && n.w===first.w),
      typeRatio:first.fontSize*first.scale/first.w,
      gapRatio:(row[1].x-first.x-first.w)/first.w
    });
    api.undoForTest();
    await frame();
  }
  // Measure the rendered baseline relative to each swatch, including frames
  // while the pointer is still down. Stored note geometry alone misses jumps.
  // Keep swatch centres clear of the corner handles at the test zoom.
  const target=api.state.items.find(it=>it.id===image.id);
  Object.assign(view,{s:1,tx:innerWidth/2-target.x-target.w/2,ty:innerHeight/2-target.y-target.h/2});
  await api.extractPaletteForTest(target);
  const notes=api.state.items.filter(it=>it.kind==='note');
  api.state.sel=new Set(notes.map(n=>n.id));
  api.updateSelBarForTest();
  if(extract.offsetWidth)throw new Error('Palette tool visible for swatch notes');
  const rect=board.getBoundingClientRect();
  const fire=(type,x,y)=>board.dispatchEvent(new PointerEvent(type,{
    bubbles:true,pointerId:77,pointerType:'mouse',button:0,buttons:type==='pointerup'?0:1,
    ctrlKey:true,clientX:rect.left+x*view.s+view.tx,clientY:rect.top+y*view.s+view.ty
  }));
  const offsets=[];
  function measure(stage){
    const draw=ctx.fillText,values=[];
    ctx.fillText=function(text,x,y,...args){
      const note=notes.find(n=>n.text===text);
      if(note){
        const baseline=this.getTransform().transformPoint({x,y}).y/devicePixelRatio;
        const centre=(note.y+note.h/2)*view.s+view.ty;
        values.push((baseline-centre)/(note.h*view.s));
      }
      return draw.call(this,text,x,y,...args);
    };
    try { api.benchDrawForTest(1); } finally { ctx.fillText=draw; }
    if(values.length!==notes.length)throw new Error('Missing labels during '+stage);
    offsets.push({stage,values});
  }
  const box=api.selectionBBoxRectForTest();
  measure('idle');
  fire('pointerdown',box.x+box.w,box.y+box.h);
  for(const k of [.5,1.25]){
    fire('pointermove',box.x+box.w*k,box.y+box.h*k);
    if(api.mode?.type!=='groupResize'||Math.abs(notes[0].h-box.h*k)>.1)throw new Error('Group resize failed');
    measure('scale '+k);
  }
  fire('pointerup',box.x+box.w*1.25,box.y+box.h*1.25);
  measure('released');
  const x=notes[0].x+notes[0].w/2,y=notes[0].y+notes[0].h/2;
  fire('pointerdown',x,y);
  fire('pointermove',x+32,y-20);
  if(api.mode?.type!=='move'||!api.mode.pushed)throw new Error('Group drag failed');
  measure('moving');
  fire('pointerup',x+32,y-20);
  measure('dropped');

  const originalGuide=guide.textContent;
  const removeSelected=()=>document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',bubbles:true}));
  api.state.sel=new Set([notes[0].id]);
  removeSelected();
  await frame();
  if(guide.hidden || guide.textContent!==originalGuide || api.state.items.length!==notes.length)
    throw new Error('Deleting one swatch changed the guide');
  api.state.sel=new Set(notes.slice(1).map(n=>n.id));
  removeSelected();
  await frame();
  if(guide.hidden || api.state.items.length!==1 || markersAt(450).length!==notes.length)
    throw new Error('Deleting the swatches removed the guide or its markers');
  const clickBlank=async()=>{
    const cx=target.x+target.w/2,cy=target.y+target.h/2;
    Object.assign(api.state.view,{s:1,tx:innerWidth/2-cx,ty:innerHeight/2-cy});
    api.invalidate();
    await frame();
    fire('pointerdown',cx-220,cy);
    fire('pointerup',cx-220,cy);
    await frame();
    if(api.state.sel.size || !guide.hidden || markersAt(450).length)
      throw new Error('Blank click left the selection, guide or markers visible');
  };
  await clickBlank();
  const [other]=await api.addImages([new File([blob],'other.png',{type:'image/png'})],
    [target.x+target.w+180,target.y+target.h/2]);
  await frame();
  if(!api.state.sel.has(other.id) || !guide.hidden || markersAt(450).length)
    throw new Error('Another image inherited the source popup or markers');
  const selectImage=async item=>{
    const cx=item.x+item.w/2,cy=item.y+item.h/2;
    Object.assign(api.state.view,{s:1,tx:innerWidth/2-cx,ty:innerHeight/2-cy});
    api.invalidate();
    await frame();
    fire('pointerdown',cx,cy);
    fire('pointerup',cx,cy);
    await frame();
    if(!api.state.sel.has(item.id))throw new Error('Failed to select '+item.name);
  };
  await selectImage(target);
  if(guide.hidden || guide.textContent!==originalGuide || markersAt(450).length!==notes.length)
    throw new Error('Returning to the original image did not restore its open guide');
  await clickBlank();
  await selectImage(target);
  if(guide.hidden || guide.textContent!==originalGuide || markersAt(450).length!==notes.length)
    throw new Error('Blank click permanently closed the guide');
  await selectImage(other);
  if(!guide.hidden || markersAt(450).length)throw new Error('Guide stayed on the wrong image');
  await api.extractPaletteForTest(other,2);
  const otherGuide=guide.textContent;
  if(guide.hidden || otherGuide===originalGuide)throw new Error('Second guide missing');
  api.state.sel=new Set(api.state.items.filter(it=>it.kind==='note').map(it=>it.id));
  removeSelected();
  await selectImage(target);
  if(guide.hidden || guide.textContent!==originalGuide)throw new Error('Source guide was replaced');
  document.querySelector('#paletteGuideClose').click();
  await selectImage(other);
  if(guide.hidden || guide.textContent!==otherGuide)throw new Error('Second guide was lost');
  await selectImage(target);
  if(!guide.hidden)throw new Error('An explicitly closed guide reopened on selection');
  extract.click();
  await frame();
  if(guide.hidden || guide.textContent!==originalGuide || api.state.items.length!==2)
    throw new Error('Reopening the guide recreated deleted swatches');

  // Leave the saved file first, since opening the current path is a no-op.
  const filePath=${JSON.stringify(path.join(profile,'palette.refboard'))};
  if(!await api.saveBoardFile({silent:true,filePath}))throw new Error('Board save failed');
  const confirmOpen=setInterval(()=>document.querySelector('#confirmModal.show #confirmOk')?.click(),50);
  try { await api.openBoardFromPath(${JSON.stringify(emptyPath)}); }
  finally { clearInterval(confirmOpen); }
  if(api.state.items.length || !guide.hidden)throw new Error('Guide leaked into another board');
  await api.openBoardFromPath(filePath);
  await frame();
  const reloaded=api.state.items.find(it=>it.id===image.id);
  if(!reloaded || !guide.hidden)throw new Error('Failed to restore the saved board');
  guideMenu(reloaded,'Show palette guide');
  const persisted=!guide.hidden && guide.textContent===originalGuide && api.state.items.length===2;
  return {want,hexes,colors,inks,belowImage,selected,addedCount,before,afterUndo,
          guideMatches,large,small,tiny,highlighted,closed,restored,persisted,cropped,reopened,escaped,undoCloses,offsets,sizes};
})()`;

const hexToRgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

try {
  const r = await evaluate(await debuggerPort(), smokeExpression);

  assert.equal(r.addedCount, 4, `four swatches should be added (got ${r.addedCount})`);
  assert.equal(r.hexes.length, 4, `four hex-labelled notes should exist (got ${JSON.stringify(r.hexes)})`);

  // The swatch fill must match its own label, or the board lies about the colour.
  assert.deepEqual(r.colors, r.hexes, 'each swatch fill must match the hex it displays');

  // Every source colour must be represented by a reasonably close swatch.
  for (const target of r.want) {
    const best = Math.min(...r.hexes.map(h => dist(hexToRgb(h), target)));
    assert.ok(
      best < 40,
      `no swatch matched rgb(${target}) closely enough (nearest distance ${best.toFixed(1)}, got ${JSON.stringify(r.hexes)})`,
    );
  }

  // Legibility: the label ink must contrast with its swatch.
  r.hexes.forEach((hex, i) => {
    const [rr, gg, bb] = hexToRgb(hex);
    const lin = v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    const L = 0.2126 * lin(rr) + 0.7152 * lin(gg) + 0.0722 * lin(bb);
    const expectDark = L > 0.36;
    assert.equal(
      r.inks[i] === '#101217', expectDark,
      `swatch ${hex} (luminance ${L.toFixed(3)}) should use ${expectDark ? 'dark' : 'light'} ink, got ${r.inks[i]}`,
    );
  });

  assert.equal(r.belowImage, true, 'swatches should be placed below the source image, not on top of it');
  assert.ok(r.selected, 'the source image should stay selected after extraction');
  assert.equal(r.afterUndo, r.before, 'one undo must remove the whole palette');
  assert.ok(r.guideMatches, 'guide should number each swatch in order');
  assert.equal(r.large.length,4);
  assert.equal(r.small.length,4);
  for (const marker of r.small) {
    assert.ok(marker.scale < r.large[0].scale, 'numbers should shrink as the image zooms out');
    assert.ok(r.small.every(other=>other===marker ||
      Math.hypot(other.x-marker.x,other.y-marker.y)>=26*marker.scale), 'markers should stay apart');
  }
  assert.equal(r.tiny.length,0,'tiny thumbnails should show only sample dots');
  assert.equal(r.highlighted.length,1,'hovering a swatch should reveal its number');
  assert.equal(r.highlighted[0].scale,r.large[0].scale);
  assert.ok(r.closed, 'closing the guide should keep the swatches');
  assert.ok(r.restored, 'reopening must restore the same markers without changing board items');
  assert.ok(r.persisted, 'source guide should survive save and reopen without swatches');
  assert.deepEqual(r.cropped, ['#1eb446','#f0ebe1'], 'sample only the visible crop');
  assert.ok(r.reopened && r.escaped, 'Escape dismisses the new guide and preserves selection');
  assert.ok(r.undoCloses, 'undoing extraction should dismiss the guide');
  for (const size of r.sizes) {
    assert.ok(size.squares && Math.abs(size.ratio-.92)<.001 && Math.abs(size.centerError)<.01,
      'Palette should be a centred row slightly narrower than its source '+JSON.stringify(size));
    assert.ok(Math.abs(size.typeRatio-15/104)<.001 && Math.abs(size.gapRatio-10/104)<.001,
      'Type and gaps must scale with the squares');
  }
  for (const {stage,values} of r.offsets) {
    assert.ok(values.every(v=>Math.abs(v-r.offsets[0].values[0])<.025),
      'Hex labels shifted during '+stage+' '+JSON.stringify(r.offsets));
  }

  console.log('palette extraction Electron smoke passed');
} finally {
  if (child.exitCode === null) child.kill();
  await Promise.race([once(child, 'exit'), delay(3000)]).catch(() => {});
  await removeProfileDir(profile);
}
