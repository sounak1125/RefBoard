import assert from 'node:assert/strict';
import { AUDIO_MAX_BYTES } from './audio-clips.mjs';
import {
  audibleAt, bendFrom, bendPoint, clampView, clipName, columnsOf, cutOut, EDIT_LIMITS, editProblem, editTime, fadeLevel, fadeSpans, isUntouched,
  isZoomed, keepOnly, keptIn, lengthOf, levelAt, levelCurve, longestWav, loudnessOf, MIN_KEEP, MIN_VIEW, newEdit, piecesOf, playPlan, putBack,
  renderWav, replacedName, sampleRateOf, saveProblem, setBend, setFade, ticksFor, toEdit, toSource, trimTo, viewAround, wavBytesFor, wholeView,
} from './audio-edit.mjs';

const near = (a, b, by = 1e-6, what = '') => assert.ok(Math.abs(a - b) <= by, `${what} ${a} is not ${b}`);
const nearAll = (a, b, by = 1e-6) => { assert.equal(a.length, b.length, JSON.stringify(a)); a.flat().forEach((v, i) => near(v, b.flat()[i], by)); };

/* ---------- trimming and cutting ---------- */
const whole = newEdit(20);
assert.ok(isUntouched(whole, 20));
assert.equal(lengthOf(whole), 20);
const cut = cutOut(whole, [5, 8]);
nearAll(piecesOf(cut), [[0, 5], [8, 20]]);
assert.equal(lengthOf(cut), 17);
assert.ok(isUntouched(whole, 20), 'an edit is replaced, never changed');
assert.ok(!isUntouched(cut, 20));
nearAll(cutOut(cut, [7, 10]).cuts, [[5, 10]], 1e-9);
nearAll(cutOut(cut, [1, 2]).cuts, [[1, 2], [5, 8]]);
nearAll(cutOut(cutOut(cut, [1, 2]), [0.5, 12]).cuts, [[0.5, 12]]);
assert.deepEqual(putBack(cut, cut.cuts[0]).cuts, []);
nearAll(piecesOf(cutOut(whole, [0, 3])), [[3, 20]]);
nearAll(piecesOf(cutOut(whole, [15, 20])), [[0, 15]]);
assert.equal(cutOut(whole, [0, 20]), null, 'not everything');
assert.equal(cutOut({ ...whole, a: 4, b: 5 }, [4.01, 4.99]), null, 'nor nearly everything');

nearAll(piecesOf(keepOnly(cut, [4, 9])), [[4, 5], [8, 9]]);
assert.equal(keepOnly(cut, [5.5, 7]), null, 'a part that is already out cannot be kept');
assert.equal(keepOnly(cut, [6, 7.9]), null);
const faded = setFade(setFade(cut, 'fi', 2), 'fo', 3);
assert.deepEqual([keepOnly(faded, [0, 10]).fi, keepOnly(faded, [0, 10]).fo], [2, 0], 'a fade goes with the end it was made for');
assert.deepEqual([keepOnly(faded, [3, 20]).fi, keepOnly(faded, [3, 20]).fo], [0, 3]);
nearAll(keptIn(cut, [4, 9]), [[4, 5], [8, 9]]);
assert.deepEqual(keptIn(cut, [6, 7]), []);

assert.equal(trimTo(whole, 'a', -5, 20).a, 0);
assert.equal(trimTo(whole, 'b', 50, 20).b, 20);
assert.equal(trimTo(whole, 'a', 30, 20), whole, 'the ends do not cross');
assert.ok(lengthOf(trimTo(whole, 'a', 20 - MIN_KEEP - 0.01, 20)) >= MIN_KEEP);
const short = trimTo(faded, 'b', 4, 20);
assert.ok(short.fi + short.fo <= lengthOf(short) + 1e-9, 'fades give way when the sound gets short');

