'use strict';
const { app, BrowserWindow, Menu, ipcMain, dialog, clipboard, ClipboardItem, shell, nativeImage, WebContentsView, View, screen, net, globalShortcut, desktopCapturer, protocol, session: electronSession } = require('electron');
const { autoUpdater } = require('electron-updater');
const { scanBoardHandle, readBoardImageBytes, readBoardImageBytesFromHandle, readBoardPreview, rewriteBoardFilePreview } = require('./scripts/board-open-stream');
const { replaceBoardFile, recoverBoardFileIfMissing, cleanupBoardBackup } = require('./scripts/board-file-replace');
const { followsUpdate, pendingBadges, storeAfterLaunch, withoutBadge } = require('./scripts/new-badges');
const { giftStateFor, storeWithGift, storeAfterGift } = require('./scripts/new-year-gift');
const { boardRenameFailureText, renameBoardFile } = require('./scripts/board-rename');
const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { execFile } = require('child_process');
const {
  sidecarStorePath, readSidecarIndex, writeSidecarIndex, openSidecarStore, readSidecarImage,
} = require('./scripts/board-sidecar');
const {
  isContainerHead, openContainer, appendContainerImage, readContainerImage, writeContainerIndex,
  containerGarbageBytes, shouldCompactContainer, rebuildContainer, readContainerPreview,
} = require('./scripts/board-container');
const { isInstalledWindowsBuild } = require('./scripts/shell-integration');
const zorder = require('./scripts/win32-zorder');
const { refreshShellIcons } = require('./scripts/win32-shell-notify');
const { writeClipboardFiles, clipboardFileName, CLIPBOARD_MAX_BYTES } = require('./scripts/win32-clipboard-files');
const { capRecentWorks, pinsRemaining, sortRecentWorks } = require('./scripts/recent-works');
const { writeJsonAtomic, writeJsonAtomicSync } = require('./scripts/atomic-json');
const { INPAINT_MODEL, findModel, downloadModel } = require('./scripts/inpaint-model');
const snipGeometry = require('./scripts/snip-geometry');
const { normalizeAccelerator, normalizeSnipShortcut, acceleratorLabel } = require('./scripts/snip-shortcut');
const { snipFileName } = require('./scripts/snip-name');
const { registerBoardExportIpc } = require('./scripts/board-export-main');
const { registerDocScheme, handleDocScheme, isDocReaderUrl, dropsDocument } = require('./scripts/doc-protocol');

if (!app.requestSingleInstanceLock()) app.quit();

// Chromium only takes new schemes before the app is ready.
registerDocScheme(protocol);

const windows = new Set();
const MAX_BOARD_WINDOWS = 4;
const WINDOW_MIN_WIDTH = 720;
const WINDOW_MIN_HEIGHT = 480;
const SPLIT_MIN_WIDTH = 1000;
const SPLIT_GAP = 6;
const SPLIT_RATIO_MIN = 0.25;
const SPLIT_RATIO_MAX = 0.75;
const SPLIT_RATIO_DEFAULT = 0.5;
const SPLIT_ANIM_MS = 400;
const TITLEBAR_H = 34;
/* Per-window. One process-wide flag let a single confirmed close (or a "Restart
   to update") skip the unsaved-changes handshake in every other window. */
const closingWindows = new WeakSet();
const windowPanes = new WeakMap();
const senderWindows = new WeakMap();
let installUpdateWhenAllClosed = false;
let pendingOpenPath = null;
let appDownloadStatus = { phase: 'idle', percent: 0 };
// The board window used last. While the user is in another app none is
// focused, so a snip needs this to know where to go.
let lastBoardWindow = null;

function focusedWindow() {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && windows.has(focused) && !focused.isDestroyed()) return focused;
  for (const candidate of windows) {
    if (candidate && !candidate.isDestroyed()) return candidate;
  }
  return null;
}

function windowForEvent(event) {
  const fromSender = BrowserWindow.fromWebContents(event.sender);
  if (fromSender && windows.has(fromSender) && !fromSender.isDestroyed()) return fromSender;
  const mapped = senderWindows.get(event.sender);
  if (mapped && windows.has(mapped) && !mapped.isDestroyed()) return mapped;
  return focusedWindow();
}

function boardWebPreferences(windowId) {
  return {
    contextIsolation: true,
    nodeIntegration: false,
    spellcheck: false,
    preload: path.join(__dirname, 'preload.js'),
    additionalArguments: [`--refboard-window-id=${windowId}`],
  };
}

function clampSplitRatio(ratio) {
  const n = Number(ratio);
  if (!Number.isFinite(n)) return SPLIT_RATIO_DEFAULT;
  return Math.min(SPLIT_RATIO_MAX, Math.max(SPLIT_RATIO_MIN, n));
}

function paneState(win) {
  return win ? windowPanes.get(win) || null : null;
}

function registerSender(wc, win) {
  if (wc && !wc.isDestroyed()) senderWindows.set(wc, win);
}

function paneWebContentsList(win) {
  const st = paneState(win);
  const list = [];
  const primary = st?.primaryView?.webContents;
  if (primary && !primary.isDestroyed()) list.push(primary);
  else if (win?.webContents && !win.webContents.isDestroyed()) list.push(win.webContents);
  const secondary = st?.secondaryView?.webContents;
  if (secondary && !secondary.isDestroyed()) list.push(secondary);
  return list;
}

function primaryWebContents(win) {
  const st = paneState(win);
  const wc = st?.primaryView?.webContents;
  if (wc && !wc.isDestroyed()) return wc;
  if (win?.webContents && !win.webContents.isDestroyed()) return win.webContents;
  return null;
}

function sendToPanes(win, channel, ...args) {
  if (!win || win.isDestroyed()) return;
  const seen = new Set();
  for (const wc of paneWebContentsList(win)) {
    if (seen.has(wc)) continue;
    seen.add(wc);
    wc.send(channel, ...args);
  }
}

function sendToPrimary(win, channel, ...args) {
  const wc = primaryWebContents(win);
  if (wc) wc.send(channel, ...args);
}

function executeInPanes(win, code) {
  if (!win || win.isDestroyed()) return;
  const seen = new Set();
  for (const wc of paneWebContentsList(win)) {
    if (seen.has(wc)) continue;
    seen.add(wc);
    wc.executeJavaScript(code).catch(() => {});
  }
}

function isSecondarySender(win, sender) {
  const st = paneState(win);
  return !!(st?.secondaryView && sender === st.secondaryView.webContents);
}

function sendPaneActivity(win) {
  if (!win || win.isDestroyed()) return;
  const st = paneState(win);
  if (!st?.secondaryView) return;
  const primaryWc = st.primaryView?.webContents;
  const secondaryWc = st.secondaryView?.webContents;
  if (!primaryWc || primaryWc.isDestroyed() || !secondaryWc || secondaryWc.isDestroyed()) return;
  if (!st.secondaryBoardReady) {
    try { primaryWc.send('pane-activity', { active: true, enabled: false }); } catch { /* gone */ }
    try { secondaryWc.send('pane-activity', { active: true, enabled: false }); } catch { /* gone */ }
    return;
  }
  const primaryActive = st.activePane !== 'secondary';
  const secondaryActive = st.activePane === 'secondary';
  try { primaryWc.send('pane-activity', { active: primaryActive, enabled: true }); } catch { /* gone */ }
  try { secondaryWc.send('pane-activity', { active: secondaryActive, enabled: true }); } catch { /* gone */ }
}

function sendSplitPinMenu(win, open) {
  const st = paneState(win);
  if (!st) return;
  st.splitPinOpen = !!open;
  const payload = { open: st.splitPinOpen };
  const primary = primaryWebContents(win);
  const secondary = st.secondaryView?.webContents;
  try { if (primary && !primary.isDestroyed()) primary.send('split-pin-menu', payload); } catch { /* gone */ }
  try { if (secondary && !secondary.isDestroyed()) secondary.send('split-pin-menu', payload); } catch { /* gone */ }
}

function sendBlockedBoardPath(win) {
  const st = paneState(win);
  const wc = st?.secondaryView?.webContents;
  if (!wc || wc.isDestroyed()) return;
  try { wc.send('blocked-board-path', st.primaryPath || null); } catch { /* gone */ }
}

function startPaneActivityPolling(win) {
  const st = paneState(win);
  if (!st) return;
  if (st.activePane !== 'primary' && st.activePane !== 'secondary') st.activePane = 'primary';
  sendPaneActivity(win);
}

function stopPaneActivityPolling(win) {
  const st = paneState(win);
  if (!st || !st.paneActivityTimer) return;
  clearInterval(st.paneActivityTimer);
  st.paneActivityTimer = null;
}

function boardPaneCount() {
  let n = 0;
  for (const candidate of windows) {
    if (!candidate || candidate.isDestroyed()) continue;
    n += 1;
    const st = paneState(candidate);
    if (st?.secondaryView?.webContents && !st.secondaryView.webContents.isDestroyed()) n += 1;
  }
  return n;
}

function splitFrame(win) {
  const st = paneState(win);
  const [width, height] = win.getContentSize();
  const w = Math.max(1, width | 0);
  const h = Math.max(1, height | 0);
  if (!st?.secondaryView) {
    return { w, h, progress: 0, contentWidth: w, secX: w, secW: 0, secY: 0, secH: h };
  }
  const gap = SPLIT_GAP;
  const targetLeft = Math.max(1, Math.min(w - gap - 1, Math.round(w * clampSplitRatio(st.splitRatio))));
  const targetSecX = targetLeft + gap;
  const p = splitOpenProgress(st);
  const contentWidth = Math.round(targetLeft * p + w * (1 - p));
  const secX = contentWidth + Math.round(gap * p);
  const chrome = Math.min(TITLEBAR_H, Math.max(0, h - 1));
  return {
    w,
    h,
    progress: p,
    contentWidth,
    secX,
    secW: Math.max(1, w - targetSecX),
    secY: chrome,
    secH: Math.max(1, h - chrome),
  };
}

function layoutViews(win) {
  const st = paneState(win);
  if (!st || win.isDestroyed()) return;
  const frame = splitFrame(win);
  if (!st.secondaryView) {
    setPaneBounds(st.primaryView, { x: 0, y: 0, width: frame.w, height: frame.h });
    return frame;
  }
  setPaneBounds(st.primaryView, { x: 0, y: 0, width: frame.w, height: frame.h });
  setPaneBounds(st.secondaryView, { x: frame.secX, y: frame.secY, width: frame.secW, height: frame.secH });
  return frame;
}

function setPaneBounds(view, bounds) {
  if (!view) return;
  const previous = view.getBounds();
  if (previous.x !== bounds.x || previous.y !== bounds.y
      || previous.width !== bounds.width || previous.height !== bounds.height) {
    view.setBounds(bounds);
  }
}

