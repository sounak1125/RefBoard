/**
 * The document reader, running in its own frame (see doc-protocol.js).
 *
 * The board sends { type:'cover' } to get the picture for a document's card,
 * or { type:'open' } to show it. Back go only 'cover', 'opened', 'failed',
 * the clips the user picks ('clip-text', 'clip-image') and a few keys.
 */
import {
  DOC_CLIP_TEXT_MAX, DOC_LIMITS, DOC_TEXT_MIME, decodeText,
} from './doc-import.mjs';

const $ = id => document.getElementById(id);
const post = (message, transfer = []) => parent.postMessage(message, '*', transfer);

let kind = '';
let pdfjs = null;
let pdfDoc = null;
let viewer = null;
let zoom = 1;

/* ---------- reading ---------- */

class DocError extends Error {}

async function loadPdfjs() {
  if (!pdfjs) {
    pdfjs = await import('/pdfjs/build/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/build/pdf.worker.min.mjs';
  }
  return pdfjs;
}

async function openPdf(bytes) {
  const lib = await loadPdfjs();
  let doc;
  try {
    doc = await lib.getDocument({
      data: new Uint8Array(bytes),
      cMapUrl: '/pdfjs/cmaps/', cMapPacked: true,
      standardFontDataUrl: '/pdfjs/standard_fonts/',
      wasmUrl: '/pdfjs/wasm/', iccUrl: '/pdfjs/iccs/',
      enableXfa: false,
    }).promise;
  } catch (err) {
    if (err?.name === 'PasswordException') throw new DocError('is locked with a password. Remove the password, then add it again.');
    throw new DocError('could not be read. The file may be damaged.');
  }
  if (doc.numPages > DOC_LIMITS.pdf.pages) {
    throw new DocError(`has ${doc.numPages} pages. RefBoard takes PDFs up to ${DOC_LIMITS.pdf.pages} pages.`);
  }
  return doc;
}

const loadMammoth = () => window.mammoth ? Promise.resolve(window.mammoth) : new Promise((resolve, reject) => {
  const s = document.createElement('script');
  s.src = '/mammoth.browser.min.js';
  s.onload = () => resolve(window.mammoth);
  s.onerror = () => reject(new Error('mammoth did not load'));
  document.head.append(s);
});

/* The Word converter promises no safe HTML, so only these come through, with
   no attributes but the few named. Links stay as text: this page goes nowhere. */
const DOCX_TAGS = new Set('H1 H2 H3 H4 H5 H6 P UL OL LI STRONG EM B I U S SUP SUB BR TABLE THEAD TBODY TR TD TH IMG BLOCKQUOTE PRE CODE'.split(' '));

function copySafe(from, to) {
  for (const node of from.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) { to.append(node.data); continue; }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const tag = node.nodeName.toUpperCase();
    if (tag === 'SCRIPT' || tag === 'STYLE') continue;
    if (!DOCX_TAGS.has(tag)) { copySafe(node, to); continue; }
    const el = document.createElement(tag);
    if (tag === 'IMG') {
      const src = node.getAttribute('src') || '';
      if (!/^data:image\/(?:png|jpeg|gif|webp|bmp);base64,/i.test(src)) continue;
      el.src = src;
      el.title = 'Click to add to the board';
    }
    for (const span of ['colspan', 'rowspan']) {
      const n = parseInt(node.getAttribute(span), 10);
      if (n > 1 && n < 100) el.setAttribute(span, n);
    }
    copySafe(node, el);
    to.append(el);
  }
}

async function readDocx(bytes) {
  const mammoth = await loadMammoth();
  let html;
  try { html = (await mammoth.convertToHtml({ arrayBuffer: bytes })).value; }
  catch { throw new DocError('could not be read. The file may be damaged.'); }
  const out = document.createDocumentFragment();
  copySafe(new DOMParser().parseFromString(html, 'text/html').body, out);
  if (!out.textContent.trim() && !out.querySelector('img')) throw new DocError('has no text or pictures to show.');
  return out;
}

