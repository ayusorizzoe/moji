/* ==========================================================================
   moji: editor (0.0.2)

   structure
   1. configuration
   2. document model
   3. history (backed by js/history.js)
   4. view (zoom and pan)
   5. emoji rendering
   6. stage rendering
   7. editing operations
   7b. selection and transforms
   7c. object menu, grouping and stacking
   8. modes
   8b. tools shape
   9. panels
   10. tools panel
   11. canvas properties
   12. emoji picker
   13. export
   14. stage input (tap, long press, drag, pinch, pan, wheel)
   15. keyboard and global guards
   16. autosave (local persistence)
   17. timeline (scrubbing, playback, branches)
   18. caption and toast
   19. startup
   20. emoji data
   ========================================================================== */

(function () {
  'use strict';


  /* 1. configuration
     ======================================================================== */

  const H = window.MojiHistory;

  const DEFAULT_CANVAS = { width: 1080, height: 1920, background: '#000000' };
  const TRANSPARENT = 'transparent';     // the canvas background value for "no background"
  const CANVAS_MIN_SIZE = 64;
  const CANVAS_MAX_SIZE = 4096;          // keeps exports within mobile canvas limits

  const DEFAULT_EMOJI_SIZE = 120;        // artwork px (font size of a placed emoji)
  const MIN_EMOJI_SIZE = 8;              // artwork px limits for resizing
  const MAX_EMOJI_SIZE = 4000;
  const RENDER_STYLE_NATIVE = 'native';  // the platform's own color emoji font

  const GRID_WORLD_STEP = 120;           // artwork px between minor grid lines at base level
  const GRID_MIN_SCREEN_STEP = 24;       // screen px; grid steps are kept within [24, 120)
  const GRID_MAJOR_EVERY = 5;

  const TAP_SLOP = 8;                    // screen px a pointer may travel and still count as a tap
  const MIN_HIT_RADIUS = 22;             // screen px, so tiny emoji stay reachable by touch
  const LONG_PRESS_MS = 420;             // hold this long on an emoji to start editing
  const CYCLE_RADIUS = 18;
  const MULTI_TAP_MS = 450;              // a second-finger tap must lift within this time
  const SELECTION_PAD = 6;               // screen px around the selection outline
  const MIN_FRAME_SIZE = 44;             // screen px: the outline never draws smaller than this
  const HANDLE_RADIUS = 22;              // screen px touch target of a transform handle
  const HANDLE_DOT = 5.5;                // screen px visible handle radius (the touch target stays HANDLE_RADIUS)
  const ROTATE_HANDLE_OFFSET = 26;       // screen px above the outline

  const ZOOM_MIN_FACTOR = 0.1;           // relative to the fit scale
  const ZOOM_MAX_FACTOR = 40;
  const PANEL_HIDE_DELAY = 400;          // ms; matches the css sheet/panel transitions
  const RECENTER_DURATION = 420;         // ms
  const WHEEL_ZOOM_SPEED = 0.0018;       // per wheel delta pixel
  const PINCH_ZOOM_SPEED = 0.01;         // per ctrl+wheel delta pixel (trackpad pinch)

  const PLAYBACK_STEP_MS = 700;          // ms per event at 1× (a steady rhythm, not real time)
  const PLAYBACK_SPEEDS = [0.5, 1, 2, 4];

  const STORAGE_KEY = 'moji.project';
  const STORAGE_BACKUP_KEY = 'moji.project.unrestored';
  const STORAGE_V1_BACKUP_KEY = 'moji.project.v1-backup';
  const SAVE_DELAY = 400;                // ms of quiet before an autosave write

  const reducedMotion = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : { matches: false };


  /* 2. document model
     ------------------------------------------------------------------------
     the artwork is a list of independent objects. nothing is ever flattened
     into a bitmap: the stage and the export are both redrawn from this data.

     coordinates are artwork pixels with the origin at the canvas center, so
     resizing the canvas symmetrically never moves any object.

     emoji object fields:
       id           stable unique identifier
       type         'emoji'
       emoji        the emoji character sequence
       renderStyle  rendering style identifier ('native')
       x, y         center position in artwork coordinates
       size         font size in artwork px (uniform scale)
       rotation     radians
       order        creation order (monotonic)
       createdAt    timestamp (ms)
       groupId      optional: objects sharing a groupId form one group

     array order of doc.objects is the stacking order (last = topmost).
     objects are never changed in place: every edit makes new objects, so
     history snapshots can safely share them.

     doc is the live state of the active branch: its artwork plus its
     undo and redo stacks (see js/history.js).
     ======================================================================== */

  const doc = {
    canvas: { ...DEFAULT_CANVAS },
    objects: [],
    undo: [],
    redo: [],
  };

  let project = null;
  let nextOrder = 1;

  function createId(prefix) {
    return H.createId(prefix);
  }

  function createEmojiObject(emoji, x, y) {
    return {
      id: createId('obj'),
      type: 'emoji',
      emoji,
      renderStyle: RENDER_STYLE_NATIVE,
      x,
      y,
      size: DEFAULT_EMOJI_SIZE,
      rotation: 0,
      order: nextOrder++,
      createdAt: Date.now(),
    };
  }

  function findObjectIndex(id) {
    return doc.objects.findIndex((o) => o.id === id);
  }

  function setLiveState(state) {
    doc.canvas = state.canvas;
    doc.objects = state.objects;
    doc.undo = state.undo;
    doc.redo = state.redo;
  }

  // creation order continues after every object that exists in any branch
  function computeNextOrder() {
    let max = 0;
    const see = (o) => { if (o && o.order > max) max = o.order; };
    project.base.objects.forEach(see);
    project.branches.forEach((branch) => {
      branch.events.forEach((event) => {
        const op = event.op;
        if (!op) return;
        see(op.object);
        if (op.objects) op.objects.forEach(see);
      });
    });
    return max + 1;
  }


  /* 3. history
     ------------------------------------------------------------------------
     every edit is an operation recorded as an event on the active branch.
     undo and redo are events too, so the timeline shows the whole creative
     process. see js/history.js for the model.
     ======================================================================== */

  function recordEvent(event) {
    // an open preview (drawing, repeat, reflection) is never kept silently:
    // any other change to the artwork cancels it first
    if (preview.kind) cancelPreview();
    H.append(project, project.activeId, event);
    H.step(doc, event);
    onDocumentChanged();
  }

  function commit(op) {
    recordEvent(H.makeEvent('op', op));
  }

  function canUndo() {
    return doc.undo.length > 0;
  }

  function canRedo() {
    return doc.redo.length > 0;
  }

  function undo() {
    // undo while adjusting a preview undoes the preview (nothing was kept)
    if (cancelPreview()) return;
    if (canUndo()) recordEvent(H.makeEvent('undo'));
  }

  function redo() {
    if (canRedo()) recordEvent(H.makeEvent('redo'));
  }


  /* 4. view (zoom and pan)
     ------------------------------------------------------------------------
     screen = artwork * scale + translate. the view never touches the
     document: zooming changes only how the artwork is displayed.
     ======================================================================== */

  const view = { scale: 1, tx: 0, ty: 0, fitScale: 1 };

  function worldToScreen(x, y) {
    return { x: x * view.scale + view.tx, y: y * view.scale + view.ty };
  }

  function screenToWorld(x, y) {
    return { x: (x - view.tx) / view.scale, y: (y - view.ty) / view.scale };
  }

  function canvasScreenRect() {
    const { width, height } = scene().canvas;
    const topLeft = worldToScreen(-width / 2, -height / 2);
    return { x: topLeft.x, y: topLeft.y, w: width * view.scale, h: height * view.scale };
  }

  function clampScale(scale) {
    const min = view.fitScale * ZOOM_MIN_FACTOR;
    const max = Math.max(view.fitScale * ZOOM_MAX_FACTOR, 8);
    return Math.min(max, Math.max(min, scale));
  }

  function zoomAt(sx, sy, factor) {
    const next = clampScale(view.scale * factor);
    const ratio = next / view.scale;
    view.tx = sx - (sx - view.tx) * ratio;
    view.ty = sy - (sy - view.ty) * ratio;
    view.scale = next;
    requestRender();
  }

  function panBy(dx, dy) {
    view.tx += dx;
    view.ty += dy;
    requestRender();
  }

  // phones: the canvas fills the whole screen behind the controls, like a
  // story. it covers the screen when that crops only a little (9:16 on a
  // tall phone); a shape far from the screen's own (1:1, 16:9) fits the
  // full width or height instead, so nothing important is cut off.
  const PHONE_MAX_SHORT_SIDE = 600;   // css px
  const PHONE_MAX_COVER_CROP = 1.3;   // cover scale / contain scale

  function isPhoneLayout() {
    return Math.min(viewportWidth, viewportHeight) < PHONE_MAX_SHORT_SIDE;
  }

  // the bottom of the top-row controls (layout offsets, unaffected by animations)
  function topControlsBottom() {
    return Math.max(dom.cornerBar.offsetTop + dom.cornerBar.offsetHeight,
      dom.toolsBar.offsetTop + dom.toolsAnchor.offsetHeight);
  }

  // the view that fits the whole canvas between the top and bottom controls
  // (on phones, the whole screen)
  function computeFitView() {
    const canvas = scene().canvas;
    if (isPhoneLayout() && viewportWidth && viewportHeight) {
      const contain = Math.min(viewportWidth / canvas.width, viewportHeight / canvas.height);
      const cover = Math.max(viewportWidth / canvas.width, viewportHeight / canvas.height);
      return {
        scale: cover / contain <= PHONE_MAX_COVER_CROP ? cover : contain,
        tx: viewportWidth / 2,
        ty: viewportHeight / 2,
      };
    }

    // layout offsets (not bounding rects) so control animations never affect the fit
    const corner = dom.cornerBar; // the upper-left corner control
    const tools = dom.toolsBar;
    const labelSpace = labelFullHeight + 6;

    const left = corner.offsetLeft;
    const right = tools.offsetLeft + tools.offsetWidth;
    const top = Math.max(corner.offsetTop + corner.offsetHeight,
      tools.offsetTop + dom.toolsAnchor.offsetHeight) + 8 + labelSpace;
    const bottom = dom.timelineBar.offsetTop - 12;

    const availW = Math.max(1, right - left);
    const availH = Math.max(1, bottom - top);
    return {
      scale: Math.min(availW / scene().canvas.width, availH / scene().canvas.height),
      tx: left + availW / 2,
      ty: top + availH / 2,
    };
  }

  function fitView() {
    cancelViewAnimation();
    const target = computeFitView();
    view.fitScale = target.scale;
    view.scale = target.scale;
    view.tx = target.tx;
    view.ty = target.ty;
    requestRender();
  }

  // smoothly return to the fitted, centered view. affects only the view:
  // no history entry, no change to the artwork.
  let viewAnimation = null;

  function cancelViewAnimation() {
    if (viewAnimation) cancelAnimationFrame(viewAnimation);
    viewAnimation = null;
  }

  function recenterView() {
    const target = computeFitView();
    view.fitScale = target.scale;
    glideViewTo(target);
  }

  // glides the view to { scale, tx, ty } (at once with reduced motion)
  function glideViewTo(target) {
    cancelViewAnimation();

    if (reducedMotion.matches) {
      view.scale = target.scale;
      view.tx = target.tx;
      view.ty = target.ty;
      requestRender();
      return;
    }

    // world origin is the canvas center, so (tx, ty) is the canvas center on screen
    const from = { logScale: Math.log(view.scale), tx: view.tx, ty: view.ty };
    const to = { logScale: Math.log(target.scale), tx: target.tx, ty: target.ty };
    const start = performance.now();
    const ease = (t) => 1 - Math.pow(1 - t, 4);

    const step = (now) => {
      const t = Math.min(1, (now - start) / RECENTER_DURATION);
      const e = ease(t);
      view.scale = Math.exp(from.logScale + (to.logScale - from.logScale) * e);
      view.tx = from.tx + (to.tx - from.tx) * e;
      view.ty = from.ty + (to.ty - from.ty) * e;
      requestRender();
      viewAnimation = t < 1 ? requestAnimationFrame(step) : null;
    };
    viewAnimation = requestAnimationFrame(step);
  }


  /* 5. emoji rendering
     ------------------------------------------------------------------------
     emoji are drawn with the platform's own color emoji font (apple color
     emoji on apple devices). glyphs are drawn fresh from the font at the
     exact on-screen or export size every time, never from a cached bitmap.
     ======================================================================== */

  let emojiFontFamily = 'sans-serif';
  const glyphMetrics = new Map();
  const measureContext = document.createElement('canvas').getContext('2d');

  // offsets that center each glyph's visible box on its position
  function getGlyphMetrics(emoji) {
    let metrics = glyphMetrics.get(emoji);
    if (metrics) return metrics;

    measureContext.font = '100px ' + emojiFontFamily;
    measureContext.textAlign = 'center';
    measureContext.textBaseline = 'alphabetic';
    const m = measureContext.measureText(emoji);
    const ascent = m.actualBoundingBoxAscent;
    const descent = m.actualBoundingBoxDescent;

    if (typeof ascent === 'number' && typeof descent === 'number' && ascent + descent > 0) {
      metrics = {
        baseline: 'alphabetic',
        dx: (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 200,
        dy: (ascent - descent) / 200,
      };
    } else {
      metrics = { baseline: 'middle', dx: 0, dy: 0 };
    }
    glyphMetrics.set(emoji, metrics);
    return metrics;
  }

  // the visible ink of each glyph, measured once from its pixels: center
  // offset and size in em units. measureText alone is not enough: some
  // browsers report the font's full em box for color emoji, so a wide or
  // short glyph (🏔️, 🚗) would sit off-center in its outline.
  const glyphInk = new Map();
  const INK_SIZE = 100;
  const INK_BOX = 256;
  const inkCanvas = document.createElement('canvas');
  inkCanvas.width = INK_BOX;
  inkCanvas.height = INK_BOX;
  const inkContext = inkCanvas.getContext('2d', { willReadFrequently: true });

  function getGlyphInk(emoji) {
    let ink = glyphInk.get(emoji);
    if (ink) return ink;
    ink = { cx: 0, cy: 0, w: 1, h: 1 };
    try {
      const metrics = getGlyphMetrics(emoji);
      const ctx = inkContext;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, INK_BOX, INK_BOX);
      ctx.font = INK_SIZE + 'px ' + emojiFontFamily;
      ctx.textAlign = 'center';
      ctx.textBaseline = metrics.baseline;
      ctx.fillStyle = '#000000';
      const c = INK_BOX / 2;
      ctx.fillText(emoji, c + metrics.dx * INK_SIZE, c + metrics.dy * INK_SIZE);
      const data = ctx.getImageData(0, 0, INK_BOX, INK_BOX).data;
      let minX = INK_BOX;
      let minY = INK_BOX;
      let maxX = -1;
      let maxY = -1;
      for (let y = 0; y < INK_BOX; y += 1) {
        for (let x = 0; x < INK_BOX; x += 1) {
          if (data[(y * INK_BOX + x) * 4 + 3] > 24) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      const w = maxX - minX + 1;
      const h = maxY - minY + 1;
      // nothing drawn, or noise from canvas fingerprinting protection: keep
      // the plain em box
      if (maxX >= 0 && w < INK_BOX * 0.9 && h < INK_BOX * 0.9) {
        ink = {
          cx: ((minX + maxX + 1) / 2 - c) / INK_SIZE,
          cy: ((minY + maxY + 1) / 2 - c) / INK_SIZE,
          w: w / INK_SIZE,
          h: h / INK_SIZE,
        };
      }
    } catch (error) {
      // unreadable canvas: the em box is a fine fallback
    }
    glyphInk.set(emoji, ink);
    return ink;
  }

  // half the visible width and height of an object, in artwork px
  function objectHalfSize(object) {
    const ink = getGlyphInk(object.emoji);
    return { hw: (ink.w * object.size) / 2, hh: (ink.h * object.size) / 2 };
  }

  // draws one emoji object with its visible center at (cx, cy) and a font
  // size of px; rotation turns it around that visible center, and flipX /
  // flipY mirror it there (the ink is centered, so a mirror never moves it)
  function drawEmoji(ctx, object, cx, cy, px) {
    if (px < 0.5) return;
    if (object.alpha !== undefined && object.alpha <= 0.01) return;
    const metrics = getGlyphMetrics(object.emoji);
    const ink = getGlyphInk(object.emoji);
    ctx.save();
    if (object.alpha !== undefined) ctx.globalAlpha *= Math.min(1, object.alpha);
    ctx.translate(cx, cy);
    if (object.rotation) ctx.rotate(object.rotation);
    // mirroring flips the drawn glyph in its own frame (the glyph is still
    // drawn fresh from the font; nothing is rasterized)
    if (object.flipX || object.flipY) ctx.scale(object.flipX ? -1 : 1, object.flipY ? -1 : 1);
    ctx.font = px + 'px ' + emojiFontFamily;
    ctx.textAlign = 'center';
    ctx.textBaseline = metrics.baseline;
    ctx.fillStyle = '#000000';
    ctx.fillText(object.emoji, (metrics.dx - ink.cx) * px, (metrics.dy - ink.cy) * px);
    ctx.restore();
  }


  /* 6. stage rendering
     ======================================================================== */

  const dom = {};
  let stageContext = null;
  let viewportWidth = 0;
  let viewportHeight = 0;

  // safe areas (notch, rounded corners, home indicator) and the on-screen
  // keyboard, for the panels and menus that js places itself. the css uses
  // env(safe-area-inset-*) directly; js measures them with a probe.
  const safe = { top: 0, right: 0, bottom: 0, left: 0 };
  let safeProbe = null;
  let keyboardInset = 0; // px of the layout viewport the keyboard covers

  function measureSafeArea() {
    if (!safeProbe) {
      safeProbe = document.createElement('div');
      safeProbe.setAttribute('aria-hidden', 'true');
      safeProbe.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none;' +
        'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
      document.body.appendChild(safeProbe);
    }
    const cs = getComputedStyle(safeProbe);
    safe.top = parseFloat(cs.paddingTop) || 0;
    safe.right = parseFloat(cs.paddingRight) || 0;
    safe.bottom = parseFloat(cs.paddingBottom) || 0;
    safe.left = parseFloat(cs.paddingLeft) || 0;
  }

  // the keyboard shrinks the visual viewport but not the layout (moji asks
  // for interactive-widget=resizes-visual), so the canvas, its view and the
  // artwork never move for it. only while the page is not pinch-zoomed: a
  // zoomed page also has a smaller visual viewport
  function updateKeyboardInset() {
    const vv = window.visualViewport;
    let inset = 0;
    if (vv && Math.abs(vv.scale - 1) < 0.01) {
      inset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      if (inset < 80) inset = 0; // a browser toolbar, not a keyboard
    }
    if (inset === keyboardInset) return false;
    keyboardInset = inset;
    document.documentElement.style.setProperty('--keyboard-inset', inset + 'px');
    document.body.dataset.keyboard = String(inset > 0);
    return true;
  }

  function revealField(field) {
    if (document.activeElement !== field) return;
    const list = field.closest('.gallery__grid, .branches__list, .layers__scroll, .help__body');
    if (!list) return;
    const box = field.getBoundingClientRect();
    const area = list.getBoundingClientRect();
    const limit = Math.min(area.bottom, (window.visualViewport ? window.visualViewport.height : window.innerHeight)) - 12;
    if (box.bottom > limit) list.scrollTop += box.bottom - limit;
    else if (box.top < area.top + 8) list.scrollTop -= area.top + 8 - box.top;
  }

  // the lowest point js-placed panels may reach
  function visibleBottom() {
    return viewportHeight - Math.max(safe.bottom, keyboardInset);
  }
  let pixelRatio = 1;
  let renderQueued = false;

  function requestRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(render);
  }

  let stageLeft = 0;
  let stageTop = 0;

  // match the stage's pixel buffer to its current css size. on ios safari the
  // stage height follows the dynamic viewport (100dvh), which changes as the
  // browser toolbars show and hide, often without a window resize event. a
  // buffer that no longer matches its css box is stretched by the browser,
  // which misplaces the drawing, taps, and zoom. returns true if it changed.
  function measureStage() {
    const width = dom.stage.clientWidth;
    const height = dom.stage.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    const rect = dom.stage.getBoundingClientRect();
    stageLeft = rect.left;
    stageTop = rect.top;
    if (width === viewportWidth && height === viewportHeight && ratio === pixelRatio) return false;

    const previousWidth = viewportWidth;
    const previousHeight = viewportHeight;
    viewportWidth = width;
    viewportHeight = height;
    pixelRatio = ratio;
    dom.stage.width = Math.round(width * ratio);
    dom.stage.height = Math.round(height * ratio);

    // keep the artwork centered where it was when the viewport changes
    if (previousWidth) {
      view.tx += (width - previousWidth) / 2;
      view.ty += (height - previousHeight) / 2;
    }
    return true;
  }

  function resizeStage() {
    measureStage();
    requestRender();
  }

  // pointer position relative to the stage, in css px
  function stagePoint(event) {
    return { x: event.clientX - stageLeft, y: event.clientY - stageTop };
  }

  // the checkerboard drawn inside a transparent canvas while editing: an
  // aid on screen only (renderArtwork, used for every export, never draws it)
  const CHECKER_CELL = 8; // css px
  let checkerTile = null;

  function checkerPattern(ctx, x0, y0) {
    if (!checkerTile) {
      checkerTile = document.createElement('canvas');
    }
    const ratio = pixelRatio;
    const size = Math.round(CHECKER_CELL * 2 * ratio);
    if (checkerTile.width !== size) {
      checkerTile.width = size;
      checkerTile.height = size;
      const t = checkerTile.getContext('2d');
      t.fillStyle = '#EEF1F6';
      t.fillRect(0, 0, size, size);
      t.fillStyle = '#D3D9E3';
      t.fillRect(0, 0, size / 2, size / 2);
      t.fillRect(size / 2, size / 2, size / 2, size / 2);
    }
    const pattern = ctx.createPattern(checkerTile, 'repeat');
    // tile in device pixels, anchored to the canvas corner
    if (pattern.setTransform && window.DOMMatrix) {
      pattern.setTransform(new DOMMatrix([1 / ratio, 0, 0, 1 / ratio, x0, y0]));
    }
    return pattern;
  }

  // how visible artwork outside the canvas is: hidden while the canvas fills
  // the screen (the fitted phone view or closer), faint once zoomed out,
  // fading between the two as you pinch
  const OVERFLOW_FAINT = 0.3;
  let outsideAlpha = OVERFLOW_FAINT;

  function overflowAlpha(rect) {
    if (!viewportWidth || !viewportHeight) return OVERFLOW_FAINT;
    const fullness = Math.max(rect.w / viewportWidth, rect.h / viewportHeight);
    const t = Math.min(1, Math.max(0, (fullness - 0.85) / 0.13));
    return OVERFLOW_FAINT * (1 - t);
  }

  function render() {
    renderQueued = false;
    measureStage(); // safety net: never draw into a stretched buffer
    const ctx = stageContext;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, dom.stage.width, dom.stage.height);
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

    // canvas surface, edges snapped to device pixels for a crisp boundary
    const rect = canvasScreenRect();
    const snap = (v) => Math.round(v * pixelRatio) / pixelRatio;
    const x0 = snap(rect.x);
    const y0 = snap(rect.y);
    const shown = scene();
    const x1 = snap(rect.x + rect.w);
    const y1 = snap(rect.y + rect.h);
    const background = (shown === doc && backgroundPreview) || shown.canvas.background;
    ctx.fillStyle = background === TRANSPARENT ? checkerPattern(ctx, x0, y0) : background;
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);

    // objects in stacking order, in two passes: fully inside the canvas,
    // then faintly (or not at all) outside it. the overflow mask is only
    // drawing: positions, hit testing and exports are unaffected.
    outsideAlpha = overflowAlpha(rect);
    const scale = view.scale;
    const visible = [];
    const dimmed = Boolean(groupEdit.id) && shown === doc && !timeline.open;
    for (const object of shown.objects) {
      if (object.hidden) continue;
      const px = object.size * scale;
      const sx = object.x * scale + view.tx;
      const sy = object.y * scale + view.ty;
      if (sx + px < 0 || sx - px > viewportWidth || sy + px < 0 || sy - px > viewportHeight) continue;
      // over the 🗑️, what is being dragged fades; while a group is being
      // edited the rest of the artwork dims (interface only, both)
      let drawn = trash.armed && selection.ids.has(object.id) ? { ...object, alpha: 0.4 } : object;
      if (dimmed) {
        const fade = object.groupId !== groupEdit.id ? GROUP_EDIT_DIM
          : selection.ids.size && !selection.ids.has(object.id) ? GROUP_EDIT_UNSELECTED : 1;
        if (fade < 1) drawn = { ...drawn, alpha: (drawn.alpha === undefined ? 1 : drawn.alpha) * fade };
      }
      visible.push({ object: drawn, px, sx, sy, overflows: sx - px < x0 || sx + px > x1 || sy - px < y0 || sy + px > y1 });
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, x1 - x0, y1 - y0);
    ctx.clip();
    visible.forEach((v) => drawEmoji(ctx, v.object, v.sx, v.sy, v.px));
    ctx.restore();
    if (outsideAlpha > 0.01 && visible.some((v) => v.overflows)) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, viewportWidth, viewportHeight);
      ctx.rect(x0, y0, x1 - x0, y1 - y0);
      ctx.clip('evenodd');
      ctx.globalAlpha = outsideAlpha;
      visible.forEach((v) => { if (v.overflows) drawEmoji(ctx, v.object, v.sx, v.sy, v.px); });
      ctx.restore();
    }

    // the hint on an empty artwork, then the selection outline and handles
    // (interface only: drawn on the stage, never in exports or thumbnails)
    drawEmptyHint(ctx, x0, y0, x1, y1, background);
    if (dimmed) drawGroupEditOutline(ctx);
    if (!timeline.open && selection.ids.size) drawSelection(ctx);
    drawMagnetMarks(ctx);
    drawLasso(ctx);
    drawPreview(ctx, x0, y0, x1, y1);
    drawStrokeTrace(ctx);
    // adaptive sliders follow the view (zooming out reaches further)
    if (preview.kind) syncAdjustSheet();

    updateGrid();
    positionCanvasLabel(rect);
    if (openPanel === 'canvas') positionCanvasPanel();
    if (menuOpen) positionObjectMenu();
    positionBubbleTrigger();
    updateStatus();
    if (layers.open) {
      renderLayers();
      positionLayersPanel();
    }
    if (tour.step) updateTutorial();
  }

  // empty artwork: a quiet line near the bottom of the canvas saying how to
  // begin, for anyone who skipped the intro or comes back to an empty
  // project. drawn on the stage only (renderArtwork never draws it), so it
  // is never exported, never in a thumbnail and never in the project; it
  // never takes a tap (the stage handles taps as if it were not there).
  // shown only while ordinary editing is available: not during the welcome
  // or the intro, while placing, in the picker, or with the timeline open.
  function emptyHintText() {
    if (!libraryReady || doc.objects.length || welcome.open || tour.step || timeline.open ||
        mode !== 'idle' || openPanel === 'picker') return '';
    return `${usingMouse() ? 'click' : 'tap'} 🎨 then + to add your first emoji`;
  }

  function isLightColor(color) {
    if (color === TRANSPARENT) return true; // the light checkerboard
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color || '');
    if (!m) return false;
    const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 150;
  }

  let hintFont = null;

  function drawEmptyHint(ctx, x0, y0, x1, y1, background) {
    const text = emptyHintText();
    if (!text) return;
    // the part of the canvas that is on screen and clear of the controls
    const top = Math.max(y0, topControlsBottom() + 8);
    const bottom = Math.min(y1, dom.timelineBar.getBoundingClientRect().top - 12, viewportHeight);
    const left = Math.max(x0, 0);
    const right = Math.min(x1, viewportWidth);
    if (bottom - top < 60 || right - left < 120) return;
    ctx.save();
    if (!hintFont) hintFont = `700 15px ${getComputedStyle(document.body).fontFamily}, ${emojiFontFamily}`;
    ctx.font = hintFont;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = isLightColor(background) ? 'rgba(29, 29, 31, 0.5)' : 'rgba(255, 255, 255, 0.55)';
    const maxWidth = right - left - 32;
    const lines = ctx.measureText(text).width <= maxWidth
      ? [text]
      : [text.slice(0, text.indexOf(' to ')), text.slice(text.indexOf(' to ') + 1)];
    const cx = (left + right) / 2;
    const lineHeight = 20;
    let y = bottom - 24 - (lines.length - 1) * lineHeight;
    lines.forEach((line) => {
      ctx.fillText(line, cx, y);
      y += lineHeight;
    });
    ctx.restore();
  }

  // keep the css grid aligned with the artwork origin at a quiet density
  function updateGrid() {
    let step = GRID_WORLD_STEP * view.scale;
    while (step < GRID_MIN_SCREEN_STEP) step *= GRID_MAJOR_EVERY;
    while (step >= GRID_MIN_SCREEN_STEP * GRID_MAJOR_EVERY) step /= GRID_MAJOR_EVERY;
    const major = step * GRID_MAJOR_EVERY;

    const mod = (a, n) => ((a % n) + n) % n;
    const mx = mod(view.tx, major);
    const my = mod(view.ty, major);
    const sx = mod(view.tx, step);
    const sy = mod(view.ty, step);

    dom.workspace.style.backgroundSize =
      `${major}px ${major}px, ${major}px ${major}px, ${step}px ${step}px, ${step}px ${step}px`;
    dom.workspace.style.backgroundPosition =
      `${mx}px ${my}px, ${mx}px ${my}px, ${sx}px ${sy}px, ${sx}px ${sy}px`;
  }

  let labelFullHeight = 30; // the label's height outside the canvas
  let labelMorphTimer = null;
  const labelState = { inside: null, width: '', miniW: '', miniH: '', miniBg: '' };

  function positionCanvasLabel(rect) {
    // outside, just above the canvas, when there is room below the top
    // controls; otherwise a round button in ⚙️'s place (⚙️ steps aside)
    const label = dom.canvasLabel;
    const morphing = label.classList.contains('is-morphing');
    if (!labelState.inside && !morphing && label.offsetHeight) labelFullHeight = label.offsetHeight;
    const inside = rect.y - labelFullHeight - 6 < topControlsBottom() + 6;

    if (labelState.inside !== inside) {
      // animate the move between the two places (not on the first layout)
      if (labelState.inside === null) {
        // first layout: take its place without animating
        label.style.transition = 'none';
        dom.cornerBar.style.transition = 'none'; // ❓ too: no slide on page load
        requestAnimationFrame(() => requestAnimationFrame(() => {
          label.style.transition = '';
          dom.cornerBar.style.transition = '';
        }));
      } else if (!reducedMotion.matches) {
        label.classList.add('is-morphing');
        clearTimeout(labelMorphTimer);
        labelMorphTimer = setTimeout(() => label.classList.remove('is-morphing'), PANEL_HIDE_DELAY + 80);
      }
      labelState.inside = inside;
      label.dataset.inside = String(inside);
      // the round canvas button takes ⚙️'s place; ⚙️ returns with the label
      document.body.dataset.canvasButton = String(inside);
      updateToolsCover(); // ❓ moved, so the tools may now reach it
    }

    // explicit widths so the capsule and the circle morph into each other
    const size = dom.cornerBar.offsetHeight;
    const width = inside ? size + 'px' : (dom.canvasLabelText.offsetWidth + 24) + 'px';
    if (labelState.width !== width) {
      labelState.width = width;
      label.style.width = width;
    }

    // the miniature: the canvas's shape and color, fitted in 22px
    const canvas = scene().canvas;
    const ratio = canvas.width / canvas.height;
    const miniW = Math.round(ratio >= 1 ? 22 : Math.max(8, 22 * ratio)) + 'px';
    const miniH = Math.round(ratio >= 1 ? Math.max(8, 22 / ratio) : 22) + 'px';
    const miniBg = (scene() === doc && backgroundPreview) || canvas.background;
    if (labelState.miniW !== miniW || labelState.miniH !== miniH || labelState.miniBg !== miniBg) {
      labelState.miniW = miniW;
      labelState.miniH = miniH;
      labelState.miniBg = miniBg;
      label.style.setProperty('--mini-w', miniW);
      label.style.setProperty('--mini-h', miniH);
      label.style.setProperty('--mini-bg', miniBg === TRANSPARENT
        ? 'repeating-conic-gradient(#D6D7DA 0% 25%, #FFFFFF 0% 50%) 0 0 / 6px 6px' : miniBg);
    }

    let x;
    let y;
    if (inside) {
      x = dom.cornerBar.offsetLeft;
      y = dom.cornerBar.offsetTop;
    } else {
      // stays on screen when the canvas's left edge is panned away
      x = Math.round(Math.max(rect.x, Math.min(8, rect.x + rect.w - parseFloat(width))));
      y = Math.round(rect.y - labelFullHeight - 6);
    }
    label.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    const labelWidth = parseFloat(width);
    const labelHeight = inside ? size : labelFullHeight;

    dom.canvasLabel.dataset.covered = 'false';
  }


  /* 7. editing operations
     ======================================================================== */

  function placeEmoji(emoji, worldX, worldY) {
    const object = createEmojiObject(emoji, worldX, worldY);
    commit({ type: 'add-objects', label: 'add', objects: [object], indices: [doc.objects.length] });
    noteRecent(emoji);
    tutorialEvent('placed', object);
    return object;
  }

  // hidden and locked objects are out of reach of ordinary canvas taps,
  // drags, deletes and selection; the layers panel still reaches them
  function isSelectable(object) {
    return !object.hidden && !object.locked;
  }

  // every object under a screen point, topmost first
  function hitTestAll(sx, sy) {
    const point = screenToWorld(sx, sy);
    if (outsideAlpha <= 0.01) {
      const c = scene().canvas;
      if (Math.abs(point.x) > c.width / 2 || Math.abs(point.y) > c.height / 2) return [];
    }
    const minHalf = MIN_HIT_RADIUS / view.scale;
    const hits = [];
    for (let i = doc.objects.length - 1; i >= 0; i -= 1) {
      const object = doc.objects[i];
      if (!isEligible(object)) continue; // hidden and locked layers ignore the canvas (and the rest, inside a group)
      let dx = point.x - object.x;
      let dy = point.y - object.y;
      if (object.rotation) {
        const cos = Math.cos(-object.rotation);
        const sin = Math.sin(-object.rotation);
        const rx = dx * cos - dy * sin;
        dy = dx * sin + dy * cos;
        dx = rx;
      }
      const { hw, hh } = objectHalfSize(object);
      if (Math.abs(dx) <= Math.max(hw, minHalf) && Math.abs(dy) <= Math.max(hh, minHalf)) hits.push(object);
    }
    return hits;
  }

  function hitTest(sx, sy) {
    return hitTestAll(sx, sy)[0] || null;
  }

  // removes every emoji, inside and outside the canvas, as one undoable step
  // locked and hidden layers are kept
  function clearAllObjects() {
    const removable = doc.objects.filter(isSelectable);
    if (removable.length === 0) return;
    if (removable.length === doc.objects.length) {
      commit({ type: 'clear-objects', objects: doc.objects.slice() });
      return;
    }
    const indices = [];
    doc.objects.forEach((o, i) => { if (isSelectable(o)) indices.push(i); });
    commit({ type: 'delete-objects', label: 'delete all', objects: removable, indices });
  }

  function resizeCanvas(width, height) {
    const from = { width: doc.canvas.width, height: doc.canvas.height };
    if (from.width === width && from.height === height) return;
    commit({ type: 'resize-canvas', from, to: { width, height } });
  }

  function onDocumentChanged() {
    refreshClosedTimeline(true);
    updateHistoryButtons();
    updateClearButton();
    syncCanvasPanel();
    syncSelection();
    syncGroupEdit();
    requestRender();
    scheduleSave();
  }


  /* 7b. selection and transforms
     ------------------------------------------------------------------------
     selection is the default canvas behavior whenever ➕ is not active. a tap selects (nothing moves); repeated taps on the same spot
     cycle through overlapping emoji; a long press selects and starts
     editing. while editing, dragging moves the selection, the corner handle
     resizes it, the top handle rotates it, and two fingers do both.

     the selection frame is the outline in artwork coordinates. for one
     emoji it is that emoji's box; for several it is their shared box, which
     keeps its own rotation while you rotate them together.

     each completed drag, resize or rotation is one 'transform-objects' op.
     ======================================================================== */

  // lasso selection (0.1.0, see "the lasso" below)
  const lasso = { active: false, stroke: null };

  const selection = {
    ids: new Set(),
    editing: false,
    frame: null, // { cx, cy, w, h, angle } in artwork coordinates
  };
  let lastTap = null;
  let transform = null;
  let keepFrameOnSync = false;

  /* editing a group (0.1.0)
     ------------------------------------------------------------------------
     "edit group" in a group's bubble opens it without taking it apart: its
     members can then be tapped, lassoed, moved, resized, turned, mirrored,
     restacked and deleted one by one or several at a time, and they stay
     members of the same group, in the same place in the stacking order.
     the rest of the artwork dims a little and can't be selected meanwhile;
     a dashed outline shows the group's edge and the status pill says
     "editing group ×". × steps back out (see stepOut). entering and
     leaving are interface only: no history step; the changes made inside
     are ordinary undo steps. groups are one level deep in moji, so there
     is never a group inside a group to open. */
  const groupEdit = { id: null };

  // what moves and selects as one: a whole group, except inside the group
  // being edited, where each member is its own
  const unitKey = (o) => (o.groupId && o.groupId !== groupEdit.id ? 'g:' + o.groupId : 'o:' + o.id);

  // an object together with the rest of its group
  function unitIds(object) {
    if (!object.groupId || object.groupId === groupEdit.id) return [object.id];
    return doc.objects.filter((o) => o.groupId === object.groupId && isSelectable(o)).map((o) => o.id);
  }

  // what a tap, a hold or a lasso on the canvas can reach: visible,
  // unlocked emoji (inside a group being edited, only its members)
  function isEligible(object) {
    return isSelectable(object) && (!groupEdit.id || object.groupId === groupEdit.id);
  }

  function selectedObjects() {
    return doc.objects.filter((o) => selection.ids.has(o.id));
  }

  function objectCorners(o) {
    const { hw, hh } = objectHalfSize(o);
    const cos = Math.cos(o.rotation);
    const sin = Math.sin(o.rotation);
    return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => ({
      x: o.x + x * cos - y * sin,
      y: o.y + x * sin + y * cos,
    }));
  }

  function computeFrame() {
    const objects = selectedObjects();
    if (objects.length === 0) return null;
    if (objects.length === 1) {
      const o = objects[0];
      const { hw, hh } = objectHalfSize(o);
      return { cx: o.x, cy: o.y, w: hw * 2, h: hh * 2, angle: o.rotation };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    objects.forEach((o) => objectCorners(o).forEach((p) => {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }));
    return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, w: maxX - minX, h: maxY - minY, angle: 0 };
  }

  function setSelection(ids, options = {}) {
    // selecting anything (a tap or drag on an emoji, the layers panel, a
    // paste, a kept drawing…) ends adding or drawing: the creative tool
    // steps aside as soon as editing begins
    if (ids.length && mode !== 'idle') finishPlacing({ select: false });
    // selecting something outside the group being edited (the layers
    // panel, a paste) leaves the group
    if (groupEdit.id && [...ids].some((id) => {
      const o = doc.objects[findObjectIndex(id)];
      return !o || o.groupId !== groupEdit.id;
    })) leaveGroupEdit();
    if (preview.kind && (ids.length !== selection.ids.size || ids.some((id) => !selection.ids.has(id)))) cancelPreview();
    selection.ids = new Set(ids);
    // every selection is fully editable (move, resize, rotate, menu); the
    // options argument is kept for older callers
    selection.editing = selection.ids.size > 0;
    selection.frame = computeFrame();
    closeObjectMenu();
    requestRender();
  }

  function clearSelection() {
    lastTap = null;
    if (selection.ids.size === 0 && !selection.editing) return;
    setSelection([]);
  }

  // shift-click and the two-finger gesture add or remove a whole unit
  function toggleUnit(object) {
    const ids = unitIds(object);
    const next = new Set(selection.ids);
    const all = ids.every((id) => next.has(id));
    ids.forEach((id) => (all ? next.delete(id) : next.add(id)));
    lastTap = null;
    setSelection(next);
  }

  // after any change to the artwork (undo, redo, actions), drop selected
  // objects that no longer exist and refresh the outline
  function syncSelection() {
    if (selection.ids.size === 0) return;
    const existing = new Set(doc.objects.filter(isSelectable).map((o) => o.id));
    const kept = [...selection.ids].filter((id) => existing.has(id));
    if (kept.length !== selection.ids.size) {
      selection.ids = new Set(kept);
      if (kept.length === 0) selection.editing = false;
      keepFrameOnSync = false;
      closeObjectMenu();
    }
    if (!keepFrameOnSync || !selection.frame) selection.frame = computeFrame();
    keepFrameOnSync = false;
    if (menuOpen) updateObjectMenu();
  }

  // while a group is edited: the rest of the artwork shows at this much,
  // and, once some members are selected, the group's other members at
  // this much (selected members and an unselected group stay whole)
  const GROUP_EDIT_DIM = 0.3;
  const GROUP_EDIT_UNSELECTED = 0.6;

  // the members of the group being edited, in stacking order
  function groupEditMembers() {
    return groupEdit.id ? doc.objects.filter((o) => o.groupId === groupEdit.id) : [];
  }

  function enterGroupEdit(groupId) {
    if (!groupId || !doc.objects.some((o) => o.groupId === groupId)) return;
    cancelPreview();
    closeObjectMenu();
    closeOverlapMenu();
    endLasso();
    groupEdit.id = groupId;
    setSelection([]);
    lastTap = null;
    requestRender();
  }

  // quietly, with no change to the selection (setSelection uses it)
  function leaveGroupEdit() {
    if (!groupEdit.id) return false;
    groupEdit.id = null;
    requestRender();
    return true;
  }

  function exitGroupEdit() {
    if (!groupEdit.id) return false;
    closeObjectMenu();
    closeOverlapMenu();
    endLasso();
    leaveGroupEdit();
    clearSelection();
    return true;
  }

  // a group that no longer exists (undone, deleted, another branch) can't
  // be edited any more
  function syncGroupEdit() {
    if (groupEdit.id && !doc.objects.some((o) => o.groupId === groupEdit.id)) {
      endLasso();
      leaveGroupEdit();
    }
  }

  // the group's edge: a quiet dashed outline around its members
  function drawGroupEditOutline(ctx) {
    const members = groupEditMembers().filter((o) => !o.hidden);
    if (!members.length) return;
    const b = boundsOf(members);
    const a = worldToScreen(b.minX, b.minY);
    const z = worldToScreen(b.maxX, b.maxY);
    const pad = 10;
    ctx.save();
    roundedRect(ctx, a.x - pad, a.y - pad, z.x - a.x + pad * 2, z.y - a.y + pad * 2, 12);
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(6, 10, 20, 0.3)';
    ctx.stroke();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(139, 205, 242, 0.9)'; // --jelly-blue
    ctx.stroke();
    ctx.restore();
  }

  /* the status pill and × (0.1.0)
     ------------------------------------------------------------------------
     zoomed into dense artwork there may be no empty space left to tap, and
     a tap would only select something else. so whenever a selection, a
     lasso or a group being edited needs a way out, a small pill above the
     timeline says what is going on and its × steps back out, one level at
     a time: lassoing ends (what it chose stays selected), then the
     selection clears, then the group closes. × never touches the artwork
     and never reaches what is under it. adding and drawing keep their own
     two circles; drawings, repeats and reflections keep cancel and keep it.
     escape does the same as ×. */
  let statusKey = '';

  function statusState() {
    if (timeline.open || preview.kind || mode !== 'idle' || welcome.open || tour.step || !libraryReady) return null;
    if (lasso.active) return 'lasso';
    if (selection.ids.size) return 'selected';
    if (groupEdit.id) return 'group';
    return null;
  }

  function updateStatus() {
    const state = statusState();
    const count = state ? selectedUnitCount() : 0;
    const key = state ? state + ':' + count : '';
    if (key === statusKey) return;
    statusKey = key;
    document.body.dataset.status = String(Boolean(state));
    const bar = dom.statusBar;
    if (!state) {
      if (!bar.hidden && bar.classList.contains('is-open')) hideAnimated(bar);
      return;
    }
    const text = state === 'lasso' ? `select more · ${count} selected` : state === 'selected' ? `${count} selected` : 'editing group';
    const label = state === 'lasso' ? `stop selecting more, ${count} selected`
      : state === 'selected' ? `clear the selection, ${count} selected` : 'stop editing the group';
    dom.status.dataset.state = state;
    dom.statusText.textContent = text;
    dom.statusX.setAttribute('aria-label', label);
    if (bar.hidden || !bar.classList.contains('is-open')) showAnimated(bar);
  }

  // one level out: lassoing, then the selection, then the group
  function endLasso() {
    if (!lasso.active) return false;
    lasso.active = false;
    lasso.stroke = null;
    document.body.dataset.lasso = 'false';
    return true;
  }

  function stepOut() {
    closeObjectMenu();
    closeOverlapMenu();
    if (lasso.active) {
      endLasso();
      requestRender();
      return true;
    }
    if (selection.ids.size) {
      clearSelection();
      return true;
    }
    return exitGroupEdit();
  }

  function onStatusClick() {
    closePanel();
    stepOut();
  }

  // the outline as drawn on screen (never smaller than MIN_FRAME_SIZE)
  function frameOnScreen() {
    const f = selection.frame;
    if (!f) return null;
    const c = worldToScreen(f.cx, f.cy);
    return {
      cx: c.x,
      cy: c.y,
      w: Math.max(f.w * view.scale + SELECTION_PAD * 2, MIN_FRAME_SIZE),
      h: Math.max(f.h * view.scale + SELECTION_PAD * 2, MIN_FRAME_SIZE),
      angle: f.angle,
    };
  }

  function toFrameLocal(f, x, y) {
    const dx = x - f.cx;
    const dy = y - f.cy;
    const cos = Math.cos(-f.angle);
    const sin = Math.sin(-f.angle);
    return { x: dx * cos - dy * sin, y: dx * sin + dy * cos };
  }

  function fromFrameLocal(f, x, y) {
    const cos = Math.cos(f.angle);
    const sin = Math.sin(f.angle);
    return { x: f.cx + x * cos - y * sin, y: f.cy + x * sin + y * cos };
  }

  function pointInFrame(x, y, extra = 0) {
    const f = frameOnScreen();
    if (!f) return false;
    const p = toFrameLocal(f, x, y);
    return Math.abs(p.x) <= f.w / 2 + extra && Math.abs(p.y) <= f.h / 2 + extra;
  }

  function handlePositions() {
    const f = frameOnScreen();
    if (!f) return null;
    return {
      frame: f,
      scale: fromFrameLocal(f, f.w / 2, f.h / 2),
      rotate: fromFrameLocal(f, 0, -f.h / 2 - ROTATE_HANDLE_OFFSET),
    };
  }

  function hitHandle(x, y) {
    if (!selection.editing || outlineStyle !== 'box' || lasso.active) return null;
    const h = handlePositions();
    if (!h) return null;
    if (Math.hypot(x - h.rotate.x, y - h.rotate.y) <= HANDLE_RADIUS) return 'rotate';
    if (Math.hypot(x - h.scale.x, y - h.scale.y) <= HANDLE_RADIUS) return 'scale';
    return null;
  }

  // how the selection shows: on touch screens an outline that follows each
  // emoji's own shape (editing with fingers needs no handles); with a mouse
  // the box with resize and rotate handles. follows the last input used.
  const coarsePointer = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  let outlineStyle = coarsePointer ? 'shape' : 'box';

  function noteInputType(pointerType) {
    const next = pointerType === 'mouse' ? 'box' : 'shape';
    document.body.dataset.input = next === 'box' ? 'mouse' : 'touch';
    if (next === outlineStyle) return;
    outlineStyle = next;
    requestRender();
    if (tour.step) updateTutorial(); // its words follow the input in use
  }

  // drawn on the stage after the artwork; never part of an export
  function drawSelection(ctx) {
    if (outlineStyle === 'shape') {
      drawShapeOutlines(ctx);
      return;
    }
    const h = handlePositions();
    if (!h) return;
    const f = h.frame;
    const accent = '114, 158, 228'; // the deeper jellyfish blue (--jelly-deep): readable on light and dark
    ctx.save();
    ctx.translate(f.cx, f.cy);
    ctx.rotate(f.angle);
    // three tones, so it reads on any background: a hairline dark edge
    // (light backgrounds), a thin soft white band (dark, saturated or blue
    // backgrounds) and the blue line itself. 0.0.6 makes all three lighter:
    // about 4px in all, where 0.0.5's was 6.5px
    const edge = 'rgba(15, 20, 25, 0.24)';
    const halo = 'rgba(255, 255, 255, 0.72)';
    const underlay = (width) => {
      ctx.lineWidth = width + 1.25;
      ctx.strokeStyle = edge;
      ctx.stroke();
      ctx.lineWidth = width;
      ctx.strokeStyle = halo;
      ctx.stroke();
    };
    roundedRect(ctx, -f.w / 2, -f.h / 2, f.w, f.h, 8);
    if (selection.editing) underlay(3.25);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = selection.editing ? `rgb(${accent})` : `rgba(${accent}, 0.55)`;
    if (!selection.editing) ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    if (selection.editing && !lasso.active) {
      // rotation stem and handles
      ctx.beginPath();
      ctx.moveTo(0, -f.h / 2);
      ctx.lineTo(0, -f.h / 2 - ROTATE_HANDLE_OFFSET + HANDLE_DOT);
      underlay(3.25);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = `rgb(${accent})`;
      ctx.stroke();
      // the handles: small white dots with a blue ring and a soft shadow
      // (the touch target around them stays generous, HANDLE_RADIUS)
      [[0, -f.h / 2 - ROTATE_HANDLE_OFFSET], [f.w / 2, f.h / 2]].forEach(([x, y]) => {
        ctx.beginPath();
        ctx.arc(x, y, HANDLE_DOT, 0, Math.PI * 2);
        ctx.fillStyle = '#FFFFFF';
        ctx.shadowColor = 'rgba(15, 20, 25, 0.4)';
        ctx.shadowBlur = 3;
        ctx.shadowOffsetY = 0.5;
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
        ctx.lineWidth = 1.75;
        ctx.stroke();
      });
    }
    ctx.restore();
  }

  // shape outline: the emoji's silhouette, grown by a few pixels, minus the
  // silhouette itself, leaves a ring that hugs the glyph. built in device
  // pixels on a scratch canvas and cached while nothing changes.
  const OUTLINE_WIDTH = 2.5;        // css px (3 until 0.0.5)
  const OUTLINE_MAX_PIXELS = 1400;  // device px; larger rings are drawn scaled
  const outlineCache = new Map();
  const outlineMask = document.createElement('canvas');

  function drawShapeOutlines(ctx) {
    // white while selected, blue only while it is being moved, resized or rotated
    const color = transform ? 'rgba(114, 158, 228, 1)' : '#FFFFFF'; // --jelly-deep
    selectedObjects().forEach((object) => {
      const sx = object.x * view.scale + view.tx;
      const sy = object.y * view.scale + view.ty;
      const ring = outlineRing(object, object.size * view.scale, color);
      if (!ring) return;
      const w = ring.width / ring.ratio;
      const h = ring.height / ring.ratio;
      ctx.save();
      // the white ring gets a dark shadow. the blue one (while moving) is
      // drawn twice, over a white glow and then a dark one, so it stands
      // out on dark, light, saturated and blue backgrounds alike
      if (transform) {
        ctx.shadowColor = 'rgba(255, 255, 255, 0.95)';
        ctx.shadowBlur = 5;
        ctx.drawImage(ring, sx - w / 2, sy - h / 2, w, h);
        ctx.shadowColor = 'rgba(15, 20, 25, 0.5)';
        ctx.shadowBlur = 2;
      } else {
        // a crisp dark edge (white backgrounds), then the soft shadow
        ctx.shadowColor = 'rgba(15, 20, 25, 0.6)';
        ctx.shadowBlur = 2;
        ctx.drawImage(ring, sx - w / 2, sy - h / 2, w, h);
        ctx.shadowColor = 'rgba(15, 20, 25, 0.22)';
        ctx.shadowBlur = 5;
      }
      ctx.drawImage(ring, sx - w / 2, sy - h / 2, w, h);
      ctx.restore();
    });
  }

  function outlineRing(object, px, color) {
    if (px < 1) return null;
    const rotation = object.rotation || 0;
    const key = [object.emoji, px.toFixed(1), rotation.toFixed(3), object.flipX ? 1 : 0, object.flipY ? 1 : 0, color, pixelRatio].join('|');
    let ring = outlineCache.get(key);
    if (ring) {
      outlineCache.delete(key);
      outlineCache.set(key, ring); // most recently used last
      return ring;
    }

    const ink = getGlyphInk(object.emoji);
    // device pixels, capped for very large emoji
    let ratio = pixelRatio;
    const diagonal = Math.hypot(ink.w, ink.h) * px;
    if (diagonal * ratio > OUTLINE_MAX_PIXELS) ratio = OUTLINE_MAX_PIXELS / diagonal;
    const grow = OUTLINE_WIDTH * ratio;
    const size = Math.ceil(diagonal * ratio + grow * 2 + 8);

    // silhouette in the outline color
    outlineMask.width = size;
    outlineMask.height = size;
    const m = outlineMask.getContext('2d');
    m.setTransform(ratio, 0, 0, ratio, 0, 0);
    drawEmoji(m, { emoji: object.emoji, rotation, flipX: object.flipX, flipY: object.flipY }, size / 2 / ratio, size / 2 / ratio, px);
    m.setTransform(1, 0, 0, 1, 0, 0);
    m.globalCompositeOperation = 'source-in';
    m.fillStyle = color;
    m.fillRect(0, 0, size, size);

    // grow it in every direction, then cut the silhouette back out
    ring = document.createElement('canvas');
    ring.width = size;
    ring.height = size;
    ring.ratio = ratio;
    const r = ring.getContext('2d');
    const steps = 16;
    for (let i = 0; i < steps; i += 1) {
      const a = (i / steps) * Math.PI * 2;
      r.drawImage(outlineMask, Math.cos(a) * grow, Math.sin(a) * grow);
    }
    r.globalCompositeOperation = 'destination-out';
    r.drawImage(outlineMask, 0, 0);

    outlineCache.set(key, ring);
    while (outlineCache.size > 24) outlineCache.delete(outlineCache.keys().next().value);
    return ring;
  }

  function roundedRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  // a transform gesture changes the live objects directly while it runs and
  // records a single op when it ends
  function beginTransform() {
    if (!selection.frame) return false;
    doc.objects = doc.objects.slice(); // never touch an array a snapshot may share
    const objects = selectedObjects();
    const start = new Map(objects.map((o) => [o.id, { x: o.x, y: o.y, size: o.size, rotation: o.rotation }]));
    transform = {
      origin: new Map(start), // for the history record
      start,                  // the base the current gesture works from
      frame0: { ...selection.frame },
      index: new Map(doc.objects.map((o, i) => [o.id, i])),
      changed: false,
      // magnetic alignment (interface only): which centre lines the
      // selection has caught on, the angle it has caught at, and its own
      // orientation when this gesture (or its latest finger) began
      snap: { x: false, y: false, angle: null },
      angle0: referenceAngle(objects),
      turning: false,
    };
    closeObjectMenu();
    document.body.dataset.transforming = 'true';
    return true;
  }

  // continue the same recorded gesture from the current state (for example
  // when a second finger joins a one-finger drag)
  function rebaseTransform() {
    if (!transform) return;
    transform.start = new Map([...transform.start.keys()].map((id) => {
      const o = doc.objects[transform.index.get(id)];
      return [id, { x: o.x, y: o.y, size: o.size, rotation: o.rotation }];
    }));
    transform.frame0 = { ...selection.frame };
    transform.angle0 = referenceAngle([...transform.start.keys()].map((id) => doc.objects[transform.index.get(id)]));
    transform.snap.angle = null;
  }

  // options: move (the gesture moves the selection: it may catch on the
  // canvas's centre lines) and turn (it turns it: it may catch every 15°)
  function applyTransform(dx, dy, scale, theta, options = {}) {
    if (!transform) return;
    if (magnetOn) {
      const f = transform.frame0;
      if (options.move) {
        const x = magnetLine(f.cx + dx, transform.snap.x);
        transform.snap.x = x !== null;
        if (x !== null) dx = x - f.cx;
        const y = magnetLine(f.cy + dy, transform.snap.y);
        transform.snap.y = y !== null;
        if (y !== null) dy = y - f.cy;
      }
      if (options.turn && (transform.turning || Math.abs(theta) > TURN_NOTICE)) {
        const caught = magnetAngle(transform.angle0 + theta, transform.snap.angle);
        transform.snap.angle = caught;
        if (caught !== null) theta = caught - transform.angle0;
      }
    }
    // a pinch counts as turning once it has turned a little (the angle
    // shows from then on); before that it only moves and resizes
    if (options.turn && (transform.turning || Math.abs(theta) > TURN_NOTICE)) {
      transform.turning = true;
      transform.angle = transform.angle0 + theta;
    }
    let lo = 0;
    let hi = Infinity;
    transform.start.forEach((t) => {
      lo = Math.max(lo, MIN_EMOJI_SIZE / t.size);
      hi = Math.min(hi, MAX_EMOJI_SIZE / t.size);
    });
    const s = Math.min(hi, Math.max(lo, scale));
    const f0 = transform.frame0;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);

    transform.start.forEach((t, id) => {
      const vx = t.x - f0.cx;
      const vy = t.y - f0.cy;
      const i = transform.index.get(id);
      doc.objects[i] = {
        ...doc.objects[i],
        x: f0.cx + (vx * cos - vy * sin) * s + dx,
        y: f0.cy + (vx * sin + vy * cos) * s + dy,
        size: t.size * s,
        rotation: t.rotation + theta,
      };
    });
    selection.frame = {
      cx: f0.cx + dx,
      cy: f0.cy + dy,
      w: f0.w * s,
      h: f0.h * s,
      angle: f0.angle + theta,
    };
    transform.changed = true;
    requestRender();
  }

  function endTransform() {
    if (!transform) return;
    const t = transform;
    transform = null;
    delete document.body.dataset.transforming;
    if (!t.changed) return;
    const changes = [];
    t.origin.forEach((from, id) => {
      const o = doc.objects[t.index.get(id)];
      const to = { x: o.x, y: o.y, size: o.size, rotation: o.rotation };
      if (from.x !== to.x || from.y !== to.y || from.size !== to.size || from.rotation !== to.rotation) {
        changes.push({ id, from, to });
      }
    });
    if (changes.length === 0) return;
    const kinds = [];
    if (changes.some((c) => c.from.x !== c.to.x || c.from.y !== c.to.y)) kinds.push('move');
    if (changes.some((c) => c.from.size !== c.to.size)) kinds.push('resize');
    if (changes.some((c) => c.from.rotation !== c.to.rotation)) kinds.push('rotate');
    keepFrameOnSync = true; // keep the shared outline's rotation
    commit({ type: 'transform-objects', label: kinds.join(' + '), changes });
    tutorialEvent('transformed', kinds);
  }


  /* magnetic alignment (0.1.0)
     ------------------------------------------------------------------------
     🧲 (beside ❓) turns it on and off; off until turned on, remembered on
     this device. while it is on, a selection being moved (one emoji, a
     group or several) catches on the artwork canvas's centre lines: its
     centre stops on the vertical line, the horizontal line or both (the
     exact centre), keeps sliding freely along a line it has caught on, and
     lets go once the finger has gone clearly past it. distances are
     measured on screen, so it feels the same at any zoom, and letting go
     needs more than catching did, so it never flickers at the edge.
     turning catches every 15° of the selection's own orientation (not of
     the turn so far), with the angle shown while turning; anything in
     between is still free to choose. a group or several emoji catch as a
     whole: their arrangement never changes. the guides and the angle are
     interface only: never in the artwork, its history, a thumbnail or an
     export, and a magnetic move is still one ordinary undo step.
     ======================================================================== */

  const MAGNET_KEY = 'moji.magnet';
  const SNAP_CATCH = 8;                       // screen px from a centre line
  const SNAP_RELEASE = 18;                    // screen px past it to let go
  const ANGLE_STEP = Math.PI / 12;            // 15°
  const ANGLE_CATCH = (3.5 * Math.PI) / 180;
  const ANGLE_RELEASE = (6.5 * Math.PI) / 180;
  const TURN_NOTICE = (2 * Math.PI) / 180;    // a pinch turning less than this is not turning
  let magnetOn = readMagnet();

  function readMagnet() {
    try { return localStorage.getItem(MAGNET_KEY) === 'on'; } catch (e) { return false; }
  }

  // its words say the state it is in: "snap on" / "snap off"
  function syncMagnetButton() {
    const words = magnetOn ? 'snap on' : 'snap off';
    dom.magnetButton.setAttribute('aria-pressed', String(magnetOn));
    dom.magnetButton.setAttribute('aria-label', words);
    dom.magnetButton.dataset.name = words;
    dom.magnetButton.title = words;
  }

  function toggleMagnet() {
    magnetOn = !magnetOn;
    try { localStorage.setItem(MAGNET_KEY, magnetOn ? 'on' : 'off'); } catch (e) { /* not kept */ }
    syncMagnetButton();
    showCaption(magnetOn ? 'snap on' : 'snap off', dom.magnetButton);
  }

  // where a centre on one axis is held (0: the canvas's centre line, as
  // artwork coordinates start at the canvas centre), or null when free
  function magnetLine(center, caught) {
    const distance = Math.abs(center) * view.scale;
    return distance <= (caught ? SNAP_RELEASE : SNAP_CATCH) ? 0 : null;
  }

  // the angle a turning selection is held at, or null when free
  function magnetAngle(angle, caught) {
    if (caught !== null && Math.abs(angle - caught) <= ANGLE_RELEASE) return caught;
    const nearest = Math.round(angle / ANGLE_STEP) * ANGLE_STEP;
    return Math.abs(angle - nearest) <= ANGLE_CATCH ? nearest : null;
  }

  // the selection's own orientation: one emoji's turn; several that all
  // face the same way (a drawing, a repeat), their shared turn; otherwise
  // the outline's
  function referenceAngle(objects) {
    if (objects.length === 1) return objects[0].rotation || 0;
    const first = objects.length ? objects[0].rotation || 0 : 0;
    const same = objects.every((o) => {
      const d = ((o.rotation || 0) - first) % (Math.PI * 2);
      return Math.abs(d) < 1e-4 || Math.abs(Math.abs(d) - Math.PI * 2) < 1e-4;
    });
    return same ? first : (selection.frame ? selection.frame.angle : 0);
  }

  // the guides along the canvas's centre lines while caught, and the angle
  // while turning (drawn on the stage only)
  function drawMagnetMarks(ctx) {
    if (!transform || !magnetOn) return;
    const rect = canvasScreenRect();
    const origin = worldToScreen(0, 0);
    ctx.save();
    ctx.lineCap = 'round';
    const guide = (x0, y0, x1, y1) => {
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.strokeStyle = 'rgba(6, 10, 20, 0.35)';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(139, 205, 242, 0.95)'; // --jelly-blue
      ctx.lineWidth = 1.5;
      ctx.stroke();
    };
    const top = Math.max(0, rect.y);
    const bottom = Math.min(viewportHeight, rect.y + rect.h);
    const left = Math.max(0, rect.x);
    const right = Math.min(viewportWidth, rect.x + rect.w);
    if (transform.snap.x) guide(origin.x, top, origin.x, bottom);
    if (transform.snap.y) guide(left, origin.y, right, origin.y);
    ctx.restore();
    if (transform.turning && selection.frame) drawAngleBadge(ctx);
  }

  let badgeFont = null;

  function drawAngleBadge(ctx) {
    const b = selectionScreenBounds();
    if (!b) return;
    const turns = transform.angle / (Math.PI * 2);
    const degrees = Math.round((turns - Math.floor(turns)) * 360) % 360;
    const text = degrees + '°';
    if (!badgeFont) badgeFont = `700 13px ${getComputedStyle(document.body).fontFamily}`;
    ctx.save();
    ctx.font = badgeFont;
    const w = Math.ceil(ctx.measureText(text).width) + 18;
    const h = 24;
    const x = Math.min(Math.max(b.cx - w / 2, 8), viewportWidth - w - 8);
    const y = Math.min(Math.max(b.top - h - 10, safe.top + 8), viewportHeight - h - 8);
    roundedRect(ctx, x, y, w, h, h / 2);
    const caught = transform.snap.angle !== null;
    ctx.fillStyle = caught ? 'rgba(139, 205, 242, 0.95)' : 'rgba(35, 46, 67, 0.9)';
    ctx.shadowColor = 'rgba(6, 10, 20, 0.4)';
    ctx.shadowBlur = 6;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = caught ? '#171F30' : '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + w / 2, y + h / 2 + 0.5);
    ctx.restore();
  }


  /* 7c. object menu, grouping and stacking
     ------------------------------------------------------------------------
     while editing, tapping the selection opens a compact menu of actions
     for the selected emoji. only actions that would do something are shown.
     ======================================================================== */

  let menuOpen = false;

  function selectedUnitCount() {
    return new Set(selectedObjects().map(unitKey)).size;
  }

  // the new stacking order (ids, bottom to top) or null if nothing changes.
  // the selection moves as one block; another group counts as one step.
  // inside a group being edited, its members restack among themselves:
  // the group keeps its place among everything else
  function stackingOrder(action) {
    const objects = doc.objects;
    const ids = objects.map((o) => o.id);
    let order;
    if (groupEdit.id) {
      const slots = [];
      const members = [];
      objects.forEach((o, i) => {
        if (o.groupId === groupEdit.id) {
          slots.push(i);
          members.push(o);
        }
      });
      const inner = restack(members, action, false);
      if (inner) {
        order = objects.slice();
        slots.forEach((slot, k) => { order[slot] = inner[k]; });
      }
    } else order = restack(objects, action, true);
    if (!order) return null;
    const next = order.map((o) => o.id);
    return next.every((id, i) => id === ids[i]) ? null : next;
  }

  // the same objects in their new order, or null. withGroups: another
  // group counts as one step
  function restack(objects, action, withGroups) {
    const ids = objects.map((o) => o.id);
    const selected = objects.filter((o) => selection.ids.has(o.id));
    if (selected.length === 0) return null;
    const rest = objects.filter((o) => !selection.ids.has(o.id));
    const indexOf = new Map(ids.map((id, i) => [id, i]));
    let order = null;

    if (action === 'front') order = rest.concat(selected);
    else if (action === 'back') order = selected.concat(rest);
    else if (action === 'forward') {
      const top = Math.max(...selected.map((o) => indexOf.get(o.id)));
      const above = objects.slice(top + 1).find((o) => !selection.ids.has(o.id));
      if (!above) return null;
      let limit = indexOf.get(above.id);
      if (withGroups && above.groupId) {
        objects.forEach((o, i) => { if (o.groupId === above.groupId && !selection.ids.has(o.id)) limit = Math.max(limit, i); });
      }
      const pos = rest.filter((o) => indexOf.get(o.id) <= limit).length;
      order = rest.slice(0, pos).concat(selected, rest.slice(pos));
    } else if (action === 'backward') {
      const bottom = Math.min(...selected.map((o) => indexOf.get(o.id)));
      const below = objects.slice(0, bottom).reverse().find((o) => !selection.ids.has(o.id));
      if (!below) return null;
      let limit = indexOf.get(below.id);
      if (withGroups && below.groupId) {
        objects.forEach((o, i) => { if (o.groupId === below.groupId && !selection.ids.has(o.id)) limit = Math.min(limit, i); });
      }
      const pos = rest.filter((o) => indexOf.get(o.id) < limit).length;
      order = rest.slice(0, pos).concat(selected, rest.slice(pos));
    }
    return order;
  }

  function applyStacking(action) {
    const to = stackingOrder(action);
    if (!to) return;
    keepFrameOnSync = true;
    commit({ type: 'reorder', label: action, from: doc.objects.map((o) => o.id), to });
  }

  // copy and paste (desktop shortcuts). the clipboard is moji's own and
  // lives only in this page: it holds the copied emoji as they were when
  // copied. each paste adds a fresh copy (new ids, new groups) on top of the
  // stack, a step further from the original each time, and selects it.
  let clipboard = null;

  // the group a copy belongs to: inside the group being edited, copies of
  // its members stay in it; any other group is copied as a new group (one
  // per original group), so a copy keeps its composition
  function copyGroupId(o, groupIds) {
    if (!o.groupId) return undefined;
    if (o.groupId === groupEdit.id) return o.groupId;
    if (!groupIds.has(o.groupId)) groupIds.set(o.groupId, createId('group'));
    return groupIds.get(o.groupId);
  }

  function copySelection() {
    const objects = selectedObjects();
    if (objects.length === 0 || !selection.frame) return false;
    const f = selection.frame;
    clipboard = {
      objects,
      offset: Math.min(160, Math.max(16, Math.min(f.w, f.h) * 0.18)),
      pastes: 0,
    };
    return true;
  }

  function pasteClipboard() {
    if (!clipboard || clipboard.objects.length === 0) return false;
    finishPlacing({ select: false }); // the pasted emoji are selected: adding ends
    clipboard.pastes += 1;
    const shift = clipboard.offset * clipboard.pastes;
    const groupIds = new Map();
    const copies = clipboard.objects.map((o) => {
      const copy = { ...o, id: createId('obj'), x: o.x + shift, y: o.y + shift, order: nextOrder++, createdAt: Date.now() };
      if (o.groupId) copy.groupId = copyGroupId(o, groupIds);
      return copy;
    });
    const start = doc.objects.length;
    commit({ type: 'add-objects', label: 'paste', objects: copies, indices: copies.map((c, k) => start + k) });
    setSelection(copies.map((c) => c.id));
    return true;
  }

  // 🗑️: deletes everything selected (a whole group, or just the member chosen
  // in the layers panel) as one undo step, then clears the selection.
  // locked and hidden emoji are never part of a selection, so they stay.
  function deleteSelection() {
    const objects = selectedObjects();
    if (objects.length === 0) return;
    const indices = objects.map((o) => findObjectIndex(o.id));
    commit({ type: 'delete-objects', label: 'delete', objects, indices });
    clearSelection();
  }

  // 🪞 ↔️ / ↕️: mirrors the selection across the vertical or horizontal line
  // through its shared center (one emoji: its own center, so it flips in
  // place). positions, rotations and flips change together as one step.
  function mirrorSelection(axis) {
    const objects = selectedObjects();
    if (objects.length === 0 || !selection.frame) return;
    const changes = H.mirrorChanges(objects, axis, selection.frame.cx, selection.frame.cy);
    commit({ type: 'mirror-objects', label: axis === 'x' ? 'mirror horizontal' : 'mirror vertical', changes });
  }

  function duplicateSelection() {
    const objects = selectedObjects();
    if (objects.length === 0 || !selection.frame) return;
    const f = selection.frame;
    const offset = Math.min(160, Math.max(16, Math.min(f.w, f.h) * 0.18));
    const groupIds = new Map();
    const copies = objects.map((o) => {
      const copy = { ...o, id: createId('obj'), x: o.x + offset, y: o.y + offset, order: nextOrder++, createdAt: Date.now() };
      if (o.groupId) copy.groupId = copyGroupId(o, groupIds);
      return copy;
    });
    // the copies sit directly above the topmost original, in the same order
    const top = Math.max(...objects.map((o) => findObjectIndex(o.id)));
    commit({ type: 'add-objects', label: 'duplicate', objects: copies, indices: copies.map((c, k) => top + 1 + k) });
    setSelection(copies.map((c) => c.id), { editing: true });
  }

  // grouping also gathers the members into one block in the stacking order,
  // where the topmost of them was, so the group is one folder in the layers
  // panel. the members keep their order among themselves.
  function groupSelection() {
    if (selectedUnitCount() < 2) return;
    const groupId = createId('group');
    const ids = doc.objects.map((o) => o.id);
    const top = Math.max(...ids.map((id, i) => (selection.ids.has(id) ? i : -1)));
    const members = ids.filter((id) => selection.ids.has(id));
    const order = [];
    ids.forEach((id, i) => {
      if (!selection.ids.has(id)) order.push(id);
      if (i === top) order.push(...members);
    });
    const groupOf = new Map(doc.objects.map((o) => [o.id, o.groupId || null]));
    members.forEach((id) => groupOf.set(id, groupId));
    keepFrameOnSync = true;
    commitArrangement(order, groupOf, 'group');
  }

  // one 'arrange' step from a new order (bottom to top) and group map.
  // a group left with a single member dissolves in the same step.
  function arrangementOp(order, groupOf, label) {
    const counts = new Map();
    groupOf.forEach((g) => { if (g) counts.set(g, (counts.get(g) || 0) + 1); });
    const from = doc.objects.map((o) => o.id);
    const groups = [];
    doc.objects.forEach((o) => {
      let to = groupOf.get(o.id) || null;
      if (to && counts.get(to) < 2) to = null;
      const before = o.groupId || null;
      if (to !== before) groups.push({ id: o.id, from: before, to });
    });
    const same = groups.length === 0 && from.every((id, i) => id === order[i]);
    return same ? null : { type: 'arrange', label, from, to: order.slice(), groups };
  }

  function commitArrangement(order, groupOf, label) {
    const op = arrangementOp(order, groupOf, label);
    if (op) commit(op);
    return Boolean(op);
  }

  function ungroupSelection() {
    const changes = selectedObjects().filter((o) => o.groupId).map((o) => ({ id: o.id, from: o.groupId, to: null }));
    if (changes.length === 0) return;
    keepFrameOnSync = true;
    commit({ type: 'set-groups', label: 'ungroup', changes });
  }

  /* the speech bubble (0.0.6)
     ------------------------------------------------------------------------
     one bubble of actions for the selection, opening beside it with a soft
     pointer toward it. a vertical list, roomy rows, each with a small
     emoji scene showing what the action does. related actions (mirror,
     make a reflection, repeat, arrange, line up, space evenly) replace the
     bubble's contents, with ‹ back; switching views never writes history.
     only actions that would do something are listed.

     it opens from the bubble button at the selection's corner (always
     reachable, even for an emoji completely covered by others) or by
     tapping the selection again where nothing else overlaps it.
     ======================================================================== */

  let menuView = 'main';

  // a little scene: emoji placed in a 56 × 40 box. each item is
  // [emoji, x, y, size, options] with options { r: degrees, fx, fy: -1 to
  // flip, z, o: opacity }; extras are plain spans (lines, arrows, boxes)
  function artScene(items, extras = '') {
    const parts = items.map(([e, x, y, size, opt = {}]) => {
      const t = `translate(-50%, -50%) rotate(${opt.r || 0}deg) scale(${opt.fx || 1}, ${opt.fy || 1})`;
      return `<i style="left:${x}px;top:${y}px;font-size:${size}px;transform:${t};z-index:${opt.z || 1};opacity:${opt.o === undefined ? 1 : opt.o}">${e}</i>`;
    });
    return `<span class="art" aria-hidden="true">${extras}${parts.join('')}</span>`;
  }
  const artLine = (cls, style) => `<b class="art__${cls}" style="${style}"></b>`;
  // small drawn arrows (text arrows like ⇈ are missing from many fonts)
  const ARROWS = {
    '→': 'M2 6h8M6.5 2.5 10 6 6.5 9.5',
    '↑': 'M6 10.5V2M2.5 5.5 6 2l3.5 3.5',
    '↓': 'M6 1.5V10M2.5 6.5 6 10l3.5-3.5',
    '⇈': 'M2.5 5.5 6 2l3.5 3.5M2.5 10 6 6.5 9.5 10',
    '⇊': 'M2.5 2 6 5.5 9.5 2M2.5 6.5 6 10l3.5-3.5',
    '⇅': 'M4 10.5V2M1.5 4.5 4 2l2.5 2.5M8 1.5V10M5.5 7.5 8 10l2.5-2.5',
    '·': 'M6 6h0',
  };
  // the lasso: a dashed loop with its rope trailing down (also in the pill)
  const LASSO_PATH = 'M12 13.2c4.6 0 8.3-2.4 8.3-5.3S16.6 2.6 12 2.6 3.7 5 3.7 7.9c0 1.6 1.1 3 2.9 4M6.6 11.9c-.9 1.2-.6 2.8.6 3.4 1.4.7 1.2 2.4-.3 3.3-1 .6-1.6 1.6-1.4 2.8';
  const LASSO_ART = `<svg class="art__lasso" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${LASSO_PATH}"/></svg>`;
  const artSym = (text, x, y) => `<svg class="art__sym" style="left:${x}px;top:${y}px" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="${ARROWS[text] || ''}"/></svg>`;

  // the selection's own emoji (its topmost) for scenes about "this emoji"
  function bubbleEmoji() {
    const objects = selectedObjects();
    return objects.length ? objects[objects.length - 1].emoji : '🪼';
  }

  // the scenes. directional actions use 👉 / 👆 (unmistakably one-sided)
  // rather than the selected emoji, which may look the same both ways
  function bubbleArt(id) {
    const S = bubbleEmoji();
    const ring = (n, r, size, turn) => Array.from({ length: n }, (_, k) => {
      const a = (k / n) * Math.PI * 2 - Math.PI / 2;
      return [S, 28 + Math.cos(a) * r, 20 + Math.sin(a) * r, size, turn ? { r: (k / n) * 360 } : {}];
    });
    switch (id) {
      case 'duplicate': return artScene([[S, 22, 17, 20, { o: 0.55 }], [S, 34, 24, 20, { z: 2 }]]);
      case 'mirror': return artScene([['👉', 14, 20, 18], ['👉', 42, 20, 18, { fx: -1 }]], artSym('→', 28, 20));
      case 'reflect': return artScene([['👉', 16, 20, 18], ['👉', 40, 20, 18, { fx: -1 }]], artLine('vdash', 'left:28px;top:4px;height:32px'));
      case 'repeat': return artScene([[S, 9, 20, 13], [S, 22, 20, 13], [S, 35, 20, 13], [S, 48, 20, 13]]);
      case 'arrange': return artScene([['🟦', 22, 16, 20], [S, 34, 24, 18, { z: 2 }]], artSym('⇅', 50, 20));
      case 'group': return artScene([[S, 20, 20, 16], ['🌸', 37, 20, 16]], artLine('box', 'left:7px;top:6px;width:42px;height:28px'));
      case 'lasso': return artScene([[S, 22, 16, 11], [S, 33, 13, 11], ['🌸', 29, 22, 10]], LASSO_ART);
      case 'edit-group': return artScene([[S, 16, 20, 15, { o: 0.45 }], [S, 30, 20, 15], ['🌸', 42, 20, 15, { o: 0.45 }]], artLine('dbox', 'left:21px;top:9px;width:18px;height:22px'));
      case 'ungroup': return artScene([[S, 15, 20, 15], ['🌸', 41, 20, 15]], artLine('box', 'left:4px;top:9px;width:22px;height:22px') + artLine('box', 'left:30px;top:9px;width:22px;height:22px'));
      case 'delete': return artScene([['🗑️', 28, 20, 22]]);
      case 'mirror-x': return artScene([['👉', 14, 20, 18, { o: 0.4 }], ['👉', 42, 20, 18, { fx: -1 }]], artSym('→', 28, 20));
      case 'mirror-y': return artScene([['👆', 14, 20, 18, { o: 0.4 }], ['👆', 42, 20, 18, { fy: -1 }]], artSym('→', 28, 20));
      case 'reflect-x': return artScene([['👉', 16, 20, 18], ['👉', 40, 20, 18, { fx: -1 }]], artLine('vdash', 'left:28px;top:4px;height:32px'));
      case 'reflect-y': return artScene([['👆', 28, 10, 15], ['👆', 28, 30, 15, { fy: -1 }]], artLine('hdash', 'left:14px;top:20px;width:28px'));
      case 'repeat-line': return artScene([[S, 9, 20, 13], [S, 22, 20, 13], [S, 35, 20, 13], [S, 48, 20, 13]]);
      case 'repeat-grid': return artScene([[S, 14, 11, 12], [S, 28, 11, 12], [S, 42, 11, 12], [S, 14, 29, 12], [S, 28, 29, 12], [S, 42, 29, 12]]);
      case 'repeat-around': return artScene(ring(6, 13, 10, false), artSym('·', 28, 20));
      case 'forward': return artScene([['🟦', 22, 20, 20, { z: 2 }], [S, 34, 20, 18, { z: 3 }]], artSym('↑', 50, 20));
      case 'backward': return artScene([['🟦', 22, 20, 20, { z: 2 }], [S, 34, 20, 18, { z: 1 }]], artSym('↓', 50, 20));
      case 'front': return artScene([['🟪', 16, 20, 18, { z: 1 }], ['🟦', 26, 20, 18, { z: 2 }], [S, 36, 20, 18, { z: 3 }]], artSym('⇈', 51, 20));
      case 'back': return artScene([['🟪', 16, 20, 18, { z: 2 }], ['🟦', 26, 20, 18, { z: 3 }], [S, 36, 20, 18, { z: 1 }]], artSym('⇊', 51, 20));
      case 'lineup': return artScene([['🔴', 14, 9, 10], ['🟡', 18, 21, 16], ['🔵', 16, 33, 12]], artSym('→', 30, 21)) ;
      case 'spacing': return artScene([['🔴', 8, 20, 10], ['🟡', 26, 20, 16], ['🔵', 46, 20, 12]]);
      case 'align-left': return artScene([['🔴', 15, 8, 10], ['🟡', 18, 20, 16], ['🔵', 16, 32, 12]], artLine('vguide', 'left:10px;top:2px;height:36px'));
      case 'align-center': return artScene([['🔴', 28, 8, 10], ['🟡', 28, 20, 16], ['🔵', 28, 32, 12]], artLine('vguide', 'left:28px;top:2px;height:36px'));
      case 'align-right': return artScene([['🔴', 41, 8, 10], ['🟡', 38, 20, 16], ['🔵', 40, 32, 12]], artLine('vguide', 'left:46px;top:2px;height:36px'));
      case 'align-top': return artScene([['🔴', 13, 10, 10], ['🟡', 28, 13, 16], ['🔵', 43, 11, 12]], artLine('hguide', 'left:4px;top:5px;width:48px'));
      case 'align-middle': return artScene([['🔴', 13, 20, 10], ['🟡', 28, 20, 16], ['🔵', 43, 20, 12]], artLine('hguide', 'left:4px;top:20px;width:48px'));
      case 'align-bottom': return artScene([['🔴', 13, 30, 10], ['🟡', 28, 27, 16], ['🔵', 43, 29, 12]], artLine('hguide', 'left:4px;top:35px;width:48px'));
      case 'space-x': return artScene([['🔴', 9, 20, 10], ['🟡', 27, 20, 16], ['🔵', 46, 20, 12]], artLine('tick', 'left:16px;top:28px;width:6px') + artLine('tick', 'left:33px;top:28px;width:6px'));
      case 'space-y': return artScene([['🔴', 28, 5, 9], ['🟡', 28, 20, 13], ['🔵', 28, 35, 10]], artLine('vtick', 'left:38px;top:9px;height:5px') + artLine('vtick', 'left:38px;top:27px;height:5px'));
      default: return artScene([]);
    }
  }

  // 0.1.0 names: flip (in place, was mirror), mirror (a reflected copy,
  // was make a reflection), array (was repeat). the actions' own ids and
  // the history's labels keep their old names, so projects are unchanged
  const BUBBLE_TITLES = {
    mirror: 'flip', reflect: 'mirror', repeat: 'array', arrange: 'arrange',
    lineup: 'line up', spacing: 'space evenly',
  };

  // what each view lists: [action, label, opens another view?]
  function bubbleItems(view) {
    const units = selectedUnitCount();
    const can = (action) => Boolean(stackingOrder(action));
    const grouped = !groupEdit.id && selectedObjects().some((o) => o.groupId);
    // one whole group selected: it can be opened for editing
    const oneGroup = !groupEdit.id && units === 1 && grouped;
    switch (view) {
      case 'mirror':
        return [['mirror-x', 'flip side to side'], ['mirror-y', 'flip upside down']];
      case 'reflect':
        return [['reflect-x', 'side by side'], ['reflect-y', 'above and below']];
      case 'repeat':
        return [['repeat-line', 'in a line'], ['repeat-grid', 'in a grid'], ['repeat-around', 'around a point']];
      case 'arrange':
        return [
          can('forward') && ['forward', 'bring forward'],
          can('backward') && ['backward', 'send backward'],
          can('front') && ['front', 'bring to front'],
          can('back') && ['back', 'send to back'],
          units >= 2 && ['lineup', 'line up', true],
          units >= 3 && ['spacing', 'space evenly', true],
        ].filter(Boolean);
      case 'lineup':
        return [['align-left', 'left edges'], ['align-center', 'centers'], ['align-right', 'right edges'],
          ['align-top', 'tops'], ['align-middle', 'middles'], ['align-bottom', 'bottoms']];
      case 'spacing':
        return [['space-x', 'side to side'], ['space-y', 'top to bottom']];
      default: {
        const arrangeable = ['forward', 'backward', 'front', 'back'].some(can) || units >= 2;
        // select more changes the selection, not the artwork: it comes
        // first, set apart by a quiet divider
        return [
          ['lasso', 'select more'],
          'divider',
          ['duplicate', 'duplicate'],
          ['mirror', 'flip', true],
          ['reflect', 'mirror', true],
          ['repeat', 'array', true],
          arrangeable && ['arrange', 'arrange', true],
          oneGroup && ['edit-group', 'edit group'],
          !groupEdit.id && units >= 2 && ['group', 'group'],
          grouped && ['ungroup', 'ungroup'],
          ['delete', 'delete'],
        ].filter(Boolean);
      }
    }
  }

  const BACK_OF = { lineup: 'arrange', spacing: 'arrange' };

  function updateObjectMenu() {
    if (!selection.ids.size) return;
    const items = bubbleItems(menuView);
    const tiles = menuView === 'lineup';
    let html = '';
    if (menuView !== 'main') {
      html += `<div class="bubble__head"><button class="bubble__back" type="button" data-menu="back" aria-label="back">` +
        `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><polyline points="14 6 8 12 14 18"/></svg></button>` +
        `<span class="bubble__title">${BUBBLE_TITLES[menuView] || ''}</span></div>`;
    }
    html += `<div class="bubble__list${tiles ? ' bubble__list--tiles' : ''}">`;
    items.forEach((item) => {
      if (item === 'divider') {
        html += '<hr class="bubble__divider" aria-hidden="true">';
        return;
      }
      const [action, label, opens] = item;
      html += `<button class="bubble__item${action === 'delete' ? ' bubble__item--delete' : ''}" type="button" role="menuitem" data-menu="${action}" data-name="${label}" aria-label="${label}">` +
        bubbleArt(action) + `<span class="bubble__label">${label}</span>` +
        (opens ? '<svg class="icon bubble__more" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><polyline points="10 7 15 12 10 17"/></svg>' : '') +
        '</button>';
    });
    html += '</div>';
    dom.bubbleBody.innerHTML = html;
    dom.objectMenu.dataset.view = menuView;
  }

  // switching views is interface only: no history step
  function setMenuView(view) {
    const focused = dom.objectMenu.contains(document.activeElement);
    menuView = view;
    updateObjectMenu();
    positionObjectMenu();
    if (focused) {
      const first = dom.objectMenu.querySelector('.bubble__item, .bubble__back');
      if (first) first.focus();
    }
  }

  function openObjectMenu() {
    if (!selection.editing || selection.ids.size === 0 || preview.kind) return;
    menuView = 'main';
    updateObjectMenu();
    menuOpen = true;
    dom.bubbleTrigger.setAttribute('aria-expanded', 'true');
    showAnimated(dom.objectMenu);
    positionObjectMenu();
  }

  function closeObjectMenu() {
    if (!menuOpen) return false;
    menuOpen = false;
    dom.bubbleTrigger.setAttribute('aria-expanded', 'false');
    hideAnimated(dom.objectMenu);
    return true;
  }

  /* the overlap chooser (0.0.6)
     ------------------------------------------------------------------------
     holding a finger (or right-clicking) where several emoji overlap lists
     them, front to back, each as itself (a group as a little stack of its
     emoji). choosing one selects it; it then stays the one a tap reaches,
     even under the others, so a second tap opens its bubble. hidden and
     locked emoji are never listed (as on the canvas). a tap anywhere else
     closes it without doing anything else.

     0.1.0: several at once. "select several" (in its corner) shows a
     check circle on every row: each tap then adds or takes out that emoji
     or group and the list stays open, so covered emoji can be gathered
     without opening it again and again; what was selected before stays
     selected. done closes it. it opens that way by itself while lassoing
     or when several things are already selected; otherwise one tap still
     chooses one, as before. */
  let overlapUnits = null;
  let overlapMulti = false;

  function openOverlapMenu(units, sx, sy) {
    closeObjectMenu();
    overlapUnits = units.map((o) => unitIds(o));
    overlapMulti = lasso.active || selectedUnitCount() >= 2;
    const list = dom.overlapList;
    list.textContent = '';
    units.forEach((o, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'bubble__item overlap__item';
      button.dataset.unit = String(i);
      const check = document.createElement('span');
      check.className = 'overlap__check';
      check.setAttribute('aria-hidden', 'true');
      const thumb = document.createElement('span');
      thumb.className = 'overlap__thumb';
      thumb.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'bubble__label';
      const members = o.groupId && o.groupId !== groupEdit.id ? doc.objects.filter((x) => x.groupId === o.groupId) : null;
      if (members) {
        thumb.classList.add('overlap__thumb--group');
        fillGroupThumb(thumb, o.groupId, members);
        label.textContent = `group · ${members.filter(isSelectable).length}`;
      } else {
        thumb.textContent = o.emoji;
        label.textContent = emojiName(o.emoji);
      }
      button.append(check, thumb, label);
      // front and back, so identical emoji can be told apart
      if (i === 0 || i === units.length - 1) {
        const where = document.createElement('span');
        where.className = 'overlap__where';
        where.textContent = i === 0 ? 'front' : 'back';
        button.appendChild(where);
      }
      list.appendChild(button);
    });
    syncOverlapMenu();
    const menu = dom.overlapMenu;
    clearTimeout(menu._hideTimer);
    menu.hidden = false;
    const L = bubbleLimits();
    const w = menu.offsetWidth;
    const h = Math.min(menu.offsetHeight, L.bottom - L.top);
    menu.style.maxHeight = Math.round(L.bottom - L.top) + 'px';
    const x = Math.min(Math.max(sx + stageLeft + 18, L.left), L.right - w);
    let y = sy + stageTop - h / 2;
    y = Math.min(Math.max(y, L.top), L.bottom - h);
    menu.style.left = Math.round(x) + 'px';
    menu.style.top = Math.round(y) + 'px';
    menu.classList.remove('is-open');
    showAnimated(menu);
  }

  // the rows' state: chosen or not, and the corner's words
  function syncOverlapMenu() {
    if (!overlapUnits) return;
    dom.overlapMenu.dataset.multi = String(overlapMulti);
    dom.overlapTitle.textContent = overlapMulti ? 'which ones?' : 'which one?';
    dom.overlapSeveral.textContent = overlapMulti ? 'done' : 'select several';
    dom.overlapSeveral.setAttribute('aria-pressed', String(overlapMulti));
    dom.overlapList.querySelectorAll('[data-unit]').forEach((button) => {
      const ids = overlapUnits[Number(button.dataset.unit)] || [];
      const chosen = ids.length > 0 && ids.every((id) => selection.ids.has(id));
      button.setAttribute('role', overlapMulti ? 'menuitemcheckbox' : 'menuitem');
      if (overlapMulti) button.setAttribute('aria-checked', String(chosen));
      else button.removeAttribute('aria-checked');
      if (chosen) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    });
  }

  function closeOverlapMenu() {
    if (!overlapUnits) return false;
    overlapUnits = null;
    overlapMulti = false;
    hideAnimated(dom.overlapMenu);
    return true;
  }

  function onOverlapMenuClick(event) {
    if (!overlapUnits) return;
    if (event.target.closest('[data-overlap="several"]')) {
      if (overlapMulti) closeOverlapMenu();
      else {
        overlapMulti = true;
        syncOverlapMenu();
      }
      return;
    }
    const button = event.target.closest('[data-unit]');
    if (!button) return;
    const ids = (overlapUnits[Number(button.dataset.unit)] || []).filter((id) => {
      const o = doc.objects[findObjectIndex(id)];
      return o && isEligible(o);
    });
    if (overlapMulti) {
      // add or take out this one; the rest of the selection stays
      if (!ids.length) return;
      const next = new Set(selection.ids);
      const all = ids.every((id) => next.has(id));
      ids.forEach((id) => (all ? next.delete(id) : next.add(id)));
      lastTap = null;
      setSelection([...next]);
      syncOverlapMenu();
      return;
    }
    closeOverlapMenu();
    if (ids.length) setSelection(ids);
  }

  // desktop: a right-click on the canvas. several emoji under the pointer →
  // the overlap chooser; one → it is selected and its bubble opens
  function onStageContextMenu(event) {
    event.preventDefault();
    if (pointers.size || timeline.open || preview.kind || welcome.open) return;
    measureStage();
    const p = stagePoint(event);
    closePanel();
    closeLayersPanel();
    closeOverlapMenu();
    const units = unitsOf(hitTestAll(p.x, p.y));
    // adding or drawing: a right-click on an emoji ends the tool first
    // (on empty space it changes nothing)
    if (mode !== 'idle') {
      if (!units.length) return;
      finishPlacing({ select: false });
    }
    if (units.length > 1) openOverlapMenu(units, p.x, p.y);
    else if (units.length === 1 && lasso.active) toggleUnit(units[0]);
    else if (units.length === 1) {
      const ids = unitIds(units[0]);
      if (!(ids.length === selection.ids.size && ids.every((id) => selection.ids.has(id)))) setSelection(ids);
      openObjectMenu();
    } else closeObjectMenu();
  }

  /* the lasso (0.1.0)
     ------------------------------------------------------------------------
     for clusters too dense to tap one by one. "lasso" in the bubble (or
     holding a finger on empty space, then drawing) turns it on: one finger
     or the mouse draws a free loop, which closes by itself on release, and
     everything whose centre falls inside joins the selection (a thin
     dashed blue line with the faintest blue inside; small dots mark every
     centre that can be chosen, blue once chosen). one loop, then lassoing
     ends (the selection is ready to move); before it, a tap adds or takes
     out one emoji. another hold-and-draw adds more. centres, not boxes, so
     heavily overlapping emoji are told apart. a group counts as one, at
     its centre, unless it is the group being edited, whose members count
     one by one; hidden and locked emoji are never chosen. two fingers (or
     the wheel, or the middle button) still pan and zoom, and never move
     the selection; a loop interrupted by a second finger is dropped. ×
     (or escape) ends lassoing and leaves the selection as chosen, ready to
     move, resize or turn as usual. nothing here is a history step. */

  function startLasso() {
    if (mode !== 'idle' || preview.kind || timeline.open) return false;
    closeObjectMenu();
    closeOverlapMenu();
    lasso.active = true;
    lasso.stroke = null;
    document.body.dataset.lasso = 'true';
    requestRender();
    return true;
  }

  // every unit the lasso can choose, with its centre (artwork coordinates)
  function lassoUnits() {
    const units = new Map();
    doc.objects.forEach((o) => {
      if (!isEligible(o)) return;
      const key = unitKey(o);
      if (!units.has(key)) units.set(key, []);
      units.get(key).push(o);
    });
    return [...units.values()].map((members) => {
      if (members.length === 1) return { ids: [members[0].id], x: members[0].x, y: members[0].y };
      const b = boundsOf(members);
      return { ids: members.map((o) => o.id), x: b.cx, y: b.cy };
    });
  }

  function pointInPolygon(x, y, points) {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
      const a = points[i];
      const b = points[j];
      if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  }

  function extendLasso(p) {
    const points = lasso.stroke.points;
    const last = worldToScreen(points[points.length - 1].x, points[points.length - 1].y);
    if (Math.hypot(p.x - last.x, p.y - last.y) < 3) return;
    points.push(screenToWorld(p.x, p.y));
    requestRender();
  }

  // the loop closes: what it surrounds joins the selection
  function closeLasso() {
    const stroke = lasso.stroke;
    lasso.stroke = null;
    if (!stroke || stroke.points.length < 3) {
      requestRender();
      return;
    }
    const next = new Set(selection.ids);
    lassoUnits().forEach((u) => {
      if (pointInPolygon(u.x, u.y, stroke.points)) u.ids.forEach((id) => next.add(id));
    });
    // like a lasso tool: one loop, then it's done. the selection is ready
    // to move, pinch or twist straight away; to add more, choose select
    // more again or hold on empty space and draw another loop
    endLasso();
    setSelection([...next]);
    requestRender();
  }

  // the loop and the centres, drawn on the stage only
  function drawLasso(ctx) {
    if (!lasso.active || timeline.open) return;
    const stroke = lasso.stroke;
    const points = stroke ? stroke.points.map((w) => worldToScreen(w.x, w.y)) : null;
    if (points && points.length > 1) {
      ctx.save();
      ctx.beginPath();
      points.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
      ctx.closePath();
      ctx.fillStyle = 'rgba(139, 205, 242, 0.1)';
      ctx.fill();
      ctx.setLineDash([5, 4]);
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(6, 10, 20, 0.35)';
      ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(139, 205, 242, 0.95)';
      ctx.stroke();
      ctx.restore();
    }
    const inside = (u) => points && points.length > 2 && pointInPolygon(u.x, u.y, stroke.points);
    ctx.save();
    lassoUnits().forEach((u) => {
      const q = worldToScreen(u.x, u.y);
      if (q.x < -6 || q.y < -6 || q.x > viewportWidth + 6 || q.y > viewportHeight + 6) return;
      const chosen = selection.ids.has(u.ids[0]);
      const coming = !chosen && inside(u);
      ctx.beginPath();
      ctx.arc(q.x, q.y, chosen || coming ? 3.5 : 2.75, 0, Math.PI * 2);
      ctx.fillStyle = chosen ? '#8BCDF2' : coming ? 'rgba(139, 205, 242, 0.55)' : '#FFFFFF';
      ctx.lineWidth = chosen ? 1.5 : 1;
      ctx.strokeStyle = chosen ? '#FFFFFF' : 'rgba(6, 10, 20, 0.6)';
      ctx.fill();
      ctx.stroke();
    });
    ctx.restore();
  }


  /* drag to delete (0.0.6)
     ------------------------------------------------------------------------
     while an emoji or group is being moved (one finger or the mouse, not a
     resize, turn, pinch, placement or drawing) a 🗑️ appears low down,
     centred, just above the bottom safe area (where the timeline pill
     sits; the pill fades away meanwhile, the canvas never moves). the
     finger (or pointer) over it lights it up; letting go there deletes what was dragged, as one undo step
     that brings it back where it was before the drag. moving away first,
     letting go elsewhere, or an interrupted gesture is an ordinary move.
     it only arms once the finger has been outside it, so a drag that
     starts near the bottom never deletes by accident. */
  const TRASH_RADIUS = 52;  // px around its centre that count as over it
  const trash = { shown: false, armed: false, ready: false, x: 0, y: 0 };

  function updateTrash(pointer) {
    if (!transform) return;
    if (!trash.shown) {
      // the visible viewport's bottom, above the safe area (and an open
      // keyboard), by the same margin as the bottom controls
      const size = dom.trash.offsetWidth || 60;
      const margin = parseFloat(getComputedStyle(dom.timelineBar).bottom) - Math.max(safe.bottom, keyboardInset);
      trash.x = viewportWidth / 2;
      trash.y = visibleBottom() - (Number.isFinite(margin) && margin > 0 ? margin : 12) - size / 2;
      dom.trash.style.left = Math.round(trash.x - size / 2) + 'px';
      dom.trash.style.top = Math.round(trash.y - size / 2) + 'px';
      trash.shown = true;
      trash.ready = false;
      showAnimated(dom.trash);
    }
    const over = Math.hypot(pointer.x + stageLeft - trash.x, pointer.y + stageTop - trash.y) <= TRASH_RADIUS;
    if (!over) trash.ready = true;
    const armed = over && trash.ready;
    if (armed !== trash.armed) {
      trash.armed = armed;
      dom.trash.classList.toggle('is-armed', armed);
      document.body.dataset.trash = armed ? 'armed' : 'shown';
      if (armed) {
        const activation = navigator.userActivation;
        if (navigator.vibrate && (!activation || activation.hasBeenActive)) navigator.vibrate(8);
      }
      requestRender();
    }
  }

  function hideTrash() {
    if (!trash.shown) return;
    trash.shown = false;
    trash.armed = false;
    trash.ready = false;
    dom.trash.classList.remove('is-armed');
    delete document.body.dataset.trash;
    hideAnimated(dom.trash);
    requestRender();
  }

  // the dragged emoji go back to where the drag began (nothing recorded
  // for the move), then one 'delete' step removes them from there
  function dropOnTrash() {
    const t = transform;
    if (!t) return;
    transform = null;
    delete document.body.dataset.transforming;
    t.origin.forEach((from, id) => {
      const i = t.index.get(id);
      if (doc.objects[i] && doc.objects[i].id === id) doc.objects[i] = { ...doc.objects[i], ...from };
    });
    selection.frame = computeFrame();
    const count = selection.ids.size;
    deleteSelection();
    showCaption(count === 1 ? 'deleted' : `deleted ${count}`, dom.trash);
  }

  // the selection's bounds on screen (with room for its handles)
  function selectionScreenBounds() {
    const f = frameOnScreen();
    if (!f) return null;
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => fromFrameLocal(f, sx * f.w / 2, sy * f.h / 2));
    const xs = corners.map((p) => p.x);
    const ys = corners.map((p) => p.y);
    return {
      left: Math.min(...xs), right: Math.max(...xs),
      top: Math.min(...ys) - (selection.editing ? ROTATE_HANDLE_OFFSET + HANDLE_DOT : 0),
      bottom: Math.max(...ys) + HANDLE_DOT,
      cx: f.cx, cy: f.cy,
    };
  }

  // the space the bubble may use: inside the safe area, under the top
  // controls and above the timeline (and the adding circles)
  function bubbleLimits() {
    const margin = 10;
    let top = safe.top + margin;
    [dom.cornerBar, dom.toolsBar].forEach((el) => { top = Math.max(top, el.getBoundingClientRect().bottom + margin); });
    let bottom = Math.min(visibleBottom(), dom.timelineBar.getBoundingClientRect().top) - margin;
    if (!dom.placerBar.hidden) bottom = Math.min(bottom, dom.placerBar.getBoundingClientRect().top - margin);
    if (!dom.statusBar.hidden) bottom = Math.min(bottom, dom.statusBar.getBoundingClientRect().top - margin);
    return { left: safe.left + margin, right: viewportWidth - safe.right - margin, top, bottom: Math.max(top + 120, bottom) };
  }

  // beside the selection (right, else left), else below or above it, else
  // wherever there is most room; the pointer always aims at the selection
  function positionObjectMenu() {
    const b = selectionScreenBounds();
    if (!b) return;
    const menu = dom.objectMenu;
    const L = bubbleLimits();
    menu.style.maxHeight = Math.round(L.bottom - L.top) + 'px';
    const w = menu.offsetWidth;
    let h = menu.offsetHeight;
    const gap = 16; // the pointer lives in this gap
    const room = {
      right: L.right - b.right - gap,
      left: b.left - L.left - gap,
      below: L.bottom - b.bottom - gap,
      above: b.top - L.top - gap,
    };
    // beside it when it fits whole; otherwise below or above, shortened to
    // the room there (the list scrolls) rather than covering the selection;
    // over it only when the selection leaves no usable room anywhere
    const MIN_HEIGHT = 176;
    let side;
    let height = h;
    if (room.right >= w) side = 'right';
    else if (room.left >= w) side = 'left';
    else if (room.below >= h) side = 'below';
    else if (room.above >= h) side = 'above';
    else if (Math.max(room.below, room.above) >= MIN_HEIGHT) {
      side = room.below >= room.above ? 'below' : 'above';
      height = Math.floor(room[side]);
      menu.style.maxHeight = height + 'px';
    } else {
      side = room.below >= room.above ? 'below' : 'above';
    }
    const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
    let x;
    let y;
    if (side === 'right' || side === 'left') {
      x = side === 'right' ? b.right + gap : b.left - gap - w;
      x = clamp(x, L.left, L.right - w);
      y = clamp(b.cy - h / 2, L.top, L.bottom - h);
    } else {
      y = side === 'below' ? b.bottom + gap : b.top - gap - height;
      y = clamp(y, L.top, L.bottom - height);
      x = clamp(b.cx - w / 2, L.left, L.right - w);
    }
    h = height;
    // the pointer: on the edge facing the selection, aimed at its center
    const tailX = clamp(b.cx - x, 24, w - 24);
    const tailY = clamp(b.cy - y, 24, h - 24);
    menu.dataset.side = side;
    menu.style.setProperty('--tail-x', Math.round(tailX) + 'px');
    menu.style.setProperty('--tail-y', Math.round(tailY) + 'px');
    menu.style.left = Math.round(x) + 'px';
    menu.style.top = Math.round(y) + 'px';
  }

  // the bubble button: just outside the selection's upper right corner,
  // clear of the handles; shown whenever a selection can take actions
  function positionBubbleTrigger() {
    const button = dom.bubbleTrigger;
    const show = selection.editing && selection.ids.size > 0 && !timeline.open &&
      selectionEditable() && !preview.kind && !transform && !lasso.active;
    if (!show) {
      if (!button.hidden) button.hidden = true;
      return;
    }
    const b = selectionScreenBounds();
    if (!b) return;
    const size = 34;
    const L = { left: safe.left + 6, right: viewportWidth - safe.right - 6, top: safe.top + 6, bottom: visibleBottom() - 6 };
    const x = Math.min(Math.max(b.right + 6, L.left), L.right - size);
    const y = Math.min(Math.max(b.top + ROTATE_HANDLE_OFFSET + HANDLE_DOT - size - 6, L.top), L.bottom - size);
    if (button.hidden) button.hidden = false;
    button.style.left = Math.round(x) + 'px';
    button.style.top = Math.round(y) + 'px';
  }

  function onBubbleTriggerClick() {
    if (menuOpen) closeObjectMenu();
    else {
      closePanel();
      openObjectMenu();
    }
  }

  function onObjectMenuClick(event) {
    const button = event.target.closest('[data-menu]');
    if (!button) return;
    const action = button.dataset.menu;
    if (action === 'back') {
      setMenuView(BACK_OF[menuView] || 'main');
      return;
    }
    if (['mirror', 'reflect', 'repeat', 'arrange', 'lineup', 'spacing'].includes(action)) {
      setMenuView(action);
      return;
    }
    // (repeat and reflection open their own sheet, titled: no caption)
    if (!/^(repeat|reflect)-/.test(action)) showCaption(button.dataset.name, button);
    // actions that keep the bubble open, so they can be tried again or combined
    if (action === 'mirror-x' || action === 'mirror-y') {
      mirrorSelection(action === 'mirror-x' ? 'x' : 'y');
      positionObjectMenu();
      return;
    }
    if (['front', 'forward', 'backward', 'back'].includes(action)) {
      applyStacking(action);
      updateObjectMenu();
      positionObjectMenu();
      return;
    }
    if (action.startsWith('align-')) {
      lineUpSelection(action.slice(6));
      positionObjectMenu();
      return;
    }
    if (action === 'space-x' || action === 'space-y') {
      spaceSelectionEvenly(action === 'space-x' ? 'x' : 'y');
      positionObjectMenu();
      return;
    }
    closeObjectMenu();
    if (action === 'delete') deleteSelection();
    else if (action === 'duplicate') duplicateSelection();
    else if (action === 'group') groupSelection();
    else if (action === 'ungroup') ungroupSelection();
    else if (action === 'lasso') startLasso();
    else if (action === 'edit-group') {
      const o = selectedObjects().find((x) => x.groupId);
      if (o) enterGroupEdit(o.groupId);
    }
    else if (action === 'reflect-x' || action === 'reflect-y') startReflection(action === 'reflect-x' ? 'x' : 'y');
    else if (action.startsWith('repeat-')) startRepeat(action.slice(7));
  }


  /* 7e. making things: previews, drawing, repeat, reflection, line up
     ------------------------------------------------------------------------
     drawing, repeat and make a reflection all show their result first, as a
     preview: copies that live only here (preview.objects), drawn over the
     artwork on the stage but never in the document, so they are never
     saved, exported, thumbnailed or written to history. the adjust sheet
     above the timeline changes them live; keep it commits everything as
     one 'add-objects' step (one undo), cancel leaves the artwork as it was.
     leaving the tool any other way (undo, another tool, the timeline,
     another project, escape, a different selection) cancels: an unfinished
     preview is never kept silently.

     line up and space evenly move the selection directly, one
     'transform-objects' step each.
     ======================================================================== */

  // the most emoji one drawing or array makes (an array of a group counts
  // every emoji of every copy). 0.1.0: 500, from benchmarks (keeping and
  // then moving a large result is what slows down on phones); provisional
  // until tested on iphones. there is no limit on a whole composition
  const MAX_MADE = 500;
  const DRAW_SLIDER_TOP = 150; // a drawing's slider starts no longer than this
  const HANDLE_HIT = 26;     // screen px around a preview handle

  const preview = {
    kind: null,       // 'draw', 'repeat' or 'reflect'
    state: null,      // the tool's settings
    objects: [],      // the result, outside the document
    handle: null,     // a handle being dragged
    controls: [],     // the sheet's live controls
  };

  function openPreview(kind, state) {
    endLasso();
    closeObjectMenu();
    closeOverlapMenu();
    closePanel();
    preview.kind = kind;
    preview.state = state;
    preview.handle = null;
    document.body.dataset.preview = 'true';
    buildAdjustSheet();
    refreshPreview();
    showAnimated(dom.adjustBar);
    revealPreview();
  }

  // the view glides (never zooms) so the result sits clear of the sheet
  // and the top controls; a result too tall for the room keeps its top
  // in view. the view is not the document: nothing is recorded
  function revealPreview() {
    if (!preview.kind) return;
    const shown = preview.objects.concat(preview.kind === 'draw' ? [] : preview.state.sources);
    if (!shown.length) return;
    const b = boundsOf(shown);
    const top = worldToScreen(b.minX, b.minY);
    const bottom = worldToScreen(b.maxX, b.maxY);
    const sheet = dom.adjustBar.querySelector('.adjust');
    const roomTop = safe.top + 72;
    const roomBottom = viewportHeight - (viewportHeight - dom.adjustBar.getBoundingClientRect().bottom) - sheet.offsetHeight - 16;
    const roomLeft = 12;
    const roomRight = viewportWidth - 12;
    let dy = 0;
    if (bottom.y > roomBottom) dy = Math.max(roomBottom - bottom.y, roomTop - top.y);
    else if (top.y < roomTop) dy = Math.min(roomTop - top.y, roomBottom - bottom.y);
    let dx = 0;
    if (bottom.x - top.x <= roomRight - roomLeft) {
      if (bottom.x > roomRight) dx = roomRight - bottom.x;
      else if (top.x < roomLeft) dx = roomLeft - top.x;
    }
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    glideViewBy(dx, dy);
  }

  function glideViewBy(dx, dy) {
    cancelViewAnimation();
    const from = { tx: view.tx, ty: view.ty };
    if (reducedMotion.matches) {
      panBy(dx, dy);
      return;
    }
    const start = performance.now();
    const ease = (t) => 1 - Math.pow(1 - t, 3);
    const step = (now) => {
      const t = Math.min(1, (now - start) / 320);
      view.tx = from.tx + dx * ease(t);
      view.ty = from.ty + dy * ease(t);
      requestRender();
      viewAnimation = t < 1 ? requestAnimationFrame(step) : null;
    };
    viewAnimation = requestAnimationFrame(step);
  }

  function refreshPreview() {
    if (!preview.kind) return;
    preview.objects = PREVIEW_TOOLS[preview.kind].build(preview.state);
    syncAdjustSheet();
    requestRender();
  }

  function closePreview() {
    if (!preview.kind) return false;
    preview.kind = null;
    preview.state = null;
    preview.objects = [];
    preview.handle = null;
    preview.controls = [];
    document.body.dataset.preview = 'false';
    hideAnimated(dom.adjustBar);
    requestRender();
    return true;
  }

  const cancelPreview = closePreview;

  function keepPreview() {
    const kind = preview.kind;
    if (!kind) return;
    const tool = PREVIEW_TOOLS[kind];
    const state = preview.state;
    const objects = preview.objects.map((o) => ({ ...o, order: nextOrder++, createdAt: Date.now() }));
    closePreview();
    if (!objects.length) return;
    const index = tool.insertIndex(state);
    const op = { type: 'add-objects', label: kind, objects, indices: objects.map((o, k) => index + k) };
    // a repeat becomes one group: the original and every copy, in the same
    // undo step, so the arrangement moves, resizes and turns as one (ungroup
    // gives the emojis back). groups are one level deep, so a repeated group
    // joins the arrangement's group too
    // (inside a group being edited the copies simply stay in that group)
    if (kind === 'repeat' && !(groupEdit.id && state.sources.every((o) => o.groupId === groupEdit.id))) {
      const groupId = createId('group');
      objects.forEach((o) => { o.groupId = groupId; });
      op.groups = state.ids.map((id) => doc.objects[findObjectIndex(id)]).filter(Boolean)
        .map((o) => ({ id: o.id, from: o.groupId || null, to: groupId }));
    }
    commit(op);
    tool.after(state, objects);
  }

  // the adjust sheet: a title, maybe a hint, a few controls, cancel / keep it
  function buildAdjustSheet() {
    const tool = PREVIEW_TOOLS[preview.kind];
    const state = preview.state;
    dom.adjustTitle.textContent = tool.title(state);
    dom.adjustArt.innerHTML = tool.art(state);
    dom.adjustHint.textContent = tool.hint ? tool.hint(state) : '';
    dom.adjustControls.innerHTML = '';
    preview.controls = tool.controls(state).map((c) => {
      const el = c.type === 'range' ? rangeControl(c) : choiceControl(c);
      dom.adjustControls.append(el.root);
      return el;
    });
  }

  function syncAdjustSheet() {
    preview.controls.forEach((el) => el.sync());
    if (preview.kind) {
      const tool = PREVIEW_TOOLS[preview.kind];
      const hint = tool.hint ? tool.hint(preview.state) : '';
      if (dom.adjustHint.textContent !== hint) dom.adjustHint.textContent = hint;
    }
  }

  // a number: its words and value, then − slider +
  function rangeControl(c) {
    const root = document.createElement('div');
    root.className = 'adjust-range';
    const id = 'adjust-' + c.id;
    // a quantity (c.count) shows its number as a small field: tap it and
    // type. other sliders show a plain value (or none)
    const shown = c.count
      ? `<input class="adjust-range__value adjust-range__number" type="text" inputmode="numeric" pattern="[0-9]*" enterkeyhint="done" autocomplete="off" spellcheck="false" maxlength="4" aria-label="${c.label} (type a number)">`
      : '<span class="adjust-range__value"></span>';
    root.innerHTML = `<div class="adjust-range__label"><label for="${id}">${c.label}</label>${shown}</div>` +
      `<button class="adjust-step" type="button" aria-label="less"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><line x1="6" y1="12" x2="18" y2="12"/></svg></button>` +
      `<input id="${id}" type="range" min="0" max="1" step="${c.step || 1}">` +
      `<button class="adjust-step" type="button" aria-label="more"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><line x1="6" y1="12" x2="18" y2="12"/><line x1="12" y1="6" x2="12" y2="18"/></svg></button>`;
    const input = root.querySelector('input[type="range"]');
    const value = root.querySelector('.adjust-range__value');
    const [less, more] = root.querySelectorAll('.adjust-step');
    const read = (bound) => (typeof bound === 'function' ? bound() : bound);
    // three numbers, kept apart (0.1.0): where a value starts (the tool
    // chooses), the slider's convenient range (c.min to c.max), and what
    // is truly allowed (c.limit, e.g. 500 emoji at most). an adaptive
    // slider has no fixed ends: its range follows the value, the zoom and
    // the visible workspace, and is worked out again whenever it is not
    // being held. while a finger or the pointer holds it the range stays
    // put, so the thumb never runs away; on release it grows again if the
    // value came near an end. −, + and typing are never stopped by the
    // slider's ends, only by c.limit; reaching that says so
    let held = null;
    const bounds = () => held || { min: read(c.min), max: read(c.max) };
    const limit = () => {
      const l = read(c.limit);
      return l ? { min: read(l.min), max: read(l.max) } : { min: -Infinity, max: Infinity };
    };
    const set = (v, fromSlider) => {
      const b = fromSlider || !c.adaptive ? bounds() : limit();
      const next = Math.min(b.max, Math.max(b.min, v));
      if (!fromSlider && v > b.max && c.atLimit) showCaption(c.atLimit(b.max), more);
      c.set(next);
      refreshPreview();
    };
    input.addEventListener('input', () => set(Number(input.value), true));
    less.addEventListener('click', () => set(c.get() - (c.step || 1)));
    more.addEventListener('click', () => set(c.get() + (c.step || 1)));
    if (c.adaptive) {
      input.addEventListener('pointerdown', () => { held = bounds(); });
      const release = () => {
        if (!held) return;
        held = null;
        sync();
      };
      ['pointerup', 'pointercancel', 'change', 'blur'].forEach((type) => input.addEventListener(type, release));
    }
    if (c.count) {
      // typing: digits only, and the field may be empty for a moment. the
      // preview only changes once the number is done (return, done, or
      // leaving the field), so half-typed numbers never build anything;
      // escape puts the old number back
      value.addEventListener('focus', () => {
        value.select();
        // once the keyboard is up, keep the field in sight in the sheet
        setTimeout(() => { if (document.activeElement === value) value.scrollIntoView({ block: 'nearest' }); }, 350);
      });
      value.addEventListener('input', () => {
        const digits = value.value.replace(/[^0-9]/g, '');
        if (digits !== value.value) value.value = digits;
      });
      const commit = () => {
        const typed = parseInt(value.value, 10);
        if (Number.isFinite(typed)) {
          const l = limit();
          if (typed < l.min && c.atLeast) showCaption(c.atLeast(l.min), value);
          set(Math.max(l.min, typed));
        }
        value.value = String(c.get());
      };
      value.addEventListener('change', commit);
      value.addEventListener('blur', commit);
      value.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          value.blur();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          value.value = String(c.get());
          value.blur();
        }
      });
    }
    const sync = () => {
      const v = c.get();
      const b = bounds();
      // the slider always reaches the value (a typed or + number past the
      // convenient range widens it)
      input.min = String(Math.floor(Math.min(b.min, v)));
      input.max = String(Math.ceil(Math.max(b.max, v)));
      if (Number(input.value) !== v) input.value = String(v);
      const top = limit().max;
      const full = v >= top;
      more.classList.toggle('is-limit', full);
      more.setAttribute('aria-label', full ? 'more (the most it can make)' : 'more');
      less.classList.toggle('is-limit', v <= limit().min && limit().min > -Infinity);
      if (c.count) {
        if (document.activeElement !== value && value.value !== String(v)) value.value = String(v);
        return;
      }
      const text = c.format ? c.format(v) : String(v);
      if (value.innerHTML !== text) value.innerHTML = text;
    };
    return { root, sync };
  }

  // a choice between ways, each with its own small scene
  function choiceControl(c) {
    const root = document.createElement('div');
    root.className = 'adjust-choice';
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', c.label);
    c.options.forEach((option) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.value = option.value;
      button.innerHTML = option.art + `<span>${option.label}</span>`;
      button.addEventListener('click', () => {
        c.set(option.value);
        refreshPreview();
      });
      root.append(button);
    });
    const sync = () => {
      root.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.value === String(c.get()))));
    };
    return { root, sync };
  }

  function onAdjustClick(event) {
    const button = event.target.closest('[data-adjust]');
    if (!button) return;
    if (button.dataset.adjust === 'keep') keepPreview();
    else cancelPreview();
  }

  // copies of some emoji (in their stacking order), each changed by fn;
  // groups are copied as new groups, so a copy keeps its composition
  function copyObjects(sources, fn) {
    const groupIds = new Map();
    return sources.map((o) => {
      const copy = { ...o, id: createId('obj'), order: 0, ...fn(o) };
      ['flipX', 'flipY'].forEach((key) => { if (!copy[key]) delete copy[key]; });
      if (o.groupId) copy.groupId = copyGroupId(o, groupIds);
      return copy;
    });
  }

  // the box around some emoji, as they look (rotation included)
  function boundsOf(objects) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    objects.forEach((o) => objectCorners(o).forEach((p) => {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }));
    return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
  }

  const topIndexOf = (objects) => Math.max(...objects.map((o) => findObjectIndex(o.id)));
  const rotatePoint = (x, y, cx, cy, a) => {
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    return { x: cx + (x - cx) * cos - (y - cy) * sin, y: cy + (x - cx) * sin + (y - cy) * cos };
  };

  // the preview drawn over the artwork: slightly lighter, so it reads as
  // "not yet", then the tool's own marks (handles, the reflection line)
  function drawPreview(ctx, x0, y0, x1, y1) {
    if (!preview.kind) return;
    const scale = view.scale;
    ctx.save();
    ctx.globalAlpha = 0.86;
    preview.objects.forEach((object) => {
      const px = object.size * scale;
      const sx = object.x * scale + view.tx;
      const sy = object.y * scale + view.ty;
      if (sx + px < 0 || sx - px > viewportWidth || sy + px < 0 || sy - px > viewportHeight) return;
      drawEmoji(ctx, object, sx, sy, px);
    });
    ctx.restore();
    const marks = PREVIEW_TOOLS[preview.kind].marks;
    if (marks) marks(ctx, preview.state);
  }

  // a round handle: white ring, primary blue center
  function drawHandle(ctx, x, y, active) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, active ? 11 : 9, 0, Math.PI * 2);
    ctx.fillStyle = '#8BCDF2';
    ctx.shadowColor = 'rgba(6, 10, 20, 0.5)';
    ctx.shadowBlur = 6;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
    ctx.restore();
  }

  function previewHandleAt(p) {
    const tool = PREVIEW_TOOLS[preview.kind];
    return tool && tool.handleAt ? tool.handleAt(preview.state, p) : null;
  }

  function dragPreviewHandle(p) {
    const tool = PREVIEW_TOOLS[preview.kind];
    if (!tool || !tool.drag || !preview.handle) return;
    tool.drag(preview.state, preview.handle, screenToWorld(p.x, p.y));
    refreshPreview();
  }

  const nearScreen = (p, w, radius = HANDLE_HIT) => {
    const s = worldToScreen(w.x, w.y);
    return Math.hypot(p.x - s.x, p.y - s.y) <= radius;
  };


  /* drawing with emoji
     ------------------------------------------------------------------------
     with ✍︎ draw and an emoji chosen, a finger or the mouse draws on the
     canvas (over emoji too: nothing is selected or moved). a light trace
     follows the gesture; on release the emoji are spread along it by
     distance (not by how fast it was drawn), and the adjust sheet offers
     how many and whether they follow the path.

     hold still at the end of a stroke (half a second) to tidy it: if it is
     clearly a straight line, a circle or oval, or a simple shape with three
     to six corners, it becomes that shape while you hold (the trace turns
     blue). anything less clear keeps its own character. all local maths.
     ======================================================================== */

  const DRAW_EMOJI_KEY = 'moji.draw-emoji'; // the last emoji drawn with (localstorage)
  const HOLD_TO_REFINE_MS = 500;
  let stroke = null;

  function readDrawEmoji() {
    try { return localStorage.getItem(DRAW_EMOJI_KEY) || null; } catch (e) { return null; }
  }

  function writeDrawEmoji(emoji) {
    try { localStorage.setItem(DRAW_EMOJI_KEY, emoji); } catch (e) { /* not kept */ }
  }

  function beginStroke(p) {
    const w = screenToWorld(p.x, p.y);
    stroke = { points: [w], last: { x: p.x, y: p.y }, length: 0, refined: null, anchor: { x: p.x, y: p.y }, timer: null, flashAt: 0 };
    armHold();
    requestRender();
  }

  function armHold() {
    clearTimeout(stroke.timer);
    stroke.timer = setTimeout(refineStroke, HOLD_TO_REFINE_MS);
  }

  function extendStroke(p) {
    if (!stroke) return;
    const d = Math.hypot(p.x - stroke.last.x, p.y - stroke.last.y);
    if (d < 1.5) return;
    // moving on after a refinement: back to freehand, the stroke continues
    if (Math.hypot(p.x - stroke.anchor.x, p.y - stroke.anchor.y) > 10) {
      stroke.anchor = { x: p.x, y: p.y };
      if (stroke.refined && Math.hypot(p.x - stroke.refinedAt.x, p.y - stroke.refinedAt.y) > 16) stroke.refined = null;
      armHold();
    }
    stroke.points.push(screenToWorld(p.x, p.y));
    stroke.length += d;
    stroke.last = { x: p.x, y: p.y };
    requestRender();
  }

  function refineStroke() {
    if (!stroke || stroke.refined || stroke.length < 40) return;
    const shape = recognizeShape(stroke.points);
    if (!shape) return;
    stroke.refined = shape;
    stroke.refinedAt = { ...stroke.last };
    stroke.flashAt = performance.now();
    const fade = () => {
      requestRender();
      if (stroke && performance.now() - stroke.flashAt < 600) requestAnimationFrame(fade);
    };
    requestAnimationFrame(fade);
  }

  function discardStroke() {
    if (!stroke) return;
    clearTimeout(stroke.timer);
    stroke = null;
    requestRender();
  }

  function endStroke(keep) {
    if (!stroke) return;
    const done = stroke;
    discardStroke();
    if (!keep) return;
    if (done.length < 16) {
      showCaption(usingMouse() ? 'drag to draw' : 'draw with your finger', dom.placerEmoji);
      return;
    }
    openDrawing(done);
  }

  // the trace: a soft light line (blue once tidied), interface only
  function drawStrokeTrace(ctx) {
    if (!stroke) return;
    const shape = stroke.refined;
    const points = shape ? shape.points : stroke.points;
    if (points.length < 2) return;
    ctx.save();
    ctx.beginPath();
    points.forEach((w, i) => {
      const s = worldToScreen(w.x, w.y);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
    if (shape && shape.closed) ctx.closePath();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 6;
    ctx.strokeStyle = 'rgba(6, 10, 20, 0.35)';
    ctx.stroke();
    const flash = shape ? Math.max(0, 1 - (performance.now() - stroke.flashAt) / 600) : 0;
    ctx.lineWidth = 3 + flash * 3;
    ctx.strokeStyle = shape ? '#8BCDF2' : 'rgba(223, 231, 244, 0.92)';
    if (flash) {
      ctx.shadowColor = 'rgba(139, 205, 242, 0.9)';
      ctx.shadowBlur = 14 * flash;
    }
    ctx.stroke();
    ctx.restore();
  }

  const SHAPE_WORDS = {
    line: 'a straight line', circle: 'a circle', ellipse: 'an oval', triangle: 'a triangle',
    rectangle: 'a rectangle', square: 'a square', polygon: 'a shape with straight sides', star: 'a star',
  };

  // path helpers (artwork coordinates)
  function pathLength(points, closed) {
    let length = 0;
    for (let i = 1; i < points.length; i += 1) length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    if (closed && points.length > 1) length += Math.hypot(points[0].x - points[points.length - 1].x, points[0].y - points[points.length - 1].y);
    return length;
  }

  // n points spread evenly by distance along the path, with the direction
  // there. open paths include both ends; closed ones never repeat the start
  function samplePath(points, n, closed) {
    const pts = closed ? points.concat([points[0]]) : points;
    const cumulative = [0];
    for (let i = 1; i < pts.length; i += 1) cumulative.push(cumulative[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    const total = cumulative[cumulative.length - 1];
    if (total <= 0) return [];
    const at = (t) => {
      const d = closed ? ((t % total) + total) % total : Math.min(total, Math.max(0, t));
      let i = 1;
      while (i < cumulative.length - 1 && cumulative[i] < d) i += 1;
      const span = cumulative[i] - cumulative[i - 1] || 1;
      const f = (d - cumulative[i - 1]) / span;
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f };
    };
    const step = closed ? total / n : total / Math.max(1, n - 1);
    const look = Math.max(total * 0.004, Math.min(step * 0.35, total * 0.03));
    const out = [];
    for (let k = 0; k < n; k += 1) {
      const t = k * step;
      const p = at(t);
      const a = at(t - look);
      const b = at(t + look);
      out.push({ x: p.x, y: p.y, angle: Math.atan2(b.y - a.y, b.x - a.x) });
    }
    return out;
  }

  // a closed shape with corners: emoji on every corner first, the rest
  // shared along the sides by length (so a triangle stays pointed)
  function samplePolygon(corners, n) {
    const m = corners.length;
    if (n < m) return samplePath(corners, n, true);
    const lengths = corners.map((c, i) => {
      const d = corners[(i + 1) % m];
      return Math.hypot(d.x - c.x, d.y - c.y);
    });
    const total = lengths.reduce((a, b) => a + b, 0);
    const counts = lengths.map((l) => Math.max(1, Math.round((l / total) * n)));
    let diff = n - counts.reduce((a, b) => a + b, 0);
    while (diff !== 0) {
      // give or take where it matters least
      let best = 0;
      lengths.forEach((l, i) => {
        const score = (l / counts[i]);
        const bestScore = lengths[best] / counts[best];
        if (diff > 0 ? score > bestScore : (counts[i] > 1 && score < bestScore) || counts[best] <= 1) best = i;
      });
      counts[best] += diff > 0 ? 1 : -1;
      diff += diff > 0 ? -1 : 1;
    }
    const out = [];
    corners.forEach((c, i) => {
      const d = corners[(i + 1) % m];
      const angle = Math.atan2(d.y - c.y, d.x - c.x);
      for (let j = 0; j < counts[i]; j += 1) {
        const f = j / counts[i];
        out.push({ x: c.x + (d.x - c.x) * f, y: c.y + (d.y - c.y) * f, angle });
      }
    });
    return out;
  }

  function resample(points, n, closed) {
    return samplePath(points, n, closed).map(({ x, y }) => ({ x, y }));
  }

  // a light smoothing that keeps the drawing's character: each point moves
  // a little toward its neighbours; the ends stay where they were drawn
  function smoothPath(points, closed) {
    if (points.length < 5) return points.slice();
    const out = [];
    const n = points.length;
    for (let i = 0; i < n; i += 1) {
      if (!closed && (i === 0 || i === n - 1)) {
        out.push(points[i]);
        continue;
      }
      let sx = 0;
      let sy = 0;
      let count = 0;
      for (let k = -2; k <= 2; k += 1) {
        let j = i + k;
        if (closed) j = (j + n) % n;
        else if (j < 0 || j >= n) continue;
        const weight = k === 0 ? 2 : 1;
        sx += points[j].x * weight;
        sy += points[j].y * weight;
        count += weight;
      }
      out.push({ x: sx / count, y: sy / count });
    }
    return out;
  }

  function isClosedPath(points) {
    if (points.length < 8) return false;
    const b = boundsOfPoints(points);
    const diag = Math.hypot(b.w, b.h);
    const gap = Math.hypot(points[0].x - points[points.length - 1].x, points[0].y - points[points.length - 1].y);
    const reach = Math.max(28 / view.scale, diag * 0.16);
    return diag > 0 && gap <= reach && pathLength(points, false) > reach * 4;
  }

  function boundsOfPoints(points) {
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    return { minX, minY, w: Math.max(...xs) - minX, h: Math.max(...ys) - minY };
  }

  function distanceToSegment(p, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
    return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
  }

  // ramer–douglas–peucker on an open run of points: the corners that matter
  function simplify(points, epsilon) {
    if (points.length < 3) return points.slice();
    let index = 0;
    let max = 0;
    for (let i = 1; i < points.length - 1; i += 1) {
      const d = distanceToSegment(points[i], points[0], points[points.length - 1]);
      if (d > max) {
        max = d;
        index = i;
      }
    }
    if (max <= epsilon) return [points[0], points[points.length - 1]];
    const left = simplify(points.slice(0, index + 1), epsilon);
    const right = simplify(points.slice(index), epsilon);
    return left.slice(0, -1).concat(right);
  }

  // is this clearly a line, a circle or oval, or a simple polygon? returns
  // the tidied shape, or null to keep the drawing as drawn
  function recognizeShape(raw) {
    if (raw.length < 6) return null;
    const closed = isClosedPath(raw);
    const b = boundsOfPoints(raw);
    const diag = Math.hypot(b.w, b.h);
    if (diag <= 0) return null;
    const pts = resample(raw, 96, closed);
    const start = raw[0];

    if (!closed) {
      const a = raw[0];
      const z = raw[raw.length - 1];
      const chord = Math.hypot(z.x - a.x, z.y - a.y);
      if (chord < diag * 0.6) return null;
      const deviation = Math.max(...pts.map((p) => distanceToSegment(p, a, z)));
      if (deviation <= chord * 0.06) return { type: 'line', closed: false, points: [a, z] };
      return null;
    }

    // ellipse: centre and axes from the points' spread
    let cx = 0;
    let cy = 0;
    pts.forEach((p) => { cx += p.x; cy += p.y; });
    cx /= pts.length;
    cy /= pts.length;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    pts.forEach((p) => {
      const dx = p.x - cx;
      const dy = p.y - cy;
      sxx += dx * dx;
      syy += dy * dy;
      sxy += dx * dy;
    });
    const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    let su = 0;
    let sv = 0;
    const local = pts.map((p) => {
      const dx = p.x - cx;
      const dy = p.y - cy;
      const u = dx * cos + dy * sin;
      const v = -dx * sin + dy * cos;
      su += u * u;
      sv += v * v;
      return { u, v };
    });
    let ra = Math.sqrt((2 * su) / pts.length);
    let rb = Math.sqrt((2 * sv) / pts.length);
    const ellipseError = local.reduce((sum, { u, v }) => sum + Math.abs(Math.hypot(u / ra, v / rb) - 1), 0) / local.length;
    const startAngle = Math.atan2(-(start.x - cx) * sin + (start.y - cy) * cos, (start.x - cx) * cos + (start.y - cy) * sin);
    const ellipse = () => {
      let type = 'ellipse';
      if (Math.max(ra, rb) / Math.min(ra, rb) < 1.15) {
        ra = rb = (ra + rb) / 2;
        type = 'circle';
      }
      // drawn the same way round as the stroke went
      const turn = signedArea(pts) >= 0 ? 1 : -1;
      const points = [];
      for (let k = 0; k < 120; k += 1) {
        const t = startAngle + turn * (k / 120) * Math.PI * 2;
        const u = Math.cos(t) * ra;
        const v = Math.sin(t) * rb;
        points.push({ x: cx + u * cos - v * sin, y: cy + u * sin + v * cos });
      }
      return { type, closed: true, points };
    };
    if (ellipseError < 0.05) return ellipse();

    // star-like but not certain (uneven points, a wobbly turn): kept as
    // drawn, rather than tidied into a polygon it isn't
    const star = recognizeStar(pts, start, diag);
    if (star) return star.type === 'star' ? star : null;

    // polygon: the corners that matter, starting from the far point
    let far = 0;
    pts.forEach((p, i) => { if (Math.hypot(p.x - pts[0].x, p.y - pts[0].y) > Math.hypot(pts[far].x - pts[0].x, pts[far].y - pts[0].y)) far = i; });
    const epsilon = diag * 0.06;
    const first = simplify(pts.slice(0, far + 1), epsilon);
    const second = simplify(pts.slice(far).concat([pts[0]]), epsilon);
    let corners = first.slice(0, -1).concat(second.slice(0, -1));
    corners = dropFlatCorners(corners, 160);
    if (corners.length >= 3 && corners.length <= 6) {
      const fit = Math.sqrt(pts.reduce((sum, p) => {
        let d = Infinity;
        corners.forEach((c, i) => { d = Math.min(d, distanceToSegment(p, c, corners[(i + 1) % corners.length])); });
        return sum + d * d;
      }, 0) / pts.length);
      if (fit <= diag * 0.035) {
        let type = corners.length === 3 ? 'triangle' : 'polygon';
        if (corners.length === 4) {
          const square = squareUp(corners);
          if (square) {
            corners = square.corners;
            type = square.type;
          }
        }
        // begin at the corner nearest where the stroke began
        let nearest = 0;
        corners.forEach((c, i) => { if (Math.hypot(c.x - start.x, c.y - start.y) < Math.hypot(corners[nearest].x - start.x, corners[nearest].y - start.y)) nearest = i; });
        corners = corners.slice(nearest).concat(corners.slice(0, nearest));
        return { type, closed: true, points: corners, corners };
      }
    }
    if (ellipseError < 0.08) return ellipse();
    return null;
  }

  // a star outline: points and dents taking turns round a middle (any
  // number of points from 4 to 10, one test for all of them). every outer
  // point must stand further out than the dents beside it, the points and
  // the dents must each be about as far out as each other, each corner
  // must move on round the middle by about the same angle, and the
  // drawing must follow the outline closely. a clean star keeps the
  // drawing's middle, size, turn, number of points and how deep its dents
  // are. anything less certain stays as drawn (or another shape)
  function recognizeStar(pts, start, diag) {
    let far = 0;
    pts.forEach((p, i) => { if (Math.hypot(p.x - pts[0].x, p.y - pts[0].y) > Math.hypot(pts[far].x - pts[0].x, pts[far].y - pts[0].y)) far = i; });
    const epsilon = diag * 0.035; // finer than for polygons: dents can be shallow
    const first = simplify(pts.slice(0, far + 1), epsilon);
    const second = simplify(pts.slice(far).concat([pts[0]]), epsilon);
    const corners = dropFlatCorners(first.slice(0, -1).concat(second.slice(0, -1)), 165);
    const m = corners.length;
    if (m < 8 || m > 20 || m % 2) return null;
    const n = m / 2;
    let cx = 0;
    let cy = 0;
    corners.forEach((c) => { cx += c.x; cy += c.y; });
    cx /= m;
    cy /= m;
    const r = corners.map((c) => Math.hypot(c.x - cx, c.y - cy));
    const outerFirst = r[0] > r[1];
    const outer = [];
    const inner = [];
    for (let i = 0; i < m; i += 1) {
      const isOuter = (i % 2 === 0) === outerFirst;
      const a = r[(i - 1 + m) % m];
      const b = r[(i + 1) % m];
      if (isOuter ? !(r[i] > a && r[i] > b) : !(r[i] < a && r[i] < b)) return null;
      (isOuter ? outer : inner).push(i);
    }
    const unsure = { type: 'unsure' }; // points and dents take turns: star-like
    const mean = (list) => list.reduce((sum, i) => sum + r[i], 0) / list.length;
    const spread = (list, mu) => Math.sqrt(list.reduce((sum, i) => sum + (r[i] - mu) ** 2, 0) / list.length) / mu;
    const R = mean(outer);
    const ri = mean(inner);
    const ratio = ri / R;
    if (ratio > 0.78 || ratio < 0.12) return unsure;
    if (spread(outer, R) > 0.16 || spread(inner, ri) > 0.24) return unsure;
    // the same way round all the time, about half a point's angle per corner
    const angles = corners.map((c) => Math.atan2(c.y - cy, c.x - cx));
    const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
    const steps = angles.map((a, i) => wrap(angles[(i + 1) % m] - a));
    const dir = steps.reduce((sum, d) => sum + d, 0) >= 0 ? 1 : -1;
    const step = Math.PI / n;
    if (steps.some((d) => d * dir < step * 0.45 || d * dir > step * 1.6)) return unsure;
    // the drawing must hug the outline
    const fit = Math.sqrt(pts.reduce((sum, p) => {
      let d = Infinity;
      corners.forEach((c, i) => { d = Math.min(d, distanceToSegment(p, c, corners[(i + 1) % m])); });
      return sum + d * d;
    }, 0) / pts.length);
    if (fit > diag * 0.04) return unsure;
    // the turn: the outer points' angles, averaged in their n-fold symmetry
    let sx = 0;
    let sy = 0;
    outer.forEach((i) => { sx += Math.cos(n * angles[i]); sy += Math.sin(n * angles[i]); });
    const phase = Math.atan2(sy, sx) / n;
    let clean = [];
    for (let j = 0; j < m; j += 1) {
      const a = phase + dir * j * step;
      const rad = j % 2 === 0 ? R : ri;
      clean.push({ x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad });
    }
    // begin at the corner nearest where the stroke began
    let nearest = 0;
    clean.forEach((c, i) => { if (Math.hypot(c.x - start.x, c.y - start.y) < Math.hypot(clean[nearest].x - start.x, clean[nearest].y - start.y)) nearest = i; });
    clean = clean.slice(nearest).concat(clean.slice(0, nearest));
    return { type: 'star', closed: true, points: clean, corners: clean, tips: n };
  }

  function signedArea(points) {
    let area = 0;
    points.forEach((p, i) => {
      const q = points[(i + 1) % points.length];
      area += p.x * q.y - q.x * p.y;
    });
    return area / 2;
  }

  // corners where the outline hardly turns are not corners
  function dropFlatCorners(corners, maxAngle) {
    let list = corners.slice();
    let changed = true;
    while (changed && list.length > 3) {
      changed = false;
      for (let i = 0; i < list.length; i += 1) {
        const a = list[(i - 1 + list.length) % list.length];
        const b = list[i];
        const c = list[(i + 1) % list.length];
        const v1 = Math.atan2(a.y - b.y, a.x - b.x);
        const v2 = Math.atan2(c.y - b.y, c.x - b.x);
        let angle = Math.abs(v1 - v2) * 180 / Math.PI;
        if (angle > 180) angle = 360 - angle;
        if (angle > maxAngle) {
          list.splice(i, 1);
          changed = true;
          break;
        }
      }
    }
    return list;
  }

  // four corners that are all nearly square: a true rectangle (or square)
  function squareUp(corners) {
    const angles = corners.map((b, i) => {
      const a = corners[(i + 3) % 4];
      const c = corners[(i + 1) % 4];
      let angle = Math.abs(Math.atan2(a.y - b.y, a.x - b.x) - Math.atan2(c.y - b.y, c.x - b.x)) * 180 / Math.PI;
      if (angle > 180) angle = 360 - angle;
      return angle;
    });
    if (angles.some((a) => Math.abs(a - 90) > 16)) return null;
    // the rectangle's direction: the average of its sides' directions
    let sx = 0;
    let sy = 0;
    corners.forEach((c, i) => {
      const d = corners[(i + 1) % 4];
      const a = Math.atan2(d.y - c.y, d.x - c.x) * 4; // sides 90° apart agree ×4
      const len = Math.hypot(d.x - c.x, d.y - c.y);
      sx += Math.cos(a) * len;
      sy += Math.sin(a) * len;
    });
    let theta = Math.atan2(sy, sx) / 4;
    // nearly level: level
    const snap = Math.round(theta / (Math.PI / 2)) * (Math.PI / 2);
    if (Math.abs(theta - snap) < (6 * Math.PI) / 180) theta = snap;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const local = corners.map((p) => ({ u: p.x * cos + p.y * sin, v: -p.x * sin + p.y * cos }));
    const u0 = Math.min(...local.map((p) => p.u));
    const u1 = Math.max(...local.map((p) => p.u));
    const v0 = Math.min(...local.map((p) => p.v));
    const v1 = Math.max(...local.map((p) => p.v));
    const back = (u, v) => ({ x: u * cos - v * sin, y: u * sin + v * cos });
    let w = u1 - u0;
    let h = v1 - v0;
    let type = 'rectangle';
    let um = (u0 + u1) / 2;
    let vm = (v0 + v1) / 2;
    if (Math.max(w, h) / Math.min(w, h) < 1.12) {
      w = h = (w + h) / 2;
      type = 'square';
    }
    const order = signedArea(corners) >= 0
      ? [[-1, -1], [1, -1], [1, 1], [-1, 1]]
      : [[-1, -1], [-1, 1], [1, 1], [1, -1]];
    return { type, corners: order.map(([a, c]) => back(um + (a * w) / 2, vm + (c * h) / 2)) };
  }

  function openDrawing(done) {
    const emoji = placing.emoji;
    if (!emoji) return;
    const shape = done.refined;
    let points;
    let closed;
    if (shape) {
      points = shape.points;
      closed = shape.closed;
    } else {
      closed = isClosedPath(done.points);
      points = smoothPath(done.points, closed);
    }
    const size = Math.min(600, Math.max(16, 34 / view.scale));
    const length = pathLength(points, closed);
    const spacing = size * 1.05;
    const fits = Math.max(2, Math.round(length / spacing) + (closed ? 0 : 1));
    const most = Math.max(4, Math.min(DRAW_SLIDER_TOP, Math.ceil(length / (size * 0.3)) + 1));
    openPreview('draw', {
      emoji,
      points,
      closed,
      shape: shape ? shape.type : null,
      corners: shape && shape.corners ? shape.corners : null,
      size,
      count: Math.min(most, fits),
      most,
      follow: false,
      groupId: createId('group'),
    });
  }

  /* repeat
     ------------------------------------------------------------------------
     copies of the selection (one emoji, a group, or several) in a line, a
     grid or around a point. the original stays where it is and counts as
     the first; the copies keep its emoji, size, rotation, mirroring and
     inner stacking. a blue handle on the canvas stretches and turns the
     arrangement directly; the sheet has the same settings as controls.
     ======================================================================== */

  function startRepeat(kind) {
    const sources = selectedObjects();
    if (!sources.length) return;
    const box = boundsOf(sources);
    const unit = Math.max(box.w, box.h, 1);
    const state = { kind, sources, box, unit, ids: sources.map((o) => o.id) };
    if (kind === 'line') {
      // toward whichever side of the screen has more room, as many as fit
      // there (3 to 5); the handle or the sheet changes both
      const gap = unit * 1.1;
      const left = worldToScreen(box.minX, box.cy).x - 12;
      const right = viewportWidth - 12 - worldToScreen(box.maxX, box.cy).x;
      const room = Math.max(left, right) / view.scale;
      const fits = Math.floor(room / gap) + 1;
      Object.assign(state, { count: Math.min(5, Math.max(3, fits)), gap, angle: right >= left ? 0 : 180 });
    }
    else if (kind === 'grid') Object.assign(state, { cols: 3, rows: 3, gapX: box.w * 1.15 || unit, gapY: box.h * 1.15 || unit });
    else Object.assign(state, { count: 8, radius: unit * 1.9, phi: 90, turn: true });
    openPreview('repeat', state);
  }

  // where each copy goes: a list of moves of the whole selection
  function repeatPlacements(st) {
    const moves = [];
    if (st.kind === 'line') {
      const a = (st.angle * Math.PI) / 180;
      for (let k = 1; k < st.count; k += 1) moves.push({ dx: Math.cos(a) * st.gap * k, dy: Math.sin(a) * st.gap * k, turn: 0 });
    } else if (st.kind === 'grid') {
      for (let r = 0; r < st.rows; r += 1) {
        for (let c = 0; c < st.cols; c += 1) if (r || c) moves.push({ dx: c * st.gapX, dy: r * st.gapY, turn: 0 });
      }
    } else {
      const center = repeatCenter(st);
      for (let k = 1; k < st.count; k += 1) moves.push({ around: center, turn: (k / st.count) * Math.PI * 2 });
    }
    return moves;
  }

  function repeatCenter(st) {
    const a = (st.phi * Math.PI) / 180;
    return { x: st.box.cx + Math.cos(a) * st.radius, y: st.box.cy + Math.sin(a) * st.radius };
  }

  // how many places (the original's included) fit in MAX_MADE emoji: an
  // array of a group counts every emoji in every copy
  const repeatRoom = (st) => Math.max(2, Math.floor(MAX_MADE / st.sources.length) + 1);

  // a quantity in the adjust sheet (0.1.0): one value shared by the slider,
  // − and + and the number itself (tap it to type). base is the slider's
  // convenient top to begin with; past it the slider widens to reach the
  // value. most() is the real limit, from MAX_MADE: +, typing and the
  // canvas handle all stop there, and saying so
  function quantity(id, label, min, base, most, get, set) {
    return {
      type: 'range', id, label, count: true, adaptive: true,
      min, max: () => Math.min(most(), Math.max(base, get())),
      limit: { min, max: most },
      get, set: (v) => set(Math.round(v)),
      atLimit: () => `${MAX_MADE} emoji at most`,
      atLeast: (m) => `at least ${m}`,
    };
  }

  function limitRepeat(st) {
    const room = repeatRoom(st);
    if (st.kind === 'grid') {
      while (st.cols * st.rows > room && (st.cols > 1 || st.rows > 1)) {
        if (st.cols >= st.rows) st.cols -= 1;
        else st.rows -= 1;
      }
    } else {
      st.count = Math.min(st.count, Math.max(st.kind === 'around' ? 3 : 2, room));
    }
  }

  function repeatCopies(st) {
    limitRepeat(st);
    const copies = [];
    repeatPlacements(st).forEach((m) => {
      let fn;
      if (m.around) {
        if (st.turn) {
          // each emoji travels round the point and turns with it
          fn = (o) => {
            const p = rotatePoint(o.x, o.y, m.around.x, m.around.y, m.turn);
            return { x: p.x, y: p.y, rotation: o.rotation + m.turn };
          };
        } else {
          // the whole piece travels round, still facing the same way
          const c = rotatePoint(st.box.cx, st.box.cy, m.around.x, m.around.y, m.turn);
          fn = (o) => ({ x: o.x + c.x - st.box.cx, y: o.y + c.y - st.box.cy });
        }
      } else {
        fn = (o) => ({ x: o.x + m.dx, y: o.y + m.dy });
      }
      copies.push(...copyObjects(st.sources, fn));
    });
    return copies;
  }

  // the handle: the last copy (line), the far corner copy (grid), or the
  // centre (around a point)
  function repeatHandle(st) {
    if (st.kind === 'line') {
      const a = (st.angle * Math.PI) / 180;
      return { x: st.box.cx + Math.cos(a) * st.gap * (st.count - 1), y: st.box.cy + Math.sin(a) * st.gap * (st.count - 1) };
    }
    if (st.kind === 'grid') return { x: st.box.cx + st.gapX * Math.max(1, st.cols - 1), y: st.box.cy + st.gapY * Math.max(1, st.rows - 1) };
    return repeatCenter(st);
  }

  const REPEAT_TITLES = { line: 'array in a line', grid: 'array in a grid', around: 'array around a point' };
  const REPEAT_HINTS = {
    line: 'drag the blue dot to stretch and turn the line',
    grid: 'drag the blue dot to spread the grid',
    around: 'drag the blue dot to move the middle',
  };
  const arrowValue = (deg) => `<span style="display:inline-block;transform:rotate(${deg}deg)">→</span>`;


  /* make a reflection
     ------------------------------------------------------------------------
     a mirrored copy of the selection on the other side of a dotted line,
     side by side or above and below. the line can be dragged (or moved
     with the sheet's control); the copy follows live. the original never
     changes. groups are reflected as a whole arrangement.
     ======================================================================== */

  function startReflection(axis) {
    const sources = selectedObjects();
    if (!sources.length) return;
    const box = boundsOf(sources);
    const span = axis === 'x' ? box.w : box.h;
    // 0.1.0: the line starts on the selection's outer edge (its right edge,
    // or its bottom edge; turned emoji, groups and several selected are
    // measured as they look), so the mirrored copy starts right beside it
    const line = axis === 'x' ? box.maxX : box.maxY;
    openPreview('reflect', { axis, sources, box, span: Math.max(span, 1), line, snap: null });
  }

  // the slider's usual ends, in twentieths of the width. since 0.1.0 they
  // are only where it starts: the line itself goes anywhere, and the
  // slider's range grows to take in the visible workspace and wherever the
  // line has gone (see adaptiveBounds)
  const REFLECT_MIN = -60;
  const REFLECT_MAX = 80;

  // the workspace on screen, in artwork coordinates
  function visibleWorld() {
    const a = screenToWorld(0, 0);
    const b = screenToWorld(viewportWidth, viewportHeight);
    return { minX: a.x, minY: a.y, maxX: b.x, maxY: b.y, w: b.x - a.x, h: b.y - a.y };
  }

  // an adaptive slider's range: its usual ends, widened to reach what is
  // on screen (zoomed out, it reaches further; zoomed in, it is finer) and
  // to keep some room on either side of the current value, so it never
  // sits pinned at an end
  function adaptiveBounds(base, value, reach, margin) {
    return {
      min: Math.min(base.min, reach.min, value - margin),
      max: Math.max(base.max, reach.max, value + margin),
    };
  }

  function reflectionStart(st) {
    return st.axis === 'x' ? st.box.minX : st.box.minY;
  }

  function reflectionCopies(st) {
    const changes = H.mirrorChanges(st.sources, st.axis, st.line, st.line);
    const byId = new Map(changes.map((c) => [c.id, c.to]));
    return copyObjects(st.sources, (o) => {
      const to = byId.get(o.id);
      return { x: to.x, y: to.y, rotation: to.rotation, flipX: to.flipX, flipY: to.flipY };
    });
  }

  // snap on: the mirror line catches at a quarter, the middle and three
  // quarters of the artwork canvas (across for a side-by-side mirror, down
  // for above-and-below), measured in canvas coordinates, with the same
  // on-screen catch and release distances as moving. the world's origin is
  // the canvas centre, so the places are −¼, 0 and +¼ of its size
  const MIRROR_STOPS = [-0.25, 0, 0.25];
  function mirrorSnap(st, raw) {
    const size = st.axis === 'x' ? doc.canvas.width : doc.canvas.height;
    if (st.snap !== null && st.snap !== undefined && Math.abs(raw - st.snap) * view.scale <= SNAP_RELEASE) return st.snap;
    let best = null;
    MIRROR_STOPS.forEach((f) => {
      const at = f * size;
      const d = Math.abs(raw - at) * view.scale;
      if (d <= SNAP_CATCH && (best === null || d < Math.abs(raw - best) * view.scale)) best = at;
    });
    return best;
  }

  function drawReflectionLine(ctx, st) {
    const s = worldToScreen(st.line, st.line);
    // caught while being dragged: solid, with a glow and where it is
    const caught = st.snap !== null && st.snap !== undefined && Boolean(preview.handle);
    ctx.save();
    if (caught) {
      ctx.shadowColor = 'rgba(139, 205, 242, 0.8)';
      ctx.shadowBlur = 10;
    } else ctx.setLineDash([7, 7]);
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    if (st.axis === 'x') {
      ctx.moveTo(s.x, 0);
      ctx.lineTo(s.x, viewportHeight);
    } else {
      ctx.moveTo(0, s.y);
      ctx.lineTo(viewportWidth, s.y);
    }
    ctx.strokeStyle = 'rgba(6, 10, 20, 0.45)';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = '#8BCDF2';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
    // a grip level with the selection, to show it can be moved
    const c = worldToScreen(st.box.cx, st.box.cy);
    if (st.axis === 'x') drawGrip(ctx, s.x, c.y, true);
    else drawGrip(ctx, c.x, s.y, false);
    if (caught) {
      const size = st.axis === 'x' ? doc.canvas.width : doc.canvas.height;
      const share = Math.round((st.snap / size + 0.5) * 100) + '%';
      if (st.axis === 'x') drawSnapTag(ctx, share, s.x, c.y - 36);
      else drawSnapTag(ctx, share, c.x + 44, s.y);
    }
  }

  // a small blue pill with a word in it, like the angle badge
  function drawSnapTag(ctx, text, x, y) {
    ctx.save();
    ctx.font = `700 12px ${getComputedStyle(document.body).fontFamily}`;
    const w = ctx.measureText(text).width + 16;
    const h = 22;
    ctx.fillStyle = '#8BCDF2';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
    else ctx.rect(x - w / 2, y - h / 2, w, h);
    ctx.fill();
    ctx.fillStyle = '#0B1A33';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
  }

  function drawGrip(ctx, x, y, vertical) {
    const w = vertical ? 14 : 34;
    const h = vertical ? 34 : 14;
    ctx.save();
    ctx.beginPath();
    roundedRect(ctx, x - w / 2, y - h / 2, w, h, 7);
    ctx.fillStyle = '#8BCDF2';
    ctx.shadowColor = 'rgba(6, 10, 20, 0.5)';
    ctx.shadowBlur = 6;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
    ctx.restore();
  }


  /* line up and space evenly
     ------------------------------------------------------------------------
     for two or more independently movable things (an emoji, or a whole
     group) in the selection. line up moves each so its edge or middle
     matches the others' (within the selection's own box: nothing jumps to
     the canvas edge). space evenly keeps the first and last where they are
     and makes the gaps between the visible shapes equal, in their current
     order. sizes, turns and groups never change. one step each.
     ======================================================================== */

  function selectionUnits() {
    const units = new Map();
    selectedObjects().forEach((o) => {
      const key = unitKey(o);
      if (!units.has(key)) units.set(key, []);
      units.get(key).push(o);
    });
    return [...units.values()].map((members) => ({ members, box: boundsOf(members) }));
  }

  function commitUnitMoves(units, moves, label) {
    const changes = [];
    units.forEach((unit, i) => {
      const { dx, dy } = moves[i];
      if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return;
      unit.members.forEach((o) => changes.push({
        id: o.id,
        from: { x: o.x, y: o.y, size: o.size, rotation: o.rotation },
        to: { x: o.x + dx, y: o.y + dy, size: o.size, rotation: o.rotation },
      }));
    });
    if (!changes.length) {
      showCaption(label === 'space evenly' ? 'already evenly spaced' : 'already lined up', dom.objectMenu);
      return;
    }
    commit({ type: 'transform-objects', label, changes });
  }

  function lineUpSelection(where) {
    const units = selectionUnits();
    if (units.length < 2) return;
    const all = boundsOf(selectedObjects());
    const moves = units.map(({ box }) => {
      switch (where) {
        case 'left': return { dx: all.minX - box.minX, dy: 0 };
        case 'center': return { dx: all.cx - box.cx, dy: 0 };
        case 'right': return { dx: all.maxX - box.maxX, dy: 0 };
        case 'top': return { dx: 0, dy: all.minY - box.minY };
        case 'middle': return { dx: 0, dy: all.cy - box.cy };
        default: return { dx: 0, dy: all.maxY - box.maxY };
      }
    });
    commitUnitMoves(units, moves, 'line up');
  }

  function spaceSelectionEvenly(axis) {
    const units = selectionUnits();
    if (units.length < 3) return;
    const lo = axis === 'x' ? 'minX' : 'minY';
    const size = axis === 'x' ? 'w' : 'h';
    const middle = axis === 'x' ? 'cx' : 'cy';
    const order = units.map((u, i) => i).sort((a, b) => units[a].box[middle] - units[b].box[middle]);
    const first = units[order[0]].box;
    const last = units[order[order.length - 1]].box;
    const span = last[lo] + last[size] - first[lo];
    const filled = order.reduce((sum, i) => sum + units[i].box[size], 0);
    const gap = (span - filled) / (order.length - 1);
    const moves = units.map(() => ({ dx: 0, dy: 0 }));
    let cursor = first[lo];
    order.forEach((i) => {
      const shift = cursor - units[i].box[lo];
      moves[i] = axis === 'x' ? { dx: shift, dy: 0 } : { dx: 0, dy: shift };
      cursor += units[i].box[size] + gap;
    });
    commitUnitMoves(units, moves, 'space evenly');
  }


  /* the three previewing tools, as the shared preview code uses them */
  const PREVIEW_TOOLS = {
    draw: {
      build(st) {
        const spots = st.corners ? samplePolygon(st.corners, st.count) : samplePath(st.points, st.count, st.closed);
        return spots.map((s) => ({
          id: createId('obj'),
          type: 'emoji',
          emoji: st.emoji,
          renderStyle: RENDER_STYLE_NATIVE,
          x: s.x,
          y: s.y,
          size: st.size,
          rotation: st.follow ? s.angle : 0,
          order: 0,
          createdAt: Date.now(),
          groupId: st.groupId,
        }));
      },
      insertIndex: () => doc.objects.length,
      after(st, objects) {
        noteRecent(st.emoji);
        writeDrawEmoji(st.emoji);
        placing.lastId = objects[0].id;
        // the drawing is selected, ready to move, resize or turn (selecting
        // ends drawing; ✍︎ draws again with the same emoji)
        setSelection(objects.map((o) => o.id));
      },
      title: (st) => (st.shape ? `your drawing, as ${SHAPE_WORDS[st.shape]}` : 'your drawing'),
      hint: () => '',
      art: (st) => artScene([[st.emoji, 10, 26, 12], [st.emoji, 22, 17, 12], [st.emoji, 34, 14, 12], [st.emoji, 46, 20, 12]]),
      controls: (st) => [
        quantity('count', 'how many?', 2, st.most, () => MAX_MADE, () => st.count, (v) => { st.count = v; }),
        {
          type: 'choice',
          id: 'follow',
          label: 'which way they face',
          get: () => st.follow,
          set: (v) => { st.follow = v === 'true' || v === true; },
          options: [
            { value: 'false', label: 'upright', art: artScene([['🐟', 10, 28, 13], ['🐟', 24, 16, 13], ['🐟', 40, 12, 13]]) },
            { value: 'true', label: 'follow the path', art: artScene([['🐟', 10, 28, 13, { r: -50 }], ['🐟', 24, 16, 13, { r: -30 }], ['🐟', 40, 12, 13, { r: 0 }]]) },
          ],
        },
      ],
    },

    repeat: {
      build: repeatCopies,
      insertIndex: (st) => topIndexOf(st.sources) + 1,
      after(st, objects) {
        setSelection(st.ids.concat(objects.map((o) => o.id)).filter((id) => findObjectIndex(id) !== -1));
      },
      title: (st) => REPEAT_TITLES[st.kind],
      hint: (st) => REPEAT_HINTS[st.kind],
      art: (st) => bubbleArt('repeat-' + st.kind),
      handleAt: (st, p) => (nearScreen(p, repeatHandle(st)) ? 'main' : null),
      drag(st, handle, w) {
        if (st.kind === 'line') {
          const dx = w.x - st.box.cx;
          const dy = w.y - st.box.cy;
          st.gap = Math.max(st.unit * 0.2, Math.hypot(dx, dy) / Math.max(1, st.count - 1));
          st.angle = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
        } else if (st.kind === 'grid') {
          if (st.cols > 1) st.gapX = (w.x - st.box.cx) / (st.cols - 1);
          if (st.rows > 1) st.gapY = (w.y - st.box.cy) / (st.rows - 1);
        } else {
          const dx = w.x - st.box.cx;
          const dy = w.y - st.box.cy;
          st.radius = Math.max(st.unit * 0.3, Math.hypot(dx, dy));
          st.phi = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
        }
      },
      marks(ctx, st) {
        const h = worldToScreen(repeatHandle(st).x, repeatHandle(st).y);
        if (st.kind === 'around') {
          const c = worldToScreen(st.box.cx, st.box.cy);
          ctx.save();
          ctx.setLineDash([4, 6]);
          ctx.strokeStyle = 'rgba(139, 205, 242, 0.7)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(h.x, h.y, Math.hypot(c.x - h.x, c.y - h.y), 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
        drawHandle(ctx, h.x, h.y, Boolean(preview.handle));
      },
      controls(st) {
        // distances count tenths of the selection's size. 0.1.0: no fixed
        // largest distance; the slider reaches across the visible workspace
        // (further when zoomed out, finer when zoomed in) and past wherever
        // the blue dot has taken it. the smallest stays, so copies never
        // collapse onto one spot
        const tenths = (world) => (world / st.unit) * 10;
        const distance = (id, label, min, base, key, steps) => {
          const value = () => Math.round(tenths(Math.abs(st[key])));
          const range = () => {
            const v = visibleWorld();
            const reach = tenths(Math.max(v.w, v.h) / Math.max(1, steps()));
            return adaptiveBounds({ min, max: base }, value(), { min, max: reach }, Math.max(10, value() * 0.25));
          };
          return {
            type: 'range', id, label, adaptive: true, limit: { min, max: Infinity },
            min, max: () => range().max,
            get: value,
            set: (v) => { st[key] = (v / 10) * st.unit * Math.sign(st[key] || 1); },
            format: () => '',
          };
        };
        if (st.kind === 'line') {
          return [
            quantity('count', 'how many?', 2, 30, () => repeatRoom(st), () => st.count, (v) => { st.count = v; }),
            distance('gap', 'spacing', 2, 40, 'gap', () => st.count - 1),
            { type: 'range', id: 'angle', label: 'direction', min: -180, max: 180, step: 15, get: () => Math.round(st.angle / 15) * 15, set: (v) => { st.angle = v; }, format: arrowValue },
          ];
        }
        if (st.kind === 'grid') {
          return [
            // across × down (every copy's emoji counted) stays in MAX_MADE
            quantity('cols', 'across', 1, 10, () => Math.max(1, Math.floor(repeatRoom(st) / st.rows)), () => st.cols, (v) => { st.cols = v; }),
            quantity('rows', 'down', 1, 10, () => Math.max(1, Math.floor(repeatRoom(st) / st.cols)), () => st.rows, (v) => { st.rows = v; }),
            distance('gapX', 'space across', 4, 40, 'gapX', () => st.cols - 1),
            distance('gapY', 'space down', 4, 40, 'gapY', () => st.rows - 1),
          ];
        }
        return [
          quantity('count', 'how many?', 3, 24, () => Math.max(3, repeatRoom(st)), () => st.count, (v) => { st.count = v; }),
          distance('radius', 'distance', 3, 60, 'radius', () => 1),
          { type: 'range', id: 'phi', label: 'middle', min: -180, max: 180, step: 15, get: () => Math.round(st.phi / 15) * 15, set: (v) => { st.phi = v; }, format: arrowValue },
          {
            type: 'choice', id: 'turn', label: 'which way they face',
            get: () => String(st.turn), set: (v) => { st.turn = v === 'true'; },
            options: [
              { value: 'false', label: 'all the same way', art: artScene([['🐟', 28, 8, 11], ['🐟', 44, 20, 11], ['🐟', 28, 32, 11], ['🐟', 12, 20, 11]]) },
              { value: 'true', label: 'turn around the middle', art: artScene([['🐟', 28, 8, 11], ['🐟', 44, 20, 11, { r: 90 }], ['🐟', 28, 32, 11, { r: 180 }], ['🐟', 12, 20, 11, { r: 270 }]]) },
            ],
          },
        ];
      },
    },

    reflect: {
      build: reflectionCopies,
      insertIndex: (st) => topIndexOf(st.sources) + 1,
      after(st, objects) {
        setSelection(objects.map((o) => o.id));
      },
      title: (st) => (st.axis === 'x' ? 'mirror, side by side' : 'mirror, above and below'),
      hint: () => 'drag the dotted line to move the mirrored copy',
      art: (st) => bubbleArt(st.axis === 'x' ? 'reflect-x' : 'reflect-y'),
      handleAt(st, p) {
        const s = worldToScreen(st.line, st.line);
        return Math.abs(st.axis === 'x' ? p.x - s.x : p.y - s.y) <= HANDLE_HIT ? 'line' : null;
      },
      // the line and the sheet's slider share one value (the slider counts
      // twentieths of the width, 0 at the near edge, 20 at the far edge),
      // so dragging the line always moves the slider with it and the
      // slider's − and + never make the line jump. 0.1.0: the line has no
      // ends at all (beyond the canvas, beyond the screen); the slider's
      // range adapts to the view and to where the line is
      drag(st, handle, w) {
        const raw = st.axis === 'x' ? w.x : w.y;
        st.snap = magnetOn ? mirrorSnap(st, raw) : null;
        st.line = st.snap === null ? raw : st.snap;
      },
      marks: drawReflectionLine,
      controls(st) {
        const lo = reflectionStart(st);
        const units = (world) => ((world - lo) / st.span) * 20;
        const range = () => {
          const v = visibleWorld();
          const [from, size] = st.axis === 'x' ? [v.minX, v.w] : [v.minY, v.h];
          // the screen, and half a screen more on either side
          const reach = { min: units(from - size / 2), max: units(from + size * 1.5) };
          return adaptiveBounds({ min: REFLECT_MIN, max: REFLECT_MAX }, units(st.line), reach, 20);
        };
        return [{
          type: 'range', id: 'line', label: 'line', adaptive: true,
          min: () => range().min, max: () => range().max,
          get: () => Math.round(units(st.line)),
          set: (v) => { st.line = lo + (v / 20) * st.span; st.snap = null; },
          format: () => '',
        }];
      },
    },
  };


  /* 7d. layers panel
     ------------------------------------------------------------------------
     🥞 opens a floating list of every emoji and group in stacking order,
     frontmost first. it stays open beside the canvas until closed, follows
     the canvas selection both ways, and shows the previewed moment (read
     only) while the timeline is open.

     groups are folders: collapsed, the row selects and toggles the whole
     group; expanded, each member is its own row that can be selected,
     hidden or locked without ungrouping. expanding is an interface
     preference only, never a history step.

     drag a row's grip to restack it, or to move an emoji into, out of, or
     between groups. the canvas follows live; the whole drag is one 'arrange'
     step when it ends, and nothing at all if it is cancelled.
     ======================================================================== */

  const layers = {
    open: false,
    expanded: new Set(),   // group ids shown open
    drag: null,
    shownObjects: null,    // what the list was last built from
    shownKey: '',
    multi: false,          // selecting several layers (check circles)
  };
  const LAYER_EDGE_SCROLL = 36;  // px from the list's edge where dragging scrolls
  const LAYER_SCROLL_SPEED = 9;  // px per frame at the very edge

  const emojiNames = new Map();
  function emojiName(emoji) {
    if (emojiNames.size === 0) {
      EMOJI_CATEGORIES.forEach((category) => category.items.forEach(([e, name]) => {
        emojiNames.set(e, name);
        emojiNames.set(e.replace(/\uFE0F/g, ''), name);
      }));
    }
    return emojiNames.get(emoji) || emojiNames.get(emoji.replace(/\uFE0F/g, '')) || 'emoji';
  }

  const ICONS = {
    eye: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/></svg>',
    eyeOff: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><line x1="4" y1="20" x2="20" y2="4"/></svg>',
    lock: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="5.5" y="10.5" width="13" height="9.5" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/></svg>',
    unlock: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="5.5" y="10.5" width="13" height="9.5" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 6.8-1.2"/></svg>',
    grip: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><line x1="6" y1="8" x2="18" y2="8"/><line x1="6" y1="12" x2="18" y2="12"/><line x1="6" y1="16" x2="18" y2="16"/></svg>',
    chevron: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><polyline points="10 7 15 12 10 17"/></svg>',
  };

  // the list's structure, frontmost first: emoji and groups (with members,
  // frontmost first). a group sits where its topmost member is.
  function layerEntries(objects) {
    const entries = [];
    const seen = new Set();
    for (let i = objects.length - 1; i >= 0; i -= 1) {
      const o = objects[i];
      if (!o.groupId) {
        entries.push({ type: 'object', id: o.id, object: o });
      } else if (!seen.has(o.groupId)) {
        seen.add(o.groupId);
        const members = [];
        for (let j = i; j >= 0; j -= 1) if (objects[j].groupId === o.groupId) members.push(objects[j]);
        entries.push({ type: 'group', id: o.groupId, members });
      }
    }
    return entries;
  }

  function layersReadOnly() {
    return timeline.open;
  }

  function toggleLayersPanel() {
    if (layers.open) closeLayersPanel();
    else openLayersPanel();
  }

  function openLayersPanel() {
    layers.open = true;
    dom.layersTool.setAttribute('aria-pressed', 'true');
    layers.shownKey = '';
    renderLayers();
    showAnimated(dom.layers);
    positionLayersPanel();
  }

  function closeLayersPanel() {
    if (!layers.open) return false;
    cancelLayerDrag();
    layerSwipe.track = null;
    closeLayerSwipe();
    setLayersMulti(false);
    layers.open = false;
    dom.layersTool.setAttribute('aria-pressed', 'false');
    hideAnimated(dom.layers);
    return true;
  }

  // under the tools, above the timeline
  function positionLayersPanel() {
    if (!layers.open) return;
    const margin = 8;
    let top = dom.toolsBar.getBoundingClientRect().bottom;
    top += margin;
    const bottom = dom.timelineBar.getBoundingClientRect().top - margin;
    let height = Math.max(120, bottom - top);
    if (isPhoneLayout()) height = Math.min(height, Math.round(viewportHeight * 0.42));
    const style = dom.layers.style;
    const nextTop = Math.round(top) + 'px';
    const nextMax = Math.round(height) + 'px';
    if (style.top !== nextTop) style.top = nextTop;
    if (style.maxHeight !== nextMax) style.maxHeight = nextMax;
  }

  // rebuilds the list when the artwork, selection or folders change (never
  // during a layer drag, whose list stays still under the finger)
  function renderLayers() {
    if (!layers.open || layers.drag) return;
    const shown = scene();
    const readOnly = layersReadOnly();
    const key = [readOnly, layers.multi, [...selection.ids].join(','), [...layers.expanded].join(',')].join('|');
    if (shown.objects === layers.shownObjects && key === layers.shownKey) return;
    layers.shownObjects = shown.objects;
    layers.shownKey = key;
    dom.layers.dataset.readonly = String(readOnly);
    updateLayersBatch();

    const entries = layerEntries(shown.objects);
    // forget folders that no longer exist
    const groupIds = new Set(entries.filter((e) => e.type === 'group').map((e) => e.id));
    layers.expanded.forEach((id) => { if (!groupIds.has(id)) layers.expanded.delete(id); });

    const count = shown.objects.length;
    dom.layersCount.textContent = String(count);
    layerSwipe.openRow = null; // the rows are rebuilt below
    const list = dom.layersList;
    const scrollTop = dom.layersScroll.scrollTop;
    list.textContent = '';
    if (count === 0) {
      const empty = document.createElement('li');
      empty.className = 'layers__empty';
      empty.textContent = 'nothing placed yet';
      list.appendChild(empty);
      return;
    }
    const selected = readOnly ? new Set() : selection.ids;
    entries.forEach((entry) => {
      if (entry.type === 'object') {
        list.appendChild(layerRow(entry.object, 0, null, selected));
        return;
      }
      const expanded = layers.expanded.has(entry.id);
      list.appendChild(groupRow(entry, expanded, selected));
      if (expanded) entry.members.forEach((o) => list.appendChild(layerRow(o, 1, entry.id, selected)));
    });
    dom.layersScroll.scrollTop = scrollTop;
  }

  function layerRow(o, depth, groupId, selected) {
    const row = document.createElement('li');
    row.className = 'layer-row';
    row.dataset.kind = groupId ? 'child' : 'object';
    row.dataset.id = o.id;
    if (groupId) row.dataset.group = groupId;
    row.style.setProperty('--depth', depth);
    row.dataset.hidden = String(Boolean(o.hidden));
    row.setAttribute('aria-selected', String(selected.has(o.id)));
    const spacer = document.createElement('span');
    spacer.className = 'layer-row__spacer';
    const thumb = document.createElement('span');
    thumb.className = 'layer-row__thumb';
    thumb.setAttribute('aria-hidden', 'true');
    thumb.textContent = o.emoji;
    const name = document.createElement('span');
    name.className = 'layer-row__name';
    name.textContent = emojiName(o.emoji);
    row.append(layerCheck(), spacer, thumb, name, ...layerControls(Boolean(o.hidden), Boolean(o.locked), name.textContent));
    return row;
  }

  function groupRow(entry, expanded, selected) {
    const row = document.createElement('li');
    row.className = 'layer-row';
    row.dataset.kind = 'group';
    row.dataset.id = entry.id;
    row.dataset.group = entry.id;
    row.setAttribute('aria-expanded', String(expanded));
    const hidden = entry.members.every((o) => o.hidden);
    const locked = entry.members.every((o) => o.locked);
    row.dataset.hidden = String(hidden);
    const reachable = entry.members.filter(isSelectable);
    row.setAttribute('aria-selected', String(reachable.length > 0 && reachable.every((o) => selected.has(o.id))));
    const expand = document.createElement('button');
    expand.type = 'button';
    expand.className = 'layer-row__expand';
    expand.dataset.layerAction = 'expand';
    expand.setAttribute('aria-label', expanded ? 'collapse group' : 'expand group');
    expand.innerHTML = ICONS.chevron;
    const thumb = document.createElement('span');
    thumb.className = 'layer-row__thumb layer-row__thumb--group';
    thumb.setAttribute('aria-hidden', 'true');
    fillGroupThumb(thumb, entry.id, entry.members.slice().reverse()); // members are listed frontmost first
    const name = document.createElement('span');
    name.className = 'layer-row__name';
    name.textContent = `group · ${entry.members.length}`;
    row.append(layerCheck(), expand, thumb, name, ...layerControls(hidden, locked, 'group'));
    return row;
  }

  /* group thumbnails (0.1.0)
     ------------------------------------------------------------------------
     a group is shown as itself: its real arrangement, drawn small, with
     every member where it is, at its own size, turned and mirrored as it
     is, in its stacking order (hidden members left out), fitted whole and
     in proportion inside the same square with a little room around it
     (never stretched, never cropped), on a quiet background. a square of
     🔷 and a spiral of 🔷 look like a square and a spiral. one renderer
     for the layers panel and the overlap chooser; each picture is drawn
     on this device and kept until the group changes (objects are never
     changed in place, so a changed member is a different object). while
     something is being moved the lists don't redraw, so neither do they.
     interface only: never selection outlines, guides or dimming. */
  const GROUP_THUMB_SIZE = 36;   // css px: the larger of the two places it shows
  const GROUP_THUMB_PAD = 3;     // css px of room around the arrangement
  const groupThumbCache = new Map();
  const groupThumbCanvas = document.createElement('canvas');

  // members bottom to top
  function groupThumbUrl(groupId, members) {
    const cached = groupThumbCache.get(groupId);
    if (cached && cached.members.length === members.length && cached.members.every((m, i) => m === members[i])) return cached.url;
    const shown = members.filter((o) => !o.hidden);
    const drawn = shown.length ? shown : members; // all hidden: drawn faintly
    if (!drawn.length) return '';
    const ratio = Math.max(2, Math.ceil(pixelRatio));
    const size = GROUP_THUMB_SIZE * ratio;
    const room = (GROUP_THUMB_SIZE - GROUP_THUMB_PAD * 2) * ratio;
    const b = boundsOf(drawn);
    const k = room / Math.max(b.w, b.h, 1);
    const c = groupThumbCanvas;
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, size, size);
    if (!shown.length) ctx.globalAlpha = 0.35;
    drawn.forEach((o) => {
      const x = size / 2 + (o.x - b.cx) * k;
      const y = size / 2 + (o.y - b.cy) * k;
      drawEmoji(ctx, o, x, y, Math.max(1.2, o.size * k));
    });
    let url = '';
    try { url = c.toDataURL('image/png'); } catch (e) { url = ''; }
    groupThumbCache.set(groupId, { members: members.slice(), url });
    while (groupThumbCache.size > 120) groupThumbCache.delete(groupThumbCache.keys().next().value);
    return url;
  }

  function fillGroupThumb(el, groupId, members) {
    const url = groupThumbUrl(groupId, members);
    el.textContent = '';
    if (!url) return;
    const img = document.createElement('img');
    img.className = 'group-thumb';
    img.alt = '';
    img.draggable = false;
    img.src = url;
    el.appendChild(img);
  }

  // the check circle shown while selecting several layers (the row's
  // aria-selected says whether it is ticked)
  function layerCheck() {
    const check = document.createElement('span');
    check.className = 'layer-row__check';
    check.setAttribute('aria-hidden', 'true');
    return check;
  }

  // ----- selecting several layers -----
  // select (in the header) shows a check circle on every row: tapping rows
  // ticks and unticks them (they are the canvas selection, so the canvas
  // and the list always agree). the footer counts them and offers group
  // (two or more: an ordinary, editable group, one undo step) and delete
  // (one undo step). done, closing the panel or escape ends it. swiping,
  // dragging, eyes, locks and folders work as always meanwhile; hidden and
  // locked layers can't be ticked (as on the canvas)
  function setLayersMulti(on) {
    if (layers.multi === on) return;
    layers.multi = on;
    dom.layers.dataset.multi = String(on);
    dom.layersSelect.textContent = on ? 'done' : 'select';
    dom.layersSelect.setAttribute('aria-pressed', String(on));
    closeLayerSwipe();
    layers.shownKey = '';
    renderLayers();
    updateLayersBatch();
    if (on) positionLayersPanel();
  }

  function updateLayersBatch() {
    const on = layers.multi && layers.open;
    dom.layersBatch.hidden = !on;
    if (!on) return;
    const units = selectedUnitCount();
    dom.layersPicked.textContent = units === 0 ? 'tap layers to select' : `${units} selected`;
    const readOnly = layersReadOnly();
    dom.layersBatch.querySelector('[data-batch="group"]').disabled = readOnly || units < 2;
    dom.layersBatch.querySelector('[data-batch="delete"]').disabled = readOnly || units < 1;
  }

  function onLayersBatchClick(event) {
    const button = event.target.closest('[data-batch]');
    if (!button || button.disabled || layersReadOnly()) return;
    cancelPreview();
    closeObjectMenu();
    if (button.dataset.batch === 'group') groupSelection();
    else deleteSelection();
    showCaption(button.dataset.batch === 'group' ? 'grouped' : 'deleted', button);
    updateLayersBatch();
  }

  function layerControls(hidden, locked, label) {
    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'layer-row__toggle';
    eye.dataset.layerAction = 'visibility';
    eye.dataset.name = hidden ? 'show' : 'hide';
    eye.setAttribute('aria-pressed', String(hidden));
    eye.setAttribute('aria-label', `hide ${label}`);
    eye.innerHTML = hidden ? ICONS.eyeOff : ICONS.eye;
    const lock = document.createElement('button');
    lock.type = 'button';
    lock.className = 'layer-row__toggle';
    lock.dataset.layerAction = 'lock';
    lock.dataset.name = locked ? 'unlock' : 'lock';
    lock.setAttribute('aria-pressed', String(locked));
    lock.setAttribute('aria-label', `lock ${label}`);
    lock.innerHTML = locked ? ICONS.lock : ICONS.unlock;
    const grip = document.createElement('span');
    grip.className = 'layer-row__grip';
    grip.dataset.layerAction = 'drag';
    grip.setAttribute('aria-hidden', 'true');
    grip.innerHTML = ICONS.grip;
    return [eye, lock, grip];
  }

  // the objects a row stands for
  function rowObjects(row) {
    if (row.dataset.kind === 'group') return doc.objects.filter((o) => o.groupId === row.dataset.id);
    const o = doc.objects.find((x) => x.id === row.dataset.id);
    return o ? [o] : [];
  }

  function onLayersClick(event) {
    // the click that ends a swipe does nothing else
    if (layerSwipe.suppressClick) {
      layerSwipe.suppressClick = false;
      return;
    }
    const row = event.target.closest('.layer-row');
    if (!row) return;
    const control = event.target.closest('[data-layer-action]');
    const action = control ? control.dataset.layerAction : 'select';
    if (action === 'drag') return;
    if (action === 'delete') {
      deleteLayerRow(row);
      return;
    }
    // a tap on a row whose delete is showing just closes it
    if (layerSwipe.openRow) {
      const wasOpen = layerSwipe.openRow === row;
      closeLayerSwipe();
      if (wasOpen) return;
    }
    if (action === 'expand') {
      // an interface preference: no history step
      const id = row.dataset.id;
      if (layers.expanded.has(id)) layers.expanded.delete(id);
      else layers.expanded.add(id);
      renderLayers();
      return;
    }
    if (layersReadOnly()) return;
    const objects = rowObjects(row);
    if (objects.length === 0) return;

    if (action === 'visibility' || action === 'lock') {
      const key = action === 'visibility' ? 'hidden' : 'locked';
      const on = !objects.every((o) => o[key]); // a mixed group turns fully on
      const changes = objects.filter((o) => Boolean(o[key]) !== on).map((o) => {
        const from = { hidden: Boolean(o.hidden), locked: Boolean(o.locked) };
        return { id: o.id, from, to: { ...from, [key]: on } };
      });
      if (changes.length) {
        const label = key === 'hidden' ? (on ? 'hide' : 'show') : (on ? 'lock' : 'unlock');
        commit({ type: 'set-flags', label, changes });
      }
      showCaption(control.dataset.name, control);
      return;
    }

    // select: hidden and locked layers stay out of the canvas selection
    const reachable = objects.filter(isSelectable).map((o) => o.id);
    if (reachable.length === 0) {
      showCaption(objects.every((o) => o.hidden) ? 'hidden' : 'locked', row.querySelector('.layer-row__name'));
      return;
    }
    lastTap = null;
    if (layers.multi || event.shiftKey || event.metaKey || event.ctrlKey) {
      const next = new Set(selection.ids);
      const all = reachable.every((id) => next.has(id));
      reachable.forEach((id) => (all ? next.delete(id) : next.add(id)));
      setSelection(next);
    } else {
      setSelection(reachable);
    }
  }

  // ----- swiping a row to delete it -----
  // swipe a row to the left (finger, pen or mouse) and a red delete button
  // grows in from its right edge; past halfway it stays open, and tapping
  // delete removes that emoji, or that whole group, as one undo step. a
  // tap anywhere else, scrolling or closing the panel puts it away. locked
  // layers don't open (unlock them first). the keyboard way is the same as
  // on the canvas: select it, then ⌫.

  const LAYER_DELETE_WIDTH = 76;  // px, the open delete button
  const layerSwipe = { track: null, openRow: null, suppressClick: false };

  function setRowSwipe(row, offset) {
    row.style.setProperty('--swipe', `${Math.round(offset)}px`);
  }

  function closeLayerSwipe() {
    const row = layerSwipe.openRow;
    layerSwipe.openRow = null;
    if (!row) return;
    row.classList.add('is-settling');
    setRowSwipe(row, 0);
    setTimeout(() => {
      row.classList.remove('is-settling');
      row.style.removeProperty('--swipe');
      const button = row.querySelector('.layer-row__delete');
      if (button && layerSwipe.openRow !== row) button.remove();
    }, 260);
  }

  function ensureDeleteButton(row) {
    let button = row.querySelector('.layer-row__delete');
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'layer-row__delete';
      button.dataset.layerAction = 'delete';
      const name = row.querySelector('.layer-row__name');
      button.setAttribute('aria-label', `delete ${name ? name.textContent : 'layer'}`);
      button.textContent = 'delete';
      row.appendChild(button);
    }
    return button;
  }

  function onLayerSwipeDown(event) {
    if (layers.drag || layersReadOnly() || !event.isPrimary) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const row = event.target.closest('.layer-row');
    // a press outside the open row puts it away
    if (layerSwipe.openRow && row !== layerSwipe.openRow) closeLayerSwipe();
    if (!row || event.target.closest('.layer-row__grip, .layer-row__toggle, .layer-row__expand, .layer-row__delete')) return;
    layerSwipe.track = {
      row,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      base: row === layerSwipe.openRow ? -LAYER_DELETE_WIDTH : 0,
      active: false,
      offset: 0,
    };
  }

  function onLayerSwipeMove(event) {
    const t = layerSwipe.track;
    if (!t || event.pointerId !== t.pointerId) return;
    const dx = event.clientX - t.x;
    const dy = event.clientY - t.y;
    if (!t.active) {
      if (Math.abs(dy) > TAP_SLOP && Math.abs(dy) >= Math.abs(dx)) {
        layerSwipe.track = null; // scrolling the list
        return;
      }
      if (Math.abs(dx) <= TAP_SLOP) return;
      const objects = rowObjects(t.row);
      if (objects.length === 0 || objects.every((o) => o.locked)) {
        showCaption('locked · unlock it to delete', t.row.querySelector('.layer-row__name'));
        layerSwipe.track = null;
        // the click that ends this drag doesn't also select
        layerSwipe.suppressClick = true;
        setTimeout(() => { layerSwipe.suppressClick = false; }, 400);
        return;
      }
      t.active = true;
      try { t.row.setPointerCapture(event.pointerId); } catch (e) { /* synthetic */ }
      t.row.classList.remove('is-settling');
      ensureDeleteButton(t.row);
    }
    event.preventDefault();
    // a little give past the open width, none to the right
    const raw = t.base + dx;
    t.offset = raw < -LAYER_DELETE_WIDTH ? -LAYER_DELETE_WIDTH + (raw + LAYER_DELETE_WIDTH) * 0.3 : Math.min(0, raw);
    setRowSwipe(t.row, t.offset);
  }

  function onLayerSwipeUp(event) {
    const t = layerSwipe.track;
    if (!t || event.pointerId !== t.pointerId) return;
    layerSwipe.track = null;
    if (!t.active) return;
    layerSwipe.suppressClick = true;
    setTimeout(() => { layerSwipe.suppressClick = false; }, 0);
    const open = event.type !== 'pointercancel' && t.offset < -LAYER_DELETE_WIDTH / 2;
    t.row.classList.add('is-settling');
    if (open) {
      layerSwipe.openRow = t.row;
      setRowSwipe(t.row, -LAYER_DELETE_WIDTH);
      setTimeout(() => t.row.classList.remove('is-settling'), 260);
    } else {
      layerSwipe.openRow = t.row;
      closeLayerSwipe();
    }
  }

  // the emoji (or the whole group) on that row, as one 'delete' step;
  // locked members of a group stay
  function deleteLayerRow(row) {
    layerSwipe.openRow = null;
    if (layersReadOnly()) return;
    const objects = rowObjects(row).filter((o) => !o.locked);
    if (objects.length === 0) return;
    cancelPreview();
    closeObjectMenu();
    const ids = new Set(objects.map((o) => o.id));
    const indices = objects.map((o) => findObjectIndex(o.id));
    commit({ type: 'delete-objects', label: 'delete', objects, indices });
    if ([...selection.ids].some((id) => ids.has(id))) setSelection([...selection.ids].filter((id) => !ids.has(id)));
  }

  // ----- dragging rows -----

  function onLayerGripDown(event) {
    const grip = event.target.closest('.layer-row__grip');
    if (!grip || layers.drag || layersReadOnly()) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    const row = grip.closest('.layer-row');
    try { grip.setPointerCapture(event.pointerId); } catch (e) { /* synthetic */ }
    const kind = row.dataset.kind === 'group' ? 'group' : 'object';
    layers.drag = {
      pointerId: event.pointerId,
      grip,
      kind,
      id: row.dataset.id,
      fromGroup: kind === 'object' ? (row.dataset.group || null) : null,
      original: doc.objects,
      y: event.clientY,
      target: null,
      frame: null,
    };
    // the dragged row (and a group's members) step back while it moves
    dom.layersList.querySelectorAll('.layer-row').forEach((r) => {
      if (r.dataset.id === layers.drag.id || (kind === 'group' && r.dataset.group === layers.drag.id)) {
        r.classList.add('is-dragging');
      }
    });
    document.body.dataset.layerDrag = 'true';
    closeObjectMenu();
    updateLayerDrag();
    layers.drag.frame = requestAnimationFrame(layerDragFrame);
  }

  function onLayerGripMove(event) {
    const drag = layers.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.y = event.clientY;
    updateLayerDrag();
  }

  function onLayerGripUp(event) {
    const drag = layers.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (event.type === 'pointercancel') {
      cancelLayerDrag();
      return;
    }
    const result = drag.target ? arrangementFor(drag, drag.target) : null;
    endLayerDrag();
    if (result) {
      keepFrameOnSync = false;
      commitArrangement(result.order, result.groupOf, result.label);
    }
  }

  // put everything back as it was, with no history step
  function cancelLayerDrag() {
    if (!layers.drag) return;
    endLayerDrag();
    requestRender();
  }

  function endLayerDrag() {
    const drag = layers.drag;
    cancelAnimationFrame(drag.frame);
    doc.objects = drag.original;
    layers.drag = null;
    delete document.body.dataset.layerDrag;
    dom.layersIndicator.hidden = true;
    layers.shownKey = '';
    renderLayers();
    syncSelection();
  }

  // scrolls the list while the finger rests near its top or bottom edge
  function layerDragFrame() {
    const drag = layers.drag;
    if (!drag) return;
    const box = dom.layersScroll.getBoundingClientRect();
    let delta = 0;
    if (drag.y < box.top + LAYER_EDGE_SCROLL) delta = -LAYER_SCROLL_SPEED * Math.min(1, (box.top + LAYER_EDGE_SCROLL - drag.y) / LAYER_EDGE_SCROLL);
    else if (drag.y > box.bottom - LAYER_EDGE_SCROLL) delta = LAYER_SCROLL_SPEED * Math.min(1, (drag.y - box.bottom + LAYER_EDGE_SCROLL) / LAYER_EDGE_SCROLL);
    if (delta) {
      const before = dom.layersScroll.scrollTop;
      dom.layersScroll.scrollTop += delta;
      if (dom.layersScroll.scrollTop !== before) updateLayerDrag();
    }
    drag.frame = requestAnimationFrame(layerDragFrame);
  }

  // where the pointer would drop: { parent: groupId|null, refId, where } with
  // where = 'before' | 'after' | 'inside' (inside = top of that group)
  function layerDropTarget(drag) {
    const rows = [...dom.layersList.querySelectorAll('.layer-row')].filter((r) => !r.classList.contains('is-dragging'));
    if (rows.length === 0) return null;
    const y = drag.y;
    const first = rows[0].getBoundingClientRect();
    if (y < first.top) return topLevelTarget(rows[0], 'before');
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const r = row.getBoundingClientRect();
      if (y < r.top || y > r.bottom) continue;
      const f = (y - r.top) / r.height;
      const kind = row.dataset.kind;
      if (kind === 'group') {
        const expanded = row.getAttribute('aria-expanded') === 'true';
        if (f < 0.25) return { parent: null, refId: row.dataset.id, where: 'before', row };
        if (drag.kind === 'object' && (f < 0.75 || expanded)) return { parent: row.dataset.id, refId: null, where: 'inside', row };
        if (drag.kind === 'group' && expanded && f >= 0.5) return { parent: null, refId: row.dataset.id, where: 'after', row: lastRowOf(rows, row.dataset.id) || row };
        return { parent: null, refId: row.dataset.id, where: f < 0.5 ? 'before' : 'after', row };
      }
      if (kind === 'child') {
        if (drag.kind === 'group') return topLevelTarget(row, f < 0.5 ? 'before' : 'after', rows);
        const next = rows[i + 1];
        const isLast = !next || next.dataset.group !== row.dataset.group || next.dataset.kind === 'group';
        if (isLast && f > 0.7) return { parent: null, refId: row.dataset.group, where: 'after', row };
        return { parent: row.dataset.group, refId: row.dataset.id, where: f < 0.5 ? 'before' : 'after', row };
      }
      return { parent: null, refId: row.dataset.id, where: f < 0.5 ? 'before' : 'after', row };
    }
    // in a gap or below everything: after the last row's top-level entry
    let lastBefore = null;
    rows.forEach((row) => { if (row.getBoundingClientRect().bottom <= y) lastBefore = row; });
    return topLevelTarget(lastBefore || rows[rows.length - 1], 'after', rows);
  }

  function lastRowOf(rows, groupId) {
    let last = null;
    rows.forEach((r) => { if (r.dataset.group === groupId) last = r; });
    return last;
  }

  // a target beside the top-level entry a row belongs to
  function topLevelTarget(row, where, rows) {
    if (row.dataset.kind === 'child') {
      const groupId = row.dataset.group;
      const anchor = where === 'after' && rows ? lastRowOf(rows, groupId) : row;
      return { parent: null, refId: groupId, where, row: anchor || row };
    }
    if (row.dataset.kind === 'group' && where === 'after' && rows) {
      return { parent: null, refId: row.dataset.id, where, row: lastRowOf(rows, row.dataset.id) || row };
    }
    return { parent: null, refId: row.dataset.id, where, row };
  }

  // the stacking order (bottom to top) and group map a drop would produce
  function arrangementFor(drag, target) {
    const entries = layerEntries(drag.original).map((e) => (e.type === 'group'
      ? { type: 'group', id: e.id, members: e.members.map((o) => o.id) }
      : { type: 'object', id: e.id }));
    let moving;
    if (drag.kind === 'group') {
      const i = entries.findIndex((e) => e.type === 'group' && e.id === drag.id);
      if (i === -1) return null;
      moving = entries.splice(i, 1)[0];
      if (target.parent) return null; // groups never go inside groups
    } else {
      moving = { type: 'object', id: drag.id };
      const top = entries.findIndex((e) => e.type === 'object' && e.id === drag.id);
      if (top !== -1) entries.splice(top, 1);
      else entries.forEach((e) => { if (e.type === 'group') e.members = e.members.filter((id) => id !== drag.id); });
    }

    let toGroup = null;
    if (target.parent) {
      const group = entries.find((e) => e.type === 'group' && e.id === target.parent);
      if (!group) return null;
      toGroup = group.id;
      if (target.where === 'inside') group.members.unshift(moving.id);
      else {
        let k = group.members.indexOf(target.refId);
        if (k === -1) k = 0;
        group.members.splice(target.where === 'after' ? k + 1 : k, 0, moving.id);
      }
    } else {
      let k = entries.findIndex((e) => e.id === target.refId);
      if (k === -1) k = target.where === 'after' ? entries.length - 1 : 0;
      entries.splice(target.where === 'after' ? k + 1 : k, 0, moving);
    }

    const topDown = [];
    const groupOf = new Map();
    entries.forEach((e) => {
      if (e.type === 'group') {
        e.members.forEach((id) => { topDown.push(id); groupOf.set(id, e.id); });
      } else {
        topDown.push(e.id);
        groupOf.set(e.id, null);
      }
    });
    let label = 'reorder';
    if (drag.kind === 'object' && toGroup !== drag.fromGroup) {
      label = !drag.fromGroup ? 'into group' : !toGroup ? 'out of group' : 'between groups';
    }
    return { order: topDown.reverse(), groupOf, label };
  }

  // the live preview: the canvas shows the arrangement under the finger
  function updateLayerDrag() {
    const drag = layers.drag;
    const target = layerDropTarget(drag);
    drag.target = target;
    dom.layersList.querySelectorAll('.is-drop-target').forEach((r) => r.classList.remove('is-drop-target'));
    const indicator = dom.layersIndicator;
    if (!target) {
      indicator.hidden = true;
      doc.objects = drag.original;
      requestRender();
      return;
    }
    if (target.where === 'inside') {
      indicator.hidden = true;
      target.row.classList.add('is-drop-target');
    } else {
      const row = target.row;
      const depth = target.parent ? 1 : 0;
      indicator.hidden = false;
      indicator.style.top = (row.offsetTop + (target.where === 'after' ? row.offsetHeight : 0)) + 'px';
      indicator.style.left = (14 + depth * 18) + 'px';
    }
    // the op is measured against the original order, then previewed
    doc.objects = drag.original;
    const result = arrangementFor(drag, target);
    const op = result && arrangementOp(result.order, result.groupOf, result.label);
    if (op) {
      const preview = { canvas: doc.canvas, objects: drag.original, undo: [], redo: [] };
      H.operations.arrange.apply(preview, op);
      doc.objects = preview.objects;
    }
    requestRender();
  }


  /* 8. modes and placing
     ------------------------------------------------------------------------
     idle: taps select (see 7b). place: each tap places the current emoji.

     adding and drawing (0.0.6) are short-lived tools. ➕ (or ✍︎) and a
     choice in the picker start one; two small circles near the bottom show
     it: the emoji in use (lit blue; a tap opens the picker to change it,
     and the tool carries on with the new one) and × (ends the tool).

       adding: a tap on empty space places one more (one undo step each);
         nothing is selected meanwhile. a tap or drag on an emoji ends
         adding at once and selects or moves that emoji, as in ordinary
         editing.
       drawing: a stroke draws (over emoji too); a tap on an emoji ends
         drawing and selects it. keeping a drawing ends drawing with the
         drawing selected.

     × (or escape, or ➕/✍︎ again) ends the tool without touching the
     artwork. starting, changing and ending never write history.
     ======================================================================== */

  let mode = 'idle';
  const placing = {
    emoji: null,   // the emoji in use; null when no tool is open
    lastId: null,  // the most recent emoji placed with it
    kind: 'place', // 'place' (taps) or 'draw' (strokes)
  };

  // a selection can be edited (handles, 💬, dragging): only outside the
  // creative tools, which end as soon as something is selected
  function selectionEditable() {
    return mode === 'idle';
  }
  let pickerFor = 'place'; // what the picker's next choice starts

  // 🧹 (delete all) is dimmed when there is nothing it could delete
  function updateClearButton() {
    dom.clearTool.setAttribute('aria-disabled', String(!doc.objects.some(isSelectable)));
    if (dom.eraseEverything) dom.eraseEverything.setAttribute('aria-disabled', String(!doc.objects.length && project && H.chronology(project, project.activeId).length === 0 && Object.keys(project.branches || {}).length <= 1));
  }

  function setMode(next) {
    closeOverlapMenu();
    if (next !== 'idle') {
      // adding and drawing work on the whole artwork
      endLasso();
      leaveGroupEdit();
      clearSelection();
      closeObjectMenu();
    }
    mode = next;
    document.body.dataset.mode = next;
    updatePlacer();
    if (tour.step) updateTutorial(); // the intro follows adding starting or ending
    requestRender(); // the empty-canvas hint steps aside while adding
  }

  // the picker's choice
  function selectMaterial(emoji) {
    closePanel();
    if (pickerFor === 'draw') startDrawing(emoji);
    else startPlacing(emoji);
  }

  // a new emoji (or a different one) to add: adding resumes at once
  function startPlacing(emoji) {
    if (!placing.emoji || placing.kind !== 'place') placing.lastId = null;
    cancelPreview();
    placing.kind = 'place';
    placing.emoji = emoji;
    setMode('place');
  }

  // drawing is the same kind of tool, with strokes for taps
  function startDrawing(emoji) {
    if (!placing.emoji || placing.kind !== 'draw') placing.lastId = null;
    cancelPreview();
    placing.kind = 'draw';
    placing.emoji = emoji;
    writeDrawEmoji(emoji);
    setMode('draw');
  }

  // × (or escape, ➕/✍︎ again, a selection, a reset…): back to ordinary
  // editing. the artwork is untouched and nothing new is selected
  function finishPlacing() {
    if (!placing.emoji) {
      if (mode !== 'idle') setMode('idle');
      return;
    }
    discardStroke();
    if (placing.kind === 'draw') cancelPreview();
    placing.emoji = null;
    placing.lastId = null;
    pickerFor = 'place';
    setMode('idle');
  }

  // the two circles follow the tool: shown while adding or drawing, gone
  // as soon as it ends
  function updatePlacer() {
    const open = Boolean(placing.emoji) && mode !== 'idle';
    document.body.dataset.placing = String(open);
    dom.addTool.setAttribute('aria-pressed', String(open && placing.kind === 'place'));
    dom.drawTool.setAttribute('aria-pressed', String(open && placing.kind === 'draw'));
    const bar = dom.placerBar;
    if (!open) {
      if (!bar.hidden && bar.classList.contains('is-open')) {
        bar.classList.remove('is-open');
        clearTimeout(bar._hideTimer);
        bar._hideTimer = setTimeout(() => { bar.hidden = true; }, PANEL_HIDE_DELAY);
      }
      return;
    }
    const drawing = placing.kind === 'draw';
    dom.placer.dataset.kind = placing.kind;
    dom.placer.setAttribute('aria-label', drawing ? 'drawing' : 'adding');
    dom.placerEmoji.textContent = placing.emoji;
    dom.placerChange.setAttribute('aria-label', `${drawing ? 'drawing' : 'adding'} ${placing.emoji} · change emoji`);
    dom.placerDone.setAttribute('aria-label', drawing ? 'stop drawing' : 'stop adding');
    showAnimated(bar);
  }

  function onPlacerClick(event) {
    const button = event.target.closest('[data-placer]');
    if (!button) return;
    const action = button.dataset.placer;
    if (action === 'change') {
      // the picker's choice carries on with the same tool; closing it
      // keeps the emoji and the tool as they were
      if (openPanel === 'picker') closePanel();
      else {
        pickerFor = placing.kind;
        openPicker(button);
      }
    } else if (action === 'done') {
      closePanel();
      finishPlacing();
    }
  }


  /* 8b. tools shape
     ------------------------------------------------------------------------
     the tools panel is one glass outline whose width and height are
     springs; each frame one svg path is rebuilt from them and used as the
     glass clip, the shadow and the edge, so the panel genuinely morphs.
     (0.0.5's drop-down tab for the emoji being placed is replaced in 0.0.6
     by the adding circles, see 8.)
     ======================================================================== */

  const SPRING_STIFFNESS = 420;
  const SPRING_DAMPING = 36;   // a touch under critical: settles with a tiny overshoot

  const TOOLS_RADIUS = 22;     // px, the panel's corner radius
  const shape = {
    width: { value: 0, velocity: 0, target: 0 },
    height: { value: 0, velocity: 0, target: 0 },
  };
  let shapeFrame = null;
  let shapeLastTime = 0;

  function collapsedToolsWidth() {
    return dom.toolsAnchor.offsetWidth;
  }

  function expandedToolsWidth() {
    return dom.toolsAnchor.offsetWidth + dom.toolsRow.offsetWidth;
  }

  function collapsedToolsHeight() {
    return dom.toolsAnchor.offsetHeight;
  }

  // the grid's two rows, never shorter than the anchor
  function expandedToolsHeight() {
    return Math.max(dom.toolsAnchor.offsetHeight, dom.toolsRow.offsetHeight);
  }


  // the panel outline: a rounded rectangle (a capsule while it is only the
  // anchor)
  function toolsShapePath(w, h) {
    const r = Math.min(TOOLS_RADIUS, h / 2, w / 2);
    const n = (v) => Math.round(v * 100) / 100;
    return [
      `M ${n(r)} 0`, `L ${n(w - r)} 0`,
      `A ${n(r)} ${n(r)} 0 0 1 ${n(w)} ${n(r)}`, `L ${n(w)} ${n(h - r)}`,
      `A ${n(r)} ${n(r)} 0 0 1 ${n(w - r)} ${n(h)}`, `L ${n(r)} ${n(h)}`,
      `A ${n(r)} ${n(r)} 0 0 1 0 ${n(h - r)}`, `L 0 ${n(r)}`,
      `A ${n(r)} ${n(r)} 0 0 1 ${n(r)} 0`, 'Z',
    ].join(' ');
  }

  function drawToolsShape() {
    const w = shape.width.value;
    const h = Math.max(1, shape.height.value);
    const path = toolsShapePath(w, h);
    dom.tools.style.width = w + 'px';
    dom.tools.style.height = h + 'px';
    dom.toolsShape.style.width = w + 'px';
    dom.toolsShape.style.height = (h + 12) + 'px';
    dom.toolsShapeGlass.style.clipPath = `path('${path}')`;
    dom.toolsShapeGlass.style.webkitClipPath = `path('${path}')`;
    dom.toolsShapePaths.forEach((el) => el.setAttribute('d', path));
  }

  // set where the shape should go; the springs take it there
  function setShapeTarget(target) {
    if (target.width !== undefined) shape.width.target = target.width;
    if (target.height !== undefined) shape.height.target = target.height;

    if (reducedMotion.matches) {
      Object.values(shape).forEach((s) => { s.value = s.target; s.velocity = 0; });
      drawToolsShape();
      return;
    }
    if (!shapeFrame) {
      shapeLastTime = performance.now();
      shapeFrame = requestAnimationFrame(stepToolsShape);
    }
  }

  function stepToolsShape(now) {
    let dt = Math.min(0.12, (now - shapeLastTime) / 1000); // slow frames still finish on time
    shapeLastTime = now;

    const goals = { width: shape.width.target, height: shape.height.target };

    // fixed small steps keep the spring stable on slow frames
    while (dt > 0) {
      const step = Math.min(dt, 1 / 240);
      dt -= step;
      Object.keys(shape).forEach((key) => {
        const s = shape[key];
        const force = -SPRING_STIFFNESS * (s.value - goals[key]) - SPRING_DAMPING * s.velocity;
        s.velocity += force * step;
        s.value += s.velocity * step;
      });
    }

    const settled = Object.keys(shape).every((key) => {
      const s = shape[key];
      return s.target === goals[key] && Math.abs(s.value - s.target) < 0.2 && Math.abs(s.velocity) < 2;
    });
    if (settled) {
      Object.values(shape).forEach((s) => { s.value = s.target; s.velocity = 0; });
    }

    drawToolsShape();
    requestRender(); // the canvas label checks whether the tab covers it
    shapeFrame = settled ? null : requestAnimationFrame(stepToolsShape);
  }

  /* 9. panels
     ------------------------------------------------------------------------
     only one of the picker or canvas properties is open at a time.
     ======================================================================== */

  let openPanel = null;

  function showAnimated(el) {
    clearTimeout(el._hideTimer);
    el.hidden = false;
    void el.offsetWidth; // start the transition from the closed state
    el.classList.add('is-open');
  }

  function hideAnimated(el) {
    el.classList.remove('is-open');
    clearTimeout(el._hideTimer);
    el._hideTimer = setTimeout(() => { el.hidden = true; }, PANEL_HIDE_DELAY);
  }

  function setOpenPanel(name) {
    openPanel = name;
    document.body.dataset.panel = name || 'none';
    if (tour.step) requestAnimationFrame(updateTutorial); // the tour's text follows the picker
    requestRender(); // the empty-canvas hint steps aside for the picker
  }

  function closePanel() {
    if (!openPanel) return false;
    const closing = openPanel;
    setOpenPanel(null);
    if (closing === 'picker') {
      closeFavoritePop();
      hideAnimated(dom.picker);
      onPickerClosed(); // moves focus back out (the search field included)
    } else if (closing === 'export') {
      hideAnimated(dom.exportMenu);
      dom.exportTool.setAttribute('aria-expanded', 'false');
    } else if (closing === 'gallery') {
      hideAnimated(dom.gallery);
      closeGalleryState();
    } else if (closing === 'help') {
      hideAnimated(dom.help);
      dom.helpButton.setAttribute('aria-expanded', 'false');
    } else if (closing === 'canvas') {
      hideEraseConfirm(false);
      hideAnimated(dom.canvasPanel);
      dom.canvasLabel.setAttribute('aria-expanded', 'false');
      // a color still being previewed from the wheel is kept, as one step
      if (backgroundPreview) setBackground(backgroundPreview);
    }
    return true;
  }


  /* 10. tools panel
     ======================================================================== */

  function setToolsExpanded(expanded) {
    dom.tools.dataset.expanded = String(expanded);
    dom.toolsAnchor.setAttribute('aria-expanded', String(expanded));
    dom.toolsRow.inert = !expanded;
    setShapeTarget({
      width: expanded ? expandedToolsWidth() : collapsedToolsWidth(),
      height: expanded ? expandedToolsHeight() : collapsedToolsHeight(),
    });
    updateToolsCover();
    if (typeof tutorialEvent === 'function') tutorialEvent(expanded ? 'tools-open' : 'tools-closed');
  }

  // on narrow screens the expanded tools reach the upper-left corner; ❓
  // then fades aside (it never moves) until the tools collapse again
  function updateToolsCover() {
    let cover = false;
    if (dom.tools.dataset.expanded === 'true') {
      const toolsRight = dom.toolsBar.getBoundingClientRect().right;
      const expandedWidth = dom.toolsAnchor.offsetWidth + dom.toolsRow.offsetWidth;
      // ❓ sits in the corner, or beside the round canvas button
      const corner = dom.cornerBar;
      const cornerRight = corner.offsetLeft + corner.offsetWidth +
        (document.body.dataset.canvasButton === 'true' ? corner.offsetHeight + 8 : 0);
      cover = toolsRight - expandedWidth < cornerRight + 8;
    }
    document.body.dataset.toolsCover = String(cover);
  }

  function updateHistoryButtons() {
    dom.undoTool.setAttribute('aria-disabled', String(!canUndo()));
    dom.redoTool.setAttribute('aria-disabled', String(!canRedo()));
  }

  function onToolClick(event) {
    const button = event.target.closest('[data-tool]');
    if (!button) return;
    if (button.getAttribute('aria-disabled') === 'true') {
      showCaption(button.dataset.name, button);
      return;
    }

    // other tools leave placing as it is (undo and redo included), so a
    // mistake can be fixed without leaving it
    const tool = button.dataset.tool;

    switch (tool) {
      case 'add':
        // ➕ opens the picker; choosing starts adding. while adding, ➕
        // ends it (like ×)
        cancelPreview();
        if (placing.emoji && placing.kind === 'place') {
          closePanel();
          finishPlacing();
        } else if (openPanel === 'picker' && pickerFor === 'place') closePanel();
        else {
          pickerFor = 'place';
          openPicker(button);
        }
        break;
      case 'draw': {
        // ✍︎ draws with the last emoji drawn with (the picker opens the
        // first time); while drawing, ✍︎ ends it (like ×)
        cancelPreview();
        const remembered = readDrawEmoji();
        if (placing.emoji && placing.kind === 'draw') {
          closePanel();
          finishPlacing();
        } else if (openPanel === 'picker' && pickerFor === 'draw') closePanel();
        else if (remembered) {
          closePanel();
          startDrawing(remembered);
        } else {
          pickerFor = 'draw';
          openPicker(button);
        }
        break;
      }
      case 'undo':
        undo();
        break;
      case 'redo':
        redo();
        break;
      case 'projects':
        cancelPreview();
        if (openPanel === 'gallery') closePanel();
        else openGallery();
        break;
      case 'layers':
        toggleLayersPanel();
        break;
      case 'recenter':
        recenterView();
        break;
      case 'export':
        cancelPreview();
        if (openPanel === 'export') closePanel();
        else openExportMenu();
        break;
      default:
        break;
    }
    // no caption for a button that just folded away (the library opening
    // from ➕ says enough)
    if (dom.tools.dataset.expanded === 'true') showCaption(button.dataset.name, button);
  }


  /* 11. canvas properties
     ======================================================================== */

  // ❓ help: a short guide; opening and closing it changes nothing else
  // (the selection and the artwork stay as they are)
  function toggleHelp() {
    if (openPanel === 'help') {
      closePanel();
      return;
    }
    closePanel();
    closeObjectMenu();
    setOpenPanel('help');
    dom.helpButton.setAttribute('aria-expanded', 'true');
    dom.helpBody.scrollTop = 0;
    showAnimated(dom.help);
  }

  function openCanvasPanel() {
    if (openPanel === 'canvas') {
      closePanel();
      return;
    }
    closePanel();
    if (!tour.step && dom.tools.dataset.expanded === 'true') setToolsExpanded(false);
    setOpenPanel('canvas');
    syncCanvasPanel();
    dom.canvasLabel.setAttribute('aria-expanded', 'true');
    showAnimated(dom.canvasPanel);
    positionCanvasPanel();
  }

  // place the panel above the label when it fits (keeping the canvas in
  // view while it changes shape), otherwise below; always inside the viewport
  function positionCanvasPanel() {
    const label = dom.canvasLabel.getBoundingClientRect();
    const toolsBottom = dom.toolsBar.getBoundingClientRect().bottom;
    const panelWidth = dom.canvasPanel.offsetWidth;
    const panelHeight = dom.canvasPanel.offsetHeight;
    const margin = 8;
    const above = label.top - 6 - panelHeight;
    const preferred = above >= toolsBottom + margin ? above : label.bottom + 6;
    const x = Math.min(Math.max(label.left, safe.left + margin), viewportWidth - safe.right - panelWidth - margin);
    const y = Math.min(Math.max(preferred, safe.top + margin), visibleBottom() - panelHeight - margin);
    dom.canvasPanel.style.left = Math.round(x) + 'px';
    dom.canvasPanel.style.top = Math.round(y) + 'px';
  }

  // background color: a swatch applies at once (one undo step); the color
  // wheel previews live while you pick and records one step when you're done
  let backgroundPreview = null;

  function setBackground(color) {
    backgroundPreview = null;
    const from = doc.canvas.background;
    const to = color === TRANSPARENT ? TRANSPARENT : color.toUpperCase();
    if ((to !== TRANSPARENT && !/^#[0-9A-F]{6}$/.test(to)) || from.toUpperCase() === to.toUpperCase()) {
      requestRender();
      return;
    }
    commit({ type: 'set-background', from, to });
  }

  function onColorClick(event) {
    // no caption here: the ring on the chosen swatch is the feedback
    const swatch = event.target.closest('[data-color]');
    if (swatch) setBackground(swatch.dataset.color);
  }

  function onColorInput() {
    backgroundPreview = dom.colorInput.value;
    requestRender();
  }

  function onColorChange() {
    setBackground(dom.colorInput.value);
  }

  /* deleting, in the canvas panel. 🧹 delete all emoji removes every
     emoji that isn't locked or hidden as one ordinary step (undo brings
     them back; the timeline keeps every moment). 🗑️ erase emoji, timeline
     and branches starts the project over and cannot be undone. both show
     what they will do and wait for a second, explicit tap. */
  let eraseKind = null;

  function showEraseConfirm(kind) {
    eraseKind = kind;
    const confirm = dom.eraseConfirm;
    const title = confirm.querySelector('.erase__title');
    const details = confirm.querySelector('.erase__details');
    const cancel = confirm.querySelector('.erase__cancel');
    const go = confirm.querySelector('.erase__go');
    details.textContent = '';
    const line = (text) => details.appendChild(Object.assign(document.createElement('p'), { textContent: text }));
    if (kind === 'artwork') {
      const removable = doc.objects.filter(isSelectable).length;
      const kept = doc.objects.length - removable;
      title.textContent = `delete ${plural(removable, 'emoji').replace(/emojis$/, 'emoji')} from the canvas?`;
      line('your timeline and branches stay as they are, and undo brings them back.');
      if (kept) line(`${plural(kept, 'locked or hidden emoji').replace(/emojis$/, 'emoji')} stay${kept === 1 ? 's' : ''}.`);
      cancel.textContent = 'keep them';
      go.textContent = 'delete all emoji';
    } else {
      const moments = H.chronology(project, project.activeId).length;
      const branchCount = Object.keys(project.branches || {}).length || 1;
      const name = currentProject && currentProject.name ? `“${currentProject.name}”` : 'this project';
      title.textContent = `erase everything in ${name}?`;
      line('this permanently deletes:');
      const list = document.createElement('ul');
      [`every emoji on the canvas (${doc.objects.length})`,
        `the whole timeline (${plural(moments, 'moment')})`,
        branchCount > 1 ? `all ${branchCount} branches` : 'its branch (it has only one)'].forEach((text) => {
        list.appendChild(Object.assign(document.createElement('li'), { textContent: text }));
      });
      details.appendChild(list);
      line('the canvas goes back to 9:16 black. the project stays in 👀 projects, empty.');
      line('this can’t be undone. to keep a copy first: 💌 → 📦 editable project.');
      cancel.textContent = 'cancel';
      go.textContent = 'erase everything';
    }
    dom.erase.querySelectorAll('.erase__option').forEach((option) => {
      option.setAttribute('aria-expanded', String(option.dataset.erase === kind));
    });
    confirm.hidden = false;
    positionCanvasPanel();
    cancel.focus({ preventScroll: true });
  }

  function hideEraseConfirm(focusOption = true) {
    if (!eraseKind) return;
    const option = dom.erase.querySelector(`[data-erase="${eraseKind}"]`);
    eraseKind = null;
    dom.eraseConfirm.hidden = true;
    dom.erase.querySelectorAll('.erase__option').forEach((o) => o.setAttribute('aria-expanded', 'false'));
    if (openPanel === 'canvas') positionCanvasPanel();
    if (focusOption && option) option.focus({ preventScroll: true });
  }

  function onEraseClick(event) {
    const button = event.target.closest('[data-erase]');
    if (!button) return;
    const action = button.dataset.erase;
    if (action === 'artwork' || action === 'everything') {
      if (button.getAttribute('aria-disabled') === 'true') return;
      if (eraseKind === action) hideEraseConfirm();
      else showEraseConfirm(action);
    } else if (action === 'cancel') hideEraseConfirm();
    else if (action === 'confirm') {
      const kind = eraseKind;
      hideEraseConfirm(false);
      closePanel();
      if (kind === 'artwork') {
        cancelPreview();
        closeObjectMenu();
        clearAllObjects();
        showCaption('all emoji deleted · undo brings them back', dom.canvasLabel);
      } else {
        eraseEverything();
        showCaption('everything erased · a fresh start', dom.canvasLabel);
      }
    }
  }

  function syncCanvasPanel() {
    const { width, height } = doc.canvas;
    const background = doc.canvas.background === TRANSPARENT ? TRANSPARENT : doc.canvas.background.toUpperCase();
    dom.swatches.forEach((swatch) => {
      swatch.setAttribute('aria-pressed', String(swatch.dataset.color === background));
    });
    const custom = !dom.swatches.some((swatch) => swatch.dataset.color === background);
    dom.colorWheel.setAttribute('aria-pressed', String(custom));
    if (!backgroundPreview && background !== TRANSPARENT) dom.colorInput.value = background.toLowerCase();
    if (document.activeElement !== dom.widthInput) dom.widthInput.value = width;
    if (document.activeElement !== dom.heightInput) dom.heightInput.value = height;
    dom.ratioButtons.forEach((button) => {
      const active = Number(button.dataset.width) === width && Number(button.dataset.height) === height;
      button.setAttribute('aria-pressed', String(active));
    });
  }

  function clampCanvasSize(value) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return null;
    return Math.min(CANVAS_MAX_SIZE, Math.max(CANVAS_MIN_SIZE, n));
  }

  function onCanvasSizeSubmit(event) {
    event.preventDefault();
    const width = clampCanvasSize(dom.widthInput.value);
    const height = clampCanvasSize(dom.heightInput.value);
    dom.widthInput.blur();
    dom.heightInput.blur();
    if (width === null || height === null) {
      syncCanvasPanel();
      return;
    }
    resizeCanvas(width, height);
    syncCanvasPanel();
  }

  function onRatioClick(event) {
    const button = event.target.closest('[data-width]');
    if (!button) return;
    resizeCanvas(Number(button.dataset.width), Number(button.dataset.height));
  }


  /* 12. the emoji library (0.0.6)
     ------------------------------------------------------------------------
     the picker is a library of materials with five ways in: explore (🎲
     lucky draw and five curated collections, each shown as a small
     composition of its own emoji), color, all (the familiar categories), ⭐
     favorites and 🕘 recently used. search is always at the top and looks
     through every emoji. the collections and colors come from
     js/emoji-creative.js and only point at emoji in js/emoji-data.js.

     where you were is remembered in this browser (moji.library): the way in,
     the collection and color last opened, and a scroll position for each
     place. 0.0.6's form browsing was removed: a remembered form opens
     explore instead. a search is never restored: closing the library clears it,
     so it always reopens on ordinary browsing. browsing, favoriting and
     switching never touch the artwork or its history.

     only the place being looked at is built (a few dozen to a few hundred
     buttons); all builds its 1,400 emoji the first time it is opened and
     keeps them.
     ======================================================================== */

  const CREATIVE = window.MOJI_CREATIVE || {};
  const LIBRARY_KEY = 'moji.library';
  const LIBRARY_VIEWS = ['explore', 'color', 'all', 'favorites', 'recents'];
  const LUCKY_ID = 'lucky';        // explore's 🎲 lucky draw, in place of a collection id
  const LUCKY_KEY = 'moji.lucky';  // a shuffled mix, kept for the rest of its day
  const LUCKY_SIZE = 8;
  const CARD_TINTS = ['139, 205, 242', '178, 150, 236', '120, 214, 196', '244, 160, 196', '246, 196, 120', '150, 214, 130'];
  const pickerIndex = [];          // every emoji in the catalog: { emoji, name }
  const catalogByKey = new Map();  // the emoji without U+FE0F → its catalog entry
  const emojiKey = (emoji) => emoji.replace(/️/g, '');
  const pickerSections = [];       // all: { id, section, navButton }
  let creative = null;             // the creative data, matched to the catalog
  let allBuilt = false;
  let pickerScrollQueued = false;
  let librarySaveTimer = null;
  let pickerOpener = null;         // what had focus before the library opened

  const library = readLibraryState();

  function readLibraryState() {
    const state = { view: 'explore', collection: null, color: null, scroll: {} };
    try {
      const saved = JSON.parse(window.localStorage.getItem(LIBRARY_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        // anything else (form, from earlier 0.0.6 builds) opens explore
        if (LIBRARY_VIEWS.includes(saved.view)) state.view = saved.view;
        ['collection', 'color'].forEach((key) => {
          if (typeof saved[key] === 'string' && saved[key].length < 40) state[key] = saved[key];
        });
        if (saved.scroll && typeof saved.scroll === 'object') {
          Object.keys(saved.scroll).slice(0, 60).forEach((key) => {
            if (key === 'form' || key.startsWith('form:')) return;
            const value = saved.scroll[key];
            if (key.length < 60 && typeof value === 'number' && Number.isFinite(value) && value >= 0) state.scroll[key] = Math.round(value);
          });
        }
      }
    } catch (error) { /* a preference; start from explore */ }
    return state;
  }

  function saveLibraryState() {
    clearTimeout(librarySaveTimer);
    librarySaveTimer = null;
    try { window.localStorage.setItem(LIBRARY_KEY, JSON.stringify(library)); } catch (error) { /* not kept */ }
  }

  function queueLibrarySave() {
    clearTimeout(librarySaveTimer);
    librarySaveTimer = setTimeout(saveLibraryState, 400);
  }

  function buildCatalog() {
    if (pickerIndex.length) return;
    EMOJI_CATEGORIES.forEach((category) => category.items.forEach(([emoji, name]) => {
      const entry = { emoji, name };
      pickerIndex.push(entry);
      if (!catalogByKey.has(emojiKey(emoji))) catalogByKey.set(emojiKey(emoji), entry);
    }));
  }

  // "🪼 🫧 ❄" → catalog entries, in order, once each; unknown emoji skipped
  function resolveItems(text) {
    const seen = new Set();
    const out = [];
    String(text || '').split(/\s+/).forEach((emoji) => {
      const entry = emoji && catalogByKey.get(emojiKey(emoji));
      if (entry && !seen.has(entry.emoji)) {
        seen.add(entry.emoji);
        out.push(entry);
      }
    });
    return out;
  }

  function resolveCreative() {
    if (creative) return creative;
    buildCatalog();
    const list = (value) => (Array.isArray(value) ? value.filter((x) => x && typeof x.id === 'string') : []);
    creative = {
      collections: list(CREATIVE.collections).map((c) => ({
        ...c,
        entries: resolveItems(c.items),
        cover: (Array.isArray(c.cover) ? c.cover : [])
          .map(([emoji, x, y, size, turn]) => ({ entry: catalogByKey.get(emojiKey(String(emoji))), x, y, size, turn: turn || 0 }))
          .filter((p) => p.entry),
      })).filter((c) => c.entries.length),
      colors: list(CREATIVE.colors).map((c) => ({ ...c, entries: resolveItems(c.items), samples: resolveItems(c.sample) })).filter((c) => c.entries.length),
    };
    // a remembered choice that no longer exists falls back to its overview
    if (library.collection !== LUCKY_ID && !creative.collections.some((c) => c.id === library.collection)) library.collection = null;
    if (!creative.colors.some((c) => c.id === library.color)) library.color = null;
    return creative;
  }

  function viewKey() {
    if (library.view === 'explore') return library.collection ? 'explore:' + library.collection : 'explore';
    if (library.view === 'color') return library.color ? 'color:' + library.color : 'color';
    return library.view;
  }

  const searchQuery = () => dom.pickerSearch.value.trim().toLowerCase();

  // small dom helpers (text is always set as text)
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function emojiGrid(entries) {
    const items = el('div', 'picker__items');
    entries.forEach(({ emoji, name }) => items.appendChild(createPickerButton(emoji, name)));
    return items;
  }

  function createPickerButton(emoji, name) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'picker__emoji';
    button.dataset.emoji = emoji;
    button.setAttribute('aria-label', name);
    button.textContent = emoji;
    return button;
  }

  // a little composition: emoji placed by percent, sized in px, turned
  function coverArt(points, scale) {
    const art = el('span', 'lib-art');
    art.setAttribute('aria-hidden', 'true');
    points.forEach(({ entry, x, y, size, turn }, i) => {
      const item = el('span', 'lib-art__item', entry.emoji);
      item.style.left = x + '%';
      item.style.top = y + '%';
      item.style.fontSize = Math.round(size * scale) + 'px';
      item.style.transform = `translate(-50%, -50%) rotate(${turn}deg)`;
      item.style.zIndex = String(i + 1);
      art.appendChild(item);
    });
    return art;
  }

  // a heading for an opened place: back, its name, a line about it
  function placeHead(backLabel, title, note, count) {
    const head = el('div', 'lib-head');
    if (backLabel) {
      const back = el('button', 'lib-back');
      back.type = 'button';
      back.dataset.lib = 'back';
      back.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M14.5 6 8.5 12l6 6"/></svg>';
      back.append(el('span', '', backLabel));
      head.appendChild(back);
    }
    const text = el('div', 'lib-head__text');
    text.append(el('h2', 'lib-head__title', title));
    if (note || count !== undefined) {
      text.append(el('p', 'lib-head__note', [note, count !== undefined ? `${count} emoji` : ''].filter(Boolean).join(' · ')));
    }
    head.appendChild(text);
    return head;
  }

  /* the places */

  function exploreContent() {
    const { collections } = creative;
    const intro = el('div', 'lib-intro');
    intro.append(el('h2', 'lib-intro__title', 'discover emojis through unexpected connections.'));
    const cards = el('div', 'lib-cards');
    collections.forEach((c, i) => cards.appendChild(collectionCard(c, i)));
    return [intro, luckyCard(), cards];
  }

  function collectionCard(collection, index) {
    const card = el('button', 'lib-card');
    card.type = 'button';
    card.dataset.collection = collection.id;
    card.style.setProperty('--tint', CARD_TINTS[(index + 1) % CARD_TINTS.length]);
    card.setAttribute('aria-label', `${collection.name}: ${collection.entries.length} emoji`);
    const points = collection.cover.length ? collection.cover
      : collection.entries.slice(0, 3).map((entry, i) => ({ entry, x: 28 + i * 22, y: 50, size: 34, turn: 0 }));
    card.appendChild(coverArt(points, 1));
    const text = el('span', 'lib-card__text');
    text.setAttribute('aria-hidden', 'true');
    text.append(el('span', 'lib-card__name', collection.name));
    if (collection.note) text.append(el('span', 'lib-card__note', collection.note));
    card.appendChild(text);
    return card;
  }

  /* 🎲 lucky draw: eight emoji from the whole catalog. today's mix comes
     from the local calendar date (the same all day, on this device, with no
     network); 🎲 shuffle deals another mix, which is kept (moji.lucky) until
     the date changes, then today's mix is back. "today's mix" brings it back
     sooner. nothing to score or finish. */

  const lucky = { day: '', daily: [], shuffled: null, midnightTimer: null };

  function localDay(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  // a small seeded generator (mulberry32) from a string
  function seededRandom(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    let a = h >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function dealLucky(random, avoid = []) {
    buildCatalog();
    const skip = new Set(avoid);
    const picked = new Map();
    let guard = 0;
    while (picked.size < LUCKY_SIZE && guard++ < 1000) {
      const entry = pickerIndex[Math.floor(random() * pickerIndex.length)];
      if (entry && !picked.has(emojiKey(entry.emoji)) && !skip.has(entry.emoji)) picked.set(emojiKey(entry.emoji), entry);
    }
    return [...picked.values()];
  }

  // brings the mixes up to date with the calendar (also across midnight)
  function refreshLucky() {
    const today = localDay();
    if (lucky.day === today) return false;
    lucky.day = today;
    lucky.daily = dealLucky(seededRandom('moji lucky draw ' + today));
    lucky.shuffled = null;
    try {
      const saved = JSON.parse(window.localStorage.getItem(LUCKY_KEY) || 'null');
      if (saved && saved.day === today && Array.isArray(saved.items)) {
        const entries = resolveItems(saved.items.filter((x) => typeof x === 'string').slice(0, LUCKY_SIZE).join(' '));
        if (entries.length === LUCKY_SIZE) lucky.shuffled = entries;
      } else if (saved) window.localStorage.removeItem(LUCKY_KEY);
    } catch (error) { /* no shuffle kept */ }
    scheduleLuckyMidnight();
    return true;
  }

  function scheduleLuckyMidnight() {
    clearTimeout(lucky.midnightTimer);
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
    // a long timer can drift or sleep with the device; visibility and every
    // render check the date again, this is only for a library left open
    lucky.midnightTimer = setTimeout(() => {
      if (refreshLucky() && openPanel === 'picker' && library.view === 'explore' && !searchQuery()) renderLibrary();
      else scheduleLuckyMidnight();
    }, Math.min(next - now, 6 * 60 * 60 * 1000));
  }

  const luckyEntries = () => lucky.shuffled || lucky.daily;

  function shuffleLucky() {
    const random = () => {
      const buffer = new Uint32Array(1);
      (window.crypto || {}).getRandomValues ? window.crypto.getRandomValues(buffer) : (buffer[0] = Math.random() * 4294967296);
      return buffer[0] / 4294967296;
    };
    lucky.shuffled = dealLucky(random, luckyEntries().map((e) => e.emoji));
    try {
      window.localStorage.setItem(LUCKY_KEY, JSON.stringify({ day: lucky.day, items: lucky.shuffled.map((e) => e.emoji) }));
    } catch (error) { /* kept for this visit only */ }
  }

  function backToTodaysMix() {
    lucky.shuffled = null;
    try { window.localStorage.removeItem(LUCKY_KEY); } catch (error) { /* nothing kept */ }
  }

  function luckyCard() {
    const card = el('button', 'lib-card lib-card--featured lib-card--lucky');
    card.type = 'button';
    card.dataset.collection = LUCKY_ID;
    card.style.setProperty('--tint', CARD_TINTS[0]);
    card.setAttribute('aria-label', 'lucky draw: a handful of unexpected emojis. what will you make with them? a fresh mix every day');
    const mix = luckyEntries();
    const spots = [[18, 30, 30, -12], [80, 26, 32, 10], [24, 74, 34, 8], [78, 72, 30, -10], [62, 48, 24, 16]];
    const points = [{ entry: { emoji: '🎲' }, x: 48, y: 50, size: 54, turn: -10 }]
      .concat(mix.slice(0, spots.length).map((entry, i) => ({ entry, x: spots[i][0], y: spots[i][1], size: spots[i][2], turn: spots[i][3] })));
    // the dice sits on top of the mix
    points.push(points.shift());
    card.appendChild(coverArt(points, 1.1));
    const text = el('span', 'lib-card__text');
    text.setAttribute('aria-hidden', 'true');
    text.append(el('span', 'lib-card__name', '🎲 lucky draw'),
      el('span', 'lib-card__note', 'a handful of unexpected emojis. what will you make with them?'),
      el('span', 'lib-card__badge', 'a fresh mix every day'));
    card.appendChild(text);
    return card;
  }

  function luckyContent() {
    const head = placeHead('explore', '🎲 lucky draw', 'a handful of unexpected emojis. what will you make with them?');
    const which = el('p', 'lib-lucky__which', lucky.shuffled ? 'your shuffle · today’s mix is still here for you' : 'today’s mix · a fresh mix every day');
    const actions = el('div', 'lib-lucky__actions');
    const shuffle = el('button', 'lib-lucky__shuffle');
    shuffle.type = 'button';
    shuffle.dataset.lib = 'shuffle';
    shuffle.append(el('span', '', '🎲'), el('span', '', 'shuffle'));
    shuffle.firstChild.setAttribute('aria-hidden', 'true');
    actions.appendChild(shuffle);
    if (lucky.shuffled) {
      const today = el('button', 'lib-lucky__today', 'today’s mix');
      today.type = 'button';
      today.dataset.lib = 'today';
      actions.appendChild(today);
    }
    const grid = emojiGrid(luckyEntries());
    grid.classList.add('lib-lucky__grid');
    return [head, which, grid, actions];
  }

  function collectionContent() {
    if (library.collection === LUCKY_ID) return luckyContent();
    const c = creative.collections.find((x) => x.id === library.collection);
    return [placeHead('explore', c.name, c.note, c.entries.length), emojiGrid(c.entries)];
  }

  function paletteContent() {
    const intro = el('div', 'lib-intro');
    intro.append(el('h2', 'lib-intro__title', 'pick a color'),
      el('p', 'lib-intro__note', 'emoji whose color does most of the talking. it can look a little different on every device.'));
    const palette = el('div', 'lib-palette');
    creative.colors.forEach((c) => {
      const swatch = el('button', 'lib-swatch');
      swatch.type = 'button';
      swatch.dataset.color = c.id;
      swatch.setAttribute('aria-label', `${c.label}: ${c.entries.length} emoji`);
      const chip = el('span', 'lib-swatch__chip');
      chip.style.background = c.swatch;
      chip.dataset.tone = c.id;
      const sample = el('span', 'lib-swatch__sample', (c.samples.length ? c.samples : c.entries).slice(0, 3).map((e) => e.emoji).join(''));
      swatch.append(chip, el('span', 'lib-swatch__label', c.label), sample);
      [...swatch.children].forEach((child) => child.setAttribute('aria-hidden', 'true'));
      palette.appendChild(swatch);
    });
    return [intro, palette];
  }

  function colorContent() {
    const c = creative.colors.find((x) => x.id === library.color);
    return [placeHead('', c.label, '', c.entries.length), emojiGrid(c.entries)];
  }

  function personalContent(kind) {
    const list = kind === 'favorites' ? favorites : recents;
    const head = placeHead('', kind === 'favorites' ? 'favorites' : 'recently used',
      kind === 'favorites' ? 'hold an emoji (or right-click it) to add or remove' : 'the emoji you last placed or drew with');
    if (!list.length) {
      const hint = el('p', 'picker__hint', kind === 'favorites'
        ? '⭐ nothing here yet. hold any emoji in the library (or right-click it) to keep it here.'
        : '🕘 nothing yet. emoji you place or draw with show up here.');
      return [head, hint];
    }
    return [head, emojiGrid(list.map((emoji) => ({ emoji, name: emojiLabel(emoji) })))];
  }

  function viewContent() {
    switch (library.view) {
      case 'explore': return library.collection ? collectionContent() : exploreContent();
      case 'color': return library.color ? colorContent() : paletteContent();
      case 'favorites': return personalContent('favorites');
      default: return personalContent('recents');
    }
  }

  // the strip under the tabs: switch color without going back
  function renderStrip() {
    const strip = dom.pickerStrip;
    const colors = library.view === 'color' && library.color;
    strip.hidden = !colors;
    if (strip.hidden) return;
    const keepScroll = strip.dataset.kind === library.view ? strip.scrollLeft : 0;
    strip.dataset.kind = library.view;
    strip.setAttribute('aria-label', 'colors');
    strip.textContent = '';
    const back = el('button', 'lib-chip lib-chip--back');
    back.type = 'button';
    back.dataset.lib = 'back';
    back.setAttribute('aria-label', 'all colors');
    back.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M14.5 6 8.5 12l6 6"/></svg>';
    strip.appendChild(back);
    let active = null;
    creative.colors.forEach((item) => {
      const chip = el('button', 'lib-chip');
      chip.type = 'button';
      const on = item.id === library.color;
      chip.setAttribute('aria-pressed', String(on));
      chip.dataset.color = item.id;
      const dot = el('span', 'lib-chip__dot');
      dot.style.background = item.swatch;
      dot.dataset.tone = item.id;
      dot.setAttribute('aria-hidden', 'true');
      chip.append(dot);
      chip.append(el('span', 'lib-chip__label', item.label));
      if (on) active = chip;
      strip.appendChild(chip);
    });
    strip.scrollLeft = keepScroll;
    if (active) {
      // the active one in view, without scrolling anything else
      const left = active.offsetLeft - 8;
      const right = active.offsetLeft + active.offsetWidth + 8;
      if (left < strip.scrollLeft) strip.scrollLeft = left;
      else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth;
    }
  }

  function renderSearchResults(query) {
    dom.pickerStrip.hidden = true;
    dom.pickerCategories.hidden = true;
    dom.pickerAll.hidden = true;
    dom.pickerView.hidden = false;
    const terms = query.split(/\s+/);
    const matches = pickerIndex.filter(({ emoji, name }) =>
      emoji === query || emojiKey(emoji) === emojiKey(query) || terms.every((term) => name.includes(term)));
    const head = placeHead('', matches.length ? `found ${matches.length}` : 'nothing found', '');
    if (!matches.length) {
      dom.pickerView.replaceChildren(head, el('p', 'picker__empty', `no emoji called “${dom.pickerSearch.value.trim()}”. try another word, or browse by color.`));
    } else {
      dom.pickerView.replaceChildren(head, emojiGrid(matches));
      markFavorites(dom.pickerView);
    }
    dom.pickerGrid.scrollTop = 0;
  }

  function renderLibrary() {
    resolveCreative();
    refreshLucky();
    const query = searchQuery();
    dom.picker.dataset.view = library.view;
    dom.picker.dataset.searching = String(Boolean(query));
    dom.pickerTabs.querySelectorAll('[data-view]').forEach((tab) => {
      tab.setAttribute('aria-pressed', String(!query && tab.dataset.view === library.view));
    });
    if (query) {
      renderSearchResults(query);
      return;
    }
    renderStrip();
    const all = library.view === 'all';
    dom.pickerAll.hidden = !all;
    dom.pickerView.hidden = all;
    dom.pickerCategories.hidden = !all;
    if (all) {
      buildAllSections();
      markFavorites(dom.pickerAll);
    } else {
      dom.pickerView.replaceChildren(...viewContent());
      markFavorites(dom.pickerView);
    }
    dom.pickerGrid.scrollTop = library.scroll[viewKey()] || 0;
    if (all) updateActiveCategory();
  }

  // go somewhere in the library (search, if any, is cleared)
  function showLibrary(changes) {
    if (dom.pickerSearch.value) dom.pickerSearch.value = '';
    Object.assign(library, changes);
    queueLibrarySave();
    renderLibrary();
  }

  function onPickerTabClick(event) {
    const tab = event.target.closest('[data-view]');
    if (!tab) return;
    const view = tab.dataset.view;
    const changes = { view };
    // the tab already open (and not searching): back to its overview
    if (view === library.view && !searchQuery()) {
      if (view === 'explore') changes.collection = null;
      if (view === 'color') changes.color = null;
    }
    showLibrary(changes);
  }

  // cards, swatches, chips and back buttons (in the strip or the content)
  function onLibraryChoice(target) {
    const card = target.closest('[data-collection], [data-color], [data-lib]');
    if (!card) return false;
    if (card.dataset.collection) showLibrary({ view: 'explore', collection: card.dataset.collection });
    else if (card.dataset.color) showLibrary({ view: 'color', color: card.dataset.color });
    else if (card.dataset.lib === 'back') {
      if (library.view === 'explore') showLibrary({ collection: null });
      else if (library.view === 'color') showLibrary({ color: null });
    } else if (card.dataset.lib === 'shuffle' || card.dataset.lib === 'today') {
      if (card.dataset.lib === 'shuffle') shuffleLucky();
      else backToTodaysMix();
      renderLibrary();
      const again = dom.pickerView.querySelector(`[data-lib="${'shuffle'}"]`);
      if (again) again.focus({ preventScroll: true });
    }
    return true;
  }

  function onPickerStripClick(event) {
    onLibraryChoice(event.target);
  }

  /* all: the familiar categories, built once */

  function buildAllSections() {
    if (allBuilt) return;
    allBuilt = true;
    const navFragment = document.createDocumentFragment();
    const gridFragment = document.createDocumentFragment();
    EMOJI_CATEGORIES.forEach((category) => {
      const navButton = document.createElement('button');
      navButton.type = 'button';
      navButton.className = 'tool-button picker__category';
      navButton.dataset.category = category.id;
      navButton.setAttribute('aria-label', category.label);
      navButton.innerHTML = '<span class="emoji-icon" aria-hidden="true"></span>';
      navButton.firstChild.textContent = category.icon;
      navFragment.appendChild(navButton);
      const section = el('section', 'picker__section');
      section.dataset.category = category.id;
      section.append(el('h2', 'picker__section-title', category.label), emojiGrid(category.items.map(([emoji, name]) => ({ emoji, name }))));
      gridFragment.appendChild(section);
      pickerSections.push({ id: category.id, section, navButton });
    });
    dom.pickerCategories.appendChild(navFragment);
    dom.pickerAll.appendChild(gridFragment);
  }

  function setActiveCategory(id) {
    pickerSections.forEach(({ id: sectionId, navButton }) => {
      navButton.setAttribute('aria-current', String(sectionId === id));
    });
  }

  function updateActiveCategory() {
    if (!pickerSections.length) return;
    const top = dom.pickerGrid.scrollTop + 8;
    let current = pickerSections[0];
    for (const entry of pickerSections) if (entry.section.offsetTop <= top) current = entry;
    setActiveCategory(current.id);
  }

  function onPickerCategoryClick(event) {
    const button = event.target.closest('[data-category]');
    if (!button) return;
    const entry = pickerSections.find((s) => s.id === button.dataset.category);
    if (!entry) return;
    dom.pickerGrid.scrollTop = entry.section.offsetTop;
    setActiveCategory(entry.id);
  }

  // every scroll is remembered for the place being looked at (not for
  // search results)
  function onPickerScroll() {
    if (pickerScrollQueued || searchQuery() || dom.picker.hidden) return;
    pickerScrollQueued = true;
    requestAnimationFrame(() => {
      pickerScrollQueued = false;
      if (searchQuery() || dom.picker.hidden || !dom.picker.classList.contains('is-open')) return;
      library.scroll[viewKey()] = Math.round(dom.pickerGrid.scrollTop);
      queueLibrarySave();
      if (library.view === 'all') updateActiveCategory();
    });
  }

  function applyPickerSearch() {
    renderLibrary();
  }

  function onPickerSearchKeyDown(event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      dom.pickerSearch.blur(); // the on-screen keyboard steps aside for the results
    }
  }

  function onPickerGridClick(event) {
    // the press that opened the ⭐ bubble does not also place the emoji
    if (suppressPickerClick) {
      suppressPickerClick = false;
      return;
    }
    if (closeFavoritePop()) return;
    const button = event.target.closest('[data-emoji]');
    if (button) {
      selectMaterial(button.dataset.emoji);
      return;
    }
    onLibraryChoice(event.target);
  }

  /* 12b. favorites and recently used
     ------------------------------------------------------------------------
     preferences of this browser, shared by every project and never part of
     the artwork or its history. favorites: hold an emoji anywhere in the
     library (or right-click it) for ⭐ add / ☆ remove. recents: the last
     emoji actually placed or drawn with on a canvas, newest first, without
     repeats. one list each, for placing and drawing alike.
     ======================================================================== */

  const FAVORITES_KEY = 'moji.favorites';
  const RECENTS_KEY = 'moji.recents';
  const RECENTS_LIMIT = 30;
  const FAVORITES_LIMIT = 200;
  const PICKER_HOLD_MS = 450;
  let favorites = readList(FAVORITES_KEY, FAVORITES_LIMIT);
  let recents = readList(RECENTS_KEY, RECENTS_LIMIT);
  let pickerHold = null;          // { timer, button, x, y }
  let suppressPickerClick = false;
  let favoriteTarget = null;      // the emoji the ⭐ / ☆ bubble is about

  function readList(key, limit) {
    try {
      const value = JSON.parse(window.localStorage.getItem(key) || '[]');
      return Array.isArray(value) ? value.filter((e) => typeof e === 'string' && e.length < 40).slice(0, limit) : [];
    } catch (error) {
      return [];
    }
  }

  function writeList(key, list) {
    try { window.localStorage.setItem(key, JSON.stringify(list)); } catch (error) { /* a preference; not worth a message */ }
  }

  function emojiLabel(emoji) {
    const name = emojiName(emoji);
    return name === 'emoji' ? emoji : name;
  }

  // favorites or recents changed: the open list follows (scroll kept)
  function renderPersonalSections() {
    if (openPanel !== 'picker' || searchQuery()) {
      if (openPanel === 'picker') markFavorites();
      return;
    }
    if (library.view === 'favorites' || library.view === 'recents') {
      library.scroll[viewKey()] = Math.round(dom.pickerGrid.scrollTop);
      renderLibrary();
    } else markFavorites();
  }

  // the small ⭐ on every copy of a favorite emoji in the library
  function markFavorites(root = dom.pickerGrid) {
    const set = new Set(favorites);
    root.querySelectorAll('.picker__emoji').forEach((button) => {
      const on = set.has(button.dataset.emoji);
      if ((button.dataset.favorite === 'true') !== on) button.dataset.favorite = String(on);
    });
  }

  function toggleFavorite(emoji) {
    favorites = favorites.includes(emoji)
      ? favorites.filter((e) => e !== emoji)
      : [emoji, ...favorites].slice(0, FAVORITES_LIMIT);
    writeList(FAVORITES_KEY, favorites);
    renderPersonalSections();
  }

  // called only when an emoji has really been placed on the canvas
  function noteRecent(emoji) {
    recents = [emoji, ...recents.filter((e) => e !== emoji)].slice(0, RECENTS_LIMIT);
    writeList(RECENTS_KEY, recents);
    renderPersonalSections();
  }

  // hold on an emoji (touch or pen): the ⭐ / ☆ bubble, and that press then
  // never places the emoji. moving or scrolling cancels the hold.
  function onPickerPointerDown(event) {
    const button = event.target.closest('.picker__emoji');
    if (!button || event.pointerType === 'mouse') return;
    cancelPickerHold();
    pickerHold = {
      button,
      x: event.clientX,
      y: event.clientY,
      timer: setTimeout(() => {
        pickerHold = null;
        suppressPickerClick = true;
        openFavoritePop(button);
      }, PICKER_HOLD_MS),
    };
  }

  function onPickerPointerMove(event) {
    if (pickerHold && Math.hypot(event.clientX - pickerHold.x, event.clientY - pickerHold.y) > TAP_SLOP) cancelPickerHold();
  }

  function cancelPickerHold() {
    if (pickerHold) clearTimeout(pickerHold.timer);
    pickerHold = null;
  }

  // right-click (desktop), and the long-press menu some browsers send: the
  // same bubble instead of the browser's own menu
  function onPickerContextMenu(event) {
    const button = event.target.closest('.picker__emoji');
    if (!button) return;
    event.preventDefault();
    cancelPickerHold();
    if (favoriteTarget !== button.dataset.emoji) openFavoritePop(button);
  }

  function openFavoritePop(button) {
    favoriteTarget = button.dataset.emoji;
    const isFavorite = favorites.includes(favoriteTarget);
    dom.favoriteButton.textContent = isFavorite ? '☆ remove from favorites' : '⭐ add to favorites';
    dom.favoriteButton.setAttribute('aria-label', `${isFavorite ? 'remove from' : 'add to'} favorites: ${button.getAttribute('aria-label')}`);
    dom.favoritePop.hidden = false;
    const pop = dom.favoritePop.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    const margin = 8;
    const x = Math.min(Math.max(box.left + box.width / 2 - pop.width / 2, margin), window.innerWidth - pop.width - margin);
    const y = box.top - pop.height - 6 >= margin ? box.top - pop.height - 6 : box.bottom + 6;
    dom.favoritePop.style.left = Math.round(x) + 'px';
    dom.favoritePop.style.top = Math.round(y) + 'px';
    showAnimated(dom.favoritePop);
  }

  function closeFavoritePop() {
    if (!favoriteTarget) return false;
    favoriteTarget = null;
    hideAnimated(dom.favoritePop);
    return true;
  }

  function onFavoriteButtonClick() {
    if (favoriteTarget) toggleFavorite(favoriteTarget);
    closeFavoritePop();
  }

  // opens where it was left (see 12); placing or drawing continues with
  // whatever is chosen, with no extra step
  function openPicker(opener = null) {
    if (openPanel === 'picker') return;
    closePanel();
    const active = document.activeElement;
    // safari doesn't focus a tapped button, so the caller may name it
    pickerOpener = active && active !== document.body && !dom.picker.contains(active) ? active : opener;
    setOpenPanel('picker');
    setPickerSize('compact');
    // the open toolbox would sit on the library (the intro keeps it open:
    // it points at the toolbox while the first emoji is chosen)
    if (!tour.step && dom.tools.dataset.expanded === 'true') setToolsExpanded(false);
    showAnimated(dom.picker);
    renderLibrary();
    dom.picker.focus({ preventScroll: true });
    frameBesideLibrary();
  }

  // wide screens: the library stands at the side (css), so the view slides
  // the canvas into the space beside it while browsing, and back afterwards
  // (unless you moved the view yourself meanwhile). only the view changes;
  // the artwork, its position and its history never do.
  const librarySideQuery = window.matchMedia('(min-width: 900px) and (min-height: 560px)');
  let libraryView = null; // { saved, target } while the view was moved for the library

  function frameBesideLibrary() {
    libraryView = null;
    if (!librarySideQuery.matches) return;
    const canvas = scene().canvas;
    const panelLeft = viewportWidth - dom.picker.offsetWidth - parseFloat(getComputedStyle(dom.picker).right || '0');
    const area = { left: 16, right: panelLeft - 16, top: topControlsBottom() + 12, bottom: dom.timelineBar.offsetTop - 12 };
    if (area.right - area.left < 160 || area.bottom - area.top < 160) return;
    const half = { w: (canvas.width / 2) * view.scale, h: (canvas.height / 2) * view.scale };
    if (view.tx + half.w <= area.right + 1) return; // already clear of it
    const scale = Math.min(view.scale, (area.right - area.left) / canvas.width, (area.bottom - area.top) / canvas.height);
    const target = { scale, tx: (area.left + area.right) / 2, ty: (area.top + area.bottom) / 2 };
    libraryView = { saved: { scale: view.scale, tx: view.tx, ty: view.ty }, target };
    glideViewTo(target);
  }

  function restoreAfterLibrary() {
    if (!libraryView) return;
    const { saved, target } = libraryView;
    libraryView = null;
    const untouched = Math.abs(view.scale - target.scale) < 1e-6 && Math.abs(view.tx - target.tx) < 0.5 && Math.abs(view.ty - target.ty) < 0.5;
    if (untouched || viewAnimation) glideViewTo(saved);
  }

  // closing: the search is let go, where you were is kept, and keyboard
  // focus goes back to what opened the library (if it is still showing)
  function onPickerClosed() {
    restoreAfterLibrary();
    dom.picker.classList.remove('is-dragging');
    dom.picker.style.removeProperty('--drag-y');
    if (dom.pickerSearch.value) dom.pickerSearch.value = '';
    saveLibraryState();
    const active = document.activeElement;
    if (active && dom.picker.contains(active)) {
      const opener = pickerOpener;
      // the toolbox folded away while browsing: its 🎨 instead
      if (opener && dom.toolsRow.contains(opener) && dom.tools.dataset.expanded !== 'true') dom.toolsAnchor.focus({ preventScroll: true });
      else if (opener && opener.isConnected && opener.getClientRects().length && !opener.closest('[inert]')) opener.focus({ preventScroll: true });
      else active.blur();
      if (document.activeElement === active) active.blur();
    }
    pickerOpener = null;
  }

  // short phones open the library at full height (see the css), so the
  // grabber there only drags it closed: the × button says that to a screen
  // reader, and the grabber leaves the tab order
  const shortScreenQuery = window.matchMedia('(max-height: 660px)');

  function setPickerSize(size) {
    dom.picker.dataset.size = size;
    dom.pickerGrabber.setAttribute('aria-label',
      size === 'expanded' ? 'make the emoji library shorter' : 'make the emoji library taller');
    const onlyDrags = shortScreenQuery.matches;
    dom.pickerGrabber.tabIndex = onlyDrags ? -1 : 0;
    dom.pickerGrabber.toggleAttribute('aria-hidden', onlyDrags);
  }

  // grabber: tap toggles size; drag up expands, drag down shrinks or closes
  function setupPickerGrabber() {
    // back from another app after midnight: today's lucky draw, not yesterday's
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      if (refreshLucky() && openPanel === 'picker' && library.view === 'explore' && !searchQuery()) renderLibrary();
    });
    let startY = null;
    let dragged = false;

    // only the header's empty parts and the grabber drag the sheet: the
    // search field, tabs, strips, close button and the scrolling emoji never do
    const draggable = () => !librarySideQuery.matches;
    const settle = () => {
      dom.picker.classList.remove('is-dragging');
      dom.picker.style.transform = '';
    };

    dom.pickerHeader.addEventListener('pointerdown', (event) => {
      if (!draggable() || event.target.closest('input, button:not(.picker__grabber), .picker__tabs, .picker__strip, .picker__categories')) return;
      startY = event.clientY;
      dragged = false;
      try { dom.pickerHeader.setPointerCapture(event.pointerId); } catch (e) { /* synthetic pointer */ }
    });

    dom.pickerHeader.addEventListener('pointermove', (event) => {
      if (startY === null) return;
      const dy = event.clientY - startY;
      if (Math.abs(dy) > TAP_SLOP) dragged = true;
      // downward the sheet follows the finger; upward it only grows on release
      if (dragged && dy > 0 && !reducedMotion.matches) {
        dom.picker.classList.add('is-dragging');
        dom.picker.style.transform = `translateY(${dy}px)`;
      }
    });

    const finish = (event) => {
      if (startY === null) return;
      const dy = event.clientY - startY;
      startY = null;
      settle();
      if (!dragged) return;
      if (dy < -30) setPickerSize('expanded');
      else if (dy > 60) {
        if (dom.picker.dataset.size === 'expanded' && !shortScreenQuery.matches && dy < dom.picker.offsetHeight * 0.45) setPickerSize('compact');
        else closePanel();
      }
    };
    dom.pickerHeader.addEventListener('pointerup', finish);
    dom.pickerHeader.addEventListener('pointercancel', () => {
      startY = null;
      settle();
    });
    dom.picker.querySelector('.picker__close').addEventListener('click', () => closePanel());

    dom.pickerGrabber.addEventListener('click', () => {
      if (dragged) {
        dragged = false;
        return;
      }
      setPickerSize(dom.picker.dataset.size === 'expanded' ? 'compact' : 'expanded');
    });
  }


  /* 13. export
     ------------------------------------------------------------------------
     💌 renders the png straight from the document model at the canvas's own
     pixel dimensions, independent of zoom, and hands it to the browser's
     download. no preview, no dialog. only the canvas area is drawn, so the
     grid, the interface and anything outside the canvas are excluded, and
     objects crossing the edge are cropped.
     ======================================================================== */

  let exporting = false;

  // the one artwork renderer for everything that leaves the editor: the png
  // export, gallery thumbnails and gif frames. it draws a state ({ canvas,
  // objects }) into ctx at `scale` artwork px per output px: the background
  // (left clear when transparent; the checkerboard is an editing aid only),
  // then every visible emoji in stacking order, cropped to the canvas.
  function renderArtwork(ctx, state, scale) {
    const { width, height, background } = state.canvas;
    const w = Math.round(width * scale);
    const h = Math.round(height * scale);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (background !== TRANSPARENT) {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    for (const object of state.objects) {
      if (object.hidden) continue; // hidden layers never export
      const px = object.size * scale;
      const cx = (object.x + width / 2) * scale;
      const cy = (object.y + height / 2) * scale;
      if (cx + px < 0 || cx - px > w || cy + px < 0 || cy - px > h) continue;
      drawEmoji(ctx, object, cx, cy, px);
    }
    ctx.restore();
  }

  function renderArtworkBlob(state, scale) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(state.canvas.width * scale));
    canvas.height = Math.max(1, Math.round(state.canvas.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return Promise.resolve(null);
    renderArtwork(ctx, state, scale);
    return new Promise((resolve) => {
      try {
        canvas.toBlob(resolve, 'image/png');
      } catch (error) {
        resolve(null);
      }
    });
  }

  // the png keeps full alpha: a transparent canvas exports transparent
  function renderExport() {
    return renderArtworkBlob(doc, 1);
  }

  function exportFileName() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `moji-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
      `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`;
  }

  function exportPng() {
    if (exporting) return;
    exporting = true;
    dom.exportTool.setAttribute('aria-busy', 'true');

    renderExport()
      .then((blob) => {
        if (!blob) throw new Error('png encoding failed');
        const name = exportFileName();
        downloadBlob(blob, name);
        offerPngShare(blob, name);
      })
      .catch(() => {
        showToast('export failed on this device');
      })
      .finally(() => {
        exporting = false;
        dom.exportTool.removeAttribute('aria-busy');
      });
  }


  // 💌 export: a small menu under the toolbox. 🖼️ png is the same immediate
  // png export as before; 🎞️ gif opens the timeline's animation range (the
  // gif is made from history there); 📄 .moji downloads the open project.
  function openExportMenu() {
    closePanel();
    closeObjectMenu();
    setOpenPanel('export');
    dom.exportTool.setAttribute('aria-expanded', 'true');
    showAnimated(dom.exportMenu);
    const tools = dom.tools.getBoundingClientRect();
    const width = dom.exportMenu.offsetWidth;
    const x = Math.min(Math.max(tools.right - width, 8), viewportWidth - width - 8);
    dom.exportMenu.style.left = Math.round(x) + 'px';
    dom.exportMenu.style.top = Math.round(tools.bottom + 8) + 'px';
  }

  function onExportMenuClick(event) {
    const button = event.target.closest('[data-export]');
    if (!button) return;
    const kind = button.dataset.export;
    closePanel();
    if (kind === 'png') {
      exportPng();
    } else if (kind === 'moji') {
      exportCurrentMoji();
    } else if (kind === 'animation') {
      openAnimate('export');
    }
  }

  // the download always happens; where the browser can share files, a chip
  // offers the share sheet too for a few seconds (photos, messages…). the
  // sheet decides where it goes; opening it saves nothing by itself.
  const SHARE_CHIP_MS = 6000;
  let shareChipTimer = null;
  let shareChipFile = null;

  function offerPngShare(blob, name) {
    let file = null;
    try {
      file = new File([blob], name, { type: 'image/png' });
      if (!(navigator.share && navigator.canShare && navigator.canShare({ files: [file] }))) return;
    } catch (error) {
      return;
    }
    shareChipFile = file;
    showAnimated(dom.shareChip);
    clearTimeout(shareChipTimer);
    shareChipTimer = setTimeout(hideShareChip, SHARE_CHIP_MS);
  }

  function hideShareChip() {
    clearTimeout(shareChipTimer);
    shareChipFile = null;
    hideAnimated(dom.shareChip);
  }

  async function onShareChipClick() {
    const file = shareChipFile;
    hideShareChip();
    if (!file) return;
    try {
      await navigator.share({ files: [file], title: 'moji' });
    } catch (error) {
      if (!error || error.name !== 'AbortError') showToast('sharing is not available here; the png was downloaded');
    }
  }


  /* 14. stage input
     ------------------------------------------------------------------------
     all positions are stage-relative (stagePoint), the same coordinates the
     renderer uses, so selection and editing stay aligned on iphone.

     touch
     - tap an emoji: select it; tap the selection again for its bubble.
       tap empty space: deselect (it never places, except while adding).
     - drag an emoji: select it and move it, in one gesture (selected or
       not, adding or not). drag empty space: pan the view.
     - hold where emoji overlap: the overlap chooser.
     - while editing: drag the selection to move it, drag the corner handle
       to resize, the top handle to rotate, or use two fingers on it to do
       both. tap the selection to open its menu.
     - rest one finger on empty space and tap emoji with another finger to
       add or remove them from the selection.
     - two fingers anywhere else: pan and pinch-zoom the canvas.
     desktop
     - click selects, shift-click adds or removes, drag an emoji to move
       it, drag with the left or middle button on empty space to pan,
       right-click for the overlap chooser or the bubble, wheel to zoom.
     ➕ keeps its own tap behavior (place).
     while the timeline is open, the canvas can be navigated but not edited.
     ======================================================================== */

  const pointers = new Map();
  let gesture = null;
  let longPressTimer = null;

  function pointerPair() {
    const [a, b] = [...pointers.values()];
    return {
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
      distance: Math.hypot(a.x - b.x, a.y - b.y),
      angle: Math.atan2(b.y - a.y, b.x - a.x),
    };
  }

  function movedBeyondSlop(pointer) {
    return Math.hypot(pointer.x - pointer.startX, pointer.y - pointer.startY) > TAP_SLOP;
  }

  function cancelLongPress() {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }

  // pressing and holding where several emoji overlap opens the overlap
  // chooser (nothing moves, nothing is placed, the bubble stays shut). on a
  // single unselected emoji it selects it, and moving on drags it (as
  // before); on a single selected one it does nothing
  function startLongPress() {
    cancelLongPress();
    longPressTimer = setTimeout(() => {
      longPressTimer = null;
      if (!gesture || !['press-object', 'on-selection', 'press-empty'].includes(gesture.kind) || pointers.size !== 1) return;
      const units = unitsOf(gesture.hits);
      const tick = () => {
        // a light tick where supported (only after the page has had a real tap)
        const activation = navigator.userActivation;
        if (navigator.vibrate && (!activation || activation.hasBeenActive)) navigator.vibrate(8);
      };
      // holding still on empty space: the lasso, drawing from here
      if (gesture.kind === 'press-empty') {
        if (mode === 'idle' && startLasso()) {
          gesture.kind = 'lasso';
          gesture.hits = [];
          lasso.stroke = { points: [screenToWorld(gesture.startX, gesture.startY)] };
          tick();
        }
        return;
      }
      if (units.length > 1) {
        if (mode !== 'idle') finishPlacing(); // adding ends: choosing is editing
        gesture.kind = 'chooser';
        openOverlapMenu(units, gesture.startX, gesture.startY);
        tick();
        return;
      }
      if (gesture.kind === 'on-selection') {
        gesture.held = true; // its release doesn't open the bubble
        return;
      }
      setSelection(unitIds(units[0]));
      lastTap = null;
      gesture.kind = 'long-pressed';
      tick();
    }, LONG_PRESS_MS);
  }

  // one representative per unit (an emoji, or a group), front to back
  function unitsOf(hits) {
    const seen = new Set();
    return hits.filter((o) => {
      const key = unitKey(o);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function onStagePointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0 && event.button !== 1) return;
    // typing a number in the adjust sheet: a touch on the canvas just
    // finishes the number (and lets the keyboard go); it starts nothing
    const typing = document.activeElement;
    if (typing && typing.classList && typing.classList.contains('adjust-range__number')) {
      typing.blur();
      event.preventDefault();
      return;
    }
    try { dom.stage.setPointerCapture(event.pointerId); } catch (e) { /* synthetic pointer */ }

    cancelViewAnimation();
    measureStage();
    noteInputType(event.pointerType);
    const p = stagePoint(event);
    const first = pointers.size === 0;
    pointers.set(event.pointerId, { x: p.x, y: p.y, startX: p.x, startY: p.y, downAt: performance.now() });

    if (first) {
      const onSelection = selection.editing && pointInFrame(p.x, p.y);
      // a tap that only closes a panel, the layers, the overlap chooser or
      // the bubble does nothing else: no placing, selecting or drawing
      // (a drag that starts this way only pans the view)
      const closed = closePanel() || closeLayersPanel() || closeOverlapMenu() ||
        (!onSelection && closeObjectMenu());
      gesture = {
        kind: 'pending',
        primaryId: event.pointerId,
        mouse: event.pointerType === 'mouse',
        shift: event.shiftKey,
        startX: p.x,
        startY: p.y,
        suppressed: closed || event.button !== 0,
        hits: [],
        pair: null,
        candidates: null,
        multiDone: false,
      };

      if (timeline.open || event.button === 1 || closed) {
        gesture.kind = 'navigate';
        // a plain tap outside the open timeline closes it (drags still pan)
        gesture.closesTimeline = timeline.open && !closed;
        return;
      }
      // a preview being adjusted: its handles move, anything else only
      // navigates (taps never select or place meanwhile)
      // 0.1.0: one finger pans too (two fingers pan and zoom), so a line
      // or a dot that has gone off screen can be followed and brought
      // back; navigating never changes the preview's settings
      if (preview.kind) {
        const previewHandle = previewHandleAt(p);
        if (previewHandle) {
          gesture.kind = 'preview-handle';
          preview.handle = previewHandle;
          gesture.previewBefore = { ...preview.state };
          requestRender();
        } else {
          gesture.kind = 'navigate';
          gesture.panOne = true;
        }
        return;
      }
      // lassoing: one finger (or the mouse) draws a loop, over emoji too;
      // nothing moves. a tap (no loop) adds or removes what it lands on
      if (lasso.active) {
        gesture.kind = 'lasso';
        gesture.hits = hitTestAll(p.x, p.y);
        lasso.stroke = { points: [screenToWorld(p.x, p.y)] };
        return;
      }
      // drawing: every stroke draws, over emoji too. what was under the
      // finger is kept: a tap there (no stroke) selects it instead
      if (mode === 'draw') {
        gesture.kind = 'draw-stroke';
        gesture.hits = hitTestAll(p.x, p.y);
        beginStroke(p);
        return;
      }
      // adding: nothing is selected, so an emoji under the finger is a
      // 'press-object' (a tap or drag ends adding) and empty space places
      const handle = hitHandle(p.x, p.y);
      if (handle) {
        beginHandleGesture(handle, p);
        return;
      }
      // the selection comes first, even where other emoji cover it: a tap
      // on it opens its bubble, a drag moves it. then any other emoji (a
      // tap selects it), then empty space inside a multiple selection's
      // outline (the whole selection), then empty space. holding where
      // several emoji overlap opens the overlap chooser
      gesture.hits = hitTestAll(p.x, p.y);
      if (gesture.hits.some((o) => selection.ids.has(o.id))) gesture.kind = 'on-selection';
      else if (gesture.hits.length) gesture.kind = 'press-object';
      else if (onSelection) gesture.kind = 'on-selection';
      else gesture.kind = 'press-empty';
      // (holding still on empty space starts the lasso: see startLongPress)
      if (gesture.hits.length || (gesture.kind === 'press-empty' && mode === 'idle' && !tour.step)) startLongPress();
      return;
    }

    if (!gesture) return;
    cancelLongPress();
    gesture.closesTimeline = false; // two fingers zoom; never a closing tap
    // a second finger: the stroke (or handle drag, or the lasso's loop)
    // gives way to zooming
    if (gesture.kind === 'draw-stroke') discardStroke();
    if (gesture.kind === 'lasso') {
      lasso.stroke = null;
      requestRender();
    }
    // a second finger means navigating, not adjusting: the handle goes
    // back to where this gesture found it
    if (gesture.kind === 'preview-handle') {
      preview.handle = null;
      if (gesture.previewBefore && preview.state) {
        Object.assign(preview.state, gesture.previewBefore);
        refreshPreview();
      }
    }

    // a resting first finger on empty space + taps with another finger
    // builds a multiple selection
    const primary = pointers.get(gesture.primaryId);
    if ((gesture.kind === 'press-empty' || gesture.kind === 'multi') && !gesture.mouse &&
        mode === 'idle' && !lasso.active && primary && !movedBeyondSlop(primary)) {
      gesture.kind = 'multi';
      gesture.candidates = gesture.candidates || new Map();
      gesture.candidates.set(event.pointerId, { x: p.x, y: p.y, downAt: performance.now() });
      return;
    }

    // two fingers on an active selection transform it
    const onSelected = gesture.kind === 'press-object' && gesture.hits.some((o) => selection.ids.has(o.id));
    hideTrash(); // a second finger: no longer a plain move
    if (pointers.size === 2 && selection.editing && !lasso.active &&
        (onSelected || ['on-selection', 'long-pressed', 'drag'].includes(gesture.kind) ||
         (gesture.kind !== 'navigate' && pointInFrame(pointerPair().midX, pointerPair().midY, 40)))) {
      if (!transform) beginTransform();
      else rebaseTransform();
      gesture.kind = 'pinch-transform';
      gesture.pair = pointerPair();
      return;
    }

    // otherwise: canvas navigation
    if (transform) endTransform();
    gesture.kind = 'navigate';
    gesture.pair = pointers.size >= 2 ? pointerPair() : null;
  }

  function beginHandleGesture(handle, p) {
    if (!beginTransform()) return;
    const center = worldToScreen(selection.frame.cx, selection.frame.cy);
    gesture.kind = handle;
    gesture.center = center;
    gesture.startDistance = Math.max(1, Math.hypot(p.x - center.x, p.y - center.y));
    gesture.startAngle = Math.atan2(p.y - center.y, p.x - center.x);
  }

  function onStagePointerMove(event) {
    const pointer = pointers.get(event.pointerId);
    if (!pointer || !gesture) return;
    const lastX = pointer.x;
    const lastY = pointer.y;
    const p = stagePoint(event);
    pointer.x = p.x;
    pointer.y = p.y;
    const isPrimary = event.pointerId === gesture.primaryId;
    const moved = movedBeyondSlop(pointer);

    switch (gesture.kind) {
      case 'press-object':
        // an emoji that is already selected moves at once, without a long
        // press; the press never changes the selection, so a lower emoji
        // reached by cycling stays the one that moves
        if (isPrimary && moved) {
          cancelLongPress();
          // dragging an emoji (or group) that isn't selected selects and
          // moves it in the same gesture, while adding or not (selecting
          // ends adding). shift-drag with a mouse still pans
          const grabbed = gesture.hits.some((o) => selection.ids.has(o.id));
          if (!gesture.shift && !grabbed) setSelection(unitIds(gesture.hits[0]));
          if (!gesture.shift && gesture.hits.some((o) => selection.ids.has(o.id)) && beginTransform()) {
            gesture.kind = 'drag';
            dragTo(pointer);
            updateTrash(pointer);
          } else {
            gesture.kind = mode === 'idle' ? 'pan' : 'idle-move';
          }
        }
        break;
      case 'draw-stroke':
        if (isPrimary) {
          // once the finger has travelled, it is a stroke for good, even
          // if it comes back to where it began (a closed shape)
          if (moved) gesture.travelled = true;
          extendStroke(p);
        }
        break;
      case 'preview-handle':
        if (isPrimary) dragPreviewHandle(p);
        break;
      case 'lasso':
        if (isPrimary && lasso.stroke) {
          if (moved) gesture.travelled = true;
          extendLasso(p);
        }
        break;
      case 'press-empty':
        // dragging empty space pans the view (one finger too) outside the
        // creative tools; while adding it does nothing (and never places)
        if (isPrimary && moved) {
          cancelLongPress();
          if (mode === 'idle') {
            gesture.kind = 'pan';
            panBy(p.x - pointer.startX, p.y - pointer.startY);
          } else gesture.kind = 'idle-move';
        }
        break;
      case 'navigate':
        if (pointers.size >= 2) navigateWithPair();
        else if ((gesture.mouse || gesture.panOne) && isPrimary && moved) panBy(p.x - lastX, p.y - lastY);
        break;
      case 'pan':
        panBy(p.x - lastX, p.y - lastY);
        break;
      case 'on-selection':
      case 'long-pressed':
        if (isPrimary && moved) {
          cancelLongPress();
          if (beginTransform()) {
            gesture.kind = 'drag';
            dragTo(pointer);
          }
        }
        break;
      case 'drag':
        if (isPrimary) {
          dragTo(pointer);
          updateTrash(pointer);
        }
        break;
      case 'scale': {
        const d = Math.hypot(p.x - gesture.center.x, p.y - gesture.center.y);
        applyTransform(0, 0, d / gesture.startDistance, 0);
        break;
      }
      case 'rotate': {
        const a = Math.atan2(p.y - gesture.center.y, p.x - gesture.center.x);
        applyTransform(0, 0, 1, a - gesture.startAngle, { turn: true });
        break;
      }
      case 'pinch-transform':
        if (pointers.size >= 2) {
          const pair = pointerPair();
          const start = gesture.pair;
          applyTransform(
            (pair.midX - start.midX) / view.scale,
            (pair.midY - start.midY) / view.scale,
            start.distance > 0 ? pair.distance / start.distance : 1,
            pair.angle - start.angle,
            { move: true, turn: true }
          );
        }
        break;
      case 'multi': {
        // fingers that travel turn the gesture back into navigation
        const candidate = gesture.candidates && gesture.candidates.get(event.pointerId);
        const travelled = candidate ? Math.hypot(p.x - candidate.x, p.y - candidate.y) > TAP_SLOP : moved;
        if (travelled && pointers.size >= 2) {
          gesture.kind = 'navigate';
          gesture.candidates = null;
          gesture.pair = pointerPair();
        }
        break;
      }
      default:
        break;
    }
  }

  function dragTo(pointer) {
    applyTransform(
      (pointer.x - pointer.startX) / view.scale,
      (pointer.y - pointer.startY) / view.scale,
      1,
      0,
      { move: true }
    );
  }

  function navigateWithPair() {
    const pair = pointerPair();
    const previous = gesture.pair || pair;
    if (previous.distance > 0) zoomAt(previous.midX, previous.midY, pair.distance / previous.distance);
    panBy(pair.midX - previous.midX, pair.midY - previous.midY);
    gesture.pair = pair;
  }

  function cancelStagePointer(id) {
    const pointer = pointers.get(id);
    if (!pointer) return;
    try { dom.stage.releasePointerCapture(id); } catch (e) { /* already released */ }
    onStagePointerEnd({ pointerId: id, type: 'pointercancel', clientX: pointer.x + stageLeft, clientY: pointer.y + stageTop });
  }

  function cancelActiveGestures() {
    Array.from(pointers.keys()).forEach(cancelStagePointer);
    if (layers.drag) cancelLayerDrag();
    cancelPickerHold();
    if (scrubStop) scrubStop();
  }

  function onStagePointerEnd(event) {
    const pointer = pointers.get(event.pointerId);
    if (!pointer) return;
    pointers.delete(event.pointerId);
    if (!gesture) return;
    const p = stagePoint(event);

    // a quick second-finger tap during the multiple-selection gesture
    if (gesture.kind === 'multi' && event.pointerId !== gesture.primaryId) {
      const candidate = gesture.candidates && gesture.candidates.get(event.pointerId);
      if (candidate && event.type === 'pointerup' &&
          Math.hypot(p.x - candidate.x, p.y - candidate.y) <= TAP_SLOP &&
          performance.now() - candidate.downAt <= MULTI_TAP_MS) {
        const hit = hitTest(p.x, p.y);
        if (hit) {
          toggleUnit(hit);
          gesture.multiDone = true;
        }
      }
      if (gesture.candidates) gesture.candidates.delete(event.pointerId);
      if (pointers.size > 0) return;
    }

    if (pointers.size > 0) {
      if (gesture.kind === 'pinch-transform') {
        // one finger left: the gesture ends here (one history step)
        endTransform();
        gesture.kind = 'done';
      } else if (gesture.kind === 'navigate') {
        gesture.pair = pointers.size >= 2 ? pointerPair() : null;
      }
      return;
    }

    cancelLongPress();
    const tap = event.type === 'pointerup' && !gesture.suppressed &&
      event.pointerId === gesture.primaryId && !movedBeyondSlop(pointer);

    switch (gesture.kind) {
      case 'navigate':
        if (tap && gesture.closesTimeline && timeline.open) closeTimeline();
        break;
      case 'draw-stroke':
        // a tap on an emoji (the finger never travelled) ends drawing and
        // selects it;
        // released after a stroke: the emoji go along it (a cancelled
        // stroke leaves nothing)
        if (tap && !gesture.travelled && gesture.hits.length) {
          discardStroke();
          handleObjectTap(gesture.hits, gesture.shift);
        } else endStroke(event.type === 'pointerup' && event.pointerId === gesture.primaryId);
        break;
      case 'preview-handle':
        preview.handle = null;
        requestRender();
        break;
      case 'lasso':
        // a tap: what it lands on joins or leaves the selection. a loop
        // that ends properly selects; an interrupted one leaves nothing
        if (tap && !gesture.travelled) {
          lasso.stroke = null;
          if (gesture.hits.length) toggleUnit(gesture.hits[0]);
          else requestRender();
        } else if (event.type === 'pointerup' && event.pointerId === gesture.primaryId && gesture.travelled) closeLasso();
        else {
          lasso.stroke = null;
          requestRender();
        }
        break;
      case 'press-object':
        if (tap) handleObjectTap(gesture.hits, gesture.shift);
        break;
      case 'press-empty':
        if (tap && !gesture.shift) {
          if (mode === 'place') {
            // adding: empty space places one more, every time
            if (tourGuardsFirstEmoji()) showCaption('drag the emoji itself to move it', dom.placerEmoji);
            else placeOnEmptyTap(p.x, p.y);
          } else {
            // outside adding, empty space only ever deselects: nothing is
            // placed, however many taps (➕ starts adding again)
            clearSelection();
          }
        }
        break;
      case 'multi':
        if (tap && !gesture.multiDone) clearSelection();
        break;
      case 'on-selection':
        if (tap && !gesture.held) {
          if (gesture.shift) {
            const hit = hitTest(p.x, p.y);
            if (hit) toggleUnit(hit);
          } else if (menuOpen) closeObjectMenu();
          else openObjectMenu();
        }
        break;
      case 'drag':
        // released over the 🗑️: deleted (one step, from where it was before
        // the drag); anywhere else, or cancelled: an ordinary move
        if (event.type === 'pointerup' && trash.armed) dropOnTrash();
        else endTransform();
        break;
      case 'scale':
      case 'rotate':
      case 'pinch-transform':
        endTransform();
        break;
      default:
        break;
    }
    hideTrash();
    gesture = null;
  }

  // adding: empty space gets one more of the emoji (nothing is selected, so
  // the next tap places again; touching an emoji ends adding). while the
  // intro asks to move the first emoji, a tap that just misses it places
  // nothing (it would otherwise add a second emoji by accident)
  function tourGuardsFirstEmoji() {
    return tour.step === 3 && doc.objects.some((o) => o.id === tour.objectId);
  }

  function placeOnEmptyTap(sx, sy) {
    const point = screenToWorld(sx, sy);
    if (hiddenByMask(point)) return;
    const object = placeEmoji(placing.emoji, point.x, point.y);
    placing.lastId = object.id;
  }

  // outside the canvas while its mask hides the workspace: an emoji placed
  // there would be invisible (and out of reach), so nothing is placed
  function hiddenByMask(point) {
    const c = doc.canvas;
    return outsideAlpha <= 0.01 && (Math.abs(point.x) > c.width / 2 || Math.abs(point.y) > c.height / 2);
  }

  // a tap on an emoji that isn't selected selects it (the top one under the
  // finger; a group as a whole). a tap on the selection itself opens its
  // bubble (see 'on-selection'); covered emoji are reached by holding (or
  // right-clicking) for the overlap chooser. nothing ever moves on a tap
  function handleObjectTap(hits, shift) {
    if (shift) {
      toggleUnit(hits[0]);
      return;
    }
    closeObjectMenu();
    setSelection(unitIds(hits[0]));
  }

  function onStageWheel(event) {
    event.preventDefault();
    cancelViewAnimation();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewportHeight : 1;
    // purely horizontal scrolling has no zoom meaning; ignore it
    const delta = (Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : 0) * unit;
    if (!delta) return;
    measureStage();
    const p = stagePoint(event);

    if (event.ctrlKey || event.metaKey) {
      // trackpad pinch (browsers report it as ctrl + wheel), or ctrl/⌘ + wheel
      const step = Math.max(-60, Math.min(60, delta));
      zoomAt(p.x, p.y, Math.exp(-step * PINCH_ZOOM_SPEED));
    } else {
      // mouse wheel or trackpad scroll: one consistent behavior, zoom
      const step = Math.max(-120, Math.min(120, delta));
      zoomAt(p.x, p.y, Math.exp(-step * WHEEL_ZOOM_SPEED));
    }
  }


  /* 15. keyboard and global guards
     ======================================================================== */

  // delete or backspace deletes the selection (like 🗑️ in the menu): one
  // undo step. typing in a field keeps their usual meaning.
  function onDeleteKey(event) {
    if (event.key !== 'Delete' && event.key !== 'Backspace') return false;
    if (event.metaKey || event.ctrlKey || event.altKey) return false;
    const target = event.target;
    if (target && target.closest && target.closest('input, textarea, [contenteditable="true"]')) return false;
    if (timeline.open || layers.drag || transform || selection.ids.size === 0) return false;
    event.preventDefault();
    closeObjectMenu();
    deleteSelection();
    return true;
  }

  // ⌘/ctrl + c copies the selection, + v pastes it, + d duplicates it.
  // typing in a field keeps the browser's own copy and paste.
  // a field where text is typed keeps the system's own shortcuts (undo and
  // redo of the typing included); sliders and buttons do not count
  const TEXT_INPUT_TYPES = ['text', 'search', 'number', 'email', 'url', 'tel', 'password'];
  function isTextField(target) {
    if (!target || !target.closest) return false;
    if (target.closest('textarea, [contenteditable=""], [contenteditable="true"]')) return true;
    return target.tagName === 'INPUT' && TEXT_INPUT_TYPES.includes((target.type || 'text').toLowerCase());
  }

  // the letter pressed, on any keyboard layout (event.code is the key's
  // place, for layouts whose z is not a latin z)
  function shortcutKey(event) {
    const key = (event.key || '').toLowerCase();
    if (/^[a-z]$/.test(key)) return key;
    const match = /^Key([A-Z])$/.exec(event.code || '');
    return match ? match[1].toLowerCase() : key;
  }

  /* undo and redo from the keyboard (0.0.6)
     macos: ⌘Z undo, ⇧⌘Z redo. windows and linux: ctrl+z undo, ctrl+shift+z
     and ctrl+y redo. the same history steps as ↶ and ↷, with the same
     rules: undo while a drawing, repeat or reflection is being adjusted
     cancels it (nothing it would have added is kept, and nothing earlier is
     undone); redo cancels it too, then redoes. a stroke being drawn is
     dropped instead. nothing happens while the timeline is open (it is for
     looking back; its own controls handle it), while something is being
     dragged, or with the welcome screen up. */
  function onHistoryShortcut(event, key) {
    const redoKey = key === 'y' ? event.ctrlKey && !event.metaKey && !event.shiftKey : event.shiftKey;
    if (key === 'y' && !redoKey) return false; // ⌘Y and others are the system's
    if (isTextField(event.target)) return false;
    event.preventDefault();
    if (stroke) {
      discardStroke(); // the stroke being drawn is dropped; it never existed
      return true;
    }
    if (timeline.open || layers.drag || transform || gesture) return true;
    closeFavoritePop();
    if (redoKey) {
      cancelPreview();
      redo();
    } else undo();
    return true;
  }

  function onShortcut(event) {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return false;
    const key = shortcutKey(event);
    if (key === 'z' || key === 'y') return onHistoryShortcut(event, key);
    if (key !== 'c' && key !== 'v' && key !== 'd') return false;
    const target = event.target;
    if (isTextField(target)) return false;
    if (timeline.open || layers.drag || transform) return false;
    if (key === 'd') {
      event.preventDefault(); // not the browser's bookmark shortcut
      if (selection.ids.size) {
        closeObjectMenu();
        duplicateSelection();
      }
      return true;
    }
    if (key === 'c') {
      if (copySelection()) event.preventDefault();
      return true;
    }
    if (pasteClipboard()) event.preventDefault();
    return true;
  }

  function onKeyDown(event) {
    if (welcome.open) return; // only its own button (enter or space) works
    if (onShortcut(event)) return;
    if (onDeleteKey(event)) return;
    if (event.key !== 'Escape') return;
    if (layers.drag) {
      cancelLayerDrag();
      return;
    }
    if (anim.open) {
      closeAnimate();
      return;
    }
    if (timeline.open) {
      if (timeline.branchesOpen) closeBranches();
      else closeTimeline();
      return;
    }
    if (closeFavoritePop()) return;
    if (event.target === dom.pickerSearch && dom.pickerSearch.value) {
      // escape in a search clears it, back to where you were browsing
      dom.pickerSearch.value = '';
      renderLibrary();
      return;
    }
    if (layerSwipe.openRow) {
      closeLayerSwipe();
      return;
    }
    if (layers.multi) {
      setLayersMulti(false);
      return;
    }
    if (closePanel()) return;
    if (closeOverlapMenu()) return;
    if (cancelPreview()) return;
    if (closeObjectMenu()) return;
    // then the intro (escape skips it)
    if (tour.step) {
      endTutorial(tour.step === 4 ? 'done' : 'skipped');
      return;
    }
    if (closeLayersPanel()) return;
    if (placing.emoji) {
      finishPlacing(); // like ×
      return;
    }
    // lassoing, the selection, then the group being edited: one level at a
    // time, like the status pill's ×
    if (stepOut()) return;
    if (dom.tools.dataset.expanded === 'true') setToolsExpanded(false);
  }

  function installGlobalGuards() {
    // moji's own surfaces (the canvas and the controls floating over it)
    // handle pinches themselves, so ios safari must not zoom the page there.
    // panels (help, projects, picker…) keep the browser's own zoom.
    const ownSurface = (target) => !!(target && target.closest && target.closest('.stage, .controls'));
    ['gesturestart', 'gesturechange', 'gestureend'].forEach((type) => {
      document.addEventListener(type, (event) => {
        if (ownSurface(event.target)) event.preventDefault();
      }, { passive: false });
    });
    dom.stage.addEventListener('contextmenu', onStageContextMenu);
    // long presses and drags never select text anywhere (fields excepted)
    document.addEventListener('selectstart', (event) => {
      const target = event.target;
      const field = target && target.closest && target.closest('input, textarea');
      if (!field) event.preventDefault();
    });
    // a ctrl+wheel (trackpad pinch) over the controls must not zoom the page
    // (the canvas zooms itself); elsewhere the browser's zoom still works
    window.addEventListener('wheel', (event) => {
      if (event.ctrlKey && ownSurface(event.target)) event.preventDefault();
    }, { passive: false });
    // an interrupted gesture ends safely: leaving the window or app, hiding
    // the page, or turning the device ends every press, drag, pinch and
    // scrub as if the browser had cancelled it (a move, resize or rotate in
    // progress is kept as one undo step; nothing counts as a tap)
    window.addEventListener('blur', cancelActiveGestures);
    window.addEventListener('orientationchange', cancelActiveGestures);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') cancelActiveGestures();
    });
    dom.stage.addEventListener('lostpointercapture', (event) => {
      if (pointers.has(event.pointerId)) cancelStagePointer(event.pointerId);
    });
  }


  /* 16. autosave (local persistence)
     ------------------------------------------------------------------------
     the whole project (every branch, its history and names, the active
     branch, plus a safety copy of the current artwork) is saved to
     localStorage a moment after each change and whenever the page is
     hidden. timeline previews are never saved as the artwork.

     on startup the project is validated and rebuilt by replaying history;
     it must reproduce the safety copy. 0.0.1 projects are converted (the
     original data is kept under a backup key first). if history cannot be
     read, the artwork is kept, the raw data is backed up, and a new history
     starts. nothing is discarded silently: if storage fills up, saving
     pauses with a message instead of dropping branches.

     local browser storage is not a backup: browsers or users may clear it.
     ======================================================================== */

  const Library = window.MojiLibrary;
  let storage = null;
  let libraryMode = null;      // 'idb' (project library) or 'local' (single project fallback)
  let libraryReady = false;    // false until the active project has loaded
  let currentProject = null;   // { id, name, createdAt, updatedAt, width, height, background }
  let saveChain = Promise.resolve();
  let saveTimer = null;
  let saveNeeded = false;
  let storageFullWarned = false;

  function openStorage() {
    try {
      const s = window.localStorage;
      const probe = 'moji.__probe';
      s.setItem(probe, '1');
      s.removeItem(probe);
      return s;
    } catch (error) {
      return null;
    }
  }

  function scheduleSave() {
    if (!libraryReady) return; // nothing is saved until the project has loaded
    if (libraryMode === 'local' && !storage) return;
    saveNeeded = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, SAVE_DELAY);
  }

  // writes the current project. with the library it is queued after any save
  // still in progress, and only counts as saved once indexeddb confirms it;
  // a failure keeps saveNeeded set so the next change tries again.
  function saveNow() {
    clearTimeout(saveTimer);
    if (!libraryReady || !saveNeeded || !project) return saveChain;
    saveNeeded = false;
    const json = H.serialize(project, doc);
    if (libraryMode === 'idb' && currentProject) {
      const meta = { ...currentProject, updatedAt: Date.now(), ...canvasSummary() };
      currentProject = meta;
      saveChain = saveChain
        .then(() => Library.saveProject(meta, json))
        .then(() => {
          storageFullWarned = false;
          scheduleThumbnail();
        }, () => {
          saveNeeded = true;
          if (!storageFullWarned) {
            storageFullWarned = true;
            showToast('moji could not save to this device (storage may be full). recent changes are not saved yet');
          }
        });
      return saveChain;
    }
    if (!storage) return saveChain;
    try {
      storage.setItem(STORAGE_KEY, json);
      storageFullWarned = false;
    } catch (error) {
      saveNeeded = true; // try again with the next change
      if (!storageFullWarned) {
        storageFullWarned = true;
        showToast('storage is full: recent changes are not saved. deleting a branch frees space');
      }
    }
    return saveChain;
  }

  // waits for every pending write (before switching projects, for example)
  function flushSave() {
    saveNow();
    return saveChain;
  }

  // what the gallery needs to lay out a card before its thumbnail loads
  function canvasSummary() {
    return { width: doc.canvas.width, height: doc.canvas.height, background: doc.canvas.background };
  }

  function freshProject() {
    project = H.createProject({ canvas: { ...DEFAULT_CANVAS }, objects: [] });
  }

  function keepCopy(key, raw) {
    try {
      storage.setItem(key, raw);
      return true;
    } catch (error) {
      return false;
    }
  }

  // the single-project format kept in localstorage (0.0.1 to 0.0.4). still
  // used as the fallback when indexeddb is unavailable, and read once to
  // move an existing artwork into the library.
  function restoreProject() {
    storage = openStorage();
    let raw = null;
    if (storage) {
      try {
        raw = storage.getItem(STORAGE_KEY);
      } catch (error) {
        storage = null;
      }
    } else {
      showToast('autosave is unavailable in this browser');
    }

    if (raw) {
      let result = null;
      try {
        result = H.parse(raw, { canvas: { ...DEFAULT_CANVAS } });
      } catch (error) {
        result = null;
      }

      if (!result) {
        // keep the unreadable data before any new save can replace it
        if (keepCopy(STORAGE_BACKUP_KEY, raw)) showToast('the saved project could not be opened; a copy was kept');
        else {
          storage = null;
          showToast('the saved project could not be opened; autosave is paused');
        }
        freshProject();
      } else {
        project = result.project;
        if (result.migrated) keepCopy(STORAGE_V1_BACKUP_KEY, raw);
        if (result.damaged) keepCopy(STORAGE_BACKUP_KEY, raw);
        if (result.notice) showToast(result.notice);
        if (result.migrated || result.damaged) {
          saveNeeded = true;
          setTimeout(saveNow, 0);
        }
      }
    } else {
      freshProject();
    }

    setLiveState(H.latestState(project, project.activeId));
    nextOrder = computeNextOrder();
  }

  /* 16b. project library
     ------------------------------------------------------------------------
     projects live in indexeddb (js/library.js). on launch the most recently
     active project reopens. the first launch with the library moves the
     localstorage project in: it is written, read back and compared before
     the move counts as done, and the original is never deleted.
     ======================================================================== */

  const ACTIVE_KEY = 'activeProject';
  const MIGRATED_KEY = 'moji.project.library'; // localstorage marker: moved into the library
  const THUMB_SIZE = 240;                      // px, the longer side of a gallery thumbnail
  const THUMB_DELAY = 1500;                    // ms of quiet before a thumbnail is redrawn
  let thumbTimer = null;

  async function startLibrary() {
    storage = openStorage();
    try {
      await Library.open();
      libraryMode = 'idb';
    } catch (error) {
      libraryMode = 'local';
    }

    if (libraryMode === 'local') {
      restoreProject();
      currentProject = null;
      showToast('this browser has turned off the project library, so only this artwork autosaves here');
      finishLoading();
      return;
    }

    try {
      let list = await Library.listProjects();
      if (list.length === 0) {
        await migrateIntoLibrary();
        list = await Library.listProjects();
      }
      const wanted = await Library.getMeta(ACTIVE_KEY);
      const target = list.find((p) => p.id === wanted) || list[0];
      if (!target || !(await openProjectRecord(target.id))) await createProject({ quiet: true });
      requestPersistence();
    } catch (error) {
      // the library failed part way: fall back to the single project
      libraryMode = 'local';
      restoreProject();
      showToast(error && error.migration
        ? 'your artwork could not be moved into the project library. it is kept as it was and still autosaves here'
        : 'the project library could not be read, so only this artwork autosaves here');
    }
    finishLoading();
  }

  function finishLoading() {
    libraryReady = true;
    delete document.body.dataset.loading;
    requestRender();
    // the bundled font may arrive after the first frame
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(requestRender);
    if (libraryMode === 'idb') scheduleThumbnail();
    settleWelcome();
    setupOffline();
  }

  // moves the localstorage project (if any) into the library as untitled 1
  async function migrateIntoLibrary() {
    let raw = null;
    try { raw = storage && storage.getItem(STORAGE_KEY); } catch (error) { raw = null; }
    if (!raw) {
      await createProject({ quiet: true });
      return;
    }
    // the same checks as before: unreadable data is kept, not replaced
    restoreProject();
    const meta = newProjectMeta('untitled 1');
    await Library.setMeta('untitledCounter', 1);
    const json = H.serialize(project, doc);
    try {
      await Library.saveProject({ ...meta, ...canvasSummary() }, json, { create: true });
      const check = await Library.getProject(meta.id);
      if (!check || check.json !== json) throw new Error('migration could not be verified');
    } catch (error) {
      // take back the half-made copy so the next launch tries again cleanly;
      // the original in localstorage was only read, never changed
      try { await Library.deleteProject(meta.id); } catch (e) { /* nothing was written */ }
      error.migration = true;
      throw error;
    }
    await Library.setMeta(ACTIVE_KEY, meta.id);
    try { storage.setItem(MIGRATED_KEY, meta.id); } catch (error) { /* only a marker */ }
  }

  function newProjectMeta(name) {
    const now = Date.now();
    return { id: Library.createId(), name, createdAt: now, updatedAt: now };
  }

  // loads a saved project and makes it the live one. returns false (and
  // changes nothing) if it cannot be read; its stored data is left untouched.
  async function openProjectRecord(id) {
    const record = await Library.getProject(id);
    if (!record) return false;
    let result = null;
    try { result = H.parse(record.json, { canvas: { ...DEFAULT_CANVAS } }); } catch (error) { result = null; }
    if (!result) {
      showToast(`“${record.meta.name}” could not be opened; it was left as it is`);
      return false;
    }
    if (result.notice) showToast(result.notice);
    applyProject(result.project, record.meta);
    await Library.setMeta(ACTIVE_KEY, id);
    return true;
  }

  // a blank project (9:16, black, no emoji, one branch) that opens at once
  async function createProject(options = {}) {
    const list = await Library.listProjects();
    const counter = (await Library.getMeta('untitledCounter')) || 0;
    const name = Library.nextUntitled(list, counter);
    const meta = newProjectMeta(name);
    const fresh = H.createProject({ canvas: { ...DEFAULT_CANVAS }, objects: [] });
    const state = H.latestState(fresh, fresh.activeId);
    const summary = { width: DEFAULT_CANVAS.width, height: DEFAULT_CANVAS.height, background: DEFAULT_CANVAS.background };
    await Library.saveProject({ ...meta, ...summary }, H.serialize(fresh, state), { create: true });
    applyProject(fresh, { ...meta, ...summary });
    await Library.setMeta(ACTIVE_KEY, meta.id);
    await Library.setMeta('untitledCounter', Number(name.split(' ')[1]) || counter);
    if (!options.quiet) scheduleThumbnail(0);
    return meta;
  }

  // makes a loaded project live: nothing from the previous project's editing
  // (selection, menu, modes, timeline preview, layer folders) carries over
  function applyProject(next, meta) {
    resetEditingState();
    project = next;
    currentProject = { ...meta };
    setLiveState(H.latestState(project, project.activeId));
    nextOrder = computeNextOrder();
    saveNeeded = false;
    updateHistoryButtons();
    updateClearButton();
    syncCanvasPanel();
    refreshClosedTimeline(false);
    if (viewportWidth) fitView();
    requestRender();
  }

  function resetEditingState() {
    if (layers.drag) cancelLayerDrag();
    if (transform) endTransform();
    if (timeline.open) closeTimeline({ restore: false });
    forgetBranchThumbs();
    closeObjectMenu();
    cancelPreview();
    finishPlacing({ select: false });
    backgroundPreview = null;
    lastTap = null;
    layers.expanded.clear();
    layers.shownObjects = null;
    endLasso();
    groupEdit.id = null;
    selection.ids = new Set();
    selection.editing = false;
    selection.frame = null;
  }

  // switching: save this project first, then open the other one
  async function switchProject(id) {
    if (libraryMode !== 'idb' || !currentProject || id === currentProject.id) return true;
    await flushSave();
    if (saveNeeded) {
      showToast('this project could not be saved, so moji stayed on it');
      return false;
    }
    return openProjectRecord(id);
  }

  // thumbnails: a small png of the active branch's latest artwork, drawn by
  // the same renderer as the png export, redrawn a moment after changes
  function scheduleThumbnail(delay = THUMB_DELAY) {
    if (libraryMode !== 'idb' || !currentProject) return;
    clearTimeout(thumbTimer);
    const id = currentProject.id;
    thumbTimer = setTimeout(() => {
      if (!currentProject || currentProject.id !== id) return;
      renderThumbnail(doc).then((blob) => {
        if (blob) return Library.putThumb(id, blob).then(() => { if (gallery.open) refreshGalleryThumb(id, blob); });
        return null;
      }).catch(() => { /* a missing thumbnail is not worth a message */ });
    }, delay);
  }

  function renderThumbnail(state) {
    const { width, height } = state.canvas;
    const scale = THUMB_SIZE / Math.max(width, height);
    return renderArtworkBlob(state, scale);
  }

  // asks the browser to keep moji's storage when space runs low. a request,
  // not a guarantee; asked once.
  function requestPersistence() {
    try {
      if (!navigator.storage || !navigator.storage.persist || storage.getItem('moji.persist-asked')) return;
      storage.setItem('moji.persist-asked', '1');
      navigator.storage.persisted().then((done) => { if (!done) navigator.storage.persist(); }).catch(() => {});
    } catch (error) { /* optional */ }
  }

  /* 16c. projects gallery
     ------------------------------------------------------------------------
     👀 opens every project on this device as a grid of artworks. a tap opens
     one (this project is saved first). ⋯ on a card: rename, duplicate,
     backup (.moji file) and delete (asks first). ➕ new makes and opens a
     blank project; import reads a .moji backup the user picks.
     ======================================================================== */

  // the release version: matches CHANGELOG.md and CACHE_VERSION in sw.js
  const APP_VERSION = '0.1.0';
  const BACKUP_FORMAT = 'moji-project';
  const BACKUP_VERSION = 1;
  const BACKUP_MAX_BYTES = 50 * 1024 * 1024;
  const gallery = {
    open: false,
    list: [],
    thumbs: new Map(),   // id -> blob
    urls: new Map(),     // id -> object url (revoked when replaced or closed)
    actionsFor: null,    // id whose ⋯ actions are showing
    renamingId: null,
    confirmId: null,
    busy: false,
    selecting: false,    // select mode: tap projects to choose several
    selected: new Set(),
    confirmBulk: false,
  };

  function resetGallerySelection() {
    gallery.selecting = false;
    gallery.selected = new Set();
    gallery.confirmBulk = false;
  }

  async function openGallery() {
    closePanel();
    closeObjectMenu();
    setOpenPanel('gallery');
    gallery.open = true;
    gallery.actionsFor = null;
    gallery.renamingId = null;
    gallery.confirmId = null;
    resetGallerySelection();
    showAnimated(dom.gallery);
    if (libraryMode !== 'idb') {
      dom.galleryGrid.textContent = '';
      showGalleryMessage('this browser has turned off the storage moji uses for projects (indexeddb), so only the current artwork is kept here. private browsing often does this.');
      return;
    }
    showGalleryMessage('');
    await flushSave();
    // the current project's card shows its latest look
    try {
      const blob = await renderThumbnail(doc);
      if (blob && currentProject) await Library.putThumb(currentProject.id, blob);
    } catch (error) { /* a stale thumbnail is fine */ }
    await loadGallery();
  }

  function closeGalleryState() {
    gallery.open = false;
    resetGallerySelection();
    gallery.urls.forEach((url) => URL.revokeObjectURL(url));
    gallery.urls.clear();
  }

  async function loadGallery() {
    try {
      gallery.list = await Library.listProjects();
      gallery.thumbs = await Library.getThumbs();
    } catch (error) {
      showGalleryMessage('the project library could not be read right now');
      return;
    }
    renderGallery();
  }

  function showGalleryMessage(text) {
    dom.galleryMessage.textContent = text;
    dom.galleryMessage.hidden = !text;
  }

  function thumbUrl(id) {
    const blob = gallery.thumbs.get(id);
    if (!blob) return null;
    if (!gallery.urls.has(id)) gallery.urls.set(id, URL.createObjectURL(blob));
    return gallery.urls.get(id);
  }

  function refreshGalleryThumb(id, blob) {
    gallery.thumbs.set(id, blob);
    if (gallery.urls.has(id)) {
      URL.revokeObjectURL(gallery.urls.get(id));
      gallery.urls.delete(id);
    }
    const img = dom.galleryGrid.querySelector(`[data-id="${id}"] .project-card__art`);
    if (img && img.tagName === 'IMG') img.src = thumbUrl(id);
  }

  function renderGallery() {
    const grid = dom.galleryGrid;
    grid.textContent = '';
    // a project deleted elsewhere can't stay selected
    gallery.selected.forEach((id) => { if (!gallery.list.some((p) => p.id === id)) gallery.selected.delete(id); });
    const selecting = gallery.selecting;
    dom.gallery.dataset.selecting = String(selecting);
    dom.gallerySelect.textContent = selecting ? 'done' : 'select';
    dom.gallerySelect.setAttribute('aria-pressed', String(selecting));
    dom.gallerySelect.setAttribute('aria-label', selecting ? 'done selecting' : 'select projects');
    dom.gallerySelect.hidden = gallery.list.length === 0;
    dom.galleryIntro.textContent = selecting
      ? 'tap projects to select them.'
      : 'each project is its own artwork, with its own timeline and branches.';
    gallery.list.forEach((p) => {
      const card = document.createElement('li');
      card.className = 'project-card';
      card.dataset.id = p.id;
      const current = currentProject && p.id === currentProject.id;
      card.dataset.current = String(Boolean(current));

      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'project-card__open';
      open.dataset.galleryAction = selecting ? 'toggle' : 'open';
      if (selecting) {
        const on = gallery.selected.has(p.id);
        card.dataset.selected = String(on);
        open.setAttribute('aria-pressed', String(on));
        open.setAttribute('aria-label', `select ${p.name}${current ? ' (open now)' : ''}`);
      } else {
        open.setAttribute('aria-label', current ? `${p.name}, open now` : `open ${p.name}`);
      }
      const url = thumbUrl(p.id);
      let art;
      if (url) {
        art = document.createElement('img');
        art.src = url;
        art.alt = '';
      } else {
        art = document.createElement('span');
        const ratio = (p.width || 1080) / (p.height || 1920);
        art.style.aspectRatio = String(ratio);
        art.style.height = ratio >= 1 ? 'auto' : '100%';
        art.style.width = ratio >= 1 ? '100%' : 'auto';
        if (p.background && p.background !== TRANSPARENT) art.style.background = p.background;
      }
      art.className = 'project-card__art';
      art.dataset.transparent = String(p.background === TRANSPARENT);
      open.appendChild(art);
      card.appendChild(open);

      const row = document.createElement('div');
      row.className = 'project-card__row';
      if (gallery.renamingId === p.id) {
        const input = document.createElement('input');
        input.className = 'project-card__rename';
        input.type = 'text';
        input.maxLength = 40;
        input.value = p.name;
        input.dataset.renameId = p.id;
        input.setAttribute('aria-label', `name for ${p.name}`);
        row.appendChild(input);
      } else {
        const name = document.createElement('span');
        name.className = 'project-card__name';
        name.textContent = p.name;
        row.appendChild(name);
        if (current) {
          const badge = document.createElement('span');
          badge.className = 'project-card__badge';
          badge.textContent = 'open';
          row.appendChild(badge);
        }
        const more = document.createElement('button');
        more.type = 'button';
        more.hidden = selecting;
        more.className = 'project-card__more';
        more.dataset.galleryAction = 'more';
        more.setAttribute('aria-label', `actions for ${p.name}`);
        more.setAttribute('aria-expanded', String(gallery.actionsFor === p.id));
        more.textContent = '⋯';
        row.appendChild(more);
      }
      card.appendChild(row);

      if (selecting) {
        // no per-project actions while selecting
      } else if (gallery.confirmId === p.id) {
        const text = document.createElement('p');
        text.className = 'project-card__confirm';
        text.textContent = `delete “${p.name}”? its artwork, timeline and branches will be permanently removed from this device. this cannot be undone. to keep a copy, open it and export it as .moji first.`;
        const actions = document.createElement('div');
        actions.className = 'project-card__actions';
        actions.append(galleryAction('confirm-delete', '🗑️', 'delete', true), galleryAction('cancel-delete', '↩️', 'keep'));
        card.append(text, actions);
      } else if (gallery.actionsFor === p.id && gallery.renamingId !== p.id) {
        const actions = document.createElement('div');
        actions.className = 'project-card__actions';
        actions.append(
          galleryAction('rename', '✏️', 'rename'),
          galleryAction('delete', '🗑️', 'delete'),
        );
        card.appendChild(actions);
      }
      grid.appendChild(card);
    });
    renderGalleryBar();
    const input = grid.querySelector('[data-rename-id]');
    if (input) {
      input.focus();
      input.select();
    }
  }

  function renderGalleryBar() {
    const bar = dom.galleryBar;
    bar.textContent = '';
    bar.hidden = !gallery.selecting;
    if (!gallery.selecting) return;
    const chosen = gallery.list.filter((p) => gallery.selected.has(p.id));
    const n = chosen.length;
    if (gallery.confirmBulk && n) {
      const names = chosen.map((p) => `“${p.name}”`);
      const listed = n <= 3 ? names.join(', ') : `${names.slice(0, 2).join(', ')} and ${n - 2} more`;
      const all = n === gallery.list.length;
      const text = document.createElement('p');
      text.className = 'project-card__confirm';
      text.textContent = `delete ${n === 1 ? 'this project' : `these ${n} projects`} (${listed})? their artwork, timelines and branches will be permanently removed from this device. this cannot be undone.` +
        (all ? ' a new blank project will open.' : '');
      bar.append(text,
        galleryAction('bulk-confirm', '🗑️', n === 1 ? 'delete' : `delete ${n}`, true),
        galleryAction('bulk-cancel', '↩️', 'keep'));
      return;
    }
    const count = document.createElement('span');
    count.className = 'gallery__count';
    count.textContent = n ? `${n} selected` : 'none selected';
    const all = galleryAction('select-all', '☑️', n === gallery.list.length ? 'none' : 'all');
    all.setAttribute('aria-label', n === gallery.list.length ? 'select none' : 'select all');
    const remove = galleryAction('bulk-delete', '🗑️', 'delete', true);
    if (!n) remove.setAttribute('aria-disabled', 'true');
    bar.append(count, all, remove);
  }

  function galleryAction(action, icon, label, danger) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'project-action' + (danger ? ' project-action--danger' : '');
    button.dataset.galleryAction = action;
    const i = document.createElement('span');
    i.setAttribute('aria-hidden', 'true');
    i.textContent = icon;
    const t = document.createElement('span');
    t.textContent = label;
    button.append(i, t);
    return button;
  }

  async function onGalleryClick(event) {
    const button = event.target.closest('[data-gallery-action], [data-gallery]');
    if (!button || gallery.busy) return;
    const action = button.dataset.galleryAction || button.dataset.gallery;
    const card = button.closest('.project-card');
    const id = card ? card.dataset.id : null;
    const meta = id ? gallery.list.find((p) => p.id === id) : null;

    if (action === 'select') {
      const on = !gallery.selecting;
      resetGallerySelection();
      gallery.selecting = on;
      gallery.actionsFor = null;
      gallery.confirmId = null;
      gallery.renamingId = null;
      showGalleryMessage('');
      renderGallery();
      return;
    }
    if (action === 'toggle' && id) {
      if (gallery.selected.has(id)) gallery.selected.delete(id);
      else gallery.selected.add(id);
      gallery.confirmBulk = false;
      renderGallery();
      return;
    }
    if (action === 'select-all') {
      gallery.selected = gallery.selected.size === gallery.list.length
        ? new Set() : new Set(gallery.list.map((p) => p.id));
      gallery.confirmBulk = false;
      renderGallery();
      return;
    }
    if (action === 'bulk-delete') {
      if (button.getAttribute('aria-disabled') === 'true') return;
      gallery.confirmBulk = true;
      renderGallery();
      return;
    }
    if (action === 'bulk-cancel') {
      gallery.confirmBulk = false;
      renderGallery();
      return;
    }
    if (action === 'more') {
      gallery.actionsFor = gallery.actionsFor === id ? null : id;
      gallery.confirmId = null;
      gallery.renamingId = null;
      renderGallery();
      return;
    }
    if (action === 'rename') {
      gallery.renamingId = id;
      renderGallery();
      return;
    }
    if (action === 'delete') {
      gallery.confirmId = id;
      renderGallery();
      return;
    }
    if (action === 'cancel-delete') {
      gallery.confirmId = null;
      gallery.actionsFor = null;
      renderGallery();
      return;
    }

    gallery.busy = true;
    try {
      if (action === 'new') {
        await flushSave();
        if (saveNeeded) showToast('this project could not be saved, so no new one was made');
        else {
          await createProject();
          closePanel();
        }
      } else if (action === 'open' && meta) {
        if (await switchProject(id)) closePanel();
      } else if (action === 'confirm-delete' && meta) {
        await deleteProjectFromGallery(meta);
      } else if (action === 'bulk-confirm') {
        await deleteSelectedProjects();
      }
    } catch (error) {
      showToast('that did not work: the project library may be full or unavailable');
    } finally {
      gallery.busy = false;
    }
  }

  async function saveProjectName(id, value) {
    const meta = gallery.list.find((p) => p.id === id);
    gallery.renamingId = null;
    gallery.actionsFor = null;
    const name = String(value || '').trim().slice(0, 40);
    if (meta && name && name !== meta.name) {
      try {
        await Library.renameProject(id, name);
        meta.name = name;
        if (currentProject && currentProject.id === id) currentProject.name = name;
      } catch (error) {
        showToast('the new name could not be saved');
      }
    }
    renderGallery();
  }

  function onGalleryKeyDown(event) {
    const input = event.target.closest('[data-rename-id]');
    if (!input) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      saveProjectName(input.dataset.renameId, input.value);
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      gallery.renamingId = null;
      renderGallery();
    }
  }

  function onGalleryFocusOut(event) {
    const input = event.target.closest && event.target.closest('[data-rename-id]');
    if (input && gallery.renamingId === input.dataset.renameId) saveProjectName(input.dataset.renameId, input.value);
  }

  // the open project is never deleted out from under the editor: moji first
  // opens another project (or makes a new blank one when none would be
  // left), and deletes only once that has worked. any storage failure
  // before the deletes leaves every project exactly as it was.
  async function deleteProjects(metas) {
    const ids = new Set(metas.map((m) => m.id));
    if (currentProject && ids.has(currentProject.id)) {
      await flushSave();
      let moved = false;
      try {
        const rest = (await Library.listProjects()).filter((p) => !ids.has(p.id));
        for (const other of rest) {
          if (await openProjectRecord(other.id)) {
            moved = true;
            break;
          }
        }
        if (!moved) {
          await createProject();
          moved = true;
        }
      } catch (error) {
        moved = Boolean(currentProject && !ids.has(currentProject.id));
      }
      if (!moved) return { moved: false, failed: metas };
    }
    const failed = [];
    for (const meta of metas) {
      try {
        await Library.deleteProject(meta.id);
      } catch (error) {
        failed.push(meta);
      }
    }
    return { moved: true, failed };
  }

  async function deleteProjectFromGallery(meta) {
    const result = await deleteProjects([meta]);
    if (!result.moved) showGalleryMessage(`moji could not open another project, so “${meta.name}” was not deleted`);
    else if (result.failed.length) showGalleryMessage(`“${meta.name}” could not be deleted; it is still in your projects`);
    gallery.confirmId = null;
    gallery.actionsFor = null;
    await loadGallery();
  }

  async function deleteSelectedProjects() {
    const metas = gallery.list.filter((p) => gallery.selected.has(p.id));
    if (!metas.length) return;
    const result = await deleteProjects(metas);
    if (!result.moved) showGalleryMessage('moji could not open another project, so nothing was deleted');
    else if (result.failed.length) {
      showGalleryMessage(`${metas.length - result.failed.length} deleted; ${result.failed.length} could not be deleted and ${result.failed.length === 1 ? 'is' : 'are'} still in your projects`);
    } else showGalleryMessage(`${metas.length} ${metas.length === 1 ? 'project' : 'projects'} deleted`);
    resetGallerySelection();
    await loadGallery();
  }

  // .moji: the whole open project (artwork, history, branches) as json,
  // inside a small versioned wrapper. made from the live project, so it also
  // works when the library is unavailable; nothing leaves the device.
  function exportCurrentMoji() {
    const name = (currentProject && currentProject.name) || 'moji';
    const backup = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      app: `moji ${APP_VERSION}`,
      exportedAt: new Date().toISOString(),
      name,
      project: JSON.parse(H.serialize(project, doc)),
    };
    const blob = new Blob([JSON.stringify(backup)], { type: 'application/json' });
    const safe = name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'moji';
    downloadBlob(blob, `${safe}.moji`);
  }

  // reads only the file the user picked; checks it fully (history included)
  // before storing it as a new project; never replaces an existing one
  async function onImportFile(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file || libraryMode !== 'idb') return;
    if (file.size > BACKUP_MAX_BYTES) {
      showGalleryMessage('that file is too large to be a moji project');
      return;
    }
    let backup = null;
    try {
      backup = JSON.parse(await file.text());
    } catch (error) {
      backup = null;
    }
    const valid = backup && typeof backup === 'object' && backup.format === BACKUP_FORMAT &&
      Number.isInteger(backup.version) && backup.version >= 1 && backup.project && typeof backup.project === 'object';
    if (!valid) {
      showGalleryMessage('that file is not a moji project backup (.moji), so nothing was imported');
      return;
    }
    if (backup.version > BACKUP_VERSION) {
      showGalleryMessage('that backup was made by a newer moji and cannot be opened here yet');
      return;
    }
    let result = null;
    try {
      result = H.parse(JSON.stringify(backup.project), { canvas: { ...DEFAULT_CANVAS } });
    } catch (error) {
      result = null;
    }
    if (!result || result.damaged) {
      showGalleryMessage('that backup is damaged or incomplete, so nothing was imported');
      return;
    }
    const state = H.latestState(result.project, result.project.activeId);
    const name = String(typeof backup.name === 'string' && backup.name.trim() ? backup.name.trim() : 'imported').slice(0, 40);
    const meta = { ...newProjectMeta(name), width: state.canvas.width, height: state.canvas.height, background: state.canvas.background };
    try {
      await Library.saveProject(meta, H.serialize(result.project, state), { create: true });
      const thumb = await renderThumbnail(state);
      if (thumb) await Library.putThumb(meta.id, thumb);
    } catch (error) {
      showGalleryMessage('the backup could not be stored (the device may be out of space)');
      return;
    }
    showGalleryMessage(`imported “${name}”`);
    await loadGallery();
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function installSaveTriggers() {
    window.addEventListener('pagehide', saveNow);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') saveNow();
    });
  }


  /* 17. timeline (0.0.6)
     ------------------------------------------------------------------------
     ⏳ timeline (a small pill) opens a sheet with the active branch's
     moments: what the moment shown did, a line of moments to scrub, a round
     play button between previous and next, the moment count and speed, then
     🌿 branches and 🎞️ animate. exploring never edits: the stage simply
     draws the moment shown instead of the live artwork, nothing is
     recorded, and closing returns to the latest moment with the previous
     mode and selection.
     ======================================================================== */

  const timeline = {
    open: false,
    events: [],
    total: 0,
    index: 0,          // whole moments applied in the view
    position: 0,       // index plus playback progress, for the playhead
    scene: null,       // { canvas, objects } being shown, or null for the live artwork
    playing: false,
    speedIndex: 1,
    frame: null,
    playState: null,
    pending: null,     // the step being animated: { index, after }
    saved: null,       // mode and selection to restore on close
    branchesOpen: false,
    confirmId: null,
    renamingId: null,
    message: '',
    messageTimer: null,
    emojiNames: new Map(), // object id → its emoji, for descriptions
    descriptions: new Map(),
  };

  function scene() {
    return timeline.open && timeline.scene ? timeline.scene : doc;
  }

  function activeBranch() {
    return H.getBranch(project, project.activeId);
  }

  function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : 's'}`;
  }

  function openTimeline() {
    if (timeline.open) return;
    closePanel();
    closeObjectMenu();
    closeOverlapMenu();
    // placing pauses while the timeline is open (the canvas is not edited
    // there) and continues when it closes; an unfinished drawing, repeat or
    // reflection is cancelled, never kept
    cancelPreview();
    endLasso();
    timeline.saved = {
      placing: placing.emoji && mode !== 'idle' ? { ...placing } : null,
      ids: [...selection.ids],
      editing: selection.editing,
    };
    finishPlacing({ select: false });
    selection.ids = new Set();
    selection.editing = false;
    selection.frame = null;

    timeline.open = true;
    timeline.message = '';
    refreshTimelineData();
    timeline.index = timeline.total;
    timeline.position = timeline.total;
    timeline.scene = null;
    document.body.dataset.timeline = 'open';
    dom.toolsBar.inert = true;
    dom.canvasLabel.inert = true;
    dom.timeline.dataset.open = 'true';
    dom.timelinePill.setAttribute('aria-expanded', 'true');
    showAnimated(dom.timeline);
    renderTimelineUi();
    requestAnimationFrame(drawTimelineTicks);
    frameForTimeline();
    requestRender();
  }

  // the open sheet covers the lower part of the screen; while exploring,
  // the whole artwork is framed above it, and the view comes back when the
  // timeline closes (only the view moves; the artwork is untouched)
  function frameForTimeline() {
    timeline.savedView = { scale: view.scale, tx: view.tx, ty: view.ty };
    const canvas = scene().canvas;
    const bar = dom.timelineBar.getBoundingClientRect();
    const sheet = { left: bar.right - dom.timeline.offsetWidth, top: bar.bottom - dom.timeline.offsetHeight };
    const docked = dom.timeline.offsetWidth < viewportWidth * 0.6 && getComputedStyle(dom.timeline).marginLeft === '0px';
    // above the sheet, or (on short, wide screens, where it sits at the side) beside it
    const area = docked
      ? { left: 12, right: sheet.left - 12, top: topControlsBottom() + 8, bottom: viewportHeight - 12 }
      : { left: 12, right: viewportWidth - 12, top: topControlsBottom() + 8, bottom: sheet.top - 10 };
    if (area.bottom - area.top < 80 || area.right - area.left < 80) return;
    const half = { w: (canvas.width / 2) * view.scale, h: (canvas.height / 2) * view.scale };
    const inSight = view.ty + half.h <= area.bottom + 1 && view.ty - half.h >= area.top - 1 &&
      view.tx + half.w <= area.right + 1 && view.tx - half.w >= area.left - 1;
    if (inSight) return;
    const scale = Math.min((area.right - area.left) / canvas.width, (area.bottom - area.top) / canvas.height);
    glideViewTo({ scale, tx: (area.left + area.right) / 2, ty: (area.top + area.bottom) / 2 });
  }

  function closeTimeline(options = {}) {
    if (!timeline.open) return;
    closeAnimate({ fromTimeline: true });
    stopPlayback(false);
    closeBranches({ focus: false });
    timeline.open = false;
    timeline.scene = null;
    timeline.playState = null;
    timeline.drawnIndex = null;
    document.body.dataset.timeline = 'closed';
    dom.toolsBar.inert = false;
    dom.canvasLabel.inert = false;
    dom.timeline.dataset.open = 'false';
    dom.timelinePill.setAttribute('aria-expanded', 'false');
    hideAnimated(dom.timeline);
    refreshClosedTimeline(false);
    if (timeline.savedView) glideViewTo(timeline.savedView);
    timeline.savedView = null;

    const saved = timeline.saved;
    timeline.saved = null;
    if (options.restore !== false && saved) {
      if (saved.placing) {
        placing.emoji = saved.placing.emoji;
        placing.lastId = saved.placing.lastId;
        placing.kind = saved.placing.kind;
        setMode(placing.kind);
      } else {
        const existing = new Set(doc.objects.map((o) => o.id));
        const ids = saved.ids.filter((id) => existing.has(id));
        if (ids.length) setSelection(ids, { editing: saved.editing });
      }
    }
    if (options.focus !== false && dom.timeline.contains(document.activeElement)) dom.timelinePill.focus({ preventScroll: true });
    updateHistoryButtons();
    requestRender();
  }

  function refreshTimelineData() {
    timeline.events = H.chronology(project, project.activeId);
    timeline.total = timeline.events.length;
    rebuildEmojiNames();
  }

  function showStateAt(k) {
    timeline.index = Math.max(0, Math.min(k, timeline.total));
    timeline.position = timeline.index;
    timeline.scene = timeline.index >= timeline.total
      ? null
      : H.stateAt(project, project.activeId, timeline.index);
    renderTimelineUi();
    requestRender();
  }

  function scrubTo(k) {
    stopPlayback(false);
    showStateAt(k);
  }

  // what a moment did, in a few words, read from its history record. an
  // emoji named here is the one in the artwork (each id keeps its emoji for
  // life); when a record does not say which emoji it touched, none is named.
  function rebuildEmojiNames() {
    const names = new Map();
    const remember = (o) => { if (o && o.id && o.emoji) names.set(o.id, o.emoji); };
    project.base.objects.forEach(remember);
    timeline.events.forEach((event) => {
      if (event.type !== 'op') return;
      if (event.op.object) remember(event.op.object);
      if (event.op.objects) event.op.objects.forEach(remember);
    });
    timeline.emojiNames = names;
    timeline.descriptions = new Map();
  }

  // one emoji by name ("🪼"), or how many ("3 emojis")
  function whoOf(ids) {
    const unique = [...new Set(ids)];
    if (unique.length === 1) return timeline.emojiNames.get(unique[0]) || 'an emoji';
    return `${unique.length} emojis`;
  }

  const MOVE_WORDS = { move: 'moved', resize: 'resized', rotate: 'rotated', 'line up': 'lined up', 'space evenly': 'spaced out' };
  const ADD_WORDS = { duplicate: 'duplicated', paste: 'pasted', draw: 'drew', repeat: 'arrayed', reflect: 'mirrored' };
  const STACK_WORDS = { front: 'brought to front', forward: 'brought forward', backward: 'sent backward', back: 'sent to back' };
  const FLAG_WORDS = { hide: 'hid', show: 'showed', lock: 'locked', unlock: 'unlocked' };
  const ARRANGE_WORDS = { 'into group': 'moved into a group', 'out of group': 'moved out of a group', 'between groups': 'moved between groups' };

  function describeOp(op) {
    const ids = (list) => (list || []).map((c) => c.id);
    switch (op.type) {
      case 'add-object':
        return `added ${op.object.emoji}`;
      case 'add-objects': {
        const verb = ADD_WORDS[op.label] || 'added';
        const kinds = [...new Set(op.objects.map((o) => o.emoji))];
        let who = op.objects.length === 1 ? op.objects[0].emoji : `${op.objects.length} emojis`;
        // a drawing, repeat or reflection names its emoji: "drew 12 🌸"
        if (ADD_WORDS[op.label] && op.label !== 'paste' && op.objects.length > 1 && kinds.length <= 3) who = `${op.objects.length} ${kinds.join('')}`;
        if (op.label === 'repeat') return `arrayed ${kinds.length <= 3 ? kinds.join('') : 'emojis'} · ${plural(op.objects.length, 'copy').replace('copys', 'copies')}`;
        if (op.label === 'reflect') return `mirrored ${kinds.length <= 3 ? kinds.join('') : `${op.objects.length} emojis`}`;
        return `${verb} ${who}`;
      }
      case 'delete-object':
        return `deleted ${op.object.emoji}`;
      case 'delete-objects':
        if (op.label === 'delete all') return 'deleted all emojis';
        return `deleted ${op.objects.length === 1 ? op.objects[0].emoji : `${op.objects.length} emojis`}`;
      case 'clear-objects':
        return 'deleted all emojis';
      case 'resize-canvas':
        return 'changed canvas size';
      case 'set-background':
        return op.to === TRANSPARENT ? 'made background transparent' : 'changed background';
      case 'transform-objects': {
        const words = String(op.label || 'move').split(' + ').map((k) => MOVE_WORDS[k]).filter(Boolean);
        const verb = words.length > 1 ? words.slice(0, -1).join(', ') + ' and ' + words[words.length - 1] : (words[0] || 'moved');
        return `${verb} ${whoOf(ids(op.changes))}`;
      }
      case 'set-groups':
        return `${op.label === 'ungroup' ? 'ungrouped' : 'grouped'} ${whoOf(ids(op.changes))}`;
      case 'reorder':
        return STACK_WORDS[op.label] || 'changed the order';
      case 'arrange':
        if (op.label === 'group') return `grouped ${whoOf(op.groups.filter((g) => g.to).map((g) => g.id))}`;
        if (ARRANGE_WORDS[op.label] && op.groups.length) return `${ARRANGE_WORDS[op.label]} · ${whoOf(ids(op.groups))}`;
        return 'rearranged layers';
      case 'mirror-objects':
        return `flipped ${whoOf(ids(op.changes))}`;
      case 'set-flags':
        return `${FLAG_WORDS[op.label] || 'changed'} ${whoOf(ids(op.changes))}`;
      default:
        return 'a change';
    }
  }

  // moment k (1-based): the k-th event. undo and redo name what they undid
  // or redid, read from the undo stacks just before them
  function describeMoment(k) {
    const event = timeline.events[k - 1];
    if (!event) return 'the very beginning';
    if (timeline.descriptions.has(k)) return timeline.descriptions.get(k);
    let text;
    if (event.type === 'op') text = describeOp(event.op);
    else {
      const before = H.stateAt(project, project.activeId, k - 1);
      const stack = event.type === 'undo' ? before.undo : before.redo;
      const op = stack[stack.length - 1];
      text = op ? `${event.type} · ${describeOp(op)}` : event.type;
    }
    timeline.descriptions.set(k, text);
    return text;
  }

  // where you are, in words: "7 of 10 moments"
  function momentCount(k, total) {
    if (!total) return 'no moments yet';
    return `${k} of ${plural(total, 'moment')}`;
  }

  function renderTimelineUi() {
    const branch = activeBranch();
    const total = timeline.total;
    const step = timeline.playing
      ? Math.min(total, Math.max(0, Math.ceil(timeline.position)))
      : timeline.index;
    let moment;
    if (!total) moment = 'nothing here yet. your moments appear as you create.';
    else if (step <= 0) moment = 'the very beginning';
    else moment = describeMoment(step);
    if (step >= total && total && !timeline.playing) moment = `now · ${moment}`;
    dom.timelineMoment.textContent = timeline.message || moment;
    dom.timelineMoment.dataset.message = String(Boolean(timeline.message));
    dom.timelineBranch.textContent = project.branches.length > 1 ? `🌿 ${branch.name}` : '';
    // "of 51 moments": the last word steps aside on the narrowest phones
    const count = momentCount(step, total);
    const unit = / moments?$/.exec(count);
    dom.timelineCount.textContent = unit ? count.slice(0, unit.index) : count;
    if (unit) dom.timelineCount.append(Object.assign(document.createElement('span'), { className: 'timeline__count-unit', textContent: unit[0] }));

    if (timeline.open && timeline.drawnIndex !== timeline.index) {
      timeline.drawnIndex = timeline.index;
      drawTimelineTicks();
    }
    const fraction = total ? timeline.position / total : 1;
    dom.timelineFill.style.width = (fraction * 100) + '%';
    dom.timelineKnob.style.left = (fraction * 100) + '%';
    dom.timelineScrubber.setAttribute('aria-valuemax', String(total));
    dom.timelineScrubber.setAttribute('aria-valuenow', String(timeline.index));
    dom.timelineScrubber.setAttribute('aria-valuetext', `${momentCount(step, total)}: ${moment}`);
    dom.timelineScrubber.setAttribute('aria-disabled', String(total === 0));

    dom.playButton.dataset.playing = String(timeline.playing);
    dom.playButton.setAttribute('aria-label', timeline.playing ? 'pause' : 'play');
    dom.playButton.disabled = total === 0;
    dom.prevButton.disabled = total === 0 || (timeline.index <= 0 && !timeline.playing);
    dom.nextButton.disabled = total === 0 || timeline.index >= total;
    dom.speedButtons.forEach((b) => b.setAttribute('aria-checked', String(Number(b.dataset.speed) === timeline.speedIndex)));
  }

  // a line of soft dots, one for each moment (or a few, close together, in
  // long histories). moments up to the one shown are blue, later ones are
  // faint, undo and redo are amber, and green rings mark where this branch
  // grew from another. a range (the animation's moments) shows the dots
  // inside it brighter.
  function drawMoments(canvas, options) {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    const w = Math.round(width * ratio);
    const h = Math.round(height * ratio);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const { total, events, shown, range } = options;
    if (!total) return;
    const y = height / 2;
    const bins = Math.max(1, Math.min(total, Math.floor(width / 4)));
    const radius = Math.max(1.5, Math.min(3, (width / total) * 0.3));
    for (let b = 0; b < bins; b += 1) {
      const first = Math.floor((b * total) / bins);
      const last = Math.floor(((b + 1) * total) / bins); // moments first+1 … last
      let undoRedo = false;
      for (let i = first; i < last; i += 1) if (events[i].type !== 'op') undoRedo = true;
      const x = Math.min(width - radius, (last / total) * width);
      let lit = shown !== undefined && last <= shown;
      if (range) lit = last > range.start && last <= range.end;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      if (undoRedo) ctx.fillStyle = lit ? 'rgba(245, 175, 60, 0.9)' : 'rgba(245, 175, 60, 0.35)';
      else ctx.fillStyle = lit ? 'rgba(181, 229, 250, 0.95)' : 'rgba(223, 231, 244, 0.26)';
      ctx.fill();
    }
    (options.branchPoints || []).forEach((point) => {
      const x = (point / total) * width;
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.strokeStyle = '#34C759';
      ctx.lineWidth = 2;
      ctx.stroke();
    });
  }

  function drawTimelineTicks() {
    if (!timeline.open) return;
    drawMoments(dom.timelineTicks, {
      total: timeline.total,
      events: timeline.events,
      shown: timeline.index,
      branchPoints: H.branchPoints(project, project.activeId),
    });
  }

  // scrubbing: the first touch jumps to that spot; after that the playhead
  // follows the finger's movement, so the moment shown never jumps
  let scrubStop = null; // ends a scrub in progress (interrupted gestures)

  function setupScrubber() {
    const clamp = (f) => Math.min(1, Math.max(0, f));
    let drag = null;
    dom.timelineScrubber.addEventListener('pointerdown', (event) => {
      if (!timeline.total) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      try { dom.timelineScrubber.setPointerCapture(event.pointerId); } catch (e) { /* synthetic */ }
      const rect = dom.timelineScrubber.getBoundingClientRect();
      const fraction = clamp((event.clientX - rect.left) / rect.width);
      drag = { id: event.pointerId, x: event.clientX, fraction };
      scrubTo(Math.round(fraction * timeline.total));
    });
    dom.timelineScrubber.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const width = dom.timelineScrubber.getBoundingClientRect().width || 1;
      const k = Math.round(clamp(drag.fraction + (event.clientX - drag.x) / width) * timeline.total);
      if (k !== timeline.index) scrubTo(k);
    });
    const stop = () => { drag = null; };
    scrubStop = stop;
    dom.timelineScrubber.addEventListener('pointerup', stop);
    dom.timelineScrubber.addEventListener('pointercancel', stop);
    dom.timelineScrubber.addEventListener('lostpointercapture', stop);
    dom.timelineScrubber.addEventListener('keydown', (event) => {
      const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 }[event.key];
      if (step) {
        event.preventDefault();
        scrubTo(timeline.index + step);
      } else if (event.key === 'Home') {
        event.preventDefault();
        scrubTo(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        scrubTo(timeline.total);
      } else if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        togglePlayback();
      }
    });
  }

  // previous and next: one moment each; held down, they keep going
  function setupMomentSteps() {
    [dom.prevButton, dom.nextButton].forEach((button) => {
      const direction = button === dom.prevButton ? -1 : 1;
      let timer = null;
      let repeated = false;
      const stop = () => { clearTimeout(timer); timer = null; };
      button.addEventListener('pointerdown', (event) => {
        if (button.disabled || (event.pointerType === 'mouse' && event.button !== 0)) return;
        repeated = false;
        stop();
        const tick = (delay) => {
          timer = setTimeout(() => {
            if (button.disabled) return stop();
            repeated = true;
            scrubTo(timeline.index + direction);
            tick(70);
          }, delay);
        };
        tick(420);
      });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach((type) => button.addEventListener(type, stop));
      button.addEventListener('click', (event) => {
        if (repeated) {
          repeated = false;
          event.preventDefault();
          return;
        }
        scrubTo(timeline.index + direction);
      });
    });
  }

  // playback: one moment after another at a steady rhythm. each step
  // interpolates only what that moment changed (appear, disappear, move,
  // resize, rotate, canvas size); everything else stays still. pressing
  // play is asking to watch the artwork move, so playback animates even
  // with reduced motion (the interface itself still stays calm).
  function togglePlayback() {
    if (!timeline.total) return;
    if (timeline.playing) stopPlayback();
    else startPlayback();
  }

  function startPlayback() {
    if (!timeline.total) return;
    if (timeline.index >= timeline.total) showStateAt(0);
    timeline.playing = true;
    timeline.playState = H.stateAt(project, project.activeId, timeline.index);
    renderTimelineUi();
    playNextStep();
  }

  function playNextStep() {
    if (!timeline.playing) return;
    if (timeline.index >= timeline.total) {
      stopPlayback(false);
      showStateAt(timeline.total);
      return;
    }
    const state = timeline.playState;
    const before = { canvas: state.canvas, objects: state.objects };
    H.step(state, timeline.events[timeline.index]);
    const after = { canvas: state.canvas, objects: state.objects };
    const transition = H.makeTransition(before, after);
    const speed = PLAYBACK_SPEEDS[timeline.speedIndex];
    const duration = stepDuration(transition) / speed;
    const from = timeline.index;
    const startTime = performance.now();
    timeline.pending = { index: from + 1, after };

    const frame = (now) => {
      if (!timeline.playing) return;
      const t = Math.min(1, (now - startTime) / duration);
      timeline.scene = H.sceneAt(transition, stepMotion(t));
      timeline.position = from + t;
      renderTimelineUi();
      requestRender();
      if (t < 1) {
        timeline.frame = requestAnimationFrame(frame);
      } else {
        timeline.index = from + 1;
        timeline.scene = after;
        timeline.pending = null;
        playNextStep();
      }
    };
    timeline.frame = requestAnimationFrame(frame);
  }

  // one step's rhythm, shared by the timeline, the animation preview and
  // every export: a visible change takes a full beat, an invisible one
  // (a lock, a name) a short one; motion takes the first three quarters,
  // then a short rest
  function stepDuration(transition) {
    return transition.visible ? PLAYBACK_STEP_MS : PLAYBACK_STEP_MS * 0.4;
  }

  function stepMotion(t) {
    return easeInOut(Math.min(1, t / 0.75));
  }

  function easeInOut(t) {
    return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  }

  // pausing finishes the step in progress so the view shows a real moment
  function stopPlayback(render = true) {
    if (!timeline.playing) return;
    timeline.playing = false;
    cancelAnimationFrame(timeline.frame);
    if (timeline.pending) {
      timeline.index = timeline.pending.index;
      timeline.scene = timeline.pending.after;
      timeline.pending = null;
    }
    timeline.position = timeline.index;
    if (timeline.index >= timeline.total) timeline.scene = null;
    if (render) {
      renderTimelineUi();
      requestRender();
    }
  }

  // while closed, the data follows the work; ⏳ gives a small nod per change
  function refreshClosedTimeline(bump) {
    if (timeline.open || !dom.timeline) return;
    const before = timeline.total;
    refreshTimelineData();
    timeline.index = timeline.total;
    timeline.position = timeline.total;
    renderTimelineUi();
    if (bump && timeline.total !== before && !reducedMotion.matches) {
      const pill = dom.timelinePill;
      pill.classList.remove('is-bumped');
      void pill.offsetWidth; // restart the animation
      pill.classList.add('is-bumped');
    }
  }

  // erase emoji, timeline and branches (in the canvas panel): starts this
  // project over with the default canvas, no emoji, no moments and one
  // branch. the project itself, its name and its place in projects stay.
  // it asks first (see the canvas panel) and cannot be undone.
  function eraseEverything() {
    resetEditingState();
    stopPlayback(false);
    closeBranches({ focus: false });
    project = H.createProject({ canvas: { ...DEFAULT_CANVAS }, objects: [] });
    forgetBranchThumbs();
    setLiveState(H.latestState(project, project.activeId));
    nextOrder = 1;
    refreshTimelineData();
    onDocumentChanged();
    saveNeeded = true;
    saveNow();
    recenterView();
  }

  function showTimelineMessage(text) {
    timeline.message = text;
    renderTimelineUi();
    clearTimeout(timeline.messageTimer);
    timeline.messageTimer = setTimeout(() => {
      timeline.message = '';
      if (timeline.open) renderTimelineUi();
    }, 4200);
  }

  function onTimelineClick(event) {
    const button = event.target.closest('[data-timeline], [data-speed]');
    if (!button) return;
    if (button.dataset.speed !== undefined) {
      timeline.speedIndex = Number(button.dataset.speed);
      renderTimelineUi();
      return;
    }
    const action = button.dataset.timeline;
    if (action === 'play') togglePlayback();
    else if (action === 'branches') openBranches();
    else if (action === 'animate') openAnimate('timeline');
  }


  /* 17a. 🌿 branch your ideas (0.0.6)
     ------------------------------------------------------------------------
     branches are other directions for the same artwork. 🌱 grow a new
     branch starts one from the moment being explored in the timeline (not
     the latest one), keeping the branch it came from and everything after
     that moment. each branch shows a thumbnail of its latest artwork; up
     to five per project (the history model's limit).

     thumbnails are drawn with the export renderer (the artwork only: its
     background, no selection, no previews) into small canvases kept in
     memory, one per branch, and redrawn only when that branch has a new
     moment (its moment count and latest moment are part of the key).
     ======================================================================== */

  const BRANCH_THUMB_SIDE = 160;   // px, the longer side of a cached thumbnail
  const branchThumbs = new Map();  // branch id → { key, canvas, transparent }

  function forgetBranchThumbs() {
    branchThumbs.clear();
  }

  function branchThumb(id) {
    // the project, how many moments the branch has and the id of its
    // latest one: history only grows (undo and redo add moments too), so
    // any change gives a new key, and the id guards against any replacement
    const moments = H.chronology(project, id);
    const last = moments[moments.length - 1];
    const key = `${currentProject ? currentProject.id : ''}|${moments.length}|${last ? last.id || '' : ''}`;
    const cached = branchThumbs.get(id);
    if (cached && cached.key === key) return cached;
    const state = H.latestState(project, id);
    const entry = { key, ...renderThumb(state) };
    branchThumbs.set(id, entry);
    return entry;
  }

  function renderThumb(state) {
    const scale = BRANCH_THUMB_SIDE / Math.max(state.canvas.width, state.canvas.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(state.canvas.width * scale));
    canvas.height = Math.max(1, Math.round(state.canvas.height * scale));
    const ctx = canvas.getContext('2d');
    if (ctx) renderArtwork(ctx, state, scale);
    return { canvas, transparent: state.canvas.background === TRANSPARENT };
  }

  function paintThumb(target, thumb) {
    target.width = thumb.canvas.width;
    target.height = thumb.canvas.height;
    target.dataset.transparent = String(thumb.transparent);
    const ctx = target.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, target.width, target.height);
    ctx.drawImage(thumb.canvas, 0, 0);
  }

  function openBranches() {
    if (!timeline.open) return;
    stopPlayback();
    timeline.branchesOpen = true;
    timeline.confirmId = null;
    timeline.renamingId = null;
    renderBranches();
    dom.timeline.inert = true;
    showAnimated(dom.branches);
    dom.branchesGrow.focus({ preventScroll: true });
  }

  function closeBranches(options = {}) {
    if (!timeline.branchesOpen) return;
    timeline.branchesOpen = false;
    timeline.confirmId = null;
    timeline.renamingId = null;
    dom.timeline.inert = false;
    hideAnimated(dom.branches);
    if (options.focus !== false) dom.timeline.querySelector('[data-timeline="branches"]').focus({ preventScroll: true });
  }

  function renderBranches() {
    const k = timeline.index;
    const total = timeline.total;
    const canGrow = H.canCreateBranch(project);
    let from;
    if (k >= total) from = total ? `from now · ${describeMoment(total)}` : 'from the empty canvas';
    else if (k === 0) from = 'from the very beginning';
    else from = `from moment ${k} of ${total} · ${describeMoment(k)}`;
    dom.branchesFrom.textContent = from;
    paintThumb(dom.branchesGrowThumb, renderThumb(k >= total ? doc : H.stateAt(project, project.activeId, k)));
    dom.branchesGrow.setAttribute('aria-disabled', String(!canGrow));
    dom.branchesLimit.hidden = canGrow;
    dom.branchesLimit.textContent = canGrow ? '' :
      `${H.MAX_BRANCHES} branches is as many as a project can hold, and all of them are safe. to grow another, first delete one you no longer need.`;
    dom.branchesCount.textContent = `${project.branches.length} of ${H.MAX_BRANCHES}`;

    const list = dom.branchesList;
    list.textContent = '';
    const only = project.branches.length <= 1;
    project.branches.forEach((branch) => {
      const active = branch.id === project.activeId;
      const card = document.createElement('li');
      card.className = 'branch-card';
      card.dataset.id = branch.id;
      if (active) card.dataset.active = 'true';

      if (timeline.confirmId === branch.id) {
        const text = document.createElement('span');
        text.className = 'branch-card__confirm';
        text.textContent = `delete “${branch.name}” and its moments?`;
        card.append(text,
          branchButton('confirm-delete', 'delete', 'branch-card__danger', `delete ${branch.name}`),
          branchButton('cancel-delete', 'keep', 'branch-card__plain', `keep ${branch.name}`));
      } else if (timeline.renamingId === branch.id) {
        const input = document.createElement('input');
        input.className = 'branch-card__input';
        input.value = branch.name;
        input.maxLength = 40;
        input.setAttribute('aria-label', 'branch name');
        input.dataset.branchInput = branch.id;
        card.append(input, branchButton('save-name', 'done', 'branch-card__plain', 'save name'));
      } else {
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'branch-card__open';
        open.dataset.branchAction = 'switch';
        const count = H.chronology(project, branch.id).length;
        open.setAttribute('aria-label', active
          ? `${branch.name}, currently exploring, ${plural(count, 'moment')}`
          : `explore ${branch.name}, ${plural(count, 'moment')}`);
        if (active) open.setAttribute('aria-current', 'true');
        const thumb = document.createElement('canvas');
        thumb.className = 'branch-thumb';
        thumb.setAttribute('aria-hidden', 'true');
        paintThumb(thumb, branchThumb(branch.id));
        const text = document.createElement('span');
        text.className = 'branch-card__text';
        text.setAttribute('aria-hidden', 'true');
        const name = document.createElement('span');
        name.className = 'branch-card__name';
        name.textContent = branch.name;
        const meta = document.createElement('span');
        meta.className = 'branch-card__meta';
        meta.textContent = plural(count, 'moment');
        text.append(name);
        if (active) {
          const badge = document.createElement('span');
          badge.className = 'branch-card__badge';
          badge.textContent = 'currently exploring';
          text.append(badge);
        }
        text.append(meta);
        open.append(thumb, text);
        const rename = branchButton('rename', '✏️', 'branch-card__icon', `rename ${branch.name}`);
        rename.dataset.name = 'rename';
        const remove = branchButton('delete', '🗑️', 'branch-card__icon', `delete ${branch.name}`);
        remove.dataset.name = active ? 'explore another branch first' : only ? 'the only branch' : 'delete';
        if (active || only) remove.setAttribute('aria-disabled', 'true');
        card.append(open, rename, remove);
      }
      list.appendChild(card);
    });

    const input = list.querySelector('[data-branch-input]');
    if (input) {
      input.focus();
      input.select();
    }
  }

  function branchButton(action, label, className, ariaLabel) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.dataset.branchAction = action;
    button.setAttribute('aria-label', ariaLabel);
    button.textContent = label;
    return button;
  }

  // 🌱: a new branch from the moment being explored becomes the one you
  // continue with; the branch it came from keeps all of its moments
  function growBranch() {
    if (!H.canCreateBranch(project)) {
      dom.branchesLimit.hidden = false;
      return;
    }
    stopPlayback(false);
    const k = Math.min(timeline.index, timeline.total);
    const branch = H.createBranch(project, project.activeId, k);
    if (!branch) return;
    project.activeId = branch.id;
    setLiveState(H.latestState(project, branch.id));
    selection.ids = new Set();
    selection.editing = false;
    selection.frame = null;
    closeTimeline({ restore: false });
    onDocumentChanged();
    showCaption(`growing ${branch.name}`, dom.timelinePill);
  }

  function switchBranch(id) {
    if (id === project.activeId || !H.getBranch(project, id)) return;
    stopPlayback(false);
    project.activeId = id;
    setLiveState(H.latestState(project, id));
    // the selection belongs to the branch you left
    if (timeline.saved) {
      timeline.saved.ids = [];
      timeline.saved.editing = false;
    }
    refreshTimelineData();
    showStateAt(timeline.total);
    drawTimelineTicks();
    updateHistoryButtons();
    syncCanvasPanel();
    scheduleSave();
    renderBranches();
    const current = dom.branchesList.querySelector('[data-active] .branch-card__open');
    if (current) current.focus({ preventScroll: true });
  }

  function saveBranchName(id) {
    const input = dom.branchesList.querySelector(`[data-branch-input="${id}"]`);
    if (input) H.renameBranch(project, id, input.value);
    timeline.renamingId = null;
    renderBranches();
    renderTimelineUi();
    scheduleSave();
  }

  function onBranchesClick(event) {
    const button = event.target.closest('[data-branch-action]');
    if (!button) return;
    const action = button.dataset.branchAction;
    if (action === 'close') {
      closeBranches();
      return;
    }
    if (action === 'grow') {
      if (button.getAttribute('aria-disabled') === 'true') {
        dom.branchesLimit.hidden = false;
        return;
      }
      growBranch();
      return;
    }
    const id = button.closest('[data-id]').dataset.id;
    if (button.dataset.name) showCaption(button.dataset.name, button);
    if (button.getAttribute('aria-disabled') === 'true') return;

    if (action === 'switch') switchBranch(id);
    else if (action === 'rename') {
      timeline.renamingId = id;
      timeline.confirmId = null;
      renderBranches();
    } else if (action === 'save-name') saveBranchName(id);
    else if (action === 'delete') {
      timeline.confirmId = id;
      timeline.renamingId = null;
      renderBranches();
    } else if (action === 'cancel-delete') {
      timeline.confirmId = null;
      renderBranches();
    } else if (action === 'confirm-delete') {
      H.deleteBranch(project, id);
      branchThumbs.delete(id);
      timeline.confirmId = null;
      refreshTimelineData();
      drawTimelineTicks();
      renderBranches();
      renderTimelineUi();
      scheduleSave();
    }
  }

  function onBranchesKeyDown(event) {
    const input = event.target.closest('[data-branch-input]');
    if (!input) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      saveBranchName(input.dataset.branchInput);
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      timeline.renamingId = null;
      renderBranches();
    }
  }


  /* 17b. 🎞️ bring your creation to life (0.0.6)
     ------------------------------------------------------------------------
     one animation interface, opened from 🎞️ animate in the timeline or
     🎞️ animation in 💌. it turns a stretch of the active branch's moments
     into an animation: the artwork as it was at the first moment chosen,
     then each later moment up to the last one, with the timeline's own
     transitions (moves, resizes and turns glide; groups swing around their
     center; adds, deletes, mirrors and background changes switch at once).
     the history never changes.

     the preview, the gif and the video all read the same sequence through
     one walker (createAnimWalker): a time in, the scene at that time out.
     the preview asks at screen refresh times, the gif every 1/15 s, the
     video every 1/30 s; all of them use the same holds, steps and easing.

     video: h.264 in mp4, made on this device with the browser's own
     encoder (webcodecs VideoEncoder) and packed by js/mp4.js. offered only
     where the encoder says it can make h.264. gif: js/gif.js in a worker.
     ======================================================================== */

  const ANIM_SPEEDS = [0.5, 1, 2];
  const ANIM_START_HOLD = 500;     // ms (at 1×) the first moment stays
  const ANIM_END_HOLD = 1200;      // ms (at 1×) the last moment stays (loops, video)
  const GIF_FPS = 15;
  const GIF_LONG_SIDE = 480;       // px, the default size (longer side)
  const GIF_SMALL_SIDE = 320;      // px, offered when an animation is long
  const GIF_MAX_PIXELS = 120e6;    // total frame pixels allowed per gif
  const VIDEO_FPS = 30;
  const VIDEO_TIMESCALE = 90000;   // mp4 time units per second
  const VIDEO_FULL = { long: 1920, short: 1080, label: '1080p' };
  const VIDEO_REDUCED = { long: 1280, short: 720, label: '720p' };
  const VIDEO_MAX_MS = 10 * 60 * 1000;
  // baseline first: it never reorders frames, and every player knows it
  const VIDEO_CODECS = ['avc1.420028', 'avc1.4D0028', 'avc1.640028'];

  const anim = {
    open: false,
    from: null,          // 'timeline' or 'export'
    start: 0,
    end: 0,
    active: 'end',       // the handle moved last
    speedIndex: 1,
    loop: true,
    format: null,        // 'mp4' or 'gif' (null: the best available)
    videoBg: '#000000',  // for videos of transparent artwork
    allowReduced: false, // the 720p video offered when 1080p is not possible
    gifSmall: false,     // the 320px gif offered when a gif would be huge
    info: null,          // the range's facts: { key, base, changes, transparent, canvas }
    playing: false,
    t: 0,
    t0: 0,
    raf: null,
    walker: null,
    job: null,
    result: null,
    status: '',
  };

  // can this browser make an h.264 video? (checked once, in the background)
  let videoSupport = null; // null: still checking · false: no · { codec }: yes

  async function detectVideoSupport() {
    const full = await findVideoConfig(1080, 1920);
    const reduced = full ? null : await findVideoConfig(720, 1280);
    // remembers whether full quality looked possible, so the format card
    // never promises 1080p on a device that can only make 720p
    videoSupport = full ? { ...full, full: true } : reduced ? { ...reduced, full: false } : false;
    updateAnimationFormats();
    if (anim.open) renderAnimate();
  }

  async function findVideoConfig(width, height) {
    if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined' || !window.MojiMp4) return null;
    for (const codec of VIDEO_CODECS) {
      const config = { codec, width, height, bitrate: videoBitrate(width, height), framerate: VIDEO_FPS, avc: { format: 'avc' } };
      try {
        const result = await VideoEncoder.isConfigSupported(config);
        if (result && result.supported) return config;
      } catch (error) { /* this one is not available */ }
    }
    return null;
  }

  function videoBitrate(width, height) {
    return Math.min(12e6, Math.round(width * height * VIDEO_FPS * 0.13));
  }

  // the video's size: the artwork's shape, up to 1920 on the long side and
  // 1080 on the short one (1080 × 1920 for 9:16), even numbers for h.264
  function videoSize(canvas, limits) {
    const long = Math.max(canvas.width, canvas.height);
    const short = Math.min(canvas.width, canvas.height);
    const scale = Math.min(limits.long / long, limits.short / short);
    const even = (n) => Math.max(2, Math.round(n / 2) * 2);
    return { width: even(canvas.width * scale), height: even(canvas.height * scale) };
  }

  function updateAnimationFormats() {
    const label = dom.exportMenu && dom.exportMenu.querySelector('[data-formats]');
    if (label) label.textContent = videoSupport ? 'MP4 · GIF' : 'GIF';
  }

  function animSpeed() {
    return ANIM_SPEEDS[anim.speedIndex];
  }

  function animFormat() {
    if (anim.format === 'mp4' && !videoSupport) return 'gif';
    return anim.format || (videoSupport ? 'mp4' : 'gif');
  }

  // a loop or a video lingers on the last moment; a gif that plays once
  // simply stays there
  function endHoldMs() {
    return animFormat() === 'mp4' || anim.loop ? ANIM_END_HOLD : 0;
  }

  function animDuration() {
    if (!anim.info) return 0;
    return (ANIM_START_HOLD + anim.info.base + endHoldMs()) / animSpeed();
  }

  function openAnimate(from) {
    if (anim.open) return;
    if (from === 'export') {
      closePanel();
      setToolsExpanded(false);
      openTimeline(); // pauses placing and keeps the selection, like exploring
    }
    if (!timeline.open) return;
    stopPlayback(false);
    closeBranches({ focus: false });
    anim.open = true;
    anim.from = from;
    anim.returnFocus = from === 'timeline' ? dom.timeline.querySelector('[data-timeline="animate"]') : dom.toolsAnchor;
    anim.start = 0;
    // from the timeline, the moment being explored is a natural last moment
    anim.end = from === 'timeline' && timeline.index > 0 && timeline.index < timeline.total ? timeline.index : timeline.total;
    anim.active = 'end';
    anim.allowReduced = false;
    anim.gifSmall = false;
    anim.status = '';
    anim.info = null;
    clearAnimResult();
    document.body.dataset.animate = 'open';
    document.body.dataset.animateFrom = from;
    dom.timeline.inert = true;
    showAnimated(dom.scrim);
    showAnimated(dom.animate);
    analyzeRange();
    sizePreview();
    resetPreview();
    renderAnimate();
    requestAnimationFrame(() => {
      drawRangeMoments();
      sizePreview();
      showPreviewMoment(anim.end);
    });
    dom.animate.querySelector('[data-animate="play"]').focus({ preventScroll: true });
  }

  function closeAnimate(options = {}) {
    if (!anim.open) return;
    stopPreview();
    cancelAnimExport(true);
    clearAnimResult();
    anim.open = false;
    delete document.body.dataset.animate;
    delete document.body.dataset.animateFrom;
    dom.timeline.inert = false;
    hideAnimated(dom.scrim);
    hideAnimated(dom.animate);
    const from = anim.from;
    anim.from = null;
    if (options.fromTimeline) return;
    if (from === 'export') {
      closeTimeline({ focus: false });
      if (anim.returnFocus && !dom.toolsBar.inert) anim.returnFocus.focus({ preventScroll: true });
    } else if (anim.returnFocus) {
      anim.returnFocus.focus({ preventScroll: true });
    }
  }

  // the facts the interface needs about the chosen moments, worked out
  // once per range: how long its steps take at 1×, whether any of them
  // changes what you see, whether any moment is transparent, and the
  // canvas the animation is framed in (the last moment's)
  function analyzeRange() {
    const total = timeline.total;
    const key = `${project.activeId}|${total}|${anim.start}|${anim.end}`;
    if (anim.info && anim.info.key === key) return anim.info;
    const events = H.chronology(project, project.activeId);
    const state = H.stateAt(project, project.activeId, anim.start);
    let base = 0;
    let changes = 0;
    let transparent = state.canvas.background === TRANSPARENT;
    let signature = looksOf(state);
    for (let i = anim.start; i < anim.end; i += 1) {
      const before = { canvas: state.canvas, objects: state.objects };
      H.step(state, events[i]);
      const after = { canvas: state.canvas, objects: state.objects };
      base += stepDuration(H.makeTransition(before, after));
      const next = looksOf(state);
      if (next !== signature) changes += 1;
      signature = next;
      if (state.canvas.background === TRANSPARENT) transparent = true;
    }
    anim.info = { key, base, changes, transparent, canvas: { ...state.canvas } };
    return anim.info;
  }

  // what a moment looks like, as text: two moments that look alike match
  function looksOf(state) {
    const c = state.canvas;
    let text = `${c.width}x${c.height}:${c.background}`;
    for (const o of state.objects) {
      if (o.hidden) continue;
      text += `|${o.id}:${o.emoji}:${o.x}:${o.y}:${o.size}:${o.rotation || 0}:${o.flipX ? 1 : 0}${o.flipY ? 1 : 0}`;
    }
    return text;
  }

  // the scene at time t (ms, at the chosen speed) of the chosen moments.
  // times only move forward; a new walker starts again from the beginning
  function createAnimWalker(range, speed) {
    const events = H.chronology(project, project.activeId);
    const state = H.stateAt(project, project.activeId, range.start);
    const first = { canvas: state.canvas, objects: state.objects };
    const hold = ANIM_START_HOLD / speed;
    let i = range.start;
    let current = null;
    let segmentStart = hold;
    let last = first;
    return {
      at(t) {
        if (t < hold) return { scene: first, moment: range.start };
        for (;;) {
          if (!current) {
            if (i >= range.end) return { scene: last, moment: range.end };
            const before = { canvas: state.canvas, objects: state.objects };
            H.step(state, events[i]);
            const after = { canvas: state.canvas, objects: state.objects };
            const transition = H.makeTransition(before, after);
            current = { transition, after, start: segmentStart, duration: stepDuration(transition) / speed };
          }
          if (t < current.start + current.duration) {
            const u = (t - current.start) / current.duration;
            return { scene: H.sceneAt(current.transition, stepMotion(u)), moment: i + u };
          }
          segmentStart = current.start + current.duration;
          last = current.after;
          i += 1;
          current = null;
        }
      },
    };
  }

  // a scene as the chosen format shows it: a video has no transparency, so
  // a transparent moment gets the chosen video background
  function sceneForFormat(sceneState, format) {
    if (format === 'mp4' && sceneState.canvas.background === TRANSPARENT) {
      return { canvas: { ...sceneState.canvas, background: anim.videoBg }, objects: sceneState.objects };
    }
    return sceneState;
  }

  // draws one scene into a frame of the animation's size: framed by the
  // range's last canvas, scaled to fit (a canvas size change inside the
  // range keeps its proportions), the rest of the frame in its background
  function drawAnimFrame(ctx, width, height, sceneState, format) {
    const shown = sceneForFormat(sceneState, format);
    const s = Math.min(width / shown.canvas.width, height / shown.canvas.height);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (shown.canvas.background !== TRANSPARENT) {
      ctx.fillStyle = shown.canvas.background;
      ctx.fillRect(0, 0, width, height);
    }
    renderArtwork(ctx, shown, s);
  }

  // ----- the preview -----

  function sizePreview() {
    if (!anim.open || !anim.info) return;
    const stage = dom.animateStage;
    const canvas = anim.info.canvas;
    const maxW = Math.max(80, stage.clientWidth - 20);
    // two columns: as tall as the dialog allows; phones: compact, since it
    // stays at the top while the settings scroll beneath it
    const wide = window.matchMedia('(min-width: 860px) and (min-height: 560px)').matches;
    const limit = wide ? Math.min(620, window.innerHeight - 260)
      : window.innerHeight < 600 ? window.innerHeight * 0.3 : Math.min(300, window.innerHeight * 0.3);
    const maxH = Math.max(110, limit);
    const s = Math.min(maxW / canvas.width, maxH / canvas.height);
    const cssW = Math.max(1, Math.round(canvas.width * s));
    const cssH = Math.max(1, Math.round(canvas.height * s));
    const ratio = window.devicePixelRatio || 1;
    const el = dom.animateCanvas;
    el.style.width = cssW + 'px';
    el.style.height = cssH + 'px';
    el.width = Math.round(cssW * ratio);
    el.height = Math.round(cssH * ratio);
    if (anim.frameScene) paintPreview(anim.frameScene);
  }

  function paintPreview(sceneState) {
    anim.frameScene = sceneState;
    const el = dom.animateCanvas;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    const format = animFormat();
    drawAnimFrame(ctx, el.width, el.height, sceneState, format);
    // the checkerboard behind a transparent gif is an editing aid only
    el.dataset.transparent = String(format === 'gif' && sceneState.canvas.background === TRANSPARENT);
  }

  function showPreviewMoment(k) {
    if (!anim.open) return;
    const state = H.stateAt(project, project.activeId, Math.max(0, Math.min(k, timeline.total)));
    paintPreview({ canvas: state.canvas, objects: state.objects });
  }

  function resetPreview() {
    stopPreview();
    anim.t = 0;
    anim.walker = null;
    renderPreviewClock();
  }

  function togglePreview() {
    if (anim.playing) stopPreview();
    else startPreview();
  }

  function startPreview() {
    if (!anim.info || anim.end <= anim.start) return;
    const total = animDuration();
    if (!anim.walker || anim.t >= total) {
      anim.walker = createAnimWalker({ start: anim.start, end: anim.end }, animSpeed());
      anim.t = 0;
    }
    anim.playing = true;
    anim.t0 = performance.now() - anim.t;
    renderAnimate();
    const frame = (now) => {
      if (!anim.playing) return;
      let t = now - anim.t0;
      if (t >= total) {
        // a gif that plays once stops on its last moment; everything else
        // starts again, so you can watch it more than once
        if (animFormat() === 'gif' && !anim.loop) {
          anim.t = total;
          paintPreview(anim.walker.at(total).scene);
          stopPreview();
          return;
        }
        anim.walker = createAnimWalker({ start: anim.start, end: anim.end }, animSpeed());
        anim.t0 = now;
        t = 0;
      }
      anim.t = t;
      paintPreview(anim.walker.at(t).scene);
      renderPreviewClock();
      anim.raf = requestAnimationFrame(frame);
    };
    anim.raf = requestAnimationFrame(frame);
  }

  function stopPreview() {
    if (!anim.playing) return;
    anim.playing = false;
    cancelAnimationFrame(anim.raf);
    renderAnimate();
  }

  function formatSeconds(ms) {
    return (ms / 1000).toFixed(1) + ' s';
  }

  function renderPreviewClock() {
    const total = animDuration();
    dom.animateTime.textContent = total ? `${formatSeconds(Math.min(anim.t, total))} / ${formatSeconds(total)}` : '';
    dom.animateProgress.style.width = total ? (Math.min(1, anim.t / total) * 100) + '%' : '0%';
  }

  // ----- choosing moments -----

  function drawRangeMoments() {
    if (!anim.open) return;
    drawMoments(dom.animRangeTicks, {
      total: timeline.total,
      events: timeline.events,
      range: { start: anim.start, end: anim.end },
    });
  }

  function setAnimHandle(which, value) {
    const total = timeline.total;
    const k = Math.round(value);
    if (which === 'start') anim.start = Math.max(0, Math.min(k, anim.end - 1));
    else anim.end = Math.min(total, Math.max(k, anim.start + 1));
    anim.active = which;
    onAnimSettingsChanged();
    showPreviewMoment(which === 'start' ? anim.start : anim.end);
    drawRangeMoments();
  }

  // anything that changes the animation makes a new one: the preview starts
  // over and a finished export is put away (the other settings stay)
  function onAnimSettingsChanged() {
    if (anim.job) cancelAnimExport(true);
    clearAnimResult();
    anim.status = '';
    anim.allowReduced = false;
    anim.gifSmall = false;
    analyzeRange();
    resetPreview();
    renderAnimate();
  }

  function setupAnimRange() {
    const rail = dom.animRange;
    let drag = null;
    const clamp = (f) => Math.min(1, Math.max(0, f));
    rail.addEventListener('pointerdown', (event) => {
      if (!timeline.total) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      const rect = rail.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const at = (k) => (k / timeline.total) * rect.width;
      let which = event.target.closest('[data-handle]') && event.target.closest('[data-handle]').dataset.handle;
      if (!which) {
        // the nearer handle comes to the finger
        const toStart = Math.abs(x - at(anim.start));
        const toEnd = Math.abs(x - at(anim.end));
        which = toStart < toEnd || (toStart === toEnd && x < at(anim.start)) ? 'start' : 'end';
        setAnimHandle(which, clamp(x / rect.width) * timeline.total);
      }
      try { rail.setPointerCapture(event.pointerId); } catch (e) { /* synthetic */ }
      drag = { id: event.pointerId, x: event.clientX, from: anim[which], which };
      dom.animHandles[which].focus({ preventScroll: true });
      event.preventDefault();
    });
    rail.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const width = rail.getBoundingClientRect().width || 1;
      const k = Math.round(drag.from + ((event.clientX - drag.x) / width) * timeline.total);
      if (k !== anim[drag.which]) setAnimHandle(drag.which, k);
    });
    const stop = () => { drag = null; };
    rail.addEventListener('pointerup', stop);
    rail.addEventListener('pointercancel', stop);
    rail.addEventListener('lostpointercapture', stop);
    Object.entries(dom.animHandles).forEach(([which, handle]) => {
      handle.addEventListener('keydown', (event) => {
        const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 }[event.key];
        if (step) setAnimHandle(which, anim[which] + step);
        else if (event.key === 'Home') setAnimHandle(which, 0);
        else if (event.key === 'End') setAnimHandle(which, timeline.total);
        else return;
        event.preventDefault();
      });
    });
  }

  function rangeEndText(k) {
    if (k <= 0) return 'the very beginning';
    return `moment ${k} · ${describeMoment(k)}`;
  }

  // why exporting is not possible right now, or '' when it is
  function exportBlocker() {
    if (!timeline.total) return 'add a few emoji first, then come back to bring them to life.';
    if (anim.info && !anim.info.changes) return 'nothing you can see changes between these moments, so there is nothing to animate. try choosing more moments.';
    return '';
  }

  function renderAnimate() {
    if (!anim.open) return;
    const total = Math.max(1, timeline.total);
    const a = (anim.start / total) * 100;
    const b = (anim.end / total) * 100;
    dom.animRangeBand.style.left = a + '%';
    dom.animRangeBand.style.width = (b - a) + '%';
    Object.entries(dom.animHandles).forEach(([which, handle]) => {
      const k = anim[which];
      handle.style.left = ((k / total) * 100) + '%';
      handle.dataset.active = String(anim.active === which);
      handle.setAttribute('aria-valuemin', which === 'start' ? '0' : String(anim.start + 1));
      handle.setAttribute('aria-valuemax', which === 'start' ? String(Math.max(0, anim.end - 1)) : String(timeline.total));
      handle.setAttribute('aria-valuenow', String(k));
      handle.setAttribute('aria-valuetext', rangeEndText(k));
    });
    dom.animEnds.start.textContent = rangeEndText(anim.start);
    dom.animEnds.end.textContent = rangeEndText(anim.end);
    const steps = anim.end - anim.start;
    const blocker = exportBlocker();
    dom.animRangeNote.hidden = !blocker && !timeline.total;
    dom.animRangeNote.textContent = blocker || '';
    if (!blocker && timeline.total) {
      dom.animRangeNote.hidden = false;
      dom.animRangeNote.textContent = `${plural(steps, 'moment')} come to life.`.replace('1 moment come', '1 moment comes');
    }

    dom.animSpeedButtons.forEach((button) => button.setAttribute('aria-checked', String(Number(button.dataset.animSpeed) === anim.speedIndex)));
    const duration = animDuration();
    dom.animDuration.textContent = duration ? `about ${formatSeconds(duration).replace(' s', ' seconds')}` : '';

    const format = animFormat();
    dom.formatCards.forEach((card) => {
      const kind = card.dataset.format;
      const unavailable = kind === 'mp4' && !videoSupport;
      card.setAttribute('aria-checked', String(kind === format));
      card.setAttribute('aria-disabled', String(unavailable));
      const detail = card.querySelector('.format-card__detail');
      if (kind === 'mp4') {
        if (videoSupport === null) detail.textContent = 'checking this browser…';
        else if (!videoSupport) detail.textContent = 'not available in this browser';
        else {
          const reduced = anim.allowReduced || !videoSupport.full;
          const size = anim.info ? videoSize(anim.info.canvas, reduced ? VIDEO_REDUCED : VIDEO_FULL) : null;
          detail.textContent = size ? `${size.width} × ${size.height} · 30 fps` : '30 fps';
          if (reduced) detail.textContent += ` · ${VIDEO_REDUCED.label} on this device`;
        }
      } else {
        const side = anim.gifSmall ? GIF_SMALL_SIDE : GIF_LONG_SIDE;
        detail.textContent = `${side}px · up to 256 colors`;
      }
    });
    dom.animOptions.forEach((options) => { options.hidden = options.dataset.for !== format; });
    dom.animLoopButtons.forEach((button) => button.setAttribute('aria-checked', String((button.dataset.loop === 'true') === anim.loop)));
    dom.animVideoBg.hidden = !(anim.info && anim.info.transparent);
    dom.animBgButtons.forEach((button) => button.setAttribute('aria-checked', String(button.dataset.videobg === anim.videoBg)));

    dom.animPlay.dataset.playing = String(anim.playing);
    dom.animPlay.setAttribute('aria-label', anim.playing ? 'pause the preview' : 'play the preview');
    dom.animPlay.disabled = steps < 1 || !timeline.total;

    const job = anim.job;
    const result = anim.result;
    dom.animGo.hidden = Boolean(job || result);
    dom.animGo.setAttribute('aria-disabled', String(Boolean(blocker)));
    let go = 'export animation';
    if (format === 'mp4' && anim.allowReduced) go = `export video at ${VIDEO_REDUCED.label}`;
    if (format === 'gif' && anim.gifSmall) go = 'export a smaller gif';
    dom.animGoLabel.textContent = go;
    dom.animGo.setAttribute('aria-label', blocker ? `${go}: ${blocker}` : go);
    dom.animJob.hidden = !job;
    if (job) {
      const percent = Math.round(job.progress * 100);
      dom.animBar.firstElementChild.style.width = percent + '%';
      dom.animBar.setAttribute('aria-valuenow', String(percent));
    }
    dom.animResult.hidden = !result;
    dom.animShare.hidden = !(result && result.shareable);
    let status = anim.status;
    if (job) status = `${job.kind === 'mp4' ? 'making your video' : 'making your gif'}… ${Math.round(job.progress * 100)}%`;
    else if (result && !status) status = `${result.kind === 'mp4' ? 'your video' : 'your gif'} is ready · ${result.detail} · ${formatBytes(result.blob.size)}`;
    else if (!status && blocker && timeline.total) status = '';
    dom.animStatus.textContent = status;
    renderPreviewClock();
  }

  function formatBytes(n) {
    return n >= 1e6 ? (n / 1e6).toFixed(1) + ' mb' : Math.max(1, Math.round(n / 1e3)) + ' kb';
  }

  function onAnimateClick(event) {
    const target = event.target;
    const speed = target.closest('[data-anim-speed]');
    const format = target.closest('[data-format]');
    const loop = target.closest('[data-loop]');
    const bg = target.closest('[data-videobg]');
    const action = target.closest('[data-animate]');
    if (speed) {
      anim.speedIndex = Number(speed.dataset.animSpeed);
      onAnimSettingsChanged();
    } else if (format) {
      if (format.getAttribute('aria-disabled') === 'true') {
        anim.status = videoSupport === null
          ? 'still checking whether this browser can make videos…'
          : 'this browser can’t make mp4 videos on this device, so animations are saved as gifs.';
        renderAnimate();
        return;
      }
      anim.format = format.dataset.format;
      onAnimSettingsChanged();
      if (anim.frameScene) paintPreview(anim.frameScene);
    } else if (loop) {
      anim.loop = loop.dataset.loop === 'true';
      onAnimSettingsChanged();
    } else if (bg) {
      anim.videoBg = bg.dataset.videobg;
      onAnimSettingsChanged();
      if (anim.frameScene) paintPreview(anim.frameScene);
    } else if (action) {
      const kind = action.dataset.animate;
      if (kind === 'close') closeAnimate();
      else if (kind === 'play') togglePreview();
      else if (kind === 'export') {
        if (action.getAttribute('aria-disabled') === 'true') {
          anim.status = exportBlocker();
          renderAnimate();
          return;
        }
        exportAnimation();
      } else if (kind === 'cancel') cancelAnimExport();
      else if (kind === 'share') shareAnimResult();
      else if (kind === 'download') {
        if (anim.result) downloadBlob(anim.result.blob, anim.result.name);
      }
    }
  }

  // segmented controls move with the arrow keys, like radio buttons
  function onAnimateKeyDown(event) {
    const button = event.target.closest('[role="radio"]');
    if (!button || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const group = [...button.closest('[role="radiogroup"]').querySelectorAll('[role="radio"]')]
      .filter((b) => b.getAttribute('aria-disabled') !== 'true');
    const i = group.indexOf(button);
    const next = group[(i + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1) + group.length) % group.length];
    if (!next) return;
    event.preventDefault();
    next.click();
    next.focus();
  }

  // ----- export -----

  function animFileName(extension) {
    return exportFileName().replace(/\.png$/, '.' + extension).replace('moji-', 'moji-animation-');
  }

  async function exportAnimation() {
    if (anim.job || exportBlocker()) return;
    stopPreview();
    anim.status = '';
    if (animFormat() === 'mp4') await exportVideo();
    else await exportGif();
  }

  function startAnimJob(kind) {
    const job = { kind, cancelled: false, progress: 0, cleanup: [] };
    anim.job = job;
    renderAnimate();
    return job;
  }

  function finishAnimJob(job) {
    job.cleanup.forEach((fn) => { try { fn(); } catch (e) { /* already gone */ } });
    job.cleanup = [];
    if (anim.job === job) anim.job = null;
    if (anim.open) renderAnimate();
  }

  function cancelAnimExport(quiet) {
    const job = anim.job;
    if (!job) return;
    job.cancelled = true;
    finishAnimJob(job);
    if (!quiet) {
      anim.status = 'export cancelled. nothing was saved.';
      renderAnimate();
    }
  }

  function shareableFile(blob, name, type) {
    try {
      const file = new File([blob], name, { type });
      return Boolean(navigator.canShare && navigator.share && navigator.canShare({ files: [file] }));
    } catch (error) {
      return false;
    }
  }

  function setAnimResult(blob, name, type, kind, detail) {
    anim.result = { blob, name, type, kind, detail, shareable: shareableFile(blob, name, type) };
  }

  function clearAnimResult() {
    anim.result = null;
  }

  // the share sheet decides where the file goes (photos, messages, files…);
  // opening it does not mean anything was saved
  async function shareAnimResult() {
    const result = anim.result;
    if (!result) return;
    try {
      await navigator.share({ files: [new File([result.blob], result.name, { type: result.type })], title: 'moji' });
    } catch (error) {
      if (error && error.name === 'AbortError') return; // the sheet was closed
      anim.status = 'sharing isn’t available here. use download instead.';
      renderAnimate();
    }
  }

  const yieldToInterface = () => new Promise((resolve) => setTimeout(resolve, 0));

  // gif: a frame every 1/15 s from the walker, identical frames merged into
  // one longer frame, encoded in a worker a few frames at a time
  async function exportGif() {
    const info = analyzeRange();
    const speed = animSpeed();
    const side = anim.gifSmall ? GIF_SMALL_SIDE : GIF_LONG_SIDE;
    const scale = side / Math.max(info.canvas.width, info.canvas.height);
    const width = Math.max(1, Math.round(info.canvas.width * scale));
    const height = Math.max(1, Math.round(info.canvas.height * scale));
    const total = animDuration();
    const frames = Math.max(1, Math.ceil((total / 1000) * GIF_FPS));
    if (frames * width * height > GIF_MAX_PIXELS) {
      if (!anim.gifSmall) {
        anim.gifSmall = true;
        anim.status = 'this one is long, so the gif would be very large. you can export a smaller one (320px), or choose fewer moments.';
      } else {
        anim.status = 'this animation is too long for a gif. choose fewer moments, or a faster speed.';
      }
      renderAnimate();
      return;
    }
    const job = startAnimJob('gif');
    const encoder = createGifEncoder(width, height, anim.loop, info.transparent);
    job.cleanup.push(() => encoder.close());
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const walker = createAnimWalker({ start: anim.start, end: anim.end }, speed);
    let previous = null; // { pixels, time }
    try {
      for (let n = 0; n <= frames; n += 1) {
        if (job.cancelled) return;
        const time = Math.min(total, (n * 1000) / GIF_FPS);
        let pixels = null;
        if (n < frames) {
          drawAnimFrame(ctx, width, height, walker.at(time).scene, 'gif');
          pixels = ctx.getImageData(0, 0, width, height).data;
          // an identical frame only lengthens the one before (smaller files)
          if (previous && samePixels(previous.pixels, pixels)) continue;
        }
        if (previous) {
          const delay = Math.max(2, Math.round((n < frames ? time : total) / 10) - Math.round(previous.time / 10));
          await encoder.frame(previous.pixels, delay);
        }
        if (!pixels) break;
        previous = { pixels, time };
        job.progress = Math.min(0.95, n / frames);
        renderAnimate();
        await yieldToInterface();
      }
      if (job.cancelled) return;
      const bytes = await encoder.finish();
      if (job.cancelled) return;
      setAnimResult(new Blob([bytes], { type: 'image/gif' }), animFileName('gif'), 'image/gif', 'gif', `${width} × ${height}`);
      anim.gifSmall = false;
    } catch (error) {
      if (!job.cancelled) anim.status = 'the gif couldn’t be made on this device. try fewer moments.';
    } finally {
      finishAnimJob(job);
    }
  }

  // video: a frame every 1/30 s from the walker, drawn at full size and
  // handed straight to the browser's h.264 encoder (only a few frames wait
  // at a time, each released once encoded), then packed into an mp4 here.
  // deterministic: it never depends on the device keeping up in real time.
  async function exportVideo() {
    const info = analyzeRange();
    const total = animDuration();
    if (total > VIDEO_MAX_MS) {
      anim.status = 'this animation is longer than 10 minutes. choose fewer moments, or a faster speed.';
      renderAnimate();
      return;
    }
    const limits = anim.allowReduced ? VIDEO_REDUCED : VIDEO_FULL;
    const size = videoSize(info.canvas, limits);
    const config = await findVideoConfig(size.width, size.height);
    if (!config) {
      if (!anim.allowReduced) {
        const reduced = videoSize(info.canvas, VIDEO_REDUCED);
        if (await findVideoConfig(reduced.width, reduced.height)) {
          anim.allowReduced = true;
          anim.status = `full quality (${VIDEO_FULL.label}) isn’t available on this device. you can export at ${VIDEO_REDUCED.label} instead, or choose gif.`;
          renderAnimate();
          return;
        }
      }
      anim.status = 'this device can’t make this video. gif still works.';
      renderAnimate();
      return;
    }
    const job = startAnimJob('mp4');
    const frames = Math.max(1, Math.ceil((total / 1000) * VIDEO_FPS));
    const samples = [];
    let description = null;
    let failure = null;
    const encoder = new VideoEncoder({
      output(chunk, meta) {
        if (meta && meta.decoderConfig && meta.decoderConfig.description) {
          const d = meta.decoderConfig.description;
          description = d instanceof ArrayBuffer ? new Uint8Array(d.slice(0)) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice();
        }
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        samples.push({ data, key: chunk.type === 'key', timestamp: chunk.timestamp });
      },
      error(error) {
        failure = error || new Error('encoder error');
      },
    });
    job.cleanup.push(() => { if (encoder.state !== 'closed') encoder.close(); });
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    const walker = createAnimWalker({ start: anim.start, end: anim.end }, animSpeed());
    const frameUs = 1e6 / VIDEO_FPS;
    try {
      encoder.configure({ ...config, latencyMode: 'quality' });
      for (let n = 0; n < frames; n += 1) {
        if (job.cancelled) return;
        if (failure) throw failure;
        drawAnimFrame(ctx, size.width, size.height, walker.at((n * 1000) / VIDEO_FPS).scene, 'mp4');
        const frame = new VideoFrame(canvas, { timestamp: Math.round(n * frameUs), duration: Math.round(frameUs) });
        try {
          encoder.encode(frame, { keyFrame: n % (VIDEO_FPS * 2) === 0 });
        } finally {
          frame.close();
        }
        while (encoder.encodeQueueSize > 2 && !failure && !job.cancelled) await new Promise((resolve) => setTimeout(resolve, 4));
        job.progress = Math.min(0.95, (n + 1) / frames);
        if (n % 3 === 0) renderAnimate();
        await yieldToInterface();
      }
      await encoder.flush();
      if (job.cancelled) return;
      if (failure) throw failure;
      if (!description || samples.length !== frames) throw new Error('incomplete video');
      const delta = VIDEO_TIMESCALE / VIDEO_FPS;
      // frames arrive in decode order; an encoder that reorders gets
      // composition offsets so they still show in the right order
      const order = samples.map((s) => Math.round((s.timestamp / 1e6) * VIDEO_TIMESCALE));
      const bytes = window.MojiMp4.mux({
        width: size.width,
        height: size.height,
        timescale: VIDEO_TIMESCALE,
        avcC: description,
        samples: samples.map((s, i) => ({ data: s.data, key: s.key, duration: delta, offset: order[i] - i * delta })),
      });
      samples.length = 0;
      setAnimResult(new Blob([bytes], { type: 'video/mp4' }), animFileName('mp4'), 'video/mp4', 'mp4', `${size.width} × ${size.height}`);
    } catch (error) {
      if (!job.cancelled) anim.status = 'the video couldn’t be made on this device. gif still works.';
    } finally {
      finishAnimJob(job);
    }
  }

  function samePixels(a, b) {
    if (a.length !== b.length) return false;
    const x = new Uint32Array(a.buffer, a.byteOffset, a.length / 4);
    const y = new Uint32Array(b.buffer, b.byteOffset, b.length / 4);
    for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i]) return false;
    return true;
  }

  // encoding happens in a worker when the browser allows one; otherwise on
  // this thread, a frame at a time
  function createGifEncoder(width, height, loop, transparent) {
    let worker = null;
    try {
      worker = new Worker('js/gif-worker.js');
    } catch (error) {
      worker = null;
    }
    if (!worker) {
      const encoder = new window.MojiGif.Encoder(width, height, { loop, transparent });
      return {
        frame: (pixels, delay) => { encoder.addFrame(pixels, delay); return Promise.resolve(); },
        finish: () => Promise.resolve(encoder.finish()),
        close: () => {},
      };
    }
    let pending = 0;
    let waiters = [];
    let done = null;
    let failed = null;
    worker.onmessage = (event) => {
      if (event.data.type === 'progress') {
        pending -= 1;
        const ready = waiters;
        waiters = [];
        ready.forEach((resolve) => resolve());
      } else if (event.data.type === 'done' && done) {
        done(new Uint8Array(event.data.buffer));
      }
    };
    worker.onerror = (event) => {
      failed = event;
      waiters.forEach((resolve) => resolve());
      if (done) done(null);
    };
    worker.postMessage({ type: 'start', width, height, loop, transparent });
    return {
      // keeps only a few frames in flight, so memory stays small
      async frame(pixels, delay) {
        if (failed) throw new Error('worker failed');
        const copy = new Uint8ClampedArray(pixels);
        pending += 1;
        worker.postMessage({ type: 'frame', buffer: copy.buffer, delay }, [copy.buffer]);
        while (pending > 3 && !failed) await new Promise((resolve) => waiters.push(resolve));
      },
      finish() {
        return new Promise((resolve, reject) => {
          done = (bytes) => (bytes ? resolve(bytes) : reject(new Error('worker failed')));
          worker.postMessage({ type: 'finish' });
        });
      },
      close() { worker.terminate(); },
    };
  }


  /* 18b. welcome and intro (first visit)
     ------------------------------------------------------------------------
     a first-time visitor sees the welcome (what moji is, one "let’s play"
     button) before any tools. it asks for nothing. returning visitors never
     see it: they go straight to their most recent project.

     who is new: someone with no moji preference at all in localstorage
     (moji.persist-asked aside: it is written on load).
     anyone who used an earlier moji has at least one (the tour's state,
     favorites, recents, an older save, a migration marker…), so they are
     remembered as welcomed without being shown anything. once the library
     has loaded, a visitor whose project already holds something (artwork,
     history, other projects) is also let through quietly.

     "let’s play" opens the real canvas and a three-moment intro:
       1 choose  "pick an emoji you like."   (+ and the picker)
       2 place   "tap anywhere to place it." (as many as you like)
       3 play    drag it: adding ends by itself, and the emoji moves at
                 once (no need to stop adding first)
       ✨ a short "it’s all yours" that fades on its own
     it advances on what the user actually does (moji's own events), never
     asks for every gesture, and is skippable at every step (skip, or esc).
     prompts are interface only: they never add objects, never write
     history and never appear in an export. ❓ help → ✨ show me around
     replays the intro on the artwork as it is, changing nothing.
     ======================================================================== */

  const WELCOME_KEY = 'moji.welcome';  // 'done' (localstorage, no cookies)
  const TUTORIAL_KEY = 'moji.tutorial'; // 'started', 'done', 'skipped', 'returning' (kept from 0.0.3)
  const TOUR_DONE_DELAY = 2600;         // ms the closing line stays
  const welcome = {
    open: false,
    settleTimer: null,
    playRequested: false, // "let’s play" before the library had loaded
  };
  const tour = {
    step: 0,          // 0 = off; 1 choose, 2 place, 3 play, 4 the closing line
    objectId: null,   // the emoji placed in step 2
    timer: null,
  };

  function readTutorialState() {
    try { return window.localStorage.getItem(TUTORIAL_KEY); } catch (error) { return 'unavailable'; }
  }

  function writeTutorialState(value) {
    try { window.localStorage.setItem(TUTORIAL_KEY, value); } catch (error) { /* a preference */ }
  }

  function writeWelcomeDone() {
    try { window.localStorage.setItem(WELCOME_KEY, 'done'); } catch (error) { /* a preference */ }
  }

  // before anything loads: is this someone moji has never met?
  function isFirstVisit() {
    try {
      const ls = window.localStorage;
      for (let i = 0; i < ls.length; i++) {
        const key = ls.key(i);
        // moji.persist-asked is written on load, before anyone has played
        if (!key || !key.startsWith('moji.') || key === 'moji.persist-asked') continue;
        if (key !== WELCOME_KEY) writeWelcomeDone(); // an earlier moji: welcomed, quietly
        return false;
      }
      return true;
    } catch (error) {
      // nothing could be remembered here, so the welcome would come back on
      // every visit: skip it (❓ help still has the intro)
      return false;
    }
  }

  // shown at once as a plain dark cover ("pending"): its words and button
  // appear only once the library has loaded and confirmed that this really
  // is a first visit (settleWelcome), so a returning visitor whose
  // localstorage was cleared never sees the welcome flash by
  const WELCOME_SETTLE_LIMIT = 2500; // ms: if the library is very slow, show it anyway

  function showWelcome() {
    welcome.open = true;
    dom.welcome.hidden = false;
    dom.welcome.dataset.state = 'pending';
    dom.welcome.classList.remove('is-leaving');
    welcome.settleTimer = setTimeout(revealWelcome, WELCOME_SETTLE_LIMIT);
    document.body.dataset.welcome = 'open';
    // nothing behind it can be reached, by touch, mouse or keyboard
    Array.from(document.body.children).forEach((el) => {
      if (el !== dom.welcome && el.tagName !== 'SCRIPT') el.inert = true;
    });
  }

  function revealWelcome() {
    clearTimeout(welcome.settleTimer);
    if (welcome.open) dom.welcome.dataset.state = 'ready';
  }

  function hideWelcome() {
    if (!welcome.open) return;
    welcome.open = false;
    clearTimeout(welcome.settleTimer);
    requestRender();
    delete document.body.dataset.welcome;
    Array.from(document.body.children).forEach((el) => {
      if (el !== dom.welcome) el.inert = false;
    });
    dom.welcome.classList.add('is-leaving');
    setTimeout(() => {
      if (!welcome.open) dom.welcome.hidden = true;
    }, reducedMotion.matches ? 0 : PANEL_HIDE_DELAY + 120);
  }

  function onWelcomePlay() {
    writeWelcomeDone();
    hideWelcome();
    if (libraryReady) startTutorial();
    else welcome.playRequested = true; // finishLoading starts it
  }

  // after the project has loaded
  async function settleWelcome() {
    if (welcome.playRequested) {
      welcome.playRequested = false;
      startTutorial();
      return;
    }
    if (!welcome.open) return;
    let returning = doc.objects.length > 0 || H.chronology(project, project.activeId).length > 0 ||
      project.branches.length > 1;
    if (!returning && libraryMode === 'idb') {
      try {
        if ((await Library.listProjects()).length > 1) returning = true;
      } catch (error) { /* ignore */ }
    }
    if (!welcome.open) return;
    if (returning) {
      writeWelcomeDone();
      hideWelcome(); // only the dark cover was ever shown
    } else {
      revealWelcome();
    }
  }

  // tap or click: the words follow the last input used (a laptop with a
  // touch screen gets whichever the person is using right now)
  function usingMouse() {
    return outlineStyle === 'box';
  }

  function startTutorial() {
    closePanel();
    closeObjectMenu();
    if (timeline.open) closeTimeline();
    finishPlacing({ select: false });
    clearTimeout(tour.timer);
    tour.objectId = null;
    // an interrupted intro is not offered again (❓ help replays it)
    if (!['done', 'skipped'].includes(readTutorialState())) writeTutorialState('started');
    setTutorialStep(1);
    setToolsExpanded(true); // ➕ is in the toolbox
  }

  function setTutorialStep(step) {
    tour.step = step;
    clearTimeout(tour.timer);
    document.querySelectorAll('.tutorial-highlight').forEach((el) => el.classList.remove('tutorial-highlight'));
    if (step === 0) {
      hideAnimated(dom.tutorial);
      requestRender(); // the empty-canvas hint may return
      return;
    }
    dom.tutorialSkip.hidden = step >= 3;
    dom.tutorialFinish.hidden = step !== 3;
    dom.tutorialStep.textContent = step <= 3 ? `${step} of 3` : '';
    dom.tutorialStep.hidden = step > 3;
    if (step === 4) tour.timer = setTimeout(() => endTutorial('done'), TOUR_DONE_DELAY);
    if (dom.tutorial.hidden) showAnimated(dom.tutorial);
    updateTutorial();
  }

  function endTutorial(state) {
    writeTutorialState(state);
    setTutorialStep(0);
  }

  // the instruction, and a smaller line on how (empty when the first is enough)
  function tutorialText() {
    const verb = usingMouse() ? 'click' : 'tap';
    switch (tour.step) {
      case 1:
        if (openPanel === 'picker') return ['pick an emoji you like.', ''];
        return ['pick an emoji you like.', dom.tools.dataset.expanded === 'true'
          ? `${verb} + to see them all`
          : `${verb} 🎨, then + to see them all`];
      case 2:
        return [`${verb} anywhere to place it.`, ''];
      case 3:
        return ['drag the emoji to move it around.', mode === 'place' ? 'adding stops by itself when you do' : ''];
      case 4:
        return ['nice! ✨ now it’s all yours.', ''];
      default:
        return ['', ''];
    }
  }

  function tutorialTarget() {
    if (tour.step !== 1 || openPanel === 'picker') return null;
    return dom.tools.dataset.expanded === 'true' ? dom.addTool : dom.toolsAnchor;
  }

  function updateTutorial() {
    if (!tour.step) return;
    // step 1 and 2 follow what is on screen: an emoji chosen, or placing
    // finished before anything was placed
    if (tour.step === 1 && placing.emoji) tour.step = 2;
    else if (tour.step === 2 && !placing.emoji) tour.step = 1;
    dom.tutorialStep.textContent = tour.step <= 3 ? `${tour.step} of 3` : '';
    const [text, hint] = tutorialText();
    if (dom.tutorialText.textContent !== text) dom.tutorialText.textContent = text;
    if (dom.tutorialHint.textContent !== hint) dom.tutorialHint.textContent = hint;
    const target = tutorialTarget();
    document.querySelectorAll('.tutorial-highlight').forEach((el) => { if (el !== target) el.classList.remove('tutorial-highlight'); });
    if (target && !target.classList.contains('tutorial-highlight')) target.classList.add('tutorial-highlight');
    positionTutorial();
  }

  // under the toolbox while choosing and placing; next to the emoji while
  // playing with it; always inside the screen and clear of the timeline
  function positionTutorial() {
    const box = dom.tutorial;
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const margin = 10;
    const bottomLimit = dom.timelineBar.getBoundingClientRect().top - 8;
    let x;
    let y;
    const object = tour.step >= 3 && doc.objects.find((o) => o.id === tour.objectId);
    if (object) {
      const c = worldToScreen(object.x, object.y);
      const half = Math.max(24, (object.size * view.scale) / 2);
      const clear = usingMouse() ? 36 : 14; // keep the handles free
      x = c.x - w / 2;
      y = c.y + half + clear;
      if (y + h > bottomLimit) y = c.y - half - clear - ROTATE_HANDLE_OFFSET - h;
    } else {
      const tools = dom.tools.getBoundingClientRect();
      let top = tools.bottom;
        // step 1 lines up with ➕ (the toolbox's left column)
      x = tour.step === 1 && dom.tools.dataset.expanded === 'true' ? dom.addTool.getBoundingClientRect().left : tools.right - w;
      y = top + 10;
      if (openPanel === 'picker') {
        // above the picker sheet, never under it
        const sheet = dom.picker.getBoundingClientRect();
        y = Math.min(y, sheet.top - h - 10);
      }
    }
    x = Math.min(Math.max(x, safe.left + margin), viewportWidth - safe.right - w - margin);
    y = Math.min(Math.max(y, margin), Math.max(margin, bottomLimit - h));
    box.style.transform = '';
    box.style.left = Math.round(x) + 'px';
    box.style.top = Math.round(y) + 'px';
  }

  // the hooks: called by moji's own actions
  function tutorialEvent(type, detail) {
    if (!tour.step) return;
    if (type === 'placed' && tour.step <= 2) {
      tour.objectId = detail.id;
      setTutorialStep(3);
    } else if (type === 'transformed' && tour.step === 3) {
      // a real move of the emoji ends it (a resize or rotation alone, from a
      // pinch, keeps the invitation to drag it)
      if (detail.includes('move')) setTutorialStep(4);
    } else {
      updateTutorial();
    }
  }

  function onTutorialClick(event) {
    const button = event.target.closest('[data-tutorial]');
    if (!button) return;
    const action = button.dataset.tutorial;
    if (action === 'skip') endTutorial('skipped');
    else if (action === 'finish') endTutorial('done');
  }

  /* 18c. offline (service worker, sw.js)
     ------------------------------------------------------------------------
     once moji has opened online, sw.js keeps its files on the device so it
     also opens offline. updates download in the background and are used the
     next time moji starts; nothing ever reloads by itself (see sw.js).

     on a development host (localhost, 127.0.0.1, [::1]) it is off unless
     turned on with ?sw=on, so edits always show; ?sw=off turns it off again
     and removes moji's cached files (never projects or preferences).
     ======================================================================== */

  function isDevelopmentHost() {
    return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(location.hostname) || location.hostname.endsWith('.localhost');
  }

  async function setupOffline() {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    const container = navigator.serviceWorker;
    try {
      const wanted = new URLSearchParams(location.search).get('sw');
      if (wanted === 'off') {
        const registrations = await container.getRegistrations();
        await Promise.all(registrations.map((r) => r.unregister()));
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k.startsWith('moji-shell-')).map((k) => caches.delete(k)));
        return;
      }
      if (isDevelopmentHost() && wanted !== 'on' && !(await container.getRegistration())) return;
      const hadController = !!container.controller;
      const registration = await container.register('sw.js', { updateViaCache: 'none' });
      // a new version finished downloading while an older one runs this page
      registration.addEventListener('updatefound', () => {
        const next = registration.installing;
        if (!next) return;
        next.addEventListener('statechange', () => {
          if (next.state === 'installed' && hadController) {
            showToast('a new version of moji is ready. it opens the next time you start moji');
          }
        });
      });
    } catch (error) {
      // no offline support here (private mode, a blocked worker…): moji
      // simply keeps working online
    }
  }


  /* 18. caption and toast
     ------------------------------------------------------------------------
     the caption briefly names the button that was tapped. the toast is a
     brief, self-dismissing message used only for problems (export,
     autosave, history). neither blocks the editor.
     ======================================================================== */

  let toastTimer = null;
  let captionTimer = null;

  // briefly names the button that was tapped, right next to it: under a
  // toolbar button (beside the drop-down tab if the tab is there), beside
  // the tab's own button, or above the timeline
  function showCaption(text, anchor) {
    if (!text || !dom.caption || !anchor) return;
    const caption = dom.caption;
    caption.textContent = text;
    clearTimeout(caption._hideTimer);
    caption.hidden = false;

    const width = caption.offsetWidth;
    const height = caption.offsetHeight;
    const gap = 8;
    const margin = 8;
    const box = anchor.getBoundingClientRect();
    let x;
    let y;
    // a caption lines up with an edge of the shape it comes from: the
    // timeline box, the tools panel, the ❓ button. a button in the
    // left half of its shape uses the left edge, otherwise the right edge.
    const alignTo = (shape) => {
      const centre = box.left + box.width / 2;
      return centre < shape.left + shape.width / 2 ? shape.left : shape.right - width;
    };

    if (dom.placer.contains(anchor)) {
      // above the two circles, centred on them
      const shape = dom.placer.getBoundingClientRect();
      x = shape.left + (shape.width - width) / 2;
      y = shape.top - height - gap;
    } else if (dom.timeline.contains(anchor)) {
      // above the whole timeline, never over its slider
      const shape = dom.timeline.getBoundingClientRect();
      x = alignTo(shape);
      y = shape.top - height - gap;
    } else if (dom.toolsBar.contains(anchor)) {
      // under the tools panel, flush with its right edge (where the panel
      // and the layers panel also line up)
      const shape = dom.tools.getBoundingClientRect();
      x = shape.right - width;
      y = shape.bottom + gap;
    } else if (dom.cornerBar.contains(anchor)) {
      const shape = anchor.getBoundingClientRect();
      x = shape.left;
      y = shape.bottom + gap;
    } else if (box.top > viewportHeight / 2) {
      x = box.left + (box.width - width) / 2;
      y = box.top - height - gap;
    } else {
      x = box.left + (box.width - width) / 2;
      y = box.bottom + gap;
    }

    x = Math.min(Math.max(x, margin), viewportWidth - width - margin);
    caption.style.left = Math.round(x) + 'px';
    caption.style.top = Math.round(y) + 'px';
    showAnimated(caption);
    clearTimeout(captionTimer);
    captionTimer = setTimeout(() => hideAnimated(caption), 1200);
  }

  function showToast(message) {
    if (!dom.toast) return;
    dom.toast.textContent = message;
    showAnimated(dom.toast);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => hideAnimated(dom.toast), 3200);
  }


  /* 19. startup
     ======================================================================== */

  function queryDom() {
    const $ = (selector) => document.querySelector(selector);
    dom.workspace = $('.workspace');
    dom.stage = $('.stage');
    dom.canvasLabel = $('.canvas-label');
    dom.layers = $('.layers');
    dom.layersTool = $('[data-tool="layers"]');
    dom.layersList = $('.layers__list');
    dom.layersScroll = $('.layers__scroll');
    dom.layersCount = $('.layers__count');
    dom.layersIndicator = $('.layers__indicator');
    dom.layersClose = $('.layers__close');
    dom.layersSelect = $('.layers__select');
    dom.layersBatch = $('.layers__batch');
    dom.layersPicked = $('.layers__picked');
    dom.canvasLabelText = $('.canvas-label__text');
    dom.cornerBar = $('.control-bar--help');
    dom.toolsBar = $('.control-bar--tools');
    dom.timelineBar = $('.control-bar--timeline');
    dom.tools = $('.tools');
    dom.toolsRow = $('.tools__row');
    dom.toolsAnchor = $('.tools__anchor');
    dom.clearTool = $('[data-erase="artwork"]');
    dom.eraseEverything = $('[data-erase="everything"]');
    dom.undoTool = $('[data-tool="undo"]');
    dom.redoTool = $('[data-tool="redo"]');
    dom.exportTool = $('[data-tool="export"]');
    dom.addTool = $('[data-tool="add"]');
    dom.drawTool = $('[data-tool="draw"]');
    dom.adjustBar = $('.control-bar--adjust');
    dom.adjustArt = $('.adjust__art');
    dom.adjustTitle = $('.adjust__title');
    dom.adjustHint = $('.adjust__hint');
    dom.adjustControls = $('.adjust__controls');
    dom.placerBar = $('.control-bar--placer');
    dom.placer = $('.placer');
    dom.placerChange = $('.placer__change');
    dom.placerEmoji = $('.placer__emoji');
    dom.placerDone = $('.placer__done');
    dom.toolsShape = $('.tools-shape');
    dom.toolsShapeGlass = $('.tools-shape__glass');
    dom.toolsShapePaths = [...document.querySelectorAll('.tools-shape svg path')];
    dom.caption = $('.caption');
    dom.shareChip = $('.share-chip');
    dom.exportMenu = $('.export-menu');
    dom.welcome = $('.welcome');
    dom.welcomePlay = $('.welcome__play');
    dom.tutorial = $('.tutorial');
    dom.tutorialText = $('.tutorial__text');
    dom.tutorialHint = $('.tutorial__hint');
    dom.tutorialStep = $('.tutorial__step');
    dom.tutorialFinish = $('[data-tutorial="finish"]');
    dom.tutorialSkip = $('[data-tutorial="skip"]');
    dom.favoritePop = $('.favorite-pop');
    dom.favoriteButton = $('.favorite-pop__button');
    dom.gallery = $('.gallery');
    dom.galleryGrid = $('.gallery__grid');
    dom.gallerySelect = $('.gallery__select');
    dom.galleryIntro = $('.gallery__intro');
    dom.galleryBar = $('.gallery__bar');
    dom.galleryMessage = $('.gallery__message');
    dom.galleryFile = $('.gallery__file');
    dom.galleryClose = $('.gallery__close');
    dom.helpButton = $('.control-button--help');
    dom.overlapTitle = $('.overlap__title');
    dom.overlapSeveral = $('.overlap__several');
    dom.magnetButton = $('.control-button--magnet');
    dom.statusBar = $('.control-bar--status');
    dom.status = $('.status');
    dom.statusText = $('.status__text');
    dom.statusX = $('.status__x');
    dom.help = $('.help');
    dom.helpClose = $('.help__close');
    dom.helpBody = $('.help__body');
    dom.timeline = $('.timeline');
    dom.timelinePill = $('.timeline-pill');
    dom.timelineCollapse = $('.timeline__collapse');
    dom.timelineMoment = $('.timeline__moment');
    dom.timelineBranch = $('.timeline__branch');
    dom.timelineCount = $('.timeline__count');
    dom.timelineScrubber = $('.timeline__scrubber');
    dom.timelineTicks = $('.timeline__ticks');
    dom.timelineFill = $('.timeline__fill');
    dom.timelineKnob = $('.timeline__knob');
    dom.erase = $('.erase');
    dom.eraseConfirm = $('.erase__confirm');
    dom.playButton = $('[data-timeline="play"]');
    dom.prevButton = $('[data-timeline="prev"]');
    dom.nextButton = $('[data-timeline="next"]');
    dom.speedButtons = [...document.querySelectorAll('.timeline__speeds [data-speed]')];
    dom.branches = $('.branches');
    dom.branchesList = $('.branches__list');
    dom.branchesCount = $('.branches__count');
    dom.branchesGrow = $('.branches__grow');
    dom.branchesGrowThumb = $('.branches__grow-thumb');
    dom.branchesFrom = $('.branches__grow-from');
    dom.branchesLimit = $('.branches__limit');
    dom.scrim = $('.scrim');
    dom.animate = $('.animate');
    dom.animateStage = $('.animate__stage');
    dom.animateCanvas = $('.animate__canvas');
    dom.animateTime = $('.animate__time');
    dom.animateProgress = $('.animate__progress > span');
    dom.animPlay = $('[data-animate="play"]');
    dom.animRange = $('.anim-range');
    dom.animRangeTicks = $('.anim-range__ticks');
    dom.animRangeBand = $('.anim-range__band');
    dom.animHandles = { start: $('.anim-range__handle[data-handle="start"]'), end: $('.anim-range__handle[data-handle="end"]') };
    dom.animEnds = { start: $('[data-end="start"]'), end: $('[data-end="end"]') };
    dom.animRangeNote = $('[data-note="range"]');
    dom.animSpeedButtons = [...document.querySelectorAll('[data-anim-speed]')];
    dom.animDuration = $('.animate__duration');
    dom.formatCards = [...document.querySelectorAll('.format-card')];
    dom.animOptions = [...document.querySelectorAll('.animate__options')];
    dom.animLoopButtons = [...document.querySelectorAll('[data-loop]')];
    dom.animVideoBg = $('.animate__videobg');
    dom.animBgButtons = [...document.querySelectorAll('[data-videobg]')];
    dom.animGo = $('.animate__go');
    dom.animGoLabel = $('.animate__go-label');
    dom.animJob = $('.animate__job');
    dom.animBar = $('.animate__bar');
    dom.animResult = $('.animate__result');
    dom.animShare = $('[data-animate="share"]');
    dom.animStatus = $('.animate__status');
    dom.objectMenu = $('.bubble');
    dom.bubbleBody = $('.bubble__body');
    dom.bubbleTrigger = $('.bubble-trigger');
    dom.overlapMenu = $('.overlap');
    dom.overlapList = $('.overlap__list');
    dom.trash = $('.trash');
    dom.toast = $('.toast');
    dom.canvasPanel = $('.canvas-panel');
    dom.canvasSizeForm = $('.canvas-panel__size');
    dom.widthInput = $('.canvas-panel__size [name="width"]');
    dom.heightInput = $('.canvas-panel__size [name="height"]');
    dom.ratioGroup = $('.canvas-panel__ratios');
    dom.colorGroup = $('.canvas-panel__colors');
    dom.swatches = [...document.querySelectorAll('.canvas-panel__colors [data-color]')];
    dom.colorWheel = $('.swatch--wheel');
    dom.colorInput = $('.swatch__input');
    dom.ratioButtons = [...document.querySelectorAll('.canvas-panel__ratios [data-width]')];
    dom.picker = $('.picker');
    dom.pickerHeader = $('.picker__header');
    dom.pickerGrabber = $('.picker__grabber');
    dom.pickerSearch = $('.picker__search');
    dom.pickerCategories = $('.picker__categories');
    dom.pickerGrid = $('.picker__grid');
    dom.pickerTabs = $('.picker__tabs');
    dom.pickerStrip = $('.picker__strip');
    dom.pickerView = $('.picker__view');
    dom.pickerAll = $('.picker__all');
  }

  function bindEvents() {
    // stage
    dom.stage.addEventListener('pointerdown', onStagePointerDown);
    dom.stage.addEventListener('pointermove', onStagePointerMove);
    dom.stage.addEventListener('pointerup', onStagePointerEnd);
    dom.stage.addEventListener('pointercancel', onStagePointerEnd);
    dom.stage.addEventListener('wheel', onStageWheel, { passive: false });

    // tools
    dom.toolsAnchor.addEventListener('click', () => {
      closeObjectMenu();
      setToolsExpanded(dom.tools.dataset.expanded !== 'true');
    });
    dom.toolsRow.addEventListener('click', onToolClick);

    // tools drop-down and captions
    dom.placer.addEventListener('click', onPlacerClick);
    dom.adjustBar.addEventListener('click', onAdjustClick);
    dom.helpButton.addEventListener('click', toggleHelp);
    dom.magnetButton.addEventListener('click', toggleMagnet);
    dom.statusX.addEventListener('click', onStatusClick);
    dom.help.querySelector('[data-help="tour"]').addEventListener('click', () => {
      closePanel();
      startTutorial();
    });
    dom.welcomePlay.addEventListener('click', onWelcomePlay);
    dom.tutorial.addEventListener('click', onTutorialClick);
    dom.gallery.addEventListener('click', onGalleryClick);
    dom.gallery.addEventListener('keydown', onGalleryKeyDown);
    dom.gallery.addEventListener('focusout', onGalleryFocusOut);
    dom.galleryFile.addEventListener('change', onImportFile);
    dom.galleryClose.addEventListener('click', () => closePanel());
    dom.helpClose.addEventListener('click', () => closePanel());

    // object menu
    dom.objectMenu.addEventListener('click', onObjectMenuClick);
    dom.bubbleTrigger.addEventListener('click', onBubbleTriggerClick);
    dom.overlapMenu.addEventListener('click', onOverlapMenuClick);

    // timeline
    dom.timelinePill.addEventListener('click', openTimeline);
    dom.timelineCollapse.addEventListener('click', () => closeTimeline());
    dom.timeline.addEventListener('click', onTimelineClick);
    dom.branches.addEventListener('click', onBranchesClick);
    dom.branches.addEventListener('keydown', onBranchesKeyDown);
    dom.animate.addEventListener('click', onAnimateClick);
    dom.animate.addEventListener('keydown', onAnimateKeyDown);
    dom.scrim.addEventListener('click', () => { if (!anim.job) closeAnimate(); });
    setupMomentSteps();
    setupAnimRange();
    setupScrubber();
    // the ticks follow the strip as it widens and narrows
    if (window.ResizeObserver) {
      new ResizeObserver(() => drawTimelineTicks()).observe(dom.timelineScrubber);
      new ResizeObserver(() => { drawRangeMoments(); sizePreview(); }).observe(dom.animate);
    }

    // canvas properties
    dom.canvasLabel.addEventListener('click', openCanvasPanel);

    // layers
    dom.layersClose.addEventListener('click', closeLayersPanel);
    dom.layersSelect.addEventListener('click', () => setLayersMulti(!layers.multi));
    dom.layersBatch.addEventListener('click', onLayersBatchClick);
    dom.layersList.addEventListener('click', onLayersClick);
    dom.layersList.addEventListener('pointerdown', onLayerGripDown);
    dom.layersList.addEventListener('pointermove', onLayerGripMove);
    dom.layersList.addEventListener('pointerup', onLayerGripUp);
    dom.layersList.addEventListener('pointercancel', onLayerGripUp);
    dom.layersList.addEventListener('pointerdown', onLayerSwipeDown);
    dom.layersList.addEventListener('pointermove', onLayerSwipeMove);
    dom.layersList.addEventListener('pointerup', onLayerSwipeUp);
    dom.layersList.addEventListener('pointercancel', onLayerSwipeUp);
    dom.layersScroll.addEventListener('scroll', () => { if (!layerSwipe.track) closeLayerSwipe(); }, { passive: true });
    dom.ratioGroup.addEventListener('click', onRatioClick);
    dom.erase.addEventListener('click', onEraseClick);
    dom.colorGroup.addEventListener('click', onColorClick);
    dom.colorInput.addEventListener('input', onColorInput);
    dom.colorInput.addEventListener('change', onColorChange);
    dom.canvasSizeForm.addEventListener('submit', onCanvasSizeSubmit);

    // picker
    dom.pickerCategories.addEventListener('click', onPickerCategoryClick);
    dom.pickerGrid.addEventListener('click', onPickerGridClick);
    dom.pickerGrid.addEventListener('pointerdown', onPickerPointerDown);
    dom.pickerGrid.addEventListener('pointermove', onPickerPointerMove);
    dom.pickerGrid.addEventListener('pointerup', cancelPickerHold);
    dom.pickerGrid.addEventListener('pointercancel', cancelPickerHold);
    dom.pickerGrid.addEventListener('scroll', () => { cancelPickerHold(); closeFavoritePop(); }, { passive: true });
    dom.pickerGrid.addEventListener('contextmenu', onPickerContextMenu);
    dom.favoriteButton.addEventListener('click', onFavoriteButtonClick);
    dom.shareChip.addEventListener('click', onShareChipClick);
    dom.exportMenu.addEventListener('click', onExportMenuClick);
    // a tap anywhere else dismisses the bubble without changing anything
    document.addEventListener('pointerdown', (event) => {
      if (favoriteTarget && !dom.favoritePop.contains(event.target) && !event.target.closest('.picker__emoji')) closeFavoritePop();
    }, true);
    dom.pickerGrid.addEventListener('scroll', onPickerScroll, { passive: true });
    dom.pickerSearch.addEventListener('input', applyPickerSearch);
    dom.pickerSearch.addEventListener('keydown', onPickerSearchKeyDown);
    dom.pickerTabs.addEventListener('click', onPickerTabClick);
    dom.pickerStrip.addEventListener('click', onPickerStripClick);
    setupPickerGrabber();

    // global
    document.addEventListener('keydown', onKeyDown);
    // the last input used anywhere (not only on the canvas) decides the
    // words of the intro and help: tap or click
    document.addEventListener('pointerdown', (event) => noteInputType(event.pointerType), true);
    const onViewportChange = () => {
      measureSafeArea();
      updateKeyboardInset();
      resizeStage();
      // the grid's cells follow the screen width
      if (dom.tools.dataset.expanded === 'true') setShapeTarget({ width: expandedToolsWidth(), height: expandedToolsHeight() });
      updateToolsCover();
      if (timeline.open) drawTimelineTicks();
      if (anim.open) {
        sizePreview();
        drawRangeMoments();
      }
    };
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('orientationchange', onViewportChange);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', onViewportChange);
      // ios pans the visual viewport to a focused field instead of resizing
      window.visualViewport.addEventListener('scroll', () => {
        if (updateKeyboardInset()) requestRender();
      });
    }
    measureSafeArea();
    // a focused field stays in sight above the keyboard, inside its own
    // panel's scrolling list (the page itself never scrolls)
    document.addEventListener('focusin', (event) => {
      const field = event.target;
      if (!field.matches || !field.matches('input:not([type="color"]), textarea')) return;
      setTimeout(() => revealField(field), 350); // after the keyboard has risen
    });
    // when the keyboard goes away, undo any scrolling the browser did to show
    // the field (moji's layout is fixed; a scrolled page would misplace it)
    document.addEventListener('focusout', () => {
      setTimeout(() => {
        const active = document.activeElement;
        if (active && active.matches && active.matches('input, textarea')) return;
        if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;
      }, 300);
    });
    // catches every change of the stage's own size, including ios toolbar changes
    if (window.ResizeObserver) new ResizeObserver(onViewportChange).observe(dom.stage);
    installGlobalGuards();
    installSaveTriggers();
  }

  function init() {
    queryDom();
    stageContext = dom.stage.getContext('2d');
    emojiFontFamily = getComputedStyle(document.documentElement)
      .getPropertyValue('--font-family-emoji').trim() || 'sans-serif';

    // a blank stand-in until the saved project loads (it is never saved)
    document.body.dataset.loading = 'true';
    project = H.createProject({ canvas: { ...DEFAULT_CANVAS }, objects: [] });
    setLiveState(H.latestState(project, project.activeId));

    setOpenPanel(null);
    document.body.dataset.input = outlineStyle === 'box' ? 'mouse' : 'touch';
    document.body.dataset.timeline = 'closed';
    setMode('idle');
    setToolsExpanded(false);
    // start at rest: no morph on page load
    Object.values(shape).forEach((s) => { s.value = s.target; s.velocity = 0; });
    drawToolsShape();
    updateHistoryButtons();
    updateClearButton();
    syncCanvasPanel();
    bindEvents();
    syncMagnetButton();
    resizeStage();
    fitView();
    refreshClosedTimeline(false);
    updateAnimationFormats();
    detectVideoSupport();
    if (isFirstVisit()) showWelcome();
    startLibrary();

    // the label's height depends on the web font; refit once it has loaded
    // unless the user has already moved the view
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        if (view.scale === view.fitScale && !viewAnimation) fitView();
        else requestRender();
      });
    }
  }


  /* 20. emoji data
     ------------------------------------------------------------------------
     the catalog lives in js/emoji-data.js, loaded before this file.
     ======================================================================== */

  const EMOJI_CATEGORIES = Array.isArray(window.MOJI_EMOJI_CATEGORIES)
    ? window.MOJI_EMOJI_CATEGORIES
    : [];


  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
