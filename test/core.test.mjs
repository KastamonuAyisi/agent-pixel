import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AgentPixelStore, VERSION, formatModel, summarizeInput } from "../src/core.js";

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `agent-pixel-${prefix}-`));
}

test("formatModel and summarizeInput handle real shapes", () => {
  assert.equal(formatModel({ providerID: "deepseek", id: "deepseek-flash" }), "deepseek/deepseek-flash");
  assert.equal(formatModel("ollama/qwen"), "");
  assert.equal(summarizeInput({ command: "npm test" }), "npm test");
  assert.equal(summarizeInput({ filePath: "/a/b.ts" }), "/a/b.ts");
  assert.equal(summarizeInput({}), "");
});

test("event stream drives session state, tools and stats", () => {
  const store = new AgentPixelStore({ stateDir: tmpDir("events"), persist: false });
  store.applyEvent({
    type: "session.created",
    created: 1000,
    data: {
      sessionID: "ses_1",
      title: "Build feature",
      agent: "build",
      model: { providerID: "deepseek", id: "deepseek-flash" },
      location: { directory: "/work/app" },
    },
  });
  store.applyEvent({ type: "session.execution.started", data: { sessionID: "ses_1" } });
  store.recordToolBefore({ sessionID: "ses_1", tool: "read", input: { filePath: "src/app.ts" }, agent: "build" });
  let snap = store.snapshot();
  let s = snap.sessions.find((x) => x.id === "ses_1");
  assert.equal(s.state, "working");
  assert.equal(s.currentTool, "read");
  assert.equal(s.agent, "build");
  assert.equal(s.model, "deepseek/deepseek-flash");
  assert.equal(s.toolCount, 1);
  assert.equal(snap.stats.tools, 1);
  assert.equal(snap.tools[0].name, "read");

  store.recordToolAfter({ sessionID: "ses_1", tool: "read", status: "completed" });
  s = store.snapshot().sessions.find((x) => x.id === "ses_1");
  assert.equal(s.currentTool, "");

  store.recordToolBefore({ sessionID: "ses_1", tool: "bash", input: { command: "false" } });
  store.recordToolAfter({ sessionID: "ses_1", tool: "bash", status: "error", error: { message: "exit 1" } });
  snap = store.snapshot();
  s = snap.sessions.find((x) => x.id === "ses_1");
  assert.equal(s.lastError, "exit 1");
  assert.equal(s.errors, 1);
  assert.equal(snap.stats.errors, 1);
  assert.ok(snap.events.some((e) => e.kind === "error" && e.op === "tool_failed"));

  // Permission flow: waiting -> replied -> working.
  store.applyEvent({
    type: "permission.asked",
    data: { sessionID: "ses_1", action: "bash", resources: ["rm -rf dist"] },
  });
  s = store.snapshot().sessions.find((x) => x.id === "ses_1");
  assert.equal(s.state, "waiting");
  assert.match(s.pendingPermission, /bash/);
  store.applyEvent({ type: "permission.replied", data: { sessionID: "ses_1", reply: "once" } });
  s = store.snapshot().sessions.find((x) => x.id === "ses_1");
  assert.equal(s.state, "working");
  assert.equal(s.pendingPermission, "");

  // Usage + finish.
  store.applyEvent({
    type: "session.usage.updated",
    data: { sessionID: "ses_1", cost: 0.042, tokens: { input: 1200, output: 300 } },
  });
  store.applyEvent({ type: "session.execution.succeeded", data: { sessionID: "ses_1" } });
  snap = store.snapshot();
  s = snap.sessions.find((x) => x.id === "ses_1");
  assert.equal(s.state, "idle");
  assert.equal(s.outcome, "succeeded");
  assert.equal(s.tokensTotal, 1500);
  assert.equal(s.cost, 0.042);
  assert.equal(snap.stats.working, 0);
  assert.equal(snap.stats.idle, 1);
});

