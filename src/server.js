// Agent Pixel — tiny zero-dependency HTTP server (dashboard + PWA + JSON API).

import crypto from "node:crypto";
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
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-DNS-Prefetch-Control": "off",
  "Permissions-Policy":
    "camera=(), microphone=(), geolocation=(), usb=(), payment=(), magnetometer=(), gyroscope=(), accelerometer=()",
};

const MAX_SSE_CLIENTS = 32;
const SSE_HEARTBEAT_MS = 20000;

function csvCell(value) {
  let s = String(value == null ? "" : value);
  // Neutralise spreadsheet formula injection (=, +, -, @, tab, CR at cell start).
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** Serialise a snapshot's sessions to CSV (header + one row per session). */
export function sessionsToCsv(sessions = []) {
  const cols = [
    "id",
    "title",
    "agent",
    "model",
    "state",
    "outcome",
    "parentID",
    "subagent",
    "toolCount",
    "errors",
    "tokensInput",
    "tokensOutput",
    "tokensTotal",
    "cost",
    "startedAt",
    "updatedAt",
    "directory",
  ];
  const lines = [cols.join(",")];
  for (const s of Array.isArray(sessions) ? sessions : []) {
    if (!s || typeof s !== "object") continue;
    const row = {
      id: s.id,
      title: s.title,
      agent: s.agent,
      model: s.model,
      state: s.state,
      outcome: s.outcome,
      parentID: s.parentID || "",
      subagent: s.subagent ? "yes" : "no",
      toolCount: s.toolCount || 0,
      errors: s.errors || 0,
      tokensInput: s.tokensInput || 0,
      tokensOutput: s.tokensOutput || 0,
      tokensTotal: s.tokensTotal || 0,
      cost: s.cost || 0,
      startedAt: s.startedAt || "",
      updatedAt: s.updatedAt || "",
      directory: s.directory || "",
    };
    lines.push(cols.map((c) => csvCell(row[c])).join(","));
  }
  return lines.join("\n") + "\n";
}

// The dashboard script lives inline in index.html, so instead of allowing all
// inline scripts we allow only the exact hash(es) of the script block(s).
function buildCsp(uiRoot) {
  const hashes = [];
  try {
    const html = fs.readFileSync(path.join(uiRoot, "index.html"), "utf8");
    for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
      const digest = crypto.createHash("sha256").update(m[1].replace(/\r\n?/g, "\n"), "utf8").digest("base64");
      hashes.push(`'sha256-${digest}'`);
    }
  } catch {
    // fall back to no inline script permission; the page will still be served
  }
  const scriptSrc = ["'self'", ...hashes].join(" ");
  return (
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; " +
    `script-src ${scriptSrc}; connect-src 'self'; manifest-src 'self'; worker-src 'self'; ` +
    "base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'"
  );
}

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

