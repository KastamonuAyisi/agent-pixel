// Agent Pixel — demo mode: a small scripted "agent crew" so the panel is
// explorable without OpenCode (standalone CLI `agent-pixel --demo`).

const TOOLS_MAIN = [
  { tool: "read", input: { filePath: "src/auth/session.ts" } },
  { tool: "grep", input: { pattern: "verifyToken" } },
  { tool: "edit", input: { filePath: "src/auth/session.ts" } },
  { tool: "bash", input: { command: "npm test -- auth" } },
  { tool: "edit", input: { filePath: "src/auth/middleware.ts" } },
  { tool: "read", input: { filePath: "test/auth.test.ts" } },
];

const TOOLS_EXPLORE = [
  { tool: "glob", input: { pattern: "**/*.test.ts" } },
  { tool: "grep", input: { pattern: "vi.mock" } },
];

const TOOLS_REVIEW = [
  { tool: "bash", input: { command: "git diff --stat" } },
  { tool: "read", input: { filePath: "src/payments/charge.ts" } },
  { tool: "read", input: { filePath: "src/payments/refund.ts" } },
];

function tokens(input, output, cached = 0) {
  return { input, output, reasoning: 0, cache: { read: cached, write: 0 } };
}

/** Attach fake sessions to a store. */
function seed(store) {
  const now = Date.now();
  const created = (sid, extra) =>
    store.applyEvent({
      type: "session.created",
      created: now,
      data: {
        sessionID: sid,
        title: extra.title,
        agent: extra.agent,
        model: extra.model,
        parentID: extra.parentID || null,
        location: { directory: "~/demo/agent-pixel" },
      },
    });

  created("ses_demo_main", {
    title: "Refactor auth middleware",
    agent: "build",
    model: { providerID: "deepseek", id: "deepseek-flash" },
  });
  created("ses_demo_explore", {
    title: "Explore plugin test setup",
    agent: "explore",
    model: { providerID: "deepseek", id: "deepseek-flash" },
    parentID: "ses_demo_main",
  });
  created("ses_demo_review", {
    title: "Review payment diff",
    agent: "reviewer",
    model: { providerID: "deepseek", id: "deepseek-v4-pro" },
  });
  created("ses_demo_plan", {
    title: "Plan offline sync",
    agent: "planner",
    model: { providerID: "deepseek", id: "deepseek-v4-pro" },
  });
}

export function startDemo(store, { tickMs = 1300 } = {}) {
  seed(store);
  store.meta = { ...(store.meta || {}), demo: true };
  store.state.stats.tools = 0;
  store.state.stats.errors = 0;
  store.state.stats.permissions = 0;

  const ev = (type, data) => store.applyEvent({ type, data });
  const timers = new Set();
  let stopped = false;
  let mainCount = 0;
  let reviewCount = 0;
  let round = 1;

  function later(fn, ms) {
    if (stopped) return;
    const t = setTimeout(() => {
      timers.delete(t);
      if (!stopped) {
        try {
          fn();
        } catch {
          // demo must never crash the server
        }
      }
    }, ms);
    if (typeof t.unref === "function") t.unref();
    timers.add(t);
  }

  function tool(sid, item, agent, delay = 750) {
    later(() => store.recordToolBefore({ sessionID: sid, tool: item.tool, input: item.input, agent }), 0);
    later(() => store.recordToolAfter({ sessionID: sid, tool: item.tool, status: "completed" }), delay);
  }

  // Each round is a short action list; one action runs per tick.
  function buildRound(r) {
    const subSid = `ses_demo_sub_${r}`;
    const mainUsage = () =>
      ev("session.usage.updated", {
        sessionID: "ses_demo_main",
        cost: Number((0.012 + mainCount * 0.0041).toFixed(4)),
        tokens: tokens(1400 + mainCount * 610, 190 + mainCount * 135, 9000 + mainCount * 3200),
      });
    const mainTool = () => {
      const item = TOOLS_MAIN[mainCount % TOOLS_MAIN.length];
      mainCount++;
      tool("ses_demo_main", item, "build", 700);
      mainUsage();
    };
    const reviewTool = () => {
      const item = TOOLS_REVIEW[Math.min(reviewCount, TOOLS_REVIEW.length - 1)];
      reviewCount++;
      tool("ses_demo_review", item, "reviewer", 800);
    };

    const acts = [];
    acts.push(() => {
      if (r > 1) ev("session.deleted", { sessionID: `ses_demo_sub_${r - 1}` });
      ev("session.execution.started", { sessionID: "ses_demo_main" });
      ev("session.execution.started", { sessionID: "ses_demo_review" });
      ev("session.created", {
        sessionID: subSid,
        title: `Explore test setup #${r}`,
        agent: "explore",
        model: { providerID: "deepseek", id: "deepseek-flash" },
        parentID: "ses_demo_main",
        location: { directory: "~/demo/agent-pixel" },
      });
      ev("session.execution.started", { sessionID: subSid });
    });
    acts.push(() => {
      mainTool();
      tool(subSid, TOOLS_EXPLORE[0], "explore", 600);
    });
    acts.push(() => {
      mainTool();
      reviewTool(); // bash
    });
    acts.push(() => {
      mainTool();
      ev("permission.asked", {
        id: `perm_demo_${r}`,
        sessionID: "ses_demo_review",
        action: "bash",
        resources: ["git diff --stat"],
      });
      later(
        () =>
          ev("permission.replied", {
            sessionID: "ses_demo_review",
            requestID: `perm_demo_${r}`,
            reply: "once",
          }),
        2500
      );
    });
    acts.push(() => {
      mainTool();
      tool(subSid, TOOLS_EXPLORE[1], "explore", 600);
    });
    acts.push(() => {
      ev("session.execution.succeeded", { sessionID: subSid });
      ev("session.usage.updated", {
        sessionID: subSid,
        cost: 0.0042,
        tokens: tokens(2400 + r * 300, 380 + r * 40, 6200 + r * 900),
      });
      reviewTool(); // read charge.ts
    });
    acts.push(() => {
      mainTool();
      reviewTool(); // read refund.ts
    });
    acts.push(() => {
      mainTool();
      ev("session.execution.succeeded", { sessionID: "ses_demo_review" });
      ev("session.usage.updated", {
        sessionID: "ses_demo_review",
        cost: Number((0.0381 + (r - 1) * 0.0126).toFixed(4)),
        tokens: tokens(9200 + r * 2100, 1150 + r * 260, 21400 + r * 5200),
      });
    });
    while (acts.length < 12) acts.push(() => mainTool());
    acts.push(() => {
      ev("session.execution.succeeded", { sessionID: "ses_demo_main" });
      mainUsage();
    });
    acts.push(() => {});
    return acts;
  }

  let queue = [];

  function tick() {
    if (stopped) return;
    if (!queue.length) {
      round++;
      queue = buildRound(round);
    }
    const fn = queue.shift();
    if (fn) {
      try {
        fn();
      } catch {
        // ignore demo hiccups
      }
    }
    later(tick, tickMs);
  }

  // Kick off: planner already finished, main crew starts on the first ticks.
  ev("session.execution.succeeded", { sessionID: "ses_demo_plan" });
  ev("session.usage.updated", {
    sessionID: "ses_demo_plan",
    cost: 0.0186,
    tokens: tokens(5400, 720, 9800),
  });
  queue = buildRound(round);
  later(tick, 400);

  return function stopDemo() {
    stopped = true;
    for (const t of timers) clearTimeout(t);
    timers.clear();
  };
}
