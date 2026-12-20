#!/usr/bin/env node
// Agent Pixel standalone CLI: run the panel with demo data or view the last
// snapshot OpenCode's plugin saved.

import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { AgentPixelStore, VERSION } from "../src/core.js";
import { startDemo } from "../src/demo.js";
import { startPanel } from "../src/server.js";
import { UI_DIR } from "../src/index.js";

const HELP = `
Agent Pixel ${VERSION} — pixel dashboard for OpenCode agents

Usage:
  agent-pixel [start] [options]   Start the local panel
  agent-pixel demo [options]      Start with a scripted demo crew
  agent-pixel open [options]      Open the running panel in your browser
  agent-pixel version             Print version

Options:
  --port <n>       Port to listen on (default 8790, tries next ports if busy)
  --host <addr>    Bind address (default 127.0.0.1)
  --demo           Use the scripted demo crew instead of the saved snapshot
  --no-persist     Do not read/write ~/.agent-pixel/state.json
  --no-open        Do not open the browser automatically
  -h, --help       Show this help

Environment:
  AGENT_PIXEL_PORT, AGENT_PIXEL_HOST, AGENT_PIXEL_STATE_DIR, AGENT_PIXEL_PERSIST=0
`.trim();

function parseArgs(argv) {
  const args = { cmd: "start", port: 8790, host: "127.0.0.1", demo: false, persist: true, open: true };
  const rest = [...argv];
  if (rest[0] && !rest[0].startsWith("-")) {
    args.cmd = rest.shift();
  }
  while (rest.length) {
    const a = rest.shift();
    if (a === "--port" || a === "-p") {
      const n = Number(rest.shift());
      if (Number.isFinite(n) && n > 0 && n < 65536) args.port = Math.floor(n);
    } else if (a.startsWith("--port=")) {
      const n = Number(a.slice(7));
      if (Number.isFinite(n) && n > 0 && n < 65536) args.port = Math.floor(n);
    } else if (a === "--host") {
      args.host = rest.shift() || args.host;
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

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.cmd === "help") {
    console.log(HELP);
    return;
  }
  if (args.cmd === "version") {
    console.log(VERSION);
    return;
  }
  if (args.cmd === "open") {
    const url = `http://${args.host === "0.0.0.0" ? "127.0.0.1" : args.host}:${args.port}`;
    console.log(`Opening ${url}`);
    openBrowser(url);
    return;
  }
  if (args.cmd !== "start") {
    console.error(`Unknown command: ${args.cmd}\n`);
    console.log(HELP);
    process.exitCode = 2;
    return;
  }

  const envPort = Number(process.env.AGENT_PIXEL_PORT);
  const envHost = process.env.AGENT_PIXEL_HOST;
  const port = Number.isFinite(envPort) && envPort > 0 ? Math.floor(envPort) : args.port;
  const host = envHost || args.host;
  const stateDir = process.env.AGENT_PIXEL_STATE_DIR || path.join(os.homedir(), ".agent-pixel");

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

  const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const url = `http://${displayHost}:${panel.port}`;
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
      store.flush();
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
