#!/usr/bin/env node
/**
 * NEW YEAR GIFT, RefBoard 2.6.0 only.
 *
 * First, the promise: it is gone in the next release. This fails as soon as
 * package.json moves past the gift's version while any of it is still here, and
 * says where all of it is. Then: who gets it, and that the game can be played.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import gift from './new-year-gift.js';
import { GROUND, PANEL_W, canWrite, drawGift, textWidth, write } from './new-year-art.mjs';
import { GAP, MONTHS, STRIDE, TAG_W, createRun, drawTag, tagFor, tagLine } from './new-year-run.mjs';

const { GIFT_VERSION, giftStateFor, storeWithGift, storeAfterGift } = gift;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = name => readFileSync(path.join(root, name), 'utf8').replace(/\r\n/g, '\n');

/* ---------- one version only ---------- */

const MARK = /new[-_ ]?year|--gift|\bgift/i;
const mentions = [
  ...['main.js', 'preload.js', 'index.html', 'package.json', '.github/workflows/ci.yml'],
  ...readdirSync(path.join(root, 'scripts')).filter(name => /\.(?:mjs|cjs|js)$/.test(name)).map(name => `scripts/${name}`),
].flatMap(name => {
  if (/new-year/.test(name)) return [`delete ${name}`];
  const lines = read(name).split('\n').flatMap((line, i) => (MARK.test(line) ? [i + 1] : []));
  return lines.length ? [`edit   ${name} around line ${lines.filter((line, i) => !(line - lines[i - 1] < 12)).join(', ')}`] : [];
});
const parts = version => version.split('.').map(Number);
const isPast = (version, limit) => {
  const [a, b] = [parts(version), parts(limit)];
  const i = a.findIndex((n, at) => n !== b[at]);
  return i !== -1 && a[i] > b[i];
};
assert.equal(isPast('2.6.1', '2.6.0'), true);
assert.equal(isPast('2.10.0', '2.6.0'), true);
assert.equal(isPast('2.6.0', '2.6.0'), false);
assert.equal(isPast('2.5.9', '2.6.0'), false);
const { version } = JSON.parse(read('package.json'));
assert.ok(!isPast(version, GIFT_VERSION),
  `The New Year gift was for ${GIFT_VERSION} only and this is ${version}. Take it out:\n  ${mentions.join('\n  ')}`);
for (const place of ['main.js', 'preload.js', 'index.html', 'package.json', '.github/workflows/ci.yml']) {
  assert.ok(mentions.some(line => line.includes(` ${place} around`)), `the removal list knows about ${place}`);
}

/* ---------- who gets it ---------- */

const V = GIFT_VERSION;
const wrapped = storeWithGift({ lastSeenVersion: '2.5.0', badges: [] }, V, true);
assert.deepEqual(wrapped, { lastSeenVersion: '2.5.0', badges: [], newYearGift: { version: V, state: 'wrapped' } }, 'an update brings the box, and the rest of the store stays');
assert.equal(storeWithGift({}, V, false), null, 'a fresh install gets none');
assert.equal(storeWithGift({ lastSeenVersion: '2.5.0' }, '2.6.1', true), null, 'nor does the next version');
assert.equal(storeWithGift({ lastSeenVersion: '2.4.0' }, '2.5.0', true), null, 'nor the one before');
assert.equal(giftStateFor(wrapped, V), 'wrapped');
assert.equal(giftStateFor(wrapped, '2.6.1'), null, 'a gift left in the store shows nothing in the next version');
assert.equal(giftStateFor({}, V), null);
assert.equal(giftStateFor({ newYearGift: { version: V, state: 'nonsense' } }, V), null);
const tucked = storeAfterGift(wrapped, V, 'tucked');
const opened = storeAfterGift(tucked, V, 'opened');
assert.equal(giftStateFor(tucked, V), 'tucked');
assert.equal(giftStateFor(opened, V), 'opened');
assert.equal(storeWithGift(opened, V, true), null, 'the next launch does not wrap it again');
assert.equal(storeAfterGift(opened, V, 'tucked'), null, 'and an opened gift never goes back');
assert.equal(storeAfterGift(wrapped, V, 'nonsense'), null);
assert.equal(storeAfterGift({}, V, 'opened'), null, 'nobody without a gift can open one');

/* ---------- the game ---------- */

const DT = 1 / 120;
/** Plays a run: jumps `lead` pixels before each obstacle and `edge` before each
    gap, holding the button for `hold` seconds. */