/* ---------- the two clocks ---------- */
assert.equal(toSource(cut, 5), 5);
assert.equal(toSource(cut, 6), 9);
assert.equal(toSource(cut, 99), 20);
assert.equal(toEdit(cut, 9), 6);
assert.equal(toEdit(cut, 6), 5, 'inside a cut is where it closes');
for (const t of [0, 1.5, 4.99, 5.01, 12, 17]) near(toEdit(cut, toSource(cut, t)), t, 1e-9);
assert.equal(audibleAt(cut, 6), 8);
assert.equal(audibleAt(cut, 3), 3);
assert.equal(audibleAt({ ...cut, a: 2, b: 15 }, 19), 15);

/* ---------- fades ---------- */
for (const b of [-0.95, -0.5, 0, 0.6, 0.95]) {
  assert.equal(fadeLevel(0, b), 0);
  assert.equal(fadeLevel(1, b), 1);
  let last = 0;
  for (let i = 1; i <= 200; i++) { const v = fadeLevel(i / 200, b); assert.ok(v >= last - 1e-12 && v <= 1, `bend ${b} only rises`); last = v; }
  const [u, v] = bendPoint(b);
  near(fadeLevel(u, b), v, 1e-9, 'the curve goes through its own handle');
  near(bendFrom(u, v), b, 1e-9, 'and the handle gives the bend back');
}
near(fadeLevel(0.3, 0), 0.3);
assert.ok(fadeLevel(0.3, 0.6) > 0.45 && fadeLevel(0.3, -0.6) < 0.15, 'a bend is a real bend, not a near-straight line');
assert.equal(setBend(whole, 'bi', 7).bi, 0.95);
const f = setFade(setFade(whole, 'fi', 4), 'fo', 30);
assert.deepEqual([f.fi, f.fo], [4, 16], 'two fades share the length there is');
assert.equal(setFade(whole, 'fi', 0.01).fi, 0);
near(levelAt(f, 0), 0); near(levelAt(f, 4), 1, 1e-9); near(levelAt(f, 20), 0);
const curve = levelCurve(faded, 0, 2, 5);
assert.ok(curve instanceof Float32Array);
near(curve[2], fadeLevel(0.5, faded.bi), 1e-6);
nearAll(fadeSpans(faded, 0, 17), [[0, 2], [14, 17]]);
nearAll(fadeSpans(faded, 1, 15), [[1, 2], [14, 15]]);
assert.deepEqual(fadeSpans(faded, 5, 9), []);

/* ---------- playing ---------- */
assert.deepEqual(playPlan(cut, 0, 17), [{ when: 0, offset: 0, secs: 5 }, { when: 5, offset: 8, secs: 12 }]);
assert.deepEqual(playPlan(cut, 4, 7), [{ when: 0, offset: 4, secs: 1 }, { when: 1, offset: 8, secs: 2 }]);
assert.deepEqual(playPlan(cut, 6, 7), [{ when: 0, offset: 9, secs: 1 }]);

/* ---------- the file ---------- */
const RATE = 8000, left = new Float32Array(20 * RATE).fill(0.5), right = new Float32Array(20 * RATE).fill(-2);
const read = buffer => {
  const v = new DataView(buffer), text = at => String.fromCharCode(...new Uint8Array(buffer, at, 4));
  assert.deepEqual([text(0), text(8), text(12), text(36)], ['RIFF', 'WAVE', 'fmt ', 'data']);
  assert.equal(v.getUint32(4, true), buffer.byteLength - 8);
  assert.equal(v.getUint32(40, true), buffer.byteLength - 44);
  const channels = v.getUint16(22, true), rate = v.getUint32(24, true), pcm = new Int16Array(buffer, 44);
  assert.equal(v.getUint32(28, true), rate * channels * 2);
  return { channels, rate, frames: pcm.length / channels, at: (secs, c = 0) => pcm[Math.round(secs * rate) * channels + c] / 32767 };
};
let wav = read(await renderWav([left, right], RATE, faded));
assert.deepEqual([wav.channels, wav.rate, wav.frames], [2, RATE, 17 * RATE]);
near(wav.at(10), 0.5, 1e-3);
near(wav.at(10, 1), -1, 1e-3, 'too loud is held at full, not wrapped round');
for (const t of [0, 0.3, 1, 1.7]) near(wav.at(t), 0.5 * fadeLevel(t / 2, faded.bi), 2e-3, `faded in at ${t}`);
for (const t of [14.2, 15.5, 16.9]) near(wav.at(t), 0.5 * fadeLevel((17 - t) / 3, faded.bo), 2e-3, `faded out at ${t}`);
assert.ok(Math.abs(wav.at(5)) < 0.02, 'a join is eased, so it does not click');
near(wav.at(5.01), 0.5, 1e-3);
near(wav.at(4.99), 0.5, 1e-3);
wav = read(await renderWav([left], RATE, faded, { pieces: keptIn(faded, [4, 9]), faded: false }));
assert.deepEqual([wav.channels, wav.frames], [1, 2 * RATE]);
near(wav.at(0.5), 0.5, 1e-3);
wav = read(await renderWav([left], RATE, whole));
near(wav.at(0), 0.5, 1e-3, 'the sound keeps its own start');
let rests = 0;
await renderWav([new Float32Array(3 << 20)], 48000, newEdit((3 << 20) / 48000), { rest: async () => { rests++; } });
assert.equal(rests, 3, 'a long one lets the page breathe');

