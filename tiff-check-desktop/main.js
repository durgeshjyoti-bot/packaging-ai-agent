const { app, BrowserWindow, ipcMain, dialog, shell } = require("electron");
const path = require("path");
const fs = require("fs/promises");
const http = require("http");
const crypto = require("crypto");

const JOB_EXTENSIONS = new Set([".tif", ".tiff", ".jpg", ".jpeg", ".json"]);
// Submissions to the local QC Approval Hub that couldn't reach it (the shop
// PC is sometimes offline) are queued here and retried - kept outside any
// job folder since it's cross-job, and survives app restarts.
const PENDING_DIR = path.join(app.getPath("userData"), "pending-approvals");

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    icon: path.join(__dirname, "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.loadFile(path.join(__dirname, "renderer", "index.html"));
}

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// recursively collects every TIFF/JPEG/JSON file under a folder (one level
// of subfolders is common for job exports; this also handles flat folders)
async function listJobFiles(rootDir) {
  const out = [];
  async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "QC Reports") continue; // don't re-ingest our own output
        await walk(full);
      } else if (JOB_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        const stat = await fs.stat(full);
        out.push({ name: entry.name, path: full, size: stat.size });
      }
    }
  }
  await walk(rootDir);
  return out;
}

ipcMain.handle("choose-job-folder", async () => {
  const result = await dialog.showOpenDialog({ properties: ["openDirectory"] });
  if (result.canceled || !result.filePaths.length) return null;
  const folderPath = result.filePaths[0];
  const files = await listJobFiles(folderPath);
  return { folderPath, folderName: path.basename(folderPath), files };
});

// Picking a whole folder pulls in everything under it, which is right for a
// real job - but checking just one or two plates (a quick spot-check, or a
// re-send that only touched a couple of separations) doesn't need a folder
// at all. This lets the operator multi-select individual TIFF/JPEG/JSON
// files directly instead of being forced to point at their containing
// folder first.
ipcMain.handle("choose-job-files", async () => {
  const result = await dialog.showOpenDialog({
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "TIFF plates / JPEG proof / saved colors", extensions: ["tif", "tiff", "jpg", "jpeg", "json"] }]
  });
  if (result.canceled || !result.filePaths.length) return null;
  const files = [];
  for (const filePath of result.filePaths) {
    const stat = await fs.stat(filePath);
    files.push({ name: path.basename(filePath), path: filePath, size: stat.size });
  }
  // Reports/saved colors still need a folder to live in (see save-report-
  // file below) - the folder the picked files actually sit in, same as if
  // that folder had been chosen directly.
  const folderPath = path.dirname(result.filePaths[0]);
  return { folderPath, folderName: path.basename(folderPath), files };
});

ipcMain.handle("read-file", async (_evt, filePath) => {
  const buf = await fs.readFile(filePath);
  return new Uint8Array(buf);
});

ipcMain.handle("choose-json-file", async (_evt, startDir) => {
  const result = await dialog.showOpenDialog({
    defaultPath: startDir,
    filters: [{ name: "Saved colors", extensions: ["json"] }],
    properties: ["openFile"]
  });
  if (result.canceled || !result.filePaths.length) return null;
  const filePath = result.filePaths[0];
  const text = await fs.readFile(filePath, "utf8");
  return { path: filePath, text };
});

// Saves straight into <jobFolder>/QC Reports/<operator>/<filename> - created
// automatically, so there is a real, per-operator, job-wise folder on disk
// instead of a browser download with no fixed home.
ipcMain.handle("save-report-file", async (_evt, { jobFolderPath, operatorName, filename, data, isText }) => {
  const safeOperator = (operatorName || "unassigned").replace(/[^a-z0-9 _-]+/gi, "_").trim() || "unassigned";
  const dir = path.join(jobFolderPath, "QC Reports", safeOperator);
  await fs.mkdir(dir, { recursive: true });
  const fullPath = path.join(dir, filename);
  if (isText) {
    await fs.writeFile(fullPath, data, "utf8");
  } else {
    await fs.writeFile(fullPath, Buffer.from(data));
  }
  return fullPath;
});

ipcMain.handle("reveal-in-folder", async (_evt, filePath) => {
  shell.showItemInFolder(filePath);
});

// Posts JSON to the hub (host:port, no scheme) and resolves with its parsed
// response, or rejects - used both for a live submit and for retrying
// anything queued while the hub was unreachable. A short timeout matters
// here: without one, a submit against a hub that's simply offline right
// now would hang for the OS's full TCP timeout (often a minute or more)
// instead of falling back to the local queue promptly.
// 15s, not 4s - both callers send a full snapshot image as base64, which on
// a real shop-floor Wi-Fi connection (not loopback) can take longer than a
// few seconds, especially for a large multi-plate job's full-resolution
// composite; a too-short timeout here looks identical to "hub is down" even
// though the hub is fine and the upload would have finished given more time.
function postJson(hostPort, urlPath, payload, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const [hostname, portStr] = hostPort.split(":");
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    const req = http.request({
      hostname, port: portStr ? parseInt(portStr, 10) : 4848, path: urlPath, method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": body.length },
      timeout: timeoutMs
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { resolve({}); }
        } else {
          reject(new Error("hub returned " + res.statusCode));
        }
      });
    });
    req.on("timeout", () => req.destroy(new Error("hub request timed out")));
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

// Submits a snapshot for approval; if the hub can't be reached right now
// (network down, hub PC off), queues it to disk instead of losing it, so
// it can be retried automatically once connectivity is back.
ipcMain.handle("submit-for-approval", async (_evt, { hubAddress, jobName, operatorName, notes, imageData }) => {
  const imageBase64 = Buffer.from(imageData).toString("base64");
  try {
    const result = await postJson(hubAddress, "/api/requests", { jobName, operatorName, notes, imageBase64 });
    return { ok: true, queued: false, id: result.id };
  } catch (err) {
    await fs.mkdir(PENDING_DIR, { recursive: true });
    const id = crypto.randomUUID();
    await fs.writeFile(
      path.join(PENDING_DIR, id + ".json"),
      JSON.stringify({ jobName, operatorName, notes, imageBase64, queuedAt: new Date().toISOString() }),
      "utf8"
    );
    return { ok: true, queued: true, queueError: err.message };
  }
});

// Retries every queued submission against the hub; call this periodically
// (and on app start) from the renderer. Successfully-sent items are removed
// from the queue; anything still unreachable is left for next time.
ipcMain.handle("flush-pending-approvals", async (_evt, { hubAddress }) => {
  let files;
  try { files = await fs.readdir(PENDING_DIR); } catch { return { flushed: 0, remaining: 0 }; }
  const jsonFiles = files.filter((f) => f.endsWith(".json"));
  let flushed = 0, lastError = null;
  for (const f of jsonFiles) {
    const full = path.join(PENDING_DIR, f);
    try {
      const payload = JSON.parse(await fs.readFile(full, "utf8"));
      await postJson(hubAddress, "/api/requests", payload);
      await fs.unlink(full);
      flushed++;
    } catch (err) {
      // still unreachable (or this one item failed) - leave it queued, but
      // keep the real reason so it's not just a silent, unexplained retry
      lastError = err.message;
    }
  }
  const remaining = jsonFiles.length - flushed;
  return { flushed, remaining, lastError };
});

ipcMain.handle("pending-approval-count", async () => {
  try { return (await fs.readdir(PENDING_DIR)).filter((f) => f.endsWith(".json")).length; } catch { return 0; }
});
