# Agent Pixel

[![CI](https://github.com/KastamonuAyisi/agent-pixel/actions/workflows/ci.yml/badge.svg)](https://github.com/KastamonuAyisi/agent-pixel/actions/workflows/ci.yml)
[![CodeQL](https://github.com/KastamonuAyisi/agent-pixel/actions/workflows/github-code-scanning/codeql/badge.svg)](https://github.com/KastamonuAyisi/agent-pixel/actions/workflows/github-code-scanning/codeql)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js ≥ 18](https://img.shields.io/badge/node-%E2%89%A518-3c873a.svg)](package.json)

**A tiny pixel-art dashboard for your OpenCode agents.** Every session and subagent becomes a customizable retro character that shows what it is doing right now — idle, working, running a tool, waiting for permission, or failed — along with live tool calls, tokens, cost, system load and a scrolling event feed.

No build step, no framework, no Python, no dependencies. Just Node.js ≥ 18. Current version: **0.3.0**.

![Agent Pixel dashboard](docs/screenshot.png)

<details>
<summary>More screenshots: customization drawer & mobile PWA</summary>

![Character customization drawer](docs/screenshot-customize.png)

<p align="center"><img src="docs/screenshot-mobile.png" width="300" alt="Agent Pixel on a phone"></p>

</details>

---

## Features

- **Live agent crew** — each OpenCode session gets a pixel character: `BUILD`, `REVIEWER`, `EXPLORE`, `PLANNER`… with speech bubble, state LED, model, elapsed time, tool count, tokens and cost.
- **Subagents included** — child sessions (`parentID`) show up as `SUBAGENT` cards next to their main agent.
- **Character customization** — click ✎ on any card (or in the sessions list) to change its display name, sprite style (7 presets: Knight, Royal, Ranger, Mage, Robot, Ninja, Cat), palette (7 presets) and individual colors. Saved per session in your browser's `localStorage`, so the look survives OpenCode restarts. Without an override, a look is picked automatically from the agent name.
- **Tool tracking** — tool hooks give real tool names, inputs and durations (`read`, `edit`, `bash`, `grep`…), shown in the card bubble, the top-tools bar chart and the event feed. If hooks are unavailable, the plugin falls back to OpenCode's `session.tool.*` events automatically.
- **Permission awareness** — `permission.asked` / `permission.replied` turn the character's state to `NEEDS INPUT` and show what is waiting.
- **Event feed** — filterable timeline of tool calls, finished turns, errors and permission requests.
- **Live stream + offline snapshot** — the dashboard listens to a Server-Sent Events stream (`/api/events`) and refreshes as soon as state changes, with a quiet polling fallback. If the panel server goes away, it keeps showing the last snapshot saved in your browser and reconnects automatically.
- **System panel** — CPU, RAM, uptime, hostname, Node/OpenCode version and panel port, right on the dashboard.
- **Read-only JSON API + export** — `GET /api/state`, `/api/health`, `/api/demo`, `/api/events` (SSE) and `/api/export?format=json|csv` (download-friendly, spreadsheet formula injection neutralised). The CLI can export the saved state too: `agent-pixel export --format csv`.
- **Diagnostics** — `agent-pixel doctor` checks Node version, state directory writability, state file shape and whether a panel is already running.
- **PWA** — install it to your phone or desktop home screen (manifest + service worker + icons included). The shell loads offline and reconnects automatically.
- **Bilingual UI** — Turkish or English, picked automatically from your browser language.
- **Privacy-friendly** — the panel binds to `127.0.0.1` by default and stores only session metadata, tool names, short structural tool summaries, token counts and cost. Prompts, assistant messages and tool outputs are never stored.
- **Safe defaults** — read-only API (`GET`/`HEAD` only), strict CSP and security headers (`Permissions-Policy`, `X-DNS-Prefetch-Control: off`, `Cache-Control: no-store` on API/SSE responses), loopback `Host`/`Origin`/`Sec-Fetch-Site` validation (DNS-rebinding protection), non-loopback binds refused unless you opt in with `AGENT_PIXEL_ALLOW_REMOTE=1`, hardened state loading and zero third-party dependencies. See [SECURITY.md](SECURITY.md).
- **Light footprint** — the dashboard shows up to 9 character cards (busiest first); the session list underneath lists every tracked session.

## Try the demo (no OpenCode needed)

```bash
git clone https://github.com/KastamonuAyisi/agent-pixel.git
cd agent-pixel
node bin/agent-pixel.mjs demo
```

Then open <http://127.0.0.1:8790>. The demo runs a scripted crew so you can explore the cards, customization drawer and live feed. Nothing is written to disk in demo mode.

The standalone CLI can also start without demo data (it shows the last snapshot saved by the plugin):

```bash
agent-pixel            # same as `agent-pixel start` (also: `agent-pixel demo`)
agent-pixel --demo
agent-pixel --port 9000 --no-open
agent-pixel --state-dir ./panel-state
agent-pixel open       # find the running panel (even on a fallback port) and open it
agent-pixel doctor     # check Node, state dir, state file and running panel (--json for scripts)
agent-pixel export --format json     # print saved sessions as JSON (or --format csv --out sessions.csv)
agent-pixel --help
```

CLI flags override environment variables. Unknown flags or invalid values exit with code `2` and print the usage text.

### Updating and uninstalling

- **GitHub install (`opencode plugin add …`):** OpenCode pins the plugin reference you add; to move to a newer release run `opencode plugin update` (or remove and re-add it). If you added `#main` to the reference it tracks the default branch automatically.
- **Local clone install:** `git pull` in your clone and restart OpenCode.
- **Uninstall:** remove the plugin entry from `opencode.json` (or run `opencode plugin remove …` if your OpenCode build supports it), delete the cached folder under OpenCode's plugin directory if you used `plugin add`, and optionally delete `~/.agent-pixel/` to remove saved state. Browser-side customization lives in `localStorage` and is removed with site data.
- **Standalone CLI only:** nothing is installed globally — clone or download, run with `node bin/agent-pixel.mjs`, and delete the folder when done.

## Use with OpenCode (plugin)

Requirements: [OpenCode](https://opencode.ai) v2.x (tested with **2.6.6**) and Node.js ≥ 18 (OpenCode already ships a Node runtime). The plugin is not published on npm yet — install it straight from GitHub.

### Option A — one command (recommended)

```bash
opencode plugin add github:KastamonuAyisi/agent-pixel
```

OpenCode fetches the plugin from GitHub into its plugin cache and adds it to `~/.config/opencode/opencode.json`. Restart OpenCode (or run `opencode reload`) and look for the log line `[agent-pixel] panel ready at http://127.0.0.1:8790`, then open <http://127.0.0.1:8790>. Verified end-to-end with OpenCode 2.6.6.

### Option B — clone locally and reference the folder

1. **Clone the repository somewhere permanent**, for example:

   ```bash
   git clone https://github.com/KastamonuAyisi/agent-pixel.git ~/agent-pixel
   ```

2. **Add the folder to the `plugins` array** in your global OpenCode config — `~/.config/opencode/opencode.json` (on Windows: `%USERPROFILE%\.config\opencode\opencode.json`). Use a directory path (not a single file); relative paths are resolved from the config file:

   ```jsonc
   {
     "$schema": "https://opencode.ai/config.json",
     "plugins": [
       // ...your existing plugins
       "C:/Users/you/agent-pixel"
     ]
   }
   ```

   On macOS/Linux use `"/home/you/agent-pixel"` (or a relative path such as `"./plugins/agent-pixel"`).

3. **Restart OpenCode** (or run `opencode reload`). You should see the plugin log something like:

   ```
   [agent-pixel] panel ready at http://127.0.0.1:8790
   ```

4. **Open <http://127.0.0.1:8790>** and start a chat. Sessions, subagents and tool calls appear as characters within a couple of seconds.

Notes:

- The panel runs in-process inside OpenCode's server. Closing OpenCode closes the panel; the last snapshot is kept in `~/.agent-pixel/state.json` and can be viewed later with `agent-pixel`.
- Only one OpenCode server on a machine should load the plugin; if a second one starts, it reuses the next free port (8790, 8791, …) — check the log line for the URL.
- The plugin asks a **session list** every 12 seconds so titles, models, token counts and cost stay accurate even for sessions that existed before the plugin loaded. Session state that was `working` before a restart is reset to `idle` (nothing is live across restarts).

### Configuration

Set environment variables before starting OpenCode (or the CLI):

| Variable | Default | Description |
| --- | --- | --- |
| `AGENT_PIXEL_PORT` | `8790` | Panel port. If busy, the next 10 ports are tried. |
| `AGENT_PIXEL_HOST` | `127.0.0.1` | Bind address. Keep it on localhost unless you put an authenticating proxy in front. |
| `AGENT_PIXEL_STATE_DIR` | `~/.agent-pixel` | Where `state.json` is stored. |
| `AGENT_PIXEL_PERSIST` | `1` | Set to `0` to disable reading/writing `state.json`. |
| `AGENT_PIXEL_MAX_SESSIONS` | `40` | Maximum sessions kept in the snapshot (1–10000). |
| `AGENT_PIXEL_MAX_EVENTS` | `140` | Maximum events kept in the feed (1–10000). |
| `AGENT_PIXEL_ALLOWED_HOSTS` | — | Comma-separated extra `Host`/`Origin` host names allowed when bound to loopback (e.g. a local reverse proxy). |
| `AGENT_PIXEL_ALLOW_REMOTE` | — | Set to `1` to allow binding a non-loopback `AGENT_PIXEL_HOST`. Without it the server refuses to start on a non-loopback address (no authentication exists). Combine with `AGENT_PIXEL_ALLOWED_HOSTS` behind a proxy. |
| `AGENT_PIXEL_NO_OPEN` | — | Standalone CLI only: never open the browser automatically. |

CLI flags: `-p, --port <n>`, `--host <addr>`, `--state-dir <dir>`, `--format json|csv`, `--out <file>`, `--json`, `--demo`, `--no-persist`, `--no-open`, `--open`, `-v, --version`, `-h, --help`. Set `--port 0` to let the OS pick a free port.

### API endpoints

All endpoints are read-only and answer `GET`/`HEAD` (anything else returns `405`). API and SSE responses carry `Cache-Control: no-store`.

| Endpoint | Description |
| --- | --- |
| `GET /api/state` | Full snapshot: sessions, events, stats, system info. |
| `GET /api/health` | `{ ok, version, time, demo, schema, uptimeSec, sseClients }`. |
| `GET /api/demo` | `{ demo, version }`. |
| `GET /api/events` | Server-Sent Events stream (`event: update` on changes, heartbeat comment every 20 s, `retry: 3000`; at most 32 concurrent clients). |
| `GET /api/export?format=json` | Downloadable JSON export of sessions and stats (other format values return `400`). `format=csv` returns one row per session with formula-like cells prefixed with `'`. |

## Install as an app (PWA)

- **Android / Chrome / Edge**: open the panel on `http://127.0.0.1:8790` (or a reachable address) and use the browser's "Install app" option — or the **INSTALL APP** button in the header when the browser offers it.
- **iOS / Safari**: tap **Share → Add to Home Screen**.
- Components install as standalone PWAs with their own icon and no browser chrome.

> The panel has **no built-in authentication** and the API is read-only (`GET`/`HEAD` only). Do not expose it directly to the internet. To reach it from another device, tunnel it (SSH port-forward, VPN, etc.) or put an authenticating reverse proxy in front — and add the proxy's host name to `AGENT_PIXEL_ALLOWED_HOSTS`.
>
> Binding a non-loopback `AGENT_PIXEL_HOST` (e.g. `0.0.0.0`) is refused unless you also set `AGENT_PIXEL_ALLOW_REMOTE=1`; when you do, requests are still checked against the allowed host list.
>
> When bound to loopback (the default), requests with a non-loopback `Host` header, a cross-origin `Origin` header or a `Sec-Fetch-Site: cross-site` label are rejected with `403`, which blocks DNS-rebinding and cross-site attacks from other websites you have open. Security headers include a strict CSP, `X-Frame-Options: DENY`, `Cross-Origin-Resource-Policy: same-origin`, `Permissions-Policy` and more. Full details: [SECURITY.md](SECURITY.md).

## What gets tracked

The plugin subscribes to OpenCode V2 events (`session.created`, `session.renamed`, `session.agent.selected`, `session.model.selected`, `session.execution.started/succeeded/failed/interrupted`, `session.status`, `session.step.started`, `session.usage.updated`, `session.tool.*`, `permission.asked/replied`, `session.archived`, `session.deleted`) and registers `execute.before` / `execute.after` tool hooks. The stream reconnects with backoff if it ends unexpectedly.

Stored in `~/.agent-pixel/state.json` and exposed on `GET /api/state`:

- session id, title, agent name, model, directory, parent id (subagents), state, timestamps, last error message
- tool counts, tool call counter, short tool input hints (truncated: ≤ 72 chars for the hint, ≤ 96 for the event detail; only `command`, `cmd`, `filePath`, `file_path`, `path`, `pattern`, `url`, `name` fields are ever read), token totals and cost
- aggregate stats, top tools and the recent event feed

**Never stored:** prompts, assistant responses, tool output bodies, file contents, API keys, or arbitrary tool input fields (`prompt`, `query`, `description`, `content`, …). A hint comes from tool arguments, so avoid putting secrets directly on a shell command line if you don't want them in the panel or `state.json`.

`state.json` is treated as untrusted on load: unknown fields are dropped, values are type-checked and clamped, `__proto__`/`constructor` keys are rejected, and anything that was active before a restart is reset to `idle`.

The dashboard's own look-and-feel settings (display names, sprites, palettes) live only in your browser's `localStorage` (`agent-pixel.custom.v1`). The most recent snapshot (including session titles, tool hints and stats — the same data as `/api/state`) is also cached in `localStorage` (`agent-pixel.snapshot.v1`) purely so the page can show something while the server is unreachable; it is overwritten on every refresh and cleared with site data.

## How it works

```
src/index.js    OpenCode V2 plugin: setup(ctx) starts the server, subscribes to events, hooks tools
src/core.js     AgentPixelStore: event reducer + snapshot + atomic state persistence
src/server.js   Zero-dependency node:http server: static UI, /api/state, /api/health, /api/events (SSE), /api/export, gzip, CSP
src/demo.js     Scripted demo crew for `agent-pixel demo`
ui/index.html   Single-file dashboard + PWA (vanilla JS/CSS, pixel sprites drawn on 16×16 canvas)
ui/sw.js        Service worker (app shell cached, live data always from network)
bin/agent-pixel.mjs  Standalone CLI (`agent-pixel [start|demo|open|doctor|export|version]`)
test/           node:test suites for the store, plugin, HTTP server, CLI and UI/PWA assets
scripts/        Icon generator (pure Python stdlib)
.github/        CI workflow (Linux + Windows, Node 18/20/22/24), Dependabot, issue/PR templates, CodeQL
SECURITY.md     Security model and vulnerability reporting
CONTRIBUTING.md Contribution guidelines
CHANGELOG.md    Release notes
```

The plugin exports a plain object `{ id, setup(ctx) }` — the same shape `Plugin.define({ id, setup })` produces and the shape OpenCode v2 expects (verified against OpenCode 2.6.6). **OpenCode v2 only:** there is no V1 shim. `setup()` returns a cleanup function that closes the HTTP server, aborts the event stream, clears timers and flushes state.

### Development

```bash
npm test          # node --test (store, plugin, server, CLI, UI/PWA)
npm run check     # node --check on every source file
npm run demo      # start the demo panel
npm run icons     # regenerate PWA icons (python scripts/gen-icons.py)
```

CI runs `npm run check`, `npm test` and `npm pack --dry-run` on Linux and Windows with Node 18, 20, 22 and 24; CodeQL, Dependabot and secret scanning run on GitHub. See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a PR and [CHANGELOG.md](CHANGELOG.md) for release notes.

## FAQ

**Does it read my prompts or code?** No. Only session metadata, tool names, short structural tool hints (command/file path/pattern/url), token counts and cost are stored. See [What gets tracked](#what-gets-tracked).

**Why does the install log show a different port than 8790?** Another OpenCode server already loaded the plugin, so the next free port (up to 10) was chosen. The log line and `agent-pixel open` / `agent-pixel doctor` show the actual URL.

**Can I view it from my phone or another machine?** The panel has no authentication. Tunnel it (SSH, VPN, Tailscale) or put an authenticating proxy in front, and add that host name to `AGENT_PIXEL_ALLOWED_HOSTS`. If you bind a non-loopback host you must also set `AGENT_PIXEL_ALLOW_REMOTE=1`.

**It is not on npm — can I still install it?** Yes: `opencode plugin add github:KastamonuAyisi/agent-pixel` or a local clone. npm publishing via Trusted Publishing is prepared in `.github/workflows/publish.yml` but requires the package owner to authorise the workflow on npmjs.com first.

**Where is my state?** `~/.agent-pixel/state.json` (override with `AGENT_PIXEL_STATE_DIR`). Delete it to reset; `AGENT_PIXEL_PERSIST=0` disables disk access entirely. Character customization stays in your browser.

**Does it work with OpenCode V1?** No — the plugin targets the OpenCode V2 plugin API only and is tested with OpenCode 2.6.6.

## Privacy

Agent Pixel makes **no network requests of its own**: there is no telemetry, no analytics, no update check and no CDN — the UI loads only from `127.0.0.1`. All data stays on your machine (state file, `localStorage`, and whatever tools you point at `/api/state` or `/api/export`).

New files created by `agent-pixel export --out` use owner-only permissions (0600 on POSIX, or stricter under the current umask). Overwriting an existing destination does not change its permissions; choose a private output path and verify its permissions before sharing. Stdout redirection and browser downloads use your shell/browser defaults, and Windows access depends on filesystem ACLs.

## Roadmap

- npm release via Trusted Publishing (workflow ready, awaiting owner setup on npmjs.com).
- Shareable pixel character presets and palette export/import.
- Optional multi-machine view (one panel aggregating several local agents).
- Native OpenCode V2 `Plugin.define` re-export once the SDK package is dependency-free or bundled intentionally.

Small, focused PRs are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

## Türkçe

**Agent Pixel**, OpenCode ajanlarını canlı bir pixel-art panosuna dönüştürür: her oturum ve alt ajan bir karakter olur; araç çağrıları, token ve maliyet, izin bekleyen oturumlar, sistem yükü ve olay akışı tek ekranda görünür. Arayüz tarayıcı diline göre otomatik Türkçe/İngilizce açılır.

- **Demoyu dene:** Depoyu klonla, `node bin/agent-pixel.mjs demo` çalıştır → <http://127.0.0.1:8790>
- **OpenCode eklentisi olarak kur:** `opencode plugin add github:KastamonuAyisi/agent-pixel` komutunu çalıştır (ya da depoyu klonlayıp `~/.config/opencode/opencode.json` içindeki `plugins` dizisine klasör yolunu ekle, örn. `"C:/Users/sen/agent-pixel"`). OpenCode'u yeniden başlat; günlükte `[agent-pixel] panel ready at http://127.0.0.1:8790` satırını görünce tarayıcıda aç.
- **Karakterleri özelleştir:** Kartlardaki ✎ düğmesiyle görünen adı, pixel stilini, paleti ve renkleri değiştir. Seçimler tarayıcıda oturum bazında saklanır.
- **Telefona ekle:** PWA desteği vardır; Chrome/Edge'de "Uygulamayı yükle", Safari'de "Ana Ekrana Ekle".
- **Gizlilik:** Pano varsayılan olarak yalnızca `127.0.0.1` adresini dinler; prompt, yanıt ve araç çıktısı saklanmaz. Yalnızca oturum üst verileri, araç adları, kısa araç özetleri, token ve maliyet `~/.agent-pixel/state.json` dosyasına yazılır.
- **Canlı akış + çevrimdışı anlık görüntü:** Pano `/api/events` SSE akışıyla anında güncellenir; sunucuya ulaşılamazsa tarayıcıda saklanan son anlık görüntüyü gösterip otomatik yeniden bağlanır.
- **Tanılama ve dışa aktarma:** `agent-pixel doctor` (Node, durum klasörü, durum dosyası, çalışan panel) ve `agent-pixel export --format json|csv` ya da `GET /api/export?format=csv`.
- **Yapılandırma:** `AGENT_PIXEL_PORT`, `AGENT_PIXEL_HOST`, `AGENT_PIXEL_STATE_DIR`, `AGENT_PIXEL_PERSIST=0`, `AGENT_PIXEL_ALLOWED_HOSTS`, `AGENT_PIXEL_ALLOW_REMOTE=1` gibi ortam değişkenleri için üstteki tabloya bak. Yerel olmayan bir adrese bağlanmak `AGENT_PIXEL_ALLOW_REMOTE=1` olmadan reddedilir.

## Security & contributing

- Security model and private reporting: [SECURITY.md](SECURITY.md)
- Development setup and PR checklist: [CONTRIBUTING.md](CONTRIBUTING.md)
- Release history: [CHANGELOG.md](CHANGELOG.md)

## License

[MIT](LICENSE) © KastamonuAyisi
