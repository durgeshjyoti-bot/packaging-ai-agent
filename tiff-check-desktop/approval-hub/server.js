"use strict";
// TIFF Plate Checker - QC Approval Hub
//
// A tiny, dependency-free HTTP server meant to run on one always-on PC on
// the local network. The engraving department's TIFF Plate Checker app
// submits a snapshot here for approval; the prepress team opens /approve
// on any browser on the same network to approve/deny it; management opens
// /dashboard for a read-only view of how much is coming through and how
// much of it has issues. No internet access is used or required anywhere
// in this server - it only needs to be reachable on the local Wi-Fi/LAN.
//
// Run with:  node server.js            (defaults to port 4848)
//            PORT=5000 node server.js  (custom port)

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 4848;
const DATA_DIR = path.join(__dirname, "data");
const SNAPSHOT_DIR = path.join(DATA_DIR, "snapshots");
const DB_FILE = path.join(DATA_DIR, "requests.json");
const CONFIG_FILE = path.join(__dirname, "config.json");

fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });

function loadConfig() {
  const defaults = {
    approverNames: ["Prepress 1", "Prepress 2", "Prepress 3"],
    bossNames: ["Boss 1", "Boss 2"]
  };
  try {
    return { ...defaults, ...JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")) };
  } catch {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(defaults, null, 2));
    return defaults;
  }
}

// Requests are appended/rewritten as one JSON array. Shop-floor volume is
// low (dozens/day, not thousands), so a single file with an in-process
// write queue is simple and durable enough - no real database needed.
let writeQueue = Promise.resolve();
function loadRequests() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, "utf8")); } catch { return []; }
}
function saveRequests(list) {
  writeQueue = writeQueue.then(() => new Promise((resolve, reject) => {
    const tmp = DB_FILE + ".tmp";
    fs.writeFile(tmp, JSON.stringify(list, null, 2), (err) => {
      if (err) return reject(err);
      fs.rename(tmp, DB_FILE, (err2) => err2 ? reject(err2) : resolve());
    });
  }));
  return writeQueue;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limitBytes) { reject(new Error("payload too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function serveFile(res, filePath, contentType) {
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end("Not found"); return; }
    res.writeHead(200, { "Content-Type": contentType });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const parts = url.pathname.split("/").filter(Boolean);

  try {
    // ---- static pages ----
    if (req.method === "GET" && url.pathname === "/") return serveFile(res, path.join(__dirname, "public", "index.html"), "text/html; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/approve") return serveFile(res, path.join(__dirname, "public", "approve.html"), "text/html; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/dashboard") return serveFile(res, path.join(__dirname, "public", "dashboard.html"), "text/html; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/app.css") return serveFile(res, path.join(__dirname, "public", "app.css"), "text/css; charset=utf-8");

    // ---- config (approver/boss names shown in the UI) ----
    if (req.method === "GET" && url.pathname === "/api/config") {
      return sendJson(res, 200, loadConfig());
    }

    // ---- health check (used by the operator app to test connectivity) ----
    if (req.method === "GET" && url.pathname === "/api/ping") {
      return sendJson(res, 200, { ok: true, time: new Date().toISOString() });
    }

    // ---- create a new approval request ----
    if (req.method === "POST" && url.pathname === "/api/requests") {
      const body = await readBody(req, 30 * 1024 * 1024); // snapshots are PNGs, allow generous size
      const payload = JSON.parse(body.toString("utf8"));
      if (!payload.jobName || !payload.operatorName || !payload.imageBase64) {
        return sendJson(res, 400, { error: "jobName, operatorName and imageBase64 are required" });
      }
      const id = crypto.randomUUID();
      const imgBuf = Buffer.from(payload.imageBase64, "base64");
      fs.writeFileSync(path.join(SNAPSHOT_DIR, id + ".png"), imgBuf);
      const list = loadRequests();
      const entry = {
        id,
        jobName: String(payload.jobName).slice(0, 200),
        operatorName: String(payload.operatorName).slice(0, 100),
        notes: String(payload.notes || "").slice(0, 2000),
        submittedAt: new Date().toISOString(),
        status: "pending",
        decidedBy: null,
        decidedAt: null,
        denyReason: null
      };
      list.unshift(entry);
      await saveRequests(list);
      return sendJson(res, 201, { id });
    }

    // ---- list requests (optionally filtered by status) ----
    if (req.method === "GET" && url.pathname === "/api/requests") {
      const list = loadRequests();
      const status = url.searchParams.get("status");
      return sendJson(res, 200, status ? list.filter((r) => r.status === status) : list);
    }

    // ---- fetch one request's snapshot image ----
    if (req.method === "GET" && parts[0] === "api" && parts[1] === "requests" && parts[3] === "image") {
      const id = parts[2];
      return serveFile(res, path.join(SNAPSHOT_DIR, id + ".png"), "image/png");
    }

    // ---- approve/deny a request ----
    if (req.method === "POST" && parts[0] === "api" && parts[1] === "requests" && parts[3] === "decide") {
      const id = parts[2];
      const body = await readBody(req, 64 * 1024);
      const payload = JSON.parse(body.toString("utf8"));
      if (!["approved", "denied"].includes(payload.decision) || !payload.decidedBy) {
        return sendJson(res, 400, { error: "decision (approved|denied) and decidedBy are required" });
      }
      const list = loadRequests();
      const entry = list.find((r) => r.id === id);
      if (!entry) return sendJson(res, 404, { error: "not found" });
      entry.status = payload.decision;
      entry.decidedBy = String(payload.decidedBy).slice(0, 100);
      entry.decidedAt = new Date().toISOString();
      entry.denyReason = payload.decision === "denied" ? String(payload.reason || "").slice(0, 1000) : null;
      await saveRequests(list);
      return sendJson(res, 200, entry);
    }

    // ---- aggregate stats for the boss dashboard ----
    if (req.method === "GET" && url.pathname === "/api/stats") {
      const list = loadRequests();
      const byStatus = { pending: 0, approved: 0, denied: 0 };
      const byOperator = {};
      for (const r of list) {
        byStatus[r.status] = (byStatus[r.status] || 0) + 1;
        byOperator[r.operatorName] = byOperator[r.operatorName] || { total: 0, denied: 0 };
        byOperator[r.operatorName].total++;
        if (r.status === "denied") byOperator[r.operatorName].denied++;
      }
      return sendJson(res, 200, { total: list.length, byStatus, byOperator });
    }

    res.writeHead(404); res.end("Not found");
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`QC Approval Hub listening on http://0.0.0.0:${PORT}`);
  console.log(`Prepress approval queue:  http://<this-PC's-LAN-IP>:${PORT}/approve`);
  console.log(`Management dashboard:     http://<this-PC's-LAN-IP>:${PORT}/dashboard`);
});
