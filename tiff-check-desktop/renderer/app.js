"use strict";

/* ============================================================
   State
   ============================================================ */
const state = {
  jobName: "",
  jobFolderPath: "",      // absolute path on disk - used to save reports/colors right next to the job
  allFiles: [],           // every {name, path, size} from the chosen folder
  headerInfo: [],        // [{file, name, width, height, dpi, samplesPerPixel}] - cheap header read
  selectedGroupKey: null,
  plates: [],            // finalized plate objects (see makePlate)
  jpegFiles: [],         // candidate proof JPEGs found in the folder
  order: [],             // array of plate ids, bottom -> top
  scale: 1,
  panX: 0,
  panY: 0,
  compare: {
    mode: "slider", blinkShowJpeg: false, jpegImg: null,
    jpegOffsetX: 0, jpegOffsetY: 0, jpegScale: 1, positioning: false,
    viewScale: null, viewPanX: 0, viewPanY: 0,
    baseScale: 1, // real file pixels per compare-base pixel (the sheet is capped at CANVAS_SAFE_DIM)
    pitch: null   // {x,y} step-and-repeat pitch in base px, found by Auto Align
  },
  fallbackIdx: 0,
  mirrored: false,
  rotation: 0, // 0 | 90 | 180 | 270 - baked into the composite canvas itself, see rotateCanvas()
  rulerMode: false,
  rulerUnit: "mm", // "mm" | "in" - for the persistent ruler bars (separate from the drag-to-measure Ruler tool)
  operatorName: "",
  vegLogoChecked: false,
  densityMode: false,
  densitySampleRadius: 0, // 0 = Point Sample (exact pixel), matching Photoshop's eyedropper "Sample Size" default
  fastPreview: false, // opt-in only: full resolution is the default so fine detail (barcodes, small text, trapping) is never silently blurred
  // Deep-zoom crop mode (see evaluateCropMode()): for a plate too large for a
  // single safe canvas, mainCanvas normally holds the whole (downsampled)
  // composite. Zoomed in far enough, it instead holds a true full-resolution
  // crop of just the visible region, re-centered here as the new origin.
  cropMode: false,
  cropOrigin: { x: 0, y: 0 },
  cropScale: 1, // real file pixels per mainCanvas pixel (whole-file mode recomputes this each build)
  cropBounds: null, // {x0,y0,x1,y1} the current crop covers, in real file pixels
  hasCappedPlates: false
};

const FALLBACK_PALETTE = ["#808080", "#ff8c00", "#8a2be2", "#8b4513", "#20b2aa", "#dc143c", "#2e8b57", "#4169e1"];
const FAST_PREVIEW_DIM = 1600; // long-edge cap used only when Fast Preview is explicitly turned on
// Browsers silently fail to hold pixel data in a <canvas> once its area gets large enough -
// confirmed in testing: a 23400x14500 (~339 megapixel) canvas comes back completely blank
// with no error. This cap keeps every canvas we build safely under that ceiling; plate.width/
// plate.height (the true native pixel size, from the TIFF header) are never changed by it, so
// dpi/ruler/export-size math and mismatch detection stay correct against the real file.
const CANVAS_SAFE_DIM = 8000;

/* ============================================================
   Small helpers
   ============================================================ */
function $(id) { return document.getElementById(id); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function extOf(name) { const m = /\.([a-z0-9]+)$/i.exec(name); return m ? m[1].toLowerCase() : ""; }
function uid() { return "p" + Math.random().toString(36).slice(2, 10); }

// Approximate on-screen appearance of real process ink (SWOP-ish reference
// colors), not pure RGB primaries - plain (1-c)*(1-k) math makes cyan/magenta/
// yellow look like saturated RGB screen colors, nothing like actual ink on
// stock. Each channel is mixed in as a partial multiply-tint toward its ink's
// real color, the same way plates are composited onto each other, so a
// slider value of e.g. 40% cyan looks like 40% ink coverage, not 40% of a
// cartoon-cyan RGB value.
const INK_RGB = { c: [0, 174, 239], m: [236, 0, 140], y: [255, 242, 0], k: [35, 31, 32] };
function cmykToRgb(c, m, y, k) {
  let r = 255, g = 255, b = 255;
  for (const [ch, amt] of [["c", c], ["m", m], ["y", y], ["k", k]]) {
    const a = clamp(amt, 0, 100) / 100;
    if (a <= 0) continue;
    const [ir, ig, ib] = INK_RGB[ch];
    r = r * (1 - a) + (r * ir / 255) * a;
    g = g * (1 - a) + (g * ig / 255) * a;
    b = b * (1 - a) + (b * ib / 255) * a;
  }
  return [Math.round(r), Math.round(g), Math.round(b)];
}
function rgbToApproxCmyk(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const k = 1 - Math.max(r, g, b);
  const d = 1 - k;
  const c = d > 0.0001 ? (1 - r - k) / d : 0;
  const m = d > 0.0001 ? (1 - g - k) / d : 0;
  const y = d > 0.0001 ? (1 - b - k) / d : 0;
  return { c: Math.round(c * 100), m: Math.round(m * 100), y: Math.round(y * 100), k: Math.round(k * 100) };
}
function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}
function hsvToRgb(h, s, v) {
  const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c;
  let r, g, b;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}
function rgbToHex(r, g, b) { return "#" + [r, g, b].map(v => clamp(v, 0, 255).toString(16).padStart(2, "0")).join(""); }
function cmykHex(cmyk) { return rgbToHex(...cmykToRgb(cmyk.c, cmyk.m, cmyk.y, cmyk.k)); }

function guessColorFromName(filenameNoExt) {
  const tokens = filenameNoExt.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const has = arr => tokens.some(t => arr.includes(t));
  if (has(["varnish", "gloss", "matte", "coat", "coating", "uv"])) return { kind: "varnish", cmyk: { c: 0, m: 0, y: 0, k: 0 } };
  if (has(["white", "wht", "wh"])) return { kind: "white", cmyk: { c: 0, m: 0, y: 0, k: 0 } };
  if (has(["black", "blk", "k"])) return { kind: "normal", cmyk: { c: 0, m: 0, y: 0, k: 100 } };
  if (has(["cyan", "c"])) return { kind: "normal", cmyk: { c: 100, m: 0, y: 0, k: 0 } };
  if (has(["magenta", "m"])) return { kind: "normal", cmyk: { c: 0, m: 100, y: 0, k: 0 } };
  if (has(["yellow", "y"])) return { kind: "normal", cmyk: { c: 0, m: 0, y: 100, k: 0 } };
  return null;
}

function formatDpi(headerInfo) {
  if (headerInfo.dpi == null) return "dpi unknown";
  return "~" + Math.round(headerInfo.dpi) + " dpi";
}

function showToast(message, revealPath) {
  const t = $("toast");
  t.innerHTML = `<div>${escapeHtml(message)}</div>` + (revealPath ? `<button id="toastReveal">Show in folder</button>` : "");
  t.classList.remove("hidden");
  if (revealPath) $("toastReveal").addEventListener("click", () => window.desktop.revealInFolder(revealPath));
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => t.classList.add("hidden"), 7000);
}

function showScreen(id) {
  for (const s of document.querySelectorAll(".screen")) s.classList.add("hidden");
  $(id).classList.remove("hidden");
}

/* ============================================================
   Step 1: choose folder, read TIFF headers cheaply
   ============================================================ */
$("btnChooseFolder").addEventListener("click", chooseFolder);
$("dropZone").addEventListener("click", (e) => { if (e.target.tagName !== "BUTTON") chooseFolder(); });

async function chooseFolder() {
  const result = await window.desktop.chooseJobFolder();
  if (!result) return; // user cancelled the native dialog
  const files = result.files;
  state.allFiles = files;
  state.jobFolderPath = result.folderPath;
  state.jobName = result.folderName || "Job";

  const tiffFiles = files.filter(f => ["tif", "tiff"].includes(extOf(f.name)));
  state.jpegFiles = files.filter(f => ["jpg", "jpeg"].includes(extOf(f.name)));

  if (!tiffFiles.length) {
    $("loadStatus").textContent = "No .tif/.tiff files found in that folder.";
    return;
  }

  $("loadStatus").textContent = `Reading ${tiffFiles.length} TIFF header(s)…`;
  const headers = [];
  for (const file of tiffFiles) {
    try {
      const buf = await window.desktop.readFile(file.path);
      const ifds = UTIF.decode(buf);
      const page = ifds[0];
      // UTIF.decode() only parses tags; .width/.height are set later by
      // decodeImage(), so read the raw ImageWidth/ImageLength tags here.
      const width = page["t256"][0], height = page["t257"][0];
      let dpi = null;
      const unit = page["t296"] ? page["t296"][0] : 2;
      if (page["t282"] && unit !== 1) {
        const [num, den] = page["t282"][0];
        let val = den ? num / den : num;
        if (unit === 3) val *= 2.54; // cm -> inch
        dpi = val;
      }
      headers.push({
        file, buf, ifds, page,
        name: file.name,
        width, height,
        dpi,
        samplesPerPixel: page["t277"] ? page["t277"][0] : 1
      });
    } catch (err) {
      console.warn("Could not read header for", file.name, err);
    }
  }
  state.headerInfo = headers;

  const groups = new Map();
  for (const h of headers) {
    const key = h.width + "x" + h.height;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(h);
  }

  if (groups.size <= 1) {
    finalizePlateSelection(headers);
  } else {
    showResolutionPicker(groups);
  }
}

/* ============================================================
   Step 2 (optional): pick which resolution group to use
   ============================================================ */
function showResolutionPicker(groups) {
  const sorted = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  const wrap = $("resGroups");
  wrap.innerHTML = "";
  sorted.forEach(([key, items], i) => {
    const dpi = items[0].dpi ? Math.round(items[0].dpi) : null;
    const row = document.createElement("label");
    row.className = "res-group";
    row.innerHTML = `
      <input type="radio" name="resGroup" value="${key}" ${i === 0 ? "checked" : ""}>
      <div>
        <div><strong>${key} px</strong> ${dpi ? `(~${dpi} dpi)` : ""} — ${items.length} file(s)</div>
        <div class="flag">${items.map(it => it.name).join(", ")}</div>
      </div>`;
    wrap.appendChild(row);
  });
  state._resGroups = groups;
  showScreen("screen-res");
}
$("resBack").addEventListener("click", () => showScreen("screen-load"));
$("resContinue").addEventListener("click", () => {
  const key = document.querySelector('input[name="resGroup"]:checked').value;
  finalizePlateSelection(state._resGroups.get(key));
});

/* ============================================================
   Step 3: fully decode chosen plates, build thumbnails, assign colors
   ============================================================ */
async function finalizePlateSelection(headerList) {
  showScreen("screen-assign");
  $("assignGrid").innerHTML = "";
  $("assignCount").textContent = `Decoding ${headerList.length} plate(s)…`;

  // mismatch reference = the most common exact size among the chosen set
  const sizeCounts = new Map();
  for (const h of headerList) {
    const k = h.width + "x" + h.height;
    sizeCounts.set(k, (sizeCounts.get(k) || 0) + 1);
  }
  const refSize = [...sizeCounts.entries()].sort((a, b) => b[1] - a[1])[0][0];

  state.plates = [];
  state.fallbackIdx = 0;
  state.hasCappedPlates = false; // decodePlate() sets this back to true per-plate as needed
  let i = 0;
  for (const h of headerList) {
    i++;
    $("assignCount").textContent = `Decoding plate ${i} of ${headerList.length}…`;
    try {
      const plate = await decodePlate(h, refSize);
      state.plates.push(plate);
    } catch (err) {
      console.error("Failed to decode", h.name, err);
    }
    // yield to the browser so the status text actually paints
    await new Promise(r => setTimeout(r, 0));
  }

  state.order = state.plates.map(p => p.id);
  $("assignCount").textContent = `${state.plates.length} plate(s)`;
  renderAssignGrid();
}

async function decodePlate(h, refSize) {
  UTIF.decodeImage(h.buf, h.page, h.ifds);
  const rawRgba = UTIF.toRGBA8(h.page);
  const w = h.page.width, h_ = h.page.height;
  const isComposite = h.samplesPerPixel > 1;

  // plate.width/height below stay the TRUE native size from the TIFF header, always -
  // used for dpi/ruler math and mismatch detection. render{Width,Height} are what we
  // actually build a canvas at, which CANVAS_SAFE_DIM may reduce for an extreme file.
  const render = computeRenderDims(w, h_);
  const rgba = render.capped ? downsampleRGBA(rawRgba, w, h_, render.w, render.h) : rawRgba;
  // When capped, also keep the TRUE full-resolution data (compact single-channel
  // for an ink plate, since that's all buildLayerCanvas needs) so deep zoom can
  // rebuild just the visible region at real pixel fidelity - see evaluateCropMode().
  let fullGray = null, fullRgba = null;
  if (render.capped) {
    if (isComposite) fullRgba = rawRgba;
    else fullGray = extractGrayChannel(rawRgba, w, h_);
    state.hasCappedPlates = true;
  }

  const nameNoExt = h.name.replace(/\.[^.]+$/, "");
  const guess = guessColorFromName(nameNoExt);
  let cmyk, kind;
  if (guess) { cmyk = guess.cmyk; kind = guess.kind; }
  else {
    const hex = FALLBACK_PALETTE[state.fallbackIdx % FALLBACK_PALETTE.length];
    state.fallbackIdx++;
    const [r, g, b] = hex.match(/\w\w/g).map(x => parseInt(x, 16));
    cmyk = rgbToApproxCmyk(r, g, b);
    kind = "unassigned";
  }

  const plate = {
    id: uid(),
    name: h.name,
    width: w, height: h_,
    renderWidth: render.w, renderHeight: render.h,
    safetyCapped: render.capped,
    dpi: h.dpi,
    mismatch: (w + "x" + h_) !== refSize,
    isComposite,
    rgba,                 // raw decoded RGBA at render size (used directly for composite TIFFs)
    fullGray, fullRgba,    // present only when safetyCapped - true native-resolution source data
    color: cmyk,
    colorKind: kind,      // "normal" | "white" | "varnish" | "unassigned"
    visible: true,
    layerCanvas: null      // built lazily / on color change
  };
  buildLayerCanvas(plate);
  return plate;
}

// Keeps every canvas we build at or under CANVAS_SAFE_DIM on its long edge, preserving
// aspect ratio. plate.width/height (the real file size) are never touched by this.
function computeRenderDims(w, h) {
  const maxDim = Math.max(w, h);
  if (maxDim <= CANVAS_SAFE_DIM) return { w, h, capped: false };
  const s = CANVAS_SAFE_DIM / maxDim;
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)), capped: true };
}

// Plain nearest-neighbor downsample on the typed array itself (no canvas involved,
// so it isn't subject to the same canvas-area ceiling this is working around).
// Pulls just the R channel (R=G=B for grayscale after toRGBA8 normalization)
// into a compact 1-byte-per-pixel array - a quarter the size of the full RGBA,
// which matters when this is the only copy of a huge plate's true resolution.
function extractGrayChannel(rgba, w, h) {
  const out = new Uint8Array(w * h);
  for (let p = 0, n = w * h; p < n; p++) out[p] = rgba[p * 4];
  return out;
}

// Area-averages each destination pixel over its full block of source pixels
// (a box filter), not nearest-neighbor. This matters beyond just display
// quality: ink "density" at a halftone screen is inherently a local-area
// coverage percentage, not any single native pixel's binary value - nearest-
// neighbor was effectively picking one arbitrary pixel from each block, so
// the Density tool's readings jumped around instead of reporting a stable,
// representative coverage percentage.
function downsampleRGBA(src, srcW, srcH, dstW, dstH) {
  const dst = new Uint8Array(dstW * dstH * 4);
  const xRatio = srcW / dstW, yRatio = srcH / dstH;
  for (let y = 0; y < dstH; y++) {
    const sy0 = Math.floor(y * yRatio);
    const sy1 = Math.min(srcH, Math.max(sy0 + 1, Math.floor((y + 1) * yRatio)));
    for (let x = 0; x < dstW; x++) {
      const sx0 = Math.floor(x * xRatio);
      const sx1 = Math.min(srcW, Math.max(sx0 + 1, Math.floor((x + 1) * xRatio)));
      let r = 0, g = 0, b = 0, a = 0, count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        const rowOff = sy * srcW;
        for (let sx = sx0; sx < sx1; sx++) {
          const so = (rowOff + sx) * 4;
          r += src[so]; g += src[so + 1]; b += src[so + 2]; a += src[so + 3];
          count++;
        }
      }
      const dOff = (y * dstW + x) * 4;
      if (count > 0) {
        dst[dOff] = r / count; dst[dOff + 1] = g / count; dst[dOff + 2] = b / count; dst[dOff + 3] = a / count;
      }
    }
  }
  return dst;
}

/* Tint a decoded grayscale separation with its assigned color, using
   ink coverage (dark = more ink) as the alpha channel so layers can be
   multiply-blended like real overprinting ink. */
function buildLayerCanvas(plate) {
  const w = plate.renderWidth, h = plate.renderHeight;
  const cnv = document.createElement("canvas");
  cnv.width = w; cnv.height = h;
  const ctx = cnv.getContext("2d");

  if (plate.isComposite) {
    ctx.putImageData(new ImageData(new Uint8ClampedArray(plate.rgba.buffer.slice(0)), w, h), 0, 0);
    plate.layerCanvas = cnv;
    refreshWorkCanvas(plate);
    return;
  }

  let [r, g, b] = cmykToRgb(plate.color.c, plate.color.m, plate.color.y, plate.color.k);
  // pure white ink is invisible against the white "stock" background on screen,
  // so show it as a light tint purely for on-screen checking purposes
  if (plate.colorKind === "white" && r > 245 && g > 245 && b > 245) [r, g, b] = [130, 190, 255];

  const src = plate.rgba; // RGBA, R=G=B for grayscale after toRGBA8 normalization
  const out = new Uint8ClampedArray(w * h * 4);
  for (let p = 0, n = w * h; p < n; p++) {
    const o = p * 4;
    const ink = 255 - src[o]; // 0 = no ink (white), 255 = full ink density
    out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = ink;
  }
  ctx.putImageData(new ImageData(out, w, h), 0, 0);
  plate.layerCanvas = cnv;
  refreshWorkCanvas(plate);
}

