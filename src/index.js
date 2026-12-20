// Agent Pixel — OpenCode V2 plugin entry.
//
// A plain object (not a class / callable) because the V2 loader
// schema-validates the default export against `typeof === "object"`.
// `setup(ctx)` starts the in-process panel, subscribes to the event stream,
// wires tool hooks and hydrates sessions from OpenCode's session list.

import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AgentPixelStore, VERSION } from "./core.js";
import { startPanel } from "./server.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const UI_DIR = path.resolve(HERE, "..", "ui");

export const EVENT_TYPES = [
  "session.created",
  "session.renamed",
  "session.agent.selected",
  "session.model.selected",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.idle",
  "session.status",
  "session.step.started",
  "session.step.ended",
  "session.usage.updated",
  "session.tool.called",
  "session.tool.success",
  "session.tool.failed",
  "permission.asked",
  "permission.replied",
  "session.archived",
  "session.deleted",
];

function envInt(name, fallback) {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

function safeCall(fn) {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

const AgentPixelPlugin = {
  id: "agent-pixel",
  version: VERSION,

  async setup(ctx) {
    // Hot reload: close a panel left behind by a previous setup().
    const previous = globalThis.__agentPixel;
    if (previous && typeof previous.cleanup === "function") {
      try {
        await previous.cleanup();
      } catch {
        // ignore cleanup failures on reload
      }
    }

    const log = (msg) => {
      try {
        console.log(`[agent-pixel] ${msg}`);
      } catch {
        // logging must never break OpenCode
      }
    };

    const stateDir = process.env.AGENT_PIXEL_STATE_DIR || path.join(os.homedir(), ".agent-pixel");
    const persist = process.env.AGENT_PIXEL_PERSIST !== "0";
    const store = new AgentPixelStore({
      stateDir,
      persist,
      maxSessions: envInt("AGENT_PIXEL_MAX_SESSIONS", 40),
      maxEvents: envInt("AGENT_PIXEL_MAX_EVENTS", 140),
    });
    store.meta = {
      ...(store.meta || {}),
      hostname: os.hostname(),
      loadedAt: Date.now(),
      demo: false,
    };

    // OpenCode version (string or getter depending on runtime).
    try {
      const v = ctx?.app?.version;
      const resolved = typeof v === "function" ? await v() : v;
      if (resolved) store.meta.opencodeVersion = String(resolved);
    } catch {
      // optional metadata
    }

    let panel = null;
    try {
      panel = await startPanel({
        host: process.env.AGENT_PIXEL_HOST || "127.0.0.1",
        port: envInt("AGENT_PIXEL_PORT", 8790),
        uiDir: UI_DIR,
        store,
        log: (msg) => log(msg),
      });
    } catch (e) {
      log(`panel could not start: ${e?.message || e}`);
    }

    const controller = new AbortController();
    let closed = false;
    let hydrating = false;

    // 1) Live OpenCode event stream.
    if (ctx?.event?.subscribe) {
      (async () => {
        try {
          const stream = ctx.event.subscribe({ types: EVENT_TYPES, signal: controller.signal });
          for await (const ev of stream) {
            if (closed) break;
            store.applyEvent(ev);
          }
        } catch (e) {
          if (!closed && e?.name !== "AbortError") log(`event stream stopped: ${e?.message || e}`);
        }
      })();
    } else {
      log("event stream unavailable (ctx.event.subscribe missing); using session polling + tool hooks");
    }

    // 2) Tool hooks give us tool names and inputs (the event stream does not).
    try {
      await ctx?.tool?.hook?.("execute.before", (e) => {
        try {
          store.recordToolBefore(e);
        } catch {
          // never break a tool call because of the panel
        }
      });
      await ctx?.tool?.hook?.("execute.after", (e) => {
        try {
          store.recordToolAfter(e);
        } catch {
          // never break a tool call because of the panel
        }
      });
    } catch (e) {
      log(`tool hooks unavailable: ${e?.message || e}`);
    }

    // 3) Periodic hydration from the session list (titles, models, tokens, cost).
    const hydrate = async () => {
      if (closed || hydrating || !ctx?.session?.list) return;
      hydrating = true;
      try {
        const directory = safeCall(() => ctx.location?.directory) || safeCall(() => ctx.location);
        let res;
        try {
          res = await ctx.session.list(directory ? { directory, limit: store.maxSessions } : { limit: store.maxSessions });
        } catch {
          res = await ctx.session.list();
        }
        const list = Array.isArray(res) ? res : res?.data ?? res?.items;
        if (Array.isArray(list)) store.hydrateSessions(list);
      } catch {
        // Session listing is best-effort; the event stream keeps the panel live.
      } finally {
        hydrating = false;
      }
    };
    hydrate();
    const hydrateTimer = setInterval(hydrate, 12000);
    if (typeof hydrateTimer.unref === "function") hydrateTimer.unref();

    const cleanup = async () => {
      if (closed) return;
      closed = true;
      clearInterval(hydrateTimer);
      try {
        controller.abort();
      } catch {
        // ignore
      }
      try {
        store.flush();
      } catch {
        // ignore
      }
      if (panel) {
        try {
          await panel.close();
        } catch {
          // ignore
        }
      }
      if (globalThis.__agentPixel?.cleanup === cleanup) delete globalThis.__agentPixel;
    };

    globalThis.__agentPixel = { panel, store, cleanup };
    if (panel) log(`panel ready at ${panel.url} (state: ${store.stateDir})`);
    return cleanup;
  },

  // OpenCode 1.x entrypoint (harmless no-op for older runtimes).
  async server() {
    return {};
  },
};

export default AgentPixelPlugin;
export { AgentPixelPlugin, startPanel, AgentPixelStore };
