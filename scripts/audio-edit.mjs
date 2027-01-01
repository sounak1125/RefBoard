/**
 * Cutting, trimming and fading a sound: everything about an edit that can be
 * worked out without a page, so the tests can run it in Node. The panel itself
 * is scripts/audio-editor.mjs.
 *
 * An edit never touches the sound. It is a small record over it:
 *
 *   { a, b,            the part kept, in seconds of the sound
 *     cuts: [[x, y]],  parts taken out of it, in order and apart
 *     fi, fo,          how long it fades in and out, in seconds
 *     bi, bo }         how each fade bends, -1 to 1
 *
 * Two clocks: "source" seconds are places in the sound as it came, "edit"
 * seconds are places in what is left of it, with the cuts closed up.
 */
import { AUDIO_MAX_BYTES } from './audio-clips.mjs';

const MB = 1024 * 1024;

/* An open sound is held uncompressed, about 23 MB a minute in stereo. A file
   that does not say how long it is can only be judged by its size. */
export const EDIT_LIMITS = Object.freeze({ secs: 15 * 60, unknownBytes: 15 * MB });
/** The shortest sound an edit may leave, and the shortest selection, in seconds. */
export const MIN_KEEP = 0.1;
export const MIN_SELECTION = 0.03;
/** The closest the timeline zooms in. */
export const MIN_VIEW = 0.3;
/* Each side of a join eases over this long, or it would click. */
const SOFT_SECS = 0.004;
/* Pieces shorter than this are left over from rounding, not meant. */
const SLIVER = 0.005;
export const DEFAULT_BEND = 0.6;
const MAX_BEND = 0.95;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/* ---------------- the edit ---------------- */

export const newEdit = secs => ({ a: 0, b: secs, cuts: [], fi: 0, fo: 0, bi: DEFAULT_BEND, bo: DEFAULT_BEND });

export const isUntouched = (e, secs) => e.a <= 0 && e.b >= secs && !e.cuts.length && !e.fi && !e.fo;

/** What is left, as [from, to] in source seconds. */
export function piecesOf(e) {
  let out = [[e.a, e.b]];
  for (const [x, y] of e.cuts) {
    out = out.flatMap(([p, q]) => (y <= p || x >= q ? [[p, q]] : [[p, x], [y, q]]));
  }
  return out.filter(([p, q]) => q - p > SLIVER);
}

export const lengthOf = e => piecesOf(e).reduce((sum, [p, q]) => sum + q - p, 0);

/** Edit seconds to source seconds. */
export function toSource(e, t) {
  const pieces = piecesOf(e);
  let left = Math.max(0, t);
  for (const [p, q] of pieces) {
    if (left <= q - p) return p + left;
    left -= q - p;
  }
  return pieces.length ? pieces[pieces.length - 1][1] : e.a;
}

/** Source seconds to edit seconds; a place inside a cut counts as where it closes. */
export function toEdit(e, t) {
  let sum = 0;
  for (const [p, q] of piecesOf(e)) {
    if (t < p) break;
    sum += Math.min(t, q) - p;
  }
  return sum;
}

/** The nearest place that can be heard: from inside a cut, where the sound goes on. */
export function audibleAt(e, t) {
  const pieces = piecesOf(e);
  for (const [p, q] of pieces) if (t <= q) return Math.max(p, t);
  return pieces.length ? pieces[pieces.length - 1][1] : e.a;
}

/** The parts of a selection that are still there. */
export const keptIn = (e, [x, y]) => piecesOf(e)
  .map(([p, q]) => [Math.max(p, x), Math.min(q, y)])
  .filter(([p, q]) => q - p > SLIVER);

/* A fade can never be longer than what is left for it. */
function withFades(e) {
  const all = lengthOf(e);
  const fi = clamp(e.fi, 0, all);
  return { ...e, fi, fo: clamp(e.fo, 0, all - fi) };
}

/** Moves one end. The other end, and the shortest length, stop it. */
export function trimTo(e, side, t, secs) {
  const next = side === 'a' ? { ...e, a: clamp(t, 0, e.b) } : { ...e, b: clamp(t, e.a, secs) };
  return lengthOf(next) < MIN_KEEP ? e : withFades(next);
}

/** Takes a selection out, or null when that would leave nothing. */
export function cutOut(e, [x, y]) {
  let next;
  if (x <= e.a + SLIVER) next = { ...e, a: clamp(y, e.a, e.b) };
  else if (y >= e.b - SLIVER) next = { ...e, b: clamp(x, e.a, e.b) };
  else {
    let [from, to] = [x, y];
    const apart = e.cuts.filter(([p, q]) => {
      if (q < from || p > to) return true;
      from = Math.min(from, p);
      to = Math.max(to, q);
      return false;
    });
    next = { ...e, cuts: [...apart, [from, to]].sort((m, n) => m[0] - n[0]) };
  }
  return lengthOf(next) < MIN_KEEP ? null : withFades(next);
}

