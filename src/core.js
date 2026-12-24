// Agent Pixel — state store and event reducer.
// Framework-free: takes OpenCode V2 events + tool hook calls and keeps a small,
// privacy-friendly snapshot (titles, tool names, token counts; no prompts/outputs).

import fs from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";

export const VERSION = "0.3.0";

const MAX_SESSIONS = 40;
const MAX_EVENTS = 140;
const MAX_DETAIL = 96;
const MAX_ID = 120;

const ACTIVE = new Set(["working", "waiting"]);
const STATES = ["working", "waiting", "error", "idle"];
const OUTCOMES = ["succeeded", "failed", "interrupted"];
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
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

// Only safe, structural fields are kept as an event hint. Prompts, file
// contents and arbitrary payload strings are intentionally never persisted.
const SUMMARY_KEYS = [
  "command",
  "cmd",
  "filePath",
  "file_path",
  "path",
  "pattern",
  "url",
  "name",
];

export function summarizeInput(input) {
  if (!isPlainObject(input)) return "";
  for (const key of SUMMARY_KEYS) {
    const val = input[key];
    if (typeof val === "string" && val.trim()) return short(val, 72);
  }
  return "";
}

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function finiteNumber(value, fallback = 0) {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function nonNegative(value, fallback = 0) {
  const n = finiteNumber(value, fallback);
  return Number.isFinite(n) ? Math.max(0, n) : fallback;
}

/** Normalise an id coming from state files, events or hooks. Returns "" when unusable. */
function safeId(value) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const id = String(value).replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!id || id.length > MAX_ID || UNSAFE_KEYS.has(id)) return "";
  return id;
}

function sanitizeEvent(raw, now, maxEvents, fallbackId = 0) {
  if (!isPlainObject(raw)) return null;
  return {
    id: Math.floor(nonNegative(raw.id, fallbackId)),
    ts: nonNegative(raw.ts, now) || now,
    kind: short(raw.kind, 24) || "info",
    op: short(raw.op, 24),
    sessionID: safeId(raw.sessionID),
    agent: short(raw.agent, 48),
    detail: short(raw.detail, MAX_DETAIL),
  };
}

function sanitizeLoadedSession(id, raw, now) {
  if (!isPlainObject(raw)) return null;
  const s = {
    id,
    title: short(raw.title, 120),
    parentID: safeId(raw.parentID) || null,
    agent: short(raw.agent, 48),
    model: short(raw.model, 80),
    directory: short(raw.directory, 240),
    state: STATES.includes(raw.state) ? raw.state : "idle",
    outcome: OUTCOMES.includes(raw.outcome) ? raw.outcome : "",
    startedAt: nonNegative(raw.startedAt, now) || now,
    updatedAt: nonNegative(raw.updatedAt, now) || now,
    busySince: nonNegative(raw.busySince, 0) || null,
    endedAt: nonNegative(raw.endedAt, 0) || null,
    currentTool: short(raw.currentTool, 32),
    currentToolStartedAt: nonNegative(raw.currentToolStartedAt, 0) || null,
    lastTool: short(raw.lastTool, 32),
    lastError: short(raw.lastError, 120),
    pendingPermission: "",
    toolCount: Math.floor(nonNegative(raw.toolCount, 0)),
    errors: Math.floor(nonNegative(raw.errors, 0)),
    tokensInput: nonNegative(raw.tokensInput, 0),
    tokensOutput: nonNegative(raw.tokensOutput, 0),
    cost: nonNegative(raw.cost, 0),
  };
  // Nothing is live across a plugin restart: stale working/waiting states become idle.
  if (ACTIVE.has(s.state)) {
    s.state = "idle";
    s.currentTool = "";
    s.currentToolStartedAt = null;
    s.busySince = null;
    s.endedAt = s.endedAt || s.updatedAt;
  }
  return s;
}

export class AgentPixelStore {
  constructor({ stateDir, maxSessions = MAX_SESSIONS, maxEvents = MAX_EVENTS, persist = true } = {}) {
    this.stateDir = stateDir || path.join(os.homedir(), ".agent-pixel");
    this.stateFile = path.join(this.stateDir, "state.json");
    this.maxSessions = Math.min(10000, Math.max(1, Math.floor(nonNegative(maxSessions, MAX_SESSIONS)) || MAX_SESSIONS));
    this.maxEvents = Math.min(10000, Math.max(1, Math.floor(nonNegative(maxEvents, MAX_EVENTS)) || MAX_EVENTS));
    this.persist = persist;
    this.meta = {};
    this._saveTimer = null;
    this._dirty = false;
    this._closed = false;
    this._listeners = new Set();
    this._toolNames = new Map();
    this.state = this._empty();
    if (persist) this.load();
  }