assert.equal(wavBytesFor(60, 48000, 2), 44 + 60 * 48000 * 4);
assert.equal(saveProblem(60, 48000, 2), '');
assert.equal(saveProblem(600, 48000, 2), 'That is too long to save. Keep 9:06 or less.');
assert.ok(wavBytesFor(Math.floor(longestWav(48000, 2)), 48000, 2) <= AUDIO_MAX_BYTES);

/* ---------- opening ---------- */
assert.equal(editProblem('a.mp3', 9e7, 200), '');
assert.equal(editProblem('Talk.mp3', 5e6, 2530), 'RefBoard can edit audio up to 15 minutes long. Talk.mp3 is 42:10.');
assert.equal(editProblem('a.mp3', EDIT_LIMITS.unknownBytes, 0), '');
assert.match(editProblem('a.mp3', EDIT_LIMITS.unknownBytes + 1, 0), /too big to tell/);
const bytes = (...parts) => Uint8Array.from(parts.flatMap(p => (typeof p === 'string' ? [...p].map(c => c.charCodeAt(0)) : p)));
const le = n => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];
assert.equal(sampleRateOf(new Uint8Array(await renderWav([left], 22050, newEdit(1)))), 22050);
assert.equal(sampleRateOf(bytes('RIFF', le(0), 'WAVE', 'LIST', le(3), [1, 2, 3, 0], 'fmt ', le(16), [1, 0, 2, 0], le(44100), le(0), [4, 0, 16, 0])), 44100, 'past another chunk');
assert.equal(sampleRateOf(bytes('fLaC', new Array(14).fill(0), [0x0a, 0xc4, 0x42, 0xf0], new Array(20).fill(0))), 44100);
assert.equal(sampleRateOf(bytes('OggS', new Array(22).fill(0), [1, 30], [1], 'vorbis', le(0), [2], le(32000), new Array(20).fill(0))), 32000);
assert.equal(sampleRateOf(bytes('ID3', [4, 0, 0, 0, 0, 0, 10], new Array(10).fill(0), [0xff, 0xfb, 0x90, 0x64], new Array(40).fill(0))), 44100, 'past the tags of an MP3');
assert.equal(sampleRateOf(bytes([0xff, 0xfb, 0x94, 0x64], new Array(40).fill(0))), 48000);
assert.equal(sampleRateOf(bytes('RIFF', le(0), 'WAVE', 'fmt ', le(16), [1, 0, 2, 0], le(192000), le(0), [4, 0, 16, 0])), 48000, 'more than a page can take');
/* An M4A's compressed sound is full of bytes that look like the start of an MP3. */
const be = n => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const box = (name, body) => bytes(be(body.length + 8), name, [...body]);
const m4a = (rate, late) => {
  const entry = bytes(be(80), 'mp4a', new Array(24).fill(0), [rate >> 8, rate & 255, 0, 0], new Array(40).fill(0));
  const moov = box('moov', bytes(new Array(60).fill(0), [...entry])), mdat = box('mdat', bytes(new Array(50).fill(0), [0xff, 0xfb, 0x98, 0x64], new Array(50).fill(0)));
  return bytes([...box('ftyp', bytes('M4A ', new Array(8).fill(0)))], ...(late ? [[...mdat], [...moov]] : [[...moov], [...mdat]]));
};
assert.equal(sampleRateOf(m4a(44100, false)), 44100);
assert.equal(sampleRateOf(m4a(44100, true)), 44100, 'the description can be at the end');
assert.equal(sampleRateOf(m4a(22050, true)), 48000, 'half rates are not believed');
assert.equal(sampleRateOf(bytes([0xff, 0xf1, 0x50, 0x80], new Array(40).fill(0))), 44100, 'plain AAC');
for (const odd of [new Uint8Array(0), bytes('hello'), bytes([0, 0, 0, 24], 'ftypM4A ', new Array(40).fill(0)), bytes([0x1a, 0x45, 0xdf, 0xa3], new Array(20).fill(0), [0xff, 0xfb, 0x98, 0x64], new Array(40).fill(0))]) assert.equal(sampleRateOf(odd), 48000);

