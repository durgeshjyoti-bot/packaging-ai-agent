// Offloads the per-pixel re-tint of one safety-capped plate's deep-zoom crop
// region (see getPlateCropCanvas() in app.js, which this mirrors exactly)
// onto a worker thread. On a real large-format job this loop was measured at
// up to ~130ms per 1200x1200 crop, and the crop region for a mid-zoom view
// of a big job can be several times that wide/tall - synchronously on the
// main thread, that blocked all input and painting for the better part of a
// second right after a drag ended or paused, which looked exactly like the
// view freezing and then jumping once the rebuild finally caught up.
//
// The actual putImageData() write into a canvas bitmap turned out to be a
// second, comparably large synchronous cost (measured ~115-140ms of its own
// for a large crop) - moving the per-pixel math here but still doing that
// write back on the main thread would only have traded one main-thread stall
// for another. So the write happens here too, into an OffscreenCanvas, and
// what's handed back is a ready-to-draw ImageBitmap (via
// transferToImageBitmap(), itself a zero-copy transfer) - the main thread's
// only remaining job is one drawImage() of that bitmap, which is fast.
// A second job type shares this same worker: tracing the boundary of a
// plate's ink as a "load channel as selection" overlay (see
// updateSelectionOverlay() in app.js, which mirrors Photoshop's Cmd+click on
// a channel thumbnail). That boundary walk touches every pixel of whatever
// region is currently on screen - for a huge job that's the same order of
// work as the re-tint above, so it belongs off the main thread for the same
// reason. It runs on an explicit, infrequent user action (not every drag
// frame), so unlike the re-tint path this doesn't need to be fast, just not
// block input while it runs.
//
// The caller hands over an ImageBitmap (built with the async, non-blocking
// createImageBitmap() rather than a synchronous canvas getImageData() call)
// plus the rotation to apply, so the rotation draw AND the alpha-channel
// readback - both real costs at huge-job sizes - happen here on the worker
// thread instead of stalling the main thread the way a direct getImageData()
// call there would have.
function buildEdgeBitmaps(bitmap, rotation, threshold) {
  const swapped = rotation === 90 || rotation === 270;
  const w = swapped ? bitmap.height : bitmap.width, h = swapped ? bitmap.width : bitmap.height;
  const rc = new OffscreenCanvas(w, h);
  const rctx = rc.getContext("2d");
  if (rotation) {
    rctx.translate(w / 2, h / 2);
    rctx.rotate(rotation * Math.PI / 180);
    rctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
  } else {
    rctx.drawImage(bitmap, 0, 0);
  }
  bitmap.close();
  const alphaData = rctx.getImageData(0, 0, w, h).data;

  const inside = new Uint8Array(w * h);
  for (let i = 0, n = w * h; i < n; i++) inside[i] = alphaData[i * 4 + 3] > threshold ? 1 : 0;

  const canvasA = new OffscreenCanvas(w, h), canvasB = new OffscreenCanvas(w, h);
  const ctxA = canvasA.getContext("2d"), ctxB = canvasB.getContext("2d");
  const imgA = ctxA.createImageData(w, h), imgB = ctxB.createImageData(w, h);
  const outA = new Uint32Array(imgA.data.buffer), outB = new Uint32Array(imgB.data.buffer);
  const BLACK = 0xff000000, WHITE = 0xffffffff; // ABGR, little-endian

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      if (!inside[idx]) continue;
      const isEdge = x === 0 || x === w - 1 || y === 0 || y === h - 1 ||
        !inside[idx - 1] || !inside[idx + 1] || !inside[idx - w] || !inside[idx + w];
      if (!isEdge) continue;
      // a diagonal 4-on/4-off stripe per boundary pixel, independent of walk
      // order - cheap stand-in for true dash-along-path "marching ants" that
      // still reads as animated once the two phases are swapped on a timer
      const phase = ((x + y) & 7) < 4;
      outA[idx] = phase ? BLACK : WHITE;
      outB[idx] = phase ? WHITE : BLACK;
    }
  }
  ctxA.putImageData(imgA, 0, 0);
  ctxB.putImageData(imgB, 0, 0);
  return { bitmapA: canvasA.transferToImageBitmap(), bitmapB: canvasB.transferToImageBitmap() };
}

