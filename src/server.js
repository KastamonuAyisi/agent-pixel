// Agent Pixel — tiny zero-dependency HTTP server (dashboard + PWA + JSON API).

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/png",
};

const STATIC = {
  "/": { file: "index.html", cache: "no-cache" },
  "/index.html": { file: "index.html", cache: "no-cache" },
  "/sw.js": { file: "sw.js", cache: "no-cache", sw: true },
  "/manifest.webmanifest": { file: "manifest.webmanifest", cache: "no-cache" },
  "/icon-192.png": { file: "icon-192.png", cache: "public, max-age=86400" },
  "/icon-512.png": { file: "icon-512.png", cache: "public, max-age=86400" },
  "/icon-maskable-512.png": { file: "icon-maskable-512.png", cache: "public, max-age=86400" },
  "/apple-touch-icon.png": { file: "apple-touch-icon.png", cache: "public, max-age=86400" },
  "/favicon.ico": { file: "icon-192.png", cache: "public, max-age=86400" },
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'",
};

function platformName() {
  switch (process.platform) {
    case "win32":
      return "Windows";
    case "darwin":
      return "macOS";
    case "linux":
      return "Linux";
    default:
      return process.platform;
  }
}

// CPU sampler (os.loadavg is 0 on Windows, so use os.cpus() deltas).
let prevCpu = null;
function cpuPercent() {
  try {
    const cpus = os.cpus() || [];
    let idle = 0;
    let total = 0;
    for (const c of cpus) {
      const t = c.times || {};
      idle += t.idle || 0;
      total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
    }
    if (prevCpu) {
      const dTotal = total - prevCpu.total;
      const dIdle = idle - prevCpu.idle;
      prevCpu = { total, idle };
      if (dTotal > 0) return Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 1000) / 10));
    } else {
      prevCpu = { total, idle };
    }
  } catch {
    // ignore
  }
  return null;
}

export function systemInfo() {
  const totalMb = Math.round(os.totalmem() / 1048576);
  const freeMb = Math.round(os.freemem() / 1048576);
  let loadAvg = null;
  try {
    const l = os.loadavg ? os.loadavg() : [0, 0, 0];
    if (process.platform !== "win32" && Array.isArray(l) && l.some((n) => n > 0)) {
      loadAvg = Math.round(l[0] * 100) / 100;
    }
  } catch {
    loadAvg = null;
  }
  return {
    hostname: os.hostname(),
    platform: platformName(),
    arch: os.arch(),
    cpus: (os.cpus() || []).length,
    cpuPercent: cpuPercent(),
    loadAvg,
    ramTotalMb: totalMb,
    ramFreeMb: freeMb,
    ramUsedMb: Math.max(0, totalMb - freeMb),
    ramUsedPercent: totalMb > 0 ? Math.round(((totalMb - freeMb) / totalMb) * 1000) / 10 : 0,
    uptimeSec: Math.round(os.uptime()),
    node: process.versions.node,
  };
}

function send(req, res, status, body, headers = {}) {
  let payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
  const out = { ...SECURITY_HEADERS, ...headers };
  const accept = String(req.headers["accept-encoding"] || "");
  const type = String(out["Content-Type"] || "");
  const compressible = /json|text|javascript|manifest|xml|svg/i.test(type);
  if (compressible && payload.length > 1024 && accept.includes("gzip")) {
    try {
      payload = zlib.gzipSync(payload, { level: 6 });
      out["Content-Encoding"] = "gzip";
      out["Vary"] = "Accept-Encoding";
    } catch {
      // send uncompressed
    }
  }
  out["Content-Length"] = payload.length;
  res.writeHead(status, out);
  if (req.method === "HEAD") res.end();
  else res.end(payload);
}

function json(req, res, status, data, extraHeaders = {}) {
  send(req, res, status, JSON.stringify(data), {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
}

export function createPanelHandler({ uiDir, store, extraMeta = () => ({}) }) {
  const uiRoot = path.resolve(uiDir);
  return (req, res) => {
    try {
      const method = req.method || "GET";
      if (method !== "GET" && method !== "HEAD") {
        json(req, res, 405, { error: "method_not_allowed" }, { Allow: "GET, HEAD" });
        return;
      }
      let pathname = "/";
      try {
        pathname = decodeURIComponent(new URL(req.url || "/", "http://localhost").pathname);
      } catch {
        pathname = "/";
      }

      if (pathname === "/api/state") {
        const snap = store.snapshot();
        const data = {
          ...snap,
          system: systemInfo(),
          ...extraMeta(),
          serverTime: Date.now(),
        };
        json(req, res, 200, data);
        return;
      }
      if (pathname === "/api/health") {
        json(req, res, 200, { ok: true, version: store.snapshot().version, time: Date.now() });
        return;
      }
      if (pathname === "/api/demo") {
        const snap = store.snapshot();
        json(req, res, 200, { demo: !!snap.demo, version: snap.version });
        return;
      }

      const entry = STATIC[pathname];
      if (!entry) {
        send(req, res, 404, "Not found", { "Content-Type": "text/plain; charset=utf-8" });
        return;
      }
      const filePath = path.resolve(uiRoot, entry.file);
      if (!filePath.startsWith(uiRoot + path.sep)) {
        send(req, res, 404, "Not found", { "Content-Type": "text/plain; charset=utf-8" });
        return;
      }
      let body;
      try {
        body = fs.readFileSync(filePath);
      } catch {
        send(req, res, 404, "Not found", { "Content-Type": "text/plain; charset=utf-8" });
        return;
      }
      const ext = path.extname(entry.file).toLowerCase();
      const headers = {
        "Content-Type": MIME[ext] || "application/octet-stream",
        "Cache-Control": entry.cache,
      };
      if (entry.sw) headers["Service-Worker-Allowed"] = "/";
      send(req, res, 200, body, headers);
    } catch (e) {
      try {
        json(req, res, 500, { error: "internal_error", message: String(e?.message || e).slice(0, 200) });
      } catch {
        try {
          res.destroy();
        } catch {
          // ignore
        }
      }
    }
  };
}

function listenOnce(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

export async function startPanel({
  host = "127.0.0.1",
  port = 8790,
  uiDir,
  store,
  extraMeta = () => ({}),
  fallbackPorts = 10,
  log = () => {},
}) {
  const handler = createPanelHandler({ uiDir, store, extraMeta });
  let lastErr = null;
  for (let i = 0; i <= fallbackPorts; i++) {
    const candidate = Number(port) + i;
    const server = http.createServer(handler);
    server.keepAliveTimeout = 5000;
    try {
      await listenOnce(server, host, candidate);
      const addr = server.address();
      const boundPort = addr && typeof addr === "object" ? addr.port : candidate;
      const url = `http://${host}:${boundPort}`;
      store.meta = { ...(store.meta || {}), port: boundPort };
      log(`panel ready: ${url}`);
      return {
        server,
        host,
        port: boundPort,
        url,
        close() {
          return new Promise((resolve) => {
            try {
              server.close(() => resolve());
              server.closeAllConnections?.();
              setTimeout(resolve, 500).unref?.();
            } catch {
              resolve();
            }
          });
        },
      };
    } catch (e) {
      lastErr = e;
      try {
        server.close();
      } catch {
        // ignore
      }
      if (e && e.code !== "EADDRINUSE") break;
    }
  }
  throw lastErr || new Error("panel could not bind");
}
