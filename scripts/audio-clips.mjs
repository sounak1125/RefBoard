/**
 * Sounds on a board and on a storyboard's shots: which files count, how big
 * they may be, what their card looks like, and how they are named.
 *
 * Shared by the board and scripts/storyboard.mjs, and free of DOM so the tests
 * can run it in Node.
 *
 * The bytes live beside a board's documents (index.html, `documents`) and are
 * never converted. A card is an image item with `audioId` and `audioSecs`; a
 * shot lists its clips in `audio: [{ id, name, secs }]`.
 */

const MB = 1024 * 1024;

export const AUDIO_MAX_BYTES = 100 * MB;
export const SHOT_CLIPS_MAX = 4;
/* Decoding holds the whole sound uncompressed for a moment, so a long one gets
   a plain pattern instead of its waveform. When the file does not say how long
   it is, only its size can warn. */
export const WAVE_LIMITS = Object.freeze({ bytes: 30 * MB, secs: 15 * 60, unknownBytes: 5 * MB });
export const WAVE_RATE = 8000;
export const WAVE_BARS = 120;

/* Every kind can be stored, copied and dragged out. Chromium plays the common
   ones; for the rest, playing says so. The same extensions are allowed onto the
   clipboard by scripts/win32-clipboard-files.js (a test holds them together). */
const MIME_BY_EXT = {
  mp3: 'audio/mpeg', mp2: 'audio/mpeg', mpga: 'audio/mpeg',
  wav: 'audio/wav', wave: 'audio/wav',
  m4a: 'audio/mp4', m4b: 'audio/mp4', m4r: 'audio/mp4',
  aac: 'audio/aac', adts: 'audio/aac',
  ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', spx: 'audio/ogg',
  flac: 'audio/flac', weba: 'audio/webm', webm: 'audio/webm', mka: 'audio/x-matroska',
  wma: 'audio/x-ms-wma', aif: 'audio/aiff', aiff: 'audio/aiff', aifc: 'audio/aiff', caf: 'audio/x-caf',
  amr: 'audio/amr', ac3: 'audio/ac3', eac3: 'audio/eac3', dts: 'audio/vnd.dts',
  mid: 'audio/midi', midi: 'audio/midi', au: 'audio/basic', snd: 'audio/basic', ape: 'audio/x-ape', wv: 'audio/x-wavpack',
};
const EXT_BY_MIME = {
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/vnd.wave': 'wav',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/opus': 'opus',
  'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/webm': 'webm', 'audio/x-ms-wma': 'wma', 'audio/aiff': 'aiff',
  'audio/x-aiff': 'aiff', 'audio/amr': 'amr', 'audio/midi': 'mid',
};
export const AUDIO_EXTENSIONS = Object.keys(MIME_BY_EXT);
/** What the file picker offers. Plain .webm is left out: most of those are videos. */
export const AUDIO_ACCEPT = ['audio/*', ...AUDIO_EXTENSIONS.filter(e => e !== 'webm').map(e => `.${e}`)].join(',');

const extOf = name => (/\.([a-z0-9]+)$/i.exec(String(name || ''))?.[1] || '').toLowerCase();
const plainMime = type => String(type || '').toLowerCase().split(';')[0].trim();

export const isAudioMime = type => plainMime(type).startsWith('audio/');

/** The stored type for a file, or '' when it is not a sound. */
export function audioMimeOf(file) {
  const ext = extOf(file?.name);
  const type = plainMime(file?.type);
  if (ext === 'webm') return type === 'audio/webm' ? type : '';
  if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  const byType = EXT_BY_MIME[type];
  return !ext && byType ? MIME_BY_EXT[byType] : '';
}
export const isAudioFile = file => !!audioMimeOf(file);

