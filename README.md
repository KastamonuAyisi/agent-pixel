# Agent Pixel

**A tiny pixel-art dashboard for your OpenCode agents.** Every session and subagent becomes a customizable retro character that shows what it is doing right now — idle, working, running a tool, waiting for permission, or failed — along with live tool calls, tokens, cost, system load and a scrolling event feed.

No build step, no framework, no Python, no dependencies. Just Node.js ≥ 18. Current version: **0.2.0**.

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
- **System panel** — CPU, RAM, uptime, hostname, Node/OpenCode version and panel port, right on the dashboard.
- **Read-only JSON API** — `GET /api/state` and `GET /api/health`, handy for scripts or extra widgets.
- **PWA** — install it to your phone or desktop home screen (manifest + service worker + icons included). The shell loads offline and reconnects automatically.
- **Bilingual UI** — Turkish or English, picked automatically from your browser language.
- **Privacy-friendly** — the panel binds to `127.0.0.1` by default and stores only session metadata, tool names, short structural tool summaries, token counts and cost. Prompts, assistant messages and tool outputs are never stored.
- **Safe defaults** — read-only API (`GET`/`HEAD` only), strict CSP and security headers, loopback `Host`/`Origin` validation (DNS-rebinding protection), hardened state loading and zero third-party dependencies. See [SECURITY.md](SECURITY.md).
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
agent-pixel            # same as `agent-pixel start`
agent-pixel --demo
agent-pixel --port 9000 --no-open
agent-pixel --state-dir ./panel-state
agent-pixel open       # find the running panel (even on a fallback port) and open it
agent-pixel --help
```

CLI flags override environment variables. Unknown flags or invalid values exit with code `2` and print the usage text.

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
| `AGENT_PIXEL_NO_OPEN` | — | Standalone CLI only: never open the browser automatically. |

CLI flags: `-p, --port <n>`, `--host <addr>`, `--state-dir <dir>`, `--demo`, `--no-persist`, `--no-open`, `--open`, `-v, --version`, `-h, --help`. Set `--port 0` to let the OS pick a free port.

## Install as an app (PWA)

- **Android / Chrome / Edge**: open the panel on `http://127.0.0.1:8790` (or a reachable address) and use the browser's "Install app" option — or the **INSTALL APP** button in the header when the browser offers it.
- **iOS / Safari**: tap **Share → Add to Home Screen**.
- Components install as standalone PWAs with their own icon and no browser chrome.

> The panel has **no built-in authentication** and the API is read-only (`GET`/`HEAD` only). Do not expose it directly to the internet. To reach it from another device, tunnel it (SSH port-forward, VPN, etc.) or put an authenticating reverse proxy in front — and add the proxy's host name to `AGENT_PIXEL_ALLOWED_HOSTS`.
>
> When bound to loopback (the default), requests with a non-loopback `Host` header or a cross-origin `Origin` header are rejected with `403`, which blocks DNS-rebinding attacks from other websites you have open. Security headers include a strict CSP, `X-Frame-Options: DENY`, `Cross-Origin-Resource-Policy: same-origin` and more. Full details: [SECURITY.md](SECURITY.md).

## What gets tracked

The plugin subscribes to OpenCode V2 events (`session.created`, `session.renamed`, `session.agent.selected`, `session.model.selected`, `session.execution.started/succeeded/failed/interrupted`, `session.status`, `session.step.started`, `session.usage.updated`, `session.tool.*`, `permission.asked/replied`, `session.archived`, `session.deleted`) and registers `execute.before` / `execute.after` tool hooks. The stream reconnects with backoff if it ends unexpectedly.

Stored in `~/.agent-pixel/state.json` and exposed on `GET /api/state`:

- session id, title, agent name, model, directory, parent id (subagents), state, timestamps, last error message
- tool counts, tool call counter, short tool input hints (truncated: ≤ 72 chars for the hint, ≤ 96 for the event detail; only `command`, `cmd`, `filePath`, `file_path`, `path`, `pattern`, `url`, `name` fields are ever read), token totals and cost
- aggregate stats, top tools and the recent event feed

**Never stored:** prompts, assistant responses, tool output bodies, file contents, API keys, or arbitrary tool input fields (`prompt`, `query`, `description`, `content`, …). A hint comes from tool arguments, so avoid putting secrets directly on a shell command line if you don't want them in the panel or `state.json`.

