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
  compare: { mode: "slider", blinkShowJpeg: false, jpegImg: null, jpegOffsetX: 0, jpegOffsetY: 0, jpegScale: 1, positioning: false, viewScale: null, viewPanX: 0, viewPanY: 0 },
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
  hasCappedPlates: false,
  selectionPlateId: null, // Ctrl/Cmd+click a plate's swatch to load its ink as a selection - see updateSelectionOverlay()
  trapResults: [] // [{idA, idB, riskCount}], sorted worst-first - see runTrapCheck()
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
$("btnChooseFiles").addEventListener("click", chooseFiles);
$("dropZone").addEventListener("click", (e) => { if (e.target.tagName !== "BUTTON") chooseFolder(); });

async function chooseFolder() {
  const result = await window.desktop.chooseJobFolder();
  if (!result) return; // user cancelled the native dialog
  await loadChosenFiles(result);
}

// Same load path as chooseFolder(), but for one or two files picked
// directly (window.desktop.chooseJobFiles()) instead of a whole folder -
// e.g. spot-checking just a couple of separations without needing them in
// their own folder first. Everything past the picker itself (header
// reads, resolution grouping, color assignment) is identical either way,
// since both resolve to the same {folderPath, folderName, files} shape.
async function chooseFiles() {
  const result = await window.desktop.chooseJobFiles();
  if (!result) return; // user cancelled the native dialog
  await loadChosenFiles(result);
}

