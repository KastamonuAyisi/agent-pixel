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
import { sessionsToCsv, startPanel } from "../src/server.js";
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
  assert.equal(state.headers["x-dns-prefetch-control"], "off");
  assert.match(state.headers["permissions-policy"], /camera=\(\)/);
  assert.match(state.headers["permissions-policy"], /microphone=\(\)/);
  assert.match(state.headers["permissions-policy"], /geolocation=\(\)/);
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
  const healthBody = JSON.parse(health.body.toString("utf8"));
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.version, VERSION);
  assert.equal(healthBody.schema, 1);
  assert.ok(Number.isFinite(healthBody.uptimeSec));
  assert.equal(healthBody.sseClients, 0);
  assert.equal(healthBody.demo, false);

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

  // Cross-site browser subresource requests are rejected even without Origin.
  const crossSite = await rawRequest(panel.port, "/api/state", { headers: { "Sec-Fetch-Site": "cross-site" } });
  assert.equal(crossSite.status, 403);
  assert.equal(JSON.parse(crossSite.body.toString("utf8")).error, "forbidden_fetch_site");
  const sameSiteFetch = await rawRequest(panel.port, "/api/state", { headers: { "Sec-Fetch-Site": "same-origin" } });
  assert.equal(sameSiteFetch.status, 200);
  const typedUrl = await rawRequest(panel.port, "/api/state", { headers: { "Sec-Fetch-Site": "none" } });
  assert.equal(typedUrl.status, 200);
});

test("export endpoint returns CSV and JSON with safe headers", async (t) => {
  const store = newStore("export");
  store.applyEvent({ type: "session.created", data: { sessionID: "ses_csv", title: "=HYPERLINK(\"http://evil\")", agent: "build" } });
  store.recordToolBefore({ sessionID: "ses_csv", tool: "bash", input: { command: "echo hi" } });
  const panel = await startPanel({ port: 0, uiDir: UI_DIR, store });
  t.after(() => panel.close());

  const csv = await rawRequest(panel.port, "/api/export?format=csv");
  assert.equal(csv.status, 200);
  assert.match(csv.headers["content-type"], /text\/csv/);
  assert.match(csv.headers["content-disposition"], /attachment; filename="agent-pixel-sessions-.*\.csv"/);
  assert.equal(csv.headers["cache-control"], "no-store");
  const text = csv.body.toString("utf8");
  assert.match(text, /^id,title,agent,model,state,/);
  assert.match(text, /ses_csv/);
  assert.ok(text.includes("'=HYPERLINK"), "formula-like cells must be neutralised for spreadsheets");

  const json = await rawRequest(panel.port, "/api/export?format=json");
  assert.equal(json.status, 200);
  const data = JSON.parse(json.body.toString("utf8"));
  assert.equal(data.version, VERSION);
  assert.equal(data.sessions.length, 1);
  assert.equal(data.sessions[0].id, "ses_csv");
  assert.ok(data.exportedAt);

  const bad = await rawRequest(panel.port, "/api/export?format=xml");
  assert.equal(bad.status, 400);
  assert.equal(JSON.parse(bad.body.toString("utf8")).error, "invalid_format");

  // The pure helper is also used by the CLI and must stay deterministic.
  assert.equal(sessionsToCsv([]).trim(), "id,title,agent,model,state,outcome,parentID,subagent,toolCount,errors,tokensInput,tokensOutput,tokensTotal,cost,startedAt,updatedAt,directory");
  assert.match(sessionsToCsv([{ id: "x", title: 'a,b"c', agent: "a" }]), /"a,b""c"/);
});

