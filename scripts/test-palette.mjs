import assert from 'node:assert/strict';
import { paletteSamples } from './palette.mjs';

// Three panels with different grey backgrounds. The fabric, trim and tiny
// accent occupy a fraction of the area covered by the neutral tones.
const width = 480, height = 180;
const pixels = new Uint8ClampedArray(width * height * 4);
const navy = [35, 37, 62], gold = [196, 151, 75], red = [181, 63, 46];
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const grey = 105 + 18 * Math.floor(x / 160) + Math.floor(y / 6);
    let rgb = [grey, grey, grey];
    if (x % 160 >= 55 && x % 160 < 105 && y >= 25 && y < 155) {
      rgb = y < 55 ? [200, 140, 100] : y < 92 ? gold : navy;
    }
    if (x >= 78 && x <= 81 && y >= 28 && y <= 34) rgb = red;
    pixels.set([...rgb, 255], 4 * (y * width + x));
  }
}
const samples = paletteSamples(pixels, width, height, 4);
assert.deepEqual(samples, paletteSamples(pixels, width, height, 4));
for (const color of [navy, gold, red, [200, 140, 100]]) {
  assert.ok(samples.some(s => s.rgb.every((v, i) => v === color[i])), 'missing ' + color);
}
for (const { x, y, rgb } of samples) {
  const offset = 4 * (y * width + x);
  assert.deepEqual(rgb, [...pixels.slice(offset, offset + 3)]);
}
const greys = [0, 75, 150, 255].flatMap(v => [v, v, v, 255]);
assert.equal(paletteSamples(greys, 4, 1).length, 4);
assert.deepEqual(paletteSamples([255, 0, 0, 0], 1, 1), []);
assert.deepEqual(paletteSamples([255, 0, 0, 0, ...navy, 255, ...navy, 255], 3, 1).map(s => s.rgb), [navy]);
console.log('Palette sample checks passed');
