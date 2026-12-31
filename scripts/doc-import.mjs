/**
 * Documents on a board: which files count, how big they may be, and how text
 * taken out of one becomes a note.
 *
 * Shared by the board (index.html) and the reader frame (doc-reader.mjs), and
 * free of DOM so the tests can run it in Node.
 */

const MB = 1024 * 1024;

export const DOC_ORIGIN = 'refboard-doc://reader';
export const DOC_READER_URL = `${DOC_ORIGIN}/doc-reader.html`;
/* Text dragged or copied out of the reader carries this beside the plain text,
   so the board can tell it from any other text and keep its page. */
export const DOC_TEXT_MIME = 'application/x-refboard-doc-text';

/* A document travels inside the .refboard file and is read into memory whole,
   so there is a ceiling. Plain text is laid out in one piece, hence its own. */
export const DOC_LIMITS = Object.freeze({
  pdf: Object.freeze({ bytes: 25 * MB, pages: 200 }),
  docx: Object.freeze({ bytes: 25 * MB }),
  text: Object.freeze({ bytes: 2 * MB }),
});
/* The most text one note takes. Every line of a visible note is drawn on every
   frame, and each edit re-saves the note's whole text. */
export const DOC_CLIP_TEXT_MAX = 5000;
export const DOC_NOTE_COLUMNS = 64;

const MIME_BY_EXT = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  md: 'text/markdown',
};
const KIND_BY_MIME = {
  [MIME_BY_EXT.pdf]: 'pdf',
  [MIME_BY_EXT.docx]: 'docx',
  [MIME_BY_EXT.txt]: 'text',
  [MIME_BY_EXT.md]: 'text',
};

const extOf = name => (/\.([a-z0-9]+)$/i.exec(String(name || ''))?.[1] || '').toLowerCase();

/** The stored type for a file, or '' when it is not a document. */
export function docMimeOf(file) {
  const byExt = MIME_BY_EXT[extOf(file?.name)];
  if (byExt) return byExt;
  // Windows hands plenty of code and log files over as text/plain; only a name
  // without any extension is taken at its word.
  const type = String(file?.type || '').toLowerCase();
  return !extOf(file?.name) && KIND_BY_MIME[type] ? type : '';
}

export const docKindOfMime = type => KIND_BY_MIME[String(type || '').toLowerCase().split(';')[0].trim()] || '';
export const docKindOf = file => docKindOfMime(docMimeOf(file));
export const isDocumentMime = type => !!docKindOfMime(type);

const mb = bytes => `${Math.round((bytes / MB) * 10) / 10} MB`;

/** Why this file cannot be added, in the user's words, or '' when it can. */
export function docSizeProblem(kind, bytes, name = 'This file') {
  const limit = DOC_LIMITS[kind];
  if (!limit) return `${name} is not a document RefBoard can read`;
  if (!bytes) return `${name} is empty`;
  if (bytes > limit.bytes) return `${name} is ${mb(bytes)}. RefBoard takes ${kind === 'text' ? 'text files' : 'documents'} up to ${mb(limit.bytes)}.`;
  return '';
}

/** What to say about dropped files RefBoard has no use for. */
export function unsupportedFilesMessage(files) {
  const names = [...(files || [])].map(f => String(f?.name || ''));
  const exts = names.map(extOf);
  if (exts.includes('refboard')) return 'To open a board, press Ctrl+O';
  if (exts.includes('doc')) return 'Old Word files (.doc) need saving as .docx first';
  const what = names.length === 1 && exts[0] ? `.${exts[0]} files` : names.length === 1 ? 'that' : 'those files';
  return `RefBoard can't open ${what}. Drop images, PDFs, Word (.docx), text or audio files.`;
}

/** Text file bytes to text: BOMs first, then UTF-8, then the old Windows page. */
export function decodeText(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8);
  if (u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder('utf-16be').decode(u8);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); }
  catch { return new TextDecoder('windows-1252').decode(u8); }
}

const CJK = /[\u2e80-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/;
const BULLET = /^\s*(?:[•▪●◦‣∙·–*-]|\uf0b7)\s+/;
const NUMBERED = /^\s*(\d{1,3})[.)]\s+/;

/**
 * A PDF has lines, not paragraphs: selecting three lines of a paragraph gives
 * three lines. Put them back together. A new paragraph starts after a blank
 * line, at a bullet or number, and after a line that stopped well short of the
 * longest one (a heading, or the end of a paragraph).
 */
