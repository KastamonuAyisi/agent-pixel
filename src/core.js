// Agent Pixel — state store and event reducer.
// Framework-free: takes OpenCode V2 events + tool hook calls and keeps a small,
// privacy-friendly snapshot (titles, tool names, token counts; no prompts/outputs).

import fs from "node:fs";
import path from "node:path";

export const VERSION = "0.1.0";

const MAX_SESSIONS = 40;
const MAX_EVENTS = 140;
const MAX_DETAIL = 96;

const ACTIVE = new Set(["working", "waiting"]);
const ORDER = { working: 0, waiting: 1, error: 2, idle: 3 };

function nowMs() {
  return Date.now();
}

function short(value, max = MAX_DETAIL) {
  if (value == null) return "";
  let text = String(value);
  try {
    if (typeof value === "object") {
      if (value.message) text = String(value.message);
      else if (value.type) text = String(value.type);
      else text = JSON.stringify(value);
    }
  } catch {
    text = String(value);
  }
  text = text.replace(/\s+/g, " ").trim();
  if (text.length > max) text = text.slice(0, max - 1) + "…";
  return text;
}

export function formatModel(model) {
  if (!model || typeof model !== "object") return "";
  const provider = String(model.providerID || model.provider || "").trim();
  const id = String(model.id || model.modelID || model.model || "").trim();
  if (provider && id) return `${provider}/${id}`;
  return id || provider;
}

export function summarizeInput(input) {
  if (!input || typeof input !== "object") return "";
  const keys = [
    "command",
    "cmd",
    "filePath",
    "file_path",
    "path",
    "pattern",
    "query",
    "url",
    "description",
    "prompt",
    "name",
  ];
  for (const key of keys) {
    const val = input[key];
    if (typeof val === "string" && val.trim()) return short(val, 72);
  }
  for (const val of Object.values(input)) {
    if (typeof val === "string" && val.trim()) return short(val, 72);
  }
  return "";
}

function tokenTotal(tokens) {
  if (!tokens || typeof tokens !== "object") return 0;
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return num(tokens.input) + num(tokens.output);
}

export class AgentPixelStore {
  constructor({ stateDir, maxSessions = MAX_SESSIONS, maxEvents = MAX_EVENTS, persist = true }) {
    this.stateDir = stateDir || path.join(process.env.HOME || process.cwd(), ".agent-pixel");
    this.stateFile = path.join(this.stateDir, "state.json");
    this.maxSessions = maxSessions;
    this.maxEvents = maxEvents;
    this.persist = persist;
    this.meta = {};
    this._saveTimer = null;
    this._dirty = false;
    this.state = this._empty();
    if (persist) this.load();
  }

  _empty() {
    return {
      version: VERSION,
      createdAt: nowMs(),
      updatedAt: nowMs(),
      sessions: {},
      events: [],
      tools: {},
      stats: { tools: 0, errors: 0, permissions: 0, eventSeq: 0 },
    };
  }

  load() {
    try {
      if (!fs.existsSync(this.stateFile)) return;
      const raw = JSON.parse(fs.readFileSync(this.stateFile, "utf8"));
      if (!raw || typeof raw !== "object") return;
      const s = this._empty();
      s.createdAt = Number(raw.createdAt) || s.createdAt;
      s.updatedAt = Number(raw.updatedAt) || s.updatedAt;
      s.tools = raw.tools && typeof raw.tools === "object" ? raw.tools : {};
      s.stats = { ...s.stats, ...(raw.stats && typeof raw.stats === "object" ? raw.stats : {}) };
      s.events = Array.isArray(raw.events) ? raw.events.filter((e) => e && typeof e === "object") : [];
      const sessions = raw.sessions && typeof raw.sessions === "object" ? raw.sessions : {};
      for (const [id, item] of Object.entries(sessions)) {
        if (!item || typeof item !== "object") continue;
        // Nothing is live across a plugin restart: stale working states become idle.
        if (ACTIVE.has(item.state)) {
          item.state = "idle";
          item.currentTool = "";
          item.busySince = null;
        }
        item.pendingPermission = "";
        sessions[id] = item;
      }
      s.sessions = sessions;
      this.state = s;
    } catch {
      // Corrupt or unreadable state must never stop the plugin.
    }
  }

