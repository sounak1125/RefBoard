/**
 * NEW YEAR GIFT, RefBoard 2.6.0 only: everything it draws.
 *
 * Pixel art made of filled rectangles, so there is no picture or font file to
 * ship. Every function takes a 2D context and draws in whole "pixels"; the
 * caller sets the scale. See test-new-year-gift.mjs for how it is removed.
 */

export const INK = '#14121f';
export const PAPER = '#fbfaf6';
export const RED = '#e8403c';
export const DARK_RED = '#a82632';
export const GOLD = '#ffc83d';
const DARK_GOLD = '#d58c1c';
const BLUE = '#6eabff';
const GREEN = '#43c584';
const PINK = '#ff8fb1';
export const CONFETTI = [RED, GOLD, GREEN, BLUE, '#ffffff', PINK];

export function box(g, x, y, w, h, color) {
  g.fillStyle = color;
  g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

/* ---------- letters ---------- */

/* Rows top to bottom, 7 above the baseline and 2 below it for tails. */
const GLYPHS = {
  A: ' ### |#   #|#   #|#####|#   #|#   #|#   #',
  B: '#### |#   #|#   #|#### |#   #|#   #|#### ',
  C: ' ####|#    |#    |#    |#    |#    | ####',
  D: '#### |#   #|#   #|#   #|#   #|#   #|#### ',
  E: '#### |#    |#    |###  |#    |#    |#### ',
  F: '####|#   |#   |### |#   |#   |#   ',
  G: ' ####|#    |#    |#  ##|#   #|#   #| ####',
  H: '#   #|#   #|#   #|#####|#   #|#   #|#   #',
  I: '###| # | # | # | # | # |###',
  J: '  ##|   #|   #|   #|   #|#  #| ## ',
  K: '#   #|#  # |# #  |##   |# #  |#  # |#   #',
  L: '#   |#   |#   |#   |#   |#   |####',
  M: '#   #|## ##|# # #|# # #|#   #|#   #|#   #',
  N: '#   #|##  #|# # #|#  ##|#   #|#   #|#   #',
  O: ' ### |#   #|#   #|#   #|#   #|#   #| ### ',
  P: '#### |#   #|#   #|#### |#    |#    |#    ',
  Q: ' ### |#   #|#   #|#   #|# # #|#  # | ## #',
  R: '#### |#   #|#   #|#### |# #  |#  # |#   #',
  S: ' ####|#    |#    | ### |    #|    #|#### ',
  T: '#####|  #  |  #  |  #  |  #  |  #  |  #  ',
  U: '#   #|#   #|#   #|#   #|#   #|#   #| ### ',
  V: '#   #|#   #|#   #|#   #|#   #| # # |  #  ',
  W: '#   #|#   #|#   #|# # #|# # #|## ##|#   #',
  X: '#   #|#   #| # # |  #  | # # |#   #|#   #',
  Y: '#   #|#   #| # # |  #  |  #  |  #  |  #  ',
  Z: '#####|    #|   # |  #  | #   |#    |#####',
  a: '    |    |### |   #| ###|#  #| ###',
  b: '#   |#   |### |#  #|#  #|#  #|### ',
  c: '    |    | ###|#   |#   |#   | ###',
  d: '   #|   #| ###|#  #|#  #|#  #| ###',
  e: '    |    | ## |#  #|####|#   | ###',
  f: ' ##|#  |###|#  |#  |#  |#  ',
  g: '    |    | ###|#  #|#  #|#  #| ###|   #| ## ',
  h: '#   |#   |### |#  #|#  #|#  #|#  #',
  i: '#| |#|#|#|#|#',
  j: '  #|   |  #|  #|  #|  #|  #|  #|## ',
  k: '#   |#   |#  #|# # |##  |# # |#  #',
  l: '# |# |# |# |# |# |##',
  m: '     |     |#### |# # #|# # #|# # #|# # #',
  n: '    |    |### |#  #|#  #|#  #|#  #',
  o: '    |    | ## |#  #|#  #|#  #| ## ',
  p: '    |    |### |#  #|#  #|#  #|### |#   |#   ',
  q: '    |    | ###|#  #|#  #|#  #| ###|   #|   #',
  r: '   |   |# #|## |#  |#  |#  ',
  s: '    |    | ###|#   | ## |   #|### ',
  t: ' # | # |###| # | # | # | ##',
  u: '    |    |#  #|#  #|#  #|#  #| ###',
  v: '     |     |#   #|#   #|#   #| # # |  #  ',
  w: '     |     |#   #|#   #|# # #|# # #| # # ',
  x: '    |    |#  #|#  #| ## |#  #|#  #',
  y: '    |    |#  #|#  #|#  #|#  #| ###|   #| ## ',
  z: '    |    |####|  # | #  |#   |####',
  0: ' ## |#  #|#  #|#  #|#  #|#  #| ## ',
  1: ' # |## | # | # | # | # |###',
  2: ' ## |#  #|   #|  # | #  |#   |####',
  3: '### |   #|   #| ## |   #|   #|### ',
  4: '#  #|#  #|#  #|####|   #|   #|   #',
  5: '####|#   |#   |### |   #|   #|### ',
  6: ' ## |#   |#   |### |#  #|#  #| ## ',
  7: '####|   #|   #|  # | #  | #  | #  ',
  8: ' ## |#  #|#  #| ## |#  #|#  #| ## ',
  9: ' ## |#  #|#  #| ###|   #|   #| ## ',
  '.': ' | | | | | |#',
  ',': '  |  |  |  |  |  | #| #|# ',
  '!': '#|#|#|#|#| |#',
  "'": '#|#| | | | | ',
  '-': '   |   |   |###|   |   |   ',
  ' ': '   ',
};
const ROWS = Object.fromEntries(Object.entries(GLYPHS).map(([char, rows]) => [char, rows.split('|')]));

/** Whether every character of `text` has a glyph: a missing one draws nothing. */
export const canWrite = text => [...text].every(char => char in ROWS);

export const textWidth = (text, k = 1) => ([...text].reduce((w, char) => w + (ROWS[char]?.[0].length ?? 0) + 1, 0) - 1) * k;

/** Writes `text` with its baseline at y. */
export function write(g, text, x, y, color = INK, { k = 1, align = 'left' } = {}) {
  const w = textWidth(text, k);
  let left = Math.round(align === 'center' ? x - w / 2 : align === 'right' ? x - w : x);
  g.fillStyle = color;
  for (const char of text) {
    const rows = ROWS[char];
    if (!rows) continue;
    rows.forEach((row, j) => {
      for (let i = 0; i < row.length; i++) {
        if (row[i] === '#') g.fillRect(left + i * k, Math.round(y) + (j - 7) * k, k, k);
      }
    });
    left += (rows[0].length + 1) * k;
  }
}

/* ---------- shapes ---------- */

const bands = (g, w, h, colors) => colors.forEach((color, i) =>
  box(g, 0, Math.floor(h * i / colors.length), w, Math.ceil(h / colors.length) + 1, color));

function hump(g, cx, base, r, h, color) {
  for (let x = -r; x < r; x += 2) {
    const y = Math.round(h * Math.cos(x / r * Math.PI / 2) / 2) * 2;
    box(g, cx + x, base - y, 2, y, color);
  }
}

function disc(g, cx, cy, r, color) {
  for (let y = -r; y < r; y += 2) {
    const w = Math.round(Math.sqrt(r * r - (y + 1) * (y + 1)) / 2) * 2;
    box(g, cx - w, cy + y, w * 2, 2, color);
  }
}

function cloud(g, x, y, color) {
  box(g, x, y + 4, 34, 6, color);
  box(g, x + 6, y, 14, 5, color);
  box(g, x + 16, y + 2, 12, 4, color);
}

function firework(g, x, y, r, color) {
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * Math.PI * 2;
    box(g, x + Math.cos(a) * r, y + Math.sin(a) * r, 2, 2, color);
    if (r > 8) box(g, x + Math.cos(a) * r * 0.6, y + Math.sin(a) * r * 0.6, 2, 2, '#fff');
  }
}