`state.json` is treated as untrusted on load: unknown fields are dropped, values are type-checked and clamped, `__proto__`/`constructor` keys are rejected, and anything that was active before a restart is reset to `idle`.

The dashboard's own look-and-feel settings (display names, sprites, palettes) live only in your browser's `localStorage` (`agent-pixel.custom.v1`).

## How it works

```
src/index.js    OpenCode V2 plugin: setup(ctx) starts the server, subscribes to events, hooks tools
src/core.js     AgentPixelStore: event reducer + snapshot + atomic state persistence
src/server.js   Zero-dependency node:http server: static UI, /api/state, /api/health, gzip, CSP
src/demo.js     Scripted demo crew for `agent-pixel demo`
ui/index.html   Single-file dashboard + PWA (vanilla JS/CSS, pixel sprites drawn on 16×16 canvas)
ui/sw.js        Service worker (app shell cached, live data always from network)
bin/agent-pixel.mjs  Standalone CLI (`agent-pixel [start|demo|open|version]`)
test/           node:test suites for the store, plugin, HTTP server, CLI and UI/PWA assets
scripts/        Icon generator (pure Python stdlib)
.github/        CI workflow (Linux + Windows, Node 18/20/22)
SECURITY.md     Security model and vulnerability reporting
CONTRIBUTING.md Contribution guidelines
CHANGELOG.md    Release notes
```

The plugin exports a plain object `{ id, setup(ctx), server() }` — the shape OpenCode v2 expects (verified against OpenCode 2.6.6). `setup()` returns a cleanup function that closes the HTTP server, aborts the event stream, clears timers and flushes state.

### Development

```bash
npm test          # node --test (store, plugin, server, CLI, UI/PWA)
npm run check     # node --check on every source file
npm run demo      # start the demo panel
npm run icons     # regenerate PWA icons (python scripts/gen-icons.py)
```

CI runs `npm run check` and `npm test` on Linux and Windows with Node 18, 20 and 22. See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a PR and [CHANGELOG.md](CHANGELOG.md) for release notes.

## Türkçe

**Agent Pixel**, OpenCode ajanlarını canlı bir pixel-art panosuna dönüştürür: her oturum ve alt ajan bir karakter olur; araç çağrıları, token ve maliyet, izin bekleyen oturumlar, sistem yükü ve olay akışı tek ekranda görünür. Arayüz tarayıcı diline göre otomatik Türkçe/İngilizce açılır.

- **Demoyu dene:** Depoyu klonla, `node bin/agent-pixel.mjs demo` çalıştır → <http://127.0.0.1:8790>
- **OpenCode eklentisi olarak kur:** `opencode plugin add github:KastamonuAyisi/agent-pixel` komutunu çalıştır (ya da depoyu klonlayıp `~/.config/opencode/opencode.json` içindeki `plugins` dizisine klasör yolunu ekle, örn. `"C:/Users/sen/agent-pixel"`). OpenCode'u yeniden başlat; günlükte `[agent-pixel] panel ready at http://127.0.0.1:8790` satırını görünce tarayıcıda aç.
- **Karakterleri özelleştir:** Kartlardaki ✎ düğmesiyle görünen adı, pixel stilini, paleti ve renkleri değiştir. Seçimler tarayıcıda oturum bazında saklanır.
- **Telefona ekle:** PWA desteği vardır; Chrome/Edge'de "Uygulamayı yükle", Safari'de "Ana Ekrana Ekle".
- **Gizlilik:** Pano varsayılan olarak yalnızca `127.0.0.1` adresini dinler; prompt, yanıt ve araç çıktısı saklanmaz. Yalnızca oturum üst verileri, araç adları, kısa araç özetleri, token ve maliyet `~/.agent-pixel/state.json` dosyasına yazılır.
- **Yapılandırma:** `AGENT_PIXEL_PORT`, `AGENT_PIXEL_HOST`, `AGENT_PIXEL_STATE_DIR`, `AGENT_PIXEL_PERSIST=0` gibi ortam değişkenleri için üstteki tabloya bak.

## Security & contributing

- Security model and private reporting: [SECURITY.md](SECURITY.md)
- Development setup and PR checklist: [CONTRIBUTING.md](CONTRIBUTING.md)
- Release history: [CHANGELOG.md](CHANGELOG.md)

## License

[MIT](LICENSE) © KastamonuAyisi