function easeSplitMotion(t) {
  // Zero velocity and acceleration at both ends, with a gentler midpoint.
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function splitOpenProgress(st) {
  if (!st?.secondaryView) return 0;
  if (st.secondaryLoading) return 0;
  if (!st.splitAnim) return 1;
  const u = Math.max(0, Math.min(1, (performance.now() - st.splitAnim.t0) / Math.max(1, st.splitAnim.ms)));
  const e = easeSplitMotion(u);
  return st.splitAnim.from + (st.splitAnim.to - st.splitAnim.from) * e;
}

function stopSplitAnim(win) {
  const st = paneState(win);
  if (!st) return;
  if (st.animTimer) {
    clearTimeout(st.animTimer);
    st.animTimer = 0;
  }
  st.splitAnim = null;
  const secondary = st.secondaryView?.webContents;
  if (secondary && !secondary.isDestroyed()) secondary.setBackgroundThrottling(true);
}

function tickSplitAnim(win) {
  const st = paneState(win);
  if (!st?.splitAnim || !st.secondaryView || win.isDestroyed()) {
    stopSplitAnim(win);
    return;
  }
  const frame = layoutViews(win);
  if (performance.now() - st.splitAnim.t0 < st.splitAnim.ms) {
    sendSplitState(win, frame);
    return;
  }
  const dir = st.splitAnim.dir;
  stopSplitAnim(win);
  if (dir === 'out') destroySecondary(win);
  else {
    layoutViews(win);
    sendSplitState(win);
  }
}

function startSplitAnim(win, dir) {
  const st = paneState(win);
  if (!st?.secondaryView || win.isDestroyed()) return;
  const current = splitOpenProgress(st);
  const to = dir === 'out' ? 0 : 1;
  if (st.animTimer) clearTimeout(st.animTimer);
  st.secondaryLoading = false;
  st.secondaryView.webContents.setBackgroundThrottling(false);
  st.splitAnim = {
    id: crypto.randomUUID(), dir, from: current, to, t0: performance.now(),
    ms: Math.max(1, Math.round(Math.abs(to - current) * SPLIT_ANIM_MS)),
  };
  // The visible renderer supplies display-paced ticks. This single deadline
  // only settles the transition if that renderer becomes hidden or stalls.
  st.animTimer = setTimeout(() => tickSplitAnim(win), st.splitAnim.ms + 100);
  sendSplitState(win, layoutViews(win));
}

function animateSplitClose(win) {
  const st = paneState(win);
  if (!st?.secondaryView) {
    sendSplitState(win);
    return;
  }
  if (st.splitAnim?.dir === 'out') return;
  stopSplitDrag(win, { notify: false });
  startSplitAnim(win, 'out');
}

function applySplitScreenX(win, screenX) {
  const bounds = win.getContentBounds();
  if (!bounds?.width) return;
  const st = paneState(win);
  if (!st?.secondaryView || st.secondaryLoading || st.splitAnim) return;
  st.splitRatio = clampSplitRatio((Number(screenX) - bounds.x) / bounds.width);
  layoutViews(win);
  sendSplitState(win);
}

function splitStatePayload(win, frame = splitFrame(win)) {
  const st = paneState(win);
  return {
    split: !!(st?.secondaryView),
    ratio: clampSplitRatio(st?.splitRatio ?? SPLIT_RATIO_DEFAULT),
    contentWidth: frame.contentWidth,
    progress: frame.progress,
    animating: !!(st?.secondaryLoading || st?.splitAnim),
    animationId: st?.splitAnim?.id || null,
    animationDirection: st?.secondaryLoading ? 'in' : st?.splitAnim?.dir || null,
  };
}

function sendSplitState(win, frame) {
  sendToPanes(win, 'split-state-changed', splitStatePayload(win, frame));
}

let leftButtonDownFn = null;
function isLeftMouseDown() {
  if (process.platform !== 'win32') return true;
  try {
    if (!leftButtonDownFn) {
      const koffi = require('koffi');
      const user32 = koffi.load('user32.dll');
      const GetAsyncKeyState = user32.func('short __stdcall GetAsyncKeyState(int vKey)');
      leftButtonDownFn = () => (GetAsyncKeyState(0x01) & 0x8000) !== 0;
    }
    return leftButtonDownFn();
  } catch {
    return true;
  }
}

function stopSplitDrag(win, { notify = true } = {}) {
  const st = paneState(win);
  if (!st) return;
  const wasDragging = !!st.dragging;
  st.dragging = false;
  if (st.dragTimer) {
    clearInterval(st.dragTimer);
    st.dragTimer = 0;
  }
  if (notify && wasDragging) sendSplitState(win);
}

function startSplitDrag(win, screenX) {
  const st = paneState(win);
  if (!st?.secondaryView || win.isDestroyed() || st.secondaryLoading || st.splitAnim) return;
  st.dragging = true;
  applySplitScreenX(win, screenX);
  if (st.dragTimer) return;
  st.dragTimer = setInterval(() => {
    if (!st.dragging || win.isDestroyed()) {
      stopSplitDrag(win);
      return;
    }
    if (!isLeftMouseDown()) {
      stopSplitDrag(win);
      return;
    }
    applySplitScreenX(win, screen.getCursorScreenPoint().x);
  }, 16);
}

function closeWebContentsView(view) {
  if (!view) return;
  try {
    if (view.webContents && !view.webContents.isDestroyed()) {
      view.webContents.close();
    }
  } catch { /* already gone */ }
}

function destroySecondary(win) {
  const st = paneState(win);
  if (!st?.secondaryView) return;
  stopSplitAnim(win);
  stopSplitDrag(win, { notify: false });
  stopPaneActivityPolling(win);
  const view = st.secondaryView;
  st.secondaryView = null;
  st.secondaryLoading = false;
  st.secondaryWindowId = null;
  st.secondaryPath = null;
  st.secondaryBoardReady = false;
  st.splitPinOpen = false;
  st.activePane = 'primary';
  st.pendingClose = null;
  try { st.layout.removeChildView(view); } catch { /* already detached */ }
  closeWebContentsView(view);
  if (!win || win.isDestroyed()) return;
  win.setMinimumSize(WINDOW_MIN_WIDTH, WINDOW_MIN_HEIGHT);
  layoutViews(win);
  sendSplitState(win);
}

let sessionPermissionsHooked = false;
function hookSessionPermissions(ses) {
  if (!ses || sessionPermissionsHooked) return;
  sessionPermissionsHooked = true;
  const BLOCKED_PERMISSIONS = new Set([
    'geolocation', 'camera', 'microphone', 'media', 'notifications',
    'midi', 'midiSysex', 'push', 'background-sync', 'speaker-selection',
    'hid', 'serial', 'usb', 'bluetooth', 'idle-detection',
    'display-capture', 'window-management',
  ]);
  ses.setPermissionRequestHandler((_wc, perm, cb) => cb(!BLOCKED_PERMISSIONS.has(perm)));
  ses.setPermissionCheckHandler((_wc, perm) => !BLOCKED_PERMISSIONS.has(perm));
}

function attachWebContentsSafety(win, wc, { windowId, role }) {
  if (!wc || wc.isDestroyed()) return;
  wc.on('will-navigate', e => e.preventDefault());
  // The only frame in a board is the document reader, and it stays on its own page.
  wc.on('will-frame-navigate', e => { if (!e.isMainFrame && !isDocReaderUrl(e.url)) e.preventDefault(); });
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keydown') return;
    // Recording a snip shortcut: every key belongs to the recorder.
    if (snipRecorder === wc) return;
    const key = String(input.key || '').toLowerCase();
    if (input.control && !input.alt && !input.shift && key === 't') {
      e.preventDefault();
      pinAlways(win);
      return;
    }
    if (input.control && input.alt && input.shift && key === 'a') {
      e.preventDefault();
      wc.send('pin-open-above');
    }
  });
  let rendererCrashReloads = 0;
  wc.on('render-process-gone', (_event, details) => {
    const reason = details?.reason || 'unknown';
    console.error('[window] renderer gone:', reason, details?.exitCode);
    if (closingWindows.has(win) || win.isDestroyed() || wc.isDestroyed()) return;
    if (rendererCrashReloads >= 2) return;
    rendererCrashReloads++;
    const query = role === 'secondary'
      ? { wid: windowId, pane: 'secondary', recovered: '1' }
      : { wid: windowId, recovered: '1' };
    wc.loadFile('index.html', { query }).catch(err => {
      console.warn('RefBoard window reload after renderer crash failed:', err?.message || err);
    });
  });
}

async function enterSplit(win, ratio) {
  const st = paneState(win);
  if (!st || win.isDestroyed()) return { opened: false };
  if (st.secondaryView) return { opened: true, ...splitStatePayload(win) };
  if (boardPaneCount() >= MAX_BOARD_WINDOWS) {
    return { opened: false, reason: 'window-limit', limit: MAX_BOARD_WINDOWS };
  }
  st.splitRatio = clampSplitRatio(ratio ?? st.splitRatio);
  const secondaryId = crypto.randomUUID();
  const secondaryView = new WebContentsView({
    webPreferences: boardWebPreferences(secondaryId),
  });
  secondaryView.setBackgroundColor('#141519');
  // Keep startup timers responsive while the pane is offscreen.
  secondaryView.webContents.setBackgroundThrottling(false);
  st.secondaryView = secondaryView;
  st.secondaryLoading = true;
  st.secondaryWindowId = secondaryId;
  // Set offscreen bounds before attaching; loading must not expose a blank pane.
  layoutViews(win);
  st.layout.addChildView(secondaryView);
  registerSender(secondaryView.webContents, win);
  attachWebContentsSafety(win, secondaryView.webContents, { windowId: secondaryId, role: 'secondary' });
  win.setMinimumSize(SPLIT_MIN_WIDTH, WINDOW_MIN_HEIGHT);
  sendSplitState(win, layoutViews(win));
  try {
    await secondaryView.webContents.loadFile('index.html', {
      query: { wid: secondaryId, pane: 'secondary' },
    });
  } catch (err) {
    if (win.isDestroyed() || st.secondaryView !== secondaryView) return { opened: false, reason: 'cancelled' };
    console.warn('RefBoard split pane failed to load:', err?.message || err);
    if (st.secondaryView === secondaryView) destroySecondary(win);
    return { opened: false, reason: 'load-failed' };
  }
  if (win.isDestroyed() || st.secondaryView !== secondaryView) return { opened: false, reason: 'cancelled' };
  sendBlockedBoardPath(win);
  sendSplitState(win);
  startPaneActivityPolling(win);
  return { opened: true, ...splitStatePayload(win) };
}

function requestSplitExit(win) {
  const st = paneState(win);
  if (!st?.secondaryView) {
    sendSplitState(win);
    return { closed: true };
  }
  if (st.secondaryLoading) {
    destroySecondary(win);
    return { closed: true };
  }
  if (st.pendingClose === 'split-exit' || st.splitAnim?.dir === 'out') {
    const wc = st.secondaryView?.webContents;
    if (wc && !wc.isDestroyed() && !wc.isCrashed()) {
      wc.send('close-request', { reason: 'split-exit' });
    }
    return { pending: true };
  }
  st.pendingClose = 'split-exit';
  const wc = st.secondaryView.webContents;
  if (!wc || wc.isDestroyed() || wc.isCrashed()) {
    destroySecondary(win);
    return { closed: true };
  }
  wc.send('close-request', { reason: 'split-exit' });
  return { pending: true };
}

function requestWindowClose(win) {
  if (!win || win.isDestroyed()) return;
  const st = paneState(win);
  if (st?.secondaryLoading) destroySecondary(win);
  const secondary = st?.secondaryView?.webContents;
  if (secondary && !secondary.isDestroyed() && !secondary.isCrashed()) {
    st.pendingClose = 'window';
    secondary.send('close-request');
    return;
  }
  const primary = primaryWebContents(win);
  if (primary && !primary.isDestroyed() && !primary.isCrashed()) {
    primary.send('close-request');
  }
}

const pinByWindow = new WeakMap();

function nativeHwndId(win) {
  try {
    const buf = win.getNativeWindowHandle();
    if (!buf) return '';
    if (buf.length >= 8) return buf.readBigUInt64LE(0).toString();
    return String(buf.readUInt32LE(0));
  } catch {
    return '';
  }
}

function pinSnapshot(win) {
  const state = pinByWindow.get(win);
  if (!state || !win || win.isDestroyed()) {
    return { mode: 'off', alwaysOnTop: false };
  }
  return {
    mode: state.mode,
    targetTitle: state.targetTitle || undefined,
    targetId: state.targetId || undefined,
    alwaysOnTop: !!win.isAlwaysOnTop(),
  };
}

function sendPinState(win) {
  if (!win || win.isDestroyed()) return;
  sendToPanes(win, 'pin-state-changed', pinSnapshot(win));
}

function toastPin(win, msg) {
  if (!win || win.isDestroyed()) return;
  const safe = JSON.stringify(msg);
  executeInPanes(win, `window.__pinToast && window.__pinToast(${safe})`);
}

