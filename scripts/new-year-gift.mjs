/**
 * NEW YEAR GIFT, RefBoard 2.6.0 only: what the person sees.
 *
 * A gift box blinks in the middle of Home. Opened, it gives a thank-you note,
 * then "Run to 2027" (new-year-run.mjs), then a tag to keep. Put aside, it
 * waits in Home's corner until the next version, which ships without it.
 *
 * index.html loads this only when main.js says there is a gift. Both hosts keep
 * their insides in a shadow root, so no style leaks either way. The big one is
 * a `.modal`, which is how the rest of the app knows a dialog is up.
 */
import { CONFETTI, GOLD, box, drawGift, textWidth, write } from './new-year-art.mjs';
import { TAG_H, TAG_W, VIEW_H, VIEW_W, createRun, drawTag, tagFor, tagLine } from './new-year-run.mjs';

const STEP = 1 / 120;
const FX_PIXEL = 3;       // screen pixels to one of the box's
const FRAME_MAX = 1100;   // the game never gets wider than this
const FRAME_ROOM = 118;   // what stands above and below it

const STYLE = `
*{ box-sizing:border-box; }
:host{ color-scheme:light; }
[hidden]{ display:none !important; }
canvas{ display:block; image-rendering:pixelated; }
button{ font:600 14px/1 inherit; font-family:inherit; color:inherit; cursor:pointer; margin:0; padding:0; border:0; background:none; }
button:focus-visible{ outline:3px solid ${GOLD}; outline-offset:3px; }
.fx{ position:absolute; inset:0; width:100%; height:100%; pointer-events:none; }
.box{ position:absolute; left:50%; top:50%; width:300px; height:330px; transform:translate(-50%,-62%); }
.not-now{
  position:absolute; left:50%; top:calc(50% + 150px); transform:translateX(-50%);
  height:36px; padding:0 16px; color:#fff; background:rgba(20,18,31,.72); border:2px solid rgba(255,255,255,.28);
}
.not-now:hover{ border-color:#fff; }
.sheet{
  position:relative; max-width:calc(100vw - 48px); max-height:calc(100vh - 80px); overflow:auto;
  background:#fbfaf6; color:#14121f; border:4px solid #14121f; outline:4px solid ${GOLD};
  box-shadow:10px 10px 0 4px rgba(0,0,0,.45);
}
.note{ width:470px; padding:26px 28px 28px; font-size:16px; line-height:1.55; }
.note p{ margin:12px 0 0; }
.row{ display:flex; flex-wrap:wrap; align-items:center; gap:12px; margin-top:20px; }
.go,.plain{ min-height:42px; padding:0 20px; border:3px solid #14121f; }
.go{ background:#d8332f; color:#fff; box-shadow:4px 4px 0 #14121f; }
.go:hover{ background:#c22b28; }
.go:active{ transform:translate(3px,3px); box-shadow:1px 1px 0 #14121f; }
.plain:hover{ background:rgba(20,18,31,.08); }
.play{ overflow:hidden; background:#14121f; }
.bar{ display:flex; align-items:center; gap:4px; height:36px; padding:0 2px 0 12px; color:#fff; font-size:13px; font-weight:600; }
.bar span{ flex:1; }
.bar button{ height:32px; padding:0 12px; font-size:13px; color:#d5d3e2; }
.bar button:hover{ color:#fff; background:rgba(255,255,255,.12); }
.bar button:focus-visible{ outline-offset:-3px; }
.screen{ cursor:pointer; touch-action:none; }
.screen:focus{ outline:none; }
.tag{ width:min(720px, calc((100vh - 230px) * 16 / 9)); min-width:400px; padding:0 0 20px; border:0; outline-color:#14121f; }
.tag canvas{ width:100%; image-rendering:auto; }
.tag p{ margin:16px 22px 0; font-size:15px; line-height:1.5; }
.tag .row{ margin:14px 22px 0; }
`;

const CORNER_STYLE = `
:host{ position:fixed; left:22px; bottom:22px; z-index:82; }
/* In a narrow window the Focus layout's dock reaches this corner. */
@media (max-width:900px){ :host{ bottom:84px; } }
:host([hidden]), :host-context(body.board-active){ display:none; }
button{
  display:block; padding:7px; margin:0; cursor:pointer; border-radius:14px;
  border:1px solid var(--line); background:var(--panel); box-shadow:0 10px 30px rgba(0,0,0,.4);
}
button:hover{ border-color:var(--line-strong); }
button:focus-visible{ outline:2px solid var(--acc); outline-offset:3px; }
canvas{ display:block; width:46px; height:46px; }
.waiting canvas{ animation:blink 1.4s steps(2, jump-none) infinite; }
@keyframes blink{ from{ filter:none; } to{ filter:brightness(1.45); } }
@media (prefers-reduced-motion:reduce){ .waiting canvas{ animation:none; } }
`;

