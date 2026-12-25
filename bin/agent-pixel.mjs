#!/usr/bin/env node
// Agent Pixel standalone CLI: run the panel with demo data, inspect the last
// snapshot OpenCode's plugin saved, or open the running panel in a browser.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { AgentPixelStore, VERSION } from "../src/core.js";
import { startDemo } from "../src/demo.js";
import { sessionsToCsv, startPanel } from "../src/server.js";
import { UI_DIR } from "../src/index.js";

const HELP = `
Agent Pixel ${VERSION} — pixel dashboard for OpenCode agents

Usage:
  agent-pixel [start] [options]   Start the local panel
  agent-pixel demo [options]      Start with a scripted demo crew
  agent-pixel open [options]      Open the running panel in your browser
  agent-pixel doctor [options]    Check Node, state dir, state file and running panel
  agent-pixel export [options]    Export sessions as JSON or CSV
  agent-pixel version             Print version
  agent-pixel help                Show this help

Options:
  -p, --port <n>        Port to listen on (default 8790, tries next 10 ports if busy; 0 = any free port)
      --host <addr>     Bind address (default 127.0.0.1)
      --state-dir <dir> Where state.json lives (default ~/.agent-pixel)
      --format <fmt>    Export format: json (default) or csv
      --out <file>      Write export output to a file instead of stdout
      --json            Machine-readable output for doctor
      --demo            Use the scripted demo crew instead of the saved snapshot
      --no-persist      Do not read/write state.json
      --no-open         Do not open the browser automatically
      --open            Open the browser automatically (default when interactive)
  -h, --help            Show this help
  -v, --version         Print version

Environment (CLI flags win over environment variables):
  AGENT_PIXEL_PORT, AGENT_PIXEL_HOST, AGENT_PIXEL_STATE_DIR, AGENT_PIXEL_PERSIST=0,
  AGENT_PIXEL_NO_OPEN=1, AGENT_PIXEL_ALLOWED_HOSTS=host1,host2
  AGENT_PIXEL_ALLOW_REMOTE=1 (required before binding a non-loopback --host)

Examples:
  agent-pixel demo
  agent-pixel --port 9000 --no-open
  agent-pixel open
  agent-pixel doctor
  agent-pixel export --format csv --out sessions.csv
`.trim();

function parsePort(value) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n >= 65536) return null;
  return Math.floor(n);
}

function parseArgs(argv) {
  const args = {
    cmd: "start",
    port: 8790,
    portExplicit: false,
    host: "127.0.0.1",
    hostExplicit: false,
    stateDir: "",
    demo: false,
    persist: true,
    open: true,
    format: "json",
    out: "",
    json: false,
    error: "",
  };
  const rest = [...argv];
  if (rest[0] && !rest[0].startsWith("-")) {
    args.cmd = rest.shift();
  }
  while (rest.length) {
    const a = rest.shift();
    if (a === "--port" || a === "-p") {
      const n = parsePort(rest.shift());
      if (n === null) args.error = "Invalid value for --port (expected 0-65535).";
      else {
        args.port = n;
        args.portExplicit = true;
      }
    } else if (a.startsWith("--port=") || a.startsWith("-p=")) {
      const n = parsePort(a.slice(a.indexOf("=") + 1));
      if (n === null) args.error = "Invalid value for --port (expected 0-65535).";
      else {
        args.port = n;
        args.portExplicit = true;
      }
    } else if (a === "--host") {
      const v = rest.shift();
      if (!v || v.startsWith("-")) args.error = "Missing value for --host.";
      else {
        args.host = v;
        args.hostExplicit = true;
      }
    } else if (a.startsWith("--host=")) {
      const v = a.slice(7);
      if (!v) args.error = "Missing value for --host.";
      else {
        args.host = v;
        args.hostExplicit = true;
      }
    } else if (a === "--state-dir") {
      const v = rest.shift();
      if (!v || v.startsWith("-")) args.error = "Missing value for --state-dir.";
      else args.stateDir = v;
    } else if (a.startsWith("--state-dir=")) {
      const v = a.slice(12);
      if (!v) args.error = "Missing value for --state-dir.";
      else args.stateDir = v;
    } else if (a === "--format" || a === "-f") {
      const v = rest.shift();
      if (!v || v.startsWith("-")) args.error = "Missing value for --format.";
      else args.format = v;
    } else if (a.startsWith("--format=")) {
      const v = a.slice(9);
      if (!v) args.error = "Missing value for --format.";
      else args.format = v;
    } else if (a === "--out" || a === "-o") {
      const v = rest.shift();
      if (!v || v.startsWith("-")) args.error = "Missing value for --out.";
      else args.out = v;
    } else if (a.startsWith("--out=")) {
      const v = a.slice(6);
      if (!v) args.error = "Missing value for --out.";
      else args.out = v;
    } else if (a === "--json") {
      args.json = true;
    } else if (a === "--demo") {
      args.demo = true;
    } else if (a === "--no-persist") {
      args.persist = false;
    } else if (a === "--no-open") {
      args.open = false;
    } else if (a === "--open") {
      args.open = true;
    } else if (a === "--help" || a === "-h") {
      args.cmd = "help";
    } else if (a === "--version" || a === "-v") {
      args.cmd = "version";
    } else if (a === "--") {
      // ignore the rest
      break;
    } else {
      args.error = `Unknown option: ${a}`;
    }
  }
  if (args.cmd === "demo") {
    args.cmd = "start";
    args.demo = true;
  }
  return args;
}

