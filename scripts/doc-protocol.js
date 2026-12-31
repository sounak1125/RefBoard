'use strict';

/**
 * refboard-doc://reader — the private address the document reader runs on.
 *
 * A PDF or Word file can come from anyone, and the code that reads it is large.
 * index.html can write files through RefBoardAPI, so that code must not run
 * there. An iframe on its own scheme is another origin to Chromium: it gets its
 * own process, cannot see the board or its API, and the policy below leaves it
 * no network and no disk. The board hands it the document's bytes and gets back
 * only the pieces the user picked.
 *
 * Nothing but the files listed here is ever served.
 */

const fs = require('fs/promises');
const path = require('path');

const DOC_SCHEME = 'refboard-doc';
const DOC_HOST = 'reader';

const CSP = [
  "default-src 'none'",
  // WebAssembly: pdf.js decodes JPEG 2000 and JBIG2 scans with it.
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  "connect-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  'img-src blob: data:',
  'font-src blob: data:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
};

const APP_FILES = new Set(['doc-reader.html', 'doc-reader.css', 'doc-reader.mjs', 'doc-import.mjs']);
const PDFJS_FILES = new Set(['build/pdf.min.mjs', 'build/pdf.worker.min.mjs', 'web/pdf_viewer.mjs', 'web/pdf_viewer.css']);
const PDFJS_DATA = /^(?:cmaps|standard_fonts|wasm|iccs)\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;

/** The file behind a reader URL, or null for anything not on the list. */
function resolveDocRequest(url, dirs) {
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== `${DOC_SCHEME}:` || parsed.hostname !== DOC_HOST) return null;
  // Matched as sent, never decoded: an escaped slash or dot matches nothing.
  const name = parsed.pathname.slice(1);
  if (APP_FILES.has(name)) return path.join(dirs.scripts, name);
  if (name === 'mammoth.browser.min.js') return path.join(dirs.mammoth, name);
  if (name.startsWith('pdfjs/')) {
    const rest = name.slice('pdfjs/'.length);
    if (PDFJS_FILES.has(rest) || PDFJS_DATA.test(rest)) return path.join(dirs.pdfjs, ...rest.split('/'));
  }
  return null;
}

/** Must run before the app is ready. */
function registerDocScheme(protocol) {
  protocol.registerSchemesAsPrivileged([
    { scheme: DOC_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

function handleDocScheme(protocol, dirs) {
  protocol.handle(DOC_SCHEME, async request => {
    const file = resolveDocRequest(request.url, dirs);
    if (!file) return new Response('Not found', { status: 404 });
    try {
      return new Response(await fs.readFile(file), {
        headers: {
          'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
          'content-security-policy': CSP,
          'x-content-type-options': 'nosniff',
        },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

const isDocReaderUrl = url => String(url || '').startsWith(`${DOC_SCHEME}://${DOC_HOST}/`);

/* Same list as KIND_BY_MIME in doc-import.mjs (a test holds them together). */
const DOCUMENT_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
]);

/* A sound on a board is stored the same way and leaves the file the same way. */
const isAttachedFile = type => DOCUMENT_TYPES.has(type) || type.startsWith('audio/');

/**
 * True when this save leaves out a document or sound the file still holds. A deleted
 * image waits in the file as dead bytes until a compaction is worth it; a
 * deleted document must not, since "I removed the contract" has to be true of
 * the file the user then sends.
 */
function dropsDocument(existing, keptIds) {
  const kept = keptIds instanceof Set ? keptIds : new Set(keptIds || []);
  return [...(existing || [])].some(record => isAttachedFile(String(record?.type || '')) && !kept.has(record.id));
}

module.exports = {
  DOC_SCHEME,
  DOCUMENT_TYPES,
  CSP,
  resolveDocRequest,
  registerDocScheme,
  handleDocScheme,
  isDocReaderUrl,
  dropsDocument,
};
