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
self.onmessage = (e) => {
  const { jobId, cw, ch, vx0, vx1, vy0, vy1, srcW, x0, rgb, grayRows } = e.data;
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