function openBrowser(url) {
  try {
    let cmd;
    let cmdArgs;
    if (process.platform === "win32") {
      cmd = "cmd";
      cmdArgs = ["/c", "start", "", url];
    } else if (process.platform === "darwin") {
      cmd = "open";
      cmdArgs = [url];
    } else {
      cmd = "xdg-open";
      cmdArgs = [url];
    }
    const child = spawn(cmd, cmdArgs, { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // opening the browser is a convenience, never a failure
  }
}

function urlFor(host, port) {
  const h = String(host || "127.0.0.1");
  return `http://${h.includes(":") && !h.startsWith("[") ? `[${h}]` : h}:${port}`;
}

function probePanel(host, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let req;
    try {
      req = http.get(
        { host, port, path: "/api/health", timeout: timeoutMs, headers: { Accept: "application/json" } },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            if (body.length < 4096) body += chunk;
          });
          res.on("end", () => {
            try {
              const data = JSON.parse(body);
              done(res.statusCode === 200 && data && data.ok === true ? data : null);
            } catch {
              done(null);
            }
          });
        }
      );
    } catch {
      done(null);
      return;
    }
    req.on("timeout", () => req.destroy());
    req.on("error", () => done(null));
    req.on("close", () => setTimeout(() => done(null), 20).unref?.());
  });
}

async function resolvePanelTarget(args) {
  const envPort = parsePort(process.env.AGENT_PIXEL_PORT);
  const envHost = process.env.AGENT_PIXEL_HOST || "";
  const port = args.portExplicit ? args.port : envPort !== null ? envPort : args.port;
  const host = args.hostExplicit ? args.host : envHost || args.host;
  const displayHost = host === "0.0.0.0" || host === "::" || host === "[::]" ? "127.0.0.1" : host;
  return { port, host, displayHost };
}

function resolveStateDir(args) {
  return args.stateDir || process.env.AGENT_PIXEL_STATE_DIR || path.join(os.homedir(), ".agent-pixel");
}

async function cmdDoctor(args) {
  const stateDir = resolveStateDir(args);
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });

  const major = Number(String(process.versions.node).split(".")[0]);
  add("node", Number.isFinite(major) && major >= 18, `v${process.versions.node} (need >= 18)`);

  let writable = false;
  try {
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const probe = path.join(stateDir, `.write-test-${process.pid}-${randomUUID()}`);
    const fd = fs.openSync(probe, "wx", 0o600);
    try {
      fs.writeFileSync(fd, "ok", "utf8");
    } finally {
      try { fs.closeSync(fd); } finally { fs.unlinkSync(probe); }
    }
    writable = true;
  } catch {
    writable = false;
  }
  add("stateDir", writable, writable ? stateDir : `${stateDir} is not writable`);

  const stateFile = path.join(stateDir, "state.json");
  if (fs.existsSync(stateFile)) {
    try {
      const raw = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      const okShape = !!raw && typeof raw === "object" && !Array.isArray(raw);
      const sessions =
        okShape && raw.sessions && typeof raw.sessions === "object" && !Array.isArray(raw.sessions)
          ? Object.keys(raw.sessions).length
          : null;
      if (sessions === null) add("stateFile", false, `${stateFile} has an unexpected shape`);
      else add("stateFile", true, `${stateFile} (${sessions} session(s))`);
    } catch (e) {
      add("stateFile", false, `${stateFile} is not valid JSON: ${e?.message || e}`);
    }
  } else {
    add("stateFile", true, `${stateFile} not created yet (appears after the first OpenCode session)`);
  }

  const { port, displayHost } = await resolvePanelTarget(args);
  const startPort = port === 0 ? 8790 : port;
  let panel = null;
  for (let i = 0; i <= 10; i++) {
    const candidate = startPort + i;
    if (candidate > 65535) break;
    const info = await probePanel(displayHost, candidate);
    if (info) {
      panel = { url: urlFor(displayHost, candidate), port: candidate, version: info.version || "" };
      break;
    }
  }

  if (args.json) {
    console.log(JSON.stringify({ ok: checks.every((c) => c.ok), checks, panel }, null, 2));
  } else {
    for (const c of checks) console.log(`${c.ok ? "OK  " : "FAIL"} ${c.name}: ${c.detail}`);
    if (panel) console.log(`OK   panel: ${panel.url} (v${panel.version || "?"})`);
    else console.log("INFO panel: not running (start it with `agent-pixel demo`, or load the OpenCode plugin)");
  }
  if (!checks.every((c) => c.ok)) process.exitCode = 1;
}