/* The interactive view is built from workLayerCanvas. By default that's the
   SAME canvas as layerCanvas (no further quality loss beyond the safety cap
   above), since fine prepress detail — hairlines, small type, barcodes —
   must stay checkable. Fast Preview is an explicit opt-in for when a
   specific job is too heavy to toggle smoothly even at that size. */
function refreshWorkCanvas(plate) {
  plate.workLayerCanvas = state.fastPreview ? downscaleCanvas(plate.layerCanvas, FAST_PREVIEW_DIM) : plate.layerCanvas;
}

function downscaleCanvas(fullCanvas, targetDim) {
  const w = fullCanvas.width, h = fullCanvas.height;
  const maxDim = Math.max(w, h);
  if (maxDim <= targetDim) return fullCanvas;
  const s = targetDim / maxDim;
  const wc = document.createElement("canvas");
  wc.width = Math.max(1, Math.round(w * s));
  wc.height = Math.max(1, Math.round(h * s));
  wc.getContext("2d").drawImage(fullCanvas, 0, 0, wc.width, wc.height);
  return wc;
}

function setFastPreview(on) {
  state.fastPreview = on;
  state.plates.forEach(refreshWorkCanvas);
  recomposite();
}

/* ============================================================
   Assign-colors screen
   ============================================================ */
function renderAssignGrid() {
  const grid = $("assignGrid");
  grid.innerHTML = "";
  for (const plate of state.plates) {
    const card = document.createElement("div");
    card.className = "plate-card" + (plate.mismatch ? " mismatch" : "");
    card.dataset.id = plate.id;

    const thumb = document.createElement("canvas");
    thumb.className = "thumb";
    drawThumb(thumb, plate);

    const dpiLabel = plate.dpi ? `~${Math.round(plate.dpi)} dpi` : "dpi unknown";
    const kindLabel = plate.isComposite ? "multi-channel (shown as-is)" :
      plate.colorKind === "unassigned" ? "<span style='color:#e0a736'>unassigned — pick a color</span>" :
      plate.colorKind === "white" ? "White ink (tinted for visibility)" :
      plate.colorKind === "varnish" ? "Varnish/coating" : "";

    card.innerHTML = `
      ${plate.mismatch ? `<div class="warn-badge" title="Different pixel size than the rest of the set">SIZE</div>` : ""}
      <div class="name">${plate.name}</div>
      <div class="meta">${plate.width}×${plate.height}px · ${dpiLabel}</div>
      <div class="meta">${kindLabel}</div>
      ${plate.safetyCapped ? `<div class="meta" style="color:#e0a736;">Shown at ${plate.renderWidth}×${plate.renderHeight}px — this file is too large for a browser canvas at full size. Ruler/dpi still use the real ${plate.width}×${plate.height}px.</div>` : ""}
    `;
    card.prepend(thumb);

    if (!plate.isComposite) {
      const row = document.createElement("div");
      row.className = "color-row";
      const sw = document.createElement("div");
      sw.className = "swatch";
      sw.style.background = cmykHex(plate.color);
      sw.addEventListener("click", (ev) => openColorPopover(ev.currentTarget, plate, () => {
        sw.style.background = cmykHex(plate.color);
        plate.colorKind = plate.colorKind === "unassigned" ? "normal" : plate.colorKind;
        buildLayerCanvas(plate);
        drawThumb(thumb, plate);
      }));
      row.appendChild(sw);
      const label = document.createElement("span");
      label.className = "meta";
      label.textContent = "click swatch to set CMYK / pick color";
      row.appendChild(label);
      card.appendChild(row);
    }

    grid.appendChild(card);
  }
}

function drawThumb(canvasEl, plate) {
  const maxW = 220, maxH = 130;
  const scale = Math.min(maxW / plate.width, maxH / plate.height, 1);
  canvasEl.width = Math.max(1, Math.round(plate.width * scale));
  canvasEl.height = Math.max(1, Math.round(plate.height * scale));
  const ctx = canvasEl.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvasEl.width, canvasEl.height);
  ctx.drawImage(plate.workLayerCanvas, 0, 0, canvasEl.width, canvasEl.height);
}

$("assignBack").addEventListener("click", () => showScreen("screen-load"));
$("assignContinue").addEventListener("click", enterViewer);

/* ============================================================
   Color popover (CMYK sliders + hue/sat wheel + presets)
   ============================================================ */
// the standard process-color quick picks, as clearly-labeled named buttons
// rather than just colored swatches
const NAMED_COLORS = [
  { label: "C", title: "Process Cyan", cmyk: { c: 100, m: 0, y: 0, k: 0 } },
  { label: "M", title: "Process Magenta", cmyk: { c: 0, m: 100, y: 0, k: 0 } },
  { label: "Y", title: "Process Yellow", cmyk: { c: 0, m: 0, y: 100, k: 0 } },
  { label: "K", title: "Process Black", cmyk: { c: 0, m: 0, y: 0, k: 100 } },
  { label: "White", title: "White ink (tinted for visibility)", cmyk: { c: 0, m: 0, y: 0, k: 0 }, kind: "white" },
  { label: "Varnish", title: "Varnish/coating", cmyk: { c: 0, m: 0, y: 0, k: 0 }, kind: "varnish" }
];
const PRESETS = [
  { label: "Orange", cmyk: { c: 0, m: 50, y: 100, k: 0 } },
  { label: "Green", cmyk: { c: 75, m: 0, y: 100, k: 0 } },
  { label: "Violet", cmyk: { c: 60, m: 70, y: 0, k: 0 } },
  { label: "Brown", cmyk: { c: 20, m: 60, y: 90, k: 40 } },
  { label: "Gray 50%", cmyk: { c: 0, m: 0, y: 0, k: 50 } }
];

let _popoverCleanup = null;
function openColorPopover(anchorEl, plate, onApply) {
  if (_popoverCleanup) _popoverCleanup();
  const pop = $("colorPopover");
  const rect = anchorEl.getBoundingClientRect();
  let working = { ...plate.color };
  const drag = { active: false };
  let currentPick = null;

  function rgbNow() { return cmykToRgb(working.c, working.m, working.y, working.k); }

  function syncSpans() {
    ["C", "M", "Y", "K"].forEach(ch => {
      const row = pop.querySelector("#s" + ch).parentElement;
      row.querySelector("span").textContent = working[ch.toLowerCase()];
    });
    // the V (brightness) row's value readout - was left permanently empty
    // (just its styled background box, with nothing ever written into it),
    // which looked like a stray disconnected bar floating past the slider
    const vPct = Math.round(rgbToHsv(...rgbNow()).v * 100);
    pop.querySelector("#pvValue").value = vPct;
    pop.querySelector("#pvValueSpan").textContent = vPct;
  }

  function render() {
    const [r, g, b] = rgbNow();
    pop.innerHTML = `
      <h3>Color for this plate</h3>
      <div class="pv-big" style="background:${rgbToHex(r, g, b)}"><span class="pv-hex">${rgbToHex(r, g, b).toUpperCase()}</span></div>
      <div class="pv-section-label">Quick picks</div>
      <div class="named-colors" id="pvNamed"></div>
      <div class="pv-section-label">Hue &amp; saturation</div>
      <div class="wheel-wrap">
        <canvas id="pvWheel" width="120" height="120"></canvas>
        <div class="meta" style="color:#9aa1ab;">Click the wheel for hue/saturation</div>
      </div>
      <div class="cmyk-row"><label>V</label><input type="range" id="pvValue" min="0" max="100" value="${Math.round(rgbToHsv(r,g,b).v*100)}"><span id="pvValueSpan">${Math.round(rgbToHsv(r,g,b).v*100)}</span></div>
      <div class="pv-section-label">CMYK</div>
      <div class="cmyk-row"><label>C</label><input type="range" id="sC" min="0" max="100" value="${working.c}"><span>${working.c}</span></div>
      <div class="cmyk-row"><label>M</label><input type="range" id="sM" min="0" max="100" value="${working.m}"><span>${working.m}</span></div>
      <div class="cmyk-row"><label>Y</label><input type="range" id="sY" min="0" max="100" value="${working.y}"><span>${working.y}</span></div>
      <div class="cmyk-row"><label>K</label><input type="range" id="sK" min="0" max="100" value="${working.k}"><span>${working.k}</span></div>
      <div class="pv-section-label">Presets</div>
      <div class="presets" id="pvPresets"></div>
      <div class="close-row"><button id="pvClose" class="primary">Done</button></div>
    `;
    ["C", "M", "Y", "K"].forEach(ch => {
      const input = pop.querySelector("#s" + ch);
      input.addEventListener("input", () => {
        working[ch.toLowerCase()] = +input.value;
        syncSpans(); drawWheel(); applyLive();
      });
    });
    pop.querySelector("#pvValue").addEventListener("input", (e) => {
      const hsv = rgbToHsv(...rgbNow());
      const [r2, g2, b2] = hsvToRgb(hsv.h, hsv.s, (+e.target.value) / 100);
      const c2 = rgbToApproxCmyk(r2, g2, b2);
      working = c2;
      pop.querySelector("#sC").value = c2.c; pop.querySelector("#sM").value = c2.m;
      pop.querySelector("#sY").value = c2.y; pop.querySelector("#sK").value = c2.k;
      syncSpans(); drawWheel(); applyLive();
    });

    function pickColor(cmyk, kind) {
      working = { ...cmyk };
      if (kind) plate.colorKind = kind;
      pop.querySelector("#sC").value = working.c; pop.querySelector("#sM").value = working.m;
      pop.querySelector("#sY").value = working.y; pop.querySelector("#sK").value = working.k;
      syncSpans(); render2(); applyLive();
    }

    const namedWrap = pop.querySelector("#pvNamed");
    NAMED_COLORS.forEach(nc => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = nc.label;
      btn.title = nc.title;
      const [nr, ng, nb] = cmykToRgb(nc.cmyk.c, nc.cmyk.m, nc.cmyk.y, nc.cmyk.k);
      btn.style.background = rgbToHex(nr, ng, nb);
      btn.style.color = (nr * 299 + ng * 587 + nb * 114) / 1000 > 140 ? "#111" : "#fff";
      btn.style.borderColor = "rgba(0,0,0,.35)";
      btn.addEventListener("click", () => pickColor(nc.cmyk, nc.kind));
      namedWrap.appendChild(btn);
    });

    const presetsWrap = pop.querySelector("#pvPresets");
    PRESETS.forEach(p => {
      const sw = document.createElement("div");
      sw.className = "swatch";
      sw.title = p.label;
      sw.style.background = cmykHex(p.cmyk);
      sw.addEventListener("click", () => pickColor(p.cmyk, p.kind));
      presetsWrap.appendChild(sw);
    });

    pop.querySelector("#pvClose").addEventListener("click", () => closePopover());
    drawWheel();
    syncSpans();
  }

  function render2() { render(); } // re-render after preset pick (rebuilds wheel too)

  function drawWheel() {
    const cnv = pop.querySelector("#pvWheel");
    const ctx = cnv.getContext("2d");
    const cx = 60, cy = 60, radius = 58;
    const img = ctx.createImageData(120, 120);
    const [r, g, b] = rgbNow();
    const hsv = rgbToHsv(r, g, b);
    for (let y = 0; y < 120; y++) {
      for (let x = 0; x < 120; x++) {
        const dx = x - cx, dy = y - cy, dist = Math.sqrt(dx * dx + dy * dy);
        const o = (y * 120 + x) * 4;
        if (dist > radius) { img.data[o + 3] = 0; continue; }
        let ang = Math.atan2(dy, dx) * 180 / Math.PI; if (ang < 0) ang += 360;
        const sat = Math.min(1, dist / radius);
        const [pr, pg, pb] = hsvToRgb(ang, sat, hsv.v || 1);
        img.data[o] = pr; img.data[o + 1] = pg; img.data[o + 2] = pb; img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    // selection marker
    const markR = (hsv.s || 0) * radius;
    const markAng = (hsv.h || 0) * Math.PI / 180;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(markAng) * markR, cy + Math.sin(markAng) * markR, 5, 0, Math.PI * 2);
    ctx.strokeStyle = "#000"; ctx.lineWidth = 2; ctx.stroke();
    ctx.strokeStyle = "#fff"; ctx.lineWidth = 1; ctx.stroke();

    function pick(ev) {
      const liveCnv = pop.querySelector("#pvWheel");
      const r2 = liveCnv.getBoundingClientRect();
      const x = ev.clientX - r2.left, y = ev.clientY - r2.top;
      const dx = x - cx, dy = y - cy, dist = Math.min(radius, Math.sqrt(dx * dx + dy * dy));
      let ang = Math.atan2(dy, dx) * 180 / Math.PI; if (ang < 0) ang += 360;
      const sat = dist / radius;
      const curHsv = rgbToHsv(...rgbNow());
      const [nr, ng, nb] = hsvToRgb(ang, sat, curHsv.v || 1);
      working = rgbToApproxCmyk(nr, ng, nb);
      pop.querySelector("#sC").value = working.c; pop.querySelector("#sM").value = working.m;
      pop.querySelector("#sY").value = working.y; pop.querySelector("#sK").value = working.k;
      syncSpans();
      pop.querySelector(".pv-big").style.background = rgbToHex(nr, ng, nb);
      drawWheel();
      applyLive();
    }
    currentPick = pick;
    cnv.onmousedown = (ev) => { drag.active = true; pick(ev); };
  }

  function applyLive() {
    plate.color = { ...working };
    if (plate.colorKind === "unassigned") plate.colorKind = "normal";
    const hex = rgbToHex(...rgbNow());
    pop.querySelector(".pv-big").style.background = hex;
    pop.querySelector(".pv-hex").textContent = hex.toUpperCase();
    onApply();
  }

  function onWinMove(ev) { if (drag.active && currentPick) currentPick(ev); }
  function onWinUp() { drag.active = false; }
  function onDocClick(ev) {
    // a preset/named-color click rebuilds the popover's DOM (innerHTML) synchronously,
    // so by the time this bubbles up here ev.target may already be detached from pop -
    // composedPath() captures the path at dispatch time, before that mutation, so it
    // still correctly shows the click originated inside the popover
    const path = ev.composedPath ? ev.composedPath() : [ev.target];
    if (!path.includes(pop) && ev.target !== anchorEl) closePopover();
  }
  function closePopover() {
    pop.classList.add("hidden");
    window.removeEventListener("mousemove", onWinMove);
    window.removeEventListener("mouseup", onWinUp);
    document.removeEventListener("click", onDocClick);
  }

  _popoverCleanup = closePopover;
  window.addEventListener("mousemove", onWinMove);
  window.addEventListener("mouseup", onWinUp);

  // position using the popover's REAL rendered size, not a guessed
  // constant - the old hardcoded 420px guess was already short of its
  // actual height (which varies with content) well before this fix, so a
  // swatch clicked lower on a tall plate list could open a popover with
  // its Done button below the window, unreachable without resizing
  pop.classList.remove("hidden");
  render();
  const popH = pop.offsetHeight, popW = pop.offsetWidth;
  pop.style.left = clamp(rect.left, 8, window.innerWidth - popW - 8) + "px";
  pop.style.top = clamp(rect.bottom + 6, 8, window.innerHeight - popH - 8) + "px";

  setTimeout(() => document.addEventListener("click", onDocClick), 0);
}

/* ============================================================
   Save / load color session
   ============================================================ */
$("btnSaveSession")?.addEventListener("click", saveSession);
$("btnLoadSession").addEventListener("click", async () => {
  const result = await window.desktop.chooseJsonFile(state.jobFolderPath);
  if (!result) return;
  try {
    applySession(JSON.parse(result.text));
  } catch (err) {
    alert("Could not read that file as saved colors: " + err.message);
  }
});

async function saveSession() {
  const data = {
    job: state.jobName,
    savedAt: new Date().toISOString(),
    order: state.order,
    plates: state.plates.map(p => ({ name: p.name, color: p.color, colorKind: p.colorKind, visible: p.visible }))
  };
  const savedPath = await window.desktop.saveReportFile({
    jobFolderPath: state.jobFolderPath,
    operatorName: state.operatorName,
    filename: `${state.jobName}_plate-colors.json`,
    data: JSON.stringify(data, null, 2),
    isText: true
  });
  showToast("Colors saved to " + savedPath, savedPath);
}

function applySession(data) {
  const byName = new Map(state.plates.map(p => [p.name, p]));
  (data.plates || []).forEach(saved => {
    const p = byName.get(saved.name);
    if (!p) return;
    p.color = saved.color;
    p.colorKind = saved.colorKind;
    p.visible = saved.visible !== false;
    buildLayerCanvas(p);
  });
  if (data.order && data.order.every(id => state.plates.some(p => p.id === id))) {
    state.order = data.order;
  }
  renderAssignGrid();
  if (!$("screen-viewer").classList.contains("hidden")) {
    renderLayerList(); recomposite();
  }
}

/* ============================================================
   Viewer screen
   ============================================================ */
function enterViewer() {
  showScreen("screen-viewer");
  $("viewerJobName").textContent = state.jobName;
  const dpi = state.plates[0] && state.plates[0].dpi;
  $("layerPanelSub").textContent = `${state.plates.length} plate${state.plates.length === 1 ? "" : "s"}${dpi ? " · ~" + Math.round(dpi) + " dpi" : ""}`;
  renderLayerList();
  state.scale = null; // force a fit on first paint
  state.mirrored = false;
  $("btnMirrorLabel").textContent = "View: Surface (normal)";
  $("btnMirror").classList.remove("active");
  state.rotation = 0;
  state.rulerMode = false;
  $("btnRuler").classList.remove("active");
  $("canvasStage").classList.remove("ruler-active");
  $("rulerSvg").classList.remove("active");
  $("rulerSvg").innerHTML = "";
  state.fastPreview = false;
  $("btnFastPreview").textContent = "Fast Preview: Off";
  $("btnFastPreview").classList.remove("active");
  state.plates.forEach(refreshWorkCanvas);
  state.densityMode = false;
  $("btnDensity").classList.remove("active");
  state.cropMode = false;
  state.cropBounds = null;
  state.cropOrigin = { x: 0, y: 0 };
  state.cropScale = 1;
  loadChecklistState();
  flushPendingApprovalsNow();
  recomposite();
  scheduleCropEvaluation();
}
$("btnBackToAssign").addEventListener("click", () => showScreen("screen-assign"));

function plateById(id) { return state.plates.find(p => p.id === id); }

