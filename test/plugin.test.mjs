import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import AgentPixelPlugin from "../src/index.js";
import { startDemo } from "../src/demo.js";
import { AgentPixelStore } from "../src/core.js";

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `agent-pixel-${prefix}-`));
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

/** Minimal OpenCode V2 plugin context mock. */
function mockCtx({ initialSessions = [] } = {}) {
  const queue = [];
  let wake = null;
  const hooks = {};
  const disposed = [];
  const ctx = {
    app: { version: "2.6.6", name: "opencode" },
    location: { directory: "/work/demo" },
    event: {
      subscribe({ types, signal }) {
        assert.ok(Array.isArray(types) && types.includes("session.created"));
        return {
          async *[Symbol.asyncIterator]() {
            while (true) {
              if (signal?.aborted) return;
              if (!queue.length) {
                const d = deferred();
                wake = d.resolve;
                await Promise.race([d.promise, new Promise((r) => signal?.addEventListener("abort", r, { once: true }))]);
                if (signal?.aborted) return;
              }
              while (queue.length) yield queue.shift();
            }
          },
        };
      },
    },
    tool: {
      async hook(name, cb) {
        hooks[name] = cb;
        return {
          dispose: async () => {
            disposed.push(name);
          },
        };
      },
    },
    session: {
      async list(opts) {
        assert.equal(opts.directory, "/work/demo");
        return { data: initialSessions, cursor: {} };
      },
    },
  };
  return {
    ctx,
    hooks,
    disposed,
    push(ev) {
      queue.push(ev);
      if (wake) {
        const w = wake;
        wake = null;
        w();
      }
    },
  };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("plugin default export matches the OpenCode V2 plain-object shape", () => {
  assert.equal(typeof AgentPixelPlugin, "object");
  assert.ok(AgentPixelPlugin && !Array.isArray(AgentPixelPlugin));
  assert.equal(AgentPixelPlugin.id, "agent-pixel");
  assert.equal(typeof AgentPixelPlugin.setup, "function");
  assert.equal(AgentPixelPlugin.server, undefined, "V2-only plugin: no silent no-op V1 entrypoint");
  assert.equal(AgentPixelPlugin.version, AgentPixelStore ? JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version : "");
});

test("plugin setup starts a panel, wires events + hooks and cleans up", async (t) => {
  process.env.AGENT_PIXEL_STATE_DIR = tmpDir("plugin");
  process.env.AGENT_PIXEL_PORT = "0";
  const m = mockCtx({
    initialSessions: [
      {
        id: "ses_hydrated",
        title: "Old hydrated session",
        agent: "planner",
        model: { providerID: "deepseek", id: "deepseek-v4-pro" },
        cost: 0.02,
        tokens: { input: 100, output: 20 },
        outcome: "succeeded",
        time: { created: 1000, updated: 2000 },
        location: { directory: "/work/demo" },
      },
    ],
  });

  const cleanup = await AgentPixelPlugin.setup(m.ctx);
  assert.equal(typeof cleanup, "function");
  t.after(async () => {
    if (globalThis.__agentPixel) await cleanup();
  });
  const panel = globalThis.__agentPixel.panel;
  assert.ok(panel && panel.port > 0, "panel should bind an ephemeral port");
  assert.equal(globalThis.__agentPixel.store.meta.opencodeVersion, "2.6.6");

  // Hydration from ctx.session.list
  let res = await fetch(`${panel.url}/api/state`);
  let state = await res.json();
  assert.equal(state.plugin.opencodeVersion, "2.6.6");
  assert.equal(state.demo, false);
  assert.ok(state.sessions.some((s) => s.id === "ses_hydrated" && s.title === "Old hydrated session"));

  // Event stream
  m.push({
    type: "session.created",
    created: Date.now(),
    data: {
      sessionID: "ses_live",
      title: "Live task",
      agent: "build",
      model: { providerID: "deepseek", id: "deepseek-flash" },
    },
  });
  m.push({ type: "session.execution.started", data: { sessionID: "ses_live" } });
  await wait(80);
  res = await fetch(`${panel.url}/api/state`);
  state = await res.json();
  const live = state.sessions.find((s) => s.id === "ses_live");
  assert.equal(live.state, "working");

  // Tool hooks
  assert.equal(typeof m.hooks["execute.before"], "function");
  assert.equal(typeof m.hooks["execute.after"], "function");
  m.hooks["execute.before"]({ sessionID: "ses_live", tool: "read", input: { filePath: "README.md" }, agent: "build" });
  m.hooks["execute.before"]({ sessionID: "ses_live", tool: "bash", input: { command: "npm test" }, agent: "build" });
  m.hooks["execute.after"]({ sessionID: "ses_live", tool: "bash", status: "error", error: { message: "tests failed" } });
  await wait(60);
  res = await fetch(`${panel.url}/api/state`);
  state = await res.json();
  const live2 = state.sessions.find((s) => s.id === "ses_live");
  assert.equal(live2.currentTool, "");
  assert.equal(live2.lastTool, "bash");
  assert.equal(live2.toolCount, 2);
  assert.equal(live2.errors, 1);
  assert.ok(state.events.some((e) => e.kind === "tool" && /read/.test(e.detail)));

  // Static routes + PWA assets
  for (const p of ["/", "/sw.js", "/manifest.webmanifest", "/icon-192.png"]) {
    const r = await fetch(`${panel.url}${p}`);
    assert.equal(r.status, 200, p);
  }
  const html = await (await fetch(`${panel.url}/`)).text();
  assert.match(html, /AGENT PIXEL/);
  assert.match(html, /manifest\.webmanifest/);

  // cleanup closes the server, stops hydration timer and disposes tool hooks
  await cleanup();
  assert.equal(globalThis.__agentPixel, undefined);
  assert.deepEqual(m.disposed.sort(), ["execute.after", "execute.before"]);
  await assert.rejects(() => fetch(`${panel.url}/api/state`));
});

test("event stream reconnects with backoff when the stream ends", async (t) => {
  process.env.AGENT_PIXEL_STATE_DIR = tmpDir("reconnect");
  process.env.AGENT_PIXEL_PORT = "0";
  let subscriptions = 0;
  const ctx = {
    app: { version: "2.6.6", name: "opencode" },
    location: { directory: "/work/demo" },
    event: {
      subscribe() {
        subscriptions++;
        const n = subscriptions;
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: "session.created", data: { sessionID: `ses_try_${n}`, title: `Try ${n}`, agent: "build" } };
          },
        };
      },
    },
    session: {
      async list() {
        return { data: [] };
      },
    },
  };
  const cleanup = await AgentPixelPlugin.setup(ctx);
  t.after(async () => {
    if (globalThis.__agentPixel) await cleanup();
  });
  await wait(1400);
  assert.ok(subscriptions >= 2, `expected the stream to be reopened, got ${subscriptions} subscription(s)`);
  const ids = globalThis.__agentPixel.store.snapshot().sessions.map((s) => s.id);
  assert.ok(ids.includes("ses_try_1") && ids.includes("ses_try_2"), `unexpected sessions: ${ids}`);
  await cleanup();
});

test("demo mode produces a live scripted crew", async () => {
  const store = new AgentPixelStore({ stateDir: tmpDir("demo"), persist: false });
  const stop = startDemo(store, { tickMs: 60 });
  await wait(650);
  const snap = store.snapshot();
  assert.equal(snap.demo, true);
  assert.ok(snap.sessions.length >= 4, "demo should seed sessions");
  assert.ok(snap.stats.tools >= 1, "demo should call tools");
  assert.ok(snap.stats.totalTokens > 0, "demo should accumulate tokens");
  stop();
});

test("tool hook errors never break the calling tool", async () => {
  const store = new AgentPixelStore({ stateDir: tmpDir("hooks"), persist: false });
  // Directly call reducer with malformed payloads; must not throw.
  assert.doesNotThrow(() => store.recordToolBefore(null));
  assert.doesNotThrow(() => store.recordToolBefore({}));
  assert.doesNotThrow(() => store.recordToolAfter({ sessionID: "missing" }));
  assert.doesNotThrow(() => store.applyEvent(null));
  assert.doesNotThrow(() => store.applyEvent({ type: "session.created", data: {} }));
});