export function reflowPdfText(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').replace(/\0/g, '').split('\n').map(l => l.trim());
  const longest = lines.reduce((n, l) => Math.max(n, l.length), 0);
  const out = [];
  let para = '';
  let previous = '';
  const flush = () => { if (para) out.push(para); para = ''; };
  for (const line of lines) {
    if (!line) { flush(); previous = ''; continue; }
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    // A line that starts in lower case carries on, however short the last one was.
    const endedShort = previous && !/^\p{Ll}/u.test(line) && (previous.length < longest * 0.6
      || (/[.!?:。！？]$/.test(previous) && previous.length < longest * 0.85));
    if (bullet || numbered || !para || endedShort) {
      flush();
      para = bullet ? `• ${line.slice(bullet[0].length)}` : numbered ? `${numbered[1]}. ${line.slice(numbered[0].length)}` : line;
    } else if (/\p{Ll}-$/u.test(para) && /^\p{Ll}/u.test(line)) {
      para = para.slice(0, -1) + line;
    } else {
      para += (CJK.test(para.at(-1)) && CJK.test(line[0]) ? '' : ' ') + line;
    }
    previous = line;
  }
  flush();
  return out.join('\n');
}

const widthOf = s => { let n = 0; for (const ch of s) n += CJK.test(ch) ? 2 : 1; return n; };
// Would turn the wrapped line into a list item, or leave punctuation stranded.
const NO_BREAK_BEFORE = /^(?:\d+\.|[-*•]|[、。，．！？」』）】]+)\s*$/;

/**
 * Notes never wrap on their own (their width is their longest line), so text
 * gets its line breaks here. Words and links stay whole; Chinese, Japanese and
 * Korean break between characters.
 */
export function wrapNoteText(text, columns = DOC_NOTE_COLUMNS) {
  return String(text || '').replace(/\r\n?/g, '\n').split('\n').map(line => {
    if (widthOf(line) <= columns) return line.trimEnd();
    const tokens = line.match(new RegExp(`${CJK.source}\\s*|(?:(?!${CJK.source})\\S)+\\s*|\\s+`, 'gu')) || [line];
    const rows = [];
    let row = '';
    for (const token of tokens) {
      if (row.trim() && widthOf(row + token.trimEnd()) > columns && !NO_BREAK_BEFORE.test(token)) {
        rows.push(row.trimEnd());
        row = token.trimStart();
      } else row += token;
    }
    if (row.trim()) rows.push(row.trimEnd());
    return rows.join('\n');
  }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** A selection in the reader to the text of a note. */
export function docTextToNote(text, kind, columns = DOC_NOTE_COLUMNS) {
  return wrapNoteText(kind === 'pdf' ? reflowPdfText(text) : text, columns);
}

const NOTE_CHAR_PX = 7.6;     // a wide average for note text at its 15 px
const NOTE_PADDING_PX = 40;
const NOTE_COLUMNS_MIN = 30;

/** How wide a note may be to fit `roomPx` of screen beside the card. */
export function noteColumnsFor(roomPx) {
  const fits = Math.floor((Number(roomPx) - NOTE_PADDING_PX) / NOTE_CHAR_PX);
  return Math.min(DOC_NOTE_COLUMNS, Math.max(NOTE_COLUMNS_MIN, Number.isFinite(fits) ? fits : DOC_NOTE_COLUMNS));
}

const overlaps = (a, b, gap) => a.x < b.x + b.w + gap && a.x + a.w + gap > b.x
  && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;

/**
 * Where a clip goes: beside the document's card, stacked downwards, in the
 * first gap that is on screen and free. With none on screen it still goes under
 * the last one beside the card, and the caller brings it into view: a clip
 * never lands on top of the card or another clip. All boxes are in board units.
 */
export function docClipPosition(size, anchor, view, occupied, gap = 24) {
  const taken = (occupied || []).filter(b => overlaps(b, view, 0));
  const start = anchor && overlaps(anchor, view, 0)
    ? { x: anchor.x + anchor.w + gap, y: Math.max(anchor.y, view.y + gap) }
    : { x: view.x + gap, y: view.y + gap };
  let x = start.x;
  for (let column = 0; column < 40 && x + size.w <= view.x + view.w; column++) {
    let y = start.y;
    let next = Infinity;
    for (let step = 0; step < 200 && y + size.h <= view.y + view.h; step++) {
      const box = { x, y, w: size.w, h: size.h };
      const hits = taken.filter(b => overlaps(box, b, gap * 0.99));
      if (!hits.length) return { x, y };
      next = Math.min(next, ...hits.map(b => b.x + b.w + gap));
      y = Math.max(y + 1e-6, Math.min(...hits.map(b => b.y + b.h + gap)));
    }
    if (!Number.isFinite(next) || next <= x) break;
    x = next;
  }
  let y = start.y;
  for (let step = 0; step < 2000; step++) {
    const hits = (occupied || []).filter(b => overlaps({ x: start.x, y, w: size.w, h: size.h }, b, gap * 0.99));
    if (!hits.length) break;
    y = Math.max(y + 1e-6, Math.min(...hits.map(b => b.y + b.h + gap)));
  }
  return { x: start.x, y };
}