test("subagent sessions sort before idle sessions and carry parentID", () => {
  const store = new AgentPixelStore({ stateDir: tmpDir("sort"), persist: false });
  store.applyEvent({
    type: "session.created",
    data: { sessionID: "main", title: "Main", agent: "build", model: { providerID: "p", id: "m" } },
  });
  store.applyEvent({ type: "session.execution.succeeded", data: { sessionID: "main" } });
  store.applyEvent({
    type: "session.created",
    data: { sessionID: "sub", parentID: "main", title: "Sub", agent: "explore" },
  });
  store.applyEvent({ type: "session.execution.started", data: { sessionID: "sub" } });
  store.applyEvent({ type: "session.execution.failed", data: { sessionID: "sub", error: { message: "boom" } } });
  store.applyEvent({
    type: "session.created",
    data: { sessionID: "other", title: "Other", agent: "reviewer" },
  });
  store.applyEvent({ type: "session.execution.started", data: { sessionID: "other" } });
  const snap = store.snapshot();
  assert.deepEqual(snap.sessions.map((s) => s.id), ["other", "sub", "main"]);
  assert.equal(snap.sessions.find((s) => s.id === "sub").subagent, true);
  assert.equal(snap.sessions.find((s) => s.id === "sub").state, "error");
});

test("persistence keeps sessions but never leaves them working across restart", () => {
  const dir = tmpDir("persist");
  const store = new AgentPixelStore({ stateDir: dir, persist: true });
  store.applyEvent({
    type: "session.created",
    data: { sessionID: "s1", title: "Persisted", agent: "build", model: { providerID: "p", id: "m" } },
  });
  store.applyEvent({ type: "session.execution.started", data: { sessionID: "s1" } });
  store.applyEvent({ type: "permission.asked", data: { sessionID: "s1", action: "bash", resources: [] } });
  store.recordToolBefore({ sessionID: "s1", tool: "read", input: {} });
  store.flush();
  assert.ok(fs.existsSync(path.join(dir, "state.json")));

  const again = new AgentPixelStore({ stateDir: dir, persist: true });
  const s = again.snapshot().sessions.find((x) => x.id === "s1");
  assert.equal(s.state, "idle");
  assert.equal(s.pendingPermission, "");
  assert.equal(s.currentTool, "");
  assert.equal(s.title, "Persisted");
});

test("corrupt state file does not crash the store", () => {
  const dir = tmpDir("corrupt");
  fs.writeFileSync(path.join(dir, "state.json"), "{not json", "utf8");
  const store = new AgentPixelStore({ stateDir: dir, persist: true });
  assert.equal(store.snapshot().sessions.length, 0);
});

test("hydrateSessions fills missing metadata from Session.Info", () => {
  const store = new AgentPixelStore({ stateDir: tmpDir("hydrate"), persist: false });
  store.hydrateSessions([
    {
      id: "ses_x",
      title: "Hydrated",
      agent: "planner",
      model: { providerID: "deepseek", id: "deepseek-v4-pro" },
      cost: 0.12,
      tokens: { input: 500, output: 100 },
      outcome: "succeeded",
      time: { created: 1000, updated: 2000 },
      location: { directory: "/work" },
    },
  ]);
  const s = store.snapshot().sessions.find((x) => x.id === "ses_x");
  assert.equal(s.title, "Hydrated");
  assert.equal(s.agent, "planner");
  assert.equal(s.model, "deepseek/deepseek-v4-pro");
  assert.equal(s.tokensTotal, 600);
  assert.equal(s.cost, 0.12);
  assert.equal(s.directory, "/work");
});

test("summarizeInput keeps only structural hints and never prompts or content", () => {
  assert.equal(summarizeInput({ prompt: "secret user prompt" }), "");
  assert.equal(summarizeInput({ content: "file body", text: "hello" }), "");
  assert.equal(summarizeInput({ command: "  git   status  " }), "git status");
  assert.equal(summarizeInput({ filePath: "src/a.js", prompt: "ignored" }), "src/a.js");
  assert.equal(summarizeInput({ query: "search terms" }), "");
  assert.equal(summarizeInput({ description: "free text" }), "");
  assert.equal(summarizeInput("just a string"), "");
  assert.equal(summarizeInput(["array"]), "");
  const long = summarizeInput({ command: "x".repeat(200) });
  assert.equal(long.length, 72);
});

