import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AgentPixelStore, formatModel, summarizeInput } from "../src/core.js";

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