// ---- Trapping check ----
// Finds places where two differently-colored plates' ink comes close to
// touching but never actually overlaps - a thin corridor of bare substrate
// squeezed between them that real-world press misregistration can widen
// into a visible gap or color fringe. See runTrapCheck() in app.js.
//
// Binary dilation by a small radius (the chosen trap tolerance, converted to
// pixels at this analysis resolution) via a separable two-pass box filter:
// a running on/off count slides across each row, then each column, so the
// cost is O(w*h) regardless of how large the radius is, rather than O(w*h*r)
// from naively repeating a 1px dilation r times.
function boxDilate(src, w, h, r) {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let count = 0;
    for (let x = 0; x <= r && x < w; x++) count += src[row + x];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = count > 0 ? 1 : 0;
      const leave = x - r, enter = x + r + 1;
      if (leave >= 0) count -= src[row + leave];
      if (enter < w) count += src[row + enter];
    }
  }
  for (let x = 0; x < w; x++) {
    let count = 0;
    for (let y = 0; y <= r && y < h; y++) count += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = count > 0 ? 1 : 0;
      const leaveY = y - r, enterY = y + r + 1;
      if (leaveY >= 0) count -= tmp[leaveY * w + x];
      if (enterY < h) count += tmp[enterY * w + x];
    }
  }
  return out;
}

// Cache from the last 'trap-analyze' job, reused by 'trap-pair' so clicking
// a result row to re-highlight just that one pair doesn't have to redo the
// per-plate mask/dilation work (the expensive part) again.
let trapCache = null; // { w, h, ids, masks, dilated, r, displayR }

// The actual risk corridor (at the real registration tolerance, ~0.25mm) is
// often only 1-2 analysis pixels wide - correct for flagging, but on a real
// multi-up job at typical viewing zoom that's sub-pixel on screen and
// invisible no matter what color it's drawn in, which is exactly what made
// a found risk impossible to actually locate on screen. This only pads the
// RENDERED highlight (via an extra dilation pass right before rasterizing,
// after riskCount/neighborCount are already computed from the real,
// unpadded mask) so each flagged zone shows up as a visible blob instead of
// a hairline - it never changes what counts as a risk.
const TRAP_DISPLAY_PAD_MM = 2.5;

function maskToAlphaBitmap(mask, w, h, rgba) {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(w, h);
  const out32 = new Uint32Array(img.data.buffer);
  for (let i = 0, n = w * h; i < n; i++) if (mask[i]) out32[i] = rgba;
  ctx.putImageData(img, 0, 0);
  return canvas.transferToImageBitmap();
}

// Risk pixels for a pair (i, j): near both plates' ink, but not near any
// place they actually overlap. This catches both a background gap between
// two plates AND a flush, zero-gap, ink-to-ink touch with no overlap margin
// (the classic "no trap applied" case) - and, for genuinely overlapping
// plates, correctly excludes the thin false-positive strip a simpler
// "gap only" check would leave at the ends of their shared, overlapping
// edge (subtracting the dilated overlap region removes it).
function pairRiskMask(w, h, maskA, maskB, dilatedA, dilatedB, r) {
  const overlap = new Uint8Array(w * h);
  for (let idx = 0, total = w * h; idx < total; idx++) {
    overlap[idx] = (maskA[idx] && maskB[idx]) ? 1 : 0;
  }
  const dilatedOverlap = boxDilate(overlap, w, h, r);
  const risk = new Uint8Array(w * h);
  let count = 0, exampleX = -1, exampleY = -1;
  for (let idx = 0, total = w * h; idx < total; idx++) {
    if (dilatedA[idx] && dilatedB[idx] && !dilatedOverlap[idx]) {
      risk[idx] = 1;
      count++;
      // first flagged pixel found, as a concrete, always-on-target example
      // location to jump the view to - a risk region can be several
      // disconnected patches (e.g. a repeated multi-up layout), so an
      // averaged centroid could easily land in a gap between them instead
      // of on any actual flagged pixel.
      if (exampleX === -1) { exampleX = idx % w; exampleY = (idx / w) | 0; }
    }
  }
  return { risk, count, exampleX, exampleY };
}

