import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  cleanSeconds, coverCrop, coverSlack, createShot, drawStoryboardLayout, moveShot, nearestShot, normalizeStoryboard,
  parseRatio, SB_MAX_SHOTS, SB_RATIOS, SB_W, setStoryboardRatio, setStoryboardTemplate, shotListText, shotSummary, storyboardColors, storyboardDrop, storyboardHit,
  storyboardLayout, storyboardShape, storyboardSheet, storyboardViewerParts, wrapText,
} from './storyboard.mjs';
import { buildViewerPayload } from './board-viewer-payload.mjs';
import { createSpatialIndex } from './spatial-index.mjs';

const read = async name => (await readFile(new URL(name, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
// Every character is half its font size wide: enough to test wrapping exactly.
const measure = (text, font) => Array.from(text).length * Number(/(\d+(?:\.\d+)?)px/.exec(font)[1]) * 0.5;
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${a} vs ${b}`);
const shotsOf = (n, fields = {}) => Array.from({ length: n }, (_, i) => createShot(`s${i + 1}`, fields));

/* ---------- what is stored ---------- */
assert.equal(normalizeStoryboard(null), null);
assert.equal(normalizeStoryboard('wide'), null);
assert.deepEqual(normalizeStoryboard({}), { tpl: 'wide', scale: 1, shots: [] });
{
  const sb = normalizeStoryboard({
    tpl: 'nonsense', scale: -3,
    shots: [{ id: 1, action: 'a\r\nb', sec: '12 seconds' }, { id: 1 }, null, 'x', { action: 'no id' }, { id: 'two', camera: 7 }],
  });
  assert.equal(sb.tpl, 'wide');
  assert.equal(sb.scale, 1);
  assert.deepEqual(sb.shots, [
    { id: '1', camera: '', sec: '12', action: 'a\nb', talk: '' },
    { id: 'two', camera: '7', sec: '', action: '', talk: '' },
  ], 'repeated and broken shots are dropped');
  assert.deepEqual(normalizeStoryboard(sb), sb, 'saving and opening again changes nothing');
}
assert.equal(normalizeStoryboard({ shots: Array.from({ length: SB_MAX_SHOTS + 9 }, (_, id) => ({ id })) }).shots.length, SB_MAX_SHOTS);
assert.equal(cleanSeconds('1a2b3c4'), '123');

/* ---------- the copied text ---------- */
const story = [
  createShot('a', { camera: 'Wide, slow\npush in', sec: '5', action: 'An empty road.', talk: 'I left early.' }),
  createShot('b', { action: 'Only the water moves.' }),
  createShot('c', { camera: 'Close-up', sec: '58' }),
];
assert.equal(shotSummary(story), '3 shots, 1:03');
assert.equal(shotSummary(shotsOf(1)), '1 shot');
assert.equal(shotListText('Into the quiet', story), [
  'Into the quiet (3 shots, 1:03)', '',
  '1 [0:00-0:05] Wide, slow push in', 'An empty road.', 'Dialogue: "I left early."', '',
  '2', 'Only the water moves.', '',
  '3 [0:05-1:03] Close-up',
].join('\n'), 'a shot without a length has no made-up time');
assert.match(shotListText('  ', story), /^Storyboard \(/);

/* ---------- wrapping ---------- */
const font = '400 10px x';                                   // 5 units a character
assert.deepEqual(wrapText('one two three', 35, font, measure), ['one two', 'three']);
assert.deepEqual(wrapText('abcdefghij kl', 25, font, measure), ['abcde', 'fghij', 'kl'], 'a long word breaks');
assert.deepEqual(wrapText('a\n\nb', 50, font, measure), ['a', '', 'b'], 'typed lines stay');
assert.deepEqual(wrapText('光が左から差す', 15, font, measure), ['光が左', 'から差', 'す']);
{
  const text = 'The falls drop into the trees and their roar takes over the sound.';
  const lines = wrapText(text, 90, font, measure);
  assert.equal(lines.join(' '), text, 'wrapping loses nothing');
  assert.ok(lines.every(l => measure(l, font) <= 90));
}

/* ---------- layout ---------- */
for (const [tpl, cols, aspect] of [['wide', 3, 16 / 9], ['vertical', 6, 9 / 16], ['list', 1, 16 / 9]]) {
  const sb = { tpl, scale: 1, shots: shotsOf(8, { camera: 'Wide', sec: '4', action: 'Something happens here, and then some more happens.', talk: 'A line.' }) };
  const lay = storyboardLayout(sb, { title: 'T', measure });
  assert.equal(lay.w, SB_W);
  assert.equal(lay.shots.length, 8);
  assert.equal(lay.shots.filter(s => Math.abs(s.pic.y - lay.shots[0].pic.y) < 1).length, cols, `${tpl} has ${cols} across`);
  for (const s of lay.shots) {
    near(s.pic.w / s.pic.h, aspect, `${tpl} picture shape`);
    assert.ok(s.x >= 0 && s.x + s.w <= lay.w + 1e-6 && s.y + s.h <= lay.h, `${tpl} shot stays inside the frame`);
  }
  for (const [i, a] of lay.shots.entries()) {
    for (const b of lay.shots.slice(i + 1)) {
      const apart = a.x + a.w <= b.x + 1e-6 || b.x + b.w <= a.x + 1e-6 || a.y + a.h <= b.y + 1e-6 || b.y + b.h <= a.y + 1e-6;
      assert.ok(apart, `${tpl} shots ${a.index} and ${b.index} do not overlap`);
    }
  }
  for (const t of lay.texts.filter(x => x.shot)) {
    const s = lay.shots.find(x => x.id === t.shot);
    const left = t.align === 'right' ? t.x - measure(t.text, `${t.size}px`) : t.x;
    assert.ok(left >= s.x - 1e-6 && left + measure(t.text, `${t.size}px`) <= s.x + s.w + 1e-6, `${tpl} "${t.text}" fits its shot`);
    assert.ok(t.y >= s.y && t.y + t.lh <= s.y + s.h + 1e-6, `${tpl} "${t.text}" is inside its shot`);
  }
  // Longer text makes its row taller and pushes the next one down, never into it.
  const longer = storyboardLayout({ ...sb, shots: sb.shots.map((s, i) => (i ? s : { ...s, action: 'word '.repeat(120) })) }, { title: 'T', measure });
  assert.ok(longer.h > lay.h);
  assert.ok(longer.shots[cols].y >= longer.shots[0].y + longer.shots[0].h, `${tpl} rows make room`);
  // The number is on every shot, in order.
  assert.deepEqual(lay.texts.filter(t => t.field === 'n').map(t => t.text), ['1', '2', '3', '4', '5', '6', '7', '8']);
}
{
  const blank = storyboardLayout({ tpl: 'wide', scale: 1, shots: shotsOf(2) }, { title: '', measure });
  assert.deepEqual(blank.texts.filter(t => t.hint).map(t => t.text), ['Name this storyboard', 'Add text', 'Add text']);
  const none = storyboardLayout({ tpl: 'wide', scale: 1, shots: [] }, { title: '', measure });
  assert.ok(none.h > 60 && none.shots.length === 0, 'a storyboard with no shots still has a frame');
}

/* ---------- picture shapes ---------- */
for (const [typed, label] of Object.entries({
  '21:9': '21:9', '21/9': '21:9', '21x9': '21:9', '21 9': '21:9', ' 21 : 9 ': '21:9', '21\u00d79': '21:9', '7:3': '21:9',
  '2.39': '2.39:1', '2.39:1': '2.39:1', '2,39': '2.39:1', '2.4': '2.4:1', '2.35:1': '2.35:1',
  '1920x1080': '16:9', '1366x768': '16:9', '1.78': '16:9', '32:18': '16:9', '1.33:1': '4:3', '1080 X 1350 px': '4:5',
  '1920x800': '2.4:1', '12:5': '12:5', '1080x1350': '4:5', '2000x1000': '2:1', '2560x1080': '2.37:1', '3440x1440': '2.39:1', '5120x1440': '32:9', '1170x2532': '1:2.16',
  '1:1': '1:1', '50x50': '1:1', '18:9': '18:9', '1': '1:1', '.5': '1:2', '4:1': '4:1', '1:4': '1:4', '0.25': '1:4',
})) {
  const got = parseRatio(typed);
  assert.equal(got?.label, label, `"${typed}"`);
  assert.deepEqual(parseRatio(got.label), got, `"${label}" reads back as itself`);
}
for (const bad of ['', '  ', 'wide', '21:', '21x', ':9', '0:9', '9:0', '-2:1', '1e1', '16:9:4', '4.1', '1:4.1', '5:1', '1920', '1920x100', 'NaN', '<b>2</b>', '2;x', null, undefined, {}]) {
  assert.equal(parseRatio(bad), null, `"${bad}" is refused`);
}
for (const r of SB_RATIOS) assert.equal(parseRatio(r).label, r);
{
  const stored = (tpl, ratio) => { const sb = normalizeStoryboard({ tpl, ratio }); return [sb.tpl, sb.ratio, 'ratio' in sb]; };
  assert.deepEqual(stored('wide', '21:9'), ['wide', '21:9', true]);
  assert.deepEqual(stored('wide', '16:9'), ['wide', undefined, false], "the template's own shape is not stored");
  assert.deepEqual(stored('vertical', '9:16'), ['vertical', undefined, false]);
  assert.deepEqual(stored('list', '9:16'), ['list', '9:16', true]);
  assert.deepEqual(stored('wide', '4:5'), ['vertical', '4:5', true], 'a tall shape belongs to Vertical');
  for (const bad of ['9:1', 'x', 2.39, null, {}, '']) assert.deepEqual(stored('wide', bad), ['wide', undefined, false]);
  const sb = normalizeStoryboard({ tpl: 'list', ratio: '2.39', shots: [{ id: 'a' }] });
  assert.deepEqual(normalizeStoryboard(JSON.parse(JSON.stringify(sb))), sb);
}
{
  const sb = { tpl: 'wide' };
  const step = (fn, v) => { fn(sb, v); return `${sb.tpl} ${sb.ratio}`; };
  assert.equal(step(setStoryboardRatio, '21:9'), 'wide 21:9');
  assert.equal(step(setStoryboardRatio, 'nonsense'), 'wide 21:9');
  assert.equal(step(setStoryboardTemplate, 'list'), 'list 21:9');
  assert.equal(step(setStoryboardTemplate, 'wide'), 'wide 21:9');
  assert.equal(step(setStoryboardRatio, '4:5'), 'vertical 4:5');
  assert.equal(step(setStoryboardTemplate, 'wide'), 'wide undefined');
  assert.equal(step(setStoryboardRatio, '9:16'), 'vertical undefined');
  assert.equal(step(setStoryboardRatio, '1:1'), 'wide 1:1');
  assert.equal(step(setStoryboardTemplate, 'vertical'), 'vertical undefined');
  assert.equal(step(setStoryboardTemplate, 'list'), 'list undefined');
  assert.equal(step(setStoryboardRatio, '1:4'), 'list 1:4');
}
for (const [ratio, cols] of [['4:1', 2], ['2.6:1', 2], ['2.59:1', 3], ['21:9', 3], ['2.39:1', 3], ['4:3', 3], ['1.2:1', 3], ['1.19:1', 4], ['1:1', 4], ['17:20', 4], ['4:5', 5], ['13:20', 5], ['9:16', 6], ['1:4', 6]]) {
  assert.equal(storyboardShape(normalizeStoryboard({ ratio })).cols, cols, `${ratio} has ${cols} across`);
}
assert.deepEqual([4, 5].map(cols => ['1:1', '4:5'].map(ratio => storyboardShape(normalizeStoryboard({ ratio }))).find(s => s.cols === cols).narrow), [false, true]);
for (const ratio of ['21:9', '2.39:1', '4:3', '1:1', '4:5', '1:4', '4:1']) {
  for (const tpl of ['wide', 'vertical', 'list']) {
    // Whatever template it says, a layout has to hold together.
    const sb = { tpl, ratio, scale: 1, shots: shotsOf(11, { camera: 'Wide, slow push in', sec: '12', action: 'Something happens here, and then some more happens.', talk: 'A line.' }) };
    const lay = storyboardLayout(sb, { title: 'T', measure });
    const what = `${tpl} ${ratio}`;
    for (const [i, a] of lay.shots.entries()) {
      near(a.pic.w / a.pic.h, parseRatio(ratio).value, `${what} picture shape`);
      assert.ok(a.x >= 0 && a.x + a.w <= lay.w + 1e-6 && a.y + a.h <= lay.h, `${what} stays inside the frame`);
      assert.ok(a.pic.y + a.pic.h <= a.y + a.h, `${what} picture stays in its shot`);
      for (const b of lay.shots.slice(i + 1)) {
        assert.ok(a.x + a.w <= b.x + 1e-6 || b.x + b.w <= a.x + 1e-6 || a.y + a.h <= b.y + 1e-6 || b.y + b.h <= a.y + 1e-6, `${what}: ${i} and ${b.index} do not overlap`);
      }
    }
    for (const t of lay.texts.filter(x => x.shot)) {
      const s = lay.shots.find(x => x.id === t.shot);
      const w = measure(t.text, `${t.size}px`), left = t.align === 'right' ? t.x - w : t.x;
      assert.ok(left >= s.x - 1e-6 && left + w <= s.x + s.w + 1e-6 && t.y + t.lh <= s.y + s.h + 1e-6, `${what} "${t.text}" fits its shot`);
    }
    if (tpl === 'list') assert.ok(lay.shots[0].pic.h <= 178, `${what} keeps its rows short`);
    // Before the first shot of the second row, and after the last of the first.
    else {
      const [last, next] = [lay.shots[lay.cols - 1], lay.shots[lay.cols]];
      assert.ok(next.y > last.y, `${what} has ${lay.cols} across`);
      assert.equal(storyboardDrop(lay, last.x + last.w - 2, last.y + 20).index, lay.cols);
      const drop = storyboardDrop(lay, next.x + 2, next.y + 20);
      assert.deepEqual([drop.index, drop.bar.h], [lay.cols, next.pic.h]);
      near(drop.bar.x + 1.5, next.x - lay.gap / 2, `${what} marks the gap`);
    }
  }
}
{
  // Boards without a shape are drawn as they were before there was one.
  const at = tpl => { const l = storyboardLayout({ tpl, scale: 1, shots: shotsOf(8, { camera: 'Wide', action: 'Act' }) }, { title: 'T', measure }); return [l.shots[7].x, l.shots[7].y, l.shots[7].pic.w, l.shots[7].pic.h, l.h].map(v => Math.round(v * 100) / 100); };
  assert.deepEqual(at('wide'), [406.67, 632.5, 366.67, 206.25, 921.75]);
  assert.deepEqual(at('vertical'), [212.67, 469.07, 176.67, 314.07, 888.15]);
  assert.deepEqual(at('list'), [20, 897.09, 177.8, 100.01, 1032.1]);
}

/* ---------- hits and drops ---------- */
{
  const sb = { tpl: 'wide', scale: 1, shots: shotsOf(7, { camera: 'Wide', sec: '4', action: 'Act', talk: 'Talk' }) };
  const lay = storyboardLayout(sb, { title: 'T', measure });
  const mid = r => [r.x + r.w / 2, r.y + r.h / 2];
  assert.equal(storyboardHit(lay, 25, 28).zone, 'title');
  assert.equal(storyboardHit(lay, 400, 28).zone, 'frame', 'beside the name is the storyboard, not the name');
  assert.deepEqual(storyboardHit(lay, ...mid(lay.shots[4].pic)), { zone: 'pic', index: 4, id: 's5' });
  for (const field of ['camera', 'action', 'talk']) {
    const t = lay.texts.find(x => x.shot === 's2' && x.field === field);
    assert.equal(storyboardHit(lay, t.x + 2, t.y + 9).field, field, `a click on the ${field} opens the ${field}`);
  }
  assert.equal(storyboardHit(lay, lay.w - 2, lay.h - 2).zone, 'frame');

  assert.equal(storyboardDrop(lay, lay.shots[0].x + 5, lay.shots[0].y + 50).index, 0);
  assert.equal(storyboardDrop(lay, lay.shots[1].x + 5, lay.shots[1].y + 50).index, 1);
  assert.equal(storyboardDrop(lay, lay.shots[2].x + lay.shots[2].w - 5, lay.shots[2].y + 50).index, 3, 'past the last of a row');
  assert.equal(storyboardDrop(lay, lay.w - 5, lay.h - 5).index, 7, 'the free space after the last shot is the end');
  const empty = storyboardDrop(lay, ...mid(lay.shots[4].pic), s => s.id === 's5');
  assert.deepEqual([empty.fill, empty.bar], [4, null], 'an empty shot takes the picture');
  assert.equal(storyboardDrop(lay, ...mid(lay.shots[4].pic)).fill, undefined, 'dragging a shot never fills');

  const list = storyboardLayout({ ...sb, tpl: 'list' }, { title: 'T', measure });
  assert.equal(storyboardDrop(list, 300, list.shots[2].y + 4).index, 2);
  assert.equal(storyboardDrop(list, 300, list.shots[2].y + list.shots[2].h - 4).index, 3);
  assert.equal(storyboardDrop(list, 300, list.h - 1).index, 7);
  for (const f of ['action', 'talk', 'camera', 'sec']) {
    const c = list.shots[3].cells[f];
    assert.equal(storyboardHit(list, c.x + c.w / 2, c.y + 40).field, f, `the ${f} column`);
  }
}
{
  const ids = (from, index) => moveShot(['a', 'b', 'c', 'd'], from, index).join('');
  assert.equal(ids(0, 2), 'bacd');
  assert.equal(ids(0, 4), 'bcda');
  assert.equal(ids(3, 0), 'dabc');
  assert.equal(ids(1, 1), 'abcd');
  assert.equal(ids(1, 2), 'abcd');
  assert.equal(ids(9, 0), 'abcd');
}

/* ---------- pictures fill their frame ---------- */
{
  const full = { l: 0, t: 0, r: 1, b: 1 };
  const shape = (c, w, h) => ((c.r - c.l) * w) / ((c.b - c.t) * h);
  for (const [w, h] of [[1200, 800], [800, 1200], [1000, 1000], [4000, 500]]) {
    for (const aspect of [16 / 9, 9 / 16]) {
      for (const pos of [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }, {}]) {
        const c = coverCrop(full, w, h, aspect, pos);
        near(shape(c, w, h), aspect, `${w}x${h}`);
        assert.ok(c.l >= -1e-9 && c.t >= -1e-9 && c.r <= 1 + 1e-9 && c.b <= 1 + 1e-9);
      }
    }
  }
  const base = { l: 0.2, t: 0.1, r: 0.8, b: 0.9 };
  const c = coverCrop(base, 1000, 1000, 16 / 9);
  assert.ok(c.l >= base.l - 1e-9 && c.r <= base.r + 1e-9 && c.t >= base.t && c.b <= base.b, 'never outside the crop it came with');
  assert.equal(coverSlack(full, 1600, 900, 16 / 9).x, 0);
  assert.ok(coverSlack(full, 800, 1200, 16 / 9).y > 1);
}

/* ---------- drawing ---------- */
{
  const theme = { surface: '#171c27', txt: '#f3f6fb', mut: '#b2bbc8' };
  const colors = storyboardColors(theme, '#5aa2ff');
  for (const v of Object.values(colors)) assert.match(v, /^#[0-9a-f]{6}$/i);
  assert.match(storyboardColors({}, 'red').frame, /^#[0-9a-f]{6}$/, 'a theme without colours still draws');
  const drawn = [];
  const g = new Proxy({}, { get: (t, k) => (k === 'fillText' ? s => drawn.push(s) : k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
  const lay = storyboardLayout({ tpl: 'wide', scale: 1, shots: shotsOf(2) }, { title: '', measure });
  drawStoryboardLayout(g, lay, colors, { hasPicture: () => false });
  assert.deepEqual(drawn, ['2 shots', '1', '2'], 'an export has no prompts in it');
  drawn.length = 0;
  drawStoryboardLayout(g, lay, colors, { hasPicture: () => false, hints: true });
  assert.ok(drawn.includes('Drop an image') && drawn.includes('Add text'));

  drawn.length = 0;
  const told = storyboardLayout({ tpl: 'wide', scale: 1, shots: shotsOf(2, { action: 'Act', talk: 'Talk', sec: '4' }) }, { title: 'T', measure });
  drawStoryboardLayout(g, told, colors, { hints: true, openShot: 's1' });
  assert.deepEqual(drawn, ['T', '2 shots, 0:08', '1', '2', '4 s', 'Act', 'Talk'], 'the open shot shows its number only; the box over it has the words');

  const parts = storyboardViewerParts(lay, colors, 2, id => id === 's1');
  assert.equal(parts.slots.length, 1);
  assert.ok(!parts.texts.some(t => /Add text|Name this/.test(t.s)));

  const payload = buildViewerPayload({
    items: [{ id: 'g', kind: 'group', x: 100, y: 50, w: 2360, h: 900, color: '#5aa2ff', name: 'T' }],
    helpers: { imageRef: () => null, images: [], boundsOf: it => it, groupBox: it => it, groupKids: () => [], storyboard: () => parts },
  });
  assert.equal(payload.items[0].sb, parts);
  assert.equal(payload.bounds.w, 2360 + 96, 'the Viewer frames the whole storyboard, not just its pictures');
}
{
  const sheet = storyboardSheet('', { tpl: 'list', shots: story }, s => (s.id === 'a' ? { img: 0, crop: [0, 0, 1, 1], fx: true } : null));
  assert.equal(sheet.title, 'Storyboard');
  assert.deepEqual(sheet.shots.map(s => s.img), [0, undefined, undefined]);
  assert.equal(sheet.shots[0].fx, 1);
  const shape = sb => { const s = storyboardSheet('', { shots: [], ...sb }, () => null); return [s.cols, s.aspect, s.narrow]; };
  assert.deepEqual(shape({ tpl: 'wide' }), [3, 16 / 9, false]);
  assert.deepEqual(shape({ tpl: 'vertical' }), [6, 9 / 16, true]);
  assert.deepEqual(shape({ tpl: 'list' }), [1, 16 / 9, false]);
  assert.deepEqual(shape({ tpl: 'vertical', ratio: '4:5' }), [5, 4 / 5, true]);
}

/* ---------- the board knows it is content ---------- */
{
  const items = [{ id: 'g', kind: 'group', sb: true, x: -10, y: 0, w: 500, h: 700 }, { id: 'p', kind: 'group', x: 0, y: 0, w: 9000, h: 9000 }, { id: 'i', groupId: 'g', x: 20, y: 60, w: 100, h: 50 }];
  const index = createSpatialIndex({ items: () => items, bounds: it => it, isGroup: it => it.kind === 'group', ownBounds: it => (it.sb ? it : null) });
  assert.deepEqual(index.contentBounds(), { x: -10, y: 0, w: 500, h: 700 }, 'a storyboard counts, a plain group does not');
  assert.deepEqual(index.queryRect(0, 0, 500, 700).map(it => it.id), ['i'], 'and it is still not a hit candidate');
}

/* ---------- wiring in the app ---------- */
const html = await read('../index.html');
const fn = name => {
  const at = html.indexOf(`function ${name}(`);
  assert.ok(at > 0, `${name} exists`);
  const end = html.indexOf('\n}\n', at);
  assert.ok(end > at, `${name} ends`);
  return html.slice(at, end);
};
// Losing any one of these would let an ordinary board gesture damage a storyboard.
assert.match(fn('normalizeItem'), /storyboard: normalizeStoryboard\(it\.storyboard\)/, 'saved with the board');
assert.match(fn('removeItemFromGroup'), /!remaining\.length && !isStoryboard\(group\)/, 'an emptied storyboard stays');
assert.match(fn('deleteItemsByIds'), /!childrenOfGroup\(gid\)\.length && !isStoryboard\(g\)/);
assert.match(fn('findDropTargetGroup'), /!storyboardOf\(it\)/, 'a storyboard dropped on a group keeps its pictures');
assert.match(fn('ungroupGroup'), /isStoryboard\(group\)/);
assert.match(fn('createGroupFromSelection'), /!storyboardOf\(it\)/);
assert.match(fn('drawBoardItem'), /isStoryboard\(it\)\) \{ drawStoryboard\(g, it\)/, 'in PNG exports, copies and previews');
assert.match(html, /isStoryboard\(i\) \|\| childrenOfGroup\(i\.id\)\.length > 0/, 'an empty one survives the clean-up after a drag');

/* ---------- audio on shots ---------- */
{
  const clips = n => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, name: `A rather long name for take ${i}.mp3`, secs: 12 }));
  assert.equal('audio' in createShot('s', {}), false, 'a shot without audio keeps its old shape');
  assert.equal('audio' in createShot('s', { audio: [{ name: 'no id' }] }), false);
  assert.deepEqual(createShot('s', { audio: clips(1) }).audio, clips(1));
  assert.deepEqual(normalizeStoryboard({ shots: [{ id: 's', audio: clips(9) }] }).shots[0].audio, clips(4), 'four at most');
  assert.equal(shotListText('T', [createShot('s', { talk: 'Hi.', audio: [{ id: 'a', name: 'vo.mp3', secs: 12 }, { id: 'b', name: 'hum.ogg' }] })]),
    'T (1 shot)\n\n1\nDialogue: "Hi."\nAudio: vo.mp3 (0:12)\nAudio: hum.ogg');
  for (const tpl of ['wide', 'vertical', 'list']) {
    const shots = shotsOf(7, { action: 'Act', talk: 'Talk' });
    const plain = storyboardLayout({ tpl, scale: 1, shots }, { title: 'T', measure });
    assert.deepEqual(plain.clips, []);
    assert.equal('clips' in storyboardViewerParts(plain, storyboardColors({}, '#5aa2ff'), 1), false);
    const withAudio = shots.map((s, i) => (i === 1 ? createShot(s.id, { ...s, audio: clips(4) }) : s));
    const lay = storyboardLayout({ tpl, scale: 1, shots: withAudio }, { title: 'T', measure });
    const shot = lay.shots[1];
    assert.equal(lay.clips.length, 4);
    assert.ok(shot.h > plain.shots[1].h, `${tpl} makes room`);
    const talk = lay.texts.find(t => t.shot === 's2' && t.field === 'talk');
    for (const [i, c] of lay.clips.entries()) {
      assert.ok(c.x >= shot.x && c.x + c.w <= shot.x + shot.w && c.y + c.h <= shot.y + shot.h, `${tpl} line ${i} is inside its shot`);
      assert.ok(c.y >= talk.y + talk.lh, 'under the dialogue');
      if (i) assert.ok(c.y >= lay.clips[i - 1].y + lay.clips[i - 1].h);
      const [name, time] = lay.texts.filter(t => t.field === 'audio').slice(i * 2, i * 2 + 2);
      assert.equal(time.text, '0:12');
      assert.ok(name.x + measure(name.text, '12.5px') <= time.x - measure(time.text, '12.5px'), `${tpl} the name stops before the length`);
      assert.deepEqual(storyboardHit(lay, c.icon.x + 7, c.icon.y + 7), { zone: 'play', index: 1, id: 's2', clip: c.id });
      assert.equal(storyboardHit(lay, c.x + c.w - 4, c.y + 8).zone, 'clip');
    }
    if (tpl === 'list') assert.ok(lay.clips.every(c => Math.abs(c.x - shot.cells.talk.x - 5) < 1e-6), 'in the Dialogue column');
    assert.equal(nearestShot(lay, shot.x + 5, shot.y + 5).id, 's2');
    assert.equal(nearestShot(lay, -500, -500).id, 's1');
    const parts = storyboardViewerParts(lay, storyboardColors({}, '#5aa2ff'), 1);
    assert.equal(parts.clips.length, 4);
    assert.ok(parts.texts.some(t => t.s === '0:12'));
    assert.deepEqual(storyboardSheet('T', { tpl, shots: withAudio }, () => null).shots[1].audio[0], `${clips(1)[0].name} (0:12)`);
  }
  assert.equal(nearestShot(storyboardLayout({ tpl: 'wide', scale: 1, shots: [] }, { title: '', measure }), 5, 5), null);
}

console.log('storyboard: ok');