  _markDirty() {
    this._dirty = true;
    this.state.updatedAt = nowMs();
    if (!this.persist) return;
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.saveNow();
    }, 900);
    if (typeof this._saveTimer.unref === "function") this._saveTimer.unref();
  }

  saveNow() {
    if (!this.persist || !this._dirty) return;
    this._dirty = false;
    try {
      fs.mkdirSync(this.stateDir, { recursive: true });
      const tmp = `${this.stateFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state), "utf8");
      fs.renameSync(tmp, this.stateFile);
    } catch {
      // Persistence is best-effort; the live panel keeps working in memory.
    }
  }

  flush() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    this._dirty = true;
    this.saveNow();
  }

  _session(id) {
    return this.state.sessions[id] || null;
  }

  ensureSession(id, patch = {}) {
    if (!id) return null;
    let s = this.state.sessions[id];
    const now = nowMs();
    if (!s) {
      s = {
        id,
        title: "",
        parentID: patch.parentID || null,
        agent: "",
        model: "",
        directory: "",
        state: "idle",
        outcome: "",
        startedAt: patch.startedAt || now,
        updatedAt: patch.updatedAt || now,
        busySince: null,
        endedAt: null,
        currentTool: "",
        currentToolStartedAt: null,
        lastTool: "",
        lastError: "",
        pendingPermission: "",
        toolCount: 0,
        errors: 0,
        tokensInput: 0,
        tokensOutput: 0,
        cost: 0,
      };
      this.state.sessions[id] = s;
      this._markDirty();
    }
    if (patch.parentID !== undefined && !s.parentID) s.parentID = patch.parentID || null;
    if (patch.title && !s.title) s.title = short(patch.title, 120);
    if (patch.agent && !s.agent) s.agent = String(patch.agent);
    if (patch.model && !s.model) s.model = formatModel(patch.model);
    if (patch.directory && !s.directory) s.directory = String(patch.directory);
    if (patch.startedAt && !s.startedAt) s.startedAt = Number(patch.startedAt) || now;
    return s;
  }

  pushEvent(kind, sessionID, agent, op, detail, extra = {}) {
    this.state.stats.eventSeq = (this.state.stats.eventSeq || 0) + 1;
    const ev = {
      id: this.state.stats.eventSeq,
      ts: nowMs(),
      kind,
      op: op || "",
      sessionID: sessionID || "",
      agent: agent || "",
      detail: short(detail, MAX_DETAIL),
      ...(extra && typeof extra === "object" ? extra : {}),
    };
    this.state.events.unshift(ev);
    if (this.state.events.length > this.maxEvents) {
      this.state.events.length = this.maxEvents;
    }
    return ev;
  }

  hydrateSessions(list = []) {
    if (!Array.isArray(list)) return;
    let changed = false;
    for (const item of list) {
      if (!item || !item.id) continue;
      const existing = this.state.sessions[item.id];
      const startedAt = item.time?.created || nowMs();
      const updatedAt = item.time?.updated || startedAt;
      const tokens = item.tokens || {};
      if (existing) {
        if (!existing.title && item.title) {
          existing.title = short(item.title, 120);
          changed = true;
        }
        if (!existing.agent && item.agent) {
          existing.agent = String(item.agent);
          changed = true;
        }
        if (!existing.model && item.model) {
          existing.model = formatModel(item.model);
          changed = true;
        }
        if (!existing.parentID && item.parentID) {
          existing.parentID = item.parentID;
          changed = true;
        }
        if (!existing.directory && item.location?.directory) {
          existing.directory = String(item.location.directory);
          changed = true;
        }
        if (typeof item.cost === "number" && item.cost > (existing.cost || 0)) {
          existing.cost = item.cost;
          changed = true;
        }
        const tt = tokenTotal(tokens);
        if (tt > (existing.tokensInput || 0) + (existing.tokensOutput || 0)) {
          existing.tokensInput = Number(tokens.input) || 0;
          existing.tokensOutput = Number(tokens.output) || 0;
          changed = true;
        }
        continue;
      }
      const s = this.ensureSession(item.id, {
        parentID: item.parentID || null,
        title: item.title || "",
        agent: item.agent || "",
        model: item.model || "",
        directory: item.location?.directory || "",
        startedAt,
        updatedAt,
      });
      if (s) {
        s.updatedAt = updatedAt;
        s.outcome = typeof item.outcome === "string" ? item.outcome : "";
        s.endedAt = !ACTIVE.has(s.state) ? updatedAt : null;
        s.tokensInput = Number(tokens.input) || 0;
        s.tokensOutput = Number(tokens.output) || 0;
        s.cost = Number(item.cost) || 0;
        changed = true;
      }
    }
    if (changed) this._prune();
    this._markDirty();
  }

  // ── OpenCode V2 event stream ────────────────────────────────────────────
  applyEvent(ev) {
    if (!ev || typeof ev !== "object" || !ev.type) return;
    const data = ev.data && typeof ev.data === "object" ? ev.data : {};
    const sid = data.sessionID;
    const now = nowMs();
    const type = ev.type;

    const touch = (s) => {
      if (!s) return;
      s.updatedAt = now;
      this._markDirty();
    };

    switch (type) {
      case "session.created": {
        const s = this.ensureSession(sid, {
          parentID: data.parentID || null,
          title: data.title || "New session",
          agent: data.agent || "",
          model: data.model || "",
          directory: data.location?.directory || "",
          startedAt: Number(ev.created) || now,
          updatedAt: Number(ev.created) || now,
        });
        if (!s) return;
        if (data.title) s.title = short(data.title, 120);
        touch(s);
        this.pushEvent("session", sid, s.agent, "created", s.parentID ? `${s.title} (subagent)` : s.title);
        break;
      }
      case "session.renamed": {
        const s = this.ensureSession(sid);
        if (!s) return;
        s.title = short(data.title || s.title, 120);
        touch(s);
        break;
      }
      case "session.agent.selected": {
        const s = this.ensureSession(sid);
        if (!s) return;
        if (data.agent) s.agent = String(data.agent);
        touch(s);
        break;
      }
      case "session.model.selected": {
        const s = this.ensureSession(sid);
        if (!s) return;
        const m = formatModel(data.model);
        if (m) s.model = m;
        touch(s);
        break;
      }
      case "session.execution.started": {
        const s = this.ensureSession(sid);
        if (!s) return;
        s.state = "working";
        s.outcome = "";
        s.busySince = s.busySince || now;
        s.endedAt = null;
        s.lastError = "";
        touch(s);
        this.pushEvent("session", sid, s.agent, "started", s.title || sid);
        break;
      }
      case "session.step.started": {
        const s = this.ensureSession(sid);
        if (!s) return;
        if (s.state !== "waiting") s.state = "working";
        s.busySince = s.busySince || now;
        touch(s);
        break;
      }
      case "session.execution.succeeded": {
        const s = this.ensureSession(sid);
        if (!s) return;
        s.state = "idle";
        s.outcome = "succeeded";
        s.busySince = null;
        s.currentTool = "";
        s.currentToolStartedAt = null;
        s.pendingPermission = "";
        s.endedAt = now;
        touch(s);
        this.pushEvent("done", sid, s.agent, "finished", s.title || sid);
        break;
      }
      case "session.execution.failed": {
        const s = this.ensureSession(sid);
        if (!s) return;
        const msg = short(data.error?.message || data.error?.type || "failed", 72);
        s.state = "error";
        s.outcome = "failed";
        s.busySince = null;
        s.currentTool = "";
        s.currentToolStartedAt = null;
        s.pendingPermission = "";
        s.lastError = msg;
        s.errors = (s.errors || 0) + 1;
        s.endedAt = now;
        this.state.stats.errors = (this.state.stats.errors || 0) + 1;
        touch(s);
        this.pushEvent("error", sid, s.agent, "failed", `${s.title || sid}: ${msg}`);
        break;
      }
      case "session.execution.interrupted": {
        const s = this.ensureSession(sid);
        if (!s) return;
        s.state = "idle";
        s.outcome = "interrupted";
        s.busySince = null;
        s.currentTool = "";
        s.currentToolStartedAt = null;
        s.pendingPermission = "";
        s.endedAt = now;
        touch(s);
        this.pushEvent("info", sid, s.agent, "interrupted", s.title || sid);
        break;
      }
      case "session.idle":
      case "session.status": {
        const s = this.ensureSession(sid);
        if (!s) return;
        let statusType = "";
        if (type === "session.idle") statusType = "idle";
        else if (typeof data.status === "string") statusType = data.status;
        else if (data.status && typeof data.status === "object") statusType = data.status.type || "";
        if (statusType === "busy") {
          s.state = "working";
          s.busySince = s.busySince || now;
        } else if (statusType === "retry") {
          s.state = "working";
          s.busySince = s.busySince || now;
        } else if (statusType === "idle") {
          if (s.state === "working" || s.state === "waiting") {
            s.state = "idle";
            s.busySince = null;
            s.currentTool = "";
            s.currentToolStartedAt = null;
            s.pendingPermission = "";
          }
        }
        touch(s);
        break;
      }
      case "session.usage.updated": {
        const s = this.ensureSession(sid);
        if (!s) return;
        const tokens = data.tokens || {};
        s.tokensInput = Number(tokens.input) || 0;
        s.tokensOutput = Number(tokens.output) || 0;
        s.cost = Number(data.cost) || s.cost || 0;
        touch(s);
        break;
      }
      case "permission.asked": {
        const s = this.ensureSession(sid);
        if (!s) return;
        const target = Array.isArray(data.resources) && data.resources.length ? data.resources[0] : "";
        const detail = `${data.action || "permission"}${target ? " · " + short(target, 56) : ""}`;
        s.state = "waiting";
        s.pendingPermission = detail;
        touch(s);
        this.state.stats.permissions = (this.state.stats.permissions || 0) + 1;
        this.pushEvent("permission", sid, s.agent, "asked", detail);
        break;
      }
      case "permission.replied": {
        const s = this.ensureSession(sid);
        if (!s) return;
        s.pendingPermission = "";
        if (s.state === "waiting") s.state = s.busySince ? "working" : "idle";
        touch(s);
        break;
      }
      case "session.archived":
      case "session.deleted": {
        const s = this._session(sid);
        if (s) {
          delete this.state.sessions[sid];
          this._markDirty();
        }
        break;
      }
      default:
        break;
    }
  }

  // ── Tool hooks (execute.before / execute.after) ─────────────────────────
  recordToolBefore(e) {
    if (!e || !e.sessionID) return;
    const now = nowMs();
    const sid = String(e.sessionID);
    const tool = String(e.tool || "tool");
    const s = this.ensureSession(sid, { agent: e.agent || "" });
    if (!s) return;
    if (e.agent && !s.agent) s.agent = String(e.agent);
    if (s.state !== "waiting") s.state = "working";
    s.busySince = s.busySince || now;
    s.currentTool = tool;
    s.currentToolStartedAt = now;
    s.lastTool = tool;
    s.toolCount = (s.toolCount || 0) + 1;
    s.updatedAt = now;
    this.state.tools[tool] = (Number(this.state.tools[tool]) || 0) + 1;
    this.state.stats.tools = (this.state.stats.tools || 0) + 1;
    const sum = summarizeInput(e.input);
    this.pushEvent("tool", sid, s.agent, "started", sum ? `${tool} · ${sum}` : tool);
    this._markDirty();
  }

  recordToolAfter(e) {
    if (!e || !e.sessionID) return;
    const now = nowMs();
    const sid = String(e.sessionID);
    const s = this._session(sid);
    if (!s) return;
    const tool = String(e.tool || s.currentTool || "tool");
    const status = String(e.status || (e.error ? "error" : "completed"));
    const failed = !["completed", "ok", "success", "done"].includes(status.toLowerCase()) || !!e.error;
    const ms = s.currentToolStartedAt ? Math.max(0, now - s.currentToolStartedAt) : null;
    if (failed) {
      const msg = short(e.error?.message || e.error?.type || e.error || status, 72);
      s.errors = (s.errors || 0) + 1;
      s.lastError = msg;
      this.state.stats.errors = (this.state.stats.errors || 0) + 1;
      this.pushEvent("error", sid, s.agent, "tool_failed", `${tool}: ${msg}`);
    }
    if (s.currentTool === tool) {
      s.currentTool = "";
      s.currentToolStartedAt = null;
    }
    s.updatedAt = now;
    this._markDirty();
  }

  _prune() {
    const entries = Object.values(this.state.sessions);
    if (entries.length <= this.maxSessions) return;
    const keep = new Set();
    for (const s of entries) if (ACTIVE.has(s.state)) keep.add(s.id);
    const rest = entries
      .filter((s) => !keep.has(s.id))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    for (const s of rest) {
      if (keep.size >= this.maxSessions) break;
      keep.add(s.id);
    }
    for (const s of entries) {
      if (!keep.has(s.id)) delete this.state.sessions[s.id];
    }
  }

  snapshot() {
    const sessions = Object.values(this.state.sessions)
      .map((s) => {
        const active = ACTIVE.has(s.state);
        return {
          id: s.id,
          title: s.title || "New session",
          parentID: s.parentID || null,
          subagent: !!s.parentID,
          agent: s.agent || "agent",
          model: s.model || "",
          directory: s.directory || "",
          state: s.state,
          outcome: s.outcome || "",
          startedAt: s.startedAt || null,
          updatedAt: s.updatedAt || null,
          busySince: active ? s.busySince || null : null,
          elapsedMs: active && s.busySince ? Math.max(0, nowMs() - s.busySince) : null,
          currentTool: s.currentTool || "",
          lastTool: s.lastTool || "",
          lastError: s.lastError || "",
          pendingPermission: s.pendingPermission || "",
          toolCount: s.toolCount || 0,
          errors: s.errors || 0,
          tokensInput: s.tokensInput || 0,
          tokensOutput: s.tokensOutput || 0,
          tokensTotal: (s.tokensInput || 0) + (s.tokensOutput || 0),
          cost: s.cost || 0,
        };
      })
      .sort((a, b) => {
        const oa = ORDER[a.state] ?? 9;
        const ob = ORDER[b.state] ?? 9;
        if (oa !== ob) return oa - ob;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });

    const toolList = Object.entries(this.state.tools)
      .map(([name, count]) => ({ name, count: Number(count) || 0 }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 12);

    const counts = { working: 0, waiting: 0, error: 0, idle: 0 };
    for (const s of sessions) counts[s.state] = (counts[s.state] || 0) + 1;
    let totalTokens = 0;
    let totalCost = 0;
    for (const s of sessions) {
      totalTokens += s.tokensTotal;
      totalCost += s.cost || 0;
    }

    return {
      version: VERSION,
      updatedAt: nowMs(),
      demo: !!this.meta.demo,
      plugin: {
        alive: true,
        version: VERSION,
        demo: !!this.meta.demo,
        opencodeVersion: this.meta.opencodeVersion || "",
        hostname: this.meta.hostname || "",
        port: this.meta.port || 0,
        stateDir: this.stateDir,
        loadedAt: this.meta.loadedAt || this.state.createdAt || null,
      },
      sessions,
      events: this.state.events.slice(0, this.maxEvents),
      tools: toolList,
      stats: {
        sessions: sessions.length,
        working: counts.working,
        waiting: counts.waiting,
        error: counts.error,
        idle: counts.idle,
        subagents: sessions.filter((s) => s.subagent).length,
        tools: this.state.stats.tools || 0,
        errors: this.state.stats.errors || 0,
        permissions: this.state.stats.permissions || 0,
        totalTokens,
        totalCost,
      },
    };
  }
}
