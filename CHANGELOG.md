# Changelog

All notable changes to Agent Pixel are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.2.0] — 2026-12-20

Hardening and polish release: ready for anyone to clone and run.

### Added

- CI workflow (GitHub Actions) running syntax checks and the full test suite on Linux and Windows with Node 18, 20 and 22.
- `SECURITY.md`, `CONTRIBUTING.md`, this `CHANGELOG.md` and `.gitattributes` for consistent LF line endings.
- `AGENT_PIXEL_ALLOWED_HOSTS` env var for reverse-proxy setups.
- CLI: `--state-dir <dir>` flag, `--port=…`/`--host=…` forms, explicit CLI flags now override environment variables, invalid flags/values exit with code `2` and a clear message, `agent-pixel open` finds the running panel even when it fell back to another port.
- Tool-tracking fallback from `session.tool.input.started` / `session.tool.called` / `session.tool.success` / `session.tool.failed` events when `execute.before/after` hooks are unavailable.
- Event stream reconnects automatically with exponential backoff if it ends unexpectedly.
- Tests for the HTTP server (headers, Host/Origin checks, gzip, HEAD, 405, port fallback), CLI (help/version/errors/demo end-to-end), UI/PWA assets and state sanitisation. 28 tests across 4 files.
- Event-stream reducer now uses `session.step.ended` cost/tokens when present.
- `store.close()` stops all pending writes after cleanup / hot reload.
- Server test helpers and accessibility upgrades in the dashboard: dialog semantics and focus trap for the customization drawer, Esc/Tab handling, focus return, `prefers-reduced-motion`, `:focus-visible` outlines, localized aria labels and `aria-pressed` filters.

### Changed

- Version bumped to `0.2.0` (package, plugin, service worker cache name).
- Default state directory now falls back to the OS home directory (`os.homedir()`) everywhere.
- Session list hydration is now authoritative for token counts and cost (including decreases after resets) and only schedules a disk write when something actually changed.
- `AGENT_PIXEL_PORT=0` now reliably requests an ephemeral port (used by tests) instead of falling back to `8790`.
- README updated with verified install steps, full configuration table, security notes and policy links.

### Fixed

- Empty-state hint rendered an unclosed `<code>` tag (`{k}` placeholder was reused for both open and close).
- Tool input summaries could persist arbitrary string fields; only structural hint keys (command, cmd, filePath, file_path, path, pattern, url, name) are kept now, and session pruning is enforced on live events as well as hydration.
- Tool hook disposables are now disposed on cleanup / hot reload, preventing duplicate tool counting.
- `localStorage` customization data is validated and stored without prototype access (`__proto__`/`constructor` ignored, colors must be hex).
- State file loading now rejects `__proto__`/`constructor` keys, type-checks and clamps every field, drops unknown fields and bounds events.
- Service worker no longer caches `/api/demo` (all `/api/*` requests bypass the cache) and cache name is tied to the release.
- Polling loop could schedule duplicate refresh timers after tab visibility changes.
- Missing `Cross-Origin-Resource-Policy` header and `object-src`/`frame-ancestors` CSP directives added; the inline dashboard script is locked by SHA-256 hash instead of `'unsafe-inline'`; internal error messages are no longer echoed to clients.

### Security

- Loopback-bound panels reject requests whose `Host` header is not a loopback name / allow-listed host and reject cross-origin `Origin` headers (`403`), blocking DNS-rebinding attacks against `127.0.0.1`.
- See [SECURITY.md](SECURITY.md) for the full security model.

## [0.1.0] — 2026-12-20

Initial public release.

### Added

- OpenCode V2 plugin (`opencode-agent-pixel`): `setup(ctx)` starts an in-process, zero-dependency HTTP panel, subscribes to session/tool/permission events, registers `execute.before` / `execute.after` tool hooks, hydrates sessions from `ctx.session.list` and cleans up on shutdown.
- Pixel dashboard (`ui/index.html`): live agent cards with 7 sprite styles, 7 palettes, per-session customization stored in `localStorage`, session list, system panel (CPU/RAM/uptime/hostname/versions), top-tools chart and filterable event feed.
- Bilingual Turkish/English UI chosen from the browser language.
- Installable PWA: web manifest, service worker with offline shell, 192/512/maskable/apple-touch icons (`scripts/gen-icons.py`, Python stdlib).
- Standalone CLI `agent-pixel` with `demo`, `start`, `open`, `version` and `--demo`, `--port`, `--host`, `--no-persist`, `--no-open`.
- Privacy-friendly state: only session metadata, tool names/hints, token counts and cost persisted atomically to `~/.agent-pixel/state.json`.
- Tests with `node:test`, MIT license, README with screenshots.

[0.2.0]: https://github.com/KastamonuAyisi/agent-pixel/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/KastamonuAyisi/agent-pixel/releases/tag/v0.1.0