function pine(g, x, base, h, color) {
  for (let i = 0; i < h; i += 4) box(g, x - 2 - i * 0.32, base - h + i, 4 + i * 0.64, 4, color);
  box(g, x - 1, base, 3, 4, '#4a2d22');
}

export function frame(g, x, y, w, h, color = INK) {
  box(g, x - 2, y - 2, w + 4, 2, color);
  box(g, x - 2, y + h, w + 4, 2, color);
  box(g, x - 2, y, 2, h, color);
  box(g, x + w, y, 2, h, color);
}

export function star(g, x, y) {
  box(g, x - 1, y - 4, 2, 8, GOLD);
  box(g, x - 4, y - 1, 8, 2, GOLD);
  box(g, x - 2, y - 2, 4, 4, GOLD);
  box(g, x - 1, y - 1, 1, 1, '#fff');
}

/* ---------- the runner ---------- */

const PICTURE = [
  'KKKKKKKKKKKKKK', 'KWWWWWWWWWWWWK', 'KWSSSSSSSSSSWK', 'KWSSKSSSSKSSWK', 'KWSSKSSSSKSSWK',
  'KWSSSSSSSSSSWK', 'KWSSGGSSSSGSWK', 'KWGGGGGGGGGGWK', 'KWWWWWWWWWWWWK', 'KKKKKKKKKKKKKK',
];
const PICTURE_COLORS = { K: INK, W: '#ffffff', S: '#8ccbff', G: GREEN };