/** Keeps a selection and drops the rest. A fade goes with the end it was made for. */
export function keepOnly(e, sel) {
  const kept = keptIn(e, sel);
  if (!kept.length) return null;
  const a = kept[0][0], b = kept[kept.length - 1][1];
  const next = { ...e, a, b, fi: a > e.a ? 0 : e.fi, fo: b < e.b ? 0 : e.fo, cuts: e.cuts.filter(([x, y]) => y > a && x < b) };
  return lengthOf(next) < MIN_KEEP ? null : withFades(next);
}

export const putBack = (e, cut) => ({ ...e, cuts: e.cuts.filter(c => c !== cut) });

export function setFade(e, side, secs) {
  const other = side === 'fi' ? e.fo : e.fi;
  const v = clamp(secs, 0, Math.max(0, lengthOf(e) - other));
  return { ...e, [side]: v < 0.03 ? 0 : Math.round(v * 100) / 100 };
}
export const setBend = (e, side, bend) => ({ ...e, [side]: clamp(bend, -MAX_BEND, MAX_BEND) });

/* ---------------- fades ---------------- */

/**
 * How loud a fade is, 0 to 1, a fraction `u` of the way in. It is a curve from
 * silence to full pulled towards one point: a bend above 0 rises early, below 0
 * late, 0 is a straight line. What is drawn and what is heard both come from
 * here.
 */
export function fadeLevel(u, bend) {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const cx = 0.5 - bend / 2, k = 1 - 2 * cx;
  const t = Math.abs(k) < 1e-6 ? u : (Math.sqrt(cx * cx + k * u) - cx) / k;
  return 2 * (1 - t) * t * (0.5 + bend / 2) + t * t;
}
/** The middle of the curve, where it is held to bend it: [along, level]. */
export const bendPoint = bend => [0.5 - bend / 4, 0.5 + bend / 4];
/** The bend that puts the middle of the curve nearest a point. */
export const bendFrom = (u, level) => clamp(2 * (level - u), -MAX_BEND, MAX_BEND);

/** How loud the edit is at an edit second. `all` is its length. */
export function levelAt(e, t, all = lengthOf(e)) {
  return Math.min(e.fi > 0 ? fadeLevel(t / e.fi, e.bi) : 1, e.fo > 0 ? fadeLevel((all - t) / e.fo, e.bo) : 1);
}

/** `n` loudness values between two edit seconds, for the audio clock to follow. */
export function levelCurve(e, from, to, n) {
  const all = lengthOf(e);
  return Float32Array.from({ length: n }, (_, i) => levelAt(e, from + (to - from) * i / (n - 1), all));
}

/** The fade stretches inside [from, to] of the edit, for playing. */
export function fadeSpans(e, from, to) {
  const all = lengthOf(e), out = [];
  if (e.fi > 0 && from < e.fi) out.push([from, Math.min(to, e.fi)]);
  if (e.fo > 0 && to > all - e.fo) out.push([Math.max(from, all - e.fo), to]);
  return out.filter(([p, q]) => q - p > 0.002);
}

/** What to play for [from, to] of the edit: where in the sound, for how long, and when. */
export function playPlan(e, from, to) {
  const out = [];
  let at = 0;
  for (const [p, q] of piecesOf(e)) {
    const lo = Math.max(at, from), hi = Math.min(at + q - p, to);
    if (hi - lo > 0.0005) out.push({ when: lo - from, offset: p + lo - at, secs: hi - lo });
    at += q - p;
  }
  return out;
}

/* ---------------- the finished file ---------------- */

const HEADER_BYTES = 44;
export const wavBytesFor = (secs, rate, channels) => HEADER_BYTES + Math.round(secs * rate) * channels * 2;
export const longestWav = (rate, channels) => (AUDIO_MAX_BYTES - HEADER_BYTES) / (rate * channels * 2);

function wavHeader(view, frames, rate, channels) {
  const text = (at, s) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
  const bytes = frames * channels * 2;
  text(0, 'RIFF'); view.setUint32(4, 36 + bytes, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * channels * 2, true);
  view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, bytes, true);
}

/**
 * The edit as a WAV file. `channels` are the sound's samples, one array each.
 * `pieces` is what goes in, and `faded` whether the edit's fades apply to it:
 * an extracted part has none. Long ones let the page breathe through `rest`.
 */
