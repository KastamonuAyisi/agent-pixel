# Contributing to Agent Pixel

Thanks for taking a look! Agent Pixel is intentionally tiny, so contributing is simple.

## Ground rules

- **Zero runtime dependencies.** Node.js built-ins only (`node:http`, `node:fs`, `node:os`, `node:path`, `node:zlib`, …). No frameworks, no build step, no Python at runtime.
- **Node.js ≥ 18**, ES modules (`"type": "module"`), plain JavaScript. The plugin's default export must stay a **plain object** (`{ id, setup(ctx) }`, the shape `Plugin.define` produces) — OpenCode's loader validates `typeof plugin === "object"`. Agent Pixel targets the OpenCode V2 plugin API only; no V1 shim.
- **UI lives in one file** (`ui/index.html`): vanilla JS/CSS, bilingual TR/EN strings in the `T` table, sprites drawn on 16×16 canvases. Keep all dynamic values escaped with `esc()`.
- **Zero network calls of our own.** No CDNs, fonts, analytics or telemetry; live updates go through same-origin `/api/events` (SSE) with the polling loop as fallback.
- **Privacy first.** Never add prompts, assistant text, tool outputs or file contents to state, events or logs.
- **Never break OpenCode.** Event handlers, tool hooks and persistence are best-effort: they must swallow their own errors.

## Development

```bash
git clone https://github.com/KastamonuAyisi/agent-pixel.git
cd agent-pixel
npm run check     # node --check on every source file
npm test          # node --test — store, plugin, server, CLI, UI/PWA checks
npm run demo      # scripted demo at http://127.0.0.1:8790
```

Regenerating the PWA icons (optional, needs Python 3 stdlib only):

```bash
npm run icons
```

## Making a change

1. Open an issue first for anything larger than a bug fix, so we can agree on the approach.
2. Keep the diff focused and update `README.md` / `CHANGELOG.md` when behavior, flags, env vars or limits change.
3. Add or adjust tests in `test/` — `node:test` only, no test dependencies.
4. Make sure `npm run check`, `npm test` and `npm pack --dry-run` pass on Node 18+ (CI runs Linux and Windows across Node 18, 20, 22 and 24). Workflows pin Actions to full commit SHAs — update the SHA and the trailing version comment together.
5. If you changed anything under `ui/`, bump the cache constant in `ui/sw.js` to match the version (`agent-pixel-<version>`); a test enforces this.
6. When releasing, bump the version in **three** places: `package.json`, `src/core.js` (`VERSION`) and `ui/sw.js` (`CACHE`), then update `CHANGELOG.md`.

## Commit messages

Short imperative subject line (`fix: …`, `feat: …`, `docs: …`, `test: …`, `chore: …`), optional body explaining the why. One logical change per commit.

## Releasing

Releases are tagged `vX.Y.Z` on `main` after CI is green. The npm publish workflow (`.github/workflows/publish.yml`, npm **Trusted Publishing** via OIDC — no long-lived token) is manual (`workflow_dispatch`) until the package owner configures the trusted publisher on npmjs.com:

1. On npmjs.com: package **opencode-agent-pixel → Settings → Trusted publishing → GitHub Actions**, repository `KastamonuAyisi/agent-pixel`, workflow `publish.yml`, environment `npm`.
2. On GitHub: create an environment named `npm` (optionally with required reviewers).
3. Run **Actions → Publish to npm → Run workflow** from the release tag.

## Reporting security issues

Please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