/** A reference picture with legs and a party hat. x, y is between its feet. */
export function hero(g, x, y, { step = 0, air = false, sad = false } = {}) {
  const left = Math.round(x) - 7;
  const foot = Math.round(y);
  const f = Math.floor(step) % 2;
  if (air) {
    box(g, left + 3, foot - 4, 2, 3, INK); box(g, left + 1, foot - 2, 3, 2, RED);
    box(g, left + 9, foot - 4, 2, 3, INK); box(g, left + 10, foot - 2, 3, 2, RED);
  } else {
    box(g, left + 3, foot - 4, 2, f ? 2 : 4, INK); box(g, left + 3, foot - (f ? 3 : 1), 4, 2, RED);
    box(g, left + 9, foot - 4, 2, f ? 4 : 2, INK); box(g, left + 9, foot - (f ? 1 : 3), 4, 2, RED);
  }
  const top = foot - 14 - (air ? 0 : f);
  PICTURE.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) box(g, left + i, top + j, 1, 1, PICTURE_COLORS[row[i]]);
  });
  if (sad) {
    for (const [eye, brow] of [[4, 3], [9, 8]]) {
      box(g, left + eye, top + 3, 1, 2, PICTURE_COLORS.S);
      box(g, left + brow, top + 4, 3, 1, INK);
    }
  }
  box(g, left + 4, top - 2, 6, 2, RED);
  box(g, left + 5, top - 4, 4, 2, GOLD);
  box(g, left + 6, top - 6, 2, 2, RED);
  box(g, left + 6, top - 7, 2, 1, '#fff');
}

/* ---------- the year ---------- */

export const PANEL_W = 236;
export const PANEL_H = 124;
/** Where the ground is, from the top of a panel. */
export const GROUND = 104;

const ground = (g, dark, light, h = 4) => {
  box(g, 0, GROUND, PANEL_W, PANEL_H - GROUND, dark);
  box(g, 0, GROUND, PANEL_W, h, light);
};