function send(req, res, status, body, headers = {}, base = SECURITY_HEADERS) {
  let payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
  const out = { ...base, ...headers };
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

function json(req, res, status, data, extraHeaders = {}, base = SECURITY_HEADERS) {
  send(
    req,
    res,
    status,
    JSON.stringify(data),
    {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
    base
  );
}

function hostnameFromHostHeader(value) {
  if (!value) return "";
  const v = String(value).trim().toLowerCase();
  if (v.startsWith("[")) {
    const end = v.indexOf("]");
    return end > 0 ? v.slice(0, end + 1) : v;
  }
  return v.split(":")[0];
}

function originHostname(value) {
  try {
    const u = new URL(String(value));
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return u.hostname.toLowerCase();
  } catch {
    return "";
  }
}

function isLoopbackHost(host) {
  const h = String(host || "").toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
}

export function allowedLoopbackHosts(host, extra = "") {
  const set = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
  const h = String(host || "").trim().toLowerCase();
  if (h) {
    set.add(h);
    if (h.includes(":") && !h.startsWith("[")) set.add(`[${h}]`);
  }
  try {
    const hn = os.hostname().toLowerCase();
    if (hn) set.add(hn);
  } catch {
    // ignore
  }
  for (const item of String(extra || "").split(",")) {
    const v = item.trim().toLowerCase();
    if (v) set.add(v);
  }
  return set;
}

export function createPanelHandler({ uiDir, store, extraMeta = () => ({}), enforceHost = false, allowedHosts = null }) {
  const uiRoot = path.resolve(uiDir);
  const security = {
    ...SECURITY_HEADERS,
    "Content-Security-Policy": buildCsp(uiRoot),
  };

  // ── Server-Sent Events: notify connected dashboards when state changes ─────
  const sseClients = new Set();
  let broadcastTimer = null;
  const heartbeat = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.write(": ping\n\n");
      } catch {
        // closed sockets are cleaned up by their close handler
      }
    }
  }, SSE_HEARTBEAT_MS);
  heartbeat.unref?.();
  const broadcast = () => {
    if (broadcastTimer || sseClients.size === 0) return;
    broadcastTimer = setTimeout(() => {
      broadcastTimer = null;
      const frame = `event: update\ndata: ${JSON.stringify({ time: Date.now() })}\n\n`;
      for (const client of sseClients) {
        try {
          client.write(frame);
        } catch {
          // ignore broken pipes
        }
      }
    }, 250);
    broadcastTimer.unref?.();
  };

  const handler = (req, res) => {
    const j = (status, data, extraHeaders = {}) => json(req, res, status, data, extraHeaders, security);
    try {
      if (enforceHost && allowedHosts) {
        const hostName = hostnameFromHostHeader(req.headers.host);
        if (!hostName || !allowedHosts.has(hostName)) {
          j(403, { error: "forbidden_host" });
          return;
        }
        const origin = req.headers.origin;
        if (origin !== undefined) {
          const oh = originHostname(origin);
          if (!oh || !allowedHosts.has(oh)) {
            j(403, { error: "forbidden_origin" });
            return;
          }
        }
        // Modern browsers label cross-site subresource requests explicitly.
        const fetchSite = req.headers["sec-fetch-site"];
        if (fetchSite !== undefined && !["same-origin", "none"].includes(String(fetchSite).toLowerCase())) {
          j(403, { error: "forbidden_fetch_site" });
          return;
        }
      }
      const method = req.method || "GET";
      if (method !== "GET" && method !== "HEAD") {
        j(405, { error: "method_not_allowed" }, { Allow: "GET, HEAD" });
        return;
      }
      let requestUrl = null;
      try {
        requestUrl = new URL(req.url || "/", "http://localhost");
      } catch {
        requestUrl = null;
      }
      let pathname = "/";
      try {
        pathname = decodeURIComponent(requestUrl ? requestUrl.pathname : "/");
      } catch {
        pathname = "/";
      }

      if (pathname === "/api/events") {
        if (method === "HEAD") {
          res.writeHead(200, {
            ...security,
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-store",
          });
          res.end();
          return;
        }
        if (sseClients.size >= MAX_SSE_CLIENTS) {
          j(503, { error: "too_many_streams" });
          return;
        }
        res.writeHead(200, {
          ...security,
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        res.flushHeaders?.();
        sseClients.add(res);
        res.write("retry: 3000\n\n");
        res.write(`event: update\ndata: ${JSON.stringify({ time: Date.now() })}\n\n`);
        const unsubscribe = typeof store.subscribe === "function" ? store.subscribe(broadcast) : () => {};
        let cleaned = false;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          sseClients.delete(res);
          unsubscribe();
        };
        req.on("close", cleanup);
        res.on("close", cleanup);
        res.on("error", cleanup);
        return;
      }

      if (pathname === "/api/state") {
        const snap = store.snapshot();
        const data = {
          ...snap,
          system: systemInfo(),
          ...extraMeta(),
          serverTime: Date.now(),
        };
        j(200, data);
        return;
      }
      if (pathname === "/api/health") {
        const snap = store.snapshot();
        j(200, {
          ok: true,
          version: snap.version,
          time: Date.now(),
          demo: !!snap.demo,
          schema: 1,
          uptimeSec: Math.round(process.uptime()),
          sseClients: sseClients.size,
        });
        return;
      }
      if (pathname === "/api/demo") {
        const snap = store.snapshot();
        j(200, { demo: !!snap.demo, version: snap.version });
        return;
      }
      if (pathname === "/api/export") {
        const format = String(requestUrl?.searchParams.get("format") || "json").toLowerCase();
        const snap = store.snapshot();
        const stamp = new Date().toISOString().replace(/\.\d+Z$/, "").replace(/[-:]/g, "").replace("T", "-");
        if (format === "csv") {
          send(
            req,
            res,
            200,
            sessionsToCsv(snap.sessions),
            {
              "Content-Type": "text/csv; charset=utf-8",
              "Cache-Control": "no-store",
              "Content-Disposition": `attachment; filename="agent-pixel-sessions-${stamp}.csv"`,
            },
            security
          );
          return;
        }
        if (format === "json") {
          const payload = {
            exportedAt: new Date().toISOString(),
            version: snap.version,
            demo: !!snap.demo,
            stats: snap.stats,
            sessions: snap.sessions,
          };
          send(
            req,
            res,
            200,
            JSON.stringify(payload, null, 2),
            {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
              "Content-Disposition": `attachment; filename="agent-pixel-export-${stamp}.json"`,
            },
            security
          );
          return;
        }
        j(400, { error: "invalid_format" });
        return;
      }

      const entry = STATIC[pathname];
      if (!entry) {
        send(req, res, 404, "Not found", { "Content-Type": "text/plain; charset=utf-8" }, security);
        return;
      }
      const filePath = path.resolve(uiRoot, entry.file);
      if (!filePath.startsWith(uiRoot + path.sep)) {
        send(req, res, 404, "Not found", { "Content-Type": "text/plain; charset=utf-8" }, security);
        return;
      }
      let body;
      try {
        body = fs.readFileSync(filePath);
      } catch {
        send(req, res, 404, "Not found", { "Content-Type": "text/plain; charset=utf-8" }, security);
        return;
      }
      const ext = path.extname(entry.file).toLowerCase();
      const headers = {
        "Content-Type": MIME[ext] || "application/octet-stream",
        "Cache-Control": entry.cache,
      };
      if (entry.sw) headers["Service-Worker-Allowed"] = "/";
      send(req, res, 200, body, headers, security);
    } catch {
      try {
        j(500, { error: "internal_error" });
      } catch {
        try {
          res.destroy();
        } catch {
          // ignore
        }
      }
    }
  };

  handler.shutdown = () => {
    clearInterval(heartbeat);
    if (broadcastTimer) clearTimeout(broadcastTimer);
    broadcastTimer = null;
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
  };
  return handler;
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
  const loopbackOnly = isLoopbackHost(host);
  const extraHosts = String(process.env.AGENT_PIXEL_ALLOWED_HOSTS || "").trim();
  if (!loopbackOnly && process.env.AGENT_PIXEL_ALLOW_REMOTE !== "1") {
    throw new Error(
      `refusing to bind non-loopback host "${host}": Agent Pixel has no authentication. ` +
        "Set AGENT_PIXEL_ALLOW_REMOTE=1 (and ideally AGENT_PIXEL_ALLOWED_HOSTS=your.host) only on a trusted network or behind a reverse proxy."
    );
  }
  const allowedHosts = allowedLoopbackHosts(host, extraHosts);
  const handler = createPanelHandler({ uiDir, store, extraMeta, enforceHost: loopbackOnly || extraHosts !== "", allowedHosts });
  let lastErr = null;
  const basePort = Number(port);
  const attempts = basePort === 0 ? 0 : fallbackPorts;
  for (let i = 0; i <= attempts; i++) {
    const candidate = basePort + i;
    const server = http.createServer(handler);
    server.keepAliveTimeout = 5000;
    try {
      await listenOnce(server, host, candidate);
      const addr = server.address();
      const boundPort = addr && typeof addr === "object" ? addr.port : candidate;
      const rawHost = host === "0.0.0.0" || host === "::" || host === "[::]" ? "127.0.0.1" : host;
      const urlHost = rawHost.includes(":") && !rawHost.startsWith("[") ? `[${rawHost}]` : rawHost;
      const url = `http://${urlHost}:${boundPort}`;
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
              handler.shutdown?.();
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
  handler.shutdown?.();
  throw lastErr || new Error("panel could not bind");
}