function play({ lead, edge = 12, hold, limit = 40 }) {
  const heard = {};
  let done = false;
  const run = createRun({ onSound: name => { heard[name] = (heard[name] || 0) + 1; }, onDone: () => { done = true; } });
  run.press(true);
  run.press(false);
  let time = 0;
  let down = 0;
  while (!done && time < limit) {
    const month = Math.floor(run.x / STRIDE);
    const at = run.x - month * STRIDE;
    const near = MONTHS[month].obstacles.some(x => x > at && x - at < lead)
      || (month < MONTHS.length - 1 && at <= PANEL_W && PANEL_W - at < edge);
    if (run.y === 0 && down <= 0 && near) { run.press(true); down = hold; }
    down -= DT;
    if (down <= 0) run.press(false);
    run.step(DT);
    time += DT;
  }
  return { run, heard, done, time };
}
for (const hold of [0.05, 0.2, 0.4]) {
  for (const lead of [16, 20, 24]) {
    const { run, done, time, heard } = play({ lead, hold });
    assert.ok(done && run.takes === 1, `pressing ${lead}px early and holding ${hold}s is a clean run (${run.takes} takes)`);
    assert.ok(time > 15 && time < 25, `of about 20 seconds (${time.toFixed(1)})`);
    assert.equal(heard.win, 1);
  }
}
for (const lead of [28, 32]) assert.equal(play({ lead, hold: 0.2 }).run.takes, 1, `a normal press ${lead}px early still clears it`);
{
  const { run } = play({ lead: 20, hold: 0.2 });
  assert.equal(run.stars.size, run.starCount, 'a clean run can take every star');
}
// Gaps are wider than a foot's forgiveness, and no two obstacles are too close.
assert.ok(GAP > 20);
for (const { obstacles } of MONTHS) {
  obstacles.forEach((x, i) => assert.ok(x - (obstacles[i - 1] ?? 0) >= 70 && PANEL_W - x >= 70, `room to land around ${x}`));
}
{ // Doing nothing: retakes from the start of the same shot, for ever, and no worse.
  const run = createRun();
  for (let i = 0; i < 240; i++) run.step(DT);
  assert.equal(run.x, 16, 'it waits for the first press');
  run.press(true);
  run.press(false);
  for (let i = 0; i < 120 * 12; i++) run.step(DT);
  assert.ok(run.takes > 3 && run.x < STRIDE && !run.done, 'nobody is thrown out for missing');
  run.pause();
  const { x, takes } = run;
  for (let i = 0; i < 120; i++) run.step(DT);
  assert.deepEqual([run.x, run.takes], [x, takes], 'paused is paused');
}
assert.deepEqual([1, 2, 3, 4, 30].map(tagFor),
  ['One-take wonder', 'Second-take pro', 'Second-take pro', 'Director of happy accidents', 'Director of happy accidents']);

/* ---------- drawing ---------- */

let drawn = 0;
const stub = new Proxy({}, {
  get: (_, key) => (key === 'fillRect' ? (...at) => { drawn++; assert.ok(at.every(Number.isFinite), `fillRect(${at})`); } : () => {}),
  set: () => true,
});
const makeCanvas = () => ({ getContext: () => stub });
{
  const run = createRun();
  run.press(true);
  for (let month = 0; month < MONTHS.length; month++) {
    run.x = month * STRIDE + 60;
    run.camera = run.x - 86;
    run.time = 3.7 * month;
    drawn = 0;
    run.draw(stub);
    assert.ok(drawn > 500, `${MONTHS[month].name} draws`);
  }
  drawTag(stub, run, makeCanvas);
  drawGift(stub, 160, 120, { open: 0.5 });
}
// The font is hand made, so every word it is asked for must be in it.
const words = [
  ...MONTHS.flatMap(month => [month.name, month.caption]), ...[1, 2, 4].map(tagFor),
  tagLine({ stars: new Set(), starCount: 17, takes: 1 }), tagLine({ stars: new Set(), starCount: 17, takes: 23 }),
  'Happy New Year!', 'A gift for you', 'My RefBoard tag for 2026', 'Press Space or click to jump', 'Hold to jump higher',
  'Paused', 'Space or click to carry on', '0123456789',
];
for (const word of words) assert.ok(canWrite(word), `"${word}" can be written`);
for (const month of MONTHS) assert.ok(24 + textWidth(month.caption) <= PANEL_W, `"${month.caption}" fits under its shot`);
for (const takes of [1, 2, 4]) assert.ok(textWidth(tagFor(takes), 2) <= TAG_W - 40, `"${tagFor(takes)}" fits on the tag`);
write(stub, 'é', 0, 0);
assert.equal(GROUND, 104);

console.log(`new year gift ok (${GIFT_VERSION} only, this is ${version})`);
