/* moji · mp4.js (0.0.6)
   ---------------------------------------------------------------------------
   a tiny mp4 writer for one h.264 video track, written for moji (no library,
   no network). the browser's own encoder (webcodecs VideoEncoder) makes the
   compressed frames; this file only packs them into a standard mp4 file
   (iso base media format): ftyp, then moov (the index, placed first so
   players can start at once), then mdat (the frames, in order).

   window.MojiMp4.mux({ width, height, timescale, avcC, samples })
     samples: [{ data: Uint8Array, duration, key: bool, offset? }] in decode
     order; duration and offset (composition offset, for encoders that
     reorder frames) are in timescale units. avcC is the decoder
     configuration record the encoder gives as decoderConfig.description.
     returns a Uint8Array.

   kept deliberately small: no audio, no fragments, no edit lists; 32-bit
   chunk offsets (moji refuses exports anywhere near 4 gb long before this).
   =========================================================================== */
(function () {
  'use strict';

  const encoder = new TextEncoder();

  function box(type, ...parts) {
    const size = 8 + parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(size);
    const view = new DataView(out.buffer);
    view.setUint32(0, size);
    out.set(encoder.encode(type), 4);
    let at = 8;
    parts.forEach((p) => { out.set(p, at); at += p.length; });
    return out;
  }

  // a full box: version and flags before the content
  function fullBox(type, version, flags, ...parts) {
    return box(type, u8(version), u24(flags), ...parts);
  }

  function u8(n) { return Uint8Array.of(n & 255); }
  function u16(n) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, n); return b; }
  function u24(n) { return Uint8Array.of((n >> 16) & 255, (n >> 8) & 255, n & 255); }
  function u32(n) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0); return b; }
  function i32(n) { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, n); return b; }
  function zeros(n) { return new Uint8Array(n); }
  function concat(list) {
    const out = new Uint8Array(list.reduce((n, p) => n + p.length, 0));
    let at = 0;
    list.forEach((p) => { out.set(p, at); at += p.length; });
    return out;
  }

  // the identity matrix every track and movie header carries
  const MATRIX = concat([u32(0x00010000), u32(0), u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x40000000)]);

  function moov(o, mdatOffset) {
    const { width, height, timescale, avcC, samples } = o;
    const duration = samples.reduce((n, s) => n + s.duration, 0);
    const movieScale = 1000;
    const movieDuration = Math.round((duration / timescale) * movieScale);

    const mvhd = fullBox('mvhd', 0, 0,
      u32(0), u32(0), u32(movieScale), u32(movieDuration),
      u32(0x00010000), u16(0x0100), zeros(10), MATRIX, zeros(24), u32(2));

    const tkhd = fullBox('tkhd', 0, 3,
      u32(0), u32(0), u32(1), u32(0), u32(movieDuration),
      zeros(8), u16(0), u16(0), u16(0), u16(0), MATRIX,
      u32(width * 65536), u32(height * 65536));

    const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(duration), u16(0x55c4), u16(0)); // language: und
    const hdlr = fullBox('hdlr', 0, 0, u32(0), encoder.encode('vide'), zeros(12), encoder.encode('moji video\0'));

    const avc1 = box('avc1',
      zeros(6), u16(1),                 // reserved, data reference index
      zeros(16),                        // pre-defined and reserved
      u16(width), u16(height),
      u32(0x00480000), u32(0x00480000), // 72 dpi
      u32(0), u16(1),                   // reserved, frame count
      zeros(32),                        // compressor name
      u16(0x0018), u16(0xffff),         // depth, pre-defined
      box('avcC', avcC),
      box('pasp', u32(1), u32(1)));
    const stsd = fullBox('stsd', 0, 0, u32(1), avc1);

    // durations, run-length coded
    const runs = [];
    samples.forEach((s) => {
      const last = runs[runs.length - 1];
      if (last && last[1] === s.duration) last[0] += 1;
      else runs.push([1, s.duration]);
    });
    const stts = fullBox('stts', 0, 0, u32(runs.length), ...runs.map(([n, d]) => concat([u32(n), u32(d)])));

    const keys = [];
    samples.forEach((s, i) => { if (s.key) keys.push(i + 1); });
    const stss = fullBox('stss', 0, 0, u32(keys.length), ...keys.map(u32));

    const stsz = fullBox('stsz', 0, 0, u32(0), u32(samples.length), ...samples.map((s) => u32(s.data.length)));
    const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(samples.length), u32(1)); // one chunk holds every frame
    const stco = fullBox('stco', 0, 0, u32(1), u32(mdatOffset));

    const parts = [stsd, stts];
    if (samples.some((s) => s.offset)) {
      parts.push(fullBox('ctts', 1, 0, u32(samples.length), ...samples.map((s) => concat([u32(1), i32(s.offset || 0)]))));
    }
    parts.push(stss, stsz, stsc, stco);
    const stbl = box('stbl', ...parts);

    const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));
    const vmhd = fullBox('vmhd', 0, 1, zeros(8));
    const minf = box('minf', vmhd, dinf, stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    const trak = box('trak', tkhd, mdia);
    return box('moov', mvhd, trak);
  }

  function mux(options) {
    const ftyp = box('ftyp', encoder.encode('isom'), u32(512), encoder.encode('isomiso2avc1mp41'));
    const dataSize = options.samples.reduce((n, s) => n + s.data.length, 0);
    // the index's size does not depend on the offset it holds, so measure first
    const probe = moov(options, 0);
    const mdatOffset = ftyp.length + probe.length + 8;
    const index = moov(options, mdatOffset);
    const out = new Uint8Array(mdatOffset + dataSize);
    out.set(ftyp, 0);
    out.set(index, ftyp.length);
    const view = new DataView(out.buffer);
    view.setUint32(ftyp.length + index.length, 8 + dataSize);
    out.set(encoder.encode('mdat'), ftyp.length + index.length + 4);
    let at = mdatOffset;
    options.samples.forEach((s) => { out.set(s.data, at); at += s.data.length; });
    return out;
  }

  window.MojiMp4 = { mux };
})();