function renderLayerList() {
  const wrap = $("layerList");
  wrap.innerHTML = "";
  // top of list = top of stack, so render in reverse order
  [...state.order].reverse().forEach((id, i) => {
    const plate = plateById(id);
    const row = document.createElement("div");
    row.className = "layer-item";
    row.draggable = true;
    row.dataset.id = id;
    row.innerHTML = `
      <span class="drag-handle">⠿</span>
      <span class="seq">${i + 1}</span>
      <input type="checkbox" ${plate.visible ? "checked" : ""}>
      <span class="swatch" style="background:${cmykHex(plate.color)}"></span>
      <span class="lname" title="${plate.name}">${plate.name}</span>
      <button class="solo-btn" title="Solo this plate">◎</button>
    `;
    row.querySelector('input[type="checkbox"]').addEventListener("change", (e) => {
      plate.visible = e.target.checked;
      recomposite();
    });
    row.querySelector(".solo-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      state.plates.forEach(p => p.visible = (p.id === id));
      renderLayerList(); recomposite();
    });
    row.addEventListener("dragstart", () => row.classList.add("dragging"));
    row.addEventListener("dragend", () => { row.classList.remove("dragging"); persistOrderFromDom(); });
    row.addEventListener("dragover", (e) => {
      e.preventDefault();
      const dragging = wrap.querySelector(".dragging");
      if (!dragging || dragging === row) return;
      const rect = row.getBoundingClientRect();
      const before = (e.clientY - rect.top) < rect.height / 2;
      wrap.insertBefore(dragging, before ? row : row.nextSibling);
    });
    wrap.appendChild(row);
  });
}

function persistOrderFromDom() {
  const ids = [...$("layerList").children].map(r => r.dataset.id).reverse();
  state.order = ids;
  recomposite();
}

$("allOn").addEventListener("click", () => { state.plates.forEach(p => p.visible = true); renderLayerList(); recomposite(); });
$("allOff").addEventListener("click", () => { state.plates.forEach(p => p.visible = false); renderLayerList(); recomposite(); });

/* ---- compositing ----
   Interactive view is drawn from each plate's capped workLayerCanvas so
   toggling/reordering stays fast regardless of the original file size. */
function compositeOnto(ctx, w, h, layerKey) {
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  state.order.forEach(id => {
    const plate = plateById(id);
    if (!plate.visible) return;
    ctx.globalCompositeOperation = plate.isComposite ? "source-over" : "multiply";
    ctx.drawImage(plate[layerKey], 0, 0);
  });
  ctx.globalCompositeOperation = "source-over";
}

// Rotation is baked into the actual canvas pixel content (unlike mirror,
// which is a live CSS flip) because a 90/270 rotation swaps width/height,
// which is much simpler to get right as a one-time redraw than as part of
// the live pan/zoom CSS transform.
function rotateCanvas(src, degrees) {
  if (!degrees) return src;
  const swapped = degrees === 90 || degrees === 270;
  const out = document.createElement("canvas");
  out.width = swapped ? src.height : src.width;
  out.height = swapped ? src.width : src.height;
  const ctx = out.getContext("2d");
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate(degrees * Math.PI / 180);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return out;
}

// Redraws mainCanvas with whatever is currently visible/ordered/colored,
// without changing pan/zoom or which mode (whole-file vs. deep-zoom crop) is
// active - every existing toggle/reorder/recolor hook just calls this.
//
// rebuildCropContent is async (see its own comment), so this is too - but
// every caller is a fire-and-forget UI event handler that doesn't need to
// wait on it, and applyTransform() still runs synchronously below against
// whatever mainCanvas already holds, so the view doesn't just sit blank/stale
// until the rebuild finishes.
async function recomposite() {
  if (!state.plates.length) return;
  invalidateWholeFileCompositeCache();
  if (state.cropMode) {
    await rebuildCropContent(state.cropBounds.x0, state.cropBounds.y0, state.cropBounds.x1, state.cropBounds.y1);
  } else {
    rebuildWholeFileContent();
  }
  applyTransform();
}

// Builds the whole-file (capped-resolution) composite as a standalone
// canvas, without touching mainCanvas or any view state - used both to
// paint mainCanvas in whole-file mode and, on demand, by Compare-with-JPEG
// when the live view happens to be in deep-zoom crop mode (the comparison
// should always be against the whole job, not whatever sub-region is
// currently on screen).
//
// Cached, since compositing every plate (measured at ~500ms for a modest
// multi-plate job) is far too slow to redo on every call - and
// Compare-with-JPEG's resize handle calls this on every single mousemove
// while dragging, which with no cache made that drag unusable (each frame
// blocked the main thread for the full rebuild, so input queued up instead
// of tracking the mouse). recomposite() invalidates this on every change
// that could actually affect the pixels (color, visibility, order,
// rotation, fast-preview) - see invalidateWholeFileCompositeCache() there.
let wholeFileCompositeCache = null;
function invalidateWholeFileCompositeCache() { wholeFileCompositeCache = null; }
function buildWholeFileComposite() {
  if (wholeFileCompositeCache) return wholeFileCompositeCache;
  const w = Math.max(...state.plates.map(p => p.workLayerCanvas.width));
  const h = Math.max(...state.plates.map(p => p.workLayerCanvas.height));
  const tmp = document.createElement("canvas");
  tmp.width = w; tmp.height = h;
  compositeOnto(tmp.getContext("2d"), w, h, "workLayerCanvas");
  wholeFileCompositeCache = { canvas: rotateCanvas(tmp, state.rotation), preRotW: w };
  return wholeFileCompositeCache;
}

function rebuildWholeFileContent() {
  // Bumping the shared generation counter here (even though this function
  // itself is synchronous and so can never be the STALE side of a race) is
  // what lets a concurrently in-flight, awaited rebuildCropContent() call
  // (see below) discover - once its worker round-trip finally resolves -
  // that a whole-file switch already landed in the meantime and it must
  // discard its own now-stale result instead of clobbering this one. Without
  // this, that crop rebuild would finish, overwrite mainCanvas with outdated
  // crop pixels, flip state.cropMode back to true, and recompute scale/pan
  // from a mix of its own new cropScale and this call's now-superseded old
  // scale - which looked exactly like the view freezing mid-drag/zoom and
  // then snapping to a wrong, unrelated zoom level once it "caught up".
  viewRebuildGeneration++;
  const { canvas: rotated, preRotW } = buildWholeFileComposite();
  const canvas = $("mainCanvas");
  // resizing a canvas forces a full reallocation+clear even when the value
  // doesn't change, so only touch width/height when the size actually changes
  if (canvas.width !== rotated.width || canvas.height !== rotated.height) {
    canvas.width = rotated.width; canvas.height = rotated.height;
  }
  canvas.getContext("2d").drawImage(rotated, 0, 0);
  const ref = state.plates[0];
  state.cropMode = false;
  state.cropBounds = null;
  state.cropOrigin = { x: 0, y: 0 };
  state.cropScale = ref ? ref.width / preRotW : 1;
}

// Builds mainCanvas from the TRUE full-resolution source data for just the
// [x0,x1)x[y0,y1) region (real file pixels) - this is what lets a file too
// large for one safe canvas still be inspected pixel-for-pixel once zoomed
// in close enough that the region itself fits safely.
// Shared with rebuildWholeFileContent() above via viewRebuildGeneration:
// bumped at the start of either rebuild path and captured here at this
// call's start; if that shared counter has moved on by the time this call's
// awaited worker job comes back - because a newer crop rebuild OR a
// whole-file switch ran to completion first - this result is stale (the
// user panned further, zoomed out past the crop threshold, or toggled
// something else, before this finished) and must be dropped instead of
// clobbering the newer view.
let viewRebuildGeneration = 0;
async function rebuildCropContent(x0, y0, x1, y1) {
  const myGeneration = ++viewRebuildGeneration;
  const cw = x1 - x0, ch = y1 - y0;
  const tmp = document.createElement("canvas");
  tmp.width = cw; tmp.height = ch;
  const ctx = tmp.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, cw, ch);
  for (const id of state.order) {
    const plate = plateById(id);
    if (!plate.visible) continue;
    const cropCanvas = await getPlateCropCanvas(plate, x0, y0, cw, ch);
    if (myGeneration !== viewRebuildGeneration) return false; // superseded mid-flight
    ctx.globalCompositeOperation = plate.isComposite ? "source-over" : "multiply";
    ctx.drawImage(cropCanvas, 0, 0);
  }
  ctx.globalCompositeOperation = "source-over";
  const rotated = rotateCanvas(tmp, state.rotation);
  const canvas = $("mainCanvas");
  canvas.width = rotated.width; canvas.height = rotated.height;
  canvas.getContext("2d").drawImage(rotated, 0, 0);
  state.cropMode = true;
  state.cropOrigin = { x: x0, y: y0 };
  state.cropScale = 1; // a crop is always built at true 1:1 native resolution
  state.cropBounds = { x0, y0, x1, y1 };
  return true;
}

// Returns a tinted canvas covering exactly [x0,x0+cw)x[y0,y0+ch) of one
// plate, at true native resolution. For a plate that was never downsampled,
// its existing layerCanvas already IS native resolution, so this is just a
// cheap crop; only a safety-capped plate needs re-tinting from the retained
// full-resolution source for this region.
//
// This runs synchronously every time deep-zoom crop mode (re-)engages, so
// it's squarely in the path of the stutter a user feels zooming into a real
// multi-plate job: measured up to ~130ms for one plate at a ~1200x1200
// crop, and with several capped plates in one job that adds up to a
// perceptible hitch (input arriving during it just queues up, then applies
// all at once once the main thread frees up - "stuck, then jumps"). Two
// changes cut that substantially: skip the in-bounds check per pixel by
// precomputing the valid row/column range once instead of branching on
// every one of a million-plus pixels, and write each pixel as one packed
// 32-bit value instead of four separate byte writes (a standard canvas
// perf technique - safe here since every desktop Electron build runs on
// little-endian hardware).
// A single reusable worker handles the expensive per-pixel re-tint path
// below (see crop-worker.js and getPlateCropCanvas's own comment for why),
// correlating requests/responses by an incrementing job id.
const cropWorker = new Worker("crop-worker.js");
let cropWorkerNextJobId = 1;
const cropWorkerPending = new Map();
cropWorker.onmessage = (e) => {
  const { jobId, bitmap } = e.data;
  const pending = cropWorkerPending.get(jobId);
  cropWorkerPending.delete(jobId);
  if (pending) pending.resolve(bitmap);
};
function tintCropOnWorker(cw, ch, vx0, vx1, vy0, vy1, srcW, x0, rgb, grayRows) {
  return new Promise((resolve) => {
    const jobId = cropWorkerNextJobId++;
    cropWorkerPending.set(jobId, { resolve });
    cropWorker.postMessage(
      { jobId, cw, ch, vx0, vx1, vy0, vy1, srcW, x0, rgb, grayRows },
      [grayRows.buffer]
    );
  });
}

// Async only because the (!isComposite) branch below offloads its work to a
// worker and awaits the result - the other two branches are already
// synchronous-fast (one GPU drawImage, or a handful of bulk TypedArray row
// copies) and just return immediately, so callers never actually wait on
// those paths. Returns either a <canvas> (the two fast branches) or an
// ImageBitmap (the worker branch) - rebuildCropContent's drawImage() call
// accepts either one identically.
async function getPlateCropCanvas(plate, x0, y0, cw, ch) {
  if (!plate.safetyCapped) {
    const out = document.createElement("canvas");
    out.width = cw; out.height = ch;
    out.getContext("2d").drawImage(plate.layerCanvas, x0, y0, cw, ch, 0, 0, cw, ch);
    return out;
  }
  const srcW = plate.width, srcH = plate.height;
  // the part of [x0,x0+cw) that actually falls inside the source plate
  const vx0 = Math.max(0, -x0), vx1 = Math.min(cw, srcW - x0);
  const out = document.createElement("canvas");
  out.width = cw; out.height = ch;
  if (vx1 <= vx0) return out; // crop is entirely off the plate - leave transparent
  const vy0 = Math.max(0, -y0), vy1 = Math.min(ch, srcH - y0);

  if (plate.isComposite) {
    const octx = out.getContext("2d");
    const imgData = octx.createImageData(cw, ch);
    const out32 = new Uint32Array(imgData.data.buffer);
    const src = plate.fullRgba, src32 = new Uint32Array(src.buffer, src.byteOffset, src.length / 4);
    for (let y = vy0; y < vy1; y++) {
      const srcRow = (y0 + y) * srcW + x0, dRow = y * cw;
      out32.set(src32.subarray(srcRow + vx0, srcRow + vx1), dRow + vx0);
    }
    octx.putImageData(imgData, 0, 0);
    return out;
  }
  let [r, g, b] = cmykToRgb(plate.color.c, plate.color.m, plate.color.y, plate.color.k);
  if (plate.colorKind === "white" && r > 245 && g > 245 && b > 245) [r, g, b] = [130, 190, 255];
  const rgb = r | (g << 8) | (b << 16); // alpha (ink) filled in per pixel below

  // Hand the worker only the rows it actually needs (a real memcpy, cheap),
  // not the whole plate - fullGray can be huge, but the per-pixel re-tint
  // math that's actually slow only ever touches these rows anyway.
  const sliceRowStart = y0 + vy0, sliceRowCount = vy1 - vy0;
  const grayRows = plate.fullGray.slice(sliceRowStart * srcW, (sliceRowStart + sliceRowCount) * srcW);
  return tintCropOnWorker(cw, ch, vx0, vx1, vy0, vy1, srcW, x0, rgb, grayRows);
}

/* ---- deep-zoom crop mode: decide when to switch, keeping the view visually
   stable across the switch (same screen position, same apparent zoom) ---- */
let cropEvalTimer = null;
function scheduleCropEvaluation() {
  if (!state.hasCappedPlates) return;
  clearTimeout(cropEvalTimer);
  cropEvalTimer = setTimeout(evaluateCropMode, 180);
}

function currentViewportFileBounds() {
  const stageRect = stage.getBoundingClientRect();
  const corners = [[0, 0], [stageRect.width, 0], [0, stageRect.height], [stageRect.width, stageRect.height]]
    .map(([sx, sy]) => screenToFilePixels(stageRect.left + sx, stageRect.top + sy));
  const xs = corners.map(c => c.x), ys = corners.map(c => c.y);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

function evaluateCropMode() {
  // Never run the (potentially expensive, synchronous) crop rebuild while a
  // drag is actively in progress: switchViewMode() below recenters the view
  // on the viewport's position at the START of this call, but a real drag
  // keeps moving the mouse while that rebuild is running, so by the time it
  // finishes and applies that recentering, the already-queued mousemove
  // events for the mouse's further travel get applied on top of it - this
  // is what looked like the view freezing for the rebuild's duration and
  // then jumping once it caught up, rather than it happening at the start.
  // scheduleCropEvaluation() is called again on mouseup so the crop bounds
  // still get evaluated once the drag actually ends. Scrollbar dragging
  // (below) is a separate drag mechanism with the same risk, so it's
  // included here too.
  if (panning || scrollbarHDragging || scrollbarVDragging) return;
  if (!state.hasCappedPlates || !state.plates.length) return;
  const vb = currentViewportFileBounds();
  const viewW = vb.x1 - vb.x0, viewH = vb.y1 - vb.y0;
  const threshold = CANVAS_SAFE_DIM / 2.2; // leaves room for the margin below to still fit safely
  const wantsCrop = Math.max(viewW, viewH) < threshold;

  if (!wantsCrop) {
    if (state.cropMode) switchViewMode(rebuildWholeFileContent);
    return;
  }
  if (state.cropMode) {
    const inside = vb.x0 >= state.cropBounds.x0 && vb.x1 <= state.cropBounds.x1 &&
      vb.y0 >= state.cropBounds.y0 && vb.y1 <= state.cropBounds.y1;
    if (inside) return; // current crop already safely covers the view
  }
  const ref = state.plates[0];
  const cx = (vb.x0 + vb.x1) / 2, cy = (vb.y0 + vb.y1) / 2;
  const MARGIN = 2; // build bigger than the viewport so minor panning doesn't immediately re-trigger
  const halfW = Math.min(Math.max(viewW, 20) * MARGIN / 2, CANVAS_SAFE_DIM / 2);
  const halfH = Math.min(Math.max(viewH, 20) * MARGIN / 2, CANVAS_SAFE_DIM / 2);
  const x0 = Math.max(0, Math.round(cx - halfW)), x1 = Math.min(ref.width, Math.round(cx + halfW));
  const y0 = Math.max(0, Math.round(cy - halfH)), y1 = Math.min(ref.height, Math.round(cy + halfH));
  if (x1 - x0 < 2 || y1 - y0 < 2) return;
  switchViewMode(() => rebuildCropContent(x0, y0, x1, y1));
}

// Runs a content rebuild that changes mainCanvas's own size/meaning (entering
// or leaving crop mode, or re-centering the crop), then restores the same
// apparent zoom level and screen position so the switch itself is invisible.
//
// rebuildFn may be async (rebuildCropContent is, for a safety-capped plate -
// see its own comment) and may return `false` if it got superseded by a
// later call before finishing; in that case this skips the pan/scale
// recompute below entirely, since it would otherwise be computed from
// mainCanvas's OLD size/content (this call's rebuild never got to update it)
// and the newer call that superseded it will do its own correct recompute
// once it finishes.
async function switchViewMode(rebuildFn) {
  const oldScale = state.scale, oldCropScale = state.cropScale;
  const stageRect = stage.getBoundingClientRect();
  const applied = await rebuildFn();
  if (applied === false) return;
  const canvas = $("mainCanvas");
  // keep scale/cropScale (the real on-screen pixel zoom) constant across the
  // switch - this ratio was previously inverted, which made the view jump to
  // a wildly different zoom level (and therefore a different-looking patch
  // of the file) every time panning crossed into/out of/between crop regions
  state.scale = clamp(oldScale * (state.cropScale / oldCropScale), 0.02, 400);
  state.panX = stageRect.width / 2 - (canvas.width / 2) * state.scale;
  state.panY = stageRect.height / 2 - (canvas.height / 2) * state.scale;
  applyTransform();
}

/* Rebuilds the composite at each plate's native resolution — used only for
   the one-off Export Snapshot, not for every interactive toggle. */
function buildFullResComposite() {
  const w = Math.max(...state.plates.map(p => p.layerCanvas.width));
  const h = Math.max(...state.plates.map(p => p.layerCanvas.height));
  const cnv = document.createElement("canvas");
  cnv.width = w; cnv.height = h;
  compositeOnto(cnv.getContext("2d"), w, h, "layerCanvas");
  const rotated = rotateCanvas(cnv, state.rotation);
  return state.mirrored ? mirrorCanvas(rotated) : rotated;
}

// Same idea as buildFullResComposite, but cropped to only whatever region
// is actually on screen right now (same file-pixel bounds the deep-zoom
// crop logic already computes), rather than the whole job. A multi-plate
// job's full-resolution composite can be huge, and an operator who zoomed
// in to check one specific spot almost never wants the whole file in the
// exported/sent snapshot - the pixels were cropped per-plate at native
// resolution either way, so this costs no quality.
// Stashed by every buildViewportComposite() call so the export/submit
// handlers can save it alongside the image - if a crop is ever reported as
// showing the wrong region again, this gives the exact numbers that produced
// it instead of having to guess a reproduction after the fact.
let lastViewportCompositeDebug = null;

function buildViewportComposite() {
  const ref = state.plates[0];
  if (!ref) return buildFullResComposite();
  const vb = currentViewportFileBounds();
  // clamp each edge into [0, ref.width]/[0, ref.height] independently (not
  // just the lower bound) - if the view is panned even partly past an edge
  // (easy to do without noticing near the bottom/right of a huge job), the
  // unclamped-high end would land beyond the real file size, and since the
  // other end of that same axis gets clamped down to it, the two could cross
  // and produce a negative/degenerate (or just wrongly-shifted) crop instead
  // of the intended region truncated at that edge.
  const x0 = clamp(Math.floor(vb.x0), 0, ref.width), y0 = clamp(Math.floor(vb.y0), 0, ref.height);
  const x1 = clamp(Math.ceil(vb.x1), 0, ref.width), y1 = clamp(Math.ceil(vb.y1), 0, ref.height);
  // the view covers (at least) the whole job - just export the whole thing,
  // same as before, rather than a pointless crop that ends up the same size.
  // Also covers the (now impossible to get wrong, but still worth having as
  // a backstop) case of the view being scrolled entirely off the file, where
  // there'd be nothing real to crop to at all.
  const wholeJobVisible = x1 - x0 <= 0 || y1 - y0 <= 0 || (x0 <= 0 && y0 <= 0 && x1 >= ref.width && y1 >= ref.height);
  lastViewportCompositeDebug = {
    savedAt: new Date().toISOString(), vb, x0, y0, x1, y1, wholeJobVisible,
    scale: state.scale, panX: state.panX, panY: state.panY, rotation: state.rotation, mirrored: state.mirrored,
    cropMode: state.cropMode, cropOrigin: state.cropOrigin, cropScale: state.cropScale,
    cropBounds: state.cropBounds, refWidth: ref.width, refHeight: ref.height
  };
  if (wholeJobVisible) return buildFullResComposite();
  const cw = x1 - x0, ch = y1 - y0;
  const tmp = document.createElement("canvas");
  tmp.width = cw; tmp.height = ch;
  const ctx = tmp.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, cw, ch);
  state.order.forEach(id => {
    const plate = plateById(id);
    if (!plate.visible) return;
    ctx.globalCompositeOperation = plate.isComposite ? "source-over" : "multiply";
    ctx.drawImage(getPlateCropCanvas(plate, x0, y0, cw, ch), 0, 0);
  });
  ctx.globalCompositeOperation = "source-over";
  const rotated = rotateCanvas(tmp, state.rotation);
  return state.mirrored ? mirrorCanvas(rotated) : rotated;
}

