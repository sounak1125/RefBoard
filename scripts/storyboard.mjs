/**
 * Storyboards: the pure parts.
 *
 * A storyboard is a group item with a `storyboard` record:
 *
 *   { tpl: 'wide' | 'vertical' | 'list', scale, shots: [{ id, camera, sec, action, talk }] }
 *
 * The group's name is the storyboard's title. A shot's picture is a normal
 * image item in the group whose `panelId` is the shot's id, so a picture keeps
 * everything the board does with images (sharpness tiers, export, painting).
 * The text lives here, never in note items, so no board gesture can pull a
 * caption away from its shot.
 *
 * It is a group rather than a new item kind on purpose: a RefBoard that does
 * not know storyboards turns an unknown kind into a broken image, but opens
 * this as a plain group of pictures. (It drops the text if it then saves.)
 *
 * Layouts are in layout units: a storyboard is SB_W wide at scale 1 with its
 * corner at 0,0. The board, the PNG export and the Viewer all draw from the
 * same layout, so they cannot disagree about where a line wraps. No DOM and no
 * canvas here: text is measured through the `measure(text, font)` handed in.
 */

export const SB_TEMPLATES = ['wide', 'vertical', 'list'];
export const SB_W = 1180;
export const SB_RADIUS = 12;
export const SB_FONT = '"Segoe UI Variable Text","Segoe UI",system-ui,sans-serif';
export const SB_FIELDS = ['camera', 'sec', 'action', 'talk'];
export const SB_EMPTY_SHOTS = 6;
export const SB_MAX_SHOTS = 500;
const TEXT_MAX = 4000;

const PAD_X = 20, PAD_TOP = 14, PAD_BOTTOM = 20;
const HEAD_H = 28, HEAD_GAP = 12;
const CAP_X = 12, CAP_TOP = 9, CAP_BOTTOM = 10;
const LINE = 19;
const TALK_INDENT = 23;

export const SB_GRID = {
  wide: { cols: 3, gap: 20, aspect: 16 / 9 },
  vertical: { cols: 6, gap: 16, aspect: 9 / 16 },
};
const LIST_ASPECT = 16 / 9;
/* Column edges of the shot list, as shares of the inner width. */
const LIST_COLS = [
  { key: 'n', label: 'Shot', w: 0.05 },
  { key: 'pic', label: 'Picture', w: 0.17 },
  { key: 'action', label: 'Action', w: 0.29 },
  { key: 'talk', label: 'Dialogue', w: 0.26 },
  { key: 'camera', label: 'Camera', w: 0.15 },
  { key: 'sec', label: 'Seconds', w: 0.08, align: 'right' },
];

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const cleanText = v => String(v ?? '').replace(/\r\n?/g, '\n').slice(0, TEXT_MAX);

/** Whole seconds as typed: digits only, at most three. */
export function cleanSeconds(v) {
  return String(v ?? '').replace(/[^0-9]/g, '').slice(0, 3);
}

export function createShot(id, fields = {}) {
  return {
    id: String(id),
    camera: cleanText(fields.camera),
    sec: cleanSeconds(fields.sec),
    action: cleanText(fields.action),
    talk: cleanText(fields.talk),
  };
}

export const shotIsBlank = s => !s || SB_FIELDS.every(f => !String(s[f] || '').trim());

/** A stored record made safe to use, or null when there is none. */
export function normalizeStoryboard(raw) {
  if (!isObject(raw)) return null;
  const seen = new Set();
  const shots = [];
  for (const s of Array.isArray(raw.shots) ? raw.shots : []) {
    if (!isObject(s) || s.id == null || seen.has(String(s.id))) continue;
    if (shots.length >= SB_MAX_SHOTS) break;
    seen.add(String(s.id));
    shots.push(createShot(s.id, s));
  }
  const scale = Number(raw.scale);
  return {
    tpl: SB_TEMPLATES.includes(raw.tpl) ? raw.tpl : 'wide',
    scale: Number.isFinite(scale) && scale > 0 ? clamp(scale, 1e-4, 1e4) : 1,
    shots,
  };
}

