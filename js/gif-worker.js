/* ==========================================================================
   moji: gif encoding worker (0.0.5)

   encodes timeline animation frames off the main thread, so the editor stays
   responsive. frames arrive one at a time (their pixel buffers are handed
   over, not copied), and the finished gif goes back as bytes. local only.
   ========================================================================== */

/* global importScripts, MojiGif */
importScripts('gif.js');

let encoder = null;

self.onmessage = (event) => {
  const message = event.data;
  if (message.type === 'start') {
    encoder = new MojiGif.Encoder(message.width, message.height, {
      loop: message.loop,
      transparent: message.transparent,
    });
  } else if (message.type === 'frame' && encoder) {
    encoder.addFrame(new Uint8ClampedArray(message.buffer), message.delay);
    self.postMessage({ type: 'progress', frames: encoder.frames });
  } else if (message.type === 'finish' && encoder) {
    const bytes = encoder.finish();
    encoder = null;
    self.postMessage({ type: 'done', buffer: bytes.buffer }, [bytes.buffer]);
  }
};