/** A file name to store and hand back: never empty, always with its extension. */
export function audioFileName(name, type = '') {
  const clean = String(name || '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(-200);
  if (MIME_BY_EXT[extOf(clean)]) return clean;
  return `${clean || 'audio'}.${EXT_BY_MIME[plainMime(type)] || 'mp3'}`;
}
/** Name and extension apart, for naming the files of a drag. */
export function splitAudioName(name, type = '') {
  const full = audioFileName(name, type);
  const at = full.lastIndexOf('.');
  return { stem: full.slice(0, at), ext: full.slice(at + 1).toLowerCase() };
}

const mb = bytes => `${Math.round((bytes / MB) * 10) / 10} MB`;

/** Why this file cannot be added, in the user's words, or '' when it can. */
export function audioSizeProblem(bytes, name = 'This file') {
  if (!bytes) return `${name} is empty`;
  if (bytes > AUDIO_MAX_BYTES) return `${name} is ${mb(bytes)}. RefBoard takes audio files up to ${mb(AUDIO_MAX_BYTES)}.`;
  return '';
}
export const audioBrokenMessage = name => `${name} can't be played. It may be damaged.`;
export const audioUnsupportedMessage = name => `RefBoard can't play .${extOf(name) || 'this'} files, but copying the file still works`;
export const SHOT_FULL_MESSAGE = `A shot holds up to ${SHOT_CLIPS_MAX} audio clips`;

/** True when the bytes begin like some audio file, playable here or not. */
export function hasAudioHeader(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  const at = (text, from = 0) => [...text].every((c, i) => b[from + i] === c.charCodeAt(0));
  return at('ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) || at('RIFF') || at('RF64') || at('OggS') || at('fLaC')
    || at('ftyp', 4) || at('FORM') || at('caff') || at('#!AMR') || at('MThd') || at('.snd') || at('MAC ') || at('wvpk')
    || (b[0] === 0x0b && b[1] === 0x77) || (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3)
    || (b[0] === 0x30 && b[1] === 0x26 && b[2] === 0xb2 && b[3] === 0x75) || (b[0] === 0x7f && b[1] === 0xfe);
}

/** A usable length in seconds, or 0 when the file does not say. */
export function cleanSecs(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n < 1e6 ? Math.round(n * 100) / 100 : 0;
}

/** 0:07, 3:25, 1:02:10, or '' for an unknown length. */
export function formatAudioTime(secs) {
  const s = cleanSecs(secs);
  if (!s) return '';
  const t = Math.max(1, Math.round(s));
  const two = v => String(v).padStart(2, '0');
  return t >= 3600 ? `${Math.floor(t / 3600)}:${two(Math.floor(t / 60) % 60)}:${two(t % 60)}` : `${Math.floor(t / 60)}:${two(t % 60)}`;
}

/** "name.mp3 (0:12)", for text that leaves the board. */
export const clipLabel = clip => (formatAudioTime(clip.secs) ? `${clip.name} (${formatAudioTime(clip.secs)})` : clip.name);

/** A shot's stored clips made safe to use: [] when there are none. */
export function cleanClips(raw) {
  const out = [];
  const seen = new Set();
  for (const c of Array.isArray(raw) ? raw : []) {
    if (out.length >= SHOT_CLIPS_MAX) break;
    if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !c.id || seen.has(c.id)) continue;
    seen.add(c.id);
    out.push({ id: c.id, name: audioFileName(c.name), secs: cleanSecs(c.secs) });
  }
  return out;
}

/** Every sound some items use, on cards and on shots, as id -> file name ('' when only the card knows it). */
export function audioRefsOf(items) {
  const refs = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it !== 'object') continue;
    if ((it.kind || 'image') === 'image') {
      if (typeof it.audioId === 'string' && it.audioId) refs.set(it.audioId, String(it.name || ''));
      continue;
    }
    const shots = it.storyboard?.shots;
    for (const s of Array.isArray(shots) ? shots : []) {
      for (const c of cleanClips(s?.audio)) if (!refs.has(c.id)) refs.set(c.id, c.name);
    }
  }
  return refs;
}

/* ---------------- the waveform ---------------- */

export function shouldDrawWave(bytes, secs) {
  return bytes <= WAVE_LIMITS.bytes && (secs ? secs <= WAVE_LIMITS.secs : bytes <= WAVE_LIMITS.unknownBytes);
}

/** The loudest moment of each of `bars` equal slices, scaled so the loudest is 1. */
export function peaksOf(channels, bars = WAVE_BARS) {
  const length = channels?.[0]?.length || 0;
  const peaks = new Array(bars).fill(0);
  let top = 0;
  for (let i = 0; length && i < bars; i++) {
    const from = Math.floor((i * length) / bars);
    const to = Math.max(from + 1, Math.floor(((i + 1) * length) / bars));
    let max = 0;
    for (const data of channels) {
      for (let k = from; k < to && k < length; k++) {
        const v = data[k] < 0 ? -data[k] : data[k];
        if (v > max) max = v;
      }
    }
    peaks[i] = max;
    if (max > top) top = max;
  }
  // Near silence stays flat rather than being blown up into noise.
  return top > 0.002 ? peaks.map(v => v / top) : peaks.fill(0);
}

/** For sounds that are not decoded: even, and plainly not a real waveform. */
export const evenPeaks = (bars = WAVE_BARS) => Array.from({ length: bars }, (_, i) => (i % 2 ? 0.16 : 0.3));

/* ---------------- the card ---------------- */

/* In card units, which are also its size on screen when it is added. */
export const AUDIO_CARD = Object.freeze({
  w: 420, h: 120, r: 12, scale: 2,
  play: Object.freeze({ x: 44, y: 60, r: 24 }),
  text: Object.freeze({ x: 86, y: 32, w: 314 }),
  wave: Object.freeze({ x: 86, y: 46, w: 314, h: 44 }),
  line: Object.freeze({ x: 86, y: 100, w: 314, h: 3 }),
});
/* Fixed rather than the theme's: the card is a picture, like a document's
   first page, and stays as it is when the theme changes. */