function readText(bytes) {
  const text = decodeText(bytes).replace(/\r\n?/g, '\n');
  if (!text.trim()) throw new DocError('is empty.');
  if (text.includes('\0')) throw new DocError('is not a text file.');
  return text;
}

/* ---------- the card's picture ---------- */

const STRIP = 76;
const COVER_W = 900;
const CHIP_COLOR = { pdf: '#d9434a', docx: '#3576d8', text: '#667085' };

function drawStrip(g, w, y, name, detail) {
  const label = /\.md$/i.test(name) ? 'MD' : { pdf: 'PDF', docx: 'DOCX', text: 'TXT' }[kind];
  g.fillStyle = '#1b1e25';
  g.fillRect(0, y, w, STRIP);
  g.textBaseline = 'middle';
  const mid = y + STRIP / 2 + 1;
  g.font = '700 20px "Segoe UI",sans-serif';
  const chipW = g.measureText(label).width + 24;
  g.fillStyle = CHIP_COLOR[kind];
  g.beginPath(); g.roundRect(22, mid - 19, chipW, 36, 8); g.fill();
  g.fillStyle = '#fff';
  g.fillText(label, 34, mid);
  g.font = '400 22px "Segoe UI",sans-serif';
  const detailW = detail ? g.measureText(detail).width : 0;
  g.fillStyle = '#9aa2b1';
  if (detail) g.fillText(detail, w - 24 - detailW, mid);
  g.font = '600 24px "Segoe UI",sans-serif';
  g.fillStyle = '#f0f2f6';
  const room = w - 24 - detailW - 24 - (22 + chipW + 16);
  let shown = name;
  while (shown.length > 1 && g.measureText(shown === name ? name : `${shown}…`).width > room) shown = shown.slice(0, -1);
  g.fillText(shown === name ? name : `${shown.trimEnd()}…`, 22 + chipW + 16, mid);
}

function newCanvas(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w); canvas.height = Math.round(h);
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  return { canvas, g };
}

async function pdfCover(doc, name) {
  const page = await doc.getPage(1);
  const base = page.getViewport({ scale: 1 });
  // A tall roll of a page would make a sliver of a card: show its top.
  const viewport = page.getViewport({ scale: COVER_W / base.width });
  const pageH = Math.min(viewport.height, COVER_W * 1.6);
  const sheet = newCanvas(COVER_W, pageH);
  // 'print' draws straight through; the default waits for animation frames,
  // and the frame this runs in is hidden, so none ever come.
  await page.render({ canvas: sheet.canvas, viewport, intent: 'print' }).promise;
  const { canvas, g } = newCanvas(COVER_W, pageH + STRIP);
  g.drawImage(sheet.canvas, 0, 0);
  drawStrip(g, COVER_W, canvas.height - STRIP, name, `${doc.numPages} page${doc.numPages === 1 ? '' : 's'}`);
  return canvas;
}

function paperCover(blocks, name) {
  const { canvas, g } = newCanvas(COVER_W, 1120 + STRIP);
  const left = 72, right = COVER_W - 72, bottom = 1120 - 40;
  let y = 84;
  g.textBaseline = 'alphabetic';
  for (const { text, heading } of blocks) {
    const size = heading ? 34 : 23;
    g.font = `${heading ? 700 : 400} ${size}px "Segoe UI",sans-serif`;
    g.fillStyle = heading ? '#14161b' : '#333843';
    let line = '';
    for (const word of `${text} `.match(/\S*\s/g) || []) {
      if (line && g.measureText(line + word.trimEnd()).width > right - left) {
        g.fillText(line, left, y); y += size * 1.45; line = '';
        if (y > bottom) break;
      }
      line += word;
    }
    if (y > bottom) break;
    if (line.trim()) g.fillText(line, left, y);
    y += size * 1.45 + (text ? size * 0.3 : 0);
    if (y > bottom) break;
  }
  drawStrip(g, COVER_W, 1120, name, '');
  return canvas;
}

