// Keep real sample locations. Averaging colours across folds, outlines and
// the backdrop can otherwise yield a swatch that exists nowhere in the image.
const linear = Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
});

// OKLab separates lightness from colour, so a different fabric can outrank
// yet another brightness of the same fabric.
function lab(r, g, b) {
  const l = Math.cbrt(.41222147 * r + .53633254 * g + .05144599 * b);
  const m = Math.cbrt(.21190350 * r + .68069955 * g + .10739696 * b);
  const s = Math.cbrt(.08830246 * r + .28171884 * g + .62997870 * b);
  return {
    L: .21045426 * l + .79361779 * m - .00407205 * s,
    a: 1.97799850 * l - 2.42859221 * m + .45059371 * s,
    b: .02590404 * l + .78277177 * m - .80867577 * s,
  };
}

function distance(p, q) {
  return Math.hypot(.30 * (p.L - q.L), p.a - q.a, p.b - q.b);
}

export function paletteSamples(data, width, height, wanted = 6) {
  const bins = new Map();
  const rim = Math.max(1, Math.round(Math.min(width, height) * .04));
  let total = 0, border = 0;
  for (let i = 0; i < width * height; i++) {
    const j = 4 * i;
    if (data[j + 3] < 128) continue;
    const p = lab(linear[data[j]], linear[data[j + 1]], linear[data[j + 2]]);
    const key = (Math.floor(p.L * 20) << 16) + (Math.round(p.a * 40) << 8) + Math.round(p.b * 40);
    let bin = bins.get(key);
    if (!bin) {
      bin = { L: 0, a: 0, b: 0, border: 0, pixels: [] };
      bins.set(key, bin);
    }
    bin.L += p.L; bin.a += p.a; bin.b += p.b;
    bin.pixels.push(i);
    total++;
    const x = i % width, y = Math.floor(i / width);
    if (x < rim || y < rim || x >= width - rim || y >= height - rim) {
      bin.border++; border++;
    }
  }

  const candidates = [...bins.values()];
  for (const bin of candidates) {
    const n = bin.pixels.length;
    bin.L /= n; bin.a /= n; bin.b /= n;
    bin.chroma = Math.hypot(bin.a, bin.b);
  }
  // Only discount neutrals repeated along the perimeter and their nearby
  // shades. Preserve black/white costumes and monochrome references.
  // Include lighter floor and shadow bands if neighbouring neutral bins
  // collectively occupy a substantial part of the rim.
  const neutrals = candidates.filter(p => p.chroma < .025);
  const backdrops = neutrals.filter(p => p.border > 0 &&
    neutrals.reduce((sum, q) => sum + (Math.abs(p.L - q.L) < .065 ? q.border : 0), 0) > border * .12);
  const colourful = candidates.reduce((sum, p) => sum + (p.chroma > .035 ? p.pixels.length : 0), 0);
  for (const p of candidates) {
    p.background = colourful > total * .01 && p.chroma < .025
      && backdrops.some(q => Math.abs(p.L - q.L) < .14);
    // Sublinear area keeps smaller accents competitive. Prefer midtones
    // over near-black folds and specular highlights of the same material.
    const tone = 1 - Math.abs(p.L - .6);
    p.weight = p.pixels.length ** .25 * (1 + 18 * p.chroma) * tone * (p.background ? .06 : 1);
    p.nearest = 1;
  }

  const picked = [];
  while (picked.length < wanted) {
    let best = null, score = 0;
    for (const p of candidates) {
      if (p.nearest < .035 || p.pixels.length < total * .00004) continue;
      const value = p.weight * p.nearest;
      if (value > score) { best = p; score = value; }
    }
    if (!best) break;
    picked.push(best);
    for (const p of candidates) {
      const sameBackdrop = best.background && p.background && Math.abs(best.L - p.L) < .25;
      p.nearest = sameBackdrop ? 0 : Math.min(p.nearest, distance(best, p));
    }
  }

  // Place small accents first. Common colours usually have many other
  // equally good locations, but a small detail may have only one.
  picked.sort((a, b) => a.pixels.length - b.pixels.length);
  const spacing = Math.min(width, height) * .42;
  const samples = [];
  for (const bin of picked) {
    // Prefer a representative pixel away from earlier markers, even when
    // the same material appears in multiple panels.
    let best, cost = Infinity;
    for (const i of bin.pixels) {
      const j = i * 4, x = i % width, y = Math.floor(i / width);
      const p = lab(linear[data[j]], linear[data[j + 1]], linear[data[j + 2]]);
      const edge = Math.min(x, y, width - 1 - x, height - 1 - y);
      let error = distance(p, bin) + .03 * Math.max(0, 1 - edge / (rim * 2));
      for (const s of samples) {
        error += .03 * Math.max(0, 1 - Math.hypot(x - s.x, y - s.y) / spacing);
      }
      if (error < cost) {
        cost = error;
        best = { x, y, rgb: [data[j], data[j + 1], data[j + 2]], lightness: p.L };
      }
    }
    samples.push(best);
  }
  return samples.sort((a, b) => a.lightness - b.lightness);
}
