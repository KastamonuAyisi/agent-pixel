import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { VERSION, AgentPixelStore } from "../src/core.js";
import { startPanel } from "../src/server.js";
import { UI_DIR } from "../src/index.js";

const execFileP = promisify(execFile);
const CLI = fileURLToPath(new URL("../bin/agent-pixel.mjs", import.meta.url));
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `agent-pixel-${prefix}-`));
}

function rawRequest(port, pathname, { method = "GET", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: pathname, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end();
  });
}

function newStore(prefix) {
  return new AgentPixelStore({ stateDir: tmpDir(prefix), persist: false });
}

test("panel serves the dashboard, API and hardened headers; rejects foreign hosts and origins", async (t) => {
  const store = newStore("srv");
  const panel = await startPanel({ port: 0, uiDir: UI_DIR, store });
  t.after(() => panel.close());
  assert.ok(panel.port > 0);

  const state = await rawRequest(panel.port, "/api/state");
  assert.equal(state.status, 200);
  assert.match(state.headers["content-type"], /application\/json/);
  assert.equal(state.headers["x-content-type-options"], "nosniff");
  assert.equal(state.headers["x-frame-options"], "DENY");
  assert.equal(state.headers["cross-origin-resource-policy"], "same-origin");
  assert.match(state.headers["content-security-policy"], /object-src 'none'/);
  assert.match(state.headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.match(state.headers["content-security-policy"], /script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/);
  assert.ok(!/script-src [^;]*'unsafe-inline'/.test(state.headers["content-security-policy"]), "scripts must be hash-locked");
  assert.equal(state.headers["cache-control"], "no-store");
  const body = JSON.parse(state.body.toString("utf8"));
  assert.equal(body.version, VERSION);
  assert.equal(body.demo, false);
  assert.equal(body.plugin.port, panel.port);
  assert.ok(body.system && body.system.node);

  const health = await rawRequest(panel.port, "/api/health");
  assert.equal(JSON.parse(health.body.toString("utf8")).ok, true);

  const demo = await rawRequest(panel.port, "/api/demo");
  assert.equal(JSON.parse(demo.body.toString("utf8")).demo, false);

  const index = await rawRequest(panel.port, "/");
  assert.equal(index.status, 200);
  assert.match(index.headers["content-type"], /text\/html/);
  assert.match(index.body.toString("utf8"), /AGENT PIXEL/);

  const head = await rawRequest(panel.port, "/", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  assert.ok(Number(head.headers["content-length"]) > 1000);

  const missing = await rawRequest(panel.port, "/nope");
  assert.equal(missing.status, 404);
  const escape = await rawRequest(panel.port, "/%2e%2e/package.json");
  assert.equal(escape.status, 404);

  const post = await rawRequest(panel.port, "/api/state", { method: "POST" });
  assert.equal(post.status, 405);
  assert.equal(post.headers.allow, "GET, HEAD");

  // gzip (the HTML shell is well above the 1 KB compression threshold)
  const gz = await rawRequest(panel.port, "/", { headers: { "Accept-Encoding": "gzip" } });
  assert.equal(gz.headers["content-encoding"], "gzip");
  assert.equal(gz.headers.vary, "Accept-Encoding");
  const unzipped = zlib.gunzipSync(gz.body).toString("utf8");
  assert.match(unzipped, /AGENT PIXEL/);

  // DNS rebinding / cross-origin protections on loopback
  const badHost = await rawRequest(panel.port, "/api/state", { headers: { Host: "evil.example" } });
  assert.equal(badHost.status, 403);
  assert.equal(JSON.parse(badHost.body.toString("utf8")).error, "forbidden_host");

  const badOrigin = await rawRequest(panel.port, "/api/state", { headers: { Origin: "https://evil.example" } });
  assert.equal(badOrigin.status, 403);
  assert.equal(JSON.parse(badOrigin.body.toString("utf8")).error, "forbidden_origin");

  const nullOrigin = await rawRequest(panel.port, "/api/state", { headers: { Origin: "null" } });
  assert.equal(nullOrigin.status, 403);

  const sameOrigin = await rawRequest(panel.port, "/api/state", { headers: { Origin: `http://127.0.0.1:${panel.port}` } });
  assert.equal(sameOrigin.status, 200);

  const localhostHost = await rawRequest(panel.port, "/api/state", { headers: { Host: `localhost:${panel.port}` } });
  assert.equal(localhostHost.status, 200);
});

test("AGENT_PIXEL_ALLOWED_HOSTS permits extra reverse-proxy host names", async (t) => {
  const old = process.env.AGENT_PIXEL_ALLOWED_HOSTS;
  process.env.AGENT_PIXEL_ALLOWED_HOSTS = "proxy.test, Panel.Internal ";
  t.after(() => {
    if (old === undefined) delete process.env.AGENT_PIXEL_ALLOWED_HOSTS;
    else process.env.AGENT_PIXEL_ALLOWED_HOSTS = old;
  });
  const panel = await startPanel({ port: 0, uiDir: UI_DIR, store: newStore("proxy") });
  t.after(() => panel.close());
  const ok = await rawRequest(panel.port, "/api/health", { headers: { Host: "proxy.test:443" } });
  assert.equal(ok.status, 200);
  const ok2 = await rawRequest(panel.port, "/api/health", { headers: { Host: "panel.internal" } });
  assert.equal(ok2.status, 200);
  const bad = await rawRequest(panel.port, "/api/health", { headers: { Host: "other.test" } });
  assert.equal(bad.status, 403);
});

test("port fallback picks the next free port when the requested one is busy", async (t) => {
  const first = await startPanel({ port: 0, uiDir: UI_DIR, store: newStore("p1") });
  t.after(() => first.close());
  const second = await startPanel({ port: first.port, uiDir: UI_DIR, store: newStore("p2"), fallbackPorts: 3 });
  t.after(() => second.close());
  assert.notEqual(second.port, first.port);
  assert.ok(second.port > first.port && second.port <= first.port + 3);
  const health = await rawRequest(second.port, "/api/health");
  assert.equal(health.status, 200);
});

test("CLI: help, version and argument validation", async () => {
  const ver = await execFileP(process.execPath, [CLI, "--version"], { cwd: ROOT });
  assert.equal(ver.stdout.trim(), VERSION);
  const help = await execFileP(process.execPath, [CLI, "--help"], { cwd: ROOT });
  assert.match(help.stdout, /Usage:/);
  assert.match(help.stdout, /--state-dir/);

  await assert.rejects(execFileP(process.execPath, [CLI, "--bogus"], { cwd: ROOT }), (e) => e.code === 2 && /Unknown option/.test(e.stderr));
  await assert.rejects(execFileP(process.execPath, [CLI, "--port", "nope"], { cwd: ROOT }), (e) => e.code === 2 && /Invalid value/.test(e.stderr));
  await assert.rejects(execFileP(process.execPath, [CLI, "frobnicate"], { cwd: ROOT }), (e) => e.code === 2 && /Unknown command/.test(e.stderr));
  await assert.rejects(
    execFileP(process.execPath, [CLI, "open", "--port", "60123", "--host", "127.0.0.1"], { cwd: ROOT, env: { ...process.env, AGENT_PIXEL_NO_OPEN: "1" } }),
    (e) => e.code === 1 && /No running Agent Pixel panel/.test(e.stderr)
  );
});

test("CLI: demo mode starts, serves state and exits cleanly", async (t) => {
  const cwd = tmpDir("cli");
  const child = spawn(process.execPath, [CLI, "demo", "--port", "0", "--no-open", "--no-persist"], { cwd, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (c) => (out += c));
  child.stderr.on("data", (c) => (out += c));
  t.after(() => {
    try {
      child.kill();
    } catch {
      // already gone
    }
  });
  const url = await new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearInterval(timer);
        resolve(`http://127.0.0.1:${m[1]}`);
      } else if (Date.now() - started > 8000 || child.exitCode !== null) {
        clearInterval(timer);
        reject(new Error(`CLI did not start in time. Output: ${out}`));
      }
    }, 50);
  });
  const health = await (await fetch(`${url}/api/health`)).json();
  assert.equal(health.ok, true);
  const state = await (await fetch(`${url}/api/state`)).json();
  assert.equal(state.demo, true);
  assert.ok(state.sessions.length >= 4);
  assert.equal(state.plugin.demo, true);
  assert.equal(state.plugin.port, Number(new URL(url).port));

  const exited = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
  child.kill();
  await exited;
  assert.equal(fs.existsSync(path.join(cwd, ".agent-pixel")), false, "--no-persist/no-persist demo must not write state");
});
