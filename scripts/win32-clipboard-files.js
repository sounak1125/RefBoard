'use strict';

/**
 * Puts files on the Windows clipboard, as Explorer's Copy does, so Ctrl+V in a
 * browser, a chat or a folder gets the file itself. Electron's clipboard has no
 * way to write a file list.
 *
 * Two formats: CF_HDROP names the files, and "Preferred DropEffect" says copy,
 * so no receiver takes them for a cut and removes the original.
 */

const path = require('path');

const CF_HDROP = 15;
const GMEM_MOVEABLE = 0x0002;
const DROPEFFECT_COPY = 1;
const DROPFILES_SIZE = 20;
const OPEN_TRIES = 8;
const OPEN_WAIT_MS = 25;

/* What may be staged for the clipboard; same list as MIME_BY_EXT in
   audio-clips.mjs (a test holds them together). */
const CLIPBOARD_EXTENSIONS = new Set(['mp3', 'mp2', 'mpga', 'wav', 'wave', 'm4a', 'm4b', 'm4r', 'aac', 'adts', 'ogg', 'oga', 'opus', 'spx',
  'flac', 'weba', 'webm', 'mka', 'wma', 'aif', 'aiff', 'aifc', 'caf', 'amr', 'ac3', 'eac3', 'dts', 'mid', 'midi', 'au', 'snd', 'ape', 'wv']);
const CLIPBOARD_MAX_BYTES = 100 * 1024 * 1024;
const RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

let impl = null;

function load() {
  if (impl) return impl.ok ? impl : null;
  if (process.platform !== 'win32') {
    impl = { ok: false };
    return null;
  }
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const kernel32 = koffi.load('kernel32.dll');
    impl = {
      ok: true,
      OpenClipboard: user32.func('bool __stdcall OpenClipboard(uintptr hwnd)'),
      EmptyClipboard: user32.func('bool __stdcall EmptyClipboard()'),
      SetClipboardData: user32.func('uintptr __stdcall SetClipboardData(uint format, uintptr mem)'),
      CloseClipboard: user32.func('bool __stdcall CloseClipboard()'),
      RegisterClipboardFormatW: user32.func('uint __stdcall RegisterClipboardFormatW(str16 name)'),
      GlobalAlloc: kernel32.func('uintptr __stdcall GlobalAlloc(uint flags, uintptr bytes)'),
      GlobalLock: kernel32.func('uintptr __stdcall GlobalLock(uintptr mem)'),
      GlobalUnlock: kernel32.func('bool __stdcall GlobalUnlock(uintptr mem)'),
      GlobalFree: kernel32.func('uintptr __stdcall GlobalFree(uintptr mem)'),
      RtlMoveMemory: kernel32.func('void __stdcall RtlMoveMemory(uintptr to, const uint8_t *from, uintptr bytes)'),
    };
    return impl;
  } catch (err) {
    console.warn('RefBoard file clipboard unavailable:', err?.message || err);
    impl = { ok: false };
    return null;
  }
}

/** A DROPFILES struct followed by the paths, each ending in a null, and one null more. */
function dropFilesBytes(paths) {
  const head = Buffer.alloc(DROPFILES_SIZE);
  head.writeUInt32LE(DROPFILES_SIZE, 0);    // pFiles: where the list starts
  head.writeUInt32LE(1, 16);                // fWide: UTF-16 paths
  return Buffer.concat([head, Buffer.from(`${paths.join('\0')}\0\0`, 'utf16le')]);
}

function toGlobal(api, bytes) {
  const mem = api.GlobalAlloc(GMEM_MOVEABLE, bytes.length);
  if (!mem) return 0;
  const at = api.GlobalLock(mem);
  if (!at) { api.GlobalFree(mem); return 0; }
  api.RtlMoveMemory(at, bytes, bytes.length);
  api.GlobalUnlock(mem);
  return mem;
}

/* The clipboard owns the memory once it takes it; until then it is ours to free. */
function setData(api, format, bytes) {
  const mem = toGlobal(api, bytes);
  if (!mem) return false;
  if (api.SetClipboardData(format, mem)) return true;
  api.GlobalFree(mem);
  return false;
}

/**
 * @param {string[]} paths Absolute paths of files that exist.
 * @param {Buffer|null} hwnd The window doing the copy (getNativeWindowHandle).
 * @returns {Promise<boolean>} whether the files are on the clipboard.
 */
async function writeClipboardFiles(paths, hwnd = null) {
  const list = (paths || []).filter(p => typeof p === 'string' && path.isAbsolute(p) && !p.includes('\0'));
  const api = list.length ? load() : null;
  if (!api) return false;
  const owner = hwnd?.length >= 8 ? hwnd.readBigUInt64LE(0) : 0n;
  try {
    const effect = Buffer.alloc(4);
    effect.writeUInt32LE(DROPEFFECT_COPY, 0);
    const effectFormat = api.RegisterClipboardFormatW('Preferred DropEffect');
    const files = dropFilesBytes(list);
    for (let i = 0; i < OPEN_TRIES; i++) {
      // Another program may be holding it, normally for a few milliseconds.
      if (i) await new Promise(resolve => setTimeout(resolve, OPEN_WAIT_MS));
      if (!api.OpenClipboard(owner)) continue;
      try {
        if (!api.EmptyClipboard()) return false;
        if (!setData(api, CF_HDROP, files)) return false;
        if (effectFormat) setData(api, effectFormat, effect);
        return true;
      } finally {
        api.CloseClipboard();
      }
    }
  } catch (err) {
    console.warn('RefBoard could not write files to the clipboard:', err?.message || err);
  }
  return false;
}

/** A bare, creatable file name of an allowed kind, or '' for anything else. */
function clipboardFileName(name) {
  const base = String(name || '').split(/[\\/]/).pop().replace(/[<>:"|?*\x00-\x1f]/g, '_').trim();
  const dot = base.lastIndexOf('.');
  const ext = dot < 0 ? '' : base.slice(dot + 1).toLowerCase();
  if (!CLIPBOARD_EXTENSIONS.has(ext)) return '';
  let stem = Array.from(base.slice(0, dot).replace(/[. ]+$/, '').trim()).slice(0, 96).join('') || 'audio';
  if (RESERVED.test(stem.split('.')[0].trim())) stem = `_${stem}`;
  return `${stem}.${ext}`;
}

module.exports = { writeClipboardFiles, clipboardFileName, dropFilesBytes, CLIPBOARD_EXTENSIONS, CLIPBOARD_MAX_BYTES };