  /** Register a change callback; returns an unsubscribe function. */
  subscribe(fn) {
    if (typeof fn !== "function") return () => {};
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _notify() {
    for (const fn of this._listeners) {
      try {
        fn();
      } catch {
        // a broken listener must never stop the store
      }
    }
  }

  _empty() {
    return {
      version: VERSION,
      createdAt: nowMs(),
      updatedAt: nowMs(),
      sessions: Object.create(null),
      events: [],
      tools: Object.create(null),
      stats: { tools: 0, errors: 0, permissions: 0, eventSeq: 0 },
    };
  }

  load() {
    try {
      if (!fs.existsSync(this.stateFile)) return;
      const raw = JSON.parse(fs.readFileSync(this.stateFile, "utf8"));
      if (!isPlainObject(raw)) return;
      const now = nowMs();
      const s = this._empty();
      s.createdAt = nonNegative(raw.createdAt, s.createdAt) || s.createdAt;
      s.updatedAt = nonNegative(raw.updatedAt, s.updatedAt) || s.updatedAt;
      if (isPlainObject(raw.tools)) {
        for (const [name, count] of Object.entries(raw.tools)) {
          const key = short(name, 32);
          const n = Math.floor(nonNegative(count, 0));
          if (!key || UNSAFE_KEYS.has(key) || n < 1) continue;
          s.tools[key] = n;
        }
      }
      const stats = isPlainObject(raw.stats) ? raw.stats : {};
      s.stats = {
        tools: Math.floor(nonNegative(stats.tools, 0)),
        errors: Math.floor(nonNegative(stats.errors, 0)),
        permissions: Math.floor(nonNegative(stats.permissions, 0)),
        eventSeq: Math.floor(nonNegative(stats.eventSeq, 0)),
      };
      if (Array.isArray(raw.events)) {
        s.events = raw.events
          .slice(0, this.maxEvents)
          .map((e) => sanitizeEvent(e, now, this.maxEvents))
          .filter(Boolean);
      }
      if (isPlainObject(raw.sessions)) {
        for (const [id, item] of Object.entries(raw.sessions)) {
          const key = safeId(id);
          if (!key) continue;
          const clean = sanitizeLoadedSession(key, item, now);
          if (clean) s.sessions[key] = clean;
        }
      }
      this.state = s;
    } catch {
      // Corrupt or unreadable state must never stop the plugin.
    }
  }

  _markDirty() {
    if (this._closed) return;
    this._dirty = true;
    this.state.updatedAt = nowMs();
    this._notify();
    if (!this.persist) return;
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.saveNow();
    }, 900);
    if (typeof this._saveTimer.unref === "function") this._saveTimer.unref();
  }

  saveNow() {
    if (this._closed || !this.persist || !this._dirty) return;
    this._dirty = false;
    let tmp;
    let created = false;
    try {
      fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
      tmp = `${this.stateFile}.${process.pid}.${randomUUID()}.tmp`;
      // State contains local session metadata, including tool hints and paths.
      // Use an exclusive fresh file so a stale temporary file cannot retain
      // permissive permissions; rename also replaces older public-mode state.
      const fd = fs.openSync(tmp, "wx", 0o600);
      created = true;
      try {
        fs.writeFileSync(fd, JSON.stringify(this.state), "utf8");
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, this.stateFile);
      tmp = undefined;
    } catch {
      // Persistence is best-effort; the live panel keeps working in memory.
      if (created && tmp) {
        try { fs.unlinkSync(tmp); } catch { /* temporary file may not exist */ }
      }
    }
  }

  flush() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    if (this._closed) return;
    this._dirty = true;
    this.saveNow();
  }

  close() {
    this.flush();
    this._closed = true;
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
  }

  _session(id) {
    const key = safeId(id);
    if (!key) return null;
    return this.state.sessions[key] || null;
  }

  ensureSession(id, patch = {}) {
    const key = safeId(id);
    if (!key) return null;
    const p = isPlainObject(patch) ? patch : {};
    let s = this.state.sessions[key];
    const now = nowMs();
    if (!s) {
      s = {
        id: key,
        title: "",
        parentID: safeId(p.parentID) || null,
        agent: "",
        model: "",
        directory: "",
        state: "idle",
        outcome: "",
        startedAt: nonNegative(p.startedAt, now) || now,
        updatedAt: nonNegative(p.updatedAt, now) || now,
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
      this.state.sessions[key] = s;
      this._markDirty();
    }
    if (p.parentID !== undefined && !s.parentID) s.parentID = safeId(p.parentID) || null;
    if (p.title && !s.title) s.title = short(p.title, 120);
    if (p.agent && !s.agent) s.agent = short(p.agent, 48);
    if (p.model && !s.model) {
      s.model = typeof p.model === "string" ? short(p.model, 80) : formatModel(p.model);
    }
    if (p.directory && !s.directory) s.directory = short(p.directory, 240);
    if (p.startedAt && !s.startedAt) s.startedAt = nonNegative(p.startedAt, now) || now;
    return s;
  }

  pushEvent(kind, sessionID, agent, op, detail, extra = {}) {
    this.state.stats.eventSeq = (this.state.stats.eventSeq || 0) + 1;
    const cleaned = sanitizeEvent(
      {
        ...(isPlainObject(extra) ? extra : {}),
        id: this.state.stats.eventSeq,
        ts: nowMs(),
        kind,
        op: op || "",
        sessionID: safeId(sessionID),
        agent: agent || "",
        detail: short(detail, MAX_DETAIL),
      },
      nowMs(),
      this.maxEvents,
      this.state.stats.eventSeq
    );
    this.state.events.unshift(cleaned);
    if (this.state.events.length > this.maxEvents) {
      this.state.events.length = this.maxEvents;
    }
    return cleaned;
  }

  hydrateSessions(list = []) {
    if (!Array.isArray(list)) return;
    let changed = false;
    for (const item of list) {
      if (!isPlainObject(item)) continue;
      const id = safeId(item.id);
      if (!id) continue;
      // Sessions without a `time` carry no timestamp; don't fabricate a growing
      // `nowMs()` every hydration (which would re-dirty the store on each poll).
      const startedAt = nonNegative(item.time?.created, 0);
      const updatedAt = nonNegative(item.time?.updated, 0) || startedAt;
      const tokens = isPlainObject(item.tokens) ? item.tokens : {};
      const input = nonNegative(tokens.input, 0);
      const output = nonNegative(tokens.output, 0);
      const cost = nonNegative(item.cost, 0);
      const outcome = OUTCOMES.includes(item.outcome) ? item.outcome : "";
      const title = short(item.title, 120);
      const agent = short(item.agent, 48);
      const model = formatModel(item.model);
      const parentID = safeId(item.parentID) || null;
      const directory = short(item.location?.directory, 240);

      const existing = this._session(id);
      if (existing) {
        if (!existing.title && title) {
          existing.title = title;
          changed = true;
        }
        if (!existing.agent && agent) {
          existing.agent = agent;
          changed = true;
        }
        if (!existing.model && model) {
          existing.model = model;
          changed = true;
        }
        if (!existing.parentID && parentID) {
          existing.parentID = parentID;
          changed = true;
        }
        if (!existing.directory && directory) {
          existing.directory = directory;
          changed = true;
        }
        if (updatedAt > (existing.updatedAt || 0)) {
          existing.updatedAt = updatedAt;
          changed = true;
        }
        if (cost !== (existing.cost || 0)) {
          existing.cost = cost;
          changed = true;
        }
        if (input !== (existing.tokensInput || 0) || output !== (existing.tokensOutput || 0)) {
          existing.tokensInput = input;
          existing.tokensOutput = output;
          changed = true;
        }
        if (outcome && !existing.outcome && !ACTIVE.has(existing.state)) {
          existing.outcome = outcome;
          changed = true;
        }
        continue;
      }
      const s = this.ensureSession(id, {
        parentID,
        title,
        agent,
        model,
        directory,
        startedAt,
        updatedAt,
      });
      if (s) {
        s.updatedAt = Math.max(s.updatedAt || 0, updatedAt);
        s.outcome = outcome;
        s.endedAt = ACTIVE.has(s.state) ? null : updatedAt;
        s.tokensInput = input;
        s.tokensOutput = output;
        s.cost = cost;
        changed = true;
      }
    }
    if (changed) {
      this._prune();
      this._markDirty();
    }
  }

  // ── OpenCode V2 event stream ────────────────────────────────────────────
  applyEvent(ev) {
    if (!isPlainObject(ev) || typeof ev.type !== "string" || !ev.type) return;
    const data = isPlainObject(ev.data) ? ev.data : {};
    const sid = safeId(data.sessionID);
    const now = nowMs();
    const type = ev.type;

    const touch = (s) => {
      if (!s) return;
      s.updatedAt = now;
      this._prune(s.id);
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
        if (data.agent) s.agent = short(data.agent, 48);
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
        if (s.state === "waiting") return;
        if (s.state !== "working") {
          s.state = "working";
          s.outcome = "";
          s.endedAt = null;
        }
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
        else if (isPlainObject(data.status)) statusType = String(data.status.type || "");
        if (statusType === "busy" || statusType === "retry") {
          if (s.state !== "waiting") s.state = "working";
          s.busySince = s.busySince || now;
          s.endedAt = null;
        } else if (statusType === "idle") {
          if (ACTIVE.has(s.state)) {
            s.state = "idle";
            s.busySince = null;
            s.currentTool = "";
            s.currentToolStartedAt = null;
            s.pendingPermission = "";
            s.endedAt = now;
          }
        }
        touch(s);
        break;
      }
      case "session.usage.updated": {
        const s = this.ensureSession(sid);
        if (!s) return;
        const tokens = isPlainObject(data.tokens) ? data.tokens : {};
        s.tokensInput = nonNegative(tokens.input, 0);
        s.tokensOutput = nonNegative(tokens.output, 0);
        const cost = finiteNumber(data.cost, NaN);
        if (Number.isFinite(cost) && cost >= 0) s.cost = cost;
        touch(s);
        break;
      }
      case "session.step.ended": {
        // Carries the step's cost/token usage; keep counters fresh when a
        // runtime emits step events without a separate usage.updated event.
        const s = this._session(sid);
        if (!s) return;
        if (isPlainObject(data.tokens)) {
          s.tokensInput = nonNegative(data.tokens.input, s.tokensInput || 0);
          s.tokensOutput = nonNegative(data.tokens.output, s.tokensOutput || 0);
        }
        const cost = finiteNumber(data.cost, NaN);
        if (Number.isFinite(cost) && cost >= 0) s.cost = cost;
        touch(s);
        break;
      }
      case "permission.asked": {
        const s = this.ensureSession(sid);
        if (!s) return;
        const target = Array.isArray(data.resources) && data.resources.length ? short(data.resources[0], 56) : "";
        const action = short(data.action, 32) || "permission";
        const detail = `${action}${target ? " · " + target : ""}`;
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
      // Fallback tool tracking for runtimes where execute.before/after hooks are unavailable.
      case "session.tool.input.started": {
        if (this.meta.toolHooks || !sid || !data.id) break;
        if (this._toolNames.size > 500) this._toolNames.clear();
        this._toolNames.set(`${sid}:${short(data.id, 64)}`, short(data.name, 32) || "tool");
        break;
      }
      case "session.tool.called": {
        if (this.meta.toolHooks || !sid) break;
        const s = this.ensureSession(sid);
        const tkey = `${sid}:${short(data.id, 64)}`;
        const tool = this._toolNames.get(tkey) || "tool";
        this._toolNames.delete(tkey);
        this.recordToolBefore({ sessionID: sid, tool, input: data.input, agent: s?.agent || "" });
        break;
      }
      case "session.tool.success":
      case "session.tool.failed": {
        if (this.meta.toolHooks || !sid) break;
        if (type === "session.tool.success") {
          this.recordToolAfter({ sessionID: sid, status: "completed" });
        } else {
          this.recordToolAfter({ sessionID: sid, status: "error", error: data.error });
        }
        break;
      }
      default:
        break;
    }
  }

  // ── Tool hooks (execute.before / execute.after) ─────────────────────────
  recordToolBefore(e) {
    if (!isPlainObject(e)) return;
    const sid = safeId(e.sessionID);
    if (!sid) return;
    const now = nowMs();
    const tool = short(e.tool, 32) || "tool";
    const s = this.ensureSession(sid, { agent: e.agent || "" });
    if (!s) return;
    if (e.agent && !s.agent) s.agent = short(e.agent, 48);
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
    this._prune(sid);
    this._markDirty();
  }

  recordToolAfter(e) {
    if (!isPlainObject(e)) return;
    const sid = safeId(e.sessionID);
    const s = this._session(sid);
    if (!s) return;
    const now = nowMs();
    const tool = short(e.tool, 32) || s.currentTool || "tool";
    const status = String(e.status || (e.error ? "error" : "completed"));
    const failed = !["completed", "ok", "success", "done"].includes(status.toLowerCase()) || !!e.error;
    if (failed) {
      const msg = short(e.error?.message || e.error?.type || e.error || status, 72) || "error";
      s.errors = (s.errors || 0) + 1;
      s.lastError = msg;
      this.state.stats.errors = (this.state.stats.errors || 0) + 1;
      this.pushEvent("error", sid, s.agent, "tool_failed", `${tool}: ${msg}`);
    }
    if (s.currentTool === tool || !e.tool) {
      s.currentTool = "";
      s.currentToolStartedAt = null;
    }
    s.updatedAt = now;
    this._markDirty();
  }

  _prune(protectId) {
    const entries = Object.values(this.state.sessions);
    if (entries.length <= this.maxSessions) return;
    const keep = new Set();
    if (protectId && this.state.sessions[protectId]) keep.add(protectId);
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