async function makeCover({ name, bytes }) {
  let canvas, pages = 0;
  if (kind === 'pdf') {
    const doc = await openPdf(bytes);
    pages = doc.numPages;
    canvas = await pdfCover(doc, name);
    void doc.loadingTask.destroy();
  } else if (kind === 'docx') {
    const body = await readDocx(bytes);
    canvas = paperCover([...body.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,td')].slice(0, 80)
      .map(el => ({ text: el.textContent.replace(/\s+/g, ' ').trim(), heading: /^H/.test(el.tagName) })), name);
  } else {
    canvas = paperCover(readText(bytes).slice(0, 8000).split('\n').map(line => ({ text: line })), name);
  }
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.92));
  const out = await blob.arrayBuffer();
  post({ type: 'cover', bytes: out, mime: blob.type, w: canvas.width, h: canvas.height, pages }, [out]);
}

/* ---------- showing it ---------- */

function setHint(text) { $('hint').textContent = text; $('hint').hidden = !text; }

async function hasSelectableText(doc) {
  for (let n = 1; n <= Math.min(3, doc.numPages); n++) {
    const { items } = await (await doc.getPage(n)).getTextContent();
    if (items.some(item => item.str?.trim())) return true;
  }
  return false;
}

async function showPdf(bytes, at) {
  pdfDoc = await openPdf(bytes);
  globalThis.pdfjsLib = pdfjs;   // the viewer module takes the library from here
  const lib = await import('/pdfjs/web/pdf_viewer.mjs');
  $('pdf').hidden = false;
  const eventBus = new lib.EventBus();
  const linkService = new lib.PDFLinkService({ eventBus });
  linkService.externalLinkEnabled = false;
  viewer = new lib.PDFViewer({
    container: $('pdf'), viewer: $('viewer'), eventBus, linkService,
    removePageBorders: true,
    annotationMode: pdfjs.AnnotationMode.ENABLE,          // drawn, not filled in
    annotationEditorMode: pdfjs.AnnotationEditorType.DISABLE,
    maxCanvasPixels: 16 * 1024 * 1024,
  });
  linkService.setViewer(viewer);
  const ready = new Promise(resolve => eventBus.on('pagesinit', resolve, { once: true }));
  eventBus.on('pagechanging', e => { if (document.activeElement !== $('page')) $('page').value = e.pageNumber; });
  viewer.setDocument(pdfDoc);
  linkService.setDocument(pdfDoc);
  await ready;
  viewer.currentScaleValue = 'page-width';
  if (at > 1) { await viewer.pagesPromise; goTo(at); }
  $('page').value = viewer.currentPageNumber;
  $('pages').textContent = `/ ${pdfDoc.numPages}`;
  $('pager').hidden = false;
  $('clip').hidden = false;
  setHint(await hasSelectableText(pdfDoc)
    ? 'Select text, or use Clip area for pictures, to add it to your board.'
    : 'This PDF is a scan, so its text can’t be selected. Use Clip area instead.');
}

async function showFlow(bytes, at) {
  const paper = $('paper');
  if (kind === 'docx') paper.replaceChildren(await readDocx(bytes));
  else { paper.classList.add('plain'); paper.textContent = readText(bytes); }
  $('flow').hidden = false;
  if (at > 0) goTo(at);
  setHint(paper.querySelector('img')
    ? 'Select text, or click a picture, to add it to your board.'
    : 'Select text to add it to your board.');
}

/* `at` is a page number in a PDF and a fraction of the way down elsewhere. */
function goTo(at) {
  if (viewer) viewer.currentPageNumber = Math.min(Math.max(1, Math.round(at) || 1), pdfDoc.numPages);
  else $('flow').scrollTop = at * $('flow').scrollHeight;
}

