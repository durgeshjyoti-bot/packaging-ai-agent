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

self.onmessage = (e) => {
  const data = e.data;
  if (data.type === "edge") {
    const { jobId, bitmap, rotation, threshold } = data;
    const { bitmapA, bitmapB } = buildEdgeBitmaps(bitmap, rotation, threshold);
    self.postMessage({ jobId, bitmapA, bitmapB }, [bitmapA, bitmapB]);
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