export async function renderWav(channels, rate, e, { pieces = piecesOf(e), faded = true, rest = null } = {}) {
  const spans = pieces.map(([p, q]) => [Math.round(p * rate), Math.min(Math.round(q * rate), channels[0].length)]).filter(([p, q]) => q > p);
  const frames = spans.reduce((n, [p, q]) => n + q - p, 0);
  const buffer = new ArrayBuffer(HEADER_BYTES + frames * channels.length * 2);
  wavHeader(new DataView(buffer), frames, rate, channels.length);
  const out = new Int16Array(buffer, HEADER_BYTES);
  const soft = Math.max(1, Math.round(SOFT_SECS * rate)), count = channels.length;
  const fi = faded ? e.fi * rate : 0, fo = faded ? e.fo * rate : 0;
  let at = 0, since = 0;
  for (const [n, [from, to]] of spans.entries()) {
    // Only a join needs easing: the sound's own start and end stay as they are.
    const easeIn = n > 0 || from > 0, easeOut = n < spans.length - 1 || to < channels[0].length;
    for (let i = from; i < to; i++, at++) {
      let level = 1;
      if (at < fi) level = fadeLevel(at / fi, e.bi);
      if (frames - at < fo) level = Math.min(level, fadeLevel((frames - at) / fo, e.bo));
      if (easeIn && i - from < soft) level *= (i - from) / soft;
      if (easeOut && to - i < soft) level *= (to - i) / soft;
      for (let c = 0; c < count; c++) {
        const v = clamp(channels[c][i] * level, -1, 1);
        out[at * count + c] = Math.round(v < 0 ? v * 32768 : v * 32767);
      }
      if (rest && ++since === 1 << 20) { since = 0; await rest(); }
    }
  }
  return buffer;
}

/* ---------------- opening a file ---------------- */

const fits = rate => (rate >= 8000 && rate <= 96000 ? rate : rate > 96000 ? 48000 : 0);

/* MP3 sample rates by version bits: 2.5, reserved, 2, 1. */
const MP3_RATES = [[11025, 12000, 8000], null, [22050, 24000, 16000], [44100, 48000, 32000]];
const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

/* The sample rate in an MP4's sound description, which may be at the end of the file. */
function mp4Rate(b) {
  const be32 = at => b[at] * 16777216 + ((b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]);
  const is = (at, name) => [...name].every((c, i) => b[at + i] === c.charCodeAt(0));
  for (let at = 0; at + 16 < b.length;) {
    let size = be32(at);
    if (size === 1) size = be32(at + 8) * 4294967296 + be32(at + 12);
    if (is(at + 4, 'moov')) {
      for (let i = at + 8, end = Math.min(b.length - 32, size ? at + size : b.length); i < end; i++) {
        if (b[i] === 0x6d && is(i, 'mp4a')) return (b[i + 28] << 8) | b[i + 29];
      }
      return 0;
    }
    if (size < 8) return 0;
    at += size;
  }
  return 0;
}

/**
 * The sample rate a file is in, so that editing does not convert it, or 48000
 * when the file is of a kind that is not read here. Never lower than it is: a
 * wrong low answer would take the highs out of the sound.
 */
export function sampleRateOf(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  const text = (at, n) => String.fromCharCode(...b.subarray(at, at + n));
  const le32 = at => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)) + b[at + 3] * 16777216;
  let rate = 0;
  if (text(0, 4) === 'RIFF' && text(8, 4) === 'WAVE') {
    for (let at = 12; at + 16 < b.length && at < 65536; at += 8 + le32(at + 4) + (le32(at + 4) & 1)) {
      if (text(at, 4) === 'fmt ') { rate = le32(at + 12); break; }
    }
  } else if (text(0, 4) === 'fLaC') rate = (b[18] << 12) | (b[19] << 4) | (b[20] >> 4);
  else if (text(0, 4) === 'OggS') {
    const at = 27 + b[26];
    if (text(at + 1, 6) === 'vorbis') rate = le32(at + 12);
  } else if (text(4, 4) === 'ftyp' || (b[0] === 0xff && (b[1] & 0xf6) === 0xf0)) {
    rate = text(4, 4) === 'ftyp' ? mp4Rate(b) : AAC_RATES[(b[2] >> 2) & 15] || 0;
    // The efficient kinds of AAC name half the rate they really play at.
    if (rate < 32000) rate = 0;
  } else if (text(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) {
    let at = text(0, 3) === 'ID3' ? 10 + ((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]) : 0;
    for (const end = Math.min(b.length - 4, at + 4096); at < end; at++) {
      if (b[at] !== 0xff || (b[at + 1] & 0xe0) !== 0xe0) continue;
      const layer = (b[at + 1] >> 1) & 3, rates = MP3_RATES[(b[at + 1] >> 3) & 3], step = (b[at + 2] >> 2) & 3;
      if (!layer || !rates || step === 3 || b[at + 2] >> 4 === 15) continue;
      rate = rates[step];
      break;
    }
  }
  return fits(rate) || 48000;
}