function positionOf(node) {
  if (viewer) {
    const page = (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)?.closest('.page');
    return Number(page?.dataset.pageNumber) || viewer.currentPageNumber;
  }
  const flow = $('flow');
  const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  // A text file is one text node, so ask the selection where it is.
  const sel = getSelection();
  const box = kind === 'text' && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : el?.getBoundingClientRect();
  if (!box) return 0;
  return Math.max(0, (flow.scrollTop + box.top - flow.getBoundingClientRect().top - 40) / flow.scrollHeight);
}

function changeZoom(factor, origin) {
  hidePick();
  if (viewer) { viewer.updateScale({ scaleFactor: factor, drawingDelay: 200, ...(origin ? { origin } : {}) }); return; }
  zoom = Math.min(3, Math.max(0.6, zoom * factor));
  document.documentElement.style.setProperty('--doc-zoom', zoom);
}

/* ---------- text clips ---------- */

function selectedText() {
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed || !$('stage').contains(sel.anchorNode)) return '';
  const text = sel.toString();
  return (viewer ? pdfjs.normalizeUnicode(text) : text).replace(/\0/g, '');
}

const textPayload = text => ({ text, kind, at: positionOf(getSelection().getRangeAt(0).startContainer) });

function hidePick() { $('pick').hidden = true; }

function showPick() {
  const text = selectedText();
  if (!text.trim()) { hidePick(); return; }
  const pick = $('pick');
  const tooLong = text.length > DOC_CLIP_TEXT_MAX;
  $('pickAdd').disabled = tooLong;
  $('pickAdd').textContent = tooLong ? `Too long for one note (over ${DOC_CLIP_TEXT_MAX.toLocaleString('en')} letters)` : 'Add to board';
  pick.hidden = false;
  const rects = getSelection().getRangeAt(0).getClientRects();
  const last = rects[rects.length - 1] || getSelection().getRangeAt(0).getBoundingClientRect();
  const stage = $('stage').getBoundingClientRect();
  const w = pick.offsetWidth, h = pick.offsetHeight;
  pick.style.left = `${Math.min(Math.max(8, last.right - w / 2), innerWidth - w - 8)}px`;
  const below = last.bottom + 8;
  pick.style.top = `${Math.max(stage.top + 8, below + h > stage.bottom - 8 ? last.top - h - 8 : below)}px`;
}

function addSelection() {
  const text = selectedText();
  if (!text.trim() || text.length > DOC_CLIP_TEXT_MAX) return;
  post({ type: 'clip-text', ...textPayload(text) });
  getSelection().removeAllRanges();
  hidePick();
}

$('pickAdd').addEventListener('click', addSelection);
$('pickCopy').addEventListener('click', () => { document.execCommand('copy'); hidePick(); });
// Pressing the buttons must not clear the selection they act on.
$('pick').addEventListener('pointerdown', e => e.preventDefault());
$('pick').addEventListener('mousedown', e => e.preventDefault());

let pickTimer = 0;
document.addEventListener('selectionchange', () => {
  clearTimeout(pickTimer);
  if (!selectedText().trim()) hidePick();
});
addEventListener('pointerup', e => {
  if (e.target.closest?.('#pick')) return;
  clearTimeout(pickTimer);
  pickTimer = setTimeout(showPick, 30);
});
addEventListener('keyup', e => { if (e.shiftKey || e.key === 'Shift') showPick(); });
for (const id of ['pdf', 'flow']) $(id).addEventListener('scroll', hidePick, { passive: true });