const SCENES = [
  // July: the sun comes up on 1.0.
  g => {
    bands(g, PANEL_W, GROUND, ['#ff9f6b', '#ffb97e', '#ffd29a', '#ffe7bd']);
    disc(g, 172, 74, 24, '#fff6dc');
    hump(g, 60, GROUND, 80, 44, '#e58a6a');
    hump(g, 190, GROUND, 90, 28, '#c96f63');
    ground(g, '#2f7d58', '#66c07c');
  },
  // August: rain.
  (g, t) => {
    bands(g, PANEL_W, GROUND, ['#54789f', '#6b90b4', '#86aac6', '#a4c3d8']);
    hump(g, 120, GROUND, 130, 38, '#4d7f86');
    cloud(g, 24, 14, '#dfe9f1');
    cloud(g, 104, 8, '#c4d3df');
    cloud(g, 176, 20, '#dfe9f1');
    for (let i = 0; i < 34; i++) {
      const x = ((i * 37 - t * 20) % PANEL_W + PANEL_W) % PANEL_W;
      box(g, x, (i * 23 + t * 150) % GROUND, 1, 6, '#d5ebfa');
    }
    ground(g, '#23694c', '#4fb57c');
  },
  // September: two boards side by side, day and night.
  g => {
    box(g, 0, 0, PANEL_W, GROUND, '#8fd0ff');
    box(g, 118, 0, 118, GROUND, '#1c2450');
    disc(g, 40, 28, 12, '#fff3c4');
    disc(g, 190, 28, 11, '#f3f0dc');
    disc(g, 195, 25, 9, '#1c2450');
    for (const [x, y] of [[136, 18], [156, 44], [218, 52], [172, 62]]) box(g, x, y, 2, 2, '#fff');
    hump(g, 58, GROUND, 58, 36, '#5fb0d8');
    hump(g, 180, GROUND, 56, 36, '#33407c');
    ground(g, '#3f9c6a', '#7ed694');
    box(g, 118, GROUND, 118, 20, '#1f3f52');
    box(g, 118, GROUND, 118, 4, '#3d6f86');
    box(g, 116, 0, 4, PANEL_H, '#fff');
    box(g, 113, 46, 10, 16, '#fff');
    box(g, 117, 50, 2, 8, INK);
  },
  // October: one tree has been removed.
  g => {
    bands(g, PANEL_W, GROUND, ['#ffc27a', '#ffd394', '#ffe3b1']);
    hump(g, 118, GROUND, 118, 24, '#eaa463');
    for (const [x, color] of [[34, '#d8542f'], [74, '#ee8b2f'], [212, '#c8452e']]) {
      box(g, x - 2, 72, 5, 32, '#5b3426');
      disc(g, x, 58, 18, color);
      disc(g, x - 5, 52, 7, '#ffb04a');
    }
    for (let i = 0; i < 20; i++) {
      const a = i / 20 * Math.PI * 2;
      box(g, 146 + Math.cos(a) * 18, 58 + Math.sin(a) * 18, 2, 2, INK);
    }
    for (let y = 78; y < GROUND; y += 6) { box(g, 143, y, 2, 3, INK); box(g, 149, y, 2, 3, INK); }
    ground(g, '#8a4a2c', '#d98a45');
  },
  // November: city lights.
  g => {
    bands(g, PANEL_W, GROUND, ['#33265c', '#643a78', '#ab527d', '#ef8b73']);
    [[0, 40, 30], [32, 62, 24], [60, 34, 34], [98, 70, 26], [128, 46, 36], [168, 76, 22], [194, 52, 42]].forEach(([x, h, w], n) => {
      box(g, x, GROUND - h, w, h, n % 2 ? '#2a2050' : '#352a62');
      for (let a = x + 4; a < x + w - 4; a += 7) {
        for (let b = GROUND - h + 5; b < GROUND - 6; b += 9) box(g, a, b, 3, 4, (a * 7 + b * 3) % 5 < 2 ? GOLD : '#4b3e7e');
      }
    });
    ground(g, '#1d1738', '#6d5aa8');
  },
  // December: snow.
  (g, t) => {
    bands(g, PANEL_W, GROUND, ['#162c5a', '#1d3b74', '#2a5493']);
    hump(g, 90, GROUND, 90, 40, '#3c6cab');
    hump(g, 176, GROUND, 60, 28, '#4b7dbb');
    [20, 48, 206, 226].forEach((x, i) => pine(g, x, GROUND - 2, i % 2 ? 40 : 54, '#123d43'));
    for (let i = 0; i < 40; i++) {
      box(g, (i * 53 + Math.sin(t + i) * 6 + PANEL_W) % PANEL_W, (i * 29 + t * 22) % GROUND, 2, 2, '#fff');
    }
    ground(g, '#c9def2', '#fff', 6);
  },
  // 2027.
  (g, t) => {
    box(g, 0, 0, PANEL_W, GROUND, '#120f2b');
    [[40, 34, RED], [196, 30, BLUE], [66, 66, GOLD], [176, 68, GREEN], [118, 18, PINK]].forEach(([x, y, color], i) => {
      const p = (t * 0.6 + i * 0.23) % 1;
      firework(g, x, y, 4 + p * 20, p < 0.8 ? color : '#4b4470');
    });
    write(g, '2027', PANEL_W / 2 + 2, 70, DARK_RED, { k: 5, align: 'center' });
    write(g, '2027', PANEL_W / 2, 68, GOLD, { k: 5, align: 'center' });
    ground(g, '#2a2350', '#5b4fa0');
  },
];