/* ---------------- totals and text ---------------- */

const clock = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
export const totalSeconds = shots => shots.reduce((sum, s) => sum + (Number(s.sec) || 0), 0);

export function shotSummary(shots) {
  const count = `${shots.length} ${shots.length === 1 ? 'shot' : 'shots'}`;
  const total = totalSeconds(shots);
  return total ? `${count}, ${clock(total)}` : count;
}

/** The storyboard as plain text, with running times for shots that have one. */
export function shotListText(title, shots) {
  const name = String(title || '').trim() || 'Storyboard';
  const blocks = [`${name} (${shotSummary(shots)})`];
  let at = 0;
  shots.forEach((s, i) => {
    const sec = Number(s.sec) || 0;
    const head = [String(i + 1)];
    if (sec) head.push(`[${clock(at)}-${clock(at + sec)}]`);
    if (s.camera.trim()) head.push(s.camera.trim().replace(/\s*\n\s*/g, ' '));
    at += sec;
    const lines = [head.join(' ')];
    if (s.action.trim()) lines.push(s.action.trim());
    if (s.talk.trim()) lines.push(`Dialogue: "${s.talk.trim()}"`);
    blocks.push(lines.join('\n'));
  });
  return blocks.join('\n\n');
}

/* ---------------- text wrapping ---------------- */

export const sbFont = (size, weight = 400) => `${weight} ${size}px ${SB_FONT}`;

/** Greedy word wrap; a word wider than the line breaks between characters. */
export function wrapText(text, maxW, font, measure) {
  const out = [];
  for (const para of String(text || '').split('\n')) {
    let line = '';
    for (const token of para.match(/\s+|\S+/g) || []) {
      if (measure((line + token).trimEnd(), font) <= maxW) { line += token; continue; }
      if (/^\s+$/.test(token)) { line += token; continue; }
      if (line.trim()) { out.push(line.trimEnd()); line = ''; }
      let rest = token;
      while (rest && measure(rest, font) > maxW) {
        const chars = Array.from(rest);
        let n = 1;
        while (n < chars.length && measure(chars.slice(0, n + 1).join(''), font) <= maxW) n++;
        out.push(chars.slice(0, n).join(''));
        rest = chars.slice(n).join('');
      }
      line = rest;
    }
    out.push(line.trimEnd());
  }
  return out;
}

/* ---------------- layout ---------------- */

/**
 * storyboardLayout(sb, { title, measure }) -> {
 *   w, h, title: rect, texts: [line], rules: [rect], talkIcons: [{x,y,size}],
 *   shots: [{ id, index, x, y, w, h, pic: rect, cap: rect, cells }]
 * }
 * A line is { text, x, y, w, lh, size, weight, tone, align, shot?, hint? };
 * y is the top of its line box and, for align right, x is its right edge.
 * `hint` lines are prompts for the person editing, left out of every export.
 */