function clearPinWatch(state) {
  if (state?.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
}

function unpinWindow(win, { silent = false } = {}) {
  if (!win) return pinSnapshot(win);
  const prev = pinByWindow.get(win);
  clearPinWatch(prev);
  if (process.platform === 'win32') {
    const our = nativeHwndId(win);
    if (our) zorder.detach(our);
  }
  if (!win.isDestroyed()) win.setAlwaysOnTop(false);
  pinByWindow.set(win, { mode: 'off' });
  sendPinState(win);
  if (!silent) toastPin(win, 'Unpinned');
  return pinSnapshot(win);
}

function pinAlways(win) {
  if (!win || win.isDestroyed()) return { mode: 'off', alwaysOnTop: false };
  const prev = pinByWindow.get(win);
  if (prev?.mode === 'always') return unpinWindow(win);
  clearPinWatch(prev);
  if (process.platform === 'win32') {
    const our = nativeHwndId(win);
    if (our) zorder.detach(our);
  }
  win.setAlwaysOnTop(true, 'floating');
  pinByWindow.set(win, { mode: 'always' });
  sendPinState(win);
  toastPin(win, 'Pinned on top of other windows');
  return pinSnapshot(win);
}

function pinAbove(win, targetId) {
  if (!win || win.isDestroyed()) return { mode: 'off', alwaysOnTop: false };
  const prev = pinByWindow.get(win);
  if (prev?.mode === 'above' && prev.targetId === String(targetId || '')) return unpinWindow(win);
  if (process.platform !== 'win32') {
    return { ...pinSnapshot(win), error: 'unsupported' };
  }
  const our = nativeHwndId(win);
  const info = zorder.windowInfo(targetId);
  if (!our || !info) return { ...pinSnapshot(win), error: 'missing-window' };
  clearPinWatch(prev);
  win.setAlwaysOnTop(false);
  const attached = zorder.attach(our, info.id);
  const state = {
    mode: 'above',
    targetId: info.id,
    targetTitle: info.title,
    attached,
    timer: null,
  };
  state.timer = setInterval(() => {
    if (win.isDestroyed()) {
      clearPinWatch(state);
      return;
    }
    if (!zorder.isWindow(info.id)) {
      unpinWindow(win);
      return;
    }
    if (!state.attached) zorder.restack(our, info.id);
  }, 200);
  pinByWindow.set(win, state);
  sendPinState(win);
  toastPin(win, `Pinned on top of ${info.title}`);
  return pinSnapshot(win);
}

function listPinWindows(win) {
  if (process.platform !== 'win32') return [];
  const skip = [...windows]
    .filter(candidate => candidate && !candidate.isDestroyed())
    .map(nativeHwndId)
    .filter(Boolean);
  const ours = win && !win.isDestroyed() ? nativeHwndId(win) : '';
  if (ours) skip.push(ours);
  return zorder.listWindows(skip);
}

function recentWorksPath() {
  return path.join(app.getPath('userData'), 'recent-works.json');
}

function thumbnailsDir() {
  return path.join(app.getPath('userData'), 'thumbnails');
}

function recentIdForPath(filePath) {
  return crypto.createHash('sha256').update(path.resolve(filePath).toLowerCase()).digest('hex').slice(0, 16);
}

function extractArgvBoardPath(argv) {
  return argv.slice(1).find(a => /\.refboard$/i.test(a) && !a.startsWith('-')) || null;
}

async function ensureThumbDir() {
  await fs.mkdir(thumbnailsDir(), { recursive: true });
}

async function loadRecentWorks() {
  try {
    const raw = await fs.readFile(recentWorksPath(), 'utf8');
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function saveRecentWorks(list) {
  await writeJsonAtomic(recentWorksPath(), list);
}

function whatsNewStorePath() {
  return path.join(app.getPath('userData'), 'whats-new.json');
}

/* The three onnxruntime-web files the content-aware fill worker loads ship as
   extraResources, outside the asar; a dev run reads them from node_modules. */
function inpaintRuntimeDir() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'onnxruntime-web')
    : path.join(__dirname, 'node_modules', 'onnxruntime-web', 'dist');
}

/* The document reader's libraries, kept outside the asar the same way. */
function docReaderDirs() {
  const shipped = path.join(process.resourcesPath, 'doc-reader');
  return {
    scripts: path.join(__dirname, 'scripts'),
    pdfjs: app.isPackaged ? path.join(shipped, 'pdfjs') : path.join(__dirname, 'node_modules', 'pdfjs-dist'),
    mammoth: app.isPackaged ? shipped : path.join(__dirname, 'node_modules', 'mammoth'),
  };
}

/* A dev run also accepts the bake-off's copy of the model, so the tool can be
   tried before the model is published to a release. */
function inpaintDevModelCandidates() {
  return app.isPackaged ? [] : [path.join(__dirname, 'inpaint-lab', 'models', 'lama-carve', INPAINT_MODEL.file)];
}

let inpaintDownload = null;

function changelogPath() {
  return path.join(__dirname, 'changelog.json');
}

const RELEASES_PAGE = 'https://github.com/sounak1125/RefBoard/releases';

function parseSemver(v) {
  const m = String(v || '').trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function semverGt(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return true;
    if (pa[i] < pb[i]) return false;
  }
  return false;
}

async function loadWhatsNewStore() {
  try {
    const raw = await fs.readFile(whatsNewStorePath(), 'utf8');
    const data = JSON.parse(raw);
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

async function saveWhatsNewStore(data) {
  await writeJsonAtomic(whatsNewStorePath(), data);
}

// What's New and the "New" badges share whats-new.json. Changes queue up so a
// Got it in one window cannot overwrite another's: each reads the store, keeps
// every other key, and writes. `change` returns the new store, or null for none.
let whatsNewStoreQueue = Promise.resolve();
function updateWhatsNewStore(change) {
  const run = whatsNewStoreQueue.then(async () => {
    const store = await loadWhatsNewStore();
    const next = change(store);
    if (next) await saveWhatsNewStore(next);
    return next || store;
  });
  whatsNewStoreQueue = run.catch(() => {});
  return run;
}

let changelogCache = null;

const WHATS_NEW_SECTION_KEYS = ['new', 'improved', 'fixed'];
// Where to find a change and its caveat show in the app. An item's `details`
// stays out: it is the long version, written for the GitHub release.
const WHATS_NEW_ITEM_EXTRAS = ['where', 'note', 'visual'];

function normalizeWhatsNewItem(item) {
  if (typeof item === 'string') {
    const title = item.trim();
    return title ? { title, description: '' } : null;
  }
  if (!item || typeof item !== 'object') return null;
  const title = String(item.title || '').trim();
  const description = String(item.description || '').trim();
  if (!title && !description) return null;
  const normalized = { title: title || description, description: title ? description : '' };
  for (const key of WHATS_NEW_ITEM_EXTRAS) {
    const value = typeof item[key] === 'string' ? item[key].trim() : '';
    if (value) normalized[key] = value;
  }
  return normalized;
}

function normalizeChangelogRelease(version, entry) {
  const fallbackHeadline = `RefBoard ${version}`;
  if (Array.isArray(entry)) {
    let activeSection = 'improved';
    const sections = { new: [], improved: [], fixed: [] };
    for (const raw of entry) {
      const text = String(raw || '').trim();
      if (!text) continue;
      if (/^(new|new features?)\s*:?$/i.test(text)) { activeSection = 'new'; continue; }
      if (/^(improved|improvements?)\s*:?$/i.test(text)) { activeSection = 'improved'; continue; }
      if (/^(fixed|fixes|bug fixes?)\s*:?$/i.test(text)) { activeSection = 'fixed'; continue; }
      const item = normalizeWhatsNewItem(text);
      if (item) sections[activeSection].push(item);
    }
    return { version, headline: fallbackHeadline, summary: '', sections };
  }

  const sourceSections = entry?.sections && typeof entry.sections === 'object' ? entry.sections : {};
  const sections = { new: [], improved: [], fixed: [] };
  for (const key of WHATS_NEW_SECTION_KEYS) {
    const source = Array.isArray(sourceSections[key]) ? sourceSections[key] : [];
    sections[key] = source.map(normalizeWhatsNewItem).filter(Boolean);
  }
  return {
    version,
    headline: String(entry?.headline || fallbackHeadline).trim(),
    summary: String(entry?.summary || '').trim(),
    sections,
  };
}

function hasWhatsNewContent(entry) {
  if (Array.isArray(entry)) return entry.some(value => String(value || '').trim());
  const sections = entry?.sections;
  return !!sections && WHATS_NEW_SECTION_KEYS.some(key => Array.isArray(sections[key]) && sections[key].length);
}

async function loadChangelog() {
  if (changelogCache) return changelogCache;
  try {
    const raw = await fs.readFile(changelogPath(), 'utf8');
    const data = JSON.parse(raw);
    changelogCache = data && typeof data === 'object' ? data : {};
  } catch {
    changelogCache = {};
  }
  return changelogCache;
}

async function markWhatsNewSeen(version) {
  await updateWhatsNewStore(store => ({ ...store, lastSeenVersion: version }));
}

// The first call in a run settles this launch's badges; later calls share it.
let newBadgesLaunch = null;
function newBadgesForLaunch() {
  newBadgesLaunch ||= loadChangelog()
    .then(changelog => updateWhatsNewStore(store => storeAfterLaunch(store, changelog, app.getVersion())))
    .catch(() => null);
  return newBadgesLaunch;
}

async function getNewBadges() {
  await newBadgesForLaunch();
  return pendingBadges(await loadWhatsNewStore());
}

async function markNewBadgeSeen(id) {
  if (typeof id !== 'string' || !id) return;
  await newBadgesForLaunch();
  await updateWhatsNewStore(store => withoutBadge(store, id));
  const call = `window.__newBadgeSeen && window.__newBadgeSeen(${JSON.stringify(id)})`;
  for (const candidate of windows) executeInPanes(candidate, call);
}

async function buildWhatsNewPayload({ current, lastSeen = null, currentOnly = false }) {
  const changelog = await loadChangelog();
  const versions = Object.keys(changelog)
    .filter(v => hasWhatsNewContent(changelog[v]))
    .filter(v => currentOnly
      ? v === current
      : (v === current) || (semverGt(current, v) && (lastSeen === null ? false : semverGt(v, lastSeen))))
    .sort((a, b) => (semverGt(a, b) ? -1 : semverGt(b, a) ? 1 : 0));

  const releases = versions.map(v => normalizeChangelogRelease(v, changelog[v]));
  const sections = { new: [], improved: [], fixed: [] };
  const seen = new Set();
  for (const release of releases) {
    for (const key of WHATS_NEW_SECTION_KEYS) {
      for (const item of release.sections[key]) {
        const identity = `${key}\n${item.title}\n${item.description}`;
        if (seen.has(identity)) continue;
        seen.add(identity);
        sections[key].push({ ...item, version: release.version });
      }
    }
  }
  const totalChanges = WHATS_NEW_SECTION_KEYS.reduce((total, key) => total + sections[key].length, 0);
  if (!totalChanges) {
    return { show: false };
  }

  const latest = releases[0];
  const multipleReleases = releases.length > 1;
  return {
    show: true,
    version: current,
    headline: multipleReleases ? `Everything new since ${lastSeen}` : latest.headline,
    summary: multipleReleases
      ? `${releases.length} RefBoard updates, collected in one place.`
      : latest.summary,
    sections,
    releaseCount: releases.length,
    totalChanges,
    // "Full release notes": this release's page, or the list when there are several.
    notesUrl: multipleReleases ? RELEASES_PAGE : `${RELEASES_PAGE}/tag/v${latest.version}`,
  };
}

// Settled by the first check of a run, before newBadgesForLaunch records it.
let launchFollowsUpdate = null;

async function evaluateWhatsNew() {
  const current = app.getVersion();
  const store = await loadWhatsNewStore();
  const lastSeen = store.lastSeenVersion ?? null;
  launchFollowsUpdate ??= followsUpdate(store, current);

  if (lastSeen !== null && !semverGt(current, lastSeen)) {
    return { show: false };
  }

  return { ...await buildWhatsNewPayload({ current, lastSeen }), updated: launchFollowsUpdate };
}

/* NEW YEAR GIFT, 2.6.0 only: see scripts/new-year-gift.js. `npm start -- --gift`
   shows it in a development run, wrapped again each time and saving nothing. */
const giftPreview = !app.isPackaged && process.argv.includes('--gift');

async function getNewYearGift() {
  if (giftPreview) return 'wrapped';
  const version = app.getVersion();
  launchFollowsUpdate ??= followsUpdate(await loadWhatsNewStore(), version);
  return giftStateFor(await updateWhatsNewStore(store => storeWithGift(store, version, launchFollowsUpdate)), version);
}

async function setNewYearGift(state) {
  if (!giftPreview) await updateWhatsNewStore(store => storeAfterGift(store, app.getVersion(), state));
}

async function getCurrentWhatsNew() {
  const payload = await buildWhatsNewPayload({
    current: app.getVersion(),
    currentOnly: true,
  });
  return payload.show ? payload : null;
}

function notifyRenderer(msg) {
  const safe = JSON.stringify(msg);
  for (const candidate of windows) {
    if (!candidate || candidate.isDestroyed()) continue;
    executeInPanes(candidate, `window.__pinToast && window.__pinToast(${safe})`);
  }
}

let manualUpdateCheck = false;

function setupAutoUpdate() {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-available', () => {
    appDownloadStatus = { phase: 'downloading', percent: 0 };
    notifyRenderer({ type: 'update', phase: 'downloading', appDownload: { ...appDownloadStatus } });
  });
  let __updLastPct = -1;
  autoUpdater.on('download-progress', p => {
    const pct = Math.round(p.percent || 0);
    if (pct !== __updLastPct) {
      __updLastPct = pct;
      appDownloadStatus = { phase: 'progress', percent: pct, downloadedBytes: p.transferred || 0, totalBytes: p.total || 0 };
      notifyRenderer({ type: 'update', phase: 'progress', percent: pct,
        appDownload: { ...appDownloadStatus } });
    }
  });
  autoUpdater.on('update-downloaded', () => {
    appDownloadStatus = { phase: 'ready', percent: 100 };
    notifyRenderer({ type: 'update', phase: 'ready', appDownload: { ...appDownloadStatus } });
  });
  autoUpdater.on('update-not-available', () => {
    appDownloadStatus = { phase: 'idle', percent: 0 };
    notifyRenderer({ type: 'update', phase: 'uptodate' });
  });
  autoUpdater.on('error', (err) => {
    appDownloadStatus = { phase: 'error', percent: 0, error: String(err?.message || err) };
    if (manualUpdateCheck) notifyRenderer({ type: 'update', phase: 'error', message: String(err?.message || err) });
  });
}

function setupIpc() {
  const boardSaveSessions = new Map();
  // A token may stop accepting requests before its file operation finishes.
  // Keep the path reserved until commit or rollback has released every handle.
  const boardSaveTargets = new Map();
  const boardOpenSessions = new Map();

  /* An open session expires if the renderer stops reading; every read re-arms
     it, so a slow open of a large board is never cut off mid-way. */
  function armBoardOpenTimer(session) {
    clearTimeout(session.timer);
    session.timer = setTimeout(() => {
      boardOpenSessions.delete(session.token);
      void closeBoardOpenSession(session);
    }, 5 * 60 * 1000);
  }

  async function readBoardOpenSessionImage(session, image) {
    if (session.container) return readContainerImage(session.handle, image, session.storeSize);
    if (session.sidecar) return readSidecarImage(session.handle, image, session.storeSize);
    if (session.handle) return readBoardImageBytesFromHandle(session.handle, image);
    return readBoardImageBytes(session.filePath, image);
  }

  async function closeBoardOpenSession(session) {
    if (!session) return;
    clearTimeout(session.timer);
    session.timer = null;
    try { await session.handle?.close(); } catch { /* already closed */ }
    session.handle = null;
  }

  /* A save that fails or is abandoned must not leave its temp file beside the
     board or keep its file handle open (which locks the file on Windows).
     Removed by mistake in ff90c34; every failure branch then threw
     ReferenceError and hid the real error. */
  async function discardBoardSaveSession(session) {
    if (!session) return;
    const box = session.container;
    session.container = null;
    if (box?.handle) {
      // An abandoned append gives its bytes back; an abandoned rebuild is a
      // temp file nothing references, so it is removed.
      if (session.mode === 'append') {
        try { if (Number.isSafeInteger(session.startSize)) await box.handle.truncate(session.startSize); } catch { /* keep as garbage */ }
      }
      try { await box.handle.close(); } catch { /* already closed */ }
    }
    try { await session.handle?.close(); } catch { /* already closed */ }
    session.handle = null;
    if (session.tempPath) await fs.unlink(session.tempPath).catch(() => {});
  }

  /* What is at a board path: a single-file container (the current format), a
     sidecar index from 2.1.0/2.1.1 (its images live in Name.refboard.images),
     a legacy embedded JSON board, or nothing. Decided from the first bytes. */
  async function boardFileKind(target) {
    let handle;
    try { handle = await fs.open(target, 'r'); } catch (err) { if (err.code === 'ENOENT') return 'missing'; throw err; }
    try {
      const head = Buffer.alloc(32);
      const { bytesRead } = await handle.read(head, 0, head.length, 0);
      if (bytesRead >= 8 && isContainerHead(head)) return 'container';
      if (bytesRead > 0 && head[0] === 0x7b) return (await readSidecarIndex(target).catch(() => null)) ? 'sidecar' : 'legacy';
      return 'legacy';
    } finally {
      await handle.close();
    }
  }
  function boardTargetKey(target) {
    const resolved = path.resolve(target);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  function boardSaveSessionForTarget(target) {
    return boardSaveTargets.get(boardTargetKey(target)) || null;
  }

  function releaseBoardSaveTarget(session) {
    unwatchBoardSaveOwner(session);
    const key = boardTargetKey(session.target);
    if (boardSaveTargets.get(key) === session) boardSaveTargets.delete(key);
  }

  function unwatchBoardSaveOwner(session) {
    if (!session.ownerGone) return;
    session.owner?.removeListener?.('render-process-gone', session.ownerGone);
    session.owner?.removeListener?.('destroyed', session.ownerGone);
    session.ownerGone = null;
    session.owner = null;
  }

  function cleanupBoardSaveSession(session) {
    if (!session.cleanup) {
      unwatchBoardSaveOwner(session);
      boardSaveSessions.delete(session.token);
      session.cleanup = discardBoardSaveSession(session)
        .finally(() => releaseBoardSaveTarget(session));
    }
    return session.cleanup;
  }

  function watchBoardSaveOwner(session, owner) {
    session.owner = owner;
    session.ownerGone = () => {
      // Reloading the renderer loses its token even when WebContents survives.
      // Invalidate it immediately, but never truncate underneath an active write.
      session.abandoned = true;
      boardSaveSessions.delete(session.token);
      if (!session.initializing && !session.appending) {
        void cleanupBoardSaveSession(session).catch(err => {
          console.warn('RefBoard interrupted save cleanup failed:', err?.message || err);
        });
      }
    };
    owner.once?.('render-process-gone', session.ownerGone);
    owner.once?.('destroyed', session.ownerGone);
    if (owner.isDestroyed?.() || owner.isCrashed?.()) session.ownerGone();
  }

  /* Single-file boards (see scripts/board-container.js): the file grows by the
     images it does not already hold plus a fresh index. The threshold for
     copying the live records into a new file to drop dead bytes can be
     lowered for tests, which cannot afford 64 MB of fixture. */
  const compactMinBytes = Number(process.env.REFBOARD_SIDECAR_COMPACT_MIN_BYTES) > 0
    ? Number(process.env.REFBOARD_SIDECAR_COMPACT_MIN_BYTES)
    : undefined;

  async function appendBoardSaveImageParts(session, image, data) {
    if (!session.container) throw new Error('Board save session has no file');
    const id = String(image?.id || '');
    if (!id) throw new Error('Image without an id');
    const entry = await appendContainerImage(session.container, image, data);
    session.appended.set(id, { ...entry, type: image?.type, name: image?.name, w: image?.w, h: image?.h, size: entry.length });
    return entry;
  }

  // Board export as a Viewer (.html) or a PDF: see scripts/board-export-main.js.
  registerBoardExportIpc({
    ipcMain, dialog, app, BrowserWindow, session: electronSession, windowForEvent,
    runtimePath: path.join(__dirname, 'scripts', 'board-viewer-runtime.js'),
    templatePath: path.join(__dirname, 'scripts', 'board-viewer-template.html'),
  });

  ipcMain.handle('choose-folder', async event => {
    const r = await dialog.showOpenDialog(windowForEvent(event), {
      title: 'Choose export folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (r.canceled || !r.filePaths.length) return null;
    return r.filePaths[0];
  });

  ipcMain.handle('get-default-export-dir', async () => {
    return path.join(app.getPath('documents'), 'RefBoard Exports');
  });

  ipcMain.handle('get-process-memory-info', async () => {
    return app.getAppMetrics().map(metric => ({
      pid: metric.pid,
      type: metric.type,
      memory: metric.memory,
    }));
  });

  ipcMain.handle('write-export-files', async (_, { dir, files }) => {
    await fs.mkdir(dir, { recursive: true });
    const used = new Set();
    let count = 0;
    for (const f of files) {
      let name = path.basename(String(f.name || ''));
      if (!name || name === '.' || name === '..') name = 'image';
      const ext = path.extname(name);
      const stem = path.basename(name, ext);
      let final = name;
      let i = 2;
      while (used.has(final.toLowerCase())) {
        final = `${stem}_${i}${ext}`;
        i++;
      }
      used.add(final.toLowerCase());
      const buf = Buffer.from(f.data, 'base64');
      const target = path.resolve(dir, final);
      if (target !== path.resolve(dir) && target.startsWith(path.resolve(dir) + path.sep)) {
        await fs.writeFile(target, buf);
        count++;
      }
    }
    return { count, dir };
  });

  /* ---------- drag out ---------- */

  /* The receiving application reads the dropped path after the drop finishes,
     so the bytes cannot be handed over from memory — they are staged on disk.
     One directory per renderer, rebuilt on every drag, keeps a long session
     from accumulating every image the user has ever dragged out. */
  const dragOutDirs = new Map();

  async function dragOutDirFor(contentsId) {
    let dir = dragOutDirs.get(contentsId);
    if (!dir) {
      dir = path.join(dragOutStagingRoot(), `${process.pid}-${contentsId}`);
      dragOutDirs.set(contentsId, dir);
    }
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    await fs.mkdir(dir, { recursive: true });
    return dir;
  }

  ipcMain.handle('stage-drag-out', async (event, { files } = {}) => {
    const list = Array.isArray(files) ? files.slice(0, DRAG_OUT_MAX_FILES) : [];
    if (!list.length) return { paths: [] };
    const root = path.resolve(await dragOutDirFor(event.sender.id));
    const paths = [];
    for (const f of list) {
      const name = path.basename(String(f?.name || ''));
      if (!name || name === '.' || name === '..') continue;
      const target = path.resolve(root, name);
      // A crafted name must not write outside the staging directory.
      if (!target.startsWith(root + path.sep)) continue;
      // Images come as base64; a sound can be large and comes as its bytes.
      const bytes = f?.data instanceof ArrayBuffer ? Buffer.from(f.data) : Buffer.from(String(f?.data || ''), 'base64');
      await fs.writeFile(target, bytes);
      paths.push(target);
    }
    return { paths };
  });

  ipcMain.handle('start-drag-out', async (event, { paths, icon } = {}) => {
    const dir = dragOutDirs.get(event.sender.id);
    if (!dir) return { started: false };
    const root = path.resolve(dir);
    // Only paths this renderer just staged may be dragged, and only if the
    // write actually landed — startDrag on a missing file drops nothing.
    const files = (Array.isArray(paths) ? paths : [])
      .map(entry => path.resolve(String(entry || '')))
      .filter(entry => entry.startsWith(root + path.sep) && fsSync.existsSync(entry));
    if (!files.length) return { started: false };

    // Windows refuses startDrag without a real icon, so a thumbnail that failed
    // to decode has to fall back to the app icon rather than abort the drag.
    let image = null;
    if (typeof icon === 'string' && icon.startsWith('data:image/')) {
      try { image = nativeImage.createFromDataURL(icon); } catch { image = null; }
    }
    if (!image || image.isEmpty()) image = nativeImage.createFromPath(appIconPath());
    if (image.isEmpty()) return { started: false };

    event.sender.startDrag({ file: files[0], files, icon: image });
    return { started: true, count: files.length };
  });

  /* ---------- copying a file ---------- */

  /* The clipboard holds only a path, and the paste may come much later, so the
     file is staged like a drag's but kept until the next start. A few recent
     ones stay besides: a browser reads a pasted file when it uploads it. */
  const CLIPBOARD_KEEP = 4;
  const clipboardDirs = [];

  ipcMain.handle('clipboard-write-file', async (event, { name, data } = {}) => {
    const file = clipboardFileName(name);
    const bytes = data instanceof ArrayBuffer ? Buffer.from(data) : null;
    if (!file || !bytes?.length || bytes.length > CLIPBOARD_MAX_BYTES) return { copied: false };
    const dir = path.join(clipboardStagingRoot(), `${process.pid}-${crypto.randomUUID()}`);
    const target = path.resolve(dir, file);
    if (!target.startsWith(path.resolve(dir) + path.sep)) return { copied: false };
    let copied = false;
    try {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(target, bytes);
      copied = await writeClipboardFiles([target], windowForEvent(event)?.getNativeWindowHandle() || null);
    } catch (err) {
      console.warn('RefBoard could not stage a file for the clipboard:', err?.message || err);
    }
    if (copied) clipboardDirs.push(dir);
    else await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    while (clipboardDirs.length > CLIPBOARD_KEEP) {
      await fs.rm(clipboardDirs.shift(), { recursive: true, force: true }).catch(() => {});
    }
    return { copied };
  });

  ipcMain.handle('save-board-file', async (event, { defaultName, data, filePath, forceDialog = false }) => {
    let target = forceDialog ? null : filePath;
    if (!target) {
      const r = await dialog.showSaveDialog(windowForEvent(event), {
        title: 'Save RefBoard board',
        defaultPath: filePath || path.join(app.getPath('documents'), defaultName),
        filters: [{ name: 'RefBoard board', extensions: ['refboard'] }],
      });
      if (r.canceled || !r.filePath) return { saved: false };
      target = r.filePath;
    }
    if (boardSaveSessionForTarget(target)) throw new Error('Board save in progress');
    const reservation = { target };
    boardSaveTargets.set(boardTargetKey(target), reservation);
    const tempPath = `${target}.saving-${process.pid}-${crypto.randomUUID()}`;
    let handle = null;
    try {
      handle = await fs.open(tempPath, 'wx');
      await handle.writeFile(data, 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await replaceBoardFile(target, tempPath);
      refreshShellIcons(target);
      return { saved: true, filePath: target };
    } catch (err) {
      await handle?.close().catch(() => {});
      await fs.unlink(tempPath).catch(() => {});
      throw err;
    } finally { releaseBoardSaveTarget(reservation); }
  });

  ipcMain.handle('begin-board-save', async (event, { defaultName, filePath, forceDialog = false, core, preview, imageRefs }) => {
    let target = forceDialog ? null : filePath;
    if (!target) {
      // A modal chooser can outlive a renderer crash and its automatic reload.
      // Do not create a session for the old request after the chooser returns.
      let ownerGone = false;
      const markOwnerGone = () => { ownerGone = true; };
      event.sender.once?.('render-process-gone', markOwnerGone);
      event.sender.once?.('destroyed', markOwnerGone);
      try {
        const r = await dialog.showSaveDialog(windowForEvent(event), {
          title: 'Save RefBoard board',
          defaultPath: filePath || path.join(app.getPath('documents'), defaultName),
          filters: [{ name: 'RefBoard board', extensions: ['refboard'] }],
        });
        if (ownerGone || event.sender.isDestroyed?.() || event.sender.isCrashed?.()) {
          throw new Error('Board save interrupted');
        }
        if (r.canceled || !r.filePath) return { started: false };
        target = r.filePath;
      } finally {
        event.sender.removeListener?.('render-process-gone', markOwnerGone);
        event.sender.removeListener?.('destroyed', markOwnerGone);
      }
    }

    target = path.resolve(target);
    if (boardSaveSessionForTarget(target)) throw new Error('Board save in progress');
    const token = crypto.randomUUID();
    const session = {
      token, target, ownerId: event.sender.id,
      core, preview, imageRefs: Array.isArray(imageRefs) ? imageRefs : [],
      mode: 'fresh', container: null, tempPath: null, startSize: null, sourceStorePath: null,
      existing: new Map(), appended: new Map(),
      initializing: true, abandoned: false,
    };
    boardSaveTargets.set(boardTargetKey(target), session);
    watchBoardSaveOwner(session, event.sender);
    try {
      if (session.abandoned) throw new Error('Board save interrupted');
      const kind = await boardFileKind(target);
      if (kind === 'container') {
        // Save in place: append what the file lacks, then a fresh index.
        session.mode = 'append';
        session.container = await openContainer(target);
        session.startSize = session.container.size;
        for (const image of session.container.index?.images || []) {
          if (image.offset + image.length <= session.startSize) session.existing.set(image.id, image);
        }
      } else {
        // A new file, a legacy embedded board, or a 2.1.0 sidecar pair: build
        // a fresh container beside the target and swap it in at finish. A
        // sidecar pair's images are copied from its store here, so the
        // renderer sends nothing it already saved.
        session.mode = kind === 'sidecar' ? 'convert-sidecar' : 'fresh';
        session.tempPath = `${target}.saving-${process.pid}-${token}`;
        session.container = await openContainer(session.tempPath, { create: true, truncate: true });
        session.startSize = session.container.size;
        if (kind === 'sidecar') {
          const index = await readSidecarIndex(target);
          session.sourceStorePath = sidecarStorePath(target);
          const wanted = new Set(session.imageRefs.map(ref => String(ref?.id || '')));
          const store = await openSidecarStore(session.sourceStorePath);
          try {
            for (const image of index.images) {
              if (!wanted.has(image.id) || image.offset + image.length > store.size) continue;
              const bytes = await readSidecarImage(store.handle, image, store.size);
              const entry = await appendContainerImage(session.container, image, bytes);
              session.existing.set(image.id, { ...image, offset: entry.offset, length: entry.length });
            }
          } finally {
            await store.handle.close();
          }
        }
      }
      if (session.abandoned) throw new Error('Board save interrupted');
      session.initializing = false;
      boardSaveSessions.set(token, session);
      return { started: true, token, filePath: target, stored: [...session.existing.keys()] };
    } catch (err) {
      session.initializing = false;
      await cleanupBoardSaveSession(session);
      throw err;
    }
  });
  ipcMain.handle('append-board-save-image', async (event, { token, image, data }) => {
    const session = boardSaveSessions.get(token);
    if (!session || session.ownerId !== event.sender.id) throw new Error('Unknown board save session');
    if (session.appending) throw new Error('Board save in progress');
    session.appending = true;
    try {
      const entry = await appendBoardSaveImageParts(session, image, data);
      if (session.abandoned) throw new Error('Board save interrupted');
      return { appended: true, entry };
    } finally {
      session.appending = false;
      if (session.abandoned) await cleanupBoardSaveSession(session);
    }
  });

  ipcMain.handle('append-board-save-images', async (event, { token, images }) => {
    const session = boardSaveSessions.get(token);
    if (!session || session.ownerId !== event.sender.id) throw new Error('Unknown board save session');
    if (session.appending) throw new Error('Board save in progress');
    session.appending = true;
    try {
      const list = Array.isArray(images) ? images : [];
      const entries = [];
      for (const entry of list) {
        if (session.abandoned) throw new Error('Board save interrupted');
        entries.push(await appendBoardSaveImageParts(session, entry?.image, entry?.data));
      }
      if (session.abandoned) throw new Error('Board save interrupted');
      return { appended: true, count: list.length, entries };
    } finally {
      session.appending = false;
      if (session.abandoned) await cleanupBoardSaveSession(session);
    }
  });

  ipcMain.handle('finish-board-save', async (event, token) => {
    const session = boardSaveSessions.get(token);
    if (!session || session.ownerId !== event.sender.id) throw new Error('Unknown board save session');
    if (session.appending) throw new Error('Board save in progress');
    boardSaveSessions.delete(token);
    // Once committing starts, finish or roll it back normally even if the
    // renderer disappears; a crash must not race an already written index.
    unwatchBoardSaveOwner(session);
    try {
      let images = session.imageRefs.map(ref => {
        const id = String(ref?.id || '');
        const placed = session.appended.get(id) || session.existing.get(id);
        if (!placed) throw new Error(`Missing image data: ${id}`);
        return {
          id, type: ref.type || placed.type, name: ref.name ?? placed.name ?? '',
          w: ref.w ?? placed.w, h: ref.h ?? placed.h, size: placed.length,
          offset: placed.offset, length: placed.length,
        };
      });
      const box = session.container;
      const appendedBytes = Math.max(0, box.size - session.startSize);
      const written = await writeContainerIndex(box, session.core, session.preview, images);
      await box.handle.close();
      session.container = null;

      let compacted = false;
      let converted = null;
      if (session.mode === 'append') {
        const garbage = containerGarbageBytes(written.size, images, written.indexLength);
        // A document taken off the board leaves the file now, not whenever
        // enough dead bytes have piled up: the file may be sent to someone.
        const droppedDocument = dropsDocument(session.existing.values(), new Set(images.map(image => image.id)));
        if (droppedDocument || shouldCompactContainer(written.size, garbage, compactMinBytes ? { minBytes: compactMinBytes } : {})) {
          // The new file is complete before it replaces the old, so a crash
          // anywhere in here leaves a readable board.
          images = (await rebuildContainer(session.target, {
            sourcePath: session.target, core: session.core, preview: session.preview, images,
          })).images;
          compacted = true;
        }
        // Older releases left .bak behind after conversion or replacement.
        // Retire it only once this save has committed and closed successfully.
        await cleanupBoardBackup(session.target);
        refreshShellIcons(session.target);
        return {
          saved: true, filePath: session.target,
          appended: session.appended.size, appendedBytes,
          reused: images.length - session.appended.size, compacted, garbageBytes: compacted ? 0 : garbage,
        };
      }
      // A conversion or a brand-new file: swap the temp container in. The
      // previous file is protected by .bak during the swap, then cleaned up;
      // a sidecar pair's store is removed, its images now live in the board.
      const tempPath = session.tempPath;
      session.tempPath = null;
      await replaceBoardFile(session.target, tempPath);
      if (session.mode === 'convert-sidecar' && session.sourceStorePath) {
        await fs.unlink(session.sourceStorePath).catch(() => {});
        converted = 'sidecar';
      } else if (session.mode === 'fresh' && session.existing.size === 0 && session.startSize != null) {
        converted = null;
      }
      refreshShellIcons(session.target);
      return {
        saved: true, filePath: session.target,
        appended: session.appended.size, appendedBytes,
        reused: images.length - session.appended.size, compacted, garbageBytes: 0, converted,
      };
    } catch (err) {
      await discardBoardSaveSession(session);
      throw err;
    } finally {
      releaseBoardSaveTarget(session);
    }
  });
  ipcMain.handle('abort-board-save', async (event, token) => {
    const session = boardSaveSessions.get(token);
    if (!session || session.ownerId !== event.sender.id) return { aborted: false };
    if (session.appending) throw new Error('Board save in progress');
    await cleanupBoardSaveSession(session);
    return { aborted: true };
  });

  ipcMain.handle('open-board-dialog', async event => {
    const r = await dialog.showOpenDialog(windowForEvent(event), {
      title: 'Open RefBoard board',
      filters: [{ name: 'RefBoard board', extensions: ['refboard'] }],
      properties: ['openFile'],
    });
    if (r.canceled || !r.filePaths.length) return null;
    const filePath = r.filePaths[0];
    return { filePath };
  });

  ipcMain.handle('read-board-file', async (_, filePath) => {
    const resolved = path.resolve(String(filePath || ''));
    await recoverBoardFileIfMissing(resolved);
    const data = await fs.readFile(resolved, 'utf8');
    return { filePath: resolved, data };
  });

  ipcMain.handle('recover-board-file', async (_, filePath) => {
    return recoverBoardFileIfMissing(filePath);
  });

  ipcMain.handle('begin-board-open', async (event, filePath) => {
    const resolved = path.resolve(String(filePath || ''));
    await recoverBoardFileIfMissing(resolved);
    if ((await boardFileKind(resolved)) === 'container') {
      const box = await openContainer(resolved, { write: false });
      if (!box.index) { await box.handle.close().catch(() => {}); throw new Error('This board file has no readable index'); }
      const { images: entries, format: _format, ...core } = box.index;
      // The preview lives in the head stub; the index repeats it only when it did
      // not fit there. The renderer expects it on the core.
      if (!core.preview) { const stubPreview = await readContainerPreview(resolved).catch(() => null); if (stubPreview) core.preview = stubPreview; }
      const images = entries.map((image, i) => ({ ...image, index: i }));
      const token = crypto.randomUUID();
      const session = {
        token, ownerId: event.sender.id, filePath: resolved, container: true, storeSize: box.size,
        images, handle: box.handle, timer: null,
      };
      armBoardOpenTimer(session);
      boardOpenSessions.set(token, session);
      return { token, core, images: images.map(({ offset, length, ...meta }) => meta) };
    }
    const index = await readSidecarIndex(resolved);
    if (index) {
      const storePath = sidecarStorePath(resolved);
      let store;
      try {
        store = await openSidecarStore(storePath);
      } catch (err) {
        const missing = err?.code === 'ENOENT';
        throw new Error(missing
          ? `The image store for this board is missing: ${path.basename(storePath)} must sit beside the .refboard file`
          : `Could not open the image store for this board: ${err?.message || err}`);
      }
      const { images: entries, format: _format, ...core } = index;
      const images = entries.map((image, i) => ({ ...image, index: i }));
      const token = crypto.randomUUID();
      const session = {
        token, ownerId: event.sender.id, filePath: resolved, sidecar: true, storeSize: store.size,
        images, handle: store.handle, timer: null,
      };
      armBoardOpenTimer(session);
      boardOpenSessions.set(token, session);
      return { token, core, images: images.map(({ offset, length, ...meta }) => meta) };
    }
    const handle = await fs.open(resolved, 'r');
    try {
      const stat = await handle.stat();
      const scanned = await scanBoardHandle(handle, stat.size);
      const token = crypto.randomUUID();
      const session = {
        token, ownerId: event.sender.id, filePath: resolved, images: scanned.images, handle, timer: null,
      };
      armBoardOpenTimer(session);
      boardOpenSessions.set(token, session);
      return { token, core: scanned.core, images: scanned.images.map(({ dataStart, dataLength, ...meta }) => meta) };
    } catch (err) {
      await handle.close().catch(() => {});
      throw err;
    }
  });

  ipcMain.handle('read-board-open-image', async (event, { token, index }) => {
    const session = boardOpenSessions.get(token);
    if (!session || session.ownerId !== event.sender.id) throw new Error('Unknown board open session');
    const image = session.images[index];
    if (!image) throw new Error('Unknown board image');
    armBoardOpenTimer(session);
    return await readBoardOpenSessionImage(session, image);
  });

  ipcMain.handle('read-board-open-images', async (event, { token, indexes }) => {
    const session = boardOpenSessions.get(token);
    if (!session || session.ownerId !== event.sender.id) throw new Error('Unknown board open session');
    const list = Array.isArray(indexes) ? indexes : [];
    armBoardOpenTimer(session);
    return await Promise.all(list.map(async (index) => {
      const image = session.images[index];
      if (!image) throw new Error('Unknown board image');
      return readBoardOpenSessionImage(session, image);
    }));
  });

  ipcMain.handle('finish-board-open', async (event, token) => {
    const session = boardOpenSessions.get(token);
    if (!session || session.ownerId !== event.sender.id) return { finished: false };
    boardOpenSessions.delete(token);
    await closeBoardOpenSession(session);
    return { finished: true };
  });

  ipcMain.handle('get-recent-works', async () => {
    const list = await loadRecentWorks();
    for (const work of list) {
      if (work?.path) await recoverBoardFileIfMissing(work.path).catch(() => {});
    }
    // Sorted on the way out rather than on disk: the file stays a plain history,
    // and every reader gets pins first without having to know to ask.
    return sortRecentWorks(list);
  });

  ipcMain.handle('add-recent-work', async (_, entry) => {
    if (!entry?.path) return loadRecentWorks();
    const filePath = path.resolve(entry.path);
    await ensureThumbDir();
    const id = recentIdForPath(filePath);
    let list = await loadRecentWorks();
    const existing = list.find(w => w.id === id || path.resolve(w.path) === filePath);
    let thumbnail = entry.thumbnail || existing?.thumbnail || null;
    if (entry.thumbnailBase64) {
      thumbnail = `${id}.jpg`;
      try {
        const buf = Buffer.from(entry.thumbnailBase64, 'base64');
        await fs.writeFile(path.join(thumbnailsDir(), thumbnail), buf);
      } catch {
        thumbnail = existing?.thumbnail || null;
      }
    }
    const title = entry.title || path.basename(filePath, path.extname(filePath));
    const now = Date.now();
    let lastEdited = entry.lastEdited;
    if (lastEdited == null) lastEdited = existing?.lastEdited;
    if (lastEdited == null) {
      try {
        const stat = await fs.stat(filePath);
        lastEdited = stat.mtimeMs;
      } catch {
        lastEdited = now;
      }
    }
    list = list.filter(w => w.id !== id && path.resolve(w.path) !== filePath);
    list.unshift({
      id,
      path: filePath,
      title,
      thumbnail,
      itemCount: entry.itemCount || 0,
      lastOpened: now,
      lastEdited,
      // Carried over deliberately: the entry is rebuilt from scratch on every
      // open, so anything not restored here is lost by simply using the board.
      pinned: entry.pinned != null ? !!entry.pinned : !!existing?.pinned,
    });
    const capped = capRecentWorks(list);
    // A thumbnail is shared by id, so only unlink one nothing kept still points at.
    const keptThumbs = new Set(capped.kept.map(w => w.thumbnail).filter(Boolean));
    for (const w of capped.dropped) {
      if (w.thumbnail && !keptThumbs.has(w.thumbnail)) {
        await fs.unlink(path.join(thumbnailsDir(), w.thumbnail)).catch(() => {});
      }
    }
    list = capped.kept;
    await saveRecentWorks(list);
    return list;
  });

  ipcMain.handle('remove-recent-work', async (_, filePath) => {
    if (!filePath) return loadRecentWorks();
    const resolved = path.resolve(filePath);
    const id = recentIdForPath(resolved);
    let list = await loadRecentWorks();
    const removed = list.find(w => w.id === id || path.resolve(w.path) === resolved);
    list = list.filter(w => w.id !== id && path.resolve(w.path) !== resolved);
    if (removed?.thumbnail) {
      await fs.unlink(path.join(thumbnailsDir(), removed.thumbnail)).catch(() => {});
    }
    await saveRecentWorks(list);
    return list;
  });

  ipcMain.handle('set-recent-work-pinned', async (_, { filePath, pinned } = {}) => {
    if (!filePath) return loadRecentWorks();
    const resolved = path.resolve(String(filePath));
    const id = recentIdForPath(resolved);
    const list = await loadRecentWorks();
    const index = list.findIndex(w => w.id === id || path.resolve(w.path) === resolved);
    if (index === -1) return list;
    const want = !!pinned;
    // A backstop, not the message: the landing checks the limit first so it can
    // say why. Refusing here keeps two windows from pinning past it at once.
    if (want && !list[index].pinned && pinsRemaining(list) === 0) return list;
    list[index] = { ...list[index], pinned: want };
    const capped = capRecentWorks(list);
    await saveRecentWorks(capped.kept);
    return capped.kept;
  });

  ipcMain.handle('reveal-board-file', async (_, filePath) => {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath)
        || filePath.includes('\0') || path.extname(filePath).toLowerCase() !== '.refboard') {
      return { ok: false, reason: 'invalid-path' };
    }
    const target = path.normalize(filePath);
    try {
      if (!(await fs.stat(target)).isFile()) return { ok: false, reason: 'missing' };
      shell.showItemInFolder(target);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: ['ENOENT', 'ENOTDIR'].includes(error.code) ? 'missing' : 'unavailable' };
    }
  });

  ipcMain.handle('rename-recent-work', async (_, { filePath, name } = {}) => {
    if (!filePath) return { ok: false, reason: 'invalid-path', message: boardRenameFailureText('invalid-path') };
    const from = path.resolve(String(filePath));
    // Moving a file out from under an in-flight save or streamed open would
    // leave the session writing to (or reading from) a path that no longer
    // names this board.
    if (boardSaveSessionForTarget(from)) return { ok: false, reason: 'busy', message: boardRenameFailureText('busy') };
    for (const session of boardOpenSessions.values()) {
      if (path.resolve(session.filePath) === from) return { ok: false, reason: 'busy', message: boardRenameFailureText('busy') };
    }

    const result = await renameBoardFile(from, name);
    if (!result.ok) {
      return { ...result, message: boardRenameFailureText(result.reason), list: await loadRecentWorks() };
    }

    const oldId = recentIdForPath(result.from);
    const newId = recentIdForPath(result.to);
    let list = await loadRecentWorks();
    const idx = list.findIndex(w => w.id === oldId || path.resolve(w.path) === result.from);
    if (idx !== -1) {
      const entry = list[idx];
      let thumbnail = entry.thumbnail || null;
      if (thumbnail && oldId !== newId) {
        const next = `${newId}${path.extname(thumbnail) || '.jpg'}`;
        try {
          await ensureThumbDir();
          await fs.rename(path.join(thumbnailsDir(), thumbnail), path.join(thumbnailsDir(), next));
          thumbnail = next;
        } catch {
          // A missing cached thumbnail is not worth failing a completed rename
          // over; the card falls back to the preview inside the board file.
          thumbnail = null;
        }
      }
      const updated = { ...entry, id: newId, path: result.to, title: result.name, thumbnail };
      // A stale entry may already point at the new path (a board that used to
      // live there). Drop it so the same file cannot appear twice.
      list = list
        .filter((_w, i) => i !== idx)
        .filter(w => w.id !== newId && path.resolve(w.path) !== result.to);
      list.splice(Math.min(idx, list.length), 0, updated);
      await saveRecentWorks(list);
    }

    if (!result.unchanged) {
      refreshShellIcons(result.from);
      refreshShellIcons(result.to);
    }
    return { ok: true, unchanged: !!result.unchanged, from: result.from, path: result.to, title: result.name, list };
  });

  ipcMain.handle('touch-recent-work-edited', async (_, filePath) => {
    if (!filePath) return loadRecentWorks();
    const resolved = path.resolve(filePath);
    const id = recentIdForPath(resolved);
    const now = Date.now();
    let list = await loadRecentWorks();
    const idx = list.findIndex(w => w.id === id || path.resolve(w.path) === resolved);
    if (idx === -1) {
      let lastEdited = now;
      try {
        const stat = await fs.stat(resolved);
        lastEdited = stat.mtimeMs;
      } catch { /* keep now */ }
      list.unshift({
        id,
        path: resolved,
        title: path.basename(resolved, path.extname(resolved)),
        thumbnail: null,
        itemCount: 0,
        lastOpened: now,
        lastEdited,
      });
    } else {
      list[idx] = { ...list[idx], lastEdited: now };
    }
    list = capRecentWorks(list).kept;
    await saveRecentWorks(list);
    return list;
  });

  ipcMain.handle('get-thumbnail-data', async (_, filename) => {
    if (!filename || /[\\/]/.test(filename)) return null;
    try {
      const buf = await fs.readFile(path.join(thumbnailsDir(), filename));
      return buf.toString('base64');
    } catch {
      return null;
    }
  });

  ipcMain.handle('get-board-preview', async (_, filePath) => {
    if (!filePath) return null;
    try {
      const target = path.resolve(String(filePath));
      if ((await boardFileKind(target)) === 'container') return await readContainerPreview(target);
      return await readBoardPreview(target);
    } catch {
      return null;
    }
  });

  ipcMain.handle('write-board-preview', async (_, { filePath, preview } = {}) => {
    if (!filePath || typeof preview !== 'string' || !preview.length) return { written: false };
    const target = path.resolve(String(filePath));
    if (boardSaveSessionForTarget(target)) throw new Error('Board save in progress');
    const reservation = { target };
    boardSaveTargets.set(boardTargetKey(target), reservation);
    try {
      if ((await boardFileKind(target)) === 'container') {
        // A fresh index at the tail and a new head stub; nothing else moves.
        const box = await openContainer(target);
        try {
          if (!box.index) throw new Error('This board file has no readable index');
          const { images, format: _format, preview: _old, ...core } = box.index;
          await writeContainerIndex(box, core, preview, images);
        } finally {
          await box.handle.close().catch(() => {});
        }
        await cleanupBoardBackup(target);
        refreshShellIcons(target);
        return { written: true, filePath: target };
      }
      const index = await readSidecarIndex(target).catch(() => null);
      if (index) {
        const { images, format: _format, preview: _old, ...core } = index;
        await writeSidecarIndex(target, core, preview, images);
        refreshShellIcons(target);
        return { written: true, filePath: target };
      }
      const result = await rewriteBoardFilePreview(target, preview);
      refreshShellIcons(target);
      return result;
    } finally { releaseBoardSaveTarget(reservation); }
  });

  ipcMain.handle('clipboard-read-image', async () => {
    for (const item of await clipboard.read()) {
      const type = item.types.find(type => type === 'image/png') || item.types.find(type => type.startsWith('image/'));
      if (!type) continue;
      const blob = await item.getType(type);
      const img = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
      if (!img.isEmpty()) return img.toPNG().toString('base64');
    }
    return null;
  });

  // Keep the native format name so notes copied by older RefBoard releases
  // still round-trip through Electron 44's asynchronous clipboard API.
  const NOTE_CLIP_FORMAT = 'electron application/osclipboard;format="application/x-refboard-note+json"';

  ipcMain.handle('clipboard-write-notes', async (_, { payload, plainText } = {}) => {
    try {
      await clipboard.write([new ClipboardItem({
        'text/plain': String(plainText ?? ''),
        [NOTE_CLIP_FORMAT]: new Blob([String(payload ?? '')]),
      })]);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle('clipboard-read-notes', async () => {
    try {
      for (const item of await clipboard.read()) {
        if (!item.types.includes(NOTE_CLIP_FORMAT)) continue;
        return await (await item.getType(NOTE_CLIP_FORMAT)).text();
      }
      return null;
    } catch {
      return null;
    }
  });

  ipcMain.handle('open-external', async (_, url) => {
    const s = String(url ?? '').trim();
    if (!/^https?:\/\//i.test(s)) return { ok: false };
    try {
      await shell.openExternal(s);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle('get-pending-open-path', () => {
    const p = pendingOpenPath || extractArgvBoardPath(process.argv);
    pendingOpenPath = null;
    return p || null;
  });

  ipcMain.handle('open-board-window', async (_, payload = {}) => {
    const filePath = /\.refboard$/i.test(String(payload?.filePath || ''))
      ? path.resolve(String(payload.filePath))
      : null;
    if (boardPaneCount() >= MAX_BOARD_WINDOWS) {
      const owner = focusedWindow();
      if (owner && !owner.isDestroyed()) {
        if (owner.isMinimized()) owner.restore();
        owner.focus();
      }
      return { opened: false, reason: 'window-limit', limit: MAX_BOARD_WINDOWS };
    }
    const boardWindow = await createWindow(filePath);
    return { opened: !!boardWindow, limit: MAX_BOARD_WINDOWS };
  });

  ipcMain.handle('get-board-window-count', () => boardPaneCount());

  ipcMain.handle('split-enter', async (event, payload = {}) => {
    const target = windowForEvent(event);
    if (!target || target.isDestroyed()) return { opened: false };
    if (isSecondarySender(target, event.sender)) return { opened: false, reason: 'nested' };
    return enterSplit(target, payload?.ratio);
  });

  ipcMain.handle('split-exit', async event => {
    const target = windowForEvent(event);
    if (!target || target.isDestroyed()) return { closed: true };
    if (isSecondarySender(target, event.sender)) {
      animateSplitClose(target);
      return { pending: true };
    }
    return requestSplitExit(target);
  });

  ipcMain.on('split-drag-start', (event, payload = {}) => {
    const target = windowForEvent(event);
    if (target && !target.isDestroyed()) startSplitDrag(target, payload.screenX);
  });

  ipcMain.on('split-animation-frame', (event, animationId) => {
    const target = windowForEvent(event);
    const st = paneState(target);
    if (!target || target.isDestroyed() || event.sender !== primaryWebContents(target)
        || !st?.splitAnim || st.splitAnim.id !== animationId) return;
    tickSplitAnim(target);
  });

  ipcMain.on('split-drag-move', (event, payload = {}) => {
    const target = windowForEvent(event);
    if (target && !target.isDestroyed()) applySplitScreenX(target, payload.screenX);
  });

  ipcMain.on('split-drag-end', event => {
    const target = windowForEvent(event);
    if (target && !target.isDestroyed()) stopSplitDrag(target);
  });

  ipcMain.on('app-settings-changed', (event, payload) => {
    for (const win of windows) {
      if (!win || win.isDestroyed()) continue;
      for (const wc of paneWebContentsList(win)) {
        if (wc === event.sender) continue;
        try { wc.send('app-settings-changed', payload); } catch { /* gone */ }
      }
    }
  });

  ipcMain.on('pane-select', event => {
    const target = windowForEvent(event);
    const st = paneState(target);
    if (!st?.secondaryView) return;
    st.activePane = isSecondarySender(target, event.sender) ? 'secondary' : 'primary';
    sendPaneActivity(target);
  });

  ipcMain.on('split-pin-menu-toggle', event => {
    const target = windowForEvent(event);
    const st = paneState(target);
    if (!st?.secondaryView) return;
    sendSplitPinMenu(target, !st.splitPinOpen);
  });

  ipcMain.on('split-pin-menu-close', event => {
    const target = windowForEvent(event);
    const st = paneState(target);
    if (!st?.splitPinOpen) return;
    sendSplitPinMenu(target, false);
  });

  ipcMain.on('board-session', (event, payload = {}) => {
    const target = windowForEvent(event);
    const st = paneState(target);
    if (!st) return;
    const filePath = payload?.path ? String(payload.path) : null;
    if (isSecondarySender(target, event.sender)) {
      st.secondaryPath = filePath;
      st.secondaryBoardReady = !!payload?.ready;
      if (st.secondaryLoading && payload?.startupComplete === true) {
        startSplitAnim(target, 'in');
        try { event.sender.focus(); } catch { /* focus is best-effort */ }
      }
      sendPaneActivity(target);
      return;
    }
    st.primaryPath = filePath;
    sendBlockedBoardPath(target);
  });

  ipcMain.on('close-cancelled', event => {
    const target = windowForEvent(event);
    const st = paneState(target);
    if (st?.pendingClose === 'split-exit' || st?.pendingClose === 'window') st.pendingClose = null;
  });

  ipcMain.on('close-confirmed', event => {
    const target = windowForEvent(event);
    if (!target || target.isDestroyed()) return;
    const st = paneState(target);
    if (st?.pendingClose === 'split-exit' && isSecondarySender(target, event.sender)) {
      animateSplitClose(target);
      return;
    }
    if (st?.pendingClose === 'window' && isSecondarySender(target, event.sender)) {
      const primary = primaryWebContents(target);
      if (primary && !primary.isDestroyed() && !primary.isCrashed()) {
        primary.send('close-request');
        return;
      }
    }
    if (st) st.pendingClose = null;
    closingWindows.add(target);
    destroySecondary(target);
    target.close();
  });

  ipcMain.on('window-minimize', event => {
    const target = windowForEvent(event);
    if (target && !target.isDestroyed()) target.minimize();
  });

  ipcMain.on('window-maximize', event => {
    const target = windowForEvent(event);
    if (!target || target.isDestroyed()) return;
    if (target.isMaximized()) target.unmaximize();
    else target.maximize();
  });

  ipcMain.on('window-close', event => {
    const target = windowForEvent(event);
    if (target && !target.isDestroyed()) requestWindowClose(target);
  });

  ipcMain.handle('window-is-maximized', event => {
    const target = windowForEvent(event);
    return !!(target && !target.isDestroyed() && target.isMaximized());
  });

  ipcMain.handle('pin-get-state', event => pinSnapshot(windowForEvent(event)));
  ipcMain.handle('pin-set-always', event => pinAlways(windowForEvent(event)));
  ipcMain.handle('pin-set-above', (event, payload = {}) => pinAbove(windowForEvent(event), payload.id));
  ipcMain.handle('pin-clear', event => unpinWindow(windowForEvent(event)));
  ipcMain.handle('pin-list-windows', event => listPinWindows(windowForEvent(event)));

  ipcMain.handle('install-update', () => {
    if (!app.isPackaged) return { ok: false };
    // quitAndInstall spawns the installer *before* it quits, so nothing may veto
    // the quit once it starts. Ask every window to close through the normal
    // unsaved-changes handshake first; the install runs when the last one is gone.
    installUpdateWhenAllClosed = true;
    for (const candidate of windows) {
      if (candidate && !candidate.isDestroyed()) requestWindowClose(candidate);
    }
    return { ok: true };
  });

  ipcMain.handle('get-app-icon-data-url', () => appIconDataUrl(32));

  ipcMain.handle('get-app-info', () => ({
    version: app.getVersion(),
    productName: app.getName(),
    isPackaged: app.isPackaged,
  }));

  /* Content-aware fill. The renderer's worker loads the onnxruntime-web files
     and the model straight from disk, so all main hands it is where they are,
     and the one-time model download. */
  ipcMain.handle('inpaint-model-status', async () => {
    const found = await findModel({ userDataDir: app.getPath('userData'), extraCandidates: inpaintDevModelCandidates() });
    return {
      ready: !!found,
      modelUrl: found ? pathToFileURL(found).href : null,
      runtimeUrl: pathToFileURL(inpaintRuntimeDir() + path.sep).href,
      bytes: INPAINT_MODEL.bytes,
      downloading: !!inpaintDownload,
    };
  });

  ipcMain.handle('inpaint-model-download', async event => {
    if (!inpaintDownload) {
      const controller = new AbortController();
      const listeners = new Set();
      let lastSent = 0;
      const promise = downloadModel({
        userDataDir: app.getPath('userData'),
        fetchImpl: (url, init) => net.fetch(url, init),
        signal: controller.signal,
        onProgress: progress => {
          const now = Date.now();
          if (now - lastSent < 100 && progress.received < progress.total) return;
          lastSent = now;
          for (const wc of listeners) {
            if (!wc.isDestroyed()) wc.send('inpaint-model-progress', progress);
          }
        },
      }).finally(() => { inpaintDownload = null; });
      inpaintDownload = { promise, controller, listeners };
    }
    // A second window asking while one download runs joins it.
    inpaintDownload.listeners.add(event.sender);
    try {
      const file = await inpaintDownload.promise;
      return { ok: true, modelUrl: pathToFileURL(file).href };
    } catch (err) {
      return { ok: false, cancelled: err?.name === 'AbortError', error: String(err?.message || err) };
    }
  });

  ipcMain.handle('inpaint-model-cancel', () => {
    inpaintDownload?.controller.abort();
    return { ok: true };
  });

  ipcMain.handle('whats-new-check', () => evaluateWhatsNew());
  ipcMain.handle('whats-new-current', () => getCurrentWhatsNew());

  ipcMain.handle('whats-new-dismiss', async () => {
    await markWhatsNewSeen(app.getVersion());
    return { ok: true };
  });

  ipcMain.handle('new-year-gift-get', () => getNewYearGift());
  ipcMain.handle('new-year-gift-set', (_, { state } = {}) => setNewYearGift(state));

  ipcMain.handle('new-badges-get', () => getNewBadges());
  ipcMain.handle('new-badges-seen', async (_, { id } = {}) => {
    await markNewBadgeSeen(id);
    return { ok: true };
  });

  ipcMain.handle('updater-init', async (_, { checkOnStartup } = {}) => {
    if (!app.isPackaged || !checkOnStartup) return { ok: true, skipped: true };
    try {
      await autoUpdater.checkForUpdates();
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle('check-for-updates', async () => {
    if (!app.isPackaged) return { ok: false, reason: 'dev' };
    manualUpdateCheck = true;
    try {
      await autoUpdater.checkForUpdates();
      return { ok: true };
    } catch {
      return { ok: false, reason: 'error' };
    } finally {
      manualUpdateCheck = false;
    }
  });
}

const DRAG_OUT_MAX_FILES = 200;

/* Staged drag-out files must outlive the drop, so they cannot be deleted when
   the drag ends — a slow copy would read a file that is already gone. They are
   swept at startup instead, which bounds them to a single session's leftovers
   without ever racing a drop in progress. */
function dragOutStagingRoot() {
  return path.join(app.getPath('temp'), 'RefBoard-DragOut');
}

function sweepDragOutStaging() {
  try {
    fsSync.rmSync(dragOutStagingRoot(), { recursive: true, force: true });
  } catch (err) {
    console.warn('RefBoard could not clear drag-out staging:', err?.message || err);
  }
}

function clipboardStagingRoot() {
  return path.join(app.getPath('temp'), 'RefBoard-Clipboard');
}

/* Files copied by earlier runs. Folders are named for the process that made
   them; one that is still running may have its file on the clipboard. */
function sweepClipboardStaging() {
  let names = [];
  try { names = fsSync.readdirSync(clipboardStagingRoot()); } catch { return; }
  for (const name of names) {
    const pid = Number.parseInt(name, 10);
    let running = false;
    if (pid > 0 && pid !== process.pid) {
      try { process.kill(pid, 0); running = true; } catch (err) { running = err?.code === 'EPERM'; }
    }
    if (running) continue;
    try { fsSync.rmSync(path.join(clipboardStagingRoot(), name), { recursive: true, force: true }); } catch { /* next time */ }
  }
}

function appIconPath() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'icon.png');
  return path.join(__dirname, 'build', 'icon.png');
}

function appIconIcoPath() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'icon.ico');
  return path.join(__dirname, 'build', 'icon.ico');
}

function appIconDataUrl(size = 32) {
  const img = nativeImage.createFromPath(appIconPath());
  if (img.isEmpty()) return null;
  return img.resize({ width: size, height: size }).toDataURL();
}

function thumbnailHandlerPaths() {
  const dll = app.isPackaged
    ? path.join(process.resourcesPath, 'RefBoardThumbnailHandler.dll')
    : path.join(__dirname, 'build', 'thumbnail-handler', 'bin', 'RefBoardThumbnailHandler.dll');
  const script = app.isPackaged
    ? path.join(process.resourcesPath, 'scripts', 'register-thumb-handler.ps1')
    : path.join(__dirname, 'scripts', 'register-thumb-handler.ps1');
  return { dll, script };
}

/* Registration is a one-time install step, but it used to spawn PowerShell on
   every launch. Remember what was registered and re-run only when the handler,
   the executable, the icon or the app version actually changes. */
function thumbnailRegistrationStampPath() {
  return path.join(app.getPath('userData'), 'thumb-handler-registration.json');
}

function thumbnailRegistrationStamp(dll, exePath, iconArg) {
  let dllStat = null;
  try { dllStat = fsSync.statSync(dll); } catch { /* checked by the caller */ }
  return JSON.stringify({
    version: app.getVersion(),
    dll,
    dllSize: dllStat?.size ?? 0,
    dllMtimeMs: Math.round(dllStat?.mtimeMs ?? 0),
    exePath,
    iconArg,
  });
}

function registerFileTypeIntegration() {
  if (!isInstalledWindowsBuild({
    platform: process.platform,
    isPackaged: app.isPackaged,
    exePath: process.execPath,
    productName: 'RefBoard',
  })) return;
  const { dll, script } = thumbnailHandlerPaths();
  if (!fsSync.existsSync(dll) || !fsSync.existsSync(script)) return;
  const exePath = process.execPath;
  const iconArg = fsSync.existsSync(appIconIcoPath()) ? appIconIcoPath() : appIconPath();

  const stampPath = thumbnailRegistrationStampPath();
  const stamp = thumbnailRegistrationStamp(dll, exePath, iconArg);
  try {
    if (fsSync.readFileSync(stampPath, 'utf8') === stamp) return;
  } catch { /* never registered, or the stamp is unreadable: register now */ }

  execFile('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
    '-DllPath', dll,
    '-Action', 'install',
    '-AppExePath', exePath,
    '-DefaultIconPath', iconArg,
  ], { windowsHide: true }, (err) => {
    if (err) {
      console.warn('RefBoard file icon registration skipped:', err.message);
      return;
    }
    // Only record success, so a failed run is retried on the next launch.
    try { fsSync.writeFileSync(stampPath, stamp, 'utf8'); }
    catch (writeErr) { console.warn('RefBoard could not record icon registration:', writeErr.message); }
    refreshShellIcons();
  });
}

/* ---------- Snip to board ----------
   Ctrl+Alt+S (or the user's own combination), from any app: freeze every display, drag a box on one of them
   (or click for the whole display) and the crop lands on the RefBoard window
   used last, in its active pane. The crop comes from the frozen capture, so it
   is pixel-exact at the display's real resolution. */
const SNIP_READY_TIMEOUT_MS = 4000;
const SNIP_TEST = process.env.REFBOARD_SNIP_TEST === '1';
let snipSession = null;

/* The shortcut is the user's to change or turn off, in Settings → Shortcuts:
   Windows reports AltGr as Ctrl+Alt, so a global Ctrl+Alt+S also takes
   AltGr+S (ś on a Polish keyboard) from every app while RefBoard runs, and no
   one combination is safe on every layout. main.js owns the setting because
   it registers the shortcut at startup, before any page is ready. */
const snipShortcut = {
  ...normalizeSnipShortcut(null),
  registered: '', // the accelerator actually held right now, if any
  error: null, // { code: 'in-use' | 'invalid', accelerator }
};
// The page recording a new combination. The current one is let go meanwhile,
// so pressing it records it instead of starting a snip. However the recording
// ends (done, cancelled, Settings closed, the page reloading, crashing or
// closing, or the backstop timer) the stored combination is taken back.
let snipRecorder = null;
let snipRecorderRelease = null;
let snipRecordingTimeoutMs = 30000;
// A save still on its way to disk; flushed synchronously on quit.
let snipShortcutPendingSave = null;
let snipSaveDelayMsForTest = 0;

function snipShortcutPath() {
  return path.join(app.getPath('userData'), 'snip-shortcut.json');
}

function loadSnipShortcut() {
  let stored = null;
  try { stored = JSON.parse(fsSync.readFileSync(snipShortcutPath(), 'utf8')); }
  catch { /* missing or corrupt: the defaults */ }
  Object.assign(snipShortcut, normalizeSnipShortcut(stored));
}

async function saveSnipShortcut() {
  const value = { enabled: snipShortcut.enabled, accelerator: snipShortcut.accelerator };
  const pending = { value };
  snipShortcutPendingSave = pending;
  try {
    if (snipSaveDelayMsForTest) await new Promise(resolve => setTimeout(resolve, snipSaveDelayMsForTest));
    if (snipShortcutPendingSave !== pending) return; // a later change, or the quit flush, wrote it
    await writeJsonAtomic(snipShortcutPath(), value);
  } catch (err) {
    console.warn('RefBoard could not save the snip shortcut:', err?.message || err);
  } finally {
    if (snipShortcutPendingSave === pending) snipShortcutPendingSave = null;
  }
}

/* Quitting right after a change can end the process before the async write
   lands; write what is still pending now, synchronously. */
function flushSnipShortcutSave() {
  const pending = snipShortcutPendingSave;
  if (!pending) return;
  snipShortcutPendingSave = null;
  try { writeJsonAtomicSync(snipShortcutPath(), pending.value); }
  catch (err) { console.warn('RefBoard could not save the snip shortcut on quit:', err?.message || err); }
}

function onSnipShortcut() {
  startSnip().catch(err => console.warn('RefBoard snip failed:', err?.message || err));
}

function registerSnipAccelerator(accelerator) {
  try {
    if (!globalShortcut.register(accelerator, onSnipShortcut)) return false;
  } catch (err) {
    console.warn('RefBoard snip shortcut failed:', err?.message || err);
    return false;
  }
  snipShortcut.registered = accelerator;
  return true;
}

function releaseSnipAccelerator() {
  if (!snipShortcut.registered) return;
  try { globalShortcut.unregister(snipShortcut.registered); } catch { /* already gone */ }
  snipShortcut.registered = '';
}

function snipShortcutSnapshot() {
  return {
    enabled: snipShortcut.enabled,
    accelerator: snipShortcut.accelerator,
    registered: !!snipShortcut.registered && snipShortcut.registered === snipShortcut.accelerator,
    error: snipShortcut.error ? { ...snipShortcut.error } : null,
  };
}

function broadcastSnipShortcut() {
  const state = snipShortcutSnapshot();
  for (const win of windows) sendToPanes(win, 'snip-shortcut-changed', state);
  return state;
}

/* Hold the stored combination if it is on and not held yet; the outcome lands
   in snipShortcut.error. Used at startup and when a recording ends. */
function applySnipShortcut() {
  if (!snipShortcut.enabled || snipRecorder) {
    releaseSnipAccelerator();
    return;
  }
  if (snipShortcut.registered === snipShortcut.accelerator) return;
  releaseSnipAccelerator();
  snipShortcut.error = registerSnipAccelerator(snipShortcut.accelerator)
    ? null
    : { code: 'in-use', accelerator: snipShortcut.accelerator };
}

function endSnipRecording(sender) {
  if (!snipRecorder || (sender && snipRecorder !== sender)) return;
  snipRecorderRelease?.();
  snipRecorderRelease = null;
  snipRecorder = null;
  applySnipShortcut();
}

function setSnipRecording(sender, on) {
  if (!on) {
    endSnipRecording(sender);
    return;
  }
  if (snipRecorder === sender) return;
  endSnipRecording(null);
  snipRecorder = sender;
  const end = () => endSnipRecording(sender);
  const timer = setTimeout(end, snipRecordingTimeoutMs);
  sender.once('destroyed', end);
  sender.once('render-process-gone', end);
  sender.once('did-start-loading', end);
  snipRecorderRelease = () => {
    clearTimeout(timer);
    if (sender.isDestroyed()) return;
    sender.removeListener('destroyed', end);
    sender.removeListener('render-process-gone', end);
    sender.removeListener('did-start-loading', end);
  };
  applySnipShortcut();
}

/* The page's request is checked here, never trusted: a bad accelerator is
   refused, and a combination that cannot be held leaves the old one held and
   saved. Turning the shortcut off always works. */
async function setSnipShortcut(sender, request = {}) {
  if (snipRecorder === sender) {
    snipRecorderRelease?.();
    snipRecorderRelease = null;
    snipRecorder = null;
  }
  const enabled = typeof request?.enabled === 'boolean' ? request.enabled : snipShortcut.enabled;
  const accelerator = request?.accelerator == null
    ? snipShortcut.accelerator
    : normalizeAccelerator(request.accelerator);
  if (!accelerator) {
    applySnipShortcut();
    snipShortcut.error = { code: 'invalid', accelerator: String(request.accelerator).slice(0, 40) };
    return broadcastSnipShortcut();
  }
  if (!enabled) {
    releaseSnipAccelerator();
    Object.assign(snipShortcut, { enabled: false, accelerator, error: null });
    broadcastSnipShortcut();
    await saveSnipShortcut();
    return snipShortcutSnapshot();
  }
  if (snipShortcut.registered !== accelerator) {
    releaseSnipAccelerator();
    if (!registerSnipAccelerator(accelerator)) {
      // Put back what was there. While recording that was let go, so this
      // goes by the stored setting rather than by what was held.
      applySnipShortcut();
      snipShortcut.error = { code: 'in-use', accelerator };
      return broadcastSnipShortcut();
    }
  }
  Object.assign(snipShortcut, { enabled: true, accelerator, error: null });
  // Show it now, save after; the reply is read after the save, so a later
  // change made while this one was saving is not undone by a stale answer.
  broadcastSnipShortcut();
  await saveSnipShortcut();
  return snipShortcutSnapshot();
}

function snipShortcutToast() {
  const err = snipShortcut.error;
  if (err?.code !== 'in-use') return '';
  return `${acceleratorLabel(err.accelerator)} is in use by another app, so Snip is off. Change it in Settings → Shortcuts.`;
}


function snipTargetWindow() {
  if (lastBoardWindow && windows.has(lastBoardWindow) && !lastBoardWindow.isDestroyed()) return lastBoardWindow;
  return focusedWindow();
}

function snipTargetWebContents(win) {
  const st = paneState(win);
  const secondary = st?.secondaryView?.webContents;
  if (st?.activePane === 'secondary' && !st.secondaryLoading && secondary && !secondary.isDestroyed()) return secondary;
  return primaryWebContents(win);
}

/* The destination's name for the hint. The renderer may be busy; a hint
   without a name is better than an overlay that waits for one. */
async function snipTargetInfo(wc) {
  if (!wc || wc.isDestroyed()) return null;
  const read = wc.executeJavaScript('window.__snipTargetInfo ? window.__snipTargetInfo() : null').catch(() => null);
  const timeout = new Promise(resolve => setTimeout(() => resolve(null), 300));
  return Promise.race([read, timeout]);
}

function snipPhysicalSize(display) {
  return {
    width: Math.round(display.bounds.width * display.scaleFactor),
    height: Math.round(display.bounds.height * display.scaleFactor),
  };
}

/* desktopCapturer fits each thumbnail inside the size asked for, so one request
   sized for the biggest display upscales a smaller one (a 1920x1080 display
   came back 2560x1440 beside a 3440x1440 one). Ask once per distinct physical
   size and keep each display's own answer. */
async function captureDisplays(displays) {
  const bySize = new Map();
  for (const display of displays) {
    const size = snipPhysicalSize(display);
    const key = `${size.width}x${size.height}`;
    if (!bySize.has(key)) bySize.set(key, { size, displays: [] });
    bySize.get(key).displays.push(display);
  }
  const captures = new Map();
  await Promise.all([...bySize.values()].map(async ({ size, displays: group }) => {
    const t0 = performance.now();
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const ms = performance.now() - t0;
    for (const display of group) {
      let source = sources.find(s => String(s.display_id) === String(display.id));
      if (!source && sources.length === displays.length) source = sources[displays.indexOf(display)];
      const image = source?.thumbnail;
      if (!image || image.isEmpty()) continue;
      captures.set(display.id, { image, imageSize: image.getSize(), requested: size, ms });
    }
  }));
  return captures;
}

function snipOverlayFor(sender) {
  if (!snipSession) return null;
  for (const overlay of snipSession.overlays) {
    if (overlay.win && !overlay.win.isDestroyed() && overlay.win.webContents === sender) return overlay;
  }
  return null;
}

function createSnipOverlay(display) {
  const overlayWin = new BrowserWindow({
    ...display.bounds,
    show: false,
    frame: false,
    backgroundColor: '#000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    thickFrame: false,
    roundedCorners: false,
    enableLargerThanScreen: true,
    alwaysOnTop: true,
    title: 'Snip to RefBoard',
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: false,
      preload: path.join(__dirname, 'scripts', 'snip-preload.js'),
    },
  });
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  overlayWin.setMenu(null);
  overlayWin.webContents.on('will-navigate', e => e.preventDefault());
  overlayWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  overlayWin.loadFile(path.join(__dirname, 'scripts', 'snip-overlay.html'), { query: { display: String(display.id) } }).catch(() => {});
  return overlayWin;
}

/* An overlay losing focus to another app ends the snip: a topmost overlay the
   user can no longer reach with Esc would otherwise sit over the screen. Focus
   moving between two overlays is not that, hence the short wait. */
function watchSnipOverlayBlur(session, win) {
  win.on('blur', () => {
    setTimeout(() => {
      if (snipSession !== session || session.done) return;
      const focused = BrowserWindow.getFocusedWindow();
      if (!session.overlays.some(o => o.win === focused)) endSnip(session, null, 'blur');
    }, 150);
  });
}

function showSnipOverlays(session) {
  if (session.shown || session.done) return;
  session.shown = true;
  clearTimeout(session.readyTimer);
  for (const { win, display } of session.overlays) {
    if (win.isDestroyed()) continue;
    // Again now: a window created on a display with another scale factor can
    // come out the wrong size until it sits on its own display.
    win.setBounds(display.bounds);
    if (display.id === session.cursorDisplayId) {
      win.show();
      win.focus();
    } else {
      win.showInactive();
    }
    win.setAlwaysOnTop(true, 'screen-saver');
  }
  session.stats.visibleMs = performance.now() - session.t0;
  session.resolveShown?.({ ok: true, stats: session.stats });
}

/* Close every overlay, hand the foreground back to the app the user was in,
   and, for a finished snip, deliver the crop to the destination pane. */
function endSnip(session, result, reason = 'cancel') {
  if (!session || session.done) return;
  session.done = true;
  session.stats.endedAt = Date.now();
  session.stats.endReason = result ? 'finish' : reason;
  clearTimeout(session.readyTimer);
  if (session.foregroundId && process.platform === 'win32') {
    // Before the overlays go, while this process still owns the foreground.
    try { zorder.focusWindow(session.foregroundId); } catch { /* best-effort */ }
  }
  for (const overlay of session.overlays) {
    if (overlay.win && !overlay.win.isDestroyed()) overlay.win.destroy();
  }
  if (snipSession === session) snipSession = null;
  if (SNIP_TEST && process.platform === 'win32') {
    session.stats.foregroundBefore = session.foregroundId;
    session.stats.foregroundAfter = zorder.foregroundWindow()?.id || '';
  }
  session.resolveShown?.({ ok: false, reason: 'ended', stats: session.stats });
  if (!result) {
    session.stats.outcome = 'cancelled';
    return;
  }
  const { overlay, crop } = result;
  const t0 = performance.now();
  const png = overlay.capture.image.crop(crop).toPNG();
  session.stats.cropMs = performance.now() - t0;
  session.stats.pngBytes = png.length;
  session.stats.crop = { ...crop, displayId: overlay.display.id };
  session.stats.outcome = 'added';
  session.stats.deliveredAt = Date.now();
  const target = session.target;
  if (!target || target.isDestroyed()) return;
  const wc = snipTargetWebContents(target);
  if (!wc || wc.isDestroyed()) return;
  wc.send('snip-image', { data: png, name: session.name, width: crop.width, height: crop.height });
}

async function startSnip({ title } = {}) {
  if (snipSession) return { ok: false, reason: 'busy' };
  const target = snipTargetWindow();
  if (!target) return { ok: false, reason: 'no-window' };
  const session = {
    t0: performance.now(),
    target,
    overlays: [],
    shown: false,
    done: false,
    stats: { startedAt: Date.now() },
  };
  snipSession = session;
  if (SNIP_TEST) snipTestState.lastSession = session;

  // Read the window in front before the overlay takes the foreground.
  const foreground = process.platform === 'win32' ? zorder.foregroundWindow() : null;
  const ownIds = new Set([...windows].filter(w => w && !w.isDestroyed()).map(nativeHwndId));
  const fromRefBoard = !!(foreground && ownIds.has(foreground.id));
  session.foregroundId = foreground?.id || '';
  session.name = snipFileName(title ?? (fromRefBoard ? '' : foreground?.title || ''));

  const displays = screen.getAllDisplays();
  session.cursorDisplayId = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id;
  // The overlays load while the screens are captured: making a window costs
  // about as much as a capture, and hidden they are not in the picture.
  for (const display of displays) {
    const win = createSnipOverlay(display);
    session.overlays.push({ win, display, capture: null, ready: false, hint: null });
    watchSnipOverlayBlur(session, win);
    win.on('closed', () => {
      if (snipSession === session && !session.done && session.overlays.some(o => o.win === win)) endSnip(session, null, 'closed');
    });
  }
  let finishPrepare;
  session.prepared = new Promise(resolve => { finishPrepare = resolve; });
  const shown = new Promise(resolve => { session.resolveShown = resolve; });
  session.readyTimer = setTimeout(() => endSnip(session, null, 'timeout'), SNIP_READY_TIMEOUT_MS);

  let captures;
  let targetInfo;
  try {
    [captures, targetInfo] = await Promise.all([
      captureDisplays(displays),
      snipTargetInfo(snipTargetWebContents(target)),
    ]);
  } catch (err) {
    console.warn('RefBoard snip capture failed:', err?.message || err);
    captures = new Map();
  }
  session.stats.captureMs = performance.now() - session.t0;
  session.stats.displays = displays.map(d => ({
    id: d.id,
    bounds: { ...d.bounds },
    scaleFactor: d.scaleFactor,
    requested: captures.get(d.id)?.requested || null,
    captured: captures.get(d.id)?.imageSize || null,
    ms: captures.get(d.id)?.ms ?? null,
  }));
  if (SNIP_TEST) snipTestState.captures = captures;
  if (!session.done && !captures.size) {
    endSnip(session, null, 'capture-failed');
    toastPin(target, 'Could not capture the screen');
  }
  if (session.done) {
    finishPrepare();
    return shown;
  }

  // A display that could not be captured gets no overlay.
  for (const overlay of [...session.overlays]) {
    overlay.capture = captures.get(overlay.display.id) || null;
    if (overlay.capture) continue;
    session.overlays.splice(session.overlays.indexOf(overlay), 1);
    overlay.win.destroy();
  }
  const hintTarget = targetInfo?.onLanding ? 'New board' : (targetInfo?.board || '');
  // On the display under the cursor, or the first captured one if that failed.
  const hinted = session.overlays.find(o => o.display.id === session.cursorDisplayId) || session.overlays[0];
  hinted.hint = { target: hintTarget };
  finishPrepare();
  return shown;
}

function setupSnip() {
  ipcMain.handle('snip-overlay-init', async event => {
    const session = snipSession;
    if (!snipOverlayFor(event.sender)) return null;
    await session.prepared;
    const overlay = snipSession === session ? snipOverlayFor(event.sender) : null;
    if (!overlay?.capture) return null;
    const { image, imageSize } = overlay.capture;
    // Raw BGRA: no encode here and no decode there. A PNG of the same frame
    // takes over 100 ms just to encode.
    return {
      frame: { width: imageSize.width, height: imageSize.height, data: image.toBitmap() },
      bounds: { width: overlay.display.bounds.width, height: overlay.display.bounds.height },
      hint: overlay.hint,
    };
  });
  ipcMain.on('snip-overlay-ready', event => {
    const overlay = snipOverlayFor(event.sender);
    if (!overlay) return;
    overlay.ready = true;
    if (snipSession.overlays.every(o => o.ready)) showSnipOverlays(snipSession);
  });
  ipcMain.on('snip-overlay-finish', (event, points = {}) => {
    const overlay = snipOverlayFor(event.sender);
    if (!overlay) return;
    // The crop is worked out here from the points, not taken from the page.
    const crop = snipGeometry.cropForDrag({
      start: points?.start,
      end: points?.end,
      bounds: overlay.display.bounds,
      imageSize: overlay.capture.imageSize,
    });
    endSnip(snipSession, crop ? { overlay, crop } : null);
  });
  ipcMain.on('snip-overlay-cancel', event => {
    if (!snipOverlayFor(event.sender)) return;
    endSnip(snipSession, null);
  });

  ipcMain.handle('snip-shortcut-get', () => snipShortcutSnapshot());
  ipcMain.handle('snip-shortcut-set', (event, request) => setSnipShortcut(event.sender, request));
  ipcMain.on('snip-shortcut-recording', (event, on) => setSnipRecording(event.sender, !!on));

  // Before the first window loads, so its first question gets the real answer.
  loadSnipShortcut();
  applySnipShortcut();
}

/* Test hook, only with REFBOARD_SNIP_TEST=1. A harness cannot press a global
   shortcut, so the smoke reaches this through the main-process inspector. No
   renderer can reach it, and without the variable it does not exist. */
const snipTestState = { captures: null, lastSession: null };
if (SNIP_TEST) {
  globalThis.__refboardSnipTest = {
    start: opts => startSnip(opts),
    get active() { return !!snipSession; },
    get registered() { return snipShortcutSnapshot().registered; },
    shortcut: () => snipShortcutSnapshot(),
    isRegistered: accelerator => globalShortcut.isRegistered(accelerator),
    get recording() { return !!snipRecorder; },
    /* Stretch the shortcut's save so a quit lands while it is in flight, and
       shorten the recording backstop so a smoke can wait it out. */
    set saveDelayMs(ms) { snipSaveDelayMsForTest = Number(ms) || 0; },
    set recordingTimeoutMs(ms) { snipRecordingTimeoutMs = Number(ms) || 30000; },
    quit: () => app.quit(),
    stats: () => snipTestState.lastSession?.stats || null,
    overlays: () => (snipSession?.overlays || []).map(o => ({
      displayId: o.display.id,
      bounds: o.win.isDestroyed() ? null : o.win.getBounds(),
      visible: !o.win.isDestroyed() && o.win.isVisible(),
      hint: !!o.hint,
    })),
    /* RGBA of the frozen capture at physical pixel points, to compare with
       what lands on the board. */
    sample: (displayId, points) => {
      const capture = [...(snipTestState.captures || new Map())]
        .find(([id]) => String(id) === String(displayId))?.[1];
      if (!capture) return null;
      const { width } = capture.imageSize;
      const bitmap = capture.image.toBitmap();
      return points.map(([x, y]) => {
        const i = (y * width + x) * 4;
        return [bitmap[i + 2], bitmap[i + 1], bitmap[i], bitmap[i + 3]];
      });
    },
  };
}

async function createWindow(startupFilePath = null) {
  // Keep the first window on the legacy "main" session slot so existing
  // autosave/restore state continues to load after the multi-window change.
  const windowId = [...windows].some(w => w && !w.isDestroyed()) ? crypto.randomUUID() : 'main';
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: WINDOW_MIN_WIDTH,
    minHeight: WINDOW_MIN_HEIGHT,
    backgroundColor: '#141519',
    title: 'RefBoard',
    icon: appIconPath(),
    frame: false,
    autoHideMenuBar: true,
    webPreferences: boardWebPreferences(windowId),
  });
  windows.add(win);
  if (!lastBoardWindow) lastBoardWindow = win;
  win.on('focus', () => { lastBoardWindow = win; });

  const layout = new View();
  layout.setBackgroundColor('#141519');
  win.setContentView(layout);

  let primaryView;
  try {
    primaryView = new WebContentsView({ webContents: win.webContents });
  } catch {
    primaryView = new WebContentsView({
      webPreferences: boardWebPreferences(windowId),
    });
  }
  primaryView.setBackgroundColor('#141519');
  layout.addChildView(primaryView);

  const st = {
    layout,
    primaryView,
    secondaryView: null,
    secondaryLoading: false,
    primaryWindowId: windowId,
    secondaryWindowId: null,
    splitRatio: SPLIT_RATIO_DEFAULT,
    pendingClose: null,
    dragging: false,
    dragTimer: 0,
    splitAnim: null,
    animTimer: 0,
    paneActivityTimer: null,
  };
  windowPanes.set(win, st);
  registerSender(primaryView.webContents, win);
  layoutViews(win);
  win.on('resize', () => {
    layoutViews(win);
    if (paneState(win)?.secondaryView) sendSplitState(win);
  });

  Menu.setApplicationMenu(null);
  attachWebContentsSafety(win, primaryView.webContents, { windowId, role: 'primary' });
  hookSessionPermissions(primaryView.webContents.session);

  await primaryView.webContents.loadFile('index.html', { query: { wid: windowId } }).catch(err => {
    console.warn('RefBoard window initial load failed:', err?.message || err);
  });

  win.on('closed', () => {
    stopSplitDrag(win, { notify: false });
    stopSplitAnim(win);
    destroySecondary(win);
    unpinWindow(win, { silent: true });
    windows.delete(win);
    if (lastBoardWindow === win) lastBoardWindow = null;
  });

  const sendMaximizeState = () => {
    if (!win.isDestroyed()) {
      sendToPanes(win, 'window-maximize-changed', win.isMaximized());
    }
  };
  win.on('maximize', sendMaximizeState);
  win.on('unmaximize', sendMaximizeState);
  primaryView.webContents.on('did-finish-load', () => {
    sendMaximizeState();
    sendSplitState(win);
    if (startupFilePath && !win.isDestroyed()) {
      primaryView.webContents.send('open-board-path', startupFilePath);
    }
  });

  win.on('close', (e) => {
    if (closingWindows.has(win)) return;
    const primary = primaryWebContents(win);
    if (!primary || primary.isDestroyed() || primary.isCrashed()) return;
    e.preventDefault();
    requestWindowClose(win);
  });

  return win;
}

app.on('second-instance', (_e, argv) => {
  const filePath = extractArgvBoardPath(argv);
  const win = focusedWindow();
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
    if (filePath) sendToPrimary(win, 'open-board-path', filePath);
  } else if (filePath) {
    pendingOpenPath = filePath;
  }
});

app.on('open-file', (e, filePath) => {
  e.preventDefault();
  if (/\.refboard$/i.test(filePath)) {
    const win = focusedWindow();
    if (win && !win.isDestroyed()) sendToPrimary(win, 'open-board-path', filePath);
    else pendingOpenPath = filePath;
  }
});

app.whenReady().then(async () => {
  handleDocScheme(protocol, docReaderDirs());
  const argvPath = extractArgvBoardPath(process.argv);
  if (argvPath) pendingOpenPath = argvPath;
  sweepClipboardStaging();
  sweepDragOutStaging();
  setupIpc();
  setupSnip();
  await createWindow();
  // A taken combination is reported once, when there is a window to say it in.
  const snipToast = snipShortcutToast();
  if (snipToast) for (const win of windows) toastPin(win, snipToast);
  registerFileTypeIntegration();
  setupAutoUpdate();
});
app.on('will-quit', () => {
  flushSnipShortcutSave();
  globalShortcut.unregisterAll();
});
app.on('window-all-closed', () => {
  if (installUpdateWhenAllClosed && app.isPackaged) {
    installUpdateWhenAllClosed = false;
    // Silent with force-run: the assisted installer only relaunches the app on
    // its own when silent, so the default (windowed) install left RefBoard closed.
    try { autoUpdater.quitAndInstall(true, true); return; }
    catch (err) { console.warn('RefBoard update install failed; quitting normally:', err?.message || err); }
  }
  app.quit();
});