const MARKUP = `
<canvas class="fx" aria-hidden="true"></canvas>
<button type="button" class="box" aria-label="Open your New Year gift"></button>
<button type="button" class="not-now">Not now</button>
<section class="sheet note" role="dialog" aria-modal="true" aria-label="Happy New Year" hidden>
  <canvas class="hello" role="img" aria-label="Happy New Year!"></canvas>
  <p>You've been using RefBoard for months now, and that means a lot to me. It's free, and I made it for you. Thank you.</p>
  <p>There's a tiny game in this box. It goes away with the next update, so have a go.</p>
  <p>Sounak</p>
  <div class="row"><button type="button" class="go" data-do="play">Play</button><button type="button" class="plain" data-do="close">Maybe later</button></div>
</section>
<section class="sheet play" role="dialog" aria-modal="true" aria-label="Run to 2027" hidden>
  <div class="bar"><span>Run to 2027</span><button type="button" data-do="sound" aria-pressed="true">Sound on</button><button type="button" data-do="close" aria-label="Close the game">Close</button></div>
  <canvas class="screen" tabindex="0" role="img" aria-label="A picture running through a storyboard of 2026. Press Space or click to jump."></canvas>
</section>
<section class="sheet tag" role="dialog" aria-modal="true" aria-label="Your tag" hidden>
  <canvas class="picture" role="img"></canvas>
  <p>Thank you for being here. Here's to a great 2027.<br>Sounak</p>
  <div class="row"><button type="button" class="go" data-do="copy">Copy picture</button><button type="button" class="plain" data-do="play">Play again</button><button type="button" class="plain" data-do="close">Close</button></div>
</section>`;

/* ---------- sound: short square-wave beeps, made on the spot ---------- */

function createBeeper() {
  let audio = null;
  let on = true;
  const beep = (from, seconds, { to = from, type = 'square', volume = 0.03, after = 0 } = {}) => {
    if (!on) return;
    try {
      audio ||= new AudioContext();
      const start = audio.currentTime + after;
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      tone.type = type;
      tone.frequency.setValueAtTime(from, start);
      tone.frequency.exponentialRampToValueAtTime(to, start + seconds);
      gain.gain.setValueAtTime(volume, start);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + seconds);
      tone.connect(gain).connect(audio.destination);
      tone.start(start);
      tone.stop(start + seconds);
    } catch { /* no sound device: the game plays on in silence */ }
  };
  const tune = notes => notes.forEach((note, i) => beep(note, 0.13, { after: i * 0.1 }));
  const sounds = {
    open: () => tune([392, 523, 659, 784, 1047]),
    jump: () => beep(300, 0.12, { to: 640 }),
    star: () => { beep(880, 0.06); beep(1320, 0.1, { after: 0.06 }); },
    miss: () => beep(220, 0.3, { to: 60, type: 'sawtooth' }),
    win: () => tune([523, 659, 784, 1047]),
  };
  return {
    play: name => sounds[name]?.(),
    toggle: () => (on = !on),
    close: () => { void audio?.close().catch(() => {}); audio = null; },
  };
}

/**
 * Makes the gift, out of sight. `state` is main.js's word on it, `onState` hears
 * each step on, and `onClosed` runs when the person closes it, whatever was up.
 */