function cmdExport(args) {
  const format = String(args.format || "json").toLowerCase();
  if (format !== "json" && format !== "csv") {
    console.error("agent-pixel: invalid --format (expected json or csv).");
    process.exitCode = 2;
    return;
  }
  const stateDir = resolveStateDir(args);
  const store = new AgentPixelStore({ stateDir, persist: false });
  store.load();
  const snap = store.snapshot();
  if (!snap.sessions.length) {
    console.error("agent-pixel: no sessions in the saved state yet.");
  }
  let output;
  if (format === "csv") {
    output = sessionsToCsv(snap.sessions);
  } else {
    output =
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          version: snap.version,
          demo: !!snap.demo,
          stats: snap.stats,
          sessions: snap.sessions,
        },
        null,
        2
      ) + "\n";
  }
  if (args.out) {
    try {
      // Exported session metadata is private by default. The mode applies
      // only when creating a new file, not to an existing chosen destination.
      fs.writeFileSync(args.out, output, { encoding: "utf8", mode: 0o600 });
    } catch (e) {
      console.error(`agent-pixel: could not write ${args.out}: ${e?.message || e}`);
      process.exitCode = 1;
      return;
    }
    console.log(`Exported ${snap.sessions.length} session(s) as ${format.toUpperCase()} to ${args.out}`);
  } else {
    process.stdout.write(output);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.error) {
    console.error(`agent-pixel: ${args.error}\n`);
    console.log(HELP);
    process.exitCode = 2;
    return;
  }
  if (args.cmd === "help") {
    console.log(HELP);
    return;
  }
  if (args.cmd === "version") {
    console.log(VERSION);
    return;
  }
  if (args.cmd === "doctor") {
    await cmdDoctor(args);
    return;
  }
  if (args.cmd === "export") {
    cmdExport(args);
    return;
  }

  const { port, host, displayHost } = await resolvePanelTarget(args);

  if (args.cmd === "open") {
    const startPort = port === 0 ? 8790 : port;
    let found = null;
    for (let i = 0; i <= 10 && !found; i++) {
      const candidate = startPort + i;
      if (candidate > 65535) break;
      const info = await probePanel(displayHost, candidate);
      if (info) found = { port: candidate, info };
    }
    if (!found) {
      console.error(`No running Agent Pixel panel found on ${displayHost}:${startPort}-${Math.min(65535, startPort + 10)}.`);
      console.error("Start one with `agent-pixel` (or `agent-pixel demo`) and try again.");
      process.exitCode = 1;
      return;
    }
    const url = urlFor(displayHost, found.port);
    console.log(`Opening ${url}`);
    if (!process.env.AGENT_PIXEL_NO_OPEN) openBrowser(url);
    return;
  }

  if (args.cmd !== "start") {
    console.error(`Unknown command: ${args.cmd}\n`);
    console.log(HELP);
    process.exitCode = 2;
    return;
  }

  const stateDir = resolveStateDir(args);

  let store;
  let stopDemo = null;
  if (args.demo) {
    store = new AgentPixelStore({ stateDir, persist: false });
    store.state = store._empty();
    store.meta = { hostname: os.hostname(), loadedAt: Date.now(), demo: true };
    stopDemo = startDemo(store);
  } else {
    const persist = args.persist && process.env.AGENT_PIXEL_PERSIST !== "0";
    store = new AgentPixelStore({ stateDir, persist });
    store.meta = { ...(store.meta || {}), hostname: os.hostname(), loadedAt: Date.now(), demo: false };
  }
  store.meta.opencodeVersion = process.env.AGENT_PIXEL_OPENCODE_VERSION || store.meta.opencodeVersion || "";

  const panel = await startPanel({ host, port, uiDir: UI_DIR, store });

  const url = urlFor(displayHost, panel.port);
  console.log(`\n  AGENT PIXEL ${VERSION}${args.demo ? " · DEMO" : ""}\n  ${url}\n`);
  if (!args.demo) {
    const snap = store.snapshot();
    if (!snap.sessions.length) {
      console.log("  No sessions in the snapshot yet. Start OpenCode with the agent-pixel plugin");
      console.log("  loaded, or try: agent-pixel demo\n");
    }
  } else {
    console.log("  Scripted demo crew is running. Press Ctrl+C to stop.\n");
  }

  if (args.open && process.stdout.isTTY && !process.env.AGENT_PIXEL_NO_OPEN) openBrowser(url);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (stopDemo) stopDemo();
    try {
      store.close();
    } catch {
      // ignore
    }
    try {
      await panel.close();
    } catch {
      // ignore
    }
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => {
  console.error(`agent-pixel: ${e?.message || e}`);
  process.exitCode = 1;
});
