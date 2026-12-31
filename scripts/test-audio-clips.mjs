import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  audioFileName, audioMimeOf, audioRefsOf, audioSizeProblem, audioUnsupportedMessage, AUDIO_ACCEPT, AUDIO_CARD, AUDIO_EXTENSIONS,
  AUDIO_MAX_BYTES, cleanClips, cleanSecs, clipLabel, evenPeaks, formatAudioTime, hasAudioHeader, isAudioFile, isAudioMime, onCardPlay,
  peaksOf, sameBytes, SHOT_CLIPS_MAX, shortenName, shouldDrawWave, splitAudioName, waveBars, WAVE_BARS, WAVE_LIMITS,
} from './audio-clips.mjs';
import { buildDragOutNames } from './drag-out.mjs';
import { isDocumentMime } from './doc-import.mjs';

const require = createRequire(import.meta.url);
const { clipboardFileName, CLIPBOARD_EXTENSIONS, CLIPBOARD_MAX_BYTES, dropFilesBytes, writeClipboardFiles } = require('./win32-clipboard-files.js');
const { dropsDocument } = require('./doc-protocol.js');
const MB = 1024 * 1024;

/* ---------- which files count ---------- */
for (const ext of ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wma', 'aiff', 'amr', 'mid']) {
  assert.ok(isAudioFile({ name: `Take 1.${ext.toUpperCase()}`, type: '' }), ext);
}
for (const ext of AUDIO_EXTENSIONS) {
  const type = audioMimeOf({ name: `a.${ext}`, type: ext === 'webm' ? 'audio/webm' : '' });
  assert.ok(isAudioMime(type), `${ext} is stored as audio`);
  assert.ok(!isDocumentMime(type));
  assert.ok(!/["<>]/.test(type));
}
assert.equal(audioMimeOf({ name: 'a.mp3', type: 'audio/x-weird' }), 'audio/mpeg', 'one type for each kind, whatever Windows says');
assert.equal(audioMimeOf({ name: 'clip.webm', type: 'video/webm' }), '', 'a webm video is not a sound');
assert.equal(audioMimeOf({ name: 'clip.webm', type: 'audio/webm;codecs=opus' }), 'audio/webm');
assert.equal(audioMimeOf({ name: 'voice', type: 'audio/ogg; codecs=opus' }), 'audio/ogg', 'a pasted one may have no extension');
for (const [name, type] of [['a.mp4', 'video/mp4'], ['a.png', 'image/png'], ['a.pdf', ''], ['mp3', ''], ['', ''], ['a.exe', 'audio/mpeg']]) {
  assert.equal(audioMimeOf({ name, type }), '', name);
}
assert.ok(AUDIO_ACCEPT.startsWith('audio/*,.mp3') && !AUDIO_ACCEPT.split(',').includes('.webm'));

assert.equal(AUDIO_MAX_BYTES, 100 * MB);
assert.equal(audioSizeProblem(AUDIO_MAX_BYTES, 'a.wav'), '');
assert.equal(audioSizeProblem(120 * MB, 'a.wav'), 'a.wav is 120 MB. RefBoard takes audio files up to 100 MB.');
assert.equal(audioSizeProblem(0, 'a.wav'), 'a.wav is empty');
assert.match(audioUnsupportedMessage('Old.WMA'), /can't play \.wma files, but copying/);

const head = (...parts) => Uint8Array.from(parts.flatMap(p => (typeof p === 'string' ? [...p].map(c => c.charCodeAt(0)) : [p])));
for (const h of [head('ID3', 4), head(0xff, 0xfb), head('RIFF'), head('OggS'), head('fLaC'), head(0, 0, 0, 32, 'ftypM4A '), head(0x30, 0x26, 0xb2, 0x75), head('FORM'), head('#!AMR')]) {
  assert.ok(hasAudioHeader(h));
}
for (const h of [head('not audio at all'), head(), head('MZ'), head('<html>')]) assert.ok(!hasAudioHeader(h));

/* ---------- names ---------- */
assert.equal(audioFileName('Rain.MP3'), 'Rain.MP3', 'a good name is left alone');
assert.equal(audioFileName('voice', 'audio/ogg'), 'voice.ogg');
assert.equal(audioFileName('', 'audio/wav'), 'audio.wav');
assert.equal(audioFileName('a\nb\u0000.mp3'), 'a b .mp3');
assert.ok(audioFileName(`${'x'.repeat(500)}.mp3`).length <= 200);
assert.deepEqual(splitAudioName('My.song.v2.MP3'), { stem: 'My.song.v2', ext: 'mp3' });
assert.deepEqual(buildDragOutNames([splitAudioName('a.mp3'), splitAudioName('A.mp3'), splitAudioName('a.wav')]), ['a.mp3', 'A_2.mp3', 'a.wav'], 'two of the same name do not overwrite each other');
{
  const measure = t => Array.from(t).length;
  assert.equal(shortenName('short.mp3', 20, measure), 'short.mp3');
  const cut = shortenName('a very long name of a song.mp3', 15, measure);
  assert.ok(measure(cut) <= 15 && cut.endsWith('\u2026mp3') && cut.startsWith('a very'), cut);
  for (let w = 1; w < 32; w++) assert.ok(measure(shortenName('a very long name of a song.mp3', w, measure)) <= w, `fits ${w}`);
}

/* ---------- time ---------- */
assert.deepEqual([0, 0.2, 7.4, 65, 600, 3730, Infinity, NaN, -3].map(formatAudioTime), ['', '0:01', '0:07', '1:05', '10:00', '1:02:10', '', '', '']);
assert.equal(cleanSecs('12.3456'), 12.35);
assert.equal(clipLabel({ name: 'a.mp3', secs: 12 }), 'a.mp3 (0:12)');
assert.equal(clipLabel({ name: 'a.mp3', secs: 0 }), 'a.mp3', 'no made-up length');

/* ---------- clips and what uses them ---------- */
assert.deepEqual(cleanClips(undefined), []);
assert.deepEqual(cleanClips([null, 4, { id: 7 }, { id: '' }, { id: 'a', name: 'x.mp3', secs: 'NaN', extra: 1 }, { id: 'a', name: 'again.mp3' }]), [{ id: 'a', name: 'x.mp3', secs: 0 }]);
assert.equal(cleanClips(Array.from({ length: 9 }, (_, i) => ({ id: `c${i}`, name: 'a.mp3' }))).length, SHOT_CLIPS_MAX);
const refs = audioRefsOf([
  { id: 1, audioId: 'a', name: 'card.mp3' }, { id: 2, kind: 'image', audioId: 'a', name: 'copy.mp3' }, { id: 3, imgId: 'x' }, { id: 4, kind: 'note', audioId: 'no' },
  { id: 5, kind: 'group' }, { id: 6, kind: 'group', storyboard: { shots: [{ id: 's' }, null, { id: 't', audio: [{ id: 'b', name: 'line.wav' }, { id: 'a', name: 'card.mp3' }] }] } },
  { id: 7, kind: 'group', storyboard: { shots: 'junk' } }, null, 'x',
]);
assert.deepEqual([...refs.keys()], ['a', 'b']);
assert.equal(refs.get('b'), 'line.wav');
assert.equal(audioRefsOf(null).size, 0);

/* ---------- the waveform and card ---------- */
assert.ok(shouldDrawWave(5 * MB, 200));
assert.ok(!shouldDrawWave(5 * MB, WAVE_LIMITS.secs + 1), 'too long');
assert.ok(!shouldDrawWave(31 * MB, 60), 'too big');
assert.ok(!shouldDrawWave(6 * MB, 0) && shouldDrawWave(MB, 0), 'an unknown length is only trusted when the file is small');
{
  const loud = new Float32Array(1200).fill(0.1);
  loud[605] = -0.5;
  const p = peaksOf([loud, new Float32Array(1200)], 12);
  assert.equal(p.length, 12);
  assert.equal(p[6], 1, 'the loudest moment is full height, whichever way it points');
  assert.ok(Math.abs(p[0] - 0.2) < 1e-6);
  assert.deepEqual(peaksOf([new Float32Array(100)], 4), [0, 0, 0, 0], 'silence is flat');
  assert.deepEqual(peaksOf([new Float32Array(100).fill(0.001)], 2), [0, 0], 'and so is noise nobody hears');
  assert.deepEqual(peaksOf([], 3), [0, 0, 0]);
  assert.equal(peaksOf([new Float32Array(5).fill(1)], 120).filter(v => v === 1).length, 120, 'shorter than the bars');
}
for (const peaks of [evenPeaks(), new Array(WAVE_BARS).fill(0), new Array(WAVE_BARS).fill(1)]) {
  const box = AUDIO_CARD.wave;
  for (const b of waveBars(peaks)) {
    assert.ok(b.x >= box.x && b.x + b.w <= box.x + box.w + 1e-6 && b.y >= box.y - 1e-6 && b.y + b.h <= box.y + box.h + 1e-6 && b.h >= 2);
  }
}
assert.ok(onCardPlay(AUDIO_CARD.play.x / AUDIO_CARD.w, 0.5) && !onCardPlay(0.5, 0.5) && !onCardPlay(0, 0));
assert.ok(sameBytes(Uint8Array.of(1, 2).buffer, Uint8Array.of(1, 2).buffer));
assert.ok(!sameBytes(Uint8Array.of(1, 2).buffer, Uint8Array.of(1, 3).buffer) && !sameBytes(Uint8Array.of(1).buffer, Uint8Array.of(1, 2).buffer));

/* ---------- deleted audio leaves the board file ---------- */
const records = [{ id: 'i', type: 'image/png' }, { id: 'a', type: 'audio/mpeg' }];
assert.equal(dropsDocument(records, ['i', 'a']), false);
assert.equal(dropsDocument(records, ['a']), false);
assert.equal(dropsDocument(records, ['i']), true);

/* ---------- the clipboard ---------- */
assert.deepEqual([...CLIPBOARD_EXTENSIONS].sort(), [...AUDIO_EXTENSIONS].sort(), 'what can be added can be copied');
assert.equal(CLIPBOARD_MAX_BYTES, AUDIO_MAX_BYTES);
assert.equal(clipboardFileName('Rain on glass.MP3'), 'Rain on glass.mp3');
assert.equal(clipboardFileName('..\\..\\Windows\\evil.mp3'), 'evil.mp3');
assert.equal(clipboardFileName('C:/x/../song.wav'), 'song.wav');
assert.equal(clipboardFileName('a:b?.mp3'), 'a_b_.mp3');
assert.equal(clipboardFileName('con.mp3'), '_con.mp3');
assert.equal(clipboardFileName('.mp3'), 'audio.mp3');
assert.equal(clipboardFileName('dots... .mp3'), 'dots.mp3');
assert.equal(clipboardFileName(`${'\u5149'.repeat(300)}.mp3`).length, 100);
for (const bad of ['run.exe', 'a.mp3.bat', 'a.lnk', 'mp3', '', null, '..', 'a.mp3/']) assert.equal(clipboardFileName(bad), '', String(bad));
{
  const p = 'C:\\Temp\\\u5149 a.mp3';
  const b = dropFilesBytes([p, 'D:\\b.wav']);
  assert.deepEqual([b.readUInt32LE(0), b.readUInt32LE(4), b.readUInt32LE(8), b.readUInt32LE(12), b.readUInt32LE(16)], [20, 0, 0, 0, 1]);
  assert.equal(b.subarray(20).toString('utf16le'), `${p}\0D:\\b.wav\0\0`);
}
assert.equal(await writeClipboardFiles([]), false);
assert.equal(await writeClipboardFiles([path.join('relative', 'a.mp3')]), false, 'only full paths');

console.log('AUDIO_CLIPS_OK');