/* What stands in the way each month, on the ground at x, y. */
const OBSTACLES = [
  // a crate
  (g, x, y) => { box(g, x - 7, y - 14, 14, 14, INK); box(g, x - 6, y - 13, 12, 12, '#c98242'); box(g, x - 6, y - 8, 12, 2, '#8a5428'); box(g, x - 1, y - 13, 2, 12, '#e8b06c'); },
  // a push pin
  (g, x, y) => { box(g, x - 6, y - 17, 12, 3, DARK_RED); box(g, x - 4, y - 14, 8, 5, RED); box(g, x - 7, y - 9, 14, 3, DARK_RED); box(g, x - 1, y - 6, 2, 6, '#dfe3ea'); },
  // the split view's divider
  (g, x, y) => { box(g, x - 4, y - 17, 8, 17, INK); box(g, x - 3, y - 16, 6, 16, '#fff'); box(g, x - 1, y - 13, 2, 8, BLUE); },
  // the ghost of something removed
  (g, x, y, t) => {
    const b = Math.round(Math.sin(t * 6));
    box(g, x - 7, y - 13 + b, 14, 11, '#fff');
    box(g, x - 5, y - 16 + b, 10, 3, '#fff');
    for (const a of [-7, -2, 3]) box(g, x + a, y - 2 + b, 3, 2, '#fff');
    box(g, x - 4, y - 11 + b, 2, 3, INK);
    box(g, x + 2, y - 11 + b, 2, 3, INK);
  },
  // scissors
  (g, x, y, t) => {
    const o = Math.sin(t * 8) > 0 ? 2 : 0;
    box(g, x - 6 - o, y - 16, 3, 10, '#dfe3ea'); box(g, x + 3 + o, y - 16, 3, 10, '#dfe3ea');
    box(g, x - 2, y - 8, 4, 3, GOLD);
    box(g, x - 7, y - 5, 6, 5, RED); box(g, x + 1, y - 5, 6, 5, RED);
    box(g, x - 5, y - 3, 2, 2, INK); box(g, x + 3, y - 3, 2, 2, INK);
  },
  // a pile of PDFs
  (g, x, y) => {
    for (let i = 0; i < 3; i++) {
      box(g, x - 7 + i % 2, y - 5 - i * 5, 14, 5, INK);
      box(g, x - 6 + i % 2, y - 4 - i * 5, 12, 4, i === 2 ? '#fff' : '#e9ecf2');
    }
    box(g, x - 4, y - 13, 6, 2, RED);
  },
];

