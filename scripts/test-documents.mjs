import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  DOC_LIMITS, DOC_NOTE_COLUMNS, decodeText, docClipPosition, docKindOf, docMimeOf, docSizeProblem,
  docTextToNote, isDocumentMime, noteColumnsFor, reflowPdfText, unsupportedFilesMessage, wrapNoteText,
} from './doc-import.mjs';

const require = createRequire(import.meta.url);
const { DOCUMENT_TYPES, CSP, resolveDocRequest, isDocReaderUrl, dropsDocument } = require('./doc-protocol.js');
const read = async name => (await readFile(new URL(name, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');

/* ---------- what counts as a document ---------- */
assert.equal(docKindOf({ name: 'Brief.PDF', type: '' }), 'pdf');
assert.equal(docKindOf({ name: 'script.docx', type: '' }), 'docx');
assert.equal(docKindOf({ name: 'notes.txt', type: 'text/plain' }), 'text');
assert.equal(docMimeOf({ name: 'readme.md', type: '' }), 'text/markdown');
assert.equal(docKindOf({ name: 'pasted', type: 'application/pdf' }), 'pdf');
assert.equal(docKindOf({ name: 'photo.png', type: 'image/png' }), '');
assert.equal(docKindOf({ name: 'app.log', type: 'text/plain' }), '', 'only known text files, not everything Windows calls text');
assert.equal(docKindOf({ name: 'old.doc', type: 'application/msword' }), '');

assert.equal(docSizeProblem('pdf', 1000, 'a.pdf'), '');
assert.match(docSizeProblem('pdf', DOC_LIMITS.pdf.bytes + 1, 'a.pdf'), /a\.pdf is 25 MB\. RefBoard takes documents up to 25 MB/);
assert.match(docSizeProblem('text', 3 * 1024 * 1024, 'a.txt'), /text files up to 2 MB/);
assert.match(docSizeProblem('pdf', 0, 'a.pdf'), /empty/);

assert.match(unsupportedFilesMessage([{ name: 'a.zip' }]), /can't open \.zip files/);
assert.match(unsupportedFilesMessage([{ name: 'a.doc' }]), /saving as \.docx/);
assert.match(unsupportedFilesMessage([{ name: 'b.refboard' }]), /Ctrl\+O/);
assert.match(unsupportedFilesMessage([{ name: 'folder' }]), /can't open that/);
assert.match(unsupportedFilesMessage([{ name: 'a.zip' }, { name: 'b.exe' }]), /those files/);

/* ---------- text ---------- */
assert.equal(decodeText(new TextEncoder().encode('héllo')), 'héllo');
assert.equal(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69])), 'hi', 'the UTF-8 mark is dropped');
assert.equal(decodeText(new Uint8Array([0xff, 0xfe, 0x68, 0x00])), 'h');
assert.equal(decodeText(new Uint8Array([0x63, 0x61, 0x66, 0xe9])), 'café', 'old Windows text');

const para = 'The warm key light comes from the left and a soft\nfill lifts the shadows on the right side of the face\nso the eyes stay read-\nable.';
assert.equal(reflowPdfText(para), 'The warm key light comes from the left and a soft fill lifts the shadows on the right side of the face so the eyes stay readable.');
assert.equal(reflowPdfText('Lighting\nThe warm key light comes from the left and a soft\nfill lifts the shadows.'),
  'Lighting\nThe warm key light comes from the left and a soft fill lifts the shadows.', 'a heading keeps its own line');
assert.equal(reflowPdfText('● First point that runs on to\na second line\n● Second point'), '• First point that runs on to a second line\n• Second point');
assert.equal(reflowPdfText('1) one\n2) two'), '1. one\n2. two');
assert.equal(reflowPdfText('光は左から差し込み、影は\n右に落ちる'), '光は左から差し込み、影は右に落ちる', 'no spaces between Japanese lines');
assert.equal(reflowPdfText('a\n\nb'), 'a\nb');

const long = 'word '.repeat(200).trim();
const wrapped = wrapNoteText(long);
assert.ok(wrapped.split('\n').every(l => l.length <= DOC_NOTE_COLUMNS), 'no line is wider than the column');
assert.equal(wrapped.replace(/\n/g, ' '), long, 'wrapping loses nothing');
const url = `https://example.com/${'x'.repeat(90)}`;
assert.ok(wrapNoteText(`see ${url} now`).split('\n').includes(url), 'a link is never cut');
const cjk = '光'.repeat(100);
assert.equal(wrapNoteText(cjk).replace(/\n/g, ''), cjk);
assert.ok(wrapNoteText(cjk).split('\n').every(l => l.length <= DOC_NOTE_COLUMNS / 2));
assert.ok(!/^\d+\. /m.test(wrapNoteText(`${'a'.repeat(58)} in 2024. Then more words follow here`)), 'a wrapped line never turns into a list item');
assert.equal(docTextToNote('one\ntwo', 'text'), 'one\ntwo', 'a text file keeps its own lines');
assert.equal(wrapNoteText('short\n\n\n\nnext'), 'short\n\nnext');

/* ---------- where a clip lands ---------- */
const view = { x: 0, y: 0, w: 1000, h: 800 };
const card = { x: 50, y: 50, w: 300, h: 400 };
const size = { w: 200, h: 150 };
assert.deepEqual(docClipPosition(size, card, view, [card]), { x: 374, y: 50 }, 'beside the card');
const first = { x: 374, y: 50, ...size };
const second = docClipPosition(size, card, view, [card, first]);
assert.deepEqual(second, { x: 374, y: 224 }, 'then below the last one');
const occupied = [card];
for (let i = 0; i < 8; i++) occupied.push({ ...docClipPosition(size, card, view, occupied), ...size });
for (const [i, a] of occupied.entries()) for (const b of occupied.slice(i + 1)) {
  assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, 'clips never cover each other while there is room');
}
// No room on screen: still beside the card and clear of everything, never on top.
assert.deepEqual(docClipPosition({ w: 2000, h: 150 }, card, view, [card]), { x: 374, y: 50 }, 'too wide for the view');
const small = { x: 0, y: 0, w: 560, h: 700 };
const pile = [card];
for (let i = 0; i < 12; i++) pile.push({ ...docClipPosition({ w: 230, h: 120 }, card, small, pile), w: 230, h: 120 });
for (const [i, a] of pile.entries()) for (const b of pile.slice(i + 1)) {
  assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, 'a small window never piles clips up');
}
assert.equal(noteColumnsFor(900), DOC_NOTE_COLUMNS);
assert.ok(noteColumnsFor(400) < DOC_NOTE_COLUMNS && noteColumnsFor(400) > 30, 'a note narrows to the room it has');
assert.equal(noteColumnsFor(100), 30, 'but not to a ribbon');
assert.equal(noteColumnsFor(NaN), DOC_NOTE_COLUMNS);
assert.deepEqual(docClipPosition(size, { x: 9000, y: 0, w: 10, h: 10 }, view, []), { x: 24, y: 24 }, 'card off screen');