assert.equal(clipName('Song.mp3'), 'Song (clip 1).wav');
assert.equal(clipName('Song.mp3', ['song (CLIP 1).wav', 'Song (clip 3).wav']), 'Song (clip 2).wav');
assert.equal(clipName('Song (clip 2).wav', ['Song (clip 1).wav', 'Song (clip 2).wav']), 'Song (clip 3).wav', 'a clip of a clip does not pile up');
assert.equal(clipName(''), 'audio (clip 1).wav');
assert.equal(replacedName('Take 1.5 final.m4a'), 'Take 1.5 final.wav');

/* ---------- drawing and the timeline ---------- */
const spike = new Float32Array(10 * RATE); spike[4 * RATE] = 0.5; spike[8 * RATE] = -0.25;
const sound = loudnessOf([spike]);
for (const [v0, v1, cols] of [[0, 10, 100], [3.9, 4.1, 100]]) {
  const c = columnsOf(sound, RATE, v0, v1, cols), i = Math.floor((4 - v0) / (v1 - v0) * cols + 1e-9);
  near(c[i], 1, 1e-6, 'the loudest moment is full height, where it is');
  assert.ok(c[Math.max(0, i - 3)] === 0 && c[i + 3] === 0, `and only there at ${v0} to ${v1}`);
}
near(columnsOf(sound, RATE, 0, 10, 100)[80], 0.5);
assert.ok(columnsOf(loudnessOf([new Float32Array(900)]), RATE, -1, 1, 40).every(v => v === 0), 'silence, and outside the sound');

const [lo, hi] = wholeView(20);
assert.ok(lo < 0 && hi > 20);
assert.ok(!isZoomed([lo, hi], 20) && isZoomed([5, 9], 20));
nearAll([clampView([-50, 90], 20)], [[lo, hi]]);
let [v0, v1] = clampView([7, 7.001], 20);
near(v1 - v0, MIN_VIEW); near((v0 + v1) / 2, 7.0005);
[v0, v1] = viewAround([18, 20], 20);
assert.ok(v0 < 18 && v1 >= 20 && v1 <= hi + 1e-9);
for (const view of [wholeView(0.2), wholeView(4), wholeView(20), wholeView(900), [7, 7.3], [610, 640]]) {
  const secs = view[1] > 100 ? 900 : Math.max(0.2, view[1]);
  const ticks = ticksFor(view, secs);
  assert.ok(ticks.length >= 2 && ticks.length <= 10, `${view} has ${ticks.length} marks`);
  assert.equal(new Set(ticks.map(t => t.label)).size, ticks.length, `no label twice: ${ticks.map(t => t.label)}`);
}
assert.equal(editTime(65.25), '1:05.3');
assert.equal(editTime(59.96), '1:00.0');
assert.equal(editTime(7.25, 2), '0:07.25');

console.log('AUDIO_EDIT_OK');