async function loadChosenFiles(result) {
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
  invalidateTileCache(); // a second job loaded without restarting must not reuse the previous file's cached tiles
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
  // 30% K rather than true 0-ink white - true white renders as literally
  // nothing against the white canvas/page background, which made this quick
  // pick look like a no-op. 30% is enough to make a white plate's actual
  // ink coverage pattern visible at a glance, the same reason colorKind
  // "white" already re-tints a near-white composite pixel for display (see
  // the two `plate.colorKind === "white"` checks below) - this just makes
  // the DEFAULT assigned color itself follow that same visibility intent
  // instead of starting invisible until manually dragged off 0.
  { label: "White", title: "White ink (shown as 30% black for visibility)", cmyk: { c: 0, m: 0, y: 0, k: 30 }, kind: "white" },
  { label: "Varnish", title: "Varnish/coating", cmyk: { c: 0, m: 0, y: 0, k: 0 }, kind: "varnish" }
];
const PRESETS = [
  { label: "Red", cmyk: { c: 0, m: 100, y: 100, k: 0 } },
  { label: "Orange", cmyk: { c: 0, m: 50, y: 100, k: 0 } },
  { label: "Green", cmyk: { c: 75, m: 0, y: 100, k: 0 } },
  { label: "Purple", cmyk: { c: 60, m: 70, y: 0, k: 0 } },
  { label: "Brown", cmyk: { c: 20, m: 60, y: 90, k: 40 } },
  { label: "Dark Brown", cmyk: { c: 30, m: 65, y: 80, k: 60 } },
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

  // Writes a numeric value into a row's number-input readout, but never
  // while the operator is actively typing in that exact field - otherwise
  // every synced redraw (which syncSpans() is, from a slider drag too)
  // would stomp on a half-typed value and move the cursor/selection,
  // making it effectively impossible to type a number in at all.
  function setNumField(id, value) {
    const el = pop.querySelector("#" + id);
    if (document.activeElement !== el) el.value = value;
  }
  function syncSpans() {
    ["C", "M", "Y", "K"].forEach(ch => setNumField("n" + ch, working[ch.toLowerCase()]));
    // the V (brightness) row's value readout - was left permanently empty
    // (just its styled background box, with nothing ever written into it),
    // which looked like a stray disconnected bar floating past the slider
    const vPct = Math.round(rgbToHsv(...rgbNow()).v * 100);
    pop.querySelector("#pvValue").value = vPct;
    setNumField("pvValueNum", vPct);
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
      <div class="cmyk-row"><label>V</label><input type="range" id="pvValue" min="0" max="100" value="${Math.round(rgbToHsv(r,g,b).v*100)}"><input type="number" class="cmyk-num" id="pvValueNum" min="0" max="100" value="${Math.round(rgbToHsv(r,g,b).v*100)}"></div>
      <div class="pv-section-label">CMYK</div>
      <div class="cmyk-row"><label>C</label><input type="range" id="sC" min="0" max="100" value="${working.c}"><input type="number" class="cmyk-num" id="nC" min="0" max="100" value="${working.c}"></div>
      <div class="cmyk-row"><label>M</label><input type="range" id="sM" min="0" max="100" value="${working.m}"><input type="number" class="cmyk-num" id="nM" min="0" max="100" value="${working.m}"></div>
      <div class="cmyk-row"><label>Y</label><input type="range" id="sY" min="0" max="100" value="${working.y}"><input type="number" class="cmyk-num" id="nY" min="0" max="100" value="${working.y}"></div>
      <div class="cmyk-row"><label>K</label><input type="range" id="sK" min="0" max="100" value="${working.k}"><input type="number" class="cmyk-num" id="nK" min="0" max="100" value="${working.k}"></div>
      <div class="pv-section-label">Presets</div>
      <div class="presets" id="pvPresets"></div>
      <div class="close-row"><button id="pvClose" class="primary">Done</button></div>
    `;
    // Typing a value directly (vs. only dragging the slider) needs the
    // number input kept in sync with its range sibling in both directions,
    // and the typed value clamped/rounded only once the operator leaves the
    // field (on every keystroke would fight an in-progress "2" on the way
    // to typing "20") - working[] itself still updates live on every
    // keystroke so the preview/swatch tracks what's typed so far.
    ["C", "M", "Y", "K"].forEach(ch => {
      const input = pop.querySelector("#s" + ch);
      const numInput = pop.querySelector("#n" + ch);
      input.addEventListener("input", () => {
        working[ch.toLowerCase()] = +input.value;
        syncSpans(); drawWheel(); applyLive();
      });
      numInput.addEventListener("input", () => {
        const v = numInput.value === "" ? 0 : +numInput.value;
        if (Number.isNaN(v)) return;
        working[ch.toLowerCase()] = clamp(Math.round(v), 0, 100);
        input.value = working[ch.toLowerCase()];
        drawWheel(); applyLive();
      });
      numInput.addEventListener("blur", () => { numInput.value = working[ch.toLowerCase()]; });
      numInput.addEventListener("keydown", (e) => { if (e.key === "Enter") numInput.blur(); });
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
    const pvValueNum = pop.querySelector("#pvValueNum");
    pvValueNum.addEventListener("input", () => {
      const v = pvValueNum.value === "" ? 0 : +pvValueNum.value;
      if (Number.isNaN(v)) return;
      const vClamped = clamp(Math.round(v), 0, 100);
      const hsv = rgbToHsv(...rgbNow());
      const [r2, g2, b2] = hsvToRgb(hsv.h, hsv.s, vClamped / 100);
      working = rgbToApproxCmyk(r2, g2, b2);
      pop.querySelector("#pvValue").value = vClamped;
      pop.querySelector("#sC").value = working.c; pop.querySelector("#sM").value = working.m;
      pop.querySelector("#sY").value = working.y; pop.querySelector("#sK").value = working.k;
      setNumField("nC", working.c); setNumField("nM", working.m);
      setNumField("nY", working.y); setNumField("nK", working.k);
      drawWheel(); applyLive();
    });
    pvValueNum.addEventListener("blur", () => { pvValueNum.value = Math.round(rgbToHsv(...rgbNow()).v * 100); });
    pvValueNum.addEventListener("keydown", (e) => { if (e.key === "Enter") pvValueNum.blur(); });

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

  // onApply() (see the Assign-colors swatch click handler) runs
  // buildLayerCanvas() - a synchronous, full-resolution per-pixel re-tint of
  // the ENTIRE plate (up to the 8000px safety cap, i.e. up to ~64 million
  // pixels) plus a thumbnail redraw - on the main thread. applyLive() used
  // to call it on every single "input" event, which is fine for the
  // occasional slow slider nudge but not for a fast drag, and especially
  // not for typing a number: 3 keystrokes for "100" queued 3 of these full
  // rebuilds back to back with nothing yielding in between, which on a
  // heavy job froze/crashed the popover (and the whole renderer) instead of
  // just updating a color. The popover's own live preview (swatch/hex, wheel)
  // still updates every tick since that's cheap - only the expensive
  // external rebuild is debounced, and flushed immediately on close so the
  // final value a keystroke/drag landed on never gets silently dropped.
  let applyDebounceTimer = null;
  function flushApply() { clearTimeout(applyDebounceTimer); applyDebounceTimer = null; onApply(); }
  function applyLive() {
    plate.color = { ...working };
    if (plate.colorKind === "unassigned") plate.colorKind = "normal";
    const hex = rgbToHex(...rgbNow());
    pop.querySelector(".pv-big").style.background = hex;
    pop.querySelector(".pv-hex").textContent = hex.toUpperCase();
    clearTimeout(applyDebounceTimer);
    applyDebounceTimer = setTimeout(flushApply, 120);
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
    if (applyDebounceTimer) flushApply(); // don't drop the last typed/dragged value still pending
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
  state.selectionPlateId = null;
  updateSelectionOverlay();
  resetTrapCheck();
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
      <span class="swatch${state.selectionPlateId === id ? " selected" : ""}" style="background:${cmykHex(plate.color)}" title="Ctrl/Cmd+click: load this plate's ink as a selection outline"></span>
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
    row.querySelector(".swatch").addEventListener("click", (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.stopPropagation();
      state.selectionPlateId = state.selectionPlateId === id ? null : id;
      renderLayerList();
      updateSelectionOverlay();
      updateTrapHighlightForSelection();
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
  invalidateTileCache();
  if (state.cropMode) {
    await rebuildCropContent(state.cropBounds.x0, state.cropBounds.y0, state.cropBounds.x1, state.cropBounds.y1);
  } else {
    rebuildWholeFileContent();
  }
  applyTransform();
  if (state.selectionPlateId) updateSelectionOverlay();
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

// Tile cache for deep-zoom crop mode: rebuildCropContent() used to always
// recompute its ENTIRE buffered margin region from scratch on every call,
// even for territory it had already rendered moments earlier (e.g. panning
// back the way you came). No amount of further offloading/parallelizing that
// per-call work (see tintCropOnWorker/compositeCropOnWorker above) closes the
// gap with how Photoshop actually feels, because Photoshop never recomputes
// already-rendered territory at all - it keeps a tile cache and just picks
// already-ready tiles back up. This is that cache, scoped to slot into the
// existing rebuildCropContent() call rather than a full viewport/atlas
// rewrite (which would touch pan, zoom, rotation, mirroring, the selection
// and trapping overlays, and export/compare snapshots - i.e. nearly
// everything, for one session's worth of change) while still delivering the
// real benefit: a rebuild only does fetch+composite work for the tiles it
// doesn't already have, and a rebuild that lands entirely within
// already-seen territory costs almost nothing.
//
// Tiles are cached PRE-rotation/mirroring - those are purely display-time
// transforms (see rotateCanvas()/mirrorCanvas()), so a tile rendered while
// viewing unrotated stays valid after a rotate; only the final assembly
// step's own rotation argument needs to change. invalidateTileCache() is
// still called alongside invalidateWholeFileCompositeCache() in recomposite()
// for simplicity (that cache DOES bake rotation into its cached pixels, so it
// has no choice) - losing the tile cache on a rotate/color/visibility/order
// change is a one-time, non-performance-critical cost, not a correctness
// requirement for tiles specifically.
const TILE_SIZE = 1536;
// Purely a memory/cleanup target, not a correctness bound: a single
// rebuildCropContent() call's buffered region can be up to CANVAS_SAFE_DIM
// (8000) file pixels wide, which at TILE_SIZE=1536 can overlap up to 7 tile
// indices per axis depending on alignment - i.e. up to ~49 tiles for ONE
// in-flight rebuild, well above any modest cap. evictExcessTiles() below
// always protects the calling rebuild's own tile set no matter how large it
// is, so this number only controls how aggressively OTHER, no-longer-visited
// tiles get dropped between rebuilds.
const TILE_CACHE_MAX = 48;
let tileCache = new Map(); // "tileX,tileY" -> ImageBitmap, insertion order = LRU order
let tileRenderInFlight = new Map(); // "tileX,tileY" -> Promise<ImageBitmap>, dedupes concurrent requests
let tileCacheGeneration = 0;

function invalidateTileCache() {
  for (const bitmap of tileCache.values()) bitmap.close();
  tileCache.clear();
  tileRenderInFlight.clear();
  tileCacheGeneration++; // tells any render already in flight not to store its result - see getOrRenderTile()
}

// Trims the cache back to TILE_CACHE_MAX, oldest-first, but never touches a
// key in protectedKeys - the tile set the CURRENT rebuild just
// fetched/rendered and still needs for its own assembly step below. Without
// this exclusion, a single heavy rebuild needing more tiles than the cap
// could have its own earlier tiles evicted by its own later ones before it
// ever got to use them.
function evictExcessTiles(protectedKeys) {
  if (tileCache.size <= TILE_CACHE_MAX) return;
  for (const key of tileCache.keys()) {
    if (tileCache.size <= TILE_CACHE_MAX) break;
    if (protectedKeys.has(key)) continue;
    tileCache.get(key).close();
    tileCache.delete(key);
  }
}

// Returns a cached tile if we have one (bumping it to most-recently-used),
// joins an already in-flight render for the same tile if one exists, or
// starts a new one. A tile is always rendered unrotated - rotation is
// applied once, in the final assembly step below, not per tile.
function getOrRenderTile(tileX, tileY, ref) {
  const key = tileX + "," + tileY;
  const cached = tileCache.get(key);
  if (cached) { tileCache.delete(key); tileCache.set(key, cached); return Promise.resolve(cached); }
  const inFlight = tileRenderInFlight.get(key);
  if (inFlight) return inFlight;

  const myGeneration = tileCacheGeneration;
  const tx0 = tileX * TILE_SIZE, ty0 = tileY * TILE_SIZE;
  const tx1 = Math.min(tx0 + TILE_SIZE, ref.width), ty1 = Math.min(ty0 + TILE_SIZE, ref.height);
  const tw = tx1 - tx0, th = ty1 - ty0;
  const visiblePlates = state.order.map(plateById).filter(p => p.visible);

  // Same staggered-dispatch reasoning as rebuildCropContent used to apply
  // directly (see git history) - getPlateCropCanvas() does real synchronous
  // work before it ever reaches a worker, so this still yields one tick
  // between each plate's dispatch rather than firing them all before the
  // first await is reached.
  const promise = (async () => {
    const bitmapPromises = [];
    for (const p of visiblePlates) {
      bitmapPromises.push(getPlateCropCanvas(p, tx0, ty0, tw, th));
      if (bitmapPromises.length < visiblePlates.length) await new Promise(r => setTimeout(r, 0));
    }
    const bitmaps = await Promise.all(bitmapPromises);
    const layers = visiblePlates.map(p => ({ isComposite: !!p.isComposite }));
    const bitmap = await compositeCropOnWorker(tw, th, layers, bitmaps, 0);
    tileRenderInFlight.delete(key);
    // If invalidateTileCache() ran while this was in flight, this tile's
    // bitmap is still correct for whoever is awaiting it (it was rendered
    // from the inputs valid at request time) - it's just not worth storing
    // under a generation that's already been thrown away.
    if (myGeneration === tileCacheGeneration) tileCache.set(key, bitmap);
    return bitmap;
  })();
  tileRenderInFlight.set(key, promise);
  return promise;
}

// Builds mainCanvas from the TRUE full-resolution source data for just the
// [x0,x1)x[y0,y1) region (real file pixels) - this is what lets a file too
// large for one safe canvas still be inspected pixel-for-pixel once zoomed
// in close enough that the region itself fits safely.
//
// Works in TILE_SIZE-aligned tiles via getOrRenderTile() above rather than
// fetching+compositing the whole [x0,x1)x[y0,y1) region directly every time -
// a tile already rendered by an earlier call (e.g. panning back over
// territory already seen) resolves instantly instead of repeating real
// fetch/composite work, and a tile never seen before is the only part that
// pays for it, bounded to that one tile instead of the whole buffered
// region.
//
// Shared with rebuildWholeFileContent() above via viewRebuildGeneration:
// bumped at the start of either rebuild path and captured here at this
// call's start; if that shared counter has moved on by the time this call's
// awaited work comes back - because a newer crop rebuild OR a whole-file
// switch ran to completion first - this result is stale (the user panned
// further, zoomed out past the crop threshold, or toggled something else,
// before this finished) and must be dropped instead of clobbering the newer
// view.
let viewRebuildGeneration = 0;
async function rebuildCropContent(x0, y0, x1, y1) {
  const myGeneration = ++viewRebuildGeneration;
  const cw = x1 - x0, ch = y1 - y0;
  const ref = state.plates[0];

  const tileX0 = Math.floor(x0 / TILE_SIZE), tileX1 = Math.floor((x1 - 1) / TILE_SIZE);
  const tileY0 = Math.floor(y0 / TILE_SIZE), tileY1 = Math.floor((y1 - 1) / TILE_SIZE);
  const tileCoords = [];
  for (let ty = tileY0; ty <= tileY1; ty++) {
    for (let tx = tileX0; tx <= tileX1; tx++) tileCoords.push([tx, ty]);
  }
  // getOrRenderTile(), for a not-yet-cached tile, runs real synchronous work
  // (its first plate's getPlateCropCanvas() call) before its own first
  // await - calling it for every tile back to back here, with nothing
  // suspending until Promise.all() itself, would pile ALL of those tiles'
  // first-plate fetches into one block, the exact same shape of problem the
  // per-plate stagger inside getOrRenderTile() already solves WITHIN one
  // tile, just one level up. Yielding one tick between each tile's dispatch
  // keeps every rebuild chunked at true tile granularity instead of only
  // chunking by plate within an accidentally-still-single mega-block of tiles.
  const tileKeys = [];
  const tilePromises = [];
  const tileOffsets = []; // each tile's file-pixel top-left, relative to x0/y0
  for (let i = 0; i < tileCoords.length; i++) {
    const [tx, ty] = tileCoords[i];
    const key = tx + "," + ty;
    // Only an actually-new render does real synchronous work worth yielding
    // around - a tile that's already cached or already being rendered for
    // another in-flight rebuild resolves with no fresh work, so skipping the
    // yield there avoids piling needless setTimeout(0) delay onto a mostly-
    // or fully-cached rebuild (see getOrRenderTile() for why a fresh one
    // needs the yield at all).
    const alreadyHandled = tileCache.has(key) || tileRenderInFlight.has(key);
    tileKeys.push(key);
    tilePromises.push(getOrRenderTile(tx, ty, ref));
    tileOffsets.push({ x: tx * TILE_SIZE - x0, y: ty * TILE_SIZE - y0 });
    if (!alreadyHandled && i < tileCoords.length - 1) await new Promise(r => setTimeout(r, 0));
  }
  const tileBitmaps = await Promise.all(tilePromises);
  evictExcessTiles(new Set(tileKeys));
  if (myGeneration !== viewRebuildGeneration) return false; // superseded mid-flight - cached tiles stay cached either way

  // Each tile bitmap above is a CACHED, reused object, but
  // compositeCropOnWorker() always transfers its bitmaps list to the worker,
  // which would detach/consume the originals - so assembly gets disposable
  // clones instead. createImageBitmap() on an existing ImageBitmap makes an
  // independent copy without the main thread doing a synchronous pixel copy
  // itself (same reasoning as the non-capped-plate path in
  // getPlateCropCanvas() below already relies on).
  const tileClones = await Promise.all(tileBitmaps.map(b => createImageBitmap(b)));
  if (myGeneration !== viewRebuildGeneration) { tileClones.forEach(b => b.close()); return false; }
  const layers = tileOffsets.map(o => ({ isComposite: true, x: o.x, y: o.y }));
  const composited = await compositeCropOnWorker(cw, ch, layers, tileClones, state.rotation);
  if (myGeneration !== viewRebuildGeneration) { composited.close(); return false; } // superseded mid-flight
  const canvas = $("mainCanvas");
  canvas.width = composited.width; canvas.height = composited.height;
  canvas.getContext("2d").drawImage(composited, 0, 0);
  composited.close();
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
// A single reusable worker handles the trapping-check and "load as
// selection" jobs below (see crop-worker.js) - these cache state
// (trapCache) on whichever worker instance ran the analysis, so they always
// target this one specific worker, correlating requests/responses by an
// incrementing job id.
const cropWorker = new Worker("crop-worker.js");
let cropWorkerNextJobId = 1;
const cropWorkerPending = new Map();
function handleCropWorkerMessage(e) {
  const { jobId, bitmap, bitmapA, bitmapB, pairs, overviewBitmap, worstExample, neighborCount, riskCount, exampleX, exampleY, neighbors } = e.data;
  const pending = cropWorkerPending.get(jobId);
  cropWorkerPending.delete(jobId);
  if (!pending) return;
  if (pairs) pending.resolve({ pairs, overviewBitmap, worstExample });
  else if (bitmapA) pending.resolve({ bitmapA, bitmapB });
  else if (neighborCount !== undefined) pending.resolve({ bitmap, riskCount, neighborCount, exampleX, exampleY, neighbors });
  else pending.resolve(bitmap);
}
cropWorker.onmessage = handleCropWorkerMessage;

// The per-pixel re-tint job (the default, type-less message crop-worker.js
// handles) is the dominant cost of a deep-zoom crop rebuild on a heavy job -
// measured at ~1.7s wall-clock for a single ~7000x7000 region with several
// safety-capped plates, run one plate at a time on the one worker above.
// That's what made panning on a heavy file never really feel like Photoshop:
// no amount of margin/debounce tuning helps once a single rebuild itself
// takes over a second. Unlike the trap/edge jobs, a tint job is fully
// self-contained (every input it needs travels in the message itself, no
// reliance on trapCache or any other state left on a specific worker
// instance) - so, unlike cropWorker above, these can be spread across a
// small pool of extra worker instances and genuinely run in parallel on
// separate cores instead of queuing up behind each other on one thread.
// cropWorker itself is included in the pool (it's an identical script, just
// also used for trap/edge jobs), so nothing is left idle on a one-plate job.
const TINT_POOL_EXTRA = Math.max(0, Math.min(4, (navigator.hardwareConcurrency || 4) - 1));
const tintWorkerPool = [cropWorker];
for (let i = 0; i < TINT_POOL_EXTRA; i++) {
  const w = new Worker("crop-worker.js");
  w.onmessage = handleCropWorkerMessage;
  tintWorkerPool.push(w);
}
let tintWorkerRoundRobin = 0;
function tintCropOnWorker(cw, ch, vx0, vx1, vy0, vy1, srcW, x0, rgb, grayRows) {
  return new Promise((resolve) => {
    const jobId = cropWorkerNextJobId++;
    cropWorkerPending.set(jobId, { resolve });
    const worker = tintWorkerPool[tintWorkerRoundRobin % tintWorkerPool.length];
    tintWorkerRoundRobin++;
    worker.postMessage(
      { jobId, cw, ch, vx0, vx1, vy0, vy1, srcW, x0, rgb, grayRows },
      [grayRows.buffer]
    );
  });
}

// Blends every visible plate's cropped bitmap (see getPlateCropCanvas below,
// which now always hands back an ImageBitmap) plus the rotation into one
// final image, entirely on a worker - see the "composite" job in
// crop-worker.js for why: after tintCropOnWorker() above spread the per-plate
// re-tint work across the pool, the synchronous multiply-blend of several
// huge canvases back on the main thread (plus the final draw onto the real
// mainCanvas) turned out to cost as much as that fetch step, so it's the
// other half of the same stutter. Self-contained like a tint job, so this can
// land on any pool worker too, not just cropWorker.
function compositeCropOnWorker(cw, ch, layers, bitmaps, rotation) {
  return new Promise((resolve) => {
    const jobId = cropWorkerNextJobId++;
    cropWorkerPending.set(jobId, { resolve });
    const worker = tintWorkerPool[tintWorkerRoundRobin % tintWorkerPool.length];
    tintWorkerRoundRobin++;
    worker.postMessage(
      { jobId, type: "composite", cw, ch, rotation, layers, bitmaps },
      bitmaps
    );
  });
}

// Boundary of a plate's actual ink, for the "load as selection" overlay
// below - see buildEdgeBitmaps() in crop-worker.js. Takes an already-built
// ImageBitmap (transferable, zero-copy) so the worker does the rotation draw
// and the alpha-channel readback, not the main thread.
function computeSelectionEdgeBitmaps(bitmap, rotation, threshold) {
  return new Promise((resolve) => {
    const jobId = cropWorkerNextJobId++;
    cropWorkerPending.set(jobId, { resolve });
    cropWorker.postMessage(
      { jobId, type: "edge", bitmap, rotation, threshold },
      [bitmap]
    );
  });
}

// Trapping check - see analyzeTrapping()/boxDilate() in crop-worker.js and
// runTrapCheck() below for the full picture.
function computeTrapAnalysis(w, h, ids, bitmaps, toleranceMm, refDpi, refDownsampleRatio) {
  return new Promise((resolve) => {
    const jobId = cropWorkerNextJobId++;
    cropWorkerPending.set(jobId, { resolve });
    cropWorker.postMessage(
      { jobId, type: "trap-analyze", w, h, ids, bitmaps, toleranceMm, refDpi, refDownsampleRatio },
      bitmaps
    );
  });
}
// All of one plate's own risk zones, combined - selecting a plate (the same
// Ctrl/Cmd+click as the Photoshop-style selection) is how the user checks
// whether THAT plate is trapped against its neighbors, so there's no
// separate per-pair UI to drive this - see updateTrapHighlightForSelection().
function computeTrapPlateHighlight(id) {
  return new Promise((resolve) => {
    const jobId = cropWorkerNextJobId++;
    cropWorkerPending.set(jobId, { resolve });
    cropWorker.postMessage({ jobId, type: "trap-plate", id });
  });
}

// Photoshop-style "load channel as selection": Ctrl/Cmd+clicking a plate's
// swatch (see renderLayerList()) traces the boundary of that plate's actual
// ink and shows it as an animated marching-ants outline on top of the
// canvas - not just a bounding box, the real contour of where that
// color/separation prints, exactly like Cmd+clicking a channel thumbnail in
// Photoshop's Channels panel.
//
// Reuses whatever canvas/bitmap the real composite is already built from
// (plate.workLayerCanvas in whole-file mode, the same getPlateCropCanvas()
// call rebuildCropContent() uses in deep-zoom crop mode) so the outline is
// automatically pixel-for-pixel aligned with what's on screen - no separate
// coordinate math to get wrong. Rotation and the alpha-channel readback
// happen inside the worker (see buildEdgeBitmaps() in crop-worker.js), not
// here, so this never does a synchronous getImageData() on a huge canvas on
// the main thread. selectionUpdateToken guards against two overlapping calls
// (e.g. the user flips plates again before the worker round-trip for the
// first one lands) the same way viewRebuildGeneration guards the main
// content rebuilds.
let selectionUpdateToken = 0;
let selectionAnimTimer = null;
async function updateSelectionOverlay() {
  const overlay = $("selectionOverlayCanvas");
  const myToken = ++selectionUpdateToken;
  clearInterval(selectionAnimTimer);
  selectionAnimTimer = null;

  const plate = state.selectionPlateId ? plateById(state.selectionPlateId) : null;
  if (!plate) { overlay.style.display = "none"; return; }

  let src;
  if (state.cropMode) {
    const { x0, y0, x1, y1 } = state.cropBounds;
    src = await getPlateCropCanvas(plate, x0, y0, x1 - x0, y1 - y0);
  } else {
    src = plate.workLayerCanvas;
  }
  if (myToken !== selectionUpdateToken) return; // superseded mid-flight

  const bitmap = await createImageBitmap(src);
  if (myToken !== selectionUpdateToken) { bitmap.close(); return; }

  const { bitmapA, bitmapB } = await computeSelectionEdgeBitmaps(bitmap, state.rotation, 10);
  if (myToken !== selectionUpdateToken) return; // superseded while awaiting the worker

  const w = bitmapA.width, h = bitmapA.height;
  overlay.width = w; overlay.height = h;
  const octx = overlay.getContext("2d");
  let showingA = true;
  octx.drawImage(bitmapA, 0, 0);
  overlay.style.display = "block";
  selectionAnimTimer = setInterval(() => {
    showingA = !showingA;
    octx.clearRect(0, 0, w, h);
    octx.drawImage(showingA ? bitmapA : bitmapB, 0, 0);
  }, 200);
}

/* ---- Trapping check ----
   Finds plate pairs whose ink comes close to touching without ever actually
   overlapping - a corridor of bare substrate that real press misregistration
   can turn into a visible gap or color fringe at the seam. See
   analyzeTrapping()/boxDilate() in crop-worker.js for the actual algorithm;
   this is the main-thread side: building per-plate bitmaps to hand the
   worker, and showing back whatever it finds. */
const TRAP_TOLERANCE_MM = 0.25; // default trap/registration tolerance - the one number to tune if a job needs a tighter or looser check
const TRAP_ANALYSIS_MAX_PIXELS = 16_000_000; // keeps a huge job's check bounded in time/memory, at a modest precision cost
const TRAP_MAX_PLATES = 30; // the pairwise bitmask math below needs plate count to fit well under 32 bits

// The analysis itself runs once, in whole-file (unrotated) pixel space -
// recoloring, reordering, toggling visibility, rotating or zooming never
// change which pixels have ink, so a result stays valid for the lifetime of
// the loaded job and never needs recomputing on its own. Only the ON-SCREEN
// overlay needs rotation/crop-mode awareness: mainCanvas bakes rotation into
// its own pixel content in whole-file mode (see rebuildWholeFileContent())
// and holds something else entirely in deep-zoom crop mode, but this
// overlay is always built unrotated - so it's only drawn when the view is
// back in plain whole-file orientation, via refreshTrapOverlayVisibility()
// (hooked into applyTransform(), which runs on every pan/zoom/rotate/mode
// change already).
let trapOverviewBitmap = null;
let trapPlateBitmap = null; // the selected plate's own combined risk zones, or null for the overview
let trapCommonW = 0, trapCommonH = 0; // whole-file composite size these bitmaps represent, for upscaling + overlay sizing
let trapAnalysisW = 0, trapAnalysisH = 0; // the (possibly downsampled) resolution the worker actually analyzed at - needed to scale an example pixel location back up to trapCommonW/H space
let trapRunToken = 0;
let trapPlateHighlightToken = 0;
let trapHasRun = false;
let trapPlateNeighbors = []; // per-neighbor example locations for the currently-selected plate - see "trap-plate" in crop-worker.js
let trapLocationIndex = 0; // which flagged location "Show me where" shows next

function resetTrapCheck() {
  trapRunToken++; // invalidate any run still in flight
  trapPlateHighlightToken++;
  if (trapOverviewBitmap) trapOverviewBitmap.close();
  if (trapPlateBitmap) trapPlateBitmap.close();
  trapOverviewBitmap = null;
  trapPlateBitmap = null;
  trapCommonW = 0; trapCommonH = 0;
  trapAnalysisW = 0; trapAnalysisH = 0;
  trapHasRun = false;
  trapPlateNeighbors = [];
  trapLocationIndex = 0;
  state.trapResults = [];
  $("trapStatus").textContent = "Not run yet.";
  refreshTrapOverlayVisibility();
  refreshTrapLocateButton();
}

// The list of jumpable flagged locations for whatever's currently showing -
// every pair for the overview, or just this plate's own neighbors once one
// is selected - each entry already carries an exampleX/exampleY in the
// worker's analysis-pixel space (see analyzeTrapping()/the "trap-plate"
// handler in crop-worker.js).
function currentTrapLocations() {
  return state.selectionPlateId ? trapPlateNeighbors : state.trapResults;
}

// Shows/hides and labels the "Show me where" button - an explicit, repeatable
// way to actually see a flagged spot on demand (not just once, automatically,
// right after running the check or selecting a plate), since a real job can
// have many flagged locations scattered across a large, repeated layout.
function refreshTrapLocateButton() {
  const btn = $("btnTrapLocate");
  if (!btn) return;
  const locations = currentTrapLocations();
  if (!trapHasRun || locations.length === 0) {
    btn.style.display = "none";
    return;
  }
  btn.style.display = "block";
  if (trapLocationIndex >= locations.length) trapLocationIndex = 0;
  btn.textContent = locations.length === 1
    ? "Show me where"
    : `Show me where (${trapLocationIndex + 1}/${locations.length})`;
}

$("btnTrapLocate").addEventListener("click", async () => {
  const locations = currentTrapLocations();
  if (locations.length === 0 || !trapAnalysisW) return;
  const loc = locations[trapLocationIndex % locations.length];
  trapLocationIndex = (trapLocationIndex + 1) % locations.length; // next click shows the next one
  refreshTrapLocateButton();
  // On a heavy/capped file the rebuild this triggers isn't instant - disabling
  // the button for its duration gives a clear "this registered, hang on"
  // instead of looking unresponsive (which otherwise invites a second/third
  // click while the first is still in flight; navigateToTrapLocation() also
  // guards against that directly in case something else triggers it meanwhile).
  const btn = $("btnTrapLocate");
  btn.disabled = true;
  try {
    await navigateToTrapLocation(
      loc.exampleX * (trapCommonW / trapAnalysisW),
      loc.exampleY * (trapCommonH / trapAnalysisH)
    );
  } finally {
    btn.disabled = false;
  }
});

// "How do I find where the trapping is missing" - jumps the view straight to
// a concrete flagged spot instead of leaving the operator to hunt across a
// potentially huge, repeated multi-up layout for a highlight that may well
// be off the current screen entirely. (commonX, commonY) is a point in
// trapCommonW/H pixel space, which - per the comment above - is exactly
// mainCanvas's own local pixel space in whole-file mode, so this is the same
// pan/scale math applyTransform()'s fit-to-window branch and the "Fit"
// button (see $("zoomFit")) already use.
const TRAP_NAV_REAL_ZOOM = 1.5; // a close, deliberately-zoomed-in look at the flagged spot (150% of true file pixels)
let trapNavToken = 0;
async function navigateToTrapLocation(commonX, commonY) {
  const myToken = ++trapNavToken;
  if (state.cropMode) await switchViewMode(rebuildWholeFileContent);
  if (myToken !== trapNavToken) return; // a newer navigation started while this one was switching view modes
  const stageRect = stage.getBoundingClientRect();
  state.scale = clamp(TRAP_NAV_REAL_ZOOM * state.cropScale, 0.02, 400);
  state.panX = stageRect.width / 2 - commonX * state.scale;
  state.panY = stageRect.height / 2 - commonY * state.scale;
  applyTransform();
  scheduleCropEvaluation();
}

function drawTrapBitmap(bitmap) {
  const overlay = $("trapOverlayCanvas");
  if (!bitmap || state.rotation !== 0) { overlay.style.display = "none"; return; }
  // In crop mode mainCanvas only shows a native-resolution sub-region of the
  // file (state.cropBounds, in true file pixels), not the whole-file space
  // the bitmap was analyzed in - so instead of hiding the overlay entirely
  // here (which is what made "Show me where" navigate you to a flagged spot
  // and then show nothing explaining why, since navigating zooms in close
  // enough that a heavy/capped job almost always re-enters crop mode right
  // after), crop the bitmap to whatever part of it falls inside the current
  // crop window and stretch just that piece to fill the overlay - same idea
  // as the whole-file upscale below, with an extra crop step first.
  const ref = state.plates[0];
  if (state.cropMode) {
    if (!ref || !trapAnalysisW || !trapAnalysisH || !state.cropBounds) { overlay.style.display = "none"; return; }
    const fx = trapAnalysisW / ref.width, fy = trapAnalysisH / ref.height;
    const { x0, y0, x1, y1 } = state.cropBounds;
    const sx0 = clamp(x0 * fx, 0, bitmap.width), sy0 = clamp(y0 * fy, 0, bitmap.height);
    const sx1 = clamp(x1 * fx, 0, bitmap.width), sy1 = clamp(y1 * fy, 0, bitmap.height);
    const sw = sx1 - sx0, sh = sy1 - sy0;
    if (sw <= 0 || sh <= 0) { overlay.style.display = "none"; return; } // nothing flagged inside the current crop window
    overlay.width = x1 - x0; overlay.height = y1 - y0;
    overlay.getContext("2d").drawImage(bitmap, sx0, sy0, sw, sh, 0, 0, overlay.width, overlay.height);
    overlay.style.display = "block";
    return;
  }
  overlay.width = trapCommonW; overlay.height = trapCommonH;
  overlay.getContext("2d").drawImage(bitmap, 0, 0, trapCommonW, trapCommonH); // upscales if the analysis ran downsampled
  overlay.style.display = "block";
}
function refreshTrapOverlayVisibility() {
  drawTrapBitmap(state.selectionPlateId ? trapPlateBitmap : trapOverviewBitmap);
}

// Any option it finds should just show up directly - no pair-by-pair list to
// click through. Running the check immediately reveals every risk zone found
// (the combined overview); selecting a single plate (the same Ctrl/Cmd+click
// used for the Photoshop-style selection - see renderLayerList()) narrows
// that down to just the zones involving that one plate, answering "is this
// plate trapped or not" directly from the same gesture.
async function runTrapCheck() {
  const myToken = ++trapRunToken;
  const statusEl = $("trapStatus"), btn = $("btnCheckTrapping");
  if (trapOverviewBitmap) trapOverviewBitmap.close();
  if (trapPlateBitmap) trapPlateBitmap.close();
  trapOverviewBitmap = null; trapPlateBitmap = null;
  state.trapResults = [];
  trapPlateNeighbors = [];
  trapLocationIndex = 0;
  trapHasRun = false;
  refreshTrapOverlayVisibility();
  refreshTrapLocateButton();

  let eligible = state.plates.filter(p => !p.isComposite && p.colorKind !== "varnish");
  if (eligible.length < 2) {
    statusEl.textContent = "Needs at least two color plates to check.";
    return;
  }
  if (eligible.length > TRAP_MAX_PLATES) eligible = eligible.slice(0, TRAP_MAX_PLATES);

  statusEl.textContent = "Checking…";
  btn.disabled = true;
  try {
    const commonW = Math.max(...eligible.map(p => p.workLayerCanvas.width));
    const commonH = Math.max(...eligible.map(p => p.workLayerCanvas.height));
    const analysisScale = Math.min(1, Math.sqrt(TRAP_ANALYSIS_MAX_PIXELS / (commonW * commonH)));
    const w = Math.max(1, Math.round(commonW * analysisScale));
    const h = Math.max(1, Math.round(commonH * analysisScale));

    const bitmaps = [];
    for (const plate of eligible) {
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const dw = Math.round(plate.workLayerCanvas.width * analysisScale);
      const dh = Math.round(plate.workLayerCanvas.height * analysisScale);
      c.getContext("2d").drawImage(plate.workLayerCanvas, 0, 0, dw, dh);
      bitmaps.push(await createImageBitmap(c));
    }
    if (myToken !== trapRunToken) { bitmaps.forEach(b => b.close()); return; }

    const ref = eligible[0];
    const refDownsampleRatio = (ref.workLayerCanvas.width / ref.width) * analysisScale;
    const refDpi = ref.dpi || 300;

    const { pairs, overviewBitmap, worstExample } = await computeTrapAnalysis(
      w, h, eligible.map(p => p.id), bitmaps, TRAP_TOLERANCE_MM, refDpi, refDownsampleRatio
    );
    if (myToken !== trapRunToken) { overviewBitmap.close(); return; }

    trapCommonW = commonW; trapCommonH = commonH;
    trapAnalysisW = w; trapAnalysisH = h;
    trapOverviewBitmap = overviewBitmap;
    state.trapResults = pairs;
    trapHasRun = true;
    if (state.selectionPlateId) await updateTrapHighlightForSelection();
    else refreshTrapOverlayVisibility();
    statusEl.textContent = describeTrapStatus();
    refreshTrapLocateButton();
    // Jump straight to a real example of the worst flagged risk, rather than
    // leaving the operator to hunt for a highlight that may be nowhere near
    // the current view - directly answers "where is the missing trapping".
    // "Show me where" (above) lets them step through every other one too.
    if (!state.selectionPlateId && worstExample && worstExample.x >= 0) {
      await navigateToTrapLocation(worstExample.x * (commonW / w), worstExample.y * (commonH / h));
    }
  } finally {
    if (myToken === trapRunToken) btn.disabled = false;
  }
}

// Status line reflects whichever view is currently showing: the overall
// count with nothing selected, or just-this-plate's standing once a plate
// is selected - same information the overlay itself is showing, in words.
function describeTrapStatus() {
  if (!trapHasRun) return "Not run yet.";
  if (state.selectionPlateId) {
    const plate = plateById(state.selectionPlateId);
    const name = plate ? plate.name : "This plate";
    const n = state.trapResults.filter(p => p.idA === state.selectionPlateId || p.idB === state.selectionPlateId).length;
    return n
      ? `${name}: trapping risk with ${n} other plate${n === 1 ? "" : "s"}.`
      : `${name}: no trapping risk found.`;
  }
  return state.trapResults.length
    ? `${state.trapResults.length} plate pair${state.trapResults.length === 1 ? "" : "s"} with a trapping risk.`
    : "No trapping risk found.";
}

// Called whenever state.selectionPlateId changes (see renderLayerList()) so
// the same Ctrl/Cmd+click that loads a plate's selection also answers
// whether that plate is properly trapped against its neighbors.
async function updateTrapHighlightForSelection() {
  if (!trapHasRun) return;
  if (!state.selectionPlateId) {
    trapPlateNeighbors = [];
    trapLocationIndex = 0;
    if ($("trapStatus")) $("trapStatus").textContent = describeTrapStatus();
    refreshTrapOverlayVisibility();
    refreshTrapLocateButton();
    return;
  }
  const myToken = ++trapPlateHighlightToken;
  const id = state.selectionPlateId;
  const result = await computeTrapPlateHighlight(id);
  if (myToken !== trapPlateHighlightToken) { if (result.bitmap) result.bitmap.close(); return; }
  if (trapPlateBitmap) trapPlateBitmap.close();
  trapPlateBitmap = result.bitmap; // null if the worker's cache no longer matches this job - falls back to hidden
  trapPlateNeighbors = result.neighbors || [];
  trapLocationIndex = 0;
  refreshTrapOverlayVisibility();
  if ($("trapStatus")) $("trapStatus").textContent = describeTrapStatus();
  refreshTrapLocateButton();
  // Same "jump to a concrete example" treatment as the overview (see
  // runTrapCheck()) - selecting a plate that does have risk should show
  // where, not just confirm that it has some. "Show me where" (above) steps
  // through the rest of this plate's own flagged neighbors too.
  if (result.exampleX >= 0 && trapAnalysisW) {
    await navigateToTrapLocation(
      result.exampleX * (trapCommonW / trapAnalysisW),
      result.exampleY * (trapCommonH / trapAnalysisH)
    );
  }
}

$("btnCheckTrapping").addEventListener("click", runTrapCheck);

// Always returns an ImageBitmap (a transferable, so a caller compositing
// several of these - see rebuildCropContent()/buildViewportComposite() -
// can hand them straight to a worker with no further copying). The
// non-capped and composite branches are synchronous-fast (one GPU crop, or a
// handful of bulk TypedArray row copies) - createImageBitmap() on them still
// returns a Promise, same as the worker branch below, so every caller must
// await this regardless of which branch it takes; there's no cheap
// fast-path shortcut to skip that.
async function getPlateCropCanvas(plate, x0, y0, cw, ch) {
  if (!plate.safetyCapped) {
    return createImageBitmap(plate.layerCanvas, x0, y0, cw, ch);
  }
  const srcW = plate.width, srcH = plate.height;
  // the part of [x0,x0+cw) that actually falls inside the source plate
  const vx0 = Math.max(0, -x0), vx1 = Math.min(cw, srcW - x0);
  if (vx1 <= vx0) {
    const blank = document.createElement("canvas");
    blank.width = cw; blank.height = ch;
    return createImageBitmap(blank); // crop is entirely off the plate - leave transparent
  }
  const vy0 = Math.max(0, -y0), vy1 = Math.min(ch, srcH - y0);

  if (plate.isComposite) {
    const imgData = new ImageData(cw, ch);
    const out32 = new Uint32Array(imgData.data.buffer);
    const src = plate.fullRgba, src32 = new Uint32Array(src.buffer, src.byteOffset, src.length / 4);
    for (let y = vy0; y < vy1; y++) {
      const srcRow = (y0 + y) * srcW + x0, dRow = y * cw;
      out32.set(src32.subarray(srcRow + vx0, srcRow + vx1), dRow + vx0);
    }
    return createImageBitmap(imgData);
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
  // raw canvas drag is actively in progress: switchViewMode() below
  // recenters the view on the viewport's position at the START of this
  // call, but a real drag keeps moving the mouse while that rebuild is
  // running, so by the time it finishes and applies that recentering, the
  // already-queued mousemove events for the mouse's further travel get
  // applied on top of it - this is what looked like the view freezing for
  // the rebuild's duration and then jumping once it caught up, rather than
  // it happening at the start. scheduleCropEvaluation() is called again on
  // mouseup so the crop bounds still get evaluated once the drag actually
  // ends.
  //
  // Scrollbar dragging is deliberately NOT included in this guard (it used
  // to be) - a raw canvas drag moves the view by real, bounded screen-mouse
  // distance each tick, but a scrollbar thumb maps the WHOLE document onto a
  // short track, so on a huge ("heavy") file even a brisk, ordinary drag can
  // jump many thousands of file pixels in a single mousemove tick - far
  // beyond the loaded crop region's margin almost immediately. With this
  // guard blocking every rebuild until mouseup, mainCanvas just sat wherever
  // it was (empty past its own edge, for most of the drag) while the
  // scrollbar thumb kept moving - exactly the reported "sliding the bar, the
  // image is not stopping there, it lost its place" on heavy files. Letting
  // evaluateCropMode() run during a scrollbar drag is safe now: overlapping
  // rebuilds are already resolved by viewRebuildGeneration (an older,
  // superseded rebuild just no-ops instead of clobbering a newer one - see
  // rebuildCropContent()), and switchViewMode() already preserves whatever
  // further panning happened while its own rebuild was in flight (see its
  // own comment) - so each catch-up rebuild keeps the content tracking the
  // thumb instead of leaving it stale until release.
  //
  // wheelPanning is the same guard for a trackpad/wheel pan (see
  // markWheelPanActive()) - that gesture never touches the `panning` flag
  // above (which is click-and-drag only), so without this a rebuild could
  // still kick off mid-swipe and freeze the view/cursor until it finished.
  if (panning || wheelPanning) return;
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
    // Require a real buffer on every side, not just technically-still-inside -
    // waiting until the viewport has fully exited the loaded region means the
    // very next rebuild starts only once there's nothing left to show, so the
    // user sees the gap while it computes. Requiring at least half a
    // viewport's worth of margin left on each side means a rebuild kicks off
    // (see below) WHILE the current region can still cover the screen,
    // giving it a head start to finish before the old margin actually runs
    // out under ordinary panning speed - the periodic scrollbar catch-up
    // timer and this same check firing again shortly after still cover a
    // faster pan that outruns even this head start.
    const bufX = Math.max(1, viewW) * 0.5, bufY = Math.max(1, viewH) * 0.5;
    const safelyInside = vb.x0 - state.cropBounds.x0 >= bufX && state.cropBounds.x1 - vb.x1 >= bufX &&
      vb.y0 - state.cropBounds.y0 >= bufY && state.cropBounds.y1 - vb.y1 >= bufY;
    if (safelyInside) return;
  }
  const ref = state.plates[0];
  const cx = (vb.x0 + vb.x1) / 2, cy = (vb.y0 + vb.y1) / 2;
  const MARGIN = 3; // build bigger than the viewport so minor panning doesn't immediately re-trigger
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
  const panXAtStart = state.panX, panYAtStart = state.panY;
  // Capture the exact file-space point currently shown at the stage's
  // center, using screenToFilePixels() (already correct under the OLD
  // pan/scale/rotation/mirror/cropOrigin/cropScale, since nothing below has
  // touched them yet) - this is the anchor the recenter below will restore,
  // rather than assuming the new canvas's own geometric center is that same
  // point (see the comment at the recenter for why that assumption broke).
  const anchor = screenToFilePixels(stageRect.left + stageRect.width / 2, stageRect.top + stageRect.height / 2);
  // rebuildFn (rebuildCropContent/rebuildWholeFileContent) bumps
  // viewRebuildGeneration as its own first, synchronous statement, before
  // this call ever awaits anything - so the value it holds right after is
  // this call's own generation number, with no other switchViewMode call
  // able to have started in between.
  const myGeneration = viewRebuildGeneration + 1;
  const applied = await rebuildFn();
  if (applied === false) return;
  // A second evaluateCropMode() debounce can fire (continued wheel/scrollbar
  // panning keeps resetting it, and a slow rebuild gives it time to land)
  // while this call's rebuildFn() above is still awaiting - starting a
  // second, overlapping switchViewMode() for a newer region. Both calls'
  // rebuildFn()s are protected from clobbering CONTENT by this same
  // generation counter (see rebuildCropContent()), but without this check
  // the pan/scale recenter below is not: whichever call happened to finish
  // LAST got to overwrite state.panX/panY/scale, even if it was the OLDER
  // (now-superseded) one - producing a large, incoherent jump away from
  // wherever the newer call had already correctly placed the view. Only the
  // most-recently-STARTED call (viewRebuildGeneration still equal to the
  // generation it assigned itself) is allowed to perform this write; an
  // older one just quietly leaves whatever the newer call already applied.
  if (viewRebuildGeneration !== myGeneration) return;
  const canvas = $("mainCanvas");
  // A scrollbar or canvas drag can start WHILE the await above is pending -
  // its handlers write state.panX/panY directly, live, with no lock on them -
  // and if this recenter below just overwrote those with a fresh center-of-
  // viewport value, it would silently wipe out that drag the instant this
  // call resolves, even though the drag itself was already correct. That's
  // exactly what looked like the view "losing its place" mid-drag. So any
  // net pan change since this call started is preserved on top of the
  // recenter instead of being discarded - a no-op when nothing panned during
  // the await, same as before.
  const liveDeltaX = state.panX - panXAtStart, liveDeltaY = state.panY - panYAtStart;
  // keep scale/cropScale (the real on-screen pixel zoom) constant across the
  // switch - this ratio was previously inverted, which made the view jump to
  // a wildly different zoom level (and therefore a different-looking patch
  // of the file) every time panning crossed into/out of/between crop regions
  state.scale = clamp(oldScale * (state.cropScale / oldCropScale), 0.02, 400);
  // Re-solve pan so `anchor` (the file point at stage-center before this
  // call started) lands back at stage-center under the NEW canvas/
  // cropOrigin/cropScale/rotation - instead of assuming the new canvas's
  // own geometric center is that point. That assumption only holds when
  // evaluateCropMode()'s intended crop region (centered on the viewport)
  // wasn't clamped against a file edge; near an edge the clamped crop's
  // true center is a different file point than the viewport's actual
  // center, so the old formula centered the view on the wrong spot - a
  // visible snap to a different position, repeating every time a rebuild
  // happened near an edge rather than just once.
  const ux = (anchor.x - state.cropOrigin.x) / state.cropScale;
  const uy = (anchor.y - state.cropOrigin.y) / state.cropScale;
  const { x: clx, y: cly } = rotateLocal(ux, uy, canvas.width, canvas.height, state.rotation);
  const extraX = state.mirrored ? canvas.width * state.scale : 0;
  const targetSx = stageRect.width / 2, targetSy = stageRect.height / 2;
  state.panX = (state.mirrored ? targetSx - extraX + clx * state.scale : targetSx - clx * state.scale) + liveDeltaX;
  state.panY = targetSy - cly * state.scale + liveDeltaY;
  applyTransform();
  if (state.selectionPlateId) updateSelectionOverlay();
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

async function buildViewportComposite() {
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
  const visiblePlates = state.order.map(plateById).filter(p => p.visible);
  const bitmaps = await Promise.all(visiblePlates.map(p => getPlateCropCanvas(p, x0, y0, cw, ch)));
  const layers = visiblePlates.map(p => ({ isComposite: !!p.isComposite }));
  const composited = await compositeCropOnWorker(cw, ch, layers, bitmaps, state.rotation);
  const out = document.createElement("canvas");
  out.width = composited.width; out.height = composited.height;
  out.getContext("2d").drawImage(composited, 0, 0);
  composited.close();
  return state.mirrored ? mirrorCanvas(out) : out;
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
  const transform = `translate(${state.panX + extraX}px, ${state.panY}px) scale(${sx}, ${state.scale})`;
  canvas.style.transform = transform;
  canvas.style.transformOrigin = "0 0";
  // the selection overlay (see updateSelectionOverlay()) is pixel-for-pixel
  // aligned with mainCanvas's own content, so it only ever needs this same
  // CSS transform copied over - never its own pan/zoom/mirror math
  const overlay = $("selectionOverlayCanvas");
  overlay.style.transform = transform;
  overlay.style.transformOrigin = "0 0";
  // same deal for the trapping-check overlay, which is only ever shown (see
  // refreshTrapOverlayVisibility()) when it's known to share mainCanvas's
  // current size - whole-file mode, unrotated
  const trapOverlay = $("trapOverlayCanvas");
  trapOverlay.style.transform = transform;
  trapOverlay.style.transformOrigin = "0 0";
  refreshTrapOverlayVisibility();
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
  if (!$("compareOverlay").classList.contains("hidden")) drawCompare();
});

/* ---- zoom / pan ---- */
// Clamp range is wide enough to cover both whole-file mode (where 100% is
// relative to a downsampled canvas) and deep-zoom crop mode (where 100% is
// exactly 1 screen px per real file px) without the two disagreeing at the
// moment they switch.
const MAX_SCALE = 400;
$("zoomIn").addEventListener("click", () => { state.scale = clamp((state.scale || 1) * 1.25, 0.02, MAX_SCALE); applyTransform(); scheduleCropEvaluation(); });
$("zoomOut").addEventListener("click", () => { state.scale = clamp((state.scale || 1) / 1.25, 0.02, MAX_SCALE); applyTransform(); scheduleCropEvaluation(); });
$("zoomFit").addEventListener("click", async () => {
  // "Fit" must show the WHOLE document - but if currently in crop mode,
  // mainCanvas is just a small region, not the whole file, so computing the
  // fit scale against ITS size (applyTransform()'s state.scale==null branch
  // just uses canvas.width/height directly) produced a wrong, too-zoomed-in
  // scale. That wrong scale then fed evaluateCropMode() into deciding to
  // stay in (or re-enter) crop mode again, so repeated clicks cycled
  // through a series of still-wrong partial zooms instead of landing on
  // the real fit in one click. Leaving crop mode first, then computing fit
  // against the real whole-file canvas, fixes that in one shot.
  //
  // Fencing off any crop rebuild already in flight (e.g. one the debounced
  // evaluateCropMode() kicked off just before this click, now slower to
  // resolve now that it fetches/composites per-tile instead of in one shot)
  // has to happen UNCONDITIONALLY, before the state.cropMode check below -
  // that rebuild hasn't necessarily resolved yet, so state.cropMode can
  // still read false here even though it's about to flip true. In that case
  // the branch below is skipped entirely (nothing to leave, as far as this
  // click can tell) and NOTHING bumps viewRebuildGeneration, so the stale
  // rebuild's own staleness check never trips - it finishes after this
  // click, sets state.cropMode/cropBounds/scale from its own old pending
  // region, and silently clobbers the fit that just ran.
  viewRebuildGeneration++;
  if (state.cropMode) await switchViewMode(rebuildWholeFileContent);
  state.scale = null;
  applyTransform();
  scheduleCropEvaluation();
});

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

// Classify each wheel event as "pan", "zoom", or "ignore". Trusting
// e.ctrlKey on every single event isn't reliable: a Mac trackpad's own
// pinch-gesture recognizer can misreport ctrlKey=true on a single isolated
// tick in the middle of an otherwise plain two-finger pan/scroll (natural
// finger-spread drift), which made a plain downward drag intermittently
// jump into a zoom - the view "not dragging properly" when scrolling down.
// A real pinch (or a literal held-Ctrl + wheel) always shows up as a *run*
// of several consecutive ctrlKey=true events in quick succession, never
// just one - so require WHEEL_ZOOM_CONFIRM_TICKS consecutive ctrlKey=true
// events (within WHEEL_GESTURE_GAP_MS of each other) before actually
// committing to zoom. A lone stray tick is swallowed as a no-op ("ignore")
// instead of being guessed as either pan or zoom, since its deltaX/deltaY
// aren't meaningful as a pan nudge either. A gap longer than
// WHEEL_GESTURE_GAP_MS between events means a new physical gesture, so the
// streak resets and re-confirms from scratch.
const WHEEL_GESTURE_GAP_MS = 120;
const WHEEL_ZOOM_CONFIRM_TICKS = 2;
let wheelCtrlStreak = 0;
let wheelLastTime = 0;
function classifyWheelEvent(e) {
  const now = performance.now();
  if (now - wheelLastTime > WHEEL_GESTURE_GAP_MS) wheelCtrlStreak = 0;
  wheelLastTime = now;
  if (!e.ctrlKey) { wheelCtrlStreak = 0; return "pan"; }
  wheelCtrlStreak++;
  return wheelCtrlStreak >= WHEEL_ZOOM_CONFIRM_TICKS ? "zoom" : "ignore";
}

// evaluateCropMode()'s own "if (panning) return" guard only covers a raw
// click-and-drag (the `panning` flag below, set between mousedown/mouseup) -
// it says nothing about an ongoing trackpad/wheel pan, which never touches
// that flag. scheduleCropEvaluation()'s 180ms debounce only protects against
// re-triggering on every single wheel tick; during a long continuous
// two-finger swipe, any natural lull longer than 180ms between delta ticks
// (common mid-swipe, not just at the start/end) let a full deep-zoom crop
// rebuild kick off *while the user was still actively scrolling* - freezing
// the view (and the whole app's cursor, since the rebuild's main-thread
// orchestration blocks the event loop) for a second or more before it
// caught up, instead of only ever rebuilding once the pan actually stops.
// markWheelPanActive() mirrors what mouseup already does for click-drag:
// suppress rebuilds for as long as wheel ticks keep arriving, and only run
// the catch-up evaluation once a real pause (WHEEL_PAN_IDLE_MS) shows the
// gesture has actually ended.
const WHEEL_PAN_IDLE_MS = 200;
let wheelPanning = false;
let wheelPanIdleTimer = null;
function markWheelPanActive() {
  wheelPanning = true;
  clearTimeout(wheelPanIdleTimer);
  wheelPanIdleTimer = setTimeout(() => {
    wheelPanning = false;
    scheduleCropEvaluation();
  }, WHEEL_PAN_IDLE_MS);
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
  const wheelKind = classifyWheelEvent(e);
  if (wheelKind === "ignore") return;
  if (wheelKind === "pan") {
    state.panX -= e.deltaX; state.panY -= e.deltaY;
    applyTransform();
    markWheelPanActive();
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

// Forward counterpart of unrotateLocal() above - maps a pre-rotation
// (file-orientation) crop-local point to its position in the
// rotation-baked canvas, i.e. exactly undoes unrotateLocal(). canvasW/
// canvasH are the ALREADY-ROTATED canvas's own dimensions (post
// rotateCanvas()), same as unrotateLocal() takes - used by switchViewMode()
// to re-anchor the view on a known file point after a mode switch.
function rotateLocal(ux, uy, canvasW, canvasH, rotation) {
  switch (rotation) {
    case 90: return { x: canvasW - uy, y: ux };
    case 180: return { x: canvasW - ux, y: canvasH - uy };
    case 270: return { x: uy, y: canvasH - ux };
    default: return { x: ux, y: uy };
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
// scheduleCropEvaluation()'s 180ms debounce only fires once movement actually
// pauses - fine for a raw canvas drag (bounded, real-mouse-speed movement),
// but a long, genuinely continuous scrollbar drag (no gap ever reaching
// 180ms) could otherwise never catch up until mouseup, on a heavy file
// leaving the content stale/empty for the whole drag (see evaluateCropMode()'s
// comment on why scrollbar dragging doesn't block it anymore). This runs a
// steady, independent catch-up alongside that debounce so a heavy file's
// content keeps tracking the thumb even during one uninterrupted drag.
let scrollbarCatchupTimer = null;
function startScrollbarCatchup() {
  stopScrollbarCatchup();
  evaluateCropMode(); // a head start right away, before the first interval tick
  scrollbarCatchupTimer = setInterval(evaluateCropMode, 120);
}
function stopScrollbarCatchup() {
  if (scrollbarCatchupTimer) { clearInterval(scrollbarCatchupTimer); scrollbarCatchupTimer = null; }
}
$("scrollbarThumbH").addEventListener("mousedown", (e) => {
  e.preventDefault(); e.stopPropagation();
  scrollbarHDragging = true; scrollbarLastPos = e.clientX;
  $("scrollbarThumbH").classList.add("active");
  startScrollbarCatchup();
});
$("scrollbarThumbV").addEventListener("mousedown", (e) => {
  e.preventDefault(); e.stopPropagation();
  scrollbarVDragging = true; scrollbarLastPos = e.clientY;
  $("scrollbarThumbV").classList.add("active");
  startScrollbarCatchup();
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
  stopScrollbarCatchup();
  $("scrollbarThumbH").classList.remove("active");
  $("scrollbarThumbV").classList.remove("active");
  scheduleCropEvaluation(); // catch up on anything skipped while dragging
});

$("rulerUnitBtn").addEventListener("click", () => {
  state.rulerUnit = state.rulerUnit === "mm" ? "in" : "mm";
  $("rulerUnitBtn").textContent = state.rulerUnit;
  drawRulerBars();
  syncProofWidthField();
  syncKnownRepeatWidthField();
  updateProofDimensionLabels();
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
  (await buildViewportComposite()).toBlob(async (blob) => {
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
  (await buildViewportComposite()).toBlob(async (blob) => {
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
  const sizeSettings = loadProofSizeSettings();
  const parsedDpi = parseJpegDpi(bytes);
  // Prefer, in order: this job's remembered last-used DPI (so re-opening a
  // proof for the same job doesn't need re-entering it every time this
  // session or the next), then the proof's own embedded resolution, then
  // the common 300dpi default - all three are just a STARTING guess; "Known
  // repeat width" below, once set for this job, always wins once the image
  // has actually loaded (see applyKnownRepeatWidthIfSet()).
  $("proofDpi").value = sizeSettings.lastDpi || (parsedDpi ? Math.round(parsedDpi.x) : 300);
  syncKnownRepeatWidthField();

  const img = new Image();
  img.onload = () => {
    state.compare.jpegImg = img;
    state.compare.jpegOffsetX = 0;
    state.compare.jpegOffsetY = 0;
    state.compare.viewScale = null; // re-fit the view itself to the window on a fresh open
    if (!applyKnownRepeatWidthIfSet()) recomputeProofScale();
    $("compareOverlay").classList.remove("hidden");
    $("compareSlider").value = 0;
    state.compare.mode = "slider";
    drawCompare();
  };
  img.src = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
}

// Remembers proof-sizing choices per job (same localStorage pattern as the
// checklist above) across both re-opening Compare for the same job later in
// this session and relaunching the app entirely. "Known repeat width" is an
// explicit, job-level ground truth the operator sets once (e.g. from the
// job spec) that bypasses DPI math entirely for every proof opened for this
// job from then on; "last used DPI" is just whatever was last typed into
// the DPI field, remembered so it doesn't need retyping every time.
function proofSizeStorageKey() { return "tiffcheck_proofsize_" + state.jobName; }
function loadProofSizeSettings() {
  try { return JSON.parse(localStorage.getItem(proofSizeStorageKey())) || {}; } catch (e) { return {}; } // corrupt/missing data - just start fresh
}
function saveProofSizeSettings(partial) {
  try { localStorage.setItem(proofSizeStorageKey(), JSON.stringify(Object.assign(loadProofSizeSettings(), partial))); }
  catch (e) { /* localStorage unavailable (private browsing, quota) - still works, just won't persist */ }
}
function syncKnownRepeatWidthField() {
  $("knownRepeatWidthUnit").textContent = state.rulerUnit;
  if (document.activeElement === $("knownRepeatWidth")) return; // don't fight the operator's own typing
  const widthIn = loadProofSizeSettings().knownRepeatWidthIn;
  const display = widthIn ? (state.rulerUnit === "in" ? widthIn : widthIn * 25.4) : null;
  $("knownRepeatWidth").value = display ? Math.round(display * 100) / 100 : "";
}
// Stored and applied in real-world inches, independent of any DPI - the
// whole point of this field is to sidestep DPI/metadata confusion entirely,
// same reasoning as the per-proof Width field below, just remembered at the
// job level instead of reset for every newly-opened proof.
$("knownRepeatWidth").addEventListener("input", () => {
  const raw = +$("knownRepeatWidth").value;
  if (!(raw > 0)) { saveProofSizeSettings({ knownRepeatWidthIn: null }); return; }
  saveProofSizeSettings({ knownRepeatWidthIn: state.rulerUnit === "in" ? raw : raw / 25.4 });
  applyKnownRepeatWidthIfSet();
});
function applyKnownRepeatWidthIfSet() {
  const img = state.compare.jpegImg;
  const jobDpi = state.plates[0] && state.plates[0].dpi;
  const widthIn = loadProofSizeSettings().knownRepeatWidthIn;
  if (!img || !jobDpi || !(widthIn > 0)) return false;
  state.compare.jpegScale = (widthIn * jobDpi) / img.naturalWidth;
  drawCompare();
  syncProofWidthField();
  return true;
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

// the TIFF job is usually step-and-repeat (many copies tiled across the
// plate) but the JPEG proof from the press/customer is usually a single-up
// shot of one repeat - so the proof needs to be dragged/scaled into place
// over one repeat before blink/slider comparison means anything.
function drawJpegLayer(ctx) {
  const img = state.compare.jpegImg;
  if (!img) return;
  // draw at the proof's own real pixel size (not stretched to the composite's
  // size) - the TIFF job is step-and-repeat and the proof is a single-up
  // shot of one repeat, so they are never the same size, and stretching one
  // to fill the other is exactly what made it impossible to align them
  ctx.save();
  ctx.translate(state.compare.jpegOffsetX, state.compare.jpegOffsetY);
  ctx.scale(state.compare.jpegScale, state.compare.jpegScale);
  ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight);
  ctx.restore();
}

function drawCompare() {
  const canvas = $("compareCanvas");
  // the comparison is always against the whole job, never just whatever
  // sub-region deep-zoom crop mode happens to have on screen right now
  const main = state.cropMode ? buildWholeFileComposite().canvas : $("mainCanvas");
  // Setting .width/.height clears and reallocates the canvas's backing
  // buffer even when the value doesn't actually change - on a heavy job this
  // canvas is full job resolution (thousands of pixels per side), so doing
  // that on every single drag event added a real, pointless cost on top of
  // the unavoidable redraw below. The proof's own position/scale never
  // change this canvas's size, only its content, so skip the reset whenever
  // the size already matches.
  if (canvas.width !== main.width || canvas.height !== main.height) {
    canvas.width = main.width; canvas.height = main.height;
  }
  const ctx = canvas.getContext("2d");
  const img = state.compare.jpegImg;

  if (state.compare.mode === "blink") {
    if (state.compare.blinkShowJpeg && img) {
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      drawJpegLayer(ctx);
    } else {
      drawMainMirrorAware(ctx, canvas.width, canvas.height, main);
    }
  } else {
    drawMainMirrorAware(ctx, canvas.width, canvas.height, main);
    if (img) {
      ctx.globalAlpha = (+$("compareSlider").value) / 100;
      drawJpegLayer(ctx);
      ctx.globalAlpha = 1;
    }
  }
  applyCompareViewTransform();
}

// Zoom/pan of the compare *view* itself - separate from jpegScale/jpegOffset
// above, which move/resize the proof image within the comparison. Same
// translate+scale-from-origin pattern as the main viewer's applyTransform(),
// so detail can be inspected here the same way, without affecting Position
// Proof at all.
const COMPARE_MAX_SCALE = 40;
function applyCompareViewTransform() {
  const canvas = $("compareCanvas");
  const stageEl = $("compareStage");
  if (!canvas.width || !stageEl.clientWidth) return;
  if (state.compare.viewScale == null) {
    const fitScale = Math.min(stageEl.clientWidth / canvas.width, stageEl.clientHeight / canvas.height, 1) * 0.96;
    state.compare.viewScale = fitScale > 0 ? fitScale : 1;
    state.compare.viewPanX = (stageEl.clientWidth - canvas.width * state.compare.viewScale) / 2;
    state.compare.viewPanY = (stageEl.clientHeight - canvas.height * state.compare.viewScale) / 2;
  }
  canvas.style.transform = `translate(${state.compare.viewPanX}px, ${state.compare.viewPanY}px) scale(${state.compare.viewScale})`;
  canvas.style.transformOrigin = "0 0";
  $("compareZoomLabel").textContent = Math.round(state.compare.viewScale * 100) + "%";
  updateProofResizeHandle();
}
$("compareZoomIn").addEventListener("click", () => { state.compare.viewScale = clamp((state.compare.viewScale || 1) * 1.25, 0.02, COMPARE_MAX_SCALE); applyCompareViewTransform(); });
$("compareZoomOut").addEventListener("click", () => { state.compare.viewScale = clamp((state.compare.viewScale || 1) / 1.25, 0.02, COMPARE_MAX_SCALE); applyCompareViewTransform(); });
$("compareZoomFit").addEventListener("click", () => { state.compare.viewScale = null; applyCompareViewTransform(); });
window.addEventListener("resize", () => { if (!$("compareOverlay").classList.contains("hidden") && state.compare.viewScale == null) applyCompareViewTransform(); });

// A visible, draggable handle at the proof's bottom-right corner - an
// explicit, unambiguous way to resize it by mouse (the top-left corner
// stays put), alongside Ctrl+scroll and the DPI/Width fields.
function updateProofResizeHandle() {
  const handle = $("proofResizeHandle");
  const img = state.compare.jpegImg;
  // updateProofDimensionLabels() has its own identical not-positioning/no-
  // image guard, so it always needs to run regardless of which branch below
  // returns - called first so the early return just below it can't skip it.
  updateProofDimensionLabels();
  if (!state.compare.positioning || !img) { handle.classList.add("hidden"); return; }
  const canvas = $("compareCanvas");
  const stageRect = $("compareStage").getBoundingClientRect();
  const canvasRect = canvas.getBoundingClientRect();
  const k = canvas.width ? canvasRect.width / canvas.width : 1; // canvas px -> screen px
  const cornerCanvasX = state.compare.jpegOffsetX + img.naturalWidth * state.compare.jpegScale;
  const cornerCanvasY = state.compare.jpegOffsetY + img.naturalHeight * state.compare.jpegScale;
  const screenX = canvasRect.left + cornerCanvasX * k, screenY = canvasRect.top + cornerCanvasY * k;
  handle.classList.remove("hidden");
  handle.style.left = (screenX - stageRect.left) + "px";
  handle.style.top = (screenY - stageRect.top) + "px";
}

// Live width/height readouts along the proof's own top and left edges while
// positioning - lets the real-world size be read at a glance (and watched
// update) during a drag, instead of only via the Width field above, which
// isn't visible without looking away from the image.
function updateProofDimensionLabels() {
  const wLabel = $("proofWidthLabel"), hLabel = $("proofHeightLabel");
  const img = state.compare.jpegImg;
  if (!state.compare.positioning || !img) {
    wLabel.classList.add("hidden");
    hLabel.classList.add("hidden");
    return;
  }
  const canvas = $("compareCanvas");
  const stageRect = $("compareStage").getBoundingClientRect();
  const canvasRect = canvas.getBoundingClientRect();
  const k = canvas.width ? canvasRect.width / canvas.width : 1;
  const leftCanvasX = state.compare.jpegOffsetX, topCanvasY = state.compare.jpegOffsetY;
  const rightCanvasX = leftCanvasX + img.naturalWidth * state.compare.jpegScale;
  const bottomCanvasY = topCanvasY + img.naturalHeight * state.compare.jpegScale;
  const screenLeft = canvasRect.left + leftCanvasX * k, screenRight = canvasRect.left + rightCanvasX * k;
  const screenTop = canvasRect.top + topCanvasY * k, screenBottom = canvasRect.top + bottomCanvasY * k;

  const widthDisplay = fileUnitsToDisplay(img.naturalWidth * state.compare.jpegScale);
  const heightDisplay = fileUnitsToDisplay(img.naturalHeight * state.compare.jpegScale);
  const unit = state.rulerUnit;

  wLabel.classList.remove("hidden");
  wLabel.textContent = (Math.round(widthDisplay * 100) / 100) + " " + unit;
  wLabel.style.left = ((screenLeft + screenRight) / 2 - stageRect.left) + "px";
  wLabel.style.top = (screenTop - stageRect.top - 14) + "px"; // just above the top edge

  hLabel.classList.remove("hidden");
  hLabel.textContent = (Math.round(heightDisplay * 100) / 100) + " " + unit;
  hLabel.style.left = (screenLeft - stageRect.left - 14) + "px"; // just left of the left edge
  hLabel.style.top = ((screenTop + screenBottom) / 2 - stageRect.top) + "px";
}

// Resizing or moving the proof both redraw the whole comparison canvas (full
// job resolution on a heavy job) on every mousemove - and the browser can
// deliver mousemove far faster than one of those redraws takes. Without any
// throttling, a fast drag just piles up events faster than they can be
// drawn: the proof visibly lags behind the cursor, then "catches up" through
// a burst of queued redraws once the drag pauses - exactly the "not smooth"
// feel. Collapsing to at most one redraw per animation frame, always using
// the latest cursor position (or, for the move drag below, the SUM of every
// delta since the last frame - not just the latest one, since those are
// relative, not absolute), keeps it tracking the mouse at the display's own
// rate and drops the stale, pointless redraws instead of queuing them.
let proofDragRaf = null, proofDragPendingFn = null;
function scheduleProofDragUpdate(fn) {
  proofDragPendingFn = fn;
  if (proofDragRaf) return;
  proofDragRaf = requestAnimationFrame(() => {
    proofDragRaf = null;
    const run = proofDragPendingFn;
    proofDragPendingFn = null;
    if (run) run();
  });
}

// Snapping for the resize drag below: makes it easy to land the corner
// exactly on (a) the whole composite's own edges - typically wanted when
// one repeat should match the full plate - and (b) a real printed object
// near the cursor in the underlying TIFF composite (the corner/"eye"
// registration marks a prepress operator actually lines proofs up against
// are exactly this - small, isolated dark marks right near where a corner
// gets dragged to). Samples a small window of the composite's own pixels
// (never the proof JPEG - that stays on a separate canvas, drawn only into
// compareCanvas, so this never touches tainted/cross-origin image data)
// around the candidate corner, looking for the nearest column/row that
// contains ink within reach, independently on each axis.
const PROOF_SNAP_TOLERANCE_SCREEN_PX = 8;
const PROOF_SNAP_INK_THRESHOLD = 235; // out of 255 average RGB - anything noticeably darker than white paper
function sampleNearestInkEdge(ctx, canvasX, canvasY, canvasW, canvasH, toleranceCanvasPx) {
  const x0 = clamp(Math.round(canvasX - toleranceCanvasPx), 0, canvasW - 1);
  const x1 = clamp(Math.round(canvasX + toleranceCanvasPx), 0, canvasW - 1);
  const y0 = clamp(Math.round(canvasY - toleranceCanvasPx), 0, canvasH - 1);
  const y1 = clamp(Math.round(canvasY + toleranceCanvasPx), 0, canvasH - 1);
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  if (w <= 0 || h <= 0) return { x: null, y: null };
  let data;
  try { data = ctx.getImageData(x0, y0, w, h).data; } catch (e) { return { x: null, y: null }; } // nothing to sample against - just skip snapping
  const isInk = (i) => (data[i] + data[i + 1] + data[i + 2]) / 3 < PROOF_SNAP_INK_THRESHOLD;
  let bestX = null, bestXDist = Infinity;
  for (let cx = 0; cx < w; cx++) {
    let anyInk = false;
    for (let cy = 0; cy < h && !anyInk; cy++) anyInk = isInk((cy * w + cx) * 4);
    if (!anyInk) continue;
    const dist = Math.abs((x0 + cx) - canvasX);
    if (dist < bestXDist) { bestXDist = dist; bestX = x0 + cx; }
  }
  let bestY = null, bestYDist = Infinity;
  for (let cy = 0; cy < h; cy++) {
    let anyInk = false;
    for (let cx = 0; cx < w && !anyInk; cx++) anyInk = isInk((cy * w + cx) * 4);
    if (!anyInk) continue;
    const dist = Math.abs((y0 + cy) - canvasY);
    if (dist < bestYDist) { bestYDist = dist; bestY = y0 + cy; }
  }
  return { x: bestX, y: bestY };
}
// Picks whichever candidate (the composite's own two edges, 0 and max, plus
// an optional detected ink-edge position) is closest to value, as long as
// it's within tolerance - otherwise value passes through unsnapped.
function snapToNearestCandidate(value, maxValue, toleranceCanvasPx, inkCandidate) {
  let best = value, bestDist = toleranceCanvasPx, snapped = false;
  for (const c of [0, maxValue, inkCandidate]) {
    if (c == null) continue;
    const d = Math.abs(c - value);
    if (d <= bestDist) { bestDist = d; best = c; snapped = true; }
  }
  return { value: best, snapped };
}

let proofResizing = false;
$("proofResizeHandle").addEventListener("mousedown", (e) => {
  e.preventDefault(); // same stray-text-selection issue as the main canvas drag
  e.stopPropagation(); // don't also start a whole-proof move drag
  proofResizing = true;
});
window.addEventListener("mousemove", (e) => {
  if (!proofResizing) return;
  const clientX = e.clientX, clientY = e.clientY;
  scheduleProofDragUpdate(() => {
    const img = state.compare.jpegImg;
    const canvas = $("compareCanvas");
    const rect = canvas.getBoundingClientRect();
    if (!img || !rect.width) return;
    const k = canvas.width / rect.width;
    // new size = distance from the (fixed) top-left anchor to the cursor,
    // in the proof's own native pixels, keeping its aspect ratio
    let canvasX = (clientX - rect.left) * k, canvasY = (clientY - rect.top) * k;
    const toleranceCanvasPx = Math.min(PROOF_SNAP_TOLERANCE_SCREEN_PX * k, 120);
    const main = state.cropMode ? buildWholeFileComposite().canvas : $("mainCanvas");
    const ink = sampleNearestInkEdge(main.getContext("2d"), canvasX, canvasY, main.width, main.height, toleranceCanvasPx);
    const snapX = snapToNearestCandidate(canvasX, main.width, toleranceCanvasPx, ink.x);
    const snapY = snapToNearestCandidate(canvasY, main.height, toleranceCanvasPx, ink.y);
    canvasX = snapX.value; canvasY = snapY.value;
    $("proofResizeHandle").classList.toggle("snapped", snapX.snapped || snapY.snapped);
    const wScale = (canvasX - state.compare.jpegOffsetX) / img.naturalWidth;
    const hScale = (canvasY - state.compare.jpegOffsetY) / img.naturalHeight;
    const newScale = (wScale + hScale) / 2; // average the two axes so a slightly diagonal drag still scales uniformly
    if (newScale > 0.02) {
      state.compare.jpegScale = clamp(newScale, 0.02, 40);
      drawCompare();
      syncProofWidthField();
    }
  });
});
window.addEventListener("mouseup", () => { proofResizing = false; $("proofResizeHandle").classList.remove("snapped"); });

$("compareSlider").addEventListener("input", () => { state.compare.mode = "slider"; drawCompare(); });
$("compareCanvas").addEventListener("click", () => {
  if (state.compare.positioning) return; // a plain click while positioning is just the end of a drag
  if (compareViewMoved) { compareViewMoved = false; return; } // just finished panning the view, not a real click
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
$("compareCanvas").addEventListener("mousedown", (e) => {
  if (state.compare.positioning) return; // the proof-drag listener below handles this case
  e.preventDefault(); // same stray-text-selection issue as the main canvas drag
  compareViewDragging = true;
  compareViewMoved = false;
  compareViewLastX = e.clientX; compareViewLastY = e.clientY;
  $("compareCanvas").classList.add("panning");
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
window.addEventListener("mouseup", () => { compareViewDragging = false; $("compareCanvas").classList.remove("panning"); });
window.addEventListener("keydown", (e) => {
  if (e.code === "Space" && !$("compareOverlay").classList.contains("hidden")) {
    e.preventDefault();
    state.compare.mode = "blink";
    state.compare.blinkShowJpeg = !state.compare.blinkShowJpeg;
    drawCompare();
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

$("compareClose").addEventListener("click", () => {
  $("compareOverlay").classList.add("hidden");
  stopAutoBlink();
});

$("btnPositionProof").addEventListener("click", () => {
  state.compare.positioning = !state.compare.positioning;
  $("btnPositionProof").classList.toggle("active", state.compare.positioning);
  $("compareCanvas").classList.toggle("positioning", state.compare.positioning);
  updateProofResizeHandle();
});
function recomputeProofScale() {
  const jobDpi = state.plates[0] && state.plates[0].dpi;
  const proofDpi = +$("proofDpi").value;
  state.compare.jpegScale = (jobDpi && proofDpi > 0) ? jobDpi / proofDpi : 1;
  drawCompare();
  syncProofWidthField();
}
$("proofDpi").addEventListener("input", () => {
  const v = +$("proofDpi").value;
  if (v > 0) saveProofSizeSettings({ lastDpi: Math.round(v) });
  recomputeProofScale();
});

// A second, DPI-free way to size the proof: type its real-world width
// directly (e.g. "70mm" if that's the repeat's known width from the job
// spec). This sidesteps DPI/metadata entirely - useful since a JPEG's or
// TIFF's embedded resolution tag can be wrong or use an unexpected unit,
// which no amount of DPI-field math can fix. Keeps whatever offset/position
// is already set; only the scale changes.
function currentProofWidthFileUnits() {
  const img = state.compare.jpegImg;
  return img ? img.naturalWidth * state.compare.jpegScale : 0;
}
function fileUnitsToDisplay(filePx) {
  const jobDpi = state.plates[0] && state.plates[0].dpi;
  if (!jobDpi) return filePx;
  const inches = filePx / jobDpi;
  return state.rulerUnit === "in" ? inches : inches * 25.4;
}
function displayToFileUnits(value) {
  const jobDpi = state.plates[0] && state.plates[0].dpi;
  if (!jobDpi) return value;
  const inches = state.rulerUnit === "in" ? value : value / 25.4;
  return inches * jobDpi;
}
function syncProofWidthField() {
  $("proofWidthUnit").textContent = state.rulerUnit;
  const w = fileUnitsToDisplay(currentProofWidthFileUnits());
  if (document.activeElement !== $("proofWidthField")) {
    $("proofWidthField").value = w ? (Math.round(w * 100) / 100) : "";
  }
}
$("proofWidthField").addEventListener("input", () => {
  const img = state.compare.jpegImg;
  const widthFilePx = displayToFileUnits(+$("proofWidthField").value);
  if (!img || !(widthFilePx > 0)) return;
  state.compare.jpegScale = widthFilePx / img.naturalWidth;
  drawCompare();
});

$("btnResetProofPosition").addEventListener("click", () => {
  state.compare.jpegOffsetX = 0; state.compare.jpegOffsetY = 0;
  if (!applyKnownRepeatWidthIfSet()) recomputeProofScale();
});

// DPI-based scaling needs a correct dpi on both sides - when that's not
// available/trustworthy, this is a simple fallback that just scales the
// proof to fit inside the same window as the composite (not physically
// accurate, but gets it roughly the right size to align by eye, then
// Position Proof can nudge/scale it further from there).
$("btnFitProof").addEventListener("click", () => {
  const img = state.compare.jpegImg;
  const canvas = $("compareCanvas");
  if (!img || !canvas.width) return;
  const fitScale = Math.min(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight);
  state.compare.jpegScale = fitScale;
  state.compare.jpegOffsetX = (canvas.width - img.naturalWidth * fitScale) / 2;
  state.compare.jpegOffsetY = (canvas.height - img.naturalHeight * fitScale) / 2;
  drawCompare();
  syncProofWidthField();
});

let proofDragging = false, proofLastX = 0, proofLastY = 0;
let proofDragPendingDx = 0, proofDragPendingDy = 0;
$("compareCanvas").addEventListener("mousedown", (e) => {
  if (!state.compare.positioning) return;
  e.preventDefault(); // same stray-text-selection issue as the main canvas drag
  proofDragging = true;
  proofLastX = e.clientX; proofLastY = e.clientY;
});
window.addEventListener("mousemove", (e) => {
  if (!proofDragging) return;
  // accumulate every event's delta since the last applied frame - not just
  // the latest one, since these are RELATIVE moves (unlike the resize
  // handler above, which works from an absolute cursor position) - see
  // scheduleProofDragUpdate()'s own comment
  proofDragPendingDx += e.clientX - proofLastX;
  proofDragPendingDy += e.clientY - proofLastY;
  proofLastX = e.clientX; proofLastY = e.clientY;
  scheduleProofDragUpdate(() => {
    // the comparison canvas is shown scaled to fit the window (max-width/height:100%),
    // so convert screen-pixel drag distance into the canvas's own pixel units
    const canvas = $("compareCanvas");
    const rect = canvas.getBoundingClientRect();
    const k = rect.width ? canvas.width / rect.width : 1;
    state.compare.jpegOffsetX += proofDragPendingDx * k;
    state.compare.jpegOffsetY += proofDragPendingDy * k;
    proofDragPendingDx = 0; proofDragPendingDy = 0;
    drawCompare();
  });
});
window.addEventListener("mouseup", () => { proofDragging = false; });
$("compareCanvas").addEventListener("wheel", (e) => {
  if (!state.compare.positioning) {
    // not positioning the proof - the wheel zooms/pans the *view* instead,
    // same ctrlKey convention as everywhere else (pinch/Ctrl+wheel = zoom,
    // anything else = pan), anchored on the cursor like the main viewer
    if (compareViewDragging) return;
    e.preventDefault();
    const canvas = $("compareCanvas");
    const wheelKind = classifyWheelEvent(e);
    if (wheelKind === "ignore") return;
    if (wheelKind === "pan") {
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
  const wheelKind2 = classifyWheelEvent(e);
  if (wheelKind2 === "ignore") return;
  if (wheelKind2 === "pan") {
    // plain two-finger scroll nudges the proof's position instead of its
    // size - same ctrlKey convention as the main canvas (pinch/Ctrl+wheel
    // = resize, anything else = move)
    const canvas = $("compareCanvas");
    const rect = canvas.getBoundingClientRect();
    const k = rect.width ? canvas.width / rect.width : 1;
    state.compare.jpegOffsetX -= e.deltaX * k;
    state.compare.jpegOffsetY -= e.deltaY * k;
    drawCompare();
    return;
  }
  const factor = e.deltaY < 0 ? 1.05 : 1 / 1.05;
  state.compare.jpegScale = clamp(state.compare.jpegScale * factor, 0.05, 20);
  drawCompare();
  syncProofWidthField();
}, { passive: false });