function carryText(e, transfer) {
  const text = selectedText();
  if (!text) return false;
  transfer.setData('text/plain', text);
  if (text.length <= DOC_CLIP_TEXT_MAX) transfer.setData(DOC_TEXT_MIME, JSON.stringify(textPayload(text)));
  return true;
}
// Ahead of pdf.js, whose own copy handler would drop the page.
document.addEventListener('copy', e => {
  if (e.target?.id === 'page' || !carryText(e, e.clipboardData)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
document.addEventListener('dragstart', e => {
  if (e.target?.nodeName === 'IMG') { e.preventDefault(); return; }
  if (carryText(e, e.dataTransfer)) e.dataTransfer.effectAllowed = 'copy';
}, true);

/* ---------- picture clips ---------- */

let clipping = false;
let clipDrag = null;

function setClipping(on) {
  clipping = on;
  $('clip').setAttribute('aria-pressed', String(on));
  $('pdf').classList.toggle('clipping', on);
  if (on) { getSelection().removeAllRanges(); hidePick(); }
  clipDrag?.box.remove();
  clipDrag = null;
}
$('clip').addEventListener('click', () => setClipping(!clipping));

const PRINT_SCALE = 300 / 72;   // a PDF unit is 1/72 inch
const CLIP_MAX_EDGE = 4096;

$('pdf').addEventListener('pointerdown', e => {
  if (!clipping || e.button !== 0) return;
  const pageEl = e.target.closest('.page');
  if (!pageEl) return;
  e.preventDefault();
  const box = document.createElement('div');
  box.className = 'clip-box';
  pageEl.append(box);
  clipDrag = { pageEl, box, x: e.clientX, y: e.clientY, rect: null };
  $('pdf').setPointerCapture(e.pointerId);
});
$('pdf').addEventListener('pointermove', e => {
  if (!clipDrag) return;
  const page = clipDrag.pageEl.getBoundingClientRect();
  const clampX = v => Math.min(Math.max(v - page.left, 0), page.width);
  const clampY = v => Math.min(Math.max(v - page.top, 0), page.height);
  const x1 = clampX(clipDrag.x), x2 = clampX(e.clientX), y1 = clampY(clipDrag.y), y2 = clampY(e.clientY);
  const r = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  clipDrag.rect = r;
  Object.assign(clipDrag.box.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
});
$('pdf').addEventListener('pointerup', async () => {
  const drag = clipDrag;
  clipDrag = null;
  if (!drag) return;
  try {
    if (drag.rect?.w >= 8 && drag.rect?.h >= 8) await clipRegion(drag.pageEl, drag.rect);
  } catch (err) {
    console.error('[doc] clip failed:', err);
    setHint('That area could not be clipped. Try a smaller one.');
  } finally { drag.box.remove(); }
});
$('pdf').addEventListener('pointercancel', () => { clipDrag?.box.remove(); clipDrag = null; });

/* The page is drawn again at print resolution, so a clip is sharper than what
   is on screen rather than a screenshot of it. */
async function clipRegion(pageEl, r) {
  const pageNumber = Number(pageEl.dataset.pageNumber);
  const shown = viewer.getPageView(pageNumber - 1).viewport;
  const page = await pdfDoc.getPage(pageNumber);
  const onScreen = shown.scale * (devicePixelRatio || 1);
  const scale = Math.min(Math.max(PRINT_SCALE, onScreen), CLIP_MAX_EDGE / Math.max(r.w, r.h) * shown.scale);
  const f = scale / shown.scale;
  const { canvas } = newCanvas(Math.max(1, r.w * f), Math.max(1, r.h * f));
  await page.render({
    canvas,
    viewport: page.getViewport({ scale, rotation: shown.rotation, offsetX: -r.x * f, offsetY: -r.y * f }),
  }).promise;
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  canvas.width = canvas.height = 0;
  const bytes = await blob.arrayBuffer();
  post({ type: 'clip-image', bytes, mime: 'image/png', at: pageNumber, shownW: r.w, shownH: r.h }, [bytes]);
}

$('paper').addEventListener('click', async e => {
  if (e.target.nodeName !== 'IMG') return;
  const [head, data] = e.target.src.split(',', 2);
  const bytes = Uint8Array.from(atob(data), ch => ch.charCodeAt(0)).buffer;
  const box = e.target.getBoundingClientRect();
  post({
    type: 'clip-image', bytes, mime: /^data:([^;]+)/.exec(head)[1], at: positionOf(e.target), shownW: box.width, shownH: box.height,
  }, [bytes]);
});

/* ---------- bar and keys ---------- */

$('zoomIn').addEventListener('click', () => changeZoom(1.2));
$('zoomOut').addEventListener('click', () => changeZoom(1 / 1.2));
$('close').addEventListener('click', () => post({ type: 'close' }));
$('page').addEventListener('focus', () => $('page').select());
$('page').addEventListener('change', () => { goTo(Number($('page').value)); $('page').value = viewer.currentPageNumber; });
addEventListener('wheel', e => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  changeZoom(Math.exp(-e.deltaY * 0.0025), [e.clientX, e.clientY]);
}, { passive: false });
addEventListener('contextmenu', e => e.preventDefault());
// A file dropped here would replace this page with the file.
for (const type of ['dragover', 'drop']) addEventListener(type, e => e.preventDefault());

addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (k === 'escape') {
    e.preventDefault();
    if (clipping) setClipping(false);
    else if (selectedText()) { getSelection().removeAllRanges(); hidePick(); }
    else post({ type: 'close' });
  } else if (k === 'enter' && e.target.id === 'page') { e.target.blur(); }
  else if (mod && (k === '=' || k === '+')) { e.preventDefault(); changeZoom(1.2); }
  else if (mod && k === '-') { e.preventDefault(); changeZoom(1 / 1.2); }
  // The board's own keys still work while the reader has the focus.
  else if (mod && k === 's') { e.preventDefault(); post({ type: 'key', key: 'save' }); }
  else if (mod && k === 'z' && e.target.id !== 'page') { e.preventDefault(); post({ type: 'key', key: e.shiftKey ? 'redo' : 'undo' }); }
  else if (mod && k === 'y') { e.preventDefault(); post({ type: 'key', key: 'redo' }); }
  else if (mod && k === 'a' && viewer && e.target.id !== 'page') e.preventDefault();   // only the drawn pages would be selected
});

/* The panel was resized: keep a page that filled the width filling it. */
let fitTimer = 0;
new ResizeObserver(() => {
  hidePick();
  if (!viewer) return;
  clearTimeout(fitTimer);
  fitTimer = setTimeout(() => { if (viewer.currentScaleValue === 'page-width') viewer.currentScaleValue = 'page-width'; viewer.update(); }, 80);
}).observe($('stage'));

/* ---------- the board ---------- */

function applyTheme(theme) {
  for (const [name, value] of Object.entries(theme || {})) {
    if (/^--[a-z0-9-]+$/.test(name)) document.documentElement.style.setProperty(name, String(value));
  }
}

addEventListener('message', async e => {
  if (e.source !== parent) return;
  const m = e.data || {};
  if (m.type === 'theme') { applyTheme(m.theme); return; }
  if (m.type === 'goto') { goTo(m.at); return; }
  if (m.type !== 'cover' && m.type !== 'open') return;
  kind = m.kind;
  try {
    if (m.type === 'cover') { await makeCover(m); return; }
    applyTheme(m.theme);
    $('name').textContent = m.name;
    $('name').title = m.name;
    if (kind === 'pdf') await showPdf(m.bytes, m.at);
    else await showFlow(m.bytes, m.at);
    $('note').hidden = true;
    (viewer ? $('pdf') : $('flow')).focus({ preventScroll: true });
    post({ type: 'opened', pages: pdfDoc?.numPages || 0 });
  } catch (err) {
    if (!(err instanceof DocError)) console.error('[doc]', err);
    const why = err instanceof DocError ? err.message : 'could not be read.';
    $('note').textContent = `${m.name} ${why}`;
    post({ type: 'failed', message: why });
  }
});

post({ type: 'ready' });
