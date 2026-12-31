/**
 * NEW YEAR GIFT, RefBoard 2.6.0 only: "Run to 2027", the game in the box.
 *
 * One button. A picture runs through a storyboard of RefBoard's 2026, a shot a
 * month, and jumps what stands in the way and the gaps between shots. There is
 * no losing: a miss is a retake from the start of that shot. No DOM here, so
 * test-new-year-gift.mjs plays it in Node over a range of press timings.
 */
import {
  DARK_RED, GOLD, GROUND, INK, PANEL_H, PANEL_W, PAPER,
  box, clapper, drawPanel, hero, star, textWidth, write,
} from './new-year-art.mjs';

export const VIEW_W = 320;
export const VIEW_H = 180;

/* Each month, what RefBoard got, and where the obstacles stand in its shot.
   A jump covers 60 to 75 pixels, so they need about that much between them. */
export const MONTHS = [
  { name: 'Jul', caption: 'RefBoard 1.0 opens its doors', obstacles: [130] },
  { name: 'Aug', caption: 'Pin the window, find any board', obstacles: [86, 160] },
  { name: 'Sep', caption: 'Two boards, side by side', obstacles: [84, 158] },
  { name: 'Oct', caption: 'Remove object. Poof!', obstacles: [86, 162] },
  { name: 'Nov', caption: 'Snip, Compare, Export', obstacles: [84, 160] },
  { name: 'Dec', caption: 'PDFs, then storyboards', obstacles: [86, 162] },
  { name: 'Jan', caption: 'Happy New Year!', obstacles: [] },
];
export const GAP = 30;
export const STRIDE = PANEL_W + GAP;
const LAST = MONTHS.length - 1;
const START_X = 16;

const JUMP = 205;
const FALL = 690;
const RISE = 900;      // a tap
const RISE_HELD = 560; // held: higher
const EARLY = 0.13;    // a press this long before landing still jumps

const STARS = MONTHS.flatMap((month, i) => [
  ...month.obstacles.map(x => [i * STRIDE + x, 44]),
  ...(i < LAST ? [[i * STRIDE + PANEL_W + GAP / 2, 40]] : []),
]);

/** The tag a run earns. */
export function tagFor(takes) {
  if (takes <= 1) return 'One-take wonder';
  if (takes <= 3) return 'Second-take pro';
  return 'Director of happy accidents';
}