const clock = secs => `${Math.floor(Math.round(secs) / 60)}:${String(Math.round(secs) % 60).padStart(2, '0')}`;

/** Why a sound cannot be opened for editing, or '' when it can. */
export function editProblem(name, bytes, secs) {
  if (secs ? secs <= EDIT_LIMITS.secs : bytes <= EDIT_LIMITS.unknownBytes) return '';
  return `RefBoard can edit audio up to ${EDIT_LIMITS.secs / 60} minutes long. ${name} is ${secs ? clock(secs) : 'too big to tell'}.`;
}

/** Why an edit cannot be saved, or ''. */
export function saveProblem(secs, rate, channels) {
  return wavBytesFor(secs, rate, channels) <= AUDIO_MAX_BYTES ? ''
    : `That is too long to save. Keep ${clock(Math.floor(longestWav(rate, channels)))} or less.`;
}

const withoutExt = name => String(name || 'audio').replace(/\.[a-z0-9]{1,5}$/i, '');

/** "Song.mp3" to "Song (clip 2).wav": the first number no other sound uses. */
export function clipName(name, taken = []) {
  const stem = withoutExt(name).replace(/ \(clip \d+\)$/, '').slice(0, 180);
  const used = new Set([...taken].map(n => String(n).toLowerCase()));
  for (let n = 1; ; n++) {
    const next = `${stem} (clip ${n}).wav`;
    if (!used.has(next.toLowerCase())) return next;
  }
}
export const replacedName = name => `${withoutExt(name)}.wav`;

/* ---------------- drawing ---------------- */

const BLOCK = 128;

/** The loudest sample of each short block, so any zoom draws at once. */
export function loudnessOf(channels) {
  const length = channels[0].length;
  const blocks = new Float32Array(Math.ceil(length / BLOCK));
  let top = 0;
  for (const data of channels) {
    for (let i = 0; i < length; i++) {
      const v = data[i] < 0 ? -data[i] : data[i], k = i >> 7;
      if (v > blocks[k]) { blocks[k] = v; if (v > top) top = v; }
    }
  }
  return { channels, blocks, length, top: top > 0.002 ? top : 1 };
}

/** How tall each of `cols` columns between two seconds is, 0 to 1. */
export function columnsOf(sound, rate, t0, t1, cols) {
  const per = (t1 - t0) * rate / cols, raw = per < BLOCK * 2;
  const sources = raw ? sound.channels : [sound.blocks], scale = raw ? rate : rate / BLOCK;
  const out = new Float32Array(cols);
  for (let i = 0; i < cols; i++) {
    const from = Math.floor((t0 + (t1 - t0) * i / cols) * scale);
    const to = Math.max(from + 1, Math.floor((t0 + (t1 - t0) * (i + 1) / cols) * scale));
    let max = 0;
    for (const data of sources) {
      for (let k = Math.max(0, from); k < to && k < data.length; k++) {
        const v = data[k] < 0 ? -data[k] : data[k];
        if (v > max) max = v;
      }
    }
    out[i] = max / sound.top;
  }
  return out;
}

/* ---------------- the timeline ---------------- */

/** The whole sound, with a little room so both ends can be taken hold of. */
export const wholeView = secs => [-secs * 0.012, secs * 1.012];

export function clampView([x, y], secs) {
  const [lo, hi] = wholeView(secs);
  const span = Math.min(hi - lo, Math.max(Math.min(MIN_VIEW, hi - lo), y - x));
  const from = clamp((x + y) / 2 - span / 2, lo, hi - span);
  return [from, from + span];
}
export const viewAround = ([x, y], secs) => clampView([x - (y - x) * 0.14, y + (y - x) * 0.14], secs);

export function isZoomed([x, y], secs) {
  const [lo, hi] = wholeView(secs);
  return y - x < (hi - lo) * 0.985;
}

/** The times to mark along the timeline, at most nine, with their labels. */
export function ticksFor([v0, v1], secs) {
  const span = v1 - v0;
  const step = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60].find(v => span / v <= 9) || 120;
  const out = [];
  for (let n = Math.ceil(Math.max(0, v0) / step); n * step <= Math.min(secs, v1) + 1e-6; n++) {
    const t = n * step, at = (t - v0) / span;
    if (at < 0.012 || at > 0.985) continue;
    out.push({ t, label: step < 0.1 ? editTime(t, 2) : step < 1 ? editTime(t) : clock(t) });
  }
  return out;
}

/** 0:05.2, or 0:05.25 with two places. */
export function editTime(secs, places = 1) {
  const k = 10 ** places, v = Math.max(0, Math.round(secs * k) / k);
  const s = (v % 60).toFixed(places);
  return `${Math.floor(v / 60)}:${v % 60 < 10 ? '0' : ''}${s}`;
}
export const editSecs = secs => `${Math.max(0, secs).toFixed(1)} s`;