function analyzeTrapping(bitmaps, w, h, ids, toleranceMm, refDpi, refDownsampleRatio) {
  const n = ids.length;
  const masks = bitmaps.map((bitmap) => {
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const data = ctx.getImageData(0, 0, w, h).data;
    const mask = new Uint8Array(w * h);
    for (let i = 0, p = w * h; i < p; i++) mask[i] = data[i * 4 + 3] > 10 ? 1 : 0;
    return mask;
  });
  const r = Math.max(1, Math.round(toleranceMm / 25.4 * refDpi * refDownsampleRatio));
  const displayR = Math.max(r, Math.round(TRAP_DISPLAY_PAD_MM / 25.4 * refDpi * refDownsampleRatio));
  const dilated = masks.map((m) => boxDilate(m, w, h, r));
  trapCache = { w, h, ids, masks, dilated, r, displayR };

  // First, a cheap combined pass over every pixel (rather than one pass per
  // pair) to find which pairs of plates are even near each other anywhere -
  // for each pixel, note which plates' dilated masks cover it as a bitmask
  // (n is a handful of separations in any real job, well under the 32 this
  // fits) and record any pair present together. The vast majority of the
  // image, away from any plate boundary, is skipped entirely (dCount < 2).
  const candidatePairs = [];
  const seen = new Set();
  for (let idx = 0, total = w * h; idx < total; idx++) {
    let dBits = 0, dCount = 0;
    for (let p = 0; p < n; p++) {
      if (dilated[p][idx]) { dBits |= (1 << p); dCount++; }
    }
    if (dCount < 2) continue;
    for (let i = 0; i < n; i++) {
      if (!(dBits & (1 << i))) continue;
      for (let j = i + 1; j < n; j++) {
        if (!(dBits & (1 << j))) continue;
        const key = i * n + j;
        if (!seen.has(key)) { seen.add(key); candidatePairs.push([i, j]); }
      }
    }
  }

  // Only for those candidate pairs (typically just adjacent plates, not
  // every possible pair) does the pairwise overlap-exclusion work happen.
  const pairs = [];
  const riskMask = new Uint8Array(w * h);
  for (const [i, j] of candidatePairs) {
    const { risk, count, exampleX, exampleY } = pairRiskMask(w, h, masks[i], masks[j], dilated[i], dilated[j], r);
    if (count === 0) continue;
    for (let idx = 0, total = w * h; idx < total; idx++) if (risk[idx]) riskMask[idx] = 1;
    pairs.push({ idA: ids[i], idB: ids[j], riskCount: count, exampleX, exampleY });
  }

  // A concrete place to jump the view to right after the check completes -
  // the worst (highest-riskCount) pair's own example pixel, so "where is
  // the missing trapping" has a direct answer instead of a count to hunt
  // down across a potentially huge, repeated multi-up layout.
  let worstExample = null;
  for (const p of pairs) {
    if (!worstExample || p.riskCount > worstExample.riskCount) {
      worstExample = { x: p.exampleX, y: p.exampleY, riskCount: p.riskCount };
    }
  }

  // Pad purely for display (see TRAP_DISPLAY_PAD_MM) - riskCount/pairs above
  // already reflect the real, unpadded mask.
  const displayMask = boxDilate(riskMask, w, h, displayR);
  const overviewBitmap = maskToAlphaBitmap(displayMask, w, h, 0xff4c57e2); // ABGR: opaque danger-red
  return { pairs, overviewBitmap, worstExample };
}