function mirrorCanvas(src) {
  const out = document.createElement("canvas");
  out.width = src.width; out.height = src.height;
  const ctx = out.getContext("2d");
  ctx.translate(src.width, 0); ctx.scale(-1, 1);
  ctx.drawImage(src, 0, 0);
  return out;
}

$("rotateCw").addEventListener("click", () => { state.rotation = (state.rotation + 90) % 360; state.scale = null; recomposite(); scheduleCropEvaluation(); });
$("rotateCcw").addEventListener("click", () => { state.rotation = (state.rotation + 270) % 360; state.scale = null; recomposite(); scheduleCropEvaluation(); });

function applyTransform() {
  const canvas = $("mainCanvas");
  const stage = $("canvasStage");
  if (state.scale == null) {
    const fitScale = Math.min(stage.clientWidth / canvas.width, stage.clientHeight / canvas.height, 1) * 0.96;
    state.scale = fitScale > 0 ? fitScale : 1;
    state.panX = (stage.clientWidth - canvas.width * state.scale) / 2;
    state.panY = (stage.clientHeight - canvas.height * state.scale) / 2;
  }
  const sx = state.mirrored ? -state.scale : state.scale;
  const extraX = state.mirrored ? canvas.width * state.scale : 0;
  canvas.style.transform = `translate(${state.panX + extraX}px, ${state.panY}px) scale(${sx}, ${state.scale})`;
  canvas.style.transformOrigin = "0 0";
  $("zoomLabel").textContent = Math.round(state.scale * 100) + "%";
  // past real-pixel size, show crisp hard edges instead of smoothed/blurred
  // interpolation - "100%" here means exactly 1 screen px per real file px
  const realPixelZoom = state.scale / state.cropScale;
  canvas.classList.toggle("pixelated", realPixelZoom > 1.2);
  drawRulerBars();
  updateScrollbars();
  // the very first time the scrollbar tracks actually need a size (going
  // from fit-to-window, where they're hidden, to any real zoom level), their
  // getBoundingClientRect() can still report a stale pre-layout size in the
  // same synchronous tick as the rest of this transform - a follow-up call
  // on the next frame (once layout has definitely settled) self-corrects it
  requestAnimationFrame(updateScrollbars);
}

$("btnFastPreview").addEventListener("click", () => {
  setFastPreview(!state.fastPreview);
  $("btnFastPreview").textContent = state.fastPreview ? "Fast Preview: On" : "Fast Preview: Off";
  $("btnFastPreview").classList.toggle("active", state.fastPreview);
});

$("btnMirror").addEventListener("click", () => {
  state.mirrored = !state.mirrored;
  $("btnMirrorLabel").textContent = state.mirrored ? "View: Reverse (mirrored)" : "View: Surface (normal)";
  $("btnMirror").classList.toggle("active", state.mirrored);
  applyTransform();
  if (!$("compareOverlay").classList.contains("hidden")) rebuildCompareBase();
});

/* ---- zoom / pan ---- */
// Clamp range is wide enough to cover both whole-file mode (where 100% is
// relative to a downsampled canvas) and deep-zoom crop mode (where 100% is
// exactly 1 screen px per real file px) without the two disagreeing at the
// moment they switch.
const MAX_SCALE = 400;
$("zoomIn").addEventListener("click", () => { state.scale = clamp((state.scale || 1) * 1.25, 0.02, MAX_SCALE); applyTransform(); scheduleCropEvaluation(); });
$("zoomOut").addEventListener("click", () => { state.scale = clamp((state.scale || 1) / 1.25, 0.02, MAX_SCALE); applyTransform(); scheduleCropEvaluation(); });
$("zoomFit").addEventListener("click", () => { state.scale = null; applyTransform(); scheduleCropEvaluation(); });

const stage = $("canvasStage");

// Screen (stage-relative) -> canvas-local point, undoing pan/zoom/mirror only
// (not rotation - rotation is baked into the canvas pixels themselves, so
// canvas-local already includes it).
function screenToCanvasLocal(sx, sy) {
  const canvas = $("mainCanvas");
  const extraX = state.mirrored ? canvas.width * state.scale : 0;
  const clx = state.mirrored ? (state.panX + extraX - sx) / state.scale : (sx - state.panX) / state.scale;
  const cly = (sy - state.panY) / state.scale;
  return { clx, cly };
}

stage.addEventListener("wheel", (e) => {
  // A trackpad's two-finger scroll fires real wheel events too, and on a
  // Mac that's the natural gesture to try for panning - but every wheel
  // event was being treated as a zoom request, so a plain pan swipe (or
  // one firing mid-drag from residual trackpad contact) made the zoom
  // level flicker/jump instead of just moving the view. Match the same
  // convention Photoshop itself uses (and the one browsers already follow
  // for pinch): ctrlKey means zoom - true for an actual pinch gesture or
  // literal Ctrl+wheel - anything else just pans.
  if (panning) return;
  e.preventDefault();
  if (!e.ctrlKey) {
    state.panX -= e.deltaX; state.panY -= e.deltaY;
    applyTransform();
    scheduleCropEvaluation();
    return;
  }
  const stageRect = stage.getBoundingClientRect();
  const sx = e.clientX - stageRect.left, sy = e.clientY - stageRect.top;
  const { clx, cly } = screenToCanvasLocal(sx, sy); // anchor point, before changing scale
  const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
  state.scale = clamp((state.scale || 1) * factor, 0.02, MAX_SCALE);
  // re-solve pan so (clx,cly) lands back under the cursor at the new scale -
  // i.e. zoom is centered on the mouse, not on the canvas origin
  const canvas = $("mainCanvas");
  state.panX = state.mirrored ? sx + state.scale * (clx - canvas.width) : sx - clx * state.scale;
  state.panY = sy - cly * state.scale;
  applyTransform();
  scheduleCropEvaluation();
}, { passive: false });

let panning = false, lastX = 0, lastY = 0;
stage.addEventListener("mousedown", (e) => {
  if (state.rulerMode) { rulerMouseDown(e); return; }
  // without this, a drag that strays onto the checklist panel's text (easy
  // to do on a fast/wide pan) starts the browser's own native text-selection
  // drag at the same time - the two compete for mousemove events, which
  // made the view appear to freeze for the rest of that drag and then jump
  // to catch up once the selection drag ended, instead of panning smoothly
  e.preventDefault();
  panning = true; lastX = e.clientX; lastY = e.clientY; $("mainCanvas").classList.add("grabbing");
});
window.addEventListener("mousemove", (e) => {
  if (rulerDragging) { rulerMouseMove(e); return; }
  if (!panning) return;
  state.panX += e.clientX - lastX; state.panY += e.clientY - lastY;
  lastX = e.clientX; lastY = e.clientY;
  applyTransform();
  scheduleCropEvaluation();
});
window.addEventListener("mouseup", () => {
  rulerDragging = false;
  const wasPanning = panning;
  panning = false; $("mainCanvas").classList.remove("grabbing");
  // catch up on any crop-mode evaluation that was skipped while panning=true
  if (wasPanning) scheduleCropEvaluation();
});
window.addEventListener("resize", () => { if (state.scale == null) { applyTransform(); } else { drawRulerBars(); } });

// Eyedropper/density tool: ink coverage (%) of each plate at a file pixel,
// read straight from that plate's own decoded grayscale data (not from the
// rendered/tinted composite), so it's the real ink percentage, not a color
// guess from an RGB sample.
//
// This deliberately works the same way Photoshop's own Color Sampler/
// eyedropper does: the reading is of the real document pixel(s) and never
// changes just because you zoomed in or out - zoom is only a viewing aid.
// An earlier version tied the sample area to the current zoom level, which
// seemed like it should help but actually broke that guarantee: the same
// physical point could read differently depending only on how far you'd
// zoomed, which is confusing and isn't how any real densitometer/eyedropper
// behaves. "Sample Size" (next to the Density button) is a fixed, explicit
// choice instead, exactly like Photoshop's own eyedropper option of the
// same name - Point Sample reads one exact pixel (the default, and the
// right choice for checking an exact dot/edge); 3x3/5x5 average a small
// fixed real-pixel neighborhood around it, for a steadier reading on
// halftoned/textured artwork. Either way, the number is zoom-independent.
function densityAtPoint(fx, fy) {
  const radius = state.densitySampleRadius || 0;
  return [...state.order].reverse().map(id => {
    const p = plateById(id);
    if (p.isComposite) return null;
    const fxi = Math.round(fx), fyi = Math.round(fy);
    if (fxi < 0 || fyi < 0 || fxi >= p.width || fyi >= p.height) {
      return { name: p.name, percent: null, colorHex: cmykHex(p.color) };
    }
    const ink = averageInkInBox(p, fxi, fyi, radius);
    return { name: p.name, percent: Math.round((ink / 255) * 100), colorHex: cmykHex(p.color) };
  }).filter(Boolean);
}

function averageInkInBox(plate, cx, cy, radius) {
  const x0 = Math.max(0, cx - radius), x1 = Math.min(plate.width - 1, cx + radius);
  const y0 = Math.max(0, cy - radius), y1 = Math.min(plate.height - 1, cy + radius);
  let sum = 0, count = 0;
  if (plate.fullGray) {
    const src = plate.fullGray, w = plate.width;
    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++) { sum += 255 - src[row + x]; count++; }
    }
  } else {
    const src = plate.rgba, rw = plate.renderWidth, rh = plate.renderHeight, w = plate.width, h = plate.height;
    for (let y = y0; y <= y1; y++) {
      const ry = Math.round(y * rh / h);
      for (let x = x0; x <= x1; x++) {
        const rx = Math.round(x * rw / w);
        sum += 255 - src[(ry * rw + rx) * 4];
        count++;
      }
    }
  }
  return count ? sum / count : 0;
}

$("btnDensity").addEventListener("click", () => {
  state.densityMode = !state.densityMode;
  $("btnDensity").classList.toggle("active", state.densityMode);
  $("canvasStage").classList.toggle("density-active", state.densityMode);
  $("densitySampleSize").classList.toggle("hidden", !state.densityMode);
  if (!state.densityMode) $("densityMarker").classList.remove("visible");
});
$("densitySampleSize").addEventListener("change", (e) => {
  state.densitySampleRadius = +e.target.value;
});

// live cursor-position-in-pixels (and, in Density mode, per-plate ink %)
// readout - shown right next to the cursor (not a fixed corner) so it's
// never far from what the operator is actually pointing at, and with
// swatches/high-contrast text so it's readable sitting on top of artwork.
stage.addEventListener("mousemove", (e) => {
  if (!state.plates.length) return;
  const stageRect = stage.getBoundingClientRect();
  const sx = e.clientX - stageRect.left, sy = e.clientY - stageRect.top;
  if (sx < 0 || sy < 0 || sx > stageRect.width || sy > stageRect.height) return;
  const p = screenToFilePixels(e.clientX, e.clientY);
  const ro = $("pixelReadout");
  let html = `<div class="pr-coord">X: ${Math.round(p.x)}px &nbsp; Y: ${Math.round(p.y)}px</div>`;
  let rowCount = 0;
  if (state.densityMode) {
    const rows = densityAtPoint(p.x, p.y);
    const total = rows.reduce((sum, r) => sum + (r.percent || 0), 0);
    rowCount = rows.length + 1;
    html += rows.map(r => `<div class="pr-row"><span class="pr-swatch" style="background:${r.colorHex}"></span>${escapeHtml(r.name)}<b>${r.percent == null ? "—" : r.percent + "%"}</b></div>`).join("");
    html += `<div class="pr-row pr-total">Total<b>${total}%</b></div>`;
  }
  ro.innerHTML = html;
  ro.classList.add("visible");
  // position just below-right of the cursor, flipping to stay on-screen
  const OFFSET = 16, w = 220, h = 22 + rowCount * 19;
  let left = sx + OFFSET, top = sy + OFFSET;
  if (left + w > stageRect.width) left = sx - OFFSET - w;
  if (top + h > stageRect.height) top = sy - OFFSET - h;
  ro.style.left = Math.max(4, left) + "px";
  ro.style.top = Math.max(4, top) + "px";
  // the real mouse cursor is hidden in density mode (replaced by this ring)
  // so there's never any doubt about which exact pixel is being sampled
  if (state.densityMode) {
    const marker = $("densityMarker");
    marker.style.left = sx + "px";
    marker.style.top = sy + "px";
    marker.classList.add("visible");
  }
});
stage.addEventListener("mouseleave", () => {
  $("pixelReadout").classList.remove("visible");
  $("densityMarker").classList.remove("visible");
});

/* ---- ruler ---- */
let rulerDragging = false, rulerP1Screen = null, rulerP1File = null;

$("btnRuler").addEventListener("click", () => {
  state.rulerMode = !state.rulerMode;
  $("btnRuler").classList.toggle("active", state.rulerMode);
  $("canvasStage").classList.toggle("ruler-active", state.rulerMode);
  $("rulerSvg").classList.toggle("active", state.rulerMode);
  if (!state.rulerMode) $("rulerSvg").innerHTML = "";
});

// undoes the baked-in rotation, mapping a canvas-local point (in the
// ROTATED canvas's own pixel space) back to the pre-rotation layout, whose
// aspect ratio matches the original file.
function unrotateLocal(clx, cly, canvasW, canvasH, rotation) {
  switch (rotation) {
    // the 90/270 cases were swapped - verified by placing a single marker
    // pixel near one corner of an asymmetric test canvas, rotating it with
    // rotateCanvas(), and confirming unrotateLocal recovers the original
    // position; the old 90 case was actually rotateCanvas(270)'s inverse
    // and vice versa, which only a non-center test point could catch (a
    // rotation's own center always maps to itself either way, which is all
    // earlier tests happened to check)
    case 90: return { x: cly, y: canvasW - clx };
    case 180: return { x: canvasW - clx, y: canvasH - cly };
    case 270: return { x: canvasH - cly, y: clx };
    default: return { x: clx, y: cly };
  }
}

// converts a mouse position into a pixel coordinate in the ORIGINAL file's
// resolution (undoing pan/zoom/mirror/rotation and the interactive-view
// downscale) so measurements stay correct regardless of view state.
function screenToFilePixels(clientX, clientY) {
  const stageRect = stage.getBoundingClientRect();
  const canvas = $("mainCanvas");
  const sx = clientX - stageRect.left, sy = clientY - stageRect.top;
  const { clx, cly } = screenToCanvasLocal(sx, sy);
  const { x: ux, y: uy } = unrotateLocal(clx, cly, canvas.width, canvas.height, state.rotation);
  const ref = state.plates[0];
  return {
    x: state.cropOrigin.x + ux * state.cropScale,
    y: state.cropOrigin.y + uy * state.cropScale,
    dpi: ref ? ref.dpi : null
  };
}

