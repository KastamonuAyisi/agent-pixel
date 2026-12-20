import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { VERSION } from "../src/core.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("dashboard inline script parses and keeps the empty-state hint well-formed", () => {
  const html = read("ui/index.html");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 1);
  const js = scripts[0];
  assert.doesNotThrow(() => new vm.Script(js, { filename: "ui/index.html" }));
  assert.match(js, /function esc\(s\)/);
  assert.ok(!js.includes("{k}agent-pixel demo"), "placeholder collision would emit an unclosed <code> tag");
  assert.ok(js.includes("{open}agent-pixel demo{close}"));
  assert.ok(!/innerHTML\s*=\s*[^;]*\+\s*[a-zA-Z_$][\w$]*\s*\+\s*["']</.test(js), "no raw concatenation into innerHTML");
  // Every write to innerHTML should come from a template built with esc(...) or static markup.
  const assignments = [...js.matchAll(/\.innerHTML\s*=\s*([^;]+);/g)].map((m) => m[1]);
  assert.ok(assignments.length > 5);
  for (const expr of assignments) {
    const looksSafe =
      /^("|')/.test(expr.trim()) ||
      expr.includes("esc(") ||
      expr.includes("fmt(T.emptyHint") ||
      expr.includes(".map(") ||
      expr.includes("bar(") ||
      expr.includes("html") ||
      expr.includes("'.innerHTML");
    assert.ok(looksSafe, `unexpected innerHTML source: ${expr.slice(0, 90)}`);
  }
});

test("PWA manifest and icons are valid and complete", () => {
  const manifest = JSON.parse(read("ui/manifest.webmanifest"));
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  const sizes = manifest.icons.map((i) => i.sizes);
  assert.ok(sizes.includes("192x192"));
  assert.ok(sizes.includes("512x512"));
  assert.ok(manifest.icons.some((i) => String(i.purpose || "").includes("maskable")));
  for (const icon of manifest.icons) {
    const buf = fs.readFileSync(path.join(ROOT, "ui", path.basename(icon.src)));
    assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `${icon.src} is not a PNG`);
    const [ew, eh] = icon.sizes.split("x").map(Number);
    assert.equal(buf.readUInt32BE(16), ew, `${icon.src} width`);
    assert.equal(buf.readUInt32BE(20), eh, `${icon.src} height`);
  }
});

test("service worker cache version matches the release and never touches /api/", () => {
  const sw = read("ui/sw.js");
  assert.ok(sw.includes(`const CACHE = "agent-pixel-${VERSION}"`), "SW cache name must be bumped with the version");
  assert.ok(sw.includes('url.pathname.startsWith("/api/")'));
  const fetchBlock = sw.slice(sw.indexOf('addEventListener("fetch"'));
  const apiLine = fetchBlock.split("\n").find((l) => l.includes('startsWith("/api/")'));
  assert.ok(apiLine && apiLine.includes("return"), "API requests must bypass the service worker entirely");
});

test("README documents install, configuration, limits and project policies", () => {
  const md = read("README.md");
  for (const needle of [
    "opencode plugin add github:KastamonuAyisi/agent-pixel",
    "AGENT_PIXEL_PORT",
    "AGENT_PIXEL_HOST",
    "AGENT_PIXEL_STATE_DIR",
    "AGENT_PIXEL_PERSIST",
    "AGENT_PIXEL_MAX_SESSIONS",
    "AGENT_PIXEL_MAX_EVENTS",
    "AGENT_PIXEL_ALLOWED_HOSTS",
    "SECURITY.md",
    "CHANGELOG.md",
    "CONTRIBUTING.md",
    VERSION,
  ]) {
    assert.ok(md.includes(needle), `README.md is missing: ${needle}`);
  }
  for (const doc of ["SECURITY.md", "CHANGELOG.md", "CONTRIBUTING.md", "LICENSE", "docs/screenshot.png"]) {
    assert.ok(fs.existsSync(path.join(ROOT, doc)), `${doc} should exist`);
  }
});