/* ---------- the private address ---------- */
const dirs = { scripts: 'S', pdfjs: 'P', mammoth: 'M' };
const at = p => resolveDocRequest(`refboard-doc://reader/${p}`, dirs);
assert.equal(at('doc-reader.html'), path.join('S', 'doc-reader.html'));
assert.equal(at('pdfjs/build/pdf.min.mjs'), path.join('P', 'build', 'pdf.min.mjs'));
assert.equal(at('pdfjs/cmaps/UniJIS-UTF16-H.bcmap'), path.join('P', 'cmaps', 'UniJIS-UTF16-H.bcmap'));
assert.equal(at('mammoth.browser.min.js'), path.join('M', 'mammoth.browser.min.js'));
for (const bad of ['', 'main.js', 'board-container.js', 'pdfjs/package.json', '../main.js', 'pdfjs/..%2f..%2fpackage.json',
  'pdfjs/cmaps/..%2f..%2fpackage.json', 'pdfjs/cmaps/../../package.json', 'pdfjs/cmaps/..', 'pdfjs/cmaps/%2e%2e/x', 'pdfjs/cmaps/a/b', 'pdfjs/wasm/..\\x']) {
  assert.equal(at(bad), null, `must not serve ${bad || '/'}`);
}
assert.equal(resolveDocRequest('refboard-doc://other/doc-reader.html', dirs), null);
assert.equal(resolveDocRequest('file:///C:/doc-reader.html', dirs), null);
assert.ok(isDocReaderUrl('refboard-doc://reader/doc-reader.html'));
assert.ok(!isDocReaderUrl('refboard-doc://reader.evil.com/'));
assert.ok(!isDocReaderUrl('https://example.com/'));
assert.match(CSP, /default-src 'none'/);
assert.match(CSP, /connect-src 'self'/);
assert.ok(!/unsafe-eval'(?<!wasm-unsafe-eval')|https?:|\*/.test(CSP), 'no eval, no network');

/* ---------- deleting a document takes it out of the file ---------- */
for (const type of DOCUMENT_TYPES) assert.ok(isDocumentMime(type), `${type} is a document on both sides`);
assert.equal(DOCUMENT_TYPES.size, 4);
const records = [{ id: 'a', type: 'image/png' }, { id: 'b', type: 'application/pdf' }];
assert.equal(dropsDocument(records, ['a', 'b']), false);
assert.equal(dropsDocument(records, ['b']), false, 'a deleted image waits for compaction');
assert.equal(dropsDocument(records, ['a']), true);

/* ---------- the board never reads a document itself ---------- */
const index = await read('../index.html');
assert.ok(!/pdfjs|mammoth/i.test(index.replace(/<!--[\s\S]*?-->/g, '')), 'document libraries stay in the reader frame');
assert.match(index, /frame\.setAttribute\('sandbox', 'allow-scripts allow-same-origin'\)/);
assert.match(index, /e\.source !== frame\.contentWindow \|\| e\.origin !== DOC_ORIGIN/);
const main = await read('../main.js');
assert.ok(main.indexOf('registerDocScheme(protocol)') < main.indexOf('app.whenReady()'), 'the scheme is registered before ready');
assert.match(main, /will-frame-navigate/);

console.log('DOCUMENTS_OK');