export function storyboardLayout(sb, { title = '', measure }) {
  const texts = [];
  const rules = [];
  const talkIcons = [];
  const shots = [];
  const innerW = SB_W - PAD_X * 2;
  const name = String(title || '').trim();
  texts.push({
    text: name || 'Name this storyboard', x: PAD_X, y: PAD_TOP, w: innerW * 0.75, lh: HEAD_H,
    size: 18, weight: 600, tone: name ? 'txt' : 'dim', align: 'left', ...(name ? {} : { hint: true }),
  });
  texts.push({
    text: shotSummary(sb.shots), x: SB_W - PAD_X, y: PAD_TOP, w: innerW * 0.25, lh: HEAD_H,
    size: 13, weight: 400, tone: 'mut', align: 'right',
  });
  // Only the name itself is the name: the rest of the header selects and drags the storyboard.
  const nameW = Math.min(innerW * 0.75, measure(texts[0].text, sbFont(18, 600)) + 10);
  const titleRect = { x: PAD_X, y: PAD_TOP, w: nameW, h: HEAD_H };
  let y = PAD_TOP + HEAD_H + HEAD_GAP;

  const put = (shot, field, lines, x, top, w, opts = {}) => {
    lines.forEach((text, i) => {
      if (!text) return;
      texts.push({
        text, x: opts.align === 'right' ? x + w : x, y: top + i * LINE, w, lh: LINE,
        size: opts.size || 13, weight: opts.weight || 400, tone: opts.tone || 'txt', align: opts.align || 'left',
        shot, field,
      });
    });
    return lines.length * LINE;
  };
  const wrap = (text, w, size = 13) => (String(text || '').trim() ? wrapText(text, w, sbFont(size), measure) : []);

  if (sb.tpl === 'list') {
    let x = PAD_X;
    const cols = {};
    for (const c of LIST_COLS) {
      cols[c.key] = { x: x + 8, w: innerW * c.w - 16 };
      const right = c.align === 'right';
      texts.push({
        text: c.label, x: right ? x + innerW * c.w - 8 : x + 8, y: y + 3, w: innerW * c.w - 16, lh: LINE,
        size: 12, weight: 400, tone: 'mut', align: right ? 'right' : 'left',
      });
      x += innerW * c.w;
    }
    y += 30;
    const picH = cols.pic.w / LIST_ASPECT;
    sb.shots.forEach((s, index) => {
      rules.push({ x: PAD_X, y, w: innerW, h: 1 });
      const top = y + 8;
      put(s.id, 'n', [String(index + 1)], cols.n.x, top, cols.n.w, { size: 15, weight: 600 });
      const hs = [
        picH,
        put(s.id, 'action', wrap(s.action, cols.action.w), cols.action.x, top, cols.action.w, { tone: 'act' }),
        put(s.id, 'talk', wrap(s.talk, cols.talk.w), cols.talk.x, top, cols.talk.w),
        put(s.id, 'camera', wrap(s.camera, cols.camera.w), cols.camera.x, top, cols.camera.w, { tone: 'mut' }),
        put(s.id, 'sec', s.sec ? [s.sec] : [], cols.sec.x, top, cols.sec.w, { tone: 'act', align: 'right' }),
      ];
      const h = Math.max(...hs) + 16;
      const cells = {};
      for (const f of SB_FIELDS) cells[f] = { x: cols[f].x - 5, y: top - 4, w: cols[f].w + 10, h: h - 8 };
      shots.push({
        id: s.id, index, x: PAD_X, y: y + 1, w: innerW, h: h - 1,
        pic: { x: cols.pic.x, y: top, w: cols.pic.w, h: picH },
        cap: { x: cols.action.x - 8, y: y + 1, w: PAD_X + innerW - cols.action.x + 8, h: h - 1 },
        cells,
      });
      y += h;
    });
    return { w: SB_W, h: y + PAD_BOTTOM, title: titleRect, texts, rules, talkIcons, shots, tpl: sb.tpl };
  }

  const grid = SB_GRID[sb.tpl] || SB_GRID.wide;
  const colW = (innerW - grid.gap * (grid.cols - 1)) / grid.cols;
  const picH = colW / grid.aspect;
  const tall = sb.tpl === 'vertical';
  let rowH = 0;
  sb.shots.forEach((s, index) => {
    const col = index % grid.cols;
    if (col === 0 && index) { y += rowH + grid.gap; rowH = 0; }
    const x = PAD_X + col * (colW + grid.gap);
    const tx = x + CAP_X, tw = colW - CAP_X * 2;
    let cy = y + picH + CAP_TOP;
    const number = String(index + 1);
    put(s.id, 'n', [number], tx, cy, tw, { size: 15, weight: 600 });
    const nW = measure(number, sbFont(15, 600)) + 9;
    const secText = s.sec ? `${s.sec} s` : '';
    const secW = secText ? measure(secText, sbFont(12.5)) + 8 : 0;
    if (secText) put(s.id, 'sec', [secText], tx, cy, tw, { size: 12.5, tone: 'mut', align: 'right' });
    if (tall) {
      cy += LINE + 3;
      cy += put(s.id, 'camera', wrap(s.camera, tw, 12.5), tx, cy, tw, { size: 12.5, tone: 'mut' });
    } else {
      const lines = wrap(s.camera, tw - nW - secW, 12.5);
      cy += Math.max(LINE, put(s.id, 'camera', lines, tx + nW, cy, tw - nW - secW, { size: 12.5, tone: 'mut' }));
    }
    if (shotIsBlank(s)) {
      texts.push({ text: 'Add text', x: tx + nW, y: y + picH + CAP_TOP, w: tw - nW, lh: LINE, size: 12.5, weight: 400, tone: 'dim', align: 'left', shot: s.id, hint: true });
    }
    const action = wrap(s.action, tw);
    if (action.length) { cy += 6; cy += put(s.id, 'action', action, tx, cy, tw, { tone: 'act' }); }
    const talk = wrap(s.talk, tw - TALK_INDENT);
    if (talk.length) {
      cy += 8;
      talkIcons.push({ x: tx, y: cy + 2.5, size: 15 });
      cy += put(s.id, 'talk', talk, tx + TALK_INDENT, cy, tw - TALK_INDENT);
    }
    const h = cy + CAP_BOTTOM - y;
    rowH = Math.max(rowH, h);
    shots.push({
      id: s.id, index, x, y, w: colW, h,
      pic: { x, y, w: colW, h: picH },
      cap: { x, y: y + picH, w: colW, h: h - picH },
      cells: null,
    });
  });
  if (!sb.shots.length) rowH = 60;
  return { w: SB_W, h: y + rowH + PAD_BOTTOM, title: titleRect, texts, rules, talkIcons, shots, tpl: sb.tpl };
}

