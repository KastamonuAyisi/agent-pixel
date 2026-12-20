# Contributing to Agent Pixel

Thanks for taking a look! Agent Pixel is intentionally tiny, so contributing is simple.

## Ground rules

- **Zero runtime dependencies.** Node.js built-ins only (`node:http`, `node:fs`, `node:os`, `node:path`, `node:zlib`, …). No frameworks, no build step, no Python at runtime.
- **Node.js ≥ 18**, ES modules (`"type": "module"`), plain JavaScript. The plugin's default export must stay a **plain object** (`{ id, setup(ctx), server() }`) — OpenCode's loader validates `typeof plugin === "object"`.
- **UI lives in one file** (`ui/index.html`): vanilla JS/CSS, bilingual TR/EN strings in the `T` table, sprites drawn on 16×16 canvases. Keep all dynamic values escaped with `esc()`.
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
4. Make sure `npm run check` and `npm test` pass on Node 18+ (CI runs Linux and Windows across Node 18, 20 and 22).
5. If you changed anything under `ui/`, bump the cache constant in `ui/sw.js` to match the version (`agent-pixel-<version>`); a test enforces this.
6. When releasing, bump the version in **three** places: `package.json`, `src/core.js` (`VERSION`) and `ui/sw.js` (`CACHE`), then update `CHANGELOG.md`.

## Commit messages

Short imperative subject line (`fix: …`, `feat: …`, `docs: …`, `test: …`, `chore: …`), optional body explaining the why. One logical change per commit.

## Reporting security issues

Please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