test("status events: retry keeps working, idle ends the turn, step starts recover from error", () => {
  const store = new AgentPixelStore({ stateDir: tmpDir("status"), persist: false });
  store.applyEvent({ type: "session.created", data: { sessionID: "s1", title: "T", agent: "build" } });
  store.applyEvent({ type: "session.status", data: { sessionID: "s1", status: { type: "busy" } } });
  assert.equal(store.snapshot().sessions[0].state, "working");
  store.applyEvent({ type: "session.status", data: { sessionID: "s1", status: { type: "retry", attempt: 1, message: "rate limited" } } });
  assert.equal(store.snapshot().sessions[0].state, "working");
  store.applyEvent({ type: "session.status", data: { sessionID: "s1", status: { type: "idle" } } });
  let snap = store.snapshot();
  assert.equal(snap.sessions[0].state, "idle");
  assert.equal(snap.sessions[0].busySince, null);

  store.applyEvent({ type: "session.execution.failed", data: { sessionID: "s1", error: { message: "boom" } } });
  assert.equal(store.snapshot().sessions[0].state, "error");
  store.applyEvent({ type: "session.execution.started", data: { sessionID: "s1" } });
  snap = store.snapshot();
  assert.equal(snap.sessions[0].state, "working");
  assert.equal(snap.sessions[0].lastError, "");
});

test("hydrateSessions is quiet when nothing changed and treats the list as authoritative", () => {
  const store = new AgentPixelStore({ stateDir: tmpDir("quiet"), persist: false });
  const item = {
    id: "ses_q",
    title: "Quiet",
    agent: "build",
    model: { providerID: "p", id: "m" },
    cost: 0.5,
    tokens: { input: 100, output: 50 },
    outcome: "succeeded",
    time: { created: 1000, updated: 2000 },
    location: { directory: "/w" },
  };
  store.hydrateSessions([item]);
  assert.equal(store._dirty, true);
  store._dirty = false;
  store.hydrateSessions([item, null, "junk", { id: "" }, { id: "ses_empty" }]);
  assert.equal(store._dirty, true, "a genuinely new session marks the store dirty");
  assert.ok(store.state.sessions["ses_empty"]);
  store._dirty = false;
  const before = store.state.updatedAt;
  store.hydrateSessions([item, { id: "ses_empty" }]);
  assert.equal(store._dirty, false, "identical snapshots must not schedule disk writes");
  assert.equal(store.state.updatedAt, before);

  // Cost/token updates from OpenCode are authoritative (including lower values after a reset).
  store.hydrateSessions([{ ...item, cost: 0.25, tokens: { input: 80, output: 20 } }]);
  const s = store.snapshot().sessions.find((x) => x.id === "ses_q");
  assert.equal(s.cost, 0.25);
  assert.equal(s.tokensTotal, 100);
});

test("persisted state is sanitised on load and cannot pollute prototypes", () => {
  const dir = tmpDir("sanitize");
  const poisoned = {
    createdAt: "nope",
    sessions: JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"title":"x"},"good":{"title":{"evil":1},"state":"working","pendingPermission":"evil","tokensInput":-50,"cost":"NaN","toolCount":1e9,"errors":"x","parentID":"__proto__","extra":"drop"},"bad":null}'
    ),
    tools: { read: 3, __proto__: 5, constructor: 9, bogus: -1 },
    events: [{ id: 1, ts: 5, kind: "tool", detail: "x".repeat(500), extra: "drop" }, "junk", null, { evil: true }],
    stats: { tools: "7", errors: -2, permissions: null, eventSeq: 3 },
  };
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(poisoned), "utf8");
  const store = new AgentPixelStore({ stateDir: dir, persist: true });
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(store.state.sessions), null);
  const ids = Object.keys(store.state.sessions);
  assert.deepEqual(ids, ["good"]);
  const good = store.state.sessions.good;
  assert.equal(good.state, "idle");
  assert.equal(good.pendingPermission, "");
  assert.equal(typeof good.title, "string");
  assert.equal(good.tokensInput, 0);
  assert.equal(good.cost, 0);
  assert.equal(good.errors, 0);
  assert.equal(good.parentID, null);
  assert.equal("extra" in good, false);
  assert.equal(store.state.tools.read, 3);
  assert.equal(Object.keys(store.state.tools).length, 1);
  assert.equal(store.state.stats.tools, 7);
  assert.equal(store.state.stats.errors, 0);
  const evs = store.snapshot().events;
  assert.equal(evs.length, 2);
  assert.ok(evs.every((e) => e.detail.length <= 96 && !("extra" in e)));
});