export function createNewYearGift({ state, onState, onClosed }) {
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const host = document.createElement('div');
  host.id = 'newYearGift';
  host.className = 'modal';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${STYLE}</style>${MARKUP}`;
  const $ = selector => root.querySelector(selector);
  const fx = $('.fx');
  const screen = $('.screen');
  const beeper = createBeeper();
  const makeCanvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });

  let showing = null;   // 'box', 'note', 'play' or 'tag'; null when out of sight
  let run = null;
  let opening = 0;
  let confetti = [];
  let clock = 0;
  let last = 0;
  let owed = 0;
  let raf = 0;
  let screenScale = 3;

  const setState = next => { state = next; onState(next); syncCorner(); };

  /* ---------- the corner of Home ---------- */

  const corner = document.createElement('div');
  corner.id = 'newYearGiftCorner';
  corner.hidden = true;
  const cornerRoot = corner.attachShadow({ mode: 'open' });
  cornerRoot.innerHTML = `<style>${CORNER_STYLE}</style><button type="button"><canvas width="184" height="184" aria-hidden="true"></canvas></button>`;
  const cornerButton = cornerRoot.querySelector('button');
  {
    const g = cornerRoot.querySelector('canvas').getContext('2d');
    g.scale(2, 2);
    drawGift(g, 46, 80, { lit: true, twinkle: false });
  }
  cornerButton.addEventListener('click', () => (state === 'opened' ? show('play') : open()));

  function syncCorner() {
    corner.hidden = state === 'wrapped' || !!showing;
    const label = state === 'opened' ? 'Play Run to 2027 again' : 'Open your New Year gift';
    cornerButton.title = label;
    cornerButton.setAttribute('aria-label', label);
    cornerButton.classList.toggle('waiting', state === 'tucked');
  }

  /* ---------- moving between its parts ---------- */

  function show(next) {
    const from = showing;
    showing = next;
    host.classList.toggle('show', !!next);
    $('.box').hidden = next !== 'box';
    $('.not-now').hidden = next !== 'box';
    for (const name of ['note', 'play', 'tag']) $(`.${name}`).hidden = next !== name;
    syncCorner();
    if (!next) {
      cancelAnimationFrame(raf);
      raf = 0;
      run = null;
      opening = 0;
      confetti = [];
      beeper.close();
      return;
    }
    if (next === 'play') startRun();
    layout();
    ({ box: $('.box'), note: $('.note .go'), play: screen, tag: $('.tag .go') })[next].focus({ preventScroll: true, focusVisible: false });
    if (!from) { last = performance.now(); raf = requestAnimationFrame(frame); }
  }

  function open() {
    if (opening) return;
    if (showing !== 'box') show('box');
    $('.not-now').hidden = true;
    opening = 0.001;
    beeper.play('open');
    throwConfetti(70);
    setState('opened');
  }

  /** The person is done with it for now. */
  function close() {
    if (!showing) return;
    show(null);
    if (state === 'wrapped') setState('tucked');
    onClosed();
  }

  function startRun() {
    owed = 0;
    run = createRun({ onSound: beeper.play, onDone: finishRun });
  }

  function finishRun() {
    const picture = $('.picture');
    picture.width = TAG_W * 4;
    picture.height = TAG_H * 4;
    const g = picture.getContext('2d');
    g.scale(4, 4);
    drawTag(g, run, makeCanvas);
    picture.setAttribute('aria-label', `My RefBoard tag for 2026: ${tagFor(run.takes)}. ${tagLine(run)}.`);
    $('[data-do="copy"]').textContent = 'Copy picture';
    show('tag');
    throwConfetti(50);
  }

  async function copyTag(button) {
    try {
      const png = new Promise((resolve, reject) => $('.picture').toBlob(blob => (blob ? resolve(blob) : reject(new Error('no picture'))), 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      button.textContent = 'Copied. Paste it anywhere';
    } catch {
      button.textContent = "Couldn't copy it";
    }
  }

  /* ---------- drawing ---------- */

  function throwConfetti(count) {
    if (calm.matches) return;
    const w = innerWidth / FX_PIXEL;
    const h = innerHeight / FX_PIXEL;
    for (let i = 0; i < count; i++) {
      confetti.push({
        x: w / 2, y: h / 2 - 10,
        dx: (Math.random() * 2 - 1) * 150, dy: -60 - Math.random() * 150,
        color: CONFETTI[i % CONFETTI.length],
      });
    }
  }

  function layout() {
    fx.width = Math.ceil(innerWidth / FX_PIXEL);
    fx.height = Math.ceil(innerHeight / FX_PIXEL);
    if (showing !== 'play') return;
    // Whole screen pixels per game pixel keep the art even; a window too small
    // for that gets a soft fit instead of a tiny game.
    const dpr = devicePixelRatio || 1;
    const room = Math.min(FRAME_MAX, innerWidth - 56, (innerHeight - FRAME_ROOM) * VIEW_W / VIEW_H);
    const fit = room * dpr / VIEW_W;
    const across = fit >= 2 ? Math.floor(fit) : fit;
    screenScale = Math.max(1, Math.ceil(across));
    screen.width = VIEW_W * screenScale;
    screen.height = VIEW_H * screenScale;
    screen.style.width = `${VIEW_W * across / dpr}px`;
    screen.style.height = `${VIEW_H * across / dpr}px`;
  }

  function drawFx() {
    const g = fx.getContext('2d');
    g.clearRect(0, 0, fx.width, fx.height);
    if (showing === 'box') {
      const cx = Math.round(fx.width / 2);
      const base = Math.round(fx.height / 2) + 26;
      // One blink a second, and a rattle every few: calm enough to look at.
      const lit = calm.matches || clock % 1 < 0.5;
      const shake = calm.matches || opening || clock % 2.6 > 0.4 ? 0 : Math.round(Math.sin(clock * 48));
      drawGift(g, cx, base, { lit, shake, open: Math.min(1, opening * 2.2) });
      if (!opening) write(g, 'A gift for you', cx, base + 17, lit ? GOLD : '#fff', { align: 'center' });
    }
    for (const bit of confetti) box(g, bit.x, bit.y, 2, 2, bit.color);
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    clock += dt;
    if (opening) {
      opening += dt;
      if (opening > (calm.matches ? 0.3 : 0.95)) { opening = 0; show('note'); }
    }
    for (const bit of confetti) { bit.x += bit.dx * dt; bit.y += bit.dy * dt; bit.dy += 260 * dt; }
    confetti = confetti.filter(bit => bit.y < fx.height);
    drawFx();
    if (showing !== 'play') return;
    owed += dt;
    while (owed >= STEP && showing === 'play') { run.step(STEP); owed -= STEP; }
    if (showing !== 'play') return;
    const g = screen.getContext('2d');
    g.setTransform(screenScale, 0, 0, screenScale, 0, 0);
    run.draw(g);
  }

  /* ---------- pointer and keys ---------- */

  $('.box').addEventListener('click', open);
  $('.not-now').addEventListener('click', close);
  root.addEventListener('click', e => {
    const button = e.target.closest?.('[data-do]');
    const what = button?.dataset.do;
    if (what === 'play') show('play');
    else if (what === 'close') close();
    else if (what === 'copy') void copyTag(button);
    else if (what === 'sound') {
      const on = beeper.toggle();
      button.textContent = on ? 'Sound on' : 'Sound off';
      button.setAttribute('aria-pressed', String(on));
      screen.focus({ preventScroll: true });
    }
  });
  // Beside the box is "Not now" too; the other parts have their own buttons.
  host.addEventListener('click', e => {
    if (showing === 'box' && !opening && e.composedPath()[0] === host) close();
  });
  screen.addEventListener('pointerdown', e => { if (e.button === 0) run?.press(true); });
  addEventListener('pointerup', () => run?.press(false));

  // While the gift is up the app must hear no key at all: Space and the arrows
  // belong to the game, and a stray Ctrl+N should not swap Home for a board.
  // A dialog raised over it (closing with unsaved changes) keeps its own keys.
  const isJump = e => !e.ctrlKey && !e.metaKey && !e.altKey && ['Space', 'ArrowUp', 'KeyW'].includes(e.code);
  const onKey = e => {
    if (!showing || [...document.querySelectorAll('.modal.show')].some(modal => modal !== host)) return;
    e.stopImmediatePropagation();
    const down = e.type === 'keydown';
    if (down && e.key === 'Escape') { e.preventDefault(); if (!opening) close(); return; }
    if (showing !== 'play' || !isJump(e) || e.composedPath()[0] instanceof HTMLButtonElement) return;
    e.preventDefault();
    if (!e.repeat) run?.press(down);
  };
  addEventListener('keydown', onKey, true);
  addEventListener('keyup', onKey, true);
  addEventListener('blur', () => run?.pause());
  addEventListener('resize', () => { if (showing) layout(); });

  {
    const hello = $('.hello');
    const text = 'Happy New Year!';
    hello.width = textWidth(text, 1);
    hello.height = 9;
    hello.style.width = `${hello.width * 4}px`;
    write(hello.getContext('2d'), text, 0, 7, '#14121f');
  }
  document.body.append(host, corner);
  syncCorner();

  return {
    /** Home is in front: put the box in the middle if it still waits there. */
    offer() { if (state === 'wrapped' && !showing) show('box'); },
    /** A board is opening: out of the way, and the box waits for Home again. */
    hide() { if (showing) show(null); },
    get showing() { return showing; },
    get run() { return run; },
  };
}
