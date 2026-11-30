/* ==========================================================================
   moji: animated gif encoder (0.0.5)

   a small, self-contained gif89a writer used for timeline animation export.
   everything happens on this device: frames go in as rgba pixels, a gif
   file comes out as bytes. no network, no third-party code.

   - each frame gets its own palette (up to 255 colors chosen by median cut
     from that frame's pixels; 256 when nothing is transparent)
   - transparency: pixels less than half opaque become the transparent
     index (gif has no partial transparency), and each frame clears the
     previous one (disposal 2) so moving emoji leave no trails
   - looping: a netscape 2.0 block makes the gif repeat forever; without it,
     the gif plays once
   - lzw compression as the gif specification describes

   works in a page (window.MojiGif) and in a worker (self.MojiGif).
   ========================================================================== */

(function (root) {
  'use strict';

  // ----- palette: median cut over a 15-bit color histogram -----

  function buildPalette(rgba, transparent, maxColors) {
    const counts = new Uint32Array(32768);
    const sums = new Float64Array(32768 * 3);
    for (let i = 0; i < rgba.length; i += 4) {
      if (transparent && rgba[i + 3] < 128) continue;
      const key = ((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3);
      counts[key] += 1;
      sums[key * 3] += rgba[i];
      sums[key * 3 + 1] += rgba[i + 1];
      sums[key * 3 + 2] += rgba[i + 2];
    }
    const entries = [];
    for (let key = 0; key < 32768; key += 1) {
      if (counts[key]) {
        const n = counts[key];
        entries.push({ key, n, r: sums[key * 3] / n, g: sums[key * 3 + 1] / n, b: sums[key * 3 + 2] / n });
      }
    }
    if (entries.length === 0) entries.push({ key: 0, n: 1, r: 0, g: 0, b: 0 });

    let boxes = [entries];
    while (boxes.length < maxColors) {
      // split the box with the widest color range (weighted by its size)
      let best = -1;
      let bestScore = 0;
      let bestChannel = 'r';
      boxes.forEach((box, i) => {
        if (box.length < 2) return;
        let n = 0;
        const range = {};
        ['r', 'g', 'b'].forEach((c) => {
          let lo = 255;
          let hi = 0;
          box.forEach((e) => { if (e[c] < lo) lo = e[c]; if (e[c] > hi) hi = e[c]; });
          range[c] = hi - lo;
        });
        box.forEach((e) => { n += e.n; });
        const channel = range.r >= range.g && range.r >= range.b ? 'r' : range.g >= range.b ? 'g' : 'b';
        const score = range[channel] * Math.sqrt(n);
        if (score > bestScore) {
          bestScore = score;
          best = i;
          bestChannel = channel;
        }
      });
      if (best === -1) break;
      const box = boxes[best].slice().sort((a, b) => a[bestChannel] - b[bestChannel]);
      let total = 0;
      box.forEach((e) => { total += e.n; });
      let acc = 0;
      let cut = 1;
      for (let i = 0; i < box.length - 1; i += 1) {
        acc += box[i].n;
        if (acc >= total / 2) {
          cut = i + 1;
          break;
        }
      }
      boxes.splice(best, 1, box.slice(0, cut), box.slice(cut));
    }

    const palette = boxes.map((box) => {
      let n = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      box.forEach((e) => { n += e.n; r += e.r * e.n; g += e.g * e.n; b += e.b * e.n; });
      return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
    });
    return palette;
  }

  function indexPixels(rgba, palette, transparent, transparentIndex) {
    const cache = new Int16Array(32768).fill(-1);
    const out = new Uint8Array(rgba.length / 4);
    for (let i = 0, p = 0; i < rgba.length; i += 4, p += 1) {
      if (transparent && rgba[i + 3] < 128) {
        out[p] = transparentIndex;
        continue;
      }
      const key = ((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3);
      let index = cache[key];
      if (index < 0) {
        const r = rgba[i];
        const g = rgba[i + 1];
        const b = rgba[i + 2];
        let best = 0;
        let bestDistance = Infinity;
        for (let c = 0; c < palette.length; c += 1) {
          const dr = palette[c][0] - r;
          const dg = palette[c][1] - g;
          const db = palette[c][2] - b;
          const d = dr * dr * 2 + dg * dg * 4 + db * db * 3;
          if (d < bestDistance) {
            bestDistance = d;
            best = c;
          }
        }
        index = best;
        cache[key] = index;
      }
      out[p] = index;
    }
    return out;
  }

  // ----- lzw (gif variant) -----

  function lzw(indices, minCodeSize) {
    const out = [];
    let bitBuffer = 0;
    let bitCount = 0;
    const clear = 1 << minCodeSize;
    const end = clear + 1;
    let codeSize = minCodeSize + 1;
    let next = end + 1;
    let dict = new Map();

    const write = (code) => {
      bitBuffer |= code << bitCount;
      bitCount += codeSize;
      while (bitCount >= 8) {
        out.push(bitBuffer & 255);
        bitBuffer >>>= 8;
        bitCount -= 8;
      }
    };

    write(clear);
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i += 1) {
      const k = indices[i];
      const key = (prefix << 8) | k;
      const found = dict.get(key);
      if (found !== undefined) {
        prefix = found;
        continue;
      }
      write(prefix);
      if (next < 4096) {
        dict.set(key, next);
        next += 1;
        if (next > (1 << codeSize) && codeSize < 12) codeSize += 1;
      } else {
        write(clear);
        dict = new Map();
        codeSize = minCodeSize + 1;
        next = end + 1;
      }
      prefix = k;
    }
    write(prefix);
    write(end);
    if (bitCount > 0) out.push(bitBuffer & 255);
    return out;
  }

  // ----- the file -----

  class Encoder {
    // options: { loop: true (repeat forever) | false (play once), transparent }
    constructor(width, height, options = {}) {
      this.width = width;
      this.height = height;
      this.loop = options.loop !== false;
      this.transparent = Boolean(options.transparent);
      this.bytes = [];
      this.frames = 0;
      this.writeHeader();
    }

    push(...values) {
      for (let i = 0; i < values.length; i += 1) this.bytes.push(values[i]);
    }

    word(value) {
      this.push(value & 255, (value >> 8) & 255);
    }

    writeHeader() {
      'GIF89a'.split('').forEach((c) => this.push(c.charCodeAt(0)));
      this.word(this.width);
      this.word(this.height);
      this.push(0x00, 0, 0); // no global color table; each frame has its own
      if (this.loop) {
        this.push(0x21, 0xFF, 0x0B);
        'NETSCAPE2.0'.split('').forEach((c) => this.push(c.charCodeAt(0)));
        this.push(0x03, 0x01, 0x00, 0x00, 0x00); // loop forever
      }
    }

    // rgba: width × height × 4 bytes; delay in hundredths of a second
    addFrame(rgba, delay) {
      const maxColors = this.transparent ? 255 : 256;
      const palette = buildPalette(rgba, this.transparent, maxColors);
      const transparentIndex = 255;
      const indices = indexPixels(rgba, palette, this.transparent, transparentIndex);

      // graphic control: delay, disposal, transparency
      const disposal = this.transparent ? 2 : 1;
      this.push(0x21, 0xF9, 0x04, (disposal << 2) | (this.transparent ? 1 : 0));
      this.word(Math.max(2, Math.round(delay)));
      this.push(this.transparent ? transparentIndex : 0, 0x00);

      // image descriptor with a 256-entry local color table
      this.push(0x2C);
      this.word(0);
      this.word(0);
      this.word(this.width);
      this.word(this.height);
      this.push(0x87);
      for (let c = 0; c < 256; c += 1) {
        const color = palette[c] || [0, 0, 0];
        this.push(color[0], color[1], color[2]);
      }

      // image data in sub-blocks of up to 255 bytes
      const data = lzw(indices, 8);
      this.push(8);
      for (let i = 0; i < data.length; i += 255) {
        const block = data.slice(i, i + 255);
        this.push(block.length, ...block);
      }
      this.push(0x00);
      this.frames += 1;
    }

    finish() {
      this.push(0x3B);
      return Uint8Array.from(this.bytes);
    }
  }

  root.MojiGif = { Encoder, buildPalette, lzw };
})(typeof self !== 'undefined' ? self : window);