/* ---------------- hit testing ---------------- */

const inside = (r, x, y) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

/** What a point in layout units is on: a picture, a caption (and its field), the title or the frame. */
export function storyboardHit(layout, x, y) {
  if (inside(layout.title, x, y)) return { zone: 'title' };
  for (const s of layout.shots) {
    if (inside(s.pic, x, y)) return { zone: 'pic', index: s.index, id: s.id };
    if (!inside(s, x, y)) continue;
    let field = 'action';
    if (s.cells) {
      for (const f of SB_FIELDS) if (x >= s.cells[f].x && x <= s.cells[f].x + s.cells[f].w) field = f;
    } else {
      let best = Infinity;
      for (const t of layout.texts) {
        if (t.shot !== s.id || t.hint || !SB_FIELDS.includes(t.field)) continue;
        const left = t.align === 'right' ? t.x - 30 : t.x;
        const dy = Math.max(0, t.y - y, y - (t.y + t.lh));
        const dx = Math.max(0, left - x);
        if (dy * 4 + dx < best) { best = dy * 4 + dx; field = t.field; }
      }
    }
    return { zone: 'caption', index: s.index, id: s.id, field };
  }
  return { zone: 'frame' };
}

/**
 * Where something dropped at a point goes: into an empty shot
 * ({ fill: index }) or between shots ({ index }), with the marker to draw.
 * `isEmpty(shot)` says which shots have no picture; without it nothing fills.
 */
export function storyboardDrop(layout, x, y, isEmpty = null) {
  const { shots } = layout;
  if (!shots.length) return { index: 0, bar: { x: PAD_X, y: PAD_TOP + HEAD_H + HEAD_GAP, w: 3, h: 60 } };
  if (isEmpty) {
    const over = shots.find(s => inside(s, x, y));
    if (over && isEmpty(over)) return { index: over.index, fill: over.index, bar: null };
  }
  if (layout.tpl === 'list') {
    let index = shots.findIndex(s => y < s.y + s.h / 2);
    if (index < 0) index = shots.length;
    const edge = index < shots.length ? shots[index].y - 1 : shots[index - 1].y + shots[index - 1].h;
    return { index, bar: { x: PAD_X, y: edge - 1.5, w: SB_W - PAD_X * 2, h: 3 } };
  }
  const { cols, gap } = SB_GRID[layout.tpl] || SB_GRID.wide;
  const rows = [];
  for (let i = 0; i < shots.length; i += cols) rows.push(shots.slice(i, i + cols));
  let row = rows.find(r => y <= Math.max(...r.map(s => s.y + s.h)) + gap / 2) || rows[rows.length - 1];
  const at = row.findIndex(s => x < s.x + s.w / 2);
  const index = at < 0 ? row[row.length - 1].index + 1 : row[at].index;
  const ref = at < 0 ? row[row.length - 1] : row[at];
  const bx = at < 0 ? ref.x + ref.w + gap / 2 : ref.x - gap / 2;
  return { index, bar: { x: bx - 1.5, y: ref.y, w: 3, h: ref.pic.h } };
}

