/**
 * The audio editor: a panel at the bottom of the board with one big waveform.
 *
 * Dragging across the waveform selects a part and zooms in to it, and only then
 * are Cut, Keep only this and Extract shown. The grey ends trim, the dots on the
 * top edge set how long it fades, the ring on each curve bends it, and the one
 * playhead plays from wherever it is put.
 *
 * It never changes a sound: it works on the record described in
 * scripts/audio-edit.mjs and hands the page a finished WAV. What becomes of that
 * file, and which card or clip it came from, is the page's business.
 */
import {
  audibleAt, bendFrom, bendPoint, clampView, clipName, columnsOf, cutOut, editSecs, editTime, fadeLevel, fadeSpans, isUntouched, isZoomed,
  keepOnly, keptIn, lengthOf, levelCurve, loudnessOf, MIN_SELECTION, newEdit, piecesOf, playPlan, putBack, renderWav, replacedName, saveProblem,
  setBend, setFade, ticksFor, toEdit, toSource, trimTo, viewAround, wholeView,
} from './audio-edit.mjs';
import { mixHex } from './storyboard.mjs';

const RULER = 40, WAVE = 156;          // CSS pixels: the times, and the waveform under them
const GLIDE_MS = 340;
const HISTORY = 100;
const START_LAG = 0.03;                // the audio clock gets this long to be ready
const SOFT = 0.004;

const ICON = {
  play: 'M7 4 20 12 7 20z',
  pause: 'M6 4.5h4.4v15H6zM13.6 4.5H18v15h-4.4z',
  back: 'M8 5 4 9l4 4M4 9h10a5.5 5.5 0 0 1 0 11h-3',
};
const MARKUP = `
  <div class="ae-top">
    <span class="ae-name"></span>
    <div class="ae-mid">
      <span class="ae-hint"></span>
      <span class="ae-len"></span>
      <button type="button" class="ae-b ae-sel" data-do="cut" title="Cut this part out (Delete)">Cut</button>
      <button type="button" class="ae-b ae-sel" data-do="keep">Keep only this</button>
      <button type="button" class="ae-b ae-sel" data-do="extract" title="Make a new audio from this part">Extract</button>
    </div>
    <div class="ae-end">
      <button type="button" class="ae-b" data-do="all" title="Show the whole sound (Esc)">Show all</button>
      <button type="button" class="ae-b ae-i" data-do="undo" aria-label="Undo" title="Undo (Ctrl+Z)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON.back}"/></svg></button>
      <button type="button" class="ae-b ae-i" data-do="close" aria-label="Close the audio editor" title="Close (Esc)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
    </div>
  </div>
  <div class="ae-stage">
    <canvas class="ae-wave" aria-hidden="true"></canvas>
    <div class="ae-gaps"></div>
    <button type="button" class="ae-h ae-grip" data-h="a" role="slider" aria-label="Start"><i></i></button>
    <button type="button" class="ae-h ae-grip" data-h="b" role="slider" aria-label="End"><i></i></button>
    <button type="button" class="ae-h ae-edge" data-h="s0" role="slider" aria-label="Selection start"><i></i></button>
    <button type="button" class="ae-h ae-edge" data-h="s1" role="slider" aria-label="Selection end"><i></i></button>
    <button type="button" class="ae-h ae-ring" data-h="bi" role="slider" aria-label="Fade in curve" title="Drag to bend the fade"><i></i></button>
    <button type="button" class="ae-h ae-ring" data-h="bo" role="slider" aria-label="Fade out curve" title="Drag to bend the fade"><i></i></button>
    <button type="button" class="ae-h ae-dot" data-h="fi" role="slider" aria-label="Fade in" title="Drag for a fade in"><i></i></button>
    <button type="button" class="ae-h ae-dot" data-h="fo" role="slider" aria-label="Fade out" title="Drag for a fade out"><i></i></button>
    <div class="ae-line"></div>
    <button type="button" class="ae-h ae-head" data-h="head" role="slider" aria-label="Playhead"><svg viewBox="0 0 14 17" aria-hidden="true"><path d="M2 0h10a2 2 0 0 1 2 2v7.500L7 17 0 9.500V2a2 2 0 0 1 2-2z"/></svg></button>
    <div class="ae-tip"></div>
  </div>
  <div class="ae-foot">
    <button type="button" class="ae-b ae-play" data-do="play" title="Play from the playhead (Space)"><svg viewBox="0 0 24 24" aria-hidden="true"><path/></svg></button>
    <span class="ae-time"><b></b><span></span></span>
    <div class="ae-map" title="Drag to move along the sound"><canvas aria-hidden="true"></canvas></div>
    <button type="button" class="ae-b" data-do="replace" title="Swap the edited audio into this one">Replace</button>
    <button type="button" class="ae-save" data-do="new">Save as new</button>
  </div>`;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const HINT = 'Drag across the sound to zoom in on a part';