test("session.tool.* events act as a fallback when tool hooks are unavailable", () => {
  const store = new AgentPixelStore({ stateDir: tmpDir("fallback"), persist: false });
  store.applyEvent({ type: "session.created", data: { sessionID: "s2", title: "Fallback", agent: "explore" } });
  store.applyEvent({ type: "session.tool.input.started", data: { sessionID: "s2", id: "call_1", name: "grep" } });
  store.applyEvent({ type: "session.tool.called", data: { sessionID: "s2", id: "call_1", input: { pattern: "TODO" }, executed: true } });
  let snap = store.snapshot();
  let s = snap.sessions[0];
  assert.equal(s.state, "working");
  assert.equal(s.currentTool, "grep");
  assert.equal(s.toolCount, 1);
  assert.ok(snap.events.some((e) => e.kind === "tool" && e.detail === "grep · TODO"));

  store.applyEvent({ type: "session.tool.failed", data: { sessionID: "s2", id: "call_1", error: { message: "no matches" } } });
  snap = store.snapshot();
  s = snap.sessions[0];
  assert.equal(s.currentTool, "");
  assert.equal(s.errors, 1);
  assert.equal(s.lastError, "no matches");

  // When hooks are active the same events must not double count tool calls.
  store.meta.toolHooks = true;
  store.applyEvent({ type: "session.tool.input.started", data: { sessionID: "s2", id: "call_2", name: "read" } });
  store.applyEvent({ type: "session.tool.called", data: { sessionID: "s2", id: "call_2", input: { filePath: "a" } } });
  assert.equal(store.snapshot().sessions[0].toolCount, 1);
});

test("snapshot stays bounded by maxSessions and keeps active sessions", () => {
  const store = new AgentPixelStore({ stateDir: tmpDir("prune"), persist: false, maxSessions: 3 });
  store.hydrateSessions(
    Array.from({ length: 6 }, (_, i) => ({
      id: `ses_${i}`,
      title: `S${i}`,
      time: { created: 1000 + i, updated: 1000 + i },
    }))
  );
  let ids = store.snapshot().sessions.map((s) => s.id);
  assert.equal(ids.length, 3);
  assert.deepEqual(ids.sort(), ["ses_3", "ses_4", "ses_5"]);
  store.applyEvent({ type: "session.execution.started", data: { sessionID: "ses_0" } });
  store.hydrateSessions([{ id: "ses_9", title: "S9", time: { created: 9999, updated: 9999 } }]);
  ids = store.snapshot().sessions.map((s) => s.id);
  assert.ok(ids.includes("ses_0"), "active session survives pruning");
  assert.ok(ids.includes("ses_9"));
  assert.equal(ids.length, 3);
});

test("live events prune sessions to maxSessions and step.ended updates usage", () => {
  const store = new AgentPixelStore({ stateDir: tmpDir("liveprune"), persist: false, maxSessions: 2 });
  store.applyEvent({ type: "session.created", data: { sessionID: "a", title: "A", agent: "build" } });
  store.applyEvent({ type: "session.created", data: { sessionID: "b", title: "B", agent: "build" } });
  store.applyEvent({ type: "session.created", data: { sessionID: "c", title: "C", agent: "build" } });
  let ids = store.snapshot().sessions.map((s) => s.id);
  assert.equal(ids.length, 2);
  assert.ok(ids.includes("c"), "the session that triggered the event is never pruned");

  store.applyEvent({ type: "session.step.ended", data: { sessionID: "c", cost: 0.12, tokens: { input: 40, output: 8 } } });
  const s = store.snapshot().sessions.find((x) => x.id === "c");
  assert.equal(s.cost, 0.12);
  assert.equal(s.tokensTotal, 48);
});