self.onmessage = (e) => {
  const data = e.data;
  if (data.type === "edge") {
    const { jobId, bitmap, rotation, threshold } = data;
    const { bitmapA, bitmapB } = buildEdgeBitmaps(bitmap, rotation, threshold);
    self.postMessage({ jobId, bitmapA, bitmapB }, [bitmapA, bitmapB]);
    return;
  }
  if (data.type === "trap-analyze") {
    const { jobId, w, h, ids, bitmaps, toleranceMm, refDpi, refDownsampleRatio } = data;
    const { pairs, overviewBitmap, worstExample } = analyzeTrapping(bitmaps, w, h, ids, toleranceMm, refDpi, refDownsampleRatio);
    self.postMessage({ jobId, pairs, overviewBitmap, worstExample }, [overviewBitmap]);
    return;
  }
  if (data.type === "trap-plate") {
    // All of one plate's own risk zones, OR'd together - so selecting a
    // single plate (the same Ctrl/Cmd+click used for the Photoshop-style
    // selection) answers "is THIS plate trapped against its neighbors or
    // not" directly, without a separate pair-by-pair list to click through.
    const { jobId, id } = data;
    if (!trapCache || !trapCache.ids.includes(id)) {
      self.postMessage({ jobId, bitmap: null, riskCount: 0, neighborCount: 0, exampleX: -1, exampleY: -1, neighbors: [] });
      return;
    }
    const { w, h, ids, masks, dilated, r, displayR } = trapCache;
    const i = ids.indexOf(id);
    const combined = new Uint8Array(w * h);
    let neighborCount = 0;
    // One example location per neighbor (not just one for the combined
    // whole) - see runTrapCheck()/the "Show me where" button in app.js,
    // which steps through these one at a time so every flagged neighbor can
    // actually be located on screen, not just the first/worst one.
    const neighbors = [];
    for (let j = 0; j < ids.length; j++) {
      if (j === i) continue;
      const { risk, count, exampleX: nx, exampleY: ny } = pairRiskMask(w, h, masks[i], masks[j], dilated[i], dilated[j], r);
      if (count === 0) continue;
      neighborCount++;
      neighbors.push({ id: ids[j], riskCount: count, exampleX: nx, exampleY: ny });
      for (let idx = 0, total = w * h; idx < total; idx++) if (risk[idx]) combined[idx] = 1;
    }
    let riskCount = 0, exampleX = -1, exampleY = -1;
    for (let idx = 0, total = w * h; idx < total; idx++) {
      if (combined[idx]) {
        riskCount++;
        if (exampleX === -1) { exampleX = idx % w; exampleY = (idx / w) | 0; }
      }
    }
    const displayMask = boxDilate(combined, w, h, displayR); // visibility padding only - see TRAP_DISPLAY_PAD_MM
    const bitmap = maskToAlphaBitmap(displayMask, w, h, 0xff4c57e2);
    self.postMessage({ jobId, bitmap, riskCount, neighborCount, exampleX, exampleY, neighbors }, [bitmap]);
    return;
  }
  if (data.type === "composite") {
    // Blends a set of already-cropped bitmaps into one final image, plus the
    // rotation, entirely off the main thread - see the big comment above
    // rebuildCropContent() in app.js for why this (not just the per-plate
    // tint work tintCropOnWorker() above already parallelizes) turned out to
    // be the other half of the deep-zoom-pan stutter on a heavy job:
    // synchronous multiply-blending several huge canvases, plus the final
    // draw onto the real mainCanvas, was costing as much as the fetch step
    // itself once that step was parallelized. Mirrors rotateCanvas()'s own
    // center-based rotation math (see app.js) applied here to each layer
    // instead of one pre-flattened image.
    //
    // Each layer's optional x/y places it at that offset instead of (0,0) -
    // every PLATE blend call omits this (every plate's crop covers the same
    // full region, so they all stack at the origin), but the tile cache's
    // assembly step (see rebuildCropContent() in app.js, which calls this
    // same compositeCropOnWorker() with one layer per cached tile) uses the
    // exact same job to place each already-rendered, non-overlapping tile at
    // its own position within the buffered region - no blending happens
    // between tiles either way (always isComposite: true/source-over), so
    // there's no real distinction between "compositing plates" and
    // "assembling tiles" as far as this job is concerned, just where each
    // input lands.
    const { jobId, cw, ch, rotation, layers, bitmaps } = data;
    const swapped = rotation === 90 || rotation === 270;
    const outW = swapped ? ch : cw, outH = swapped ? cw : ch;
    const canvas = new OffscreenCanvas(outW, outH);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, outW, outH);
    if (rotation) {
      ctx.translate(outW / 2, outH / 2);
      ctx.rotate(rotation * Math.PI / 180);
      ctx.translate(-cw / 2, -ch / 2);
    }
    layers.forEach((layer, i) => {
      ctx.globalCompositeOperation = layer.isComposite ? "source-over" : "multiply";
      ctx.drawImage(bitmaps[i], layer.x || 0, layer.y || 0);
      bitmaps[i].close();
    });
    ctx.globalCompositeOperation = "source-over";
    const bitmap = canvas.transferToImageBitmap();
    self.postMessage({ jobId, bitmap }, [bitmap]);
    return;
  }
  const { jobId, cw, ch, vx0, vx1, vy0, vy1, srcW, x0, rgb, grayRows } = data;
  const canvas = new OffscreenCanvas(cw, ch);
  const ctx = canvas.getContext("2d");
  const imgData = ctx.createImageData(cw, ch);
  const out32 = new Uint32Array(imgData.data.buffer);
  for (let y = vy0; y < vy1; y++) {
    const localRow = (y - vy0) * srcW + x0, dRow = y * cw;
    for (let x = vx0; x < vx1; x++) {
      const ink = 255 - grayRows[localRow + x];
      out32[dRow + x] = rgb | (ink << 24);
    }
  }
  ctx.putImageData(imgData, 0, 0);
  const bitmap = canvas.transferToImageBitmap();
  self.postMessage({ jobId, bitmap }, [bitmap]);
};