/** One month's shot, with its corner at 0, 0. */
export function drawPanel(g, month, t, obstacles = []) {
  g.save();
  g.beginPath();
  g.rect(0, 0, PANEL_W, PANEL_H);
  g.clip();
  SCENES[month](g, t);
  g.restore();
  for (const x of obstacles) OBSTACLES[month]?.(g, x, GROUND, t);
  frame(g, 0, 0, PANEL_W, PANEL_H);
}

/* ---------- a retake ---------- */

/** `closed` runs from 0, the clapper open, to 1. */
export function clapper(g, w, h, take, closed) {
  box(g, 0, 0, w, h, 'rgba(20,18,31,.55)');
  const x = w / 2 - 48;
  const y = h / 2 - 20;
  const open = Math.round((1 - Math.min(1, closed * 3)) * 12);
  box(g, x, y, 96, 46, INK);
  box(g, x + 2, y + 2, 92, 42, '#2b2a3d');
  for (let i = 0; i < 8; i++) box(g, x + i * 12, y - 10 - open * (1 - i / 9), 12, 9, i % 2 ? '#fff' : INK);
  write(g, `Take ${take}`, w / 2, y + 30, '#fff', { k: 2, align: 'center' });
}

/* ---------- the gift box ---------- */

const TWINKLES = [[-54, -60], [52, -66], [-62, -18], [60, -24], [0, -94]];

/**
 * The box, standing on `y` with its middle at `cx`. `lit` is the bright half of
 * its blink, `open` runs from 0 to 1 as the lid flies off.
 */
export function drawGift(g, cx, y, { lit = true, shake = 0, open = 0, twinkle = true } = {}) {
  if (lit && !open && twinkle) {
    TWINKLES.forEach(([dx, dy], i) => {
      const color = i % 2 ? '#fff' : GOLD;
      box(g, cx + dx - 1, y + dy - 5, 2, 10, color);
      box(g, cx + dx - 5, y + dy - 1, 10, 2, color);
    });
  }
  if (open) {
    for (let i = -3; i < 4; i++) {
      for (let n = 0; n < 9; n++) box(g, cx + i * n * 4 - 2, y - 44 - n * 9 * open, 5, 6, `rgba(255,200,61,${(1 - n / 9) * (1 - open * 0.6)})`);
    }
  }
  const edge = lit ? '#fff' : INK;
  const x = cx - 34 + shake;
  box(g, x - 2, y + 2, 74, 4, 'rgba(0,0,0,.45)');
  box(g, x - 2, y - 42, 72, 44, edge);
  box(g, x, y - 40, 68, 40, RED);
  box(g, x + 46, y - 40, 22, 40, DARK_RED);
  box(g, x + 27, y - 40, 14, 40, GOLD);
  box(g, x + 37, y - 40, 4, 40, DARK_GOLD);
  for (const [dx, dy] of [[8, -30], [17, -14], [8, -8], [52, -28], [58, -12]]) box(g, x + dx, y + dy, 4, 4, '#ff8a80');
  g.save();
  g.translate(cx + shake, y - 40);
  if (open) { g.translate(open * 30, -open * 70); g.rotate(open * 0.9); }
  box(g, -42, -16, 84, 18, edge);
  box(g, -40, -14, 80, 14, '#f5605a');
  box(g, 16, -14, 24, 14, '#c93238');
  box(g, -7, -14, 14, 14, GOLD);
  box(g, 3, -14, 4, 14, DARK_GOLD);
  box(g, -22, -28, 18, 12, GOLD); box(g, -17, -25, 9, 6, DARK_GOLD);
  box(g, 4, -28, 18, 12, GOLD); box(g, 8, -25, 9, 6, DARK_GOLD);
  box(g, -5, -26, 10, 11, '#ffe08a');
  g.restore();
}