test("a closed store stops scheduling and writing state", () => {
  const dir = tmpDir("closed");
  const store = new AgentPixelStore({ stateDir: dir, persist: true });
  store.applyEvent({ type: "session.created", data: { sessionID: "s1", title: "Saved", agent: "build" } });
  store.close();
  const before = fs.readFileSync(path.join(dir, "state.json"), "utf8");
  assert.equal(store._closed, true);
  assert.equal(store._saveTimer, null);
  store.recordToolBefore({ sessionID: "s1", tool: "bash", input: { command: "echo hi" } });
  store.applyEvent({ type: "session.execution.started", data: { sessionID: "s1" } });
  store.saveNow();
  assert.equal(store._dirty, false);
  assert.equal(store._saveTimer, null);
  assert.equal(fs.readFileSync(path.join(dir, "state.json"), "utf8"), before);
});

test("version constants stay in sync with package.json and the service worker", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(VERSION, pkg.version);
  const sw = fs.readFileSync(new URL("../ui/sw.js", import.meta.url), "utf8");
  assert.ok(sw.includes(`agent-pixel-${VERSION}`), "bump the SW cache name with every release");
});

test("subscribe notifies listeners on changes and stops after unsubscribe/close", () => {
  const store = new AgentPixelStore({ stateDir: tmpDir("sub"), persist: false });
  let calls = 0;
  const off = store.subscribe(() => calls++);
  store.applyEvent({ type: "session.created", data: { sessionID: "s1", title: "One", agent: "build" } });
  assert.ok(calls >= 1, "creating a session should notify subscribers");
  assert.doesNotThrow(() => store.subscribe(null));
  off();
  const afterOff = calls;
  store.applyEvent({ type: "session.execution.started", data: { sessionID: "s1" } });
  assert.equal(calls, afterOff, "unsubscribed listeners are not called");
  store.close();
  const before = calls;
  store.applyEvent({ type: "session.execution.succeeded", data: { sessionID: "s1" } });
  assert.equal(calls, before, "a closed store must not notify");
});

test("persisted session metadata is private on POSIX, including replacement", { skip: process.platform === "win32" }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-pixel-mode-"));
  const dir = path.join(root, "state");
  const oldMask = process.umask(0o022);
  try {
    let store = new AgentPixelStore({ stateDir: dir });
    store.applyEvent({ type: "session.created", data: { sessionID: "synthetic", title: "Private synthetic title" } });
    store.close();
    const file = path.join(dir, "state.json");
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    fs.chmodSync(file, 0o644);
    // An explicitly supplied existing directory must not be silently chmodded.
    fs.chmodSync(dir, 0o755);
    store = new AgentPixelStore({ stateDir: dir });
    store.close();
    assert.equal(fs.statSync(dir).mode & 0o777, 0o755);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).sessions.synthetic.title, "Private synthetic title");
  } finally {
    process.umask(oldMask);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("custom state directory symlink remains intact; state file symlink is replaced, not written through", { skip: process.platform === "win32" }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-pixel-link-"));
  const dir = path.join(root, "custom");
  const alias = path.join(root, "alias");
  const target = path.join(root, "untouched.json");
  try {
    fs.mkdirSync(dir);
    fs.symlinkSync(dir, alias, "dir");
    const original = '{"sessions":{}}';
    fs.writeFileSync(target, original, "utf8");
    fs.symlinkSync(target, path.join(dir, "state.json"));
    const store = new AgentPixelStore({ stateDir: alias });
    store.applyEvent({ type: "session.created", data: { sessionID: "example", title: "Local metadata only" } });
    store.close();
    assert.ok(fs.lstatSync(alias).isSymbolicLink());
    assert.ok(fs.lstatSync(path.join(dir, "state.json")).isFile());
    assert.equal(fs.statSync(path.join(dir, "state.json")).mode & 0o077, 0);
    assert.equal(fs.readFileSync(target, "utf8"), original);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")).sessions.example.title, "Local metadata only");
    assert.deepEqual(fs.readdirSync(dir), ["state.json"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