/** Moves shot `from` to the gap before `index`; returns a new array. */
export function moveShot(shots, from, index) {
  if (from < 0 || from >= shots.length) return shots.slice();
  const next = shots.slice();
  const [s] = next.splice(from, 1);
  next.splice(clamp(index > from ? index - 1 : index, 0, next.length), 0, s);
  return next;
}

/* ---------------- pictures ---------------- */

/** The part of `base` (a crop of an iw x ih image) that fills `aspect`, placed by pos 0..1. */
export function coverCrop(base, iw, ih, aspect, pos = {}) {
  const l = base.l, t = base.t;
  const bw = (base.r - l) * iw, bh = (base.b - t) * ih;
  if (!(bw > 0) || !(bh > 0) || !(aspect > 0)) return { ...base };
  const px = clamp(Number.isFinite(pos.x) ? pos.x : 0.5, 0, 1);
  const py = clamp(Number.isFinite(pos.y) ? pos.y : 0.5, 0, 1);
  if (bw / bh > aspect) {
    const w = bh * aspect;
    const nl = l + ((bw - w) * px) / iw;
    return { l: nl, t, r: nl + w / iw, b: base.b };
  }
  const h = bw / aspect;
  const nt = t + ((bh - h) * py) / ih;
  return { l, t: nt, r: base.r, b: nt + h / ih };
}

/** How far, in units of the frame, the picture can slide each way: { x, y }. */
export function coverSlack(base, iw, ih, aspect) {
  const a = ((base.r - base.l) * iw) / ((base.b - base.t) * ih);
  if (!(a > 0)) return { x: 0, y: 0 };
  return a > aspect ? { x: a / aspect - 1, y: 0 } : { x: 0, y: aspect / a - 1 };
}

/* ---------------- drawing and export ---------------- */

const mixHex = (a, b, t) => {
  const p = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('');
};
const HEX6 = /^#[0-9a-f]{6}$/i;

/** Every colour a storyboard draws with, from the theme and the group's colour. */
export function storyboardColors(theme, groupColor) {
  const surface = HEX6.test(theme.surface) ? theme.surface : '#171c27';
  const tint = HEX6.test(groupColor) ? groupColor : '#5aa2ff';
  const txt = HEX6.test(theme.txt) ? theme.txt : '#f3f6fb';
  const mut = HEX6.test(theme.mut) ? theme.mut : '#b2bbc8';
  const frame = mixHex(surface, tint, 0.07);
  return {
    frame,
    border: mixHex(surface, tint, 0.38),
    slot: mixHex(frame, txt, 0.05),
    dash: mixHex(frame, txt, 0.26),
    rule: mixHex(frame, txt, 0.12),
    icon: tint,
    txt, mut, act: mixHex(txt, mut, 0.55), dim: mixHex(mut, surface, 0.2),
  };
}

/** The speech mark beside dialogue, in a 24-unit box. */
export const TALK_ICON = [['M', 4, 5], ['L', 20, 5], ['L', 20, 16], ['L', 11, 16], ['L', 7, 20], ['L', 7, 16], ['L', 4, 16], ['Z']];

/**
 * Draws a storyboard's frame, captions and empty slots into a canvas whose
 * units are layout units with the storyboard's corner at 0,0. Its pictures are
 * image items and are drawn by the board, on top of this.
 */