/**
 * `save(how, file)` stores a finished WAV: how is 'new', 'extract' or 'replace',
 * file is { name, buffer }. It answers true when the sound was kept.
 * `names()` lists the sounds already there, `say` shows a notice, `closed` is
 * told when the panel goes.
 */
export function createAudioEditor({ host, before = null, save, names = () => [], say = () => {}, closed = () => {} }) {
  const el = document.createElement('section');
  el.id = 'audioEditor';
  el.tabIndex = -1;
  el.setAttribute('aria-label', 'Audio editor');
  el.hidden = true;
  el.innerHTML = MARKUP;
  host.insertBefore(el, before);
  const $ = q => el.querySelector(q);
  const stage = $('.ae-stage'), wave = $('.ae-wave'), map = $('.ae-map'), mapCanvas = $('.ae-map canvas'), gapsEl = $('.ae-gaps'), tip = $('.ae-tip');
  const handles = Object.fromEntries([...el.querySelectorAll('[data-h]')].map(b => [b.dataset.h, b]));
  const buttons = Object.fromEntries([...el.querySelectorAll('[data-do]')].map(b => [b.dataset.do, b]));

  let s = null;                       // the open sound, see open()
  let colors = null;
  let frame = 0, glide = 0, target = null;
  let run = null;                     // what is playing
  let ctx = null, muted = false;
  let seen = false;                   // the hint has done its job
  const drafts = new Map();           // an edit closed without saving, by target

  /* ---------- geometry ---------- */

  let width = 1000;
  const span = () => s.view[1] - s.view[0];
  const xOf = t => (t - s.view[0]) / span() * width;
  const timeAt = e => {
    const r = stage.getBoundingClientRect();
    return clamp(s.view[0] + span() * clamp((e.clientX - r.left) / r.width, 0, 1), 0, s.secs);
  };
  const shown = x => x >= -1 && x <= width + 1;

  /* ---------- painting ---------- */

  const paintSoon = () => { frame ||= requestAnimationFrame(() => { frame = 0; if (s) paint(); }); };

  function fitCanvas(canvas, w, h) {
    const k = window.devicePixelRatio || 1, cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    const g = canvas.getContext('2d');
    g.setTransform(k, 0, 0, k, 0, 0);
    g.clearRect(0, 0, w, h);
    return g;
  }

  /* One shape for each stretch that is kept or dropped, its height following the fades. */
  function drawWave(g, w, mid, tall, v0, v1, colours) {
    const cols = Math.max(1, Math.floor(w)), heights = columnsOf(s.sound, s.rate, v0, v1, cols);
    const pieces = piecesOf(s.edit), { fi, fo, bi, bo } = s.edit, all = lengthOf(s.edit);
    let n = 0, before = 0, up = [], kind = -1, x0 = 0;
    const flush = end => {
      if (up.length) {
        g.fillStyle = colours[kind];
        g.beginPath();
        g.moveTo(x0, mid);
        for (const [x, h] of up) g.lineTo(x, mid - h);
        g.lineTo(end, mid);
        for (let i = up.length - 1; i >= 0; i--) g.lineTo(up[i][0], mid + up[i][1]);
        g.closePath();
        g.fill();
      }
      up = []; x0 = end;
    };
    for (let i = 0; i < cols; i++) {
      const t = v0 + (v1 - v0) * (i + 0.5) / cols;
      if (t < 0 || t > s.secs) { flush(i); x0 = i + 1; kind = -1; continue; }
      while (n < pieces.length && t > pieces[n][1]) { before += pieces[n][1] - pieces[n][0]; n++; }
      const on = n < pieces.length && t >= pieces[n][0];
      if ((on ? 1 : 0) !== kind) { flush(i); kind = on ? 1 : 0; }
      let level = 0.75;
      if (on) {
        const at = before + t - pieces[n][0];
        level = Math.min(fi ? fadeLevel(at / fi, bi) : 1, fo ? fadeLevel((all - at) / fo, bo) : 1);
      }
      up.push([i + 0.5, Math.max(0.7, heights[i] * tall * level)]);
    }
    flush(cols);
  }

  /* The curve of one fade, stretch by stretch, and the part of the clip it takes away. */
  function drawFade(g, side) {
    const { edit } = s, isIn = side === 'fi', len = edit[side], bend = isIn ? edit.bi : edit.bo, all = lengthOf(edit);
    if (!len) return;
    let off = 0;
    for (const [p, q] of piecesOf(edit)) {
      const lo = Math.max(off, isIn ? 0 : all - len), hi = Math.min(off + q - p, isIn ? len : all);
      if (hi > lo) {
        const line = [];
        for (let i = 0; i <= 64; i++) {
          // Closer together at the silent end, where a strong bend turns fastest.
          const k = (i / 64) ** 1.8, t = isIn ? lo + (hi - lo) * k : hi - (hi - lo) * k;
          line.push([xOf(p + t - off), RULER + WAVE * (1 - fadeLevel((isIn ? t : all - t) / len, bend))]);
        }
        g.beginPath();
        g.moveTo(line[0][0], RULER);
        for (const [x, y] of line) g.lineTo(x, y);
        g.lineTo(line[64][0], RULER);
        g.closePath();
        g.fillStyle = colors.shade;
        g.fill();
        s.curves.push(line);
      }
      off += q - p;
    }
  }

  function paint() {
    width = stage.clientWidth || width;
    const { edit, view: [v0, v1], sel } = s, g = fitCanvas(wave, width, RULER + WAVE);
    g.font = `12px ${colors.font}`;
    g.fillStyle = colors.dim;
    g.textAlign = 'center';
    g.textBaseline = 'top';
    for (const t of ticksFor(s.view, s.secs)) g.fillText(t.label, xOf(t.t), 2);

    g.save();
    g.beginPath();
    g.rect(0, RULER, width, WAVE);
    g.clip();
    g.fillStyle = colors.block;
    for (const [p, q] of piecesOf(edit)) {
      g.beginPath();
      // Held near the edges, so a deep zoom does not ask for a mile-wide shape.
      const x = Math.max(-20, xOf(p)), x2 = Math.min(width + 20, xOf(q));
      if (x2 <= x) continue;
      g.roundRect(x, RULER, x2 - x, WAVE, Math.min(9, (x2 - x) / 2));
      g.fill();
    }
    s.curves = [];
    drawFade(g, 'fi');
    drawFade(g, 'fo');
    drawWave(g, width, RULER + WAVE / 2, WAVE * 0.39, v0, v1, [colors.gone, colors.wave]);
    if (sel) { g.fillStyle = colors.sel; g.fillRect(xOf(sel[0]), RULER, xOf(sel[1]) - xOf(sel[0]), WAVE); }
    g.strokeStyle = colors.line;
    g.lineWidth = 1.6;
    for (const line of s.curves) { g.beginPath(); line.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); }
    g.restore();

    paintHandles();
    paintGaps();
    paintBar();
    paintHead();
  }

  function put(name, x, y, { now, max, text }) {
    const b = handles[name], on = x !== null && shown(x);
    b.hidden = !on;
    if (!on) return;
    b.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px)`;
    b.setAttribute('aria-valuemin', name === 'bi' || name === 'bo' ? '-1' : '0');
    b.setAttribute('aria-valuemax', String(max));
    b.setAttribute('aria-valuenow', now.toFixed(2));
    b.setAttribute('aria-valuetext', text);
  }

  function paintHandles() {
    const { edit, sel, secs } = s, all = lengthOf(edit), px = width / span();
    const place = t => ({ now: t, max: secs, text: editTime(t) });
    put('a', xOf(edit.a), RULER, place(edit.a));
    put('b', xOf(edit.b), RULER, place(edit.b));
    put('s0', sel ? xOf(sel[0]) : null, RULER, place(sel?.[0] || 0));
    put('s1', sel ? xOf(sel[1]) : null, RULER, place(sel?.[1] || 0));
    for (const [fade, bend, isIn] of [['fi', 'bi', true], ['fo', 'bo', false]]) {
      const len = edit[fade], at = k => toSource(edit, isIn ? len * k : all - len * k);
      // With no fade the dot waits just inside the corner, clear of the trim handle.
      put(fade, len ? xOf(at(1)) : xOf(isIn ? edit.a : edit.b) + (isIn ? 13 : -13), RULER, { now: len, max: all, text: editSecs(len) });
      const [along, level] = bendPoint(edit[bend]);
      put(bend, len * px > 44 ? xOf(at(along)) : null, RULER + WAVE * (1 - level), { now: edit[bend], max: 1, text: `${Math.round(edit[bend] * 100)}%` });
    }
    const held = { a: [edit.a, editTime(edit.a)], b: [edit.b, editTime(edit.b)], fi: [toSource(edit, edit.fi), editSecs(edit.fi)], fo: [toSource(edit, all - edit.fo), editSecs(edit.fo)] }[s.held];
    tip.hidden = !held;
    if (held) { tip.textContent = held[1]; tip.style.transform = `translate(${clamp(xOf(held[0]), 24, width - 24).toFixed(1)}px, ${RULER + 15}px) translateX(-50%)`; }
  }

  function paintGaps() {
    const { edit } = s, px = width / span();
    const open = edit.cuts.filter(([x, y]) => y > edit.a && x < edit.b && (y - x) * px > 34 && shown(xOf((x + y) / 2)));
    while (gapsEl.children.length > open.length) gapsEl.lastChild.remove();
    while (gapsEl.children.length < open.length) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ae-back';
      b.title = 'Put this part back';
      b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON.back}"/></svg>`;
      b.addEventListener('pointerdown', e => e.stopPropagation());
      b.addEventListener('click', () => { if (b.cut && !s.busy) change(putBack(s.edit, b.cut)); });
      gapsEl.append(b);
    }
    open.forEach((cut, i) => {
      const b = gapsEl.children[i];
      b.cut = cut;
      b.setAttribute('aria-label', `Put back ${editTime(cut[0])} to ${editTime(cut[1])}`);
      b.style.transform = `translate(${xOf((cut[0] + cut[1]) / 2).toFixed(1)}px, ${RULER + WAVE / 2}px) translate(-50%, -50%)`;
    });
  }

  const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };

  function paintBar() {
    const { edit, sel, busy, secs } = s, zoomed = isZoomed(s.view, secs);
    text($('.ae-name'), s.name);
    text($('.ae-hint'), busy || (sel || seen ? '' : HINT));
    text($('.ae-len'), sel && !busy ? editSecs(sel[1] - sel[0]) : '');
    for (const b of el.querySelectorAll('.ae-sel')) b.hidden = !sel || !!busy;
    buttons.all.hidden = !zoomed;
    buttons.undo.disabled = !s.past.length || !!busy;
    buttons.replace.disabled = !!busy || isUntouched(edit, secs);
    buttons.new.disabled = !!busy;
    buttons.play.disabled = !!busy;
    map.classList.toggle('on', zoomed);
    text($('.ae-time span'), ` / ${editTime(lengthOf(edit))}`);
    if (!zoomed) return;
    const w = map.clientWidth, h = map.clientHeight;
    if (!w) return;
    const g = fitCanvas(mapCanvas, w, h);
    drawWave(g, w, h / 2, h * 0.44, 0, secs, [colors.gone, colors.mapWave]);
    const x = clamp(s.view[0] / secs, 0, 1) * w, x2 = clamp(s.view[1] / secs, 0, 1) * w;
    g.fillStyle = colors.sel;
    g.strokeStyle = colors.mut;
    g.lineWidth = 1.5;
    g.beginPath();
    g.roundRect(x + 0.75, 0.75, Math.max(3, x2 - x - 1.5), h - 1.5, 5);
    g.fill();
    g.stroke();
    g.fillStyle = colors.acc;
    g.fillRect(s.head / secs * w - 1, 0, 2, h);
  }

  /* The only thing that moves while it plays, so the rest is left alone. */
  function paintHead() {
    const x = xOf(s.head), line = $('.ae-line');
    line.hidden = !shown(x);
    line.style.transform = `translateX(${x.toFixed(2)}px)`;
    put('head', x, 0, { now: s.head, max: s.secs, text: editTime(toEdit(s.edit, s.head)) });
    text($('.ae-time b'), editTime(toEdit(s.edit, s.head)));
    const on = !!run;
    buttons.play.setAttribute('aria-label', on ? 'Pause' : 'Play from the playhead');
    const d = on ? ICON.pause : ICON.play, icon = buttons.play.querySelector('path');
    if (icon.getAttribute('d') !== d) icon.setAttribute('d', d);
  }

  /* ---------- the view ---------- */

  function look(view) { s.view = clampView(view, s.secs); paintSoon(); }

  function glideTo(view) {
    cancelAnimationFrame(glide);
    const from = s.view, to = clampView(view, s.secs), t0 = performance.now();
    target = to;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { target = null; look(to); return; }
    const step = now => {
      if (!s) return;
      const k = clamp((now - t0) / GLIDE_MS, 0, 1), e = 1 - (1 - k) ** 3;
      s.view = [from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e];
      paint();
      if (k < 1) glide = requestAnimationFrame(step); else target = null;
    };
    glide = requestAnimationFrame(step);
  }
  const endGlide = () => { cancelAnimationFrame(glide); target = null; };
  const showAll = () => { s.sel = null; glideTo(wholeView(s.secs)); };

  /* ---------- changing the edit ---------- */

  const remember = before => { s.past.push(before); if (s.past.length > HISTORY) s.past.shift(); s.future = []; };
  function settle(edit) { s.edit = edit; s.head = audibleAt(edit, s.head); paintSoon(); }
  function change(edit) {
    pause();
    remember(s.edit);
    settle(edit);
  }
  function step(from, to) {
    if (!from.length) return;
    pause();
    to.push(s.edit);
    s.sel = null;
    settle(from.pop());
  }

  const act = {
    play: () => (run ? pause() : play()),
    all: showAll,
    undo: () => step(s.past, s.future),
    close: () => api.close(),
    cut() {
      const edit = cutOut(s.edit, s.sel);
      if (!edit) { say('That would leave nothing to keep'); return; }
      const from = s.sel[0];
      s.sel = null;
      change(edit);
      s.head = audibleAt(edit, Math.max(edit.a, from - 1.5));
      glideTo(wholeView(s.secs));
    },
    keep() {
      const edit = keepOnly(s.edit, s.sel);
      if (!edit) { say(keptIn(s.edit, s.sel).length ? 'That part is too short to keep' : 'That part is already cut out'); return; }
      s.sel = null;
      change(edit);
      s.head = edit.a;
      glideTo(viewAround([edit.a, edit.b], s.secs));
    },
    extract: () => finish('extract'),
    new: () => finish('new'),
    replace: () => finish('replace'),
  };

  async function finish(how) {
    const mine = s, pieces = how === 'extract' ? keptIn(s.edit, s.sel) : piecesOf(s.edit);
    const secs = pieces.reduce((n, [p, q]) => n + q - p, 0);
    if (secs < MIN_SELECTION / 2) { say('That part is already cut out'); return; }
    const problem = saveProblem(secs, s.rate, s.channels.length);
    if (problem) { say(problem); return; }
    pause();
    s.busy = how === 'extract' ? 'Extracting\u2026' : 'Saving\u2026';
    paintSoon();
    let kept = false;
    try {
      const buffer = await renderWav(s.channels, s.rate, s.edit, { pieces, faded: how !== 'extract', rest: () => new Promise(r => setTimeout(r)) });
      if (s !== mine) return;
      kept = await save(how, { name: how === 'replace' ? replacedName(s.name) : clipName(s.name, names()), buffer });
    } catch (err) {
      console.error('[audio editor] could not save:', err);
      if (s === mine) say('Could not save that audio. Try again.');
    }
    if (s !== mine) return;
    s.busy = '';
    if (!kept || how === 'extract') { paintSoon(); return; }
    api.close({ forget: true });
  }

  /* ---------- playing ---------- */

  function audioContext() {
    ctx ||= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  }

  function pause() {
    if (!run) return;
    const old = run;
    run = null;
    cancelAnimationFrame(old.raf);
    for (const n of old.nodes) { n.onended = null; try { n.stop(); } catch { /* it had not begun */ } n.disconnect(); }
    old.out.disconnect();
    if (s) paintHead();
  }

  /* From the playhead to the end or, inside a selection, to the selection's end.
     Reaching it puts the playhead back where it set off, to hear it again. */
  function play() {
    const { edit, sel } = s;
    let from = toEdit(edit, s.head), to = lengthOf(edit);
    if (sel && s.head >= sel[0] - 0.01 && s.head < sel[1] - 0.03) to = toEdit(edit, sel[1]);
    if (from > to - 0.05) from = sel && toEdit(edit, sel[0]) < to - 0.05 ? toEdit(edit, sel[0]) : 0;
    const plan = playPlan(edit, from, to);
    if (!plan.length) return;
    const ac = audioContext(), out = ac.createGain(), t0 = ac.currentTime + START_LAG, nodes = [];
    out.connect(ac.destination);
    const loud = ac.createGain();
    loud.connect(out);
    out.gain.value = muted ? 0 : 1;
    loud.gain.value = 1;
    for (const [p, q] of fadeSpans(edit, from, to)) {
      // Held a hair short, so that two fades that meet never overlap.
      loud.gain.setValueCurveAtTime(levelCurve(edit, p, q, Math.max(2, Math.min(512, Math.ceil((q - p) * 100)))), t0 + p - from, q - p - 0.001);
    }
    plan.forEach((piece, i) => {
      const node = ac.createBufferSource(), ease = ac.createGain(), at = t0 + piece.when;
      node.buffer = s.buffer;
      node.connect(ease).connect(loud);
      if (i) { ease.gain.setValueAtTime(0, at); ease.gain.linearRampToValueAtTime(1, at + SOFT); }
      if (i < plan.length - 1) { ease.gain.setValueAtTime(1, at + piece.secs - SOFT); ease.gain.linearRampToValueAtTime(0, at + piece.secs); }
      node.start(at, piece.offset, piece.secs);
      nodes.push(node);
    });
    const mine = run = { nodes, out, from, to, back: toSource(edit, from), raf: 0 };
    const over = () => { if (run !== mine) return; pause(); s.head = mine.back; follow(); paint(); };
    // The clock that counts is the last piece's own: a hidden window gets no frames.
    nodes[nodes.length - 1].onended = over;
    const tick = () => {
      if (run !== mine) return;
      const t = from + Math.max(0, ac.currentTime - t0 - (ac.outputLatency || 0));
      if (t < to) { s.head = toSource(edit, t); follow(); paintHead(); if (isZoomed(s.view, s.secs)) paintBar(); }
      mine.raf = requestAnimationFrame(tick);
    };
    mine.raf = requestAnimationFrame(tick);
    paintHead();
  }

  /* Turns the page when the playhead runs out of it. */
  function follow() {
    const [v0, v1] = target || s.view, w = v1 - v0;
    if (s.head >= v0 && s.head <= v1 - w * 0.02) return;
    glideTo([s.head - w * 0.06, s.head + w * 0.94]);
  }

  function seek(t, goOn) {
    pause();
    s.head = audibleAt(s.edit, t);
    paint();
    if (goOn) play();
  }

  /* ---------- the mouse ---------- */

  /* Follows one press until it ends; `moved` stays false for a plain click. */
  function track(e, onMove, onEnd, slack = 3) {
    const at = e.currentTarget, mine = s;
    let moved = false, last = e, done = false;
    at.setPointerCapture(e.pointerId);
    const move = ev => {
      if (ev.pointerId !== e.pointerId || s !== mine) return;
      if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < slack) return;
      moved = true;
      last = ev;
      onMove(ev);
    };
    const end = ev => {
      if (done || ev.pointerId !== e.pointerId) return;
      done = true;
      at.removeEventListener('pointermove', move);
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) at.removeEventListener(type, end);
      if (s !== mine) return;
      onEnd(moved, last);
      el.focus({ preventScroll: true });
    };
    at.addEventListener('pointermove', move);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) at.addEventListener(type, end);
  }
  const canPress = e => e.button === 0 && s && !s.loading && !s.busy;

  stage.addEventListener('pointerdown', e => {
    if (!canPress(e)) return;
    endGlide();
    const wasPlaying = !!run, from = timeAt(e);
    if (e.clientY - stage.getBoundingClientRect().top < RULER - 4) { scrub(e, wasPlaying); return; }
    let sel = null;
    track(e, ev => {
      pause();
      const t = timeAt(ev);
      s.sel = sel = [Math.min(from, t), Math.max(from, t)];
      paintSoon();
    }, moved => {
      if (!moved || sel[1] - sel[0] < MIN_SELECTION) { s.sel = null; seek(from, wasPlaying); return; }
      seen = true;
      s.head = audibleAt(s.edit, sel[0]);
      glideTo(viewAround(sel, s.secs));
    }, 5);
  });

  function scrub(e, goOn) {
    pause();
    const go = ev => { s.head = audibleAt(s.edit, timeAt(ev)); paintSoon(); };
    go(e);
    track(e, go, () => seek(s.head, goOn), 0);
  }

  /* Each handle: where it is, and what moving it to a time does. */
  const HANDLES = {
    a: { at: () => s.edit.a, set: t => trimTo(s.edit, 'a', t, s.secs) },
    b: { at: () => s.edit.b, set: t => trimTo(s.edit, 'b', t, s.secs) },
    fi: { at: () => toSource(s.edit, s.edit.fi), set: t => setFade(s.edit, 'fi', toEdit(s.edit, t)) },
    fo: { at: () => toSource(s.edit, lengthOf(s.edit) - s.edit.fo), set: t => setFade(s.edit, 'fo', lengthOf(s.edit) - toEdit(s.edit, t)) },
    bi: { bends: true, set: (u, level) => setBend(s.edit, 'bi', bendFrom(u / s.edit.fi, level)) },
    bo: { bends: true, set: (u, level) => setBend(s.edit, 'bo', bendFrom((lengthOf(s.edit) - u) / s.edit.fo, level)) },
  };
  for (const [name, h] of Object.entries(HANDLES)) {
    handles[name].addEventListener('pointerdown', e => {
      e.stopPropagation();
      if (!canPress(e)) return;
      endGlide();
      pause();
      const before = s.edit, off = h.bends ? 0 : h.at() - timeAt(e);
      track(e, ev => {
        s.held = name;
        const r = stage.getBoundingClientRect();
        settle(h.bends ? h.set(toEdit(s.edit, timeAt(ev)), 1 - (ev.clientY - r.top - RULER) / WAVE) : h.set(timeAt(ev) + off));
      }, () => { s.held = ''; if (s.edit !== before) remember(before); paintSoon(); });
    });
    handles[name].addEventListener('keydown', e => {
      const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
      if (!by || s.busy) return;
      e.preventDefault();
      e.stopPropagation();
      const far = by * (e.shiftKey ? 1 : 0.1);
      change(h.bends ? setBend(s.edit, name, s.edit[name] + far / 2) : h.set(h.at() + far));
    });
  }
  for (const [name, i] of [['s0', 0], ['s1', 1]]) {
    const move = t => { s.sel = i ? [s.sel[0], clamp(t, s.sel[0] + MIN_SELECTION, s.secs)] : [clamp(t, 0, s.sel[1] - MIN_SELECTION), s.sel[1]]; s.head = audibleAt(s.edit, s.sel[0]); paintSoon(); };
    handles[name].addEventListener('pointerdown', e => {
      e.stopPropagation();
      if (!canPress(e)) return;
      endGlide();
      pause();
      const off = s.sel[i] - timeAt(e);
      track(e, ev => move(timeAt(ev) + off), () => {});
    });
    handles[name].addEventListener('keydown', e => {
      const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!by || s.busy) return;
      e.preventDefault();
      e.stopPropagation();
      pause();
      move(s.sel[i] + by * (e.shiftKey ? 0.1 : 0.01));
    });
  }
  handles.head.addEventListener('pointerdown', e => { e.stopPropagation(); if (canPress(e)) { endGlide(); scrub(e, !!run); } });

  map.addEventListener('pointerdown', e => {
    if (!canPress(e) || !isZoomed(s.view, s.secs)) return;
    endGlide();
    const go = ev => { const r = map.getBoundingClientRect(), t = (ev.clientX - r.left) / r.width * s.secs, half = span() / 2; look([t - half, t + half]); };
    go(e);
    track(e, go, () => {}, 0);
  });

  /* The wheel zooms around the pointer; sideways, or with Shift, it moves along. */
  el.addEventListener('wheel', e => {
    e.preventDefault();
    e.stopPropagation();
    if (!s || s.loading || !e.target.closest('.ae-stage, .ae-map')) return;
    endGlide();
    const [v0, v1] = s.view, w = v1 - v0;
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) { const by = w * (e.deltaX || e.deltaY) / 1000; look([v0 + by, v1 + by]); return; }
    const at = e.target.closest('.ae-stage') ? clamp(timeAt(e), v0, v1) : (v0 + v1) / 2, k = Math.exp(clamp(e.deltaY, -400, 400) * 0.0016);
    look([at - (at - v0) * k, at + (v1 - at) * k]);
  }, { passive: false });

  /* ---------- buttons and keys ---------- */

  el.addEventListener('click', e => {
    const b = e.target.closest('[data-do]');
    if (b && s && !(s.loading && b.dataset.do !== 'close')) act[b.dataset.do]();
    // After a mouse click the keys belong to the panel again, not to that button.
    if (e.detail && s) el.focus({ preventScroll: true });
  });

  el.addEventListener('keydown', e => {
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    const mine = () => { e.preventDefault(); e.stopPropagation(); };
    if (!s) return;
    if (k === 'escape') { mine(); if (!s.loading && (s.sel || isZoomed(s.view, s.secs))) showAll(); else api.close(); return; }
    // The board's own keys (Delete, Space, D for Draw...) must not hear these.
    if (!mod) e.stopPropagation();
    if (s.loading || s.busy) { if (mod && ['z', 'y', 'x'].includes(k)) mine(); return; }
    if (mod && k === 'z') { mine(); if (e.shiftKey) step(s.future, s.past); else act.undo(); }
    else if (mod && k === 'y') { mine(); step(s.future, s.past); }
    else if (mod && k === 'x') { mine(); if (s.sel) act.cut(); }
    else if (mod) return;
    else if ((k === 'delete' || k === 'backspace') && s.sel) { mine(); act.cut(); }
    else if (k === ' ' && !e.target.closest('[data-do], .ae-back')) { mine(); if (!e.repeat) act.play(); }
    else if (k === 'home' || k === 'end') { mine(); seek(k === 'home' ? s.edit.a : s.edit.b, false); follow(); }
    else if (k === 'arrowleft' || k === 'arrowright') {
      mine();
      const by = (k === 'arrowright' ? 1 : -1) * (e.shiftKey ? 1 : 0.1);
      seek(toSource(s.edit, Math.max(0, toEdit(s.edit, s.head) + by)), !!run);
      follow();
    }
  });
  // A button that has the focus is pressed on keyup, which Space also is for the board.
  el.addEventListener('keyup', e => { if (e.key === ' ') e.stopPropagation(); });

  new ResizeObserver(() => { if (s && !s.loading) paintSoon(); }).observe(stage);

  /* ---------- for the page ---------- */

  const api = {
    el,
    get key() { return s?.key ?? null; },
    /** Shows the panel for a sound that is still being read. */
    begin({ key, name }) {
      api.close();
      s = { key, name, loading: true };
      el.hidden = false;
      el.classList.add('loading');
      text($('.ae-name'), name);
      text($('.ae-hint'), 'Opening\u2026');
      el.focus({ preventScroll: true });
    },
    /** Gives the panel the sound that begin() announced. */
    ready({ key, buffer }) {
      if (s?.key !== key || !s.loading) return;
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)), secs = buffer.duration;
      const draft = drafts.get(key);
      const edit = draft?.edit || newEdit(secs);
      s = {
        key, name: s.name, buffer, channels, secs, rate: buffer.sampleRate, sound: loudnessOf(channels),
        edit, past: draft?.past || [], future: draft?.future || [], sel: null, head: edit.a, view: wholeView(secs), held: '', busy: '', curves: [],
      };
      el.classList.remove('loading');
      paint();
    },
    /** An edit that was not saved waits for the sound to be opened again. */
    close({ forget = false } = {}) {
      if (!s) return;
      const old = s;
      endGlide();
      pause();
      cancelAnimationFrame(frame);
      frame = 0;
      if (!old.loading) {
        if (!forget && old.past.length) drafts.set(old.key, { edit: old.edit, past: old.past, future: old.future });
        else drafts.delete(old.key);
      }
      const hadFocus = el.contains(document.activeElement);
      s = null;
      el.hidden = true;
      // A context holds on to an audio device; the next sound makes its own.
      if (ctx) { void ctx.close().catch(() => {}); ctx = null; }
      if (hadFocus) document.activeElement?.blur();
      closed(old.key);
    },
    forgetAll() { drafts.clear(); },
    pause,
    theme({ surface, acc, txt, mut, dim, font }) {
      const faint = `${txt}22`;
      // A theme whose accent is as good as white would hide the curves on the waveform.
      const plain = [1, 3, 5].every(i => Math.abs(parseInt(acc.slice(i, i + 2), 16) - parseInt(txt.slice(i, i + 2), 16)) < 40);
      colors = {
        acc, mut, font, line: txt, sel: faint, dim: dim || mut,
        block: mixHex(surface, acc, 0.2), wave: plain ? mixHex(surface, txt, 0.5) : mixHex(acc, txt, 0.22), gone: mixHex(surface, txt, 0.17), mapWave: mixHex(surface, acc, 0.5), shade: `${surface}d1`,
      };
      if (s && !s.loading) paintSoon();
    },
    set mutedForTest(v) { muted = !!v; },
    stateForTest: () => s && {
      key: s.key, name: s.name, loading: !!s.loading, ...(s.loading ? {} : {
        edit: structuredClone(s.edit), sel: s.sel && [...s.sel], head: s.head, view: [...s.view], secs: s.secs, rate: s.rate, channels: s.channels.length,
        length: lengthOf(s.edit), playing: !!run, busy: s.busy, past: s.past.length, future: s.future.length, gliding: !!target,
      }),
    },
  };
  return api;
}