/* ---- persistent ruler bars (top/left, like Illustrator/Photoshop/Mangoprint) ----
   These are read-only position rulers, always on - separate from the
   click-drag Ruler *tool* above, which measures a distance on demand.
   Reuses screenToFilePixels (already correct under rotation/mirror/crop)
   rather than re-deriving the pan/zoom/rotation math a second time, by
   sampling it once per screen pixel along each bar - simple and safe,
   and cheap enough to redo on every pan/zoom (it only runs on view
   changes, not on every mouse move). */
const RULER_TOP_HEIGHT = 20; // must match .ruler-bar-top's CSS height
const RULER_LEFT_WIDTH = 28; // must match .ruler-bar-left's CSS width
function niceRulerStep(approxStep) {
  if (!(approxStep > 0)) return 1;
  const pow10 = Math.pow(10, Math.floor(Math.log10(approxStep)));
  const frac = approxStep / pow10;
  const niceFrac = frac < 1.5 ? 1 : frac < 3.5 ? 2 : frac < 7.5 ? 5 : 10;
  return niceFrac * pow10;
}
function drawRulerBars() {
  const topCnv = $("rulerTopCanvas"), leftCnv = $("rulerLeftCanvas");
  if (!topCnv || !leftCnv) return;
  const stageRect = stage.getBoundingClientRect();
  const w = Math.max(1, Math.round(stageRect.width)), h = Math.max(1, Math.round(stageRect.height));
  // set the CSS box size explicitly in px (not left to stretch/aspect-ratio
  // fitting) as well as the bitmap resolution - a canvas with an extreme
  // intrinsic aspect ratio (a 1000+ x 20 strip) can otherwise get fit to its
  // grid area using that ratio instead of filling it, leaving a gap
  if (topCnv.width !== w) topCnv.width = w;
  if (topCnv.height !== RULER_TOP_HEIGHT) topCnv.height = RULER_TOP_HEIGHT;
  topCnv.style.width = w + "px";
  if (leftCnv.height !== h) leftCnv.height = h;
  if (leftCnv.width !== RULER_LEFT_WIDTH) leftCnv.width = RULER_LEFT_WIDTH;
  leftCnv.style.height = h + "px";
  const tctx = topCnv.getContext("2d"), lctx = leftCnv.getContext("2d");
  tctx.clearRect(0, 0, topCnv.width, topCnv.height);
  lctx.clearRect(0, 0, leftCnv.width, leftCnv.height);
  if (!state.plates.length) return;

  const ref = state.plates[0];
  const dpi = (ref && ref.dpi) || 96;
  const toUnit = (filePx) => state.rulerUnit === "in" ? filePx / dpi : (filePx / dpi) * 25.4;

  tctx.font = lctx.font = "9px ui-monospace, 'SF Mono', Consolas, monospace";
  tctx.fillStyle = lctx.fillStyle = "#8a909b";
  tctx.strokeStyle = lctx.strokeStyle = "#4a515c";
  tctx.lineWidth = lctx.lineWidth = 1;

  // which screen axis maps to which file axis can swap under 90/270
  // rotation - drawRulerAxis figures that out itself per bar, so both calls
  // just need a point on the OTHER axis to hold fixed while scanning this one
  const midY = stageRect.top + stageRect.height / 2;
  const centerX = stageRect.left + stageRect.width / 2;
  drawRulerAxis(tctx, w, stageRect, midY, dpi, true);
  drawRulerAxis(lctx, h, stageRect, centerX, dpi, false);
}

function drawRulerAxis(ctx, lengthPx, stageRect, otherFixed, dpi, horizontal) {
  const toUnit = (filePx) => state.rulerUnit === "in" ? filePx / dpi : (filePx / dpi) * 25.4;
  const sampleAt = (px) => horizontal
    ? screenToFilePixels(stageRect.left + px, otherFixed)
    : screenToFilePixels(otherFixed, stageRect.top + px);

  const p0 = sampleAt(0), p1 = sampleAt(Math.max(2, lengthPx - 1));
  const dx = Math.abs(p1.x - p0.x), dy = Math.abs(p1.y - p0.y);
  const useX = dx >= dy; // which file axis this bar actually tracks (rotation can swap it)
  const val = (p) => toUnit(useX ? p.x : p.y);

  const v0 = val(p0), v1 = val(sampleAt(lengthPx - 1));
  const unitsPerPx = Math.abs(v1 - v0) / Math.max(1, lengthPx - 1);
  if (!(unitsPerPx > 0)) return;
  const step = niceRulerStep(unitsPerPx * 55); // aim for a major tick roughly every ~55 screen px
  if (!(step > 0)) return;

  const minV = Math.min(v0, v1), maxV = Math.max(v0, v1);
  const firstMark = Math.ceil(minV / step) * step;
  const thickness = horizontal ? RULER_TOP_HEIGHT : RULER_LEFT_WIDTH;
  for (let v = firstMark; v <= maxV; v += step) {
    // binary-search the screen px whose value crosses v (monotonic along the bar)
    let lo = 0, hi = lengthPx - 1;
    const atLo = val(sampleAt(lo)), atHi = val(sampleAt(hi));
    const rising = atHi >= atLo;
    for (let iter = 0; iter < 24 && hi - lo > 1; iter++) {
      const mid = (lo + hi) >> 1;
      const vm = val(sampleAt(mid));
      if ((vm >= v) === rising) hi = mid; else lo = mid;
    }
    const px = Math.round((lo + hi) / 2);
    const label = Math.abs(v) < 0.05 ? "0" : (Math.round(v * 10) / 10).toString();
    if (horizontal) {
      ctx.beginPath(); ctx.moveTo(px + 0.5, thickness); ctx.lineTo(px + 0.5, thickness - 9); ctx.stroke();
      ctx.fillText(label, px + 3, thickness - 10);
    } else {
      ctx.beginPath(); ctx.moveTo(thickness, px + 0.5); ctx.lineTo(thickness - 9, px + 0.5); ctx.stroke();
      ctx.save(); ctx.translate(thickness - 11, px + 3); ctx.rotate(-Math.PI / 2); ctx.fillText(label, 0, 0); ctx.restore();
    }
  }
}

/* ---- Photoshop-style scroll bars along the canvas edges - a steadier,
   click-and-drag-anywhere-on-the-track way to navigate a large job than a
   raw canvas drag, and familiar to anyone coming from Photoshop. Reuses
   screenToFilePixels (already correct under rotation/mirror/crop) to work
   out how a drag along the track should move pan, instead of re-deriving
   separate rotation-aware formulas that could get the same kind of sign/
   axis mistake unrotateLocal once had. ---- */

// Empirically measures how a change in panX/panY affects the file-pixel
// position at a fixed screen point (the Jacobian of screenToFilePixels
// w.r.t. pan), then solves for the pan delta that produces a desired
// file-space delta - correct under any rotation/mirror without needing a
// separate formula for each case, since it's derived from the exact same
// (already-tested) transform used everywhere else.
function solvePanDeltaForFileDelta(wantedFileDX, wantedFileDY) {
  const stageRect = stage.getBoundingClientRect();
  const sx = stageRect.left + stageRect.width / 2, sy = stageRect.top + stageRect.height / 2;
  const fp0 = screenToFilePixels(sx, sy);
  // moving panX by +1 is equivalent to sampling 1 screen-px earlier in x
  // (see screenToCanvasLocal: clx depends on (sx - panX)), likewise for panY
  const fpPanX = screenToFilePixels(sx - 1, sy);
  const fpPanY = screenToFilePixels(sx, sy - 1);
  const dXdPanX = fpPanX.x - fp0.x, dYdPanX = fpPanX.y - fp0.y;
  const dXdPanY = fpPanY.x - fp0.x, dYdPanY = fpPanY.y - fp0.y;
  const det = dXdPanX * dYdPanY - dXdPanY * dYdPanX;
  if (!(Math.abs(det) > 1e-9)) return { dPanX: 0, dPanY: 0 };
  return {
    dPanX: (dYdPanY * wantedFileDX - dXdPanY * wantedFileDY) / det,
    dPanY: (-dYdPanX * wantedFileDX + dXdPanX * wantedFileDY) / det
  };
}

// Which native file axis the screen's horizontal (or vertical) direction
// currently tracks, and where the view currently sits along it - same probe
// technique drawRulerAxis already uses, since rotation can swap this (a
// 90/270-rotated job's native Y axis runs left-right on screen, not its
// native X axis), and either rotation direction or mirroring can also flip
// which way is "increasing". Deriving this by hand per rotation/mirror case
// is exactly what caused the earlier swapped-90/270 bug, so it's measured
// here the same way instead of assumed.
function screenAxisInfo(stageRect, horizontal) {
  const ref = state.plates[0];
  const a = horizontal
    ? screenToFilePixels(stageRect.left, stageRect.top + stageRect.height / 2)
    : screenToFilePixels(stageRect.left + stageRect.width / 2, stageRect.top);
  const b = horizontal
    ? screenToFilePixels(stageRect.left + stageRect.width, stageRect.top + stageRect.height / 2)
    : screenToFilePixels(stageRect.left + stageRect.width / 2, stageRect.top + stageRect.height);
  const useX = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
  const av = useX ? a.x : a.y, bv = useX ? b.x : b.y;
  return {
    useX, docExtent: useX ? ref.width : ref.height,
    viewMin: Math.min(av, bv), viewMax: Math.max(av, bv),
    increasingTowardB: bv >= av // does screen-right/-down move to HIGHER native coordinates?
  };
}

function updateScrollbars() {
  const trackH = $("scrollbarTrackH"), trackV = $("scrollbarTrackV");
  const thumbH = $("scrollbarThumbH"), thumbV = $("scrollbarThumbV");
  if (!state.plates.length) { trackH.classList.add("hidden"); trackV.classList.add("hidden"); return; }
  const stageRect = stage.getBoundingClientRect();

  const h = screenAxisInfo(stageRect, true);
  const viewExtentH = h.viewMax - h.viewMin;
  const trackWpx = trackH.getBoundingClientRect().width;
  const visFracX = clamp(viewExtentH / h.docExtent, 0, 1);
  const fitsX = visFracX >= 0.999;
  trackH.classList.toggle("hidden", fitsX);
  if (!fitsX && trackWpx > 0) {
    const thumbWpx = Math.max(20, visFracX * trackWpx);
    const scrollableFile = Math.max(1, h.docExtent - viewExtentH);
    const posFracX = clamp(h.viewMin / scrollableFile, 0, 1);
    thumbH.style.width = thumbWpx + "px";
    thumbH.style.left = (posFracX * (trackWpx - thumbWpx)) + "px";
  }

  const v = screenAxisInfo(stageRect, false);
  const viewExtentV = v.viewMax - v.viewMin;
  const trackHpx = trackV.getBoundingClientRect().height;
  const visFracY = clamp(viewExtentV / v.docExtent, 0, 1);
  const fitsY = visFracY >= 0.999;
  trackV.classList.toggle("hidden", fitsY);
  if (!fitsY && trackHpx > 0) {
    const thumbHpx = Math.max(20, visFracY * trackHpx);
    const scrollableFile = Math.max(1, v.docExtent - viewExtentV);
    const posFracY = clamp(v.viewMin / scrollableFile, 0, 1);
    thumbV.style.height = thumbHpx + "px";
    thumbV.style.top = (posFracY * (trackHpx - thumbHpx)) + "px";
  }
}

// dragging the thumb pans by the exact distance it moved along the track;
// clicking the bare track (not the thumb) jumps toward that point, same
// convention as a native scrollbar. Both route the desired on-screen
// movement through solvePanDeltaForFileDelta, aimed at whichever file axis
// (and direction) screenAxisInfo says is actually screen-horizontal/
// -vertical right now, rather than assuming it's always X for the bottom
// bar and Y for the side one.
let scrollbarHDragging = false, scrollbarVDragging = false, scrollbarLastPos = 0;
function scrollbarPanAlong(axisInfo, wantedDelta) {
  const signed = axisInfo.increasingTowardB ? wantedDelta : -wantedDelta;
  const { dPanX, dPanY } = axisInfo.useX
    ? solvePanDeltaForFileDelta(signed, 0)
    : solvePanDeltaForFileDelta(0, signed);
  state.panX += dPanX; state.panY += dPanY;
  applyTransform();
  scheduleCropEvaluation();
}
$("scrollbarThumbH").addEventListener("mousedown", (e) => {
  e.preventDefault(); e.stopPropagation();
  scrollbarHDragging = true; scrollbarLastPos = e.clientX;
  $("scrollbarThumbH").classList.add("active");
});
$("scrollbarThumbV").addEventListener("mousedown", (e) => {
  e.preventDefault(); e.stopPropagation();
  scrollbarVDragging = true; scrollbarLastPos = e.clientY;
  $("scrollbarThumbV").classList.add("active");
});
$("scrollbarTrackH").addEventListener("mousedown", (e) => {
  if (e.target !== e.currentTarget || !state.plates.length) return; // the thumb's own handler covers itself
  e.preventDefault();
  const stageRect = stage.getBoundingClientRect();
  const h = screenAxisInfo(stageRect, true);
  const trackRect = e.currentTarget.getBoundingClientRect();
  const clickFrac = (e.clientX - trackRect.left) / trackRect.width;
  const clickFileX = clickFrac * h.docExtent;
  const curCenter = (h.viewMin + h.viewMax) / 2;
  scrollbarPanAlong(h, clickFileX - curCenter);
});
$("scrollbarTrackV").addEventListener("mousedown", (e) => {
  if (e.target !== e.currentTarget || !state.plates.length) return;
  e.preventDefault();
  const stageRect = stage.getBoundingClientRect();
  const v = screenAxisInfo(stageRect, false);
  const trackRect = e.currentTarget.getBoundingClientRect();
  const clickFrac = (e.clientY - trackRect.top) / trackRect.height;
  const clickFileY = clickFrac * v.docExtent;
  const curCenter = (v.viewMin + v.viewMax) / 2;
  scrollbarPanAlong(v, clickFileY - curCenter);
});
window.addEventListener("mousemove", (e) => {
  if (!scrollbarHDragging && !scrollbarVDragging) return;
  if (!state.plates.length) return;
  const stageRect = stage.getBoundingClientRect();
  if (scrollbarHDragging) {
    const h = screenAxisInfo(stageRect, true);
    const trackWpx = $("scrollbarTrackH").getBoundingClientRect().width;
    const deltaTrackPx = e.clientX - scrollbarLastPos;
    scrollbarLastPos = e.clientX;
    scrollbarPanAlong(h, deltaTrackPx * (h.docExtent / trackWpx));
  } else {
    const v = screenAxisInfo(stageRect, false);
    const trackHpx = $("scrollbarTrackV").getBoundingClientRect().height;
    const deltaTrackPx = e.clientY - scrollbarLastPos;
    scrollbarLastPos = e.clientY;
    scrollbarPanAlong(v, deltaTrackPx * (v.docExtent / trackHpx));
  }
});
window.addEventListener("mouseup", () => {
  if (!scrollbarHDragging && !scrollbarVDragging) return;
  scrollbarHDragging = false; scrollbarVDragging = false;
  $("scrollbarThumbH").classList.remove("active");
  $("scrollbarThumbV").classList.remove("active");
  scheduleCropEvaluation(); // catch up on anything skipped while dragging
});

$("rulerUnitBtn").addEventListener("click", () => {
  state.rulerUnit = state.rulerUnit === "mm" ? "in" : "mm";
  $("rulerUnitBtn").textContent = state.rulerUnit;
  drawRulerBars();
});

function rulerMouseDown(e) {
  const stageRect = stage.getBoundingClientRect();
  rulerDragging = true;
  rulerP1Screen = { sx: e.clientX - stageRect.left, sy: e.clientY - stageRect.top };
  rulerP1File = screenToFilePixels(e.clientX, e.clientY);
}

function rulerMouseMove(e) {
  const stageRect = stage.getBoundingClientRect();
  const p2Screen = { sx: e.clientX - stageRect.left, sy: e.clientY - stageRect.top };
  const p2File = screenToFilePixels(e.clientX, e.clientY);
  const dx = p2File.x - rulerP1File.x, dy = p2File.y - rulerP1File.y;
  const pxDist = Math.sqrt(dx * dx + dy * dy);
  let label = Math.round(pxDist) + " px";
  if (rulerP1File.dpi) {
    const inches = pxDist / rulerP1File.dpi;
    label += ` · ${inches.toFixed(3)}in · ${(inches * 25.4).toFixed(1)}mm`;
  }
  const midX = (rulerP1Screen.sx + p2Screen.sx) / 2, midY = (rulerP1Screen.sy + p2Screen.sy) / 2 - 10;
  $("rulerSvg").innerHTML = `
    <line x1="${rulerP1Screen.sx}" y1="${rulerP1Screen.sy}" x2="${p2Screen.sx}" y2="${p2Screen.sy}"></line>
    <circle cx="${rulerP1Screen.sx}" cy="${rulerP1Screen.sy}" r="4"></circle>
    <circle cx="${p2Screen.sx}" cy="${p2Screen.sy}" r="4"></circle>
    <text x="${midX}" y="${midY}" text-anchor="middle">${label}</text>
  `;
}

// Both saves land in <job folder>/QC Reports/<operator name>/ (see main.js)
// - without a name, that falls back to a generic "unassigned" folder, which
// defeats the point of a per-operator paper trail. Require it up front
// instead of silently filing things away where nobody will think to look.
function requireOperatorName() {
  if (state.operatorName && state.operatorName.trim()) return true;
  showToast("Enter your name in \"Checked by\" first, so this files under your own folder");
  $("operatorName").focus();
  return false;
}

/* ---- export snapshot ---- */
$("btnExportPng").addEventListener("click", async () => {
  if (!requireOperatorName()) return;
  const note = (await customPrompt("Any comment or question for prepress about this snapshot? (optional)")) || "";
  buildViewportComposite().toBlob(async (blob) => {
    const data = new Uint8Array(await blob.arrayBuffer());
    const savedPath = await window.desktop.saveReportFile({
      jobFolderPath: state.jobFolderPath,
      operatorName: state.operatorName,
      filename: `${state.jobName}_composite-check.png`,
      data,
      isText: false
    });
    if (note.trim()) {
      await window.desktop.saveReportFile({
        jobFolderPath: state.jobFolderPath,
        operatorName: state.operatorName,
        filename: `${state.jobName}_composite-check-note.txt`,
        data: note,
        isText: true
      });
    }
    if (lastViewportCompositeDebug) {
      await window.desktop.saveReportFile({
        jobFolderPath: state.jobFolderPath,
        operatorName: state.operatorName,
        filename: `.${state.jobName}_composite-check-debug.json`,
        data: JSON.stringify(lastViewportCompositeDebug, null, 2),
        isText: true
      });
    }
    showToast("Snapshot saved to " + savedPath, savedPath);
  });
});