export function drawStoryboardLayout(g, layout, colors, { hasPicture = () => true, hints = false } = {}) {
  g.save();
  g.beginPath();
  g.roundRect(0.5, 0.5, layout.w - 1, layout.h - 1, SB_RADIUS);
  g.fillStyle = colors.frame;
  g.fill();
  g.strokeStyle = colors.border;
  g.lineWidth = 1;
  g.stroke();
  g.fillStyle = colors.rule;
  for (const r of layout.rules) g.fillRect(r.x, r.y, r.w, r.h);
  for (const s of layout.shots) {
    if (hasPicture(s.id)) continue;
    g.fillStyle = colors.slot;
    g.fillRect(s.pic.x, s.pic.y, s.pic.w, s.pic.h);
    if (!hints) continue;
    g.strokeStyle = colors.dash;
    g.lineWidth = 1.5;
    g.setLineDash([5, 4]);
    g.strokeRect(s.pic.x + 0.75, s.pic.y + 0.75, s.pic.w - 1.5, s.pic.h - 1.5);
    g.setLineDash([]);
    g.fillStyle = colors.mut;
    g.font = sbFont(13);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('Drop an image', s.pic.x + s.pic.w / 2, s.pic.y + s.pic.h / 2 - 9);
    g.fillStyle = colors.dim;
    g.font = sbFont(12);
    g.fillText('or double-click', s.pic.x + s.pic.w / 2, s.pic.y + s.pic.h / 2 + 10);
  }
  g.textBaseline = 'alphabetic';
  for (const t of layout.texts) {
    if (t.hint && !hints) continue;
    g.font = sbFont(t.size, t.weight);
    g.textAlign = t.align;
    g.fillStyle = colors[t.tone];
    g.fillText(t.text, t.x, t.y + t.lh / 2 + t.size * 0.35);
  }
  g.strokeStyle = colors.icon;
  g.lineWidth = 2;
  g.lineJoin = 'round';
  for (const i of layout.talkIcons) {
    g.save();
    g.translate(i.x, i.y);
    g.scale(i.size / 24, i.size / 24);
    g.beginPath();
    for (const c of TALK_ICON) {
      if (c[0] === 'M') g.moveTo(c[1], c[2]);
      else if (c[0] === 'L') g.lineTo(c[1], c[2]);
      else g.closePath();
    }
    g.stroke();
    g.restore();
  }
  g.restore();
}

const r2 = v => Math.round(v * 100) / 100;

/** A storyboard for the Viewer: wrapped lines and boxes, nothing left to measure. */
export function storyboardViewerParts(layout, colors, scale, hasPicture = () => true) {
  return {
    scale, w: r2(layout.w), h: r2(layout.h), r: SB_RADIUS,
    frame: colors.frame, border: colors.border, slot: colors.slot, rule: colors.rule, icon: colors.icon,
    slots: layout.shots.filter(s => !hasPicture(s.id)).map(s => [s.pic.x, s.pic.y, s.pic.w, s.pic.h].map(r2)),
    rules: layout.rules.map(r => [r.x, r.y, r.w, r.h].map(r2)),
    icons: layout.talkIcons.map(i => [i.x, i.y, i.size].map(r2)),
    texts: layout.texts.filter(t => !t.hint).map(t => ({
      s: t.text, x: r2(t.x), y: r2(t.y), lh: t.lh, size: t.size, weight: t.weight, c: colors[t.tone], ...(t.align === 'right' ? { right: 1 } : {}),
    })),
  };
}

/** The printable version. `imageOf(shot)` is the index of its embedded picture and crop, or null. */
export function storyboardSheet(title, sb, imageOf) {
  return {
    title: String(title || '').trim() || 'Storyboard',
    summary: shotSummary(sb.shots),
    tpl: sb.tpl,
    shots: sb.shots.map((s, i) => {
      const ref = imageOf(s);
      return {
        n: i + 1, camera: s.camera.trim(), sec: s.sec, action: s.action.trim(), talk: s.talk.trim(),
        ...(ref ? { img: ref.img, crop: ref.crop, ...(ref.fx ? { fx: 1 } : {}), ...(ref.fy ? { fy: 1 } : {}), ...(ref.gray ? { gray: 1 } : {}) } : {}),
      };
    }),
  };
}