export function createRun({ onSound = () => {}, onDone = () => {} } = {}) {
  const run = {
    x: START_X, y: 0, speedY: 0, camera: 0, time: 0,
    takes: 1, stars: new Set(), starCount: STARS.length,
    playing: false, started: false, done: false,
  };
  let held = false;
  let wanted = 0;
  let retake = 0;
  let ending = 0;

  function jumpIfWanted() {
    if (wanted <= 0 || retake || ending || run.y !== 0) return;
    wanted = 0;
    run.speedY = JUMP;
    run.y = 0.1;
    onSound('jump');
  }

  function miss() {
    retake = 1;
    run.takes++;
    onSound('miss');
  }

  /** The button going down or up. The first press starts, or carries on. */
  run.press = down => {
    if (!down) { held = false; return; }
    if (!run.playing) { run.playing = true; run.started = true; return; }
    held = true;
    wanted = EARLY;
    jumpIfWanted();
  };

  run.pause = () => { run.playing = false; held = false; wanted = 0; };

  run.step = dt => {
    run.time += dt;
    if (!run.playing || run.done) return;
    if (ending) {
      ending += dt;
      if (ending > 1.9) { run.done = true; onDone(run); }
      return;
    }
    if (retake) {
      retake -= dt * 1.1;
      if (retake <= 0) {
        retake = 0;
        wanted = 0;
        run.x = Math.floor(run.x / STRIDE) * STRIDE + START_X;
        run.y = 0;
        run.speedY = 0;
      }
      return;
    }

    wanted -= dt;
    jumpIfWanted();
    const month = Math.min(LAST, Math.floor(run.x / STRIDE));
    const inPanel = run.x - month * STRIDE;
    const overGround = inPanel <= PANEL_W + 3;
    run.x += (84 + month * 4) * dt;
    if (run.y !== 0 || !overGround) {
      run.speedY -= (run.speedY <= 0 ? FALL : held ? RISE_HELD : RISE) * dt;
      run.y += run.speedY * dt;
      // A foot just under the edge still makes it.
      if (run.y <= 0 && overGround && run.y > -7) { run.y = 0; run.speedY = 0; }
      if (run.y < -46) { miss(); return; }
    }
    if (run.y < 10 && run.y > -7 && MONTHS[month].obstacles.some(x => Math.abs(inPanel - x) < 10)) { miss(); return; }
    STARS.forEach(([x, y], i) => {
      if (run.stars.has(i) || Math.abs(x - run.x) >= 11 || Math.abs(y - run.y - 8) >= 15) return;
      run.stars.add(i);
      onSound('star');
    });
    if (month === LAST && inPanel > PANEL_W / 2 && run.y === 0) { ending = dt; onSound('win'); }
  };

  run.draw = g => {
    box(g, 0, 0, VIEW_W, VIEW_H, PAPER);
    for (let y = 8; y < VIEW_H; y += 12) for (let x = 8; x < VIEW_W; x += 12) box(g, x, y, 1, 1, '#d9d9dd');
    run.camera += (run.x - 86 - run.camera) * (retake ? 1 : 0.25);
    const camera = Math.round(Math.max(-14, Math.min(LAST * STRIDE - 42, run.camera)));
    g.save();
    g.translate(-camera, 26);
    MONTHS.forEach((month, i) => {
      const left = i * STRIDE;
      if (left > camera + VIEW_W + 4 || left + PANEL_W < camera - 4) return;
      g.save();
      g.translate(left, 0);
      drawPanel(g, i, run.time, month.obstacles);
      write(g, month.name, 0, PANEL_H + 15, DARK_RED);
      write(g, month.caption, 24, PANEL_H + 15);
      g.restore();
    });
    STARS.forEach(([x, y], i) => {
      if (!run.stars.has(i)) star(g, x, GROUND - y + Math.round(Math.sin(run.time * 4 + i)));
    });
    const cheering = ending && Math.sin(ending * 12) > 0;
    hero(g, run.x, GROUND - run.y - (cheering ? 3 : 0), {
      step: run.playing && !ending ? run.time * 11 : 0,
      air: run.y !== 0 || !!cheering,
      sad: !!retake,
    });
    g.restore();

    write(g, `Take ${run.takes}`, 12, 15);
    const count = `${run.stars.size} of ${run.starCount}`;
    write(g, count, VIEW_W - 12, 15, INK, { align: 'right' });
    star(g, VIEW_W - 12 - textWidth(count) - 9, 11);
    if (retake) clapper(g, VIEW_W, VIEW_H, run.takes, 1 - retake);
    else if (!run.playing) {
      box(g, 74, 62, 172, 44, INK);
      box(g, 76, 64, 168, 40, PAPER);
      box(g, 76, 64, 168, 2, GOLD);
      write(g, run.started ? 'Paused' : 'Press Space or click to jump', VIEW_W / 2, 82, INK, { align: 'center' });
      write(g, run.started ? 'Space or click to carry on' : 'Hold to jump higher', VIEW_W / 2, 97, DARK_RED, { align: 'center' });
    }
  };

  return run;
}

/* ---------- the tag ---------- */

export const TAG_W = 320;
export const TAG_H = 180;

/** What the tag's one small line says. */
export const tagLine = run => `${run.stars.size} of ${run.starCount} stars, ${run.takes} ${run.takes === 1 ? 'take' : 'takes'}`;

/** The tag as one picture: the title over the six shots of the year.
    `makeCanvas(w, h)` lends a canvas for shrinking a shot smoothly. */
export function drawTag(g, run, makeCanvas) {
  box(g, 0, 0, TAG_W, TAG_H, INK);
  box(g, 3, 3, TAG_W - 6, TAG_H - 6, GOLD);
  box(g, 6, 6, TAG_W - 12, TAG_H - 12, PAPER);
  const title = tagFor(run.takes);
  const k = textWidth(title, 3) <= TAG_W - 40 ? 3 : 2;
  write(g, 'My RefBoard tag for 2026', 20, 23);
  write(g, tagLine(run), TAG_W - 20, 23, INK, { align: 'right' });
  write(g, title, 20, k === 3 ? 53 : 49, DARK_RED, { k });
  const scale = 1 / 3;
  MONTHS.slice(0, LAST).forEach((month, i) => {
    const x = 20 + (i % 3) * 97;
    const y = 61 + Math.floor(i / 3) * 56;
    const shot = makeCanvas((PANEL_W + 4) * 2, (PANEL_H + 4) * 2);
    const s = shot.getContext('2d');
    s.scale(2, 2);
    s.translate(2, 2);
    drawPanel(s, i, 1);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(shot, x, y, (PANEL_W + 4) * scale, (PANEL_H + 4) * scale);
    write(g, month.name, x, y + 52, DARK_RED);
  });
}