/* ============================================================
   QC report (operator name + veg logo check + plate list + snapshot)
   ============================================================ */
function checklistStorageKey() { return "tiffcheck_checklist_" + state.jobName; }

function loadChecklistState() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(checklistStorageKey())); } catch (e) { /* ignore corrupt data */ }
  state.operatorName = (saved && saved.operator) || "";
  state.vegLogoChecked = !!(saved && saved.vegLogoChecked);
  $("operatorName").value = state.operatorName;
  $("vegLogoCheck").checked = state.vegLogoChecked;
}

function saveChecklistState() {
  try {
    localStorage.setItem(checklistStorageKey(), JSON.stringify({
      operator: state.operatorName, vegLogoChecked: state.vegLogoChecked
    }));
  } catch (e) { /* localStorage unavailable (private browsing, quota) - still works, just won't persist */ }
}

$("vegLogoCheck").addEventListener("change", (e) => { state.vegLogoChecked = e.target.checked; saveChecklistState(); });
$("operatorName").addEventListener("input", (e) => { state.operatorName = e.target.value; saveChecklistState(); });

/* ============================================================
   QC Approval Hub - submit a snapshot for prepress approve/deny
   ============================================================ */
const HUB_ADDRESS_KEY = "tiffcheck_hubAddress"; // one global setting, not per-job
function loadHubAddress() {
  try { $("hubAddress").value = localStorage.getItem(HUB_ADDRESS_KEY) || ""; } catch (e) { /* ignore */ }
}
$("hubAddress").addEventListener("input", (e) => {
  try { localStorage.setItem(HUB_ADDRESS_KEY, e.target.value.trim()); } catch (e2) { /* ignore */ }
});

// kept from the most recent retry attempt so the "waiting to send" message
// can say WHY instead of just that it's stuck - a silent retry with no
// visible reason was impossible to tell apart from a real bug
let lastFlushError = null;
async function refreshHubQueueStatus() {
  const n = await window.desktop.pendingApprovalCount();
  const el = $("hubQueueStatus");
  el.textContent = n > 0 ? `${n} submission${n === 1 ? "" : "s"} waiting to send${lastFlushError ? ` (${lastFlushError})` : " (hub was unreachable)"}` : "";
  el.classList.toggle("warn", n > 0);
}
async function flushPendingApprovalsNow() {
  const hubAddress = $("hubAddress").value.trim();
  if (!hubAddress) return;
  const { flushed, lastError } = await window.desktop.flushPendingApprovals({ hubAddress });
  lastFlushError = lastError || null;
  if (flushed > 0) showToast(`Sent ${flushed} queued submission${flushed === 1 ? "" : "s"} to the approval hub now that it's reachable`);
  refreshHubQueueStatus();
}
loadHubAddress();
refreshHubQueueStatus();
setInterval(flushPendingApprovalsNow, 60000);

$("btnSubmitApproval").addEventListener("click", async () => {
  if (!requireOperatorName()) return;
  const hubAddress = $("hubAddress").value.trim();
  if (!hubAddress) { showToast("Enter the approval hub's address first (e.g. 192.168.1.50:4848)"); $("hubAddress").focus(); return; }
  const notes = (await customPrompt("Anything prepress should know about this job? (optional)")) || "";
  buildViewportComposite().toBlob(async (blob) => {
    const imageData = new Uint8Array(await blob.arrayBuffer());
    const result = await window.desktop.submitForApproval({
      hubAddress, jobName: state.jobName, operatorName: state.operatorName, notes, imageData
    });
    if (result.queued) {
      showToast("Hub not reachable right now - queued, will send automatically once it's back" + (result.queueError ? ` (${result.queueError})` : ""));
    } else {
      showToast(`Submitted "${state.jobName}" for approval`);
    }
    if (lastViewportCompositeDebug) {
      window.desktop.saveReportFile({
        jobFolderPath: state.jobFolderPath,
        operatorName: state.operatorName,
        filename: `.${state.jobName}_composite-check-debug.json`,
        data: JSON.stringify(lastViewportCompositeDebug, null, 2),
        isText: true
      });
    }
    refreshHubQueueStatus();
  });
});

function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

// Electron's renderer doesn't support window.prompt() (it logs "is and
// will not be supported" and just returns without showing anything) - this
// is a plain in-page replacement, same call shape (returns the typed text,
// or null if cancelled) so every former prompt() call site can just await it.
function customPrompt(message, defaultValue = "") {
  return new Promise((resolve) => {
    const overlay = $("customPromptOverlay"), input = $("customPromptInput");
    const okBtn = $("customPromptOk"), cancelBtn = $("customPromptCancel");
    $("customPromptMessage").textContent = message;
    input.value = defaultValue;
    overlay.classList.remove("hidden");
    input.focus(); input.select();
    function cleanup(result) {
      overlay.classList.add("hidden");
      okBtn.removeEventListener("click", onOk);
      cancelBtn.removeEventListener("click", onCancel);
      input.removeEventListener("keydown", onKey);
      resolve(result);
    }
    function onOk() { cleanup(input.value); }
    function onCancel() { cleanup(null); }
    function onKey(e) { if (e.key === "Enter") onOk(); else if (e.key === "Escape") onCancel(); }
    okBtn.addEventListener("click", onOk);
    cancelBtn.addEventListener("click", onCancel);
    input.addEventListener("keydown", onKey);
  });
}