export const AUDIO_COLORS = Object.freeze({
  bg: '#1b212c', border: '#465062', text: '#f1f4f9', dim: '#a9b3c3', bar: '#7f93b4', disc: '#5aa2ff', mark: '#0b1524', track: '#39424f',
});

/** One rounded bar per peak, centred on the wave's middle line. */
export function waveBars(peaks, box = AUDIO_CARD.wave) {
  const step = box.w / peaks.length;
  return peaks.map((p, i) => {
    const h = Math.max(2, p * box.h);
    return { x: box.x + i * step, y: box.y + (box.h - h) / 2, w: Math.max(0.8, step * 0.62), h };
  });
}

/** Is a point (in the item's own units, fractions 0..1) on the card's play symbol? */
export function onCardPlay(fx, fy) {
  const { play, w, h } = AUDIO_CARD;
  return Math.hypot(fx * w - play.x, fy * h - play.y) <= play.r + 4;
}

/** The play or pause symbol inside a box of `size`, for any canvas. */
export function drawPlayMark(g, x, y, size, playing) {
  const k = size / 24;
  g.beginPath();
  if (playing) {
    g.rect(x + 6 * k, y + 4.5 * k, 4.4 * k, 15 * k);
    g.rect(x + 13.6 * k, y + 4.5 * k, 4.4 * k, 15 * k);
  } else {
    g.moveTo(x + 7 * k, y + 4 * k);
    g.lineTo(x + 20 * k, y + 12 * k);
    g.lineTo(x + 7 * k, y + 20 * k);
    g.closePath();
  }
  g.fill();
}

/** The longest beginning of a text that fits, with an ellipsis; keeps a file's extension. */
export function shortenName(name, maxW, measure) {
  const text = String(name || '');
  if (measure(text) <= maxW) return text;
  const dot = text.lastIndexOf('.');
  const tail = dot > 0 && text.length - dot <= 6 ? text.slice(dot + 1) : '';
  const chars = Array.from(tail ? text.slice(0, dot) : text);
  for (const end of tail ? [`\u2026${tail}`, '\u2026'] : ['\u2026']) {
    let lo = 0, hi = chars.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (measure(chars.slice(0, mid).join('').trimEnd() + end) <= maxW) lo = mid; else hi = mid - 1;
    }
    if (lo >= 3 || end === '\u2026') return chars.slice(0, lo).join('').trimEnd() + end;
  }
  return '';
}

/** Paints the card's picture into a canvas already scaled to card units. */
export function drawAudioCover(g, { name, secs, peaks, font }) {
  const { w, h, r, play, text } = AUDIO_CARD;
  const C = AUDIO_COLORS;
  g.fillStyle = C.bg;
  g.beginPath();
  g.roundRect(0.5, 0.5, w - 1, h - 1, r);
  g.fill();
  g.strokeStyle = C.border;
  g.lineWidth = 1;
  g.stroke();
  drawCardPlay(g, false);
  g.textBaseline = 'alphabetic';
  g.font = `400 13px ${font}`;
  const length = formatAudioTime(secs);
  g.textAlign = 'right';
  g.fillStyle = C.dim;
  if (length) g.fillText(length, text.x + text.w, text.y);
  const room = text.w - (length ? g.measureText(length).width + 14 : 0);
  g.font = `600 15px ${font}`;
  g.textAlign = 'left';
  g.fillStyle = C.text;
  g.fillText(shortenName(name, room, t => g.measureText(t).width), text.x, text.y);
  g.fillStyle = C.bar;
  g.beginPath();
  for (const b of waveBars(peaks)) g.roundRect(b.x, b.y, b.w, b.h, Math.min(b.w, b.h) / 2);
  g.fill();
}

export function drawCardPlay(g, playing) {
  const { play } = AUDIO_CARD;
  g.fillStyle = AUDIO_COLORS.disc;
  g.beginPath();
  g.arc(play.x, play.y, play.r, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = AUDIO_COLORS.mark;
  drawPlayMark(g, play.x - 12 - (playing ? 0 : 0.5), play.y - 12, 24, playing);
}

/** What a sound in use adds over its card: the pause symbol and how far it has got. */
export function drawAudioProgress(g, playing, fraction) {
  const { line, wave } = AUDIO_CARD;
  drawCardPlay(g, playing);
  if (!(fraction >= 0)) return;
  const at = Math.min(1, fraction) * line.w;
  g.fillStyle = AUDIO_COLORS.track;
  g.fillRect(line.x, line.y, line.w, line.h);
  g.fillStyle = AUDIO_COLORS.disc;
  g.fillRect(line.x, line.y, at, line.h);
  g.fillStyle = AUDIO_COLORS.text;
  g.fillRect(line.x + at - 0.75, wave.y - 2, 1.5, line.y + line.h - wave.y + 2);
}

export function sameBytes(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a), y = new Uint8Array(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}