test("SSE stream sends an initial update and broadcasts subsequent changes", async (t) => {
  const store = newStore("sse");
  const panel = await startPanel({ port: 0, uiDir: UI_DIR, store });
  t.after(() => panel.close());

  const req = http.request({ host: "127.0.0.1", port: panel.port, path: "/api/events", method: "GET", headers: { Accept: "text/event-stream" } });
  req.end();
  const res = await new Promise((resolve, reject) => {
    req.on("response", resolve);
    req.on("error", reject);
  });
  assert.equal(res.statusCode, 200);
  assert.match(res.headers["content-type"], /text\/event-stream/);
  assert.match(res.headers["cache-control"], /no-store/);
  assert.match(res.headers["content-security-policy"], /default-src 'self'/);
  let buffer = "";
  res.setEncoding("utf8");
  res.on("data", (chunk) => (buffer += chunk));
  t.after(() => res.destroy());
  const waitFor = async (needle, count = 1, ms = 4000) => {
    const started = Date.now();
    while ((buffer.match(new RegExp(needle, "g")) || []).length < count) {
      if (Date.now() - started > ms) throw new Error(`timed out waiting for ${count} × ${needle}; got: ${buffer.slice(0, 300)}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  await waitFor("event: update");
  assert.match(buffer, /retry: 3000/);

  // A state change should trigger a broadcast (debounced ~250 ms).
  store.applyEvent({ type: "session.created", data: { sessionID: "ses_sse", title: "Live", agent: "build" } });
  await waitFor("event: update", 2);
  const health = await rawRequest(panel.port, "/api/health");
  assert.equal(JSON.parse(health.body.toString("utf8")).sseClients, 1);

  const head = await rawRequest(panel.port, "/api/events", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.match(head.headers["content-type"], /text\/event-stream/);
  res.destroy();
});

test("non-loopback binds are refused unless AGENT_PIXEL_ALLOW_REMOTE=1", async (t) => {
  const oldRemote = process.env.AGENT_PIXEL_ALLOW_REMOTE;
  const oldHosts = process.env.AGENT_PIXEL_ALLOWED_HOSTS;
  t.after(() => {
    if (oldRemote === undefined) delete process.env.AGENT_PIXEL_ALLOW_REMOTE;
    else process.env.AGENT_PIXEL_ALLOW_REMOTE = oldRemote;
    if (oldHosts === undefined) delete process.env.AGENT_PIXEL_ALLOWED_HOSTS;
    else process.env.AGENT_PIXEL_ALLOWED_HOSTS = oldHosts;
  });
  delete process.env.AGENT_PIXEL_ALLOW_REMOTE;
  delete process.env.AGENT_PIXEL_ALLOWED_HOSTS;
  await assert.rejects(
    startPanel({ host: "0.0.0.0", port: 0, uiDir: UI_DIR, store: newStore("remote-deny") }),
    /AGENT_PIXEL_ALLOW_REMOTE=1/
  );

  process.env.AGENT_PIXEL_ALLOW_REMOTE = "1";
  process.env.AGENT_PIXEL_ALLOWED_HOSTS = "panel.test";
  const panel = await startPanel({ host: "0.0.0.0", port: 0, uiDir: UI_DIR, store: newStore("remote-ok") });
  t.after(() => panel.close());
  const good = await rawRequest(panel.port, "/api/health", { headers: { Host: "panel.test:8790" } });
  assert.equal(good.status, 200);
  const bad = await rawRequest(panel.port, "/api/health", { headers: { Host: "evil.test" } });
  assert.equal(bad.status, 403);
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

test("CLI: doctor checks node, state dir and state file; export writes CSV/JSON", async () => {
  const dir = tmpDir("cli-state");
  const store = new AgentPixelStore({ stateDir: dir, persist: true });
  store.applyEvent({ type: "session.created", data: { sessionID: "ses_cli", title: "CLI export", agent: "build" } });
  store.recordToolBefore({ sessionID: "ses_cli", tool: "read", input: { filePath: "README.md" } });
  store.close();

  const doc = await execFileP(process.execPath, [CLI, "doctor", "--json", "--state-dir", dir, "--port", "60140", "--host", "127.0.0.1"], { cwd: ROOT });
  const report = JSON.parse(doc.stdout);
  assert.equal(report.ok, true);
  const byName = Object.fromEntries(report.checks.map((c) => [c.name, c]));
  assert.equal(byName.node.ok, true);
  assert.equal(byName.stateDir.ok, true);
  assert.equal(byName.stateFile.ok, true);
  assert.match(byName.stateFile.detail, /1 session/);

  const docText = await execFileP(process.execPath, [CLI, "doctor", "--state-dir", dir, "--port", "60140"], { cwd: ROOT });
  assert.match(docText.stdout, /OK {3}node:/);
  assert.match(docText.stdout, /INFO panel:/);

  const csvPath = path.join(dir, "out.csv");
  const csvRun = await execFileP(process.execPath, [CLI, "export", "--state-dir", dir, "--format", "csv", "--out", csvPath], { cwd: ROOT });
  assert.match(csvRun.stdout, /Exported 1 session\(s\) as CSV/);
  const csv = fs.readFileSync(csvPath, "utf8");
  assert.match(csv, /^id,title,agent,model,state,/);
  assert.match(csv, /ses_cli/);

  const jsonRun = await execFileP(process.execPath, [CLI, "export", "--state-dir", dir, "--format", "json"], { cwd: ROOT });
  const exported = JSON.parse(jsonRun.stdout);
  assert.equal(exported.sessions.length, 1);
  assert.equal(exported.sessions[0].id, "ses_cli");
  assert.equal(exported.version, VERSION);

  await assert.rejects(execFileP(process.execPath, [CLI, "export", "--state-dir", dir, "--format", "xml"], { cwd: ROOT }), (e) => e.code === 2 && /invalid --format/.test(e.stderr));

  // A corrupt state file is reported clearly and fails the doctor.
  fs.writeFileSync(path.join(dir, "state.json"), "{not json", "utf8");
  await assert.rejects(execFileP(process.execPath, [CLI, "doctor", "--json", "--state-dir", dir, "--port", "60140"], { cwd: ROOT }), (e) => {
    assert.equal(e.code, 1);
    const parsed = JSON.parse(e.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.checks.find((c) => c.name === "stateFile").ok, false);
    return true;
  });
});

test("CLI creates fresh JSON and CSV exports with owner-only permissions on POSIX", { skip: process.platform === "win32" }, async () => {
  const root = tmpDir("export-mode");
  const oldMask = process.umask(0o022);
  try {
    const dir = path.join(root, "state");
    const marker = "SYNTHETIC_PRIVATE_SESSION_TITLE";
    const store = new AgentPixelStore({ stateDir: dir, persist: true });
    store.applyEvent({ type: "session.created", data: { sessionID: "ses_export_mode", title: marker, agent: "build" } });
    store.close();
    assert.equal(fs.statSync(path.join(dir, "state.json")).mode & 0o777, 0o600);

    for (const format of ["json", "csv"]) {
      const output = path.join(root, `export.${format}`);
      const args = [CLI, "export", "--state-dir", dir, "--format", format, "--out", output];
      const result = await execFileP(process.execPath, args, { cwd: ROOT });
      assert.match(result.stdout, /Exported 1 session/);
      assert.match(fs.readFileSync(output, "utf8"), new RegExp(marker));
      assert.equal(fs.statSync(output).mode & 0o777, 0o600);
      const stdout = await execFileP(process.execPath, args.slice(0, -2), { cwd: ROOT });
      const saved = fs.readFileSync(output, "utf8");
      if (format === "json") {
        assert.deepEqual(JSON.parse(saved).sessions, JSON.parse(stdout.stdout).sessions);
      } else {
        assert.equal(saved, stdout.stdout);
      }

      // An existing explicitly selected export keeps its configured mode.
      fs.chmodSync(output, 0o640);
      await execFileP(process.execPath, args, { cwd: ROOT });
      assert.match(fs.readFileSync(output, "utf8"), new RegExp(marker));
      assert.equal(fs.statSync(output).mode & 0o777, 0o640);
    }
  } finally {
    process.umask(oldMask);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("CLI: refuses to bind a non-loopback host without explicit opt-in", async () => {
  const env = { ...process.env, AGENT_PIXEL_NO_OPEN: "1" };
  delete env.AGENT_PIXEL_ALLOW_REMOTE;
  await assert.rejects(
    execFileP(process.execPath, [CLI, "start", "--host", "0.0.0.0", "--port", "0", "--no-open", "--no-persist"], { cwd: ROOT, env }),
    (e) => e.code === 1 && /AGENT_PIXEL_ALLOW_REMOTE=1/.test(e.stderr)
  );
});

test("CLI doctor creates an owner-only state directory on POSIX", { skip: process.platform === "win32" }, async () => {
  const root = tmpDir("doctor-mode");
  const dir = path.join(root, "state");
  try {
    await execFileP(process.execPath, [CLI, "doctor", "--json", "--state-dir", dir, "--port", "60140"], { cwd: ROOT });
    assert.equal(fs.statSync(dir).mode & 0o077, 0);
    assert.deepEqual(fs.readdirSync(dir), [], "doctor must remove its probe");
    const alias = path.join(root, "alias");
    fs.symlinkSync(dir, alias, "dir");
    await execFileP(process.execPath, [CLI, "doctor", "--json", "--state-dir", alias, "--port", "60140"], { cwd: ROOT });
    assert.ok(fs.lstatSync(alias).isSymbolicLink());
    assert.deepEqual(fs.readdirSync(dir), [], "doctor must respect the selected custom directory");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