function buildReportHtml() {
  const now = new Date();
  const snapshotDataUrl = $("mainCanvas").toDataURL("image/png");
  const plateRows = state.order.map(id => {
    const p = plateById(id);
    return `<tr><td><span style="display:inline-block;width:14px;height:14px;border-radius:3px;background:${cmykHex(p.color)};border:1px solid #333;vertical-align:middle;"></span></td><td>${escapeHtml(p.name)}</td><td>${p.visible ? "on" : "off"}</td></tr>`;
  }).join("");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>QC Report — ${escapeHtml(state.jobName)}</title>
  <style>
    body{font:14px/1.4 -apple-system,Arial,sans-serif;max-width:820px;margin:24px auto;color:#222;}
    h1{font-size:20px;margin-bottom:0;} .meta{color:#666;margin-top:4px;margin-bottom:20px;}
    table{border-collapse:collapse;width:100%;margin-bottom:24px;} td,th{padding:6px 8px;border-bottom:1px solid #ddd;text-align:left;font-size:13px;}
    img{max-width:100%;border:1px solid #ccc;}
    .summary{display:inline-block;background:#eef5ee;border:1px solid #bcd9bc;border-radius:6px;padding:6px 12px;font-weight:600;}
  </style></head><body>
  <h1>QC Report — ${escapeHtml(state.jobName)}</h1>
  <div class="meta">Checked by <strong>${escapeHtml(state.operatorName || "—")}</strong> on ${now.toLocaleString()}${state.mirrored ? " · view: Reverse (mirrored)" : " · view: Surface (normal)"}${state.rotation ? " · rotated " + state.rotation + "°" : ""}</div>
  <div class="summary">${state.vegLogoChecked ? "✅" : "⬜"} Veg/Non-veg logo correct &amp; registered</div>
  <h3>Plates (top of table = top of stack)</h3>
  <table>${plateRows}</table>
  <h3>Composite snapshot</h3>
  <img src="${snapshotDataUrl}">
  </body></html>`;
}

$("btnSaveReport").addEventListener("click", async () => {
  if (!requireOperatorName()) return;
  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 16);
  const savedPath = await window.desktop.saveReportFile({
    jobFolderPath: state.jobFolderPath,
    operatorName: state.operatorName,
    filename: `${state.jobName}_${stamp}_QC-Report.html`,
    data: buildReportHtml(),
    isText: true
  });
  showToast("QC report saved to " + savedPath, savedPath);
});

/* ============================================================
   Compare with JPEG (blink / slider blend)
   ============================================================ */
$("btnCompareJpeg").addEventListener("click", async () => {
  let jpegFile = state.jpegFiles[0];
  if (state.jpegFiles.length > 1) {
    const names = state.jpegFiles.map((f, i) => `${i + 1}: ${f.name}`).join("\n");
    const pick = await customPrompt("Multiple JPEGs found in the folder. Enter the number to use:\n" + names, "1");
    const idx = (parseInt(pick, 10) || 1) - 1;
    jpegFile = state.jpegFiles[idx] || state.jpegFiles[0];
  }
  if (!jpegFile) {
    // manual fallback picker - read via the File object's own bytes rather than
    // relying on a disk path, since Electron doesn't reliably expose one here
    const inp = document.createElement("input");
    inp.type = "file"; inp.accept = "image/jpeg";
    inp.onchange = async () => {
      if (!inp.files[0]) return;
      openCompareWithBytes(new Uint8Array(await inp.files[0].arrayBuffer()));
    };
    inp.click();
    return;
  }
  openCompareWithBytes(await window.desktop.readFile(jpegFile.path));
});

// Reads dpi from a JPEG's JFIF or Exif header, if present. Returns {x,y} or
// null. Best-effort: many web-exported JPEGs carry no real resolution info
// at all, which is exactly why the Proof DPI field stays editable.
function parseJpegDpi(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (start, len) => {
    let s = "";
    for (let i = 0; i < len && start + i < bytes.length; i++) s += String.fromCharCode(bytes[start + i]);
    return s;
  };
  if (bytes.length < 4 || dv.getUint16(0) !== 0xffd8) return null;
  let offset = 2, jfif = null, exif = null;
  while (offset + 4 <= bytes.length) {
    if (dv.getUint8(offset) !== 0xff) break;
    let marker = dv.getUint8(offset + 1);
    while (marker === 0xff && offset + 2 < bytes.length) { offset++; marker = dv.getUint8(offset + 1); }
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    if (marker === 0xda || offset + 4 > bytes.length) break; // start of scan data - no more header segments
    const segLen = dv.getUint16(offset + 2);
    if (marker === 0xe0 && segLen >= 14 && ascii(offset + 4, 5) === "JFIF\0") {
      const base = offset + 4;
      const units = dv.getUint8(base + 7);
      const xd = dv.getUint16(base + 8), yd = dv.getUint16(base + 10);
      if (xd > 0 && yd > 0) jfif = units === 2 ? { x: xd * 2.54, y: yd * 2.54 } : { x: xd, y: yd };
    } else if (marker === 0xe1 && ascii(offset + 4, 6) === "Exif\0\0") {
      exif = parseExifResolution(dv, offset + 4 + 6);
    }
    offset += 2 + segLen;
  }
  const result = exif || jfif;
  // some tools (older Pillow among them) write a meaningless 1x1 "dpi"
  // placeholder rather than omitting density entirely - never a real value
  return (result && result.x >= 10 && result.y >= 10) ? result : null;
}

function parseExifResolution(dv, tiffStart) {
  try {
    const little = dv.getUint8(tiffStart) === 0x49; // 'I' => "II" little-endian
    const g16 = (o) => dv.getUint16(tiffStart + o, little);
    const g32 = (o) => dv.getUint32(tiffStart + o, little);
    if (g16(2) !== 0x002a) return null;
    const ifd = g32(4);
    const count = g16(ifd);
    let x = null, y = null, unit = 2;
    for (let i = 0; i < count; i++) {
      const e = ifd + 2 + i * 12;
      const tag = g16(e);
      if (tag === 0x011a || tag === 0x011b) {
        const voff = g32(e + 8);
        const num = g32(voff), den = g32(voff + 4);
        const val = den ? num / den : 0;
        if (tag === 0x011a) x = val; else y = val;
      } else if (tag === 0x0128) {
        unit = g16(e + 8);
      }
    }
    if (!x || !y) return null;
    if (unit === 3) { x *= 2.54; y *= 2.54; } // cm -> inch
    return { x, y };
  } catch (e) { return null; } // malformed/truncated Exif - fall back to JFIF or manual entry
}

// A proof JPEG and the job's TIFFs are almost never the same dpi (a common
// case: proofs exported at 300dpi, engraving TIFFs at 508dpi) - drawing both
// at face-value pixel size would make the proof the wrong physical size no
// matter how it's dragged. Read the JPEG's own resolution where possible
// (JFIF/Exif) to pre-scale it correctly; it's also an editable field so the
// operator can correct/enter it when a proof has no embedded dpi.
function openCompareWithBytes(bytes) {
  const jobDpi = state.plates[0] && state.plates[0].dpi;
  $("jobDpiHint").textContent = jobDpi ? `Job: ~${Math.round(jobDpi)} dpi` : "";
  const parsedDpi = parseJpegDpi(bytes);
  // 300dpi is far and away the most common proof export resolution - a far
  // better default starting guess than leaving the field blank (which would
  // mean "assume same dpi as the job", rarely true) when nothing is embedded
  $("proofDpi").value = parsedDpi ? Math.round(parsedDpi.x) : 300;

  const img = new Image();
  img.onload = () => {
    state.compare.jpegImg = img;
    state.compare.jpegOffsetX = 0;
    state.compare.jpegOffsetY = 0;
    state.compare.viewScale = null; // re-fit the view itself to the window on a fresh open
    state.compare.mode = "slider";
    state.compare.pitch = null;     // repeat pitch of the sheet, filled in by Auto Align
    $("compareOverlay").classList.remove("hidden");
    $("compareSlider").value = 0;
    rebuildCompareBase(); // the sheet is rasterised ONCE here, never per drag frame
    drawProofLayer();
    recomputeProofScale();
  };
  img.src = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
}

function drawMainMirrorAware(ctx, w, h, sourceCanvas) {
  if (state.mirrored) {
    ctx.save();
    ctx.translate(w, 0); ctx.scale(-1, 1);
    ctx.drawImage(sourceCanvas, 0, 0, w, h);
    ctx.restore();
  } else {
    ctx.drawImage(sourceCanvas, 0, 0, w, h);
  }
}

/* ============================================================
   Compare: two stacked layers
   ------------------------------------------------------------
   The composite and the proof are separate canvases rather than being
   re-blended into one. The old single-canvas version called drawCompare()
   on every mousemove, and each call resized (i.e. reallocated and cleared)
   a sheet-sized canvas, redrew the whole step-and-repeat composite, and -
   in deep-zoom crop mode - re-composited every plate from scratch just to
   move the proof a few pixels. Moving the proof is now a CSS transform on
   its own canvas: no pixels are touched at all.
   ============================================================ */

// Rasterises the composite into the base layer. Only called when the thing
// underneath actually changes (compare opened, mirror toggled) - not on drag.
function rebuildCompareBase() {
  // the comparison is always against the whole job, never just whatever
  // sub-region deep-zoom crop mode happens to have on screen right now
  let main, preRotW;
  if (state.cropMode) {
    const built = buildWholeFileComposite();
    main = built.canvas; preRotW = built.preRotW;
  } else {
    main = $("mainCanvas");
    preRotW = (state.rotation === 90 || state.rotation === 270) ? main.height : main.width;
  }
  // real file pixels per base-layer pixel. A big sheet is capped to
  // CANVAS_SAFE_DIM when composited, so base pixels are NOT file pixels, and
  // every mm/inch readout in this overlay has to go through this factor.
  const ref = state.plates[0];
  state.compare.baseScale = (ref && preRotW) ? ref.width / preRotW : 1;

  const base = $("compareBase");
  if (base.width !== main.width || base.height !== main.height) {
    base.width = main.width; base.height = main.height;
  }
  const ctx = base.getContext("2d");
  ctx.clearRect(0, 0, base.width, base.height);
  drawMainMirrorAware(ctx, base.width, base.height, main);

  const white = $("compareWhite");
  white.style.width = base.width + "px";
  white.style.height = base.height + "px";
  applyCompareViewTransform();
}

// The proof is rasterised once at its own native pixel size; where it sits
// and how big it is are pure CSS transform (see updateProofTransform).
function drawProofLayer() {
  const img = state.compare.jpegImg;
  const c = $("compareProof");
  if (!img) { c.width = 0; c.height = 0; return; }
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  c.getContext("2d").drawImage(img, 0, 0);
}

// The hot path during a drag - one style write, no raster work.
function updateProofTransform() {
  $("compareProof").style.transform =
    `translate(${state.compare.jpegOffsetX}px, ${state.compare.jpegOffsetY}px) scale(${state.compare.jpegScale})`;
}

// Which layers are visible and how the proof combines with the composite.
// "diff" subtracts one from the other: a misaligned proof shows bright ghost
// edges that collapse to near-black the moment it lands, so alignment stops
// being a judgement call. Amplify multiplies what's left, which is what makes
// small misregistration and faint color shifts visible at all.
function updateCompareMode() {
  const m = state.compare.mode;
  const hasProof = !!state.compare.jpegImg;
  const showProofOnly = (m === "blink" && state.compare.blinkShowJpeg && hasProof);
  $("compareBase").classList.toggle("hidden", showProofOnly);
  $("compareWhite").classList.toggle("hidden", !showProofOnly);

  const proof = $("compareProof");
  proof.classList.toggle("hidden", !hasProof || (m === "blink" && !state.compare.blinkShowJpeg));
  proof.classList.toggle("diff", m === "diff");
  proof.style.opacity = (m === "slider") ? ((+$("compareSlider").value) / 100) : 1;

  const amp = (m === "diff") ? +$("diffAmp").value : 1;
  $("compareLayers").style.filter = amp > 1 ? `brightness(${amp})` : "";
  $("diffAmpLabel").textContent = amp + "×";
  $("diffAmpWrap").classList.toggle("hidden", m !== "diff");
  $("blendSliderWrap").classList.toggle("hidden", m === "diff");
  $("btnDiffMode").classList.toggle("active", m === "diff");
}

// Kept under the old name so every existing caller (slider, blink, wheel,
// drag, width field, mirror) still works - it is just cheap now.
function drawCompare() {
  updateCompareMode();
  updateProofTransform();
  updateProofResizeHandle();
}

// Zoom/pan of the compare *view* itself - separate from jpegScale/jpegOffset
// above, which move/resize the proof image within the comparison. Same
// translate+scale-from-origin pattern as the main viewer's applyTransform(),
// so detail can be inspected here the same way, without affecting Position
// Proof at all.
const COMPARE_MAX_SCALE = 40;
function applyCompareViewTransform() {
  const base = $("compareBase");
  const stageEl = $("compareStage");
  if (!base.width || !stageEl.clientWidth) return;
  if (state.compare.viewScale == null) {
    const fitScale = Math.min(stageEl.clientWidth / base.width, stageEl.clientHeight / base.height, 1) * 0.96;
    state.compare.viewScale = fitScale > 0 ? fitScale : 1;
    state.compare.viewPanX = (stageEl.clientWidth - base.width * state.compare.viewScale) / 2;
    state.compare.viewPanY = (stageEl.clientHeight - base.height * state.compare.viewScale) / 2;
  }
  $("compareLayers").style.transform =
    `translate(${state.compare.viewPanX}px, ${state.compare.viewPanY}px) scale(${state.compare.viewScale})`;
  $("compareZoomLabel").textContent = Math.round(state.compare.viewScale * 100) + "%";
  updateProofResizeHandle();
}
$("compareZoomIn").addEventListener("click", () => { state.compare.viewScale = clamp((state.compare.viewScale || 1) * 1.25, 0.02, COMPARE_MAX_SCALE); applyCompareViewTransform(); });
$("compareZoomOut").addEventListener("click", () => { state.compare.viewScale = clamp((state.compare.viewScale || 1) / 1.25, 0.02, COMPARE_MAX_SCALE); applyCompareViewTransform(); });
$("compareZoomFit").addEventListener("click", () => { state.compare.viewScale = null; applyCompareViewTransform(); });
window.addEventListener("resize", () => { if (!$("compareOverlay").classList.contains("hidden") && state.compare.viewScale == null) applyCompareViewTransform(); });

// screen coords (clientX/clientY) -> base-layer pixel coords. Everything the
// mouse does to the proof goes through this, so there is exactly one place
// that knows how the view transform is composed.
function screenToBase(clientX, clientY) {
  const r = $("compareStage").getBoundingClientRect();
  const k = state.compare.viewScale || 1;
  return {
    x: (clientX - r.left - state.compare.viewPanX) / k,
    y: (clientY - r.top - state.compare.viewPanY) / k
  };
}

// A visible, draggable handle at the proof's bottom-right corner - an
// explicit, unambiguous way to resize it by mouse (the top-left corner
// stays put), alongside Ctrl+scroll and the DPI/Width fields.
function updateProofResizeHandle() {
  const handle = $("proofResizeHandle");
  const img = state.compare.jpegImg;
  if (!state.compare.positioning || !img) { handle.classList.add("hidden"); return; }
  const k = state.compare.viewScale || 1;
  const cornerX = state.compare.jpegOffsetX + img.naturalWidth * state.compare.jpegScale;
  const cornerY = state.compare.jpegOffsetY + img.naturalHeight * state.compare.jpegScale;
  handle.classList.remove("hidden");
  handle.style.left = (state.compare.viewPanX + cornerX * k) + "px";
  handle.style.top = (state.compare.viewPanY + cornerY * k) + "px";
}

let proofResizing = false;
$("proofResizeHandle").addEventListener("mousedown", (e) => {
  e.preventDefault(); // same stray-text-selection issue as the main canvas drag
  e.stopPropagation(); // don't also start a whole-proof move drag
  proofResizing = true;
});
window.addEventListener("mousemove", (e) => {
  if (!proofResizing) return;
  const img = state.compare.jpegImg;
  if (!img) return;
  // new size = distance from the (fixed) top-left anchor to the cursor,
  // in the proof's own native pixels, keeping its aspect ratio
  const b = screenToBase(e.clientX, e.clientY);
  const wScale = (b.x - state.compare.jpegOffsetX) / img.naturalWidth;
  const hScale = (b.y - state.compare.jpegOffsetY) / img.naturalHeight;
  const newScale = (wScale + hScale) / 2; // average the two axes so a slightly diagonal drag still scales uniformly
  if (newScale > 0.02) {
    state.compare.jpegScale = clamp(newScale, 0.02, 40);
    drawCompare();
    syncProofWidthField();
  }
});
window.addEventListener("mouseup", () => { proofResizing = false; });

$("compareSlider").addEventListener("input", () => { state.compare.mode = "slider"; drawCompare(); });
$("diffAmp").addEventListener("input", () => { updateCompareMode(); });

$("compareStage").addEventListener("click", () => {
  if (state.compare.positioning) return; // a plain click while positioning is just the end of a drag
  if (compareViewMoved) { compareViewMoved = false; return; } // just finished panning the view, not a real click
  if (state.compare.mode === "diff") return; // don't knock the operator out of difference view with a stray click
  state.compare.mode = "blink";
  state.compare.blinkShowJpeg = !state.compare.blinkShowJpeg;
  drawCompare();
});

// Drag-to-pan the compare view itself (not the proof) when not in Position
// Proof mode - a separate listener from the proof-drag one below, which
// only acts while positioning is on, so the two never fight over the same
// mousedown. A small movement threshold keeps a plain click (blink toggle)
// working even though both start the same way.
let compareViewDragging = false, compareViewMoved = false, compareViewLastX = 0, compareViewLastY = 0;
$("compareStage").addEventListener("mousedown", (e) => {
  if (state.compare.positioning) return; // the proof-drag listener below handles this case
  e.preventDefault(); // same stray-text-selection issue as the main canvas drag
  compareViewDragging = true;
  compareViewMoved = false;
  compareViewLastX = e.clientX; compareViewLastY = e.clientY;
  $("compareStage").classList.add("panning");
});
window.addEventListener("mousemove", (e) => {
  if (!compareViewDragging) return;
  const dx = e.clientX - compareViewLastX, dy = e.clientY - compareViewLastY;
  if (Math.abs(dx) > 2 || Math.abs(dy) > 2) compareViewMoved = true;
  if (!compareViewMoved) return;
  state.compare.viewPanX += dx;
  state.compare.viewPanY += dy;
  compareViewLastX = e.clientX; compareViewLastY = e.clientY;
  applyCompareViewTransform();
});
window.addEventListener("mouseup", () => { compareViewDragging = false; $("compareStage").classList.remove("panning"); });

window.addEventListener("keydown", (e) => {
  if ($("compareOverlay").classList.contains("hidden")) return;
  if (e.code === "Space") {
    e.preventDefault();
    state.compare.mode = "blink";
    state.compare.blinkShowJpeg = !state.compare.blinkShowJpeg;
    drawCompare();
    return;
  }
  // Arrow keys: the whole point is sub-screen-pixel precision. One press is
  // one *base* pixel however far the view is zoomed out, which is the nudge
  // that used to mean retyping the Width field by 0.01mm at a time.
  const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!dir) return;
  const tag = document.activeElement && document.activeElement.tagName;
  if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return; // the dpi/width fields keep their own arrow behaviour
  e.preventDefault();
  const step = e.shiftKey ? 10 : 1;
  if (state.compare.positioning && state.compare.jpegImg) {
    state.compare.jpegOffsetX += dir[0] * step;
    state.compare.jpegOffsetY += dir[1] * step;
    drawCompare();
  } else {
    // not positioning - the same keys pan the view instead
    state.compare.viewPanX -= dir[0] * step * 8;
    state.compare.viewPanY -= dir[1] * step * 8;
    applyCompareViewTransform();
  }
});

let autoBlinkTimer = null;
function stopAutoBlink() {
  if (!autoBlinkTimer) return;
  clearInterval(autoBlinkTimer);
  autoBlinkTimer = null;
  $("btnAutoBlink").classList.remove("active");
  $("btnAutoBlink").textContent = "▶ Auto Blink";
}
$("btnAutoBlink").addEventListener("click", () => {
  if (autoBlinkTimer) { stopAutoBlink(); return; }
  $("btnAutoBlink").classList.add("active");
  $("btnAutoBlink").textContent = "■ Stop Blink";
  autoBlinkTimer = setInterval(() => {
    state.compare.mode = "blink";
    state.compare.blinkShowJpeg = !state.compare.blinkShowJpeg;
    drawCompare();
  }, 600);
});

$("btnDiffMode").addEventListener("click", () => {
  stopAutoBlink();
  state.compare.mode = (state.compare.mode === "diff") ? "slider" : "diff";
  drawCompare();
});

$("compareClose").addEventListener("click", () => {
  $("compareOverlay").classList.add("hidden");
  stopAutoBlink();
  hideAlignStatus();
});

$("btnPositionProof").addEventListener("click", () => {
  state.compare.positioning = !state.compare.positioning;
  $("btnPositionProof").classList.toggle("active", state.compare.positioning);
  $("compareStage").classList.toggle("positioning", state.compare.positioning);
  $("compareHint").innerHTML = state.compare.positioning
    ? "Drag to move the proof · <b>arrow keys</b> nudge 1px, <b>Shift</b>+arrow 10px · Ctrl+scroll to resize"
    : "Press <b>Space</b> or click to blink · drag slider to blend";
  updateProofResizeHandle();
});

function recomputeProofScale() {
  const jobDpi = state.plates[0] && state.plates[0].dpi;
  const proofDpi = +$("proofDpi").value;
  // dpi is in real file pixels; the base layer may be a downsampled copy of
  // the sheet, so the proof's scale on that layer has to be divided back down
  const perBasePx = state.compare.baseScale || 1;
  state.compare.jpegScale = (jobDpi && proofDpi > 0) ? (jobDpi / proofDpi) / perBasePx : 1;
  drawCompare();
  syncProofWidthField();
}
$("proofDpi").addEventListener("input", recomputeProofScale);

// A second, DPI-free way to size the proof: type its real-world width
// directly (e.g. "70mm" if that's the repeat's known width from the job
// spec). This sidesteps DPI/metadata entirely - useful since a JPEG's or
// TIFF's embedded resolution tag can be wrong or use an unexpected unit,
// which no amount of DPI-field math can fix. Keeps whatever offset/position
// is already set; only the scale changes.
function currentProofWidthBaseUnits() {
  const img = state.compare.jpegImg;
  return img ? img.naturalWidth * state.compare.jpegScale : 0;
}
// base-layer pixels -> the ruler unit on screen. baseScale converts the
// (possibly downsampled) composite's pixels back to real file pixels first -
// without it the Width field reads several times smaller than the real repeat
// on any sheet big enough to have been capped at CANVAS_SAFE_DIM.
function baseUnitsToDisplay(basePx) {
  const jobDpi = state.plates[0] && state.plates[0].dpi;
  const filePx = basePx * (state.compare.baseScale || 1);
  if (!jobDpi) return filePx;
  const inches = filePx / jobDpi;
  return state.rulerUnit === "in" ? inches : inches * 25.4;
}
function displayToBaseUnits(value) {
  const jobDpi = state.plates[0] && state.plates[0].dpi;
  const perBasePx = state.compare.baseScale || 1;
  if (!jobDpi) return value / perBasePx;
  const inches = state.rulerUnit === "in" ? value : value / 25.4;
  return (inches * jobDpi) / perBasePx;
}
function fmtLen(basePx) {
  const v = baseUnitsToDisplay(basePx);
  const unit = (state.plates[0] && state.plates[0].dpi) ? state.rulerUnit : "px";
  return (Math.round(v * 100) / 100) + " " + unit;
}
function syncProofWidthField() {
  $("proofWidthUnit").textContent = state.rulerUnit;
  const w = baseUnitsToDisplay(currentProofWidthBaseUnits());
  if (document.activeElement !== $("proofWidthField")) {
    $("proofWidthField").value = w ? (Math.round(w * 100) / 100) : "";
  }
}
$("proofWidthField").addEventListener("input", () => {
  const img = state.compare.jpegImg;
  const widthBasePx = displayToBaseUnits(+$("proofWidthField").value);
  if (!img || !(widthBasePx > 0)) return;
  state.compare.jpegScale = widthBasePx / img.naturalWidth;
  drawCompare();
});

$("btnResetProofPosition").addEventListener("click", () => {
  state.compare.jpegOffsetX = 0; state.compare.jpegOffsetY = 0;
  recomputeProofScale();
});

// DPI-based scaling needs a correct dpi on both sides - when that's not
// available/trustworthy, this is a simple fallback that just scales the
// proof to fit inside the same window as the composite (not physically
// accurate, but gets it roughly the right size to align by eye, then
// Position Proof can nudge/scale it further from there).
$("btnFitProof").addEventListener("click", () => {
  const img = state.compare.jpegImg;
  const base = $("compareBase");
  if (!img || !base.width) return;
  const fitScale = Math.min(base.width / img.naturalWidth, base.height / img.naturalHeight);
  state.compare.jpegScale = fitScale;
  state.compare.jpegOffsetX = (base.width - img.naturalWidth * fitScale) / 2;
  state.compare.jpegOffsetY = (base.height - img.naturalHeight * fitScale) / 2;
  drawCompare();
  syncProofWidthField();
});

let proofDragging = false, proofLastX = 0, proofLastY = 0;
$("compareStage").addEventListener("mousedown", (e) => {
  if (!state.compare.positioning) return;
  e.preventDefault(); // same stray-text-selection issue as the main canvas drag
  proofDragging = true;
  proofLastX = e.clientX; proofLastY = e.clientY;
});
window.addEventListener("mousemove", (e) => {
  if (!proofDragging) return;
  // screen-pixel drag distance -> base-layer pixels (the view is scaled)
  const k = state.compare.viewScale || 1;
  state.compare.jpegOffsetX += (e.clientX - proofLastX) / k;
  state.compare.jpegOffsetY += (e.clientY - proofLastY) / k;
  proofLastX = e.clientX; proofLastY = e.clientY;
  updateProofTransform();
  updateProofResizeHandle();
});
window.addEventListener("mouseup", () => { proofDragging = false; });

$("compareStage").addEventListener("wheel", (e) => {
  if (!state.compare.positioning) {
    // not positioning the proof - the wheel zooms/pans the *view* instead,
    // same ctrlKey convention as everywhere else (pinch/Ctrl+wheel = zoom,
    // anything else = pan), anchored on the cursor like the main viewer
    if (compareViewDragging) return;
    e.preventDefault();
    if (!e.ctrlKey) {
      state.compare.viewPanX -= e.deltaX;
      state.compare.viewPanY -= e.deltaY;
      applyCompareViewTransform();
      return;
    }
    const stageRect = $("compareStage").getBoundingClientRect();
    const sx = e.clientX - stageRect.left, sy = e.clientY - stageRect.top;
    const scaleBefore = state.compare.viewScale || 1;
    const clx = (sx - state.compare.viewPanX) / scaleBefore, cly = (sy - state.compare.viewPanY) / scaleBefore;
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    state.compare.viewScale = clamp(scaleBefore * factor, 0.02, COMPARE_MAX_SCALE);
    state.compare.viewPanX = sx - clx * state.compare.viewScale;
    state.compare.viewPanY = sy - cly * state.compare.viewScale;
    applyCompareViewTransform();
    return;
  }
  // same trackpad-pan-fires-wheel-events issue as the main canvas - ignore
  // scale changes while a drag is already in progress
  if (proofDragging) return;
  e.preventDefault();
  if (!e.ctrlKey) {
    // plain two-finger scroll nudges the proof's position instead of its
    // size - same ctrlKey convention as the main canvas (pinch/Ctrl+wheel
    // = resize, anything else = move)
    const k = state.compare.viewScale || 1;
    state.compare.jpegOffsetX -= e.deltaX / k;
    state.compare.jpegOffsetY -= e.deltaY / k;
    updateProofTransform();
    updateProofResizeHandle();
    return;
  }
  const factor = e.deltaY < 0 ? 1.05 : 1 / 1.05;
  state.compare.jpegScale = clamp(state.compare.jpegScale * factor, 0.05, 20);
  drawCompare();
  syncProofWidthField();
}, { passive: false });

/* ============================================================
   Auto Align
   ------------------------------------------------------------
   Dropping a single-up proof onto a 96-up step-and-repeat sheet by hand is
   the slowest part of a check. Two facts make it automatic:
     - the sheet is periodic, and
     - the proof is one period of it.
   So: autocorrelate the sheet's row/column brightness profiles to recover
   the repeat pitch (the gaps between repeats make that a very strong
   signal); pitch / proof pixel size gives the scale with no dpi guess at
   all; and because the period is known, the only unknown left is phase,
   which one normalised-cross-correlation sweep of a single pitch window
   settles. Three passes, each ~4x finer than the last, land it to about a
   pixel. All of it runs on downsampled grayscale, so a whole align is a
   few hundred milliseconds even on a large sheet.
   ============================================================ */

// Luminance of a region of a source (canvas or image), resampled to dw x dh.
// White-filled first: proofs and plates can carry alpha, and out-of-bounds
// source rectangles clip, both of which should read as unprinted stock.
function grayFromSource(src, sx, sy, sw, sh, dw, dh) {
  // Reducing a sheet-sized canvas to a thumbnail in one drawImage is both
  // slow and soft in Chromium. Halving repeatedly first costs about a third
  // extra pixels in total but runs far quicker, and keeps more of the detail
  // the correlation actually works off.
  let cur = src, cx = sx, cy = sy, cw = sw, ch = sh;
  while (cw >= dw * 4 && ch >= dh * 4) {
    const hw = Math.max(dw, Math.round(cw / 2)), hh = Math.max(dh, Math.round(ch / 2));
    const half = document.createElement("canvas");
    half.width = hw; half.height = hh;
    const hc = half.getContext("2d");
    hc.imageSmoothingEnabled = true;
    hc.fillStyle = "#fff"; hc.fillRect(0, 0, hw, hh);
    hc.drawImage(cur, cx, cy, cw, ch, 0, 0, hw, hh);
    cur = half; cx = 0; cy = 0; cw = hw; ch = hh;
  }
  const tmp = document.createElement("canvas");
  tmp.width = dw; tmp.height = dh;
  const c = tmp.getContext("2d", { willReadFrequently: true });
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = "high";
  c.fillStyle = "#fff"; c.fillRect(0, 0, dw, dh);
  c.drawImage(cur, cx, cy, cw, ch, 0, 0, dw, dh);
  const d = c.getImageData(0, 0, dw, dh).data;
  const g = new Float32Array(dw * dh);
  for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
  return g;
}

// Box-average a grayscale buffer down to dw x dh. The coarse sweep below
// needs the sheet at a different resolution for every candidate scale;
// doing that in JS off one reference buffer is far cheaper than asking the
// canvas to re-downsample a sheet-sized bitmap a dozen times over.
function downsampleGray(g, w, h, dw, dh) {
  if (dw >= w && dh >= h) return g;
  const out = new Float32Array(dw * dh);
  const fx = w / dw, fy = h / dh;
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx));
      let sum = 0, n = 0;
      for (let yy = y0; yy < y1 && yy < h; yy++) {
        const row = yy * w;
        for (let xx = x0; xx < x1 && xx < w; xx++) { sum += g[row + xx]; n++; }
      }
      out[y * dw + x] = n ? sum / n : 0;
    }
  }
  return out;
}

// Mean brightness per column (horizontal=true) or per row.
function axisProfile(g, w, h, horizontal) {
  const n = horizontal ? w : h, m = horizontal ? h : w;
  const p = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    if (horizontal) { for (let j = 0; j < m; j++) s += g[j * w + i]; }
    else { for (let j = 0; j < m; j++) s += g[i * w + j]; }
    p[i] = s / m;
  }
  return p;
}

// Repeat pitch, from the profile's normalised autocorrelation.
//
// Two traps here. First, a periodic signal correlates just as well at 2x,
// 3x, 4x the period, so the global peak is often a harmonic - and taking it
// would report four repeats as one and quarter the proof. Second, a real
// pitch is almost never a whole number of pixels, so the fundamental lag
// accumulates rounding drift across the sheet and can actually score WORSE
// than a high harmonic. Both are handled the same way: find the strongest
// peak wherever it lands, then divide it down to the smallest sub-multiple
// that still correlates. The division also recovers the fractional part -
// a harmonic at lag 465 over four repeats gives 116.25, which no integer
// lag could have expressed.
function detectPitch(prof) {
  const n = prof.length;
  if (n < 48) return null;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += prof[i];
  mean /= n;
  const a = new Float32Array(n);
  let energy = 0;
  for (let i = 0; i < n; i++) { a[i] = prof[i] - mean; energy += a[i] * a[i]; }
  if (energy <= 0) return null;

  // more than ~24 repeats across a sheet is not a step-and-repeat, it is
  // texture (halftone, a barcode, a row of body text) - excluding it is what
  // keeps a single-up job from being handed a meaningless "pitch", and a
  // meaningless pitch is expensive as well as wrong: it seeds a scale at
  // which the proof is a speck, and a speck has to be hunted for across the
  // entire sheet.
  const minLag = Math.max(12, Math.round(n / 24));
  const maxLag = Math.round(n * 0.45);
  if (maxLag <= minLag) return null;
  const scoreAt = (lag) => {
    let num = 0, ea = 0, eb = 0;
    for (let i = 0; i + lag < n; i++) {
      const x = a[i], y = a[i + lag];
      num += x * y; ea += x * x; eb += y * y;
    }
    const den = Math.sqrt(ea * eb);
    return den > 0 ? num / den : 0;
  };
  const scores = new Float32Array(maxLag + 2);
  let bestLag = 0, bestScore = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const sc = scoreAt(lag);
    scores[lag] = sc;
    if (sc > bestScore) { bestScore = sc; bestLag = lag; }
  }
  if (bestScore < 0.55 || !bestLag) return null; // nothing convincingly periodic

  // divide the winning peak down to its fundamental
  let pitch = bestLag;
  for (let d = Math.floor(bestLag / minLag); d >= 2; d--) {
    const cand = bestLag / d;
    const l = Math.round(cand);
    if (l < minLag) continue;
    if (scores[l] >= bestScore * 0.75) { pitch = cand; break; }
  }
  return pitch;
}

// Best normalised-cross-correlation placement of patch p (pw x ph) inside
// g (gw x gh), over offsets in [x0,x1] x [y0,y1]. `stride` samples the patch
// sparsely - at a few pixels apart it costs nothing in accuracy on print
// artwork and keeps the inner loop small enough to stay interactive.
function nccBest(g, gw, gh, p, pw, ph, x0, y0, x1, y1, stride) {
  x0 = Math.max(0, Math.round(x0)); y0 = Math.max(0, Math.round(y0));
  x1 = Math.min(gw - pw, Math.round(x1)); y1 = Math.min(gh - ph, Math.round(y1));
  if (pw < 2 || ph < 2 || x1 < x0 || y1 < y0) return null;

  // patch statistics are fixed across every offset, so they are done once
  let pSum = 0, count = 0;
  for (let y = 0; y < ph; y += stride) for (let x = 0; x < pw; x += stride) { pSum += p[y * pw + x]; count++; }
  const pMean = pSum / count;
  let pVar = 0;
  for (let y = 0; y < ph; y += stride) for (let x = 0; x < pw; x += stride) { const d = p[y * pw + x] - pMean; pVar += d * d; }
  if (!(pVar > 0)) return null; // a flat patch correlates with everything equally - no information
  const pNorm = Math.sqrt(pVar);

  let best = null;
  for (let oy = y0; oy <= y1; oy++) {
    for (let ox = x0; ox <= x1; ox++) {
      let sB = 0, sBB = 0, sPB = 0;
      for (let y = 0; y < ph; y += stride) {
        const gi = (oy + y) * gw + ox, pi = y * pw;
        for (let x = 0; x < pw; x += stride) {
          const b = g[gi + x];
          sB += b; sBB += b * b;
          sPB += (p[pi + x] - pMean) * b; // sum of (p-pMean) over the sample is 0, so b needs no centring here
        }
      }
      const bVar = sBB - (sB * sB) / count;
      if (!(bVar > 0)) continue;
      const score = sPB / (pNorm * Math.sqrt(bVar));
      if (!best || score > best.score) best = { x: ox, y: oy, score };
    }
  }
  return best;
}

// One refinement pass: re-correlate at a finer resolution, over a few pixels
// of offset and a fraction of a percent of scale, using only the crop of the
// sheet the proof actually covers. The crop is read off the base layer ONCE
// for the whole pass - pulling it again for every scale step was most of the
// cost on a big sheet, since that read scales with the sheet, not the window.
function refineAlign(base, proofSrc, proofW, proofH, scale, offX, offY, levelProofLong, searchPx, scaleSteps, strideMax) {
  const sheetProofLong = Math.max(proofW, proofH) * scale;
  if (!(sheetProofLong > 0)) return null;
  const L = Math.min(levelProofLong / sheetProofLong, 1); // never resample past the base layer's own 1:1
  const maxSf = Math.max.apply(null, scaleSteps);
  const margin = searchPx / L; // the search window, expressed back in base pixels
  const sx = offX - margin, sy = offY - margin;
  const sw = proofW * scale * maxSf + 2 * margin, sh = proofH * scale * maxSf + 2 * margin;
  const gw = Math.max(4, Math.round(sw * L)), gh = Math.max(4, Math.round(sh * L));
  const g = grayFromSource(base, sx, sy, sw, sh, gw, gh);

  let best = null;
  for (const sf of scaleSteps) {
    const sc = scale * sf;
    const pw = Math.round(proofW * sc * L), ph = Math.round(proofH * sc * L);
    if (pw < 8 || ph < 8 || pw >= gw || ph >= gh) continue;
    const p = grayFromSource(proofSrc, 0, 0, proofSrc.width || proofSrc.naturalWidth, proofSrc.height || proofSrc.naturalHeight, pw, ph);
    // sample about the same number of patch pixels whatever the patch size:
    // a small repeat keeps every pixel (it has none to spare), a large one
    // would otherwise be paying for redundancy it cannot use
    const stride = clamp(Math.round(Math.sqrt((pw * ph) / 20000)), 1, strideMax);
    const r = nccBest(g, gw, gh, p, pw, ph, 0, 0, gw - pw, gh - ph, stride);
    if (r && (!best || r.score > best.score)) best = { score: r.score, scale: sc, x: sx + r.x / L, y: sy + r.y / L };
  }
  return best;
}

let alignStatusTimer = null;
function showAlignStatus(text, hideAfterMs) {
  const el = $("autoAlignStatus");
  el.textContent = text;
  el.classList.remove("hidden");
  if (alignStatusTimer) clearTimeout(alignStatusTimer);
  alignStatusTimer = hideAfterMs ? setTimeout(() => el.classList.add("hidden"), hideAfterMs) : null;
}
function hideAlignStatus() {
  if (alignStatusTimer) clearTimeout(alignStatusTimer);
  alignStatusTimer = null;
  $("autoAlignStatus").classList.add("hidden");
}

// Lets the status line actually repaint between passes - the correlation
// loops below block the main thread solid while they run.
function yieldUI() { return new Promise((r) => setTimeout(r, 0)); }

async function autoAlignProof() {
  const img = state.compare.jpegImg, base = $("compareBase");
  if (!img || !base.width) return;
  $("btnAutoAlign").disabled = true;
  showAlignStatus("Finding the repeat…");
  await yieldUI();
  const t0 = performance.now();
  try {
    // Everything below resamples the proof over and over at different
    // sizes. Doing that from a full-resolution press proof (often 5-20
    // megapixels) is pure waste when no pass ever asks for more than ~1400
    // px on the long edge, so one reduced copy is made up front and used as
    // the source throughout.
    const PROOF_WORK_LONG = 1600;
    const pf = Math.min(PROOF_WORK_LONG / Math.max(img.naturalWidth, img.naturalHeight), 1);
    const proofSrc = document.createElement("canvas");
    proofSrc.width = Math.max(1, Math.round(img.naturalWidth * pf));
    proofSrc.height = Math.max(1, Math.round(img.naturalHeight * pf));
    proofSrc.getContext("2d").drawImage(img, 0, 0, proofSrc.width, proofSrc.height);
    const iw = img.naturalWidth, ih = img.naturalHeight; // scale is always expressed against the TRUE proof size

    // ---- 1. repeat pitch of the sheet -------------------------------
    const refW = Math.min(1400, base.width);
    const Lref = refW / base.width;                   // base px -> reference-buffer px
    const refH = Math.max(1, Math.round(base.height * Lref));
    const gRef = grayFromSource(base, 0, 0, base.width, base.height, refW, refH);
    const lagX = detectPitch(axisProfile(gRef, refW, refH, true));
    const lagY = detectPitch(axisProfile(gRef, refW, refH, false));
    let pitchX = lagX ? lagX / Lref : null;           // back into base px
    let pitchY = lagY ? lagY / Lref : null;
    const hasPitch = !!(pitchX || pitchY);

    // ---- 2. scale candidates ----------------------------------------
    // pitch is the most trustworthy (it needs no metadata at all); the
    // current dpi-derived scale is kept as a fallback for a single-up job.
    // Which seed wins is remembered, because a pitch that does not go on to
    // produce the winning match is a pitch we should not be reporting or
    // snapping to.
    const seeds = [];
    if (pitchX) seeds.push({ v: pitchX / iw, fromPitch: true });
    if (pitchY) seeds.push({ v: pitchY / ih, fromPitch: true });
    seeds.push({ v: state.compare.jpegScale, fromPitch: false });
    // a single-up TIFF has no pitch to find, and its proof is a shot of the
    // whole plate - so "as large as the sheet" is the right guess there, and
    // it is the one case the dpi fields cannot rescue on their own
    const fit = Math.min(base.width / iw, base.height / ih);
    if (fit > 0) seeds.push({ v: fit, fromPitch: false });
    const scales = [];
    // a proof usually carries a little bleed or trim beyond the repeat, so
    // the pitch-derived scale is close but rarely exact - bracket it
    for (const seed of seeds) {
      if (!(seed.v > 0)) continue;
      for (const f of seed.fromPitch ? [1, 0.94, 0.97, 1.03, 1.06] : [1, 0.9, 0.95, 1.05, 1.1]) {
        const sc = seed.v * f;
        if (!scales.some((e) => Math.abs(e.v - sc) / sc < 0.005)) scales.push({ v: sc, fromPitch: seed.fromPitch });
      }
    }
    if (!scales.length) { showAlignStatus("Auto Align needs a proof with a usable size", 4000); return; }

    // ---- 3. coarse sweep --------------------------------------------
    // Every candidate is resampled so the proof patch is the SAME small size
    // (COARSE_PATCH px on its long edge). That bounds the work per candidate
    // instead of letting a wildly-too-large dpi guess cost hundreds of times
    // more than a good one, and it makes the scores comparable across
    // candidates, since they are all computed on the same amount of detail.
    showAlignStatus("Matching the proof…");
    await yieldUI();
    // Every candidate gets the same hard work budget. A periodic axis only
    // ever needs one period searched; an axis with no pitch needs the whole
    // sheet, and that is the case that will run away if it is left alone -
    // one bad candidate scale turns the proof into a speck that then has to
    // be hunted across millions of offsets. Resolution is traded down until
    // the candidate fits the budget, which is the right trade: the coarse
    // pass only has to pick the winner, the refine passes decide where.
    const COARSE_PATCH = 64;    // px on the proof's long edge
    const MAX_OFFSETS = 20000;  // candidate positions per scale
    const COARSE_BUDGET = 6e6;  // offsets x sampled patch pixels
    let best = null;
    for (const cand of scales) {
      const sc = cand.v;
      const proofLongBase = Math.max(iw, ih) * sc;
      if (!(proofLongBase > 0)) continue;
      const winW = pitchX || base.width, winH = pitchY || base.height;
      const L0 = Math.min(
        COARSE_PATCH / proofLongBase,
        Math.sqrt(MAX_OFFSETS / Math.max(1, winW * winH)),
        Lref
      );
      const gw0 = Math.max(16, Math.round(base.width * L0)), gh0 = Math.max(16, Math.round(base.height * L0));
      const pw = Math.round(iw * sc * L0), ph = Math.round(ih * sc * L0);
      if (pw < 8 || ph < 8 || pw > gw0 || ph > gh0) continue; // not a plausible size for this sheet
      const g0 = downsampleGray(gRef, refW, refH, gw0, gh0);
      const p = grayFromSource(proofSrc, 0, 0, proofSrc.width, proofSrc.height, pw, ph);
      let x0 = 0, y0 = 0, x1 = gw0 - pw, y1 = gh0 - ph;
      // a periodic axis: one period anywhere contains the answer, so sweep a
      // single window near the middle and fold the result onto the repeat
      // the operator is actually looking at afterwards
      if (pitchX) { const px = pitchX * L0; x0 = Math.max(0, (gw0 - pw) / 2 - px / 2); x1 = x0 + px; }
      if (pitchY) { const py = pitchY * L0; y0 = Math.max(0, (gh0 - ph) / 2 - py / 2); y1 = y0 + py; }
      const offsets = Math.max(1, (Math.min(gw0 - pw, x1) - x0 + 1) * (Math.min(gh0 - ph, y1) - y0 + 1));
      let coarseStride = 1;
      while (coarseStride < 4 && offsets * (pw * ph) / (coarseStride * coarseStride) > COARSE_BUDGET) coarseStride++;
      const r = nccBest(g0, gw0, gh0, p, pw, ph, x0, y0, x1, y1, coarseStride);
      if (r && (!best || r.score > best.score)) best = { score: r.score, scale: sc, x: r.x / L0, y: r.y / L0, fromPitch: cand.fromPitch };
    }
    if (!best) { showAlignStatus("Auto Align couldn't find a match - position it by hand", 5000); return; }

    // A pitch the proof didn't actually match at is a pitch we found in
    // texture, not in a step-and-repeat. Drop it rather than snap the proof
    // onto a grid that isn't there, or quote the operator a repeat size that
    // doesn't exist.
    const pitchConfirmed = best.fromPitch && best.score >= 0.5;
    if (!pitchConfirmed) { pitchX = null; pitchY = null; }
    state.compare.pitch = pitchConfirmed ? { x: pitchX, y: pitchY } : null;

    // ---- 4. refinement, each pass finer in both position and scale ---
    // the coarse pass only resolved scale to its bracket spacing (3-6%) and
    // position to one coarse pixel, so each pass searches a window sized to
    // the previous pass's uncertainty, never more.
    showAlignStatus("Refining…");
    await yieldUI();
    best = refineAlign(base, proofSrc, iw, ih, best.scale, best.x, best.y, 260, 9, [1, 0.97, 0.98, 0.99, 1.01, 1.02, 1.03], 4) || best;
    await yieldUI();
    best = refineAlign(base, proofSrc, iw, ih, best.scale, best.x, best.y, 700, 6, [1, 0.994, 0.997, 1.003, 1.006], 4) || best;
    await yieldUI();
    best = refineAlign(base, proofSrc, iw, ih, best.scale, best.x, best.y, 1400, 4, [1, 0.999, 0.9995, 1.0005, 1.001], 4) || best;

    // ---- 5. put it on the repeat the operator is looking at ----------
    // only ever by whole multiples of the pitch: a partial shift would undo
    // the alignment that pass 4 just spent its time on.
    const stage = $("compareStage");
    if (pitchConfirmed && stage.clientWidth > 0 && stage.clientHeight > 0) {
      const k = state.compare.viewScale || 1;
      const cx = (stage.clientWidth / 2 - state.compare.viewPanX) / k;
      const cy = (stage.clientHeight / 2 - state.compare.viewPanY) / k;
      const fold = (v, size, centre, pitch, limit) => {
        if (!pitch) return v;
        let out = v + Math.round((centre - (v + size / 2)) / pitch) * pitch;
        while (out + size / 2 < 0) out += pitch;              // never park it off the sheet
        while (out + size / 2 > limit) out -= pitch;
        return out;
      };
      best.x = fold(best.x, iw * best.scale, cx, pitchX, base.width);
      best.y = fold(best.y, ih * best.scale, cy, pitchY, base.height);
    }

    state.compare.jpegScale = best.scale;
    state.compare.jpegOffsetX = best.x;
    state.compare.jpegOffsetY = best.y;
    // a slider sitting at 0 would show nothing but the composite, making a
    // successful align look like it did nothing
    if (state.compare.mode === "slider" && +$("compareSlider").value === 0) $("compareSlider").value = 50;
    drawCompare();
    syncProofWidthField();

    const ms = Math.round(performance.now() - t0);
    const pct = Math.round(best.score * 100);
    const repeat = pitchConfirmed
      ? " · repeat " + fmtLen(pitchX || 0) + (pitchY ? " × " + fmtLen(pitchY) : "")
      : " · no repeat found (treated as single-up)";
    const warn = best.score < 0.5 ? " — LOW CONFIDENCE, check it by eye" : "";
    showAlignStatus("Aligned · match " + pct + "%" + repeat + " · " + ms + " ms" + warn, warn ? 12000 : 6000);
  } finally {
    $("btnAutoAlign").disabled = false;
  }
}
$("btnAutoAlign").addEventListener("click", autoAlignProof);
