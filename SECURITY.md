# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.3.x | ✅ |
| < 0.3 | ❌ |

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

Use GitHub's private vulnerability reporting: go to the repository's **Security** tab → **Report a vulnerability** (or open <https://github.com/KastamonuAyisi/agent-pixel/security/advisories/new>).

Include what you were running (Agent Pixel version, OpenCode version, OS, Node version), a short reproduction, and the impact. You can expect an initial response within a few days. Confirmed issues are fixed in a new patch release with credit unless you prefer to stay anonymous.

## Security model

Agent Pixel is a **local, read-only dashboard** that runs inside your OpenCode process (or as a standalone CLI):

- **Loopback by default.** The HTTP server binds `127.0.0.1` only. Binding a non-loopback `AGENT_PIXEL_HOST` is refused unless `AGENT_PIXEL_ALLOW_REMOTE=1` is set explicitly; nothing is reachable from other machines by accident.
- **No authentication.** The API is read-only (`GET`/`HEAD` only; everything else returns `405`) and there is no way to send prompts, run tools or change OpenCode state through the panel. Because there is no login, **do not expose the panel directly to the internet**. If you need remote access, tunnel it (SSH port-forward, VPN) or place an authenticating reverse proxy in front (and add its host name to `AGENT_PIXEL_ALLOWED_HOSTS`).
- **DNS-rebinding and cross-site protection.** When bound to loopback (or when `AGENT_PIXEL_ALLOWED_HOSTS` is set), every request must carry an allowed `Host` header (`localhost`, `127.0.0.1`, `[::1]`, the machine hostname, or a name in `AGENT_PIXEL_ALLOWED_HOSTS`), cross-origin `Origin` headers are rejected with `403`, and browser requests labelled `Sec-Fetch-Site: cross-site` (or `same-site`) are rejected with `403`.
- **Strict browser hardening.** Responses carry a restrictive Content-Security-Policy (`default-src 'self'`, no remote code, `object-src 'none'`, `frame-ancestors 'none'`; the inline dashboard script is allowed by its exact SHA-256 hash at runtime rather than `'unsafe-inline'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `X-DNS-Prefetch-Control: off` and a restrictive `Permissions-Policy` (camera, microphone, geolocation, USB, payment and motion sensors disabled). API and SSE responses use `Cache-Control: no-store`. Only a fixed list of static files is served — there is no user-controlled path handling. All dynamic values in the UI are HTML-escaped before rendering, and customization data read from `localStorage` is validated before use.
- **Safe exports.** CSV export neutralises cells that start with `=`, `+`, `-`, `@`, tab or carriage return by prefixing `'`, preventing spreadsheet formula injection; export responses are served as attachments. New files created by the CLI with `export --out` use mode 0600 on POSIX (subject to umask, which can further restrict access). Existing output files and any symlink targets keep their existing permissions; verify that the chosen destination is private. Stdout redirection/browser downloads have their own file-creation defaults, and Windows access depends on filesystem ACLs.
- **Bounded live streaming.** The SSE endpoint `/api/events` is capped at 32 concurrent clients, sends fixed-size frames (no user data in them — clients re-fetch `/api/state`), and closes idle sockets when the panel shuts down.
- **Minimal data collection.** Only session metadata (id, title, agent, model, directory, parent id), state/timestamps, tool names, short structural tool hints (only `command`, `cmd`, `filePath`, `file_path`, `path`, `pattern`, `url`, `name`, truncated to ≤ 72 chars), token counts and cost are kept. **Prompts, assistant responses, tool outputs, file contents and API keys are never read or stored.** Arbitrary tool input fields (including `prompt`, `query`, `description`, `content`, `text`) are ignored. Note: a hint is taken from tool *arguments*, so a secret you type directly into a shell command or file path (e.g. `curl -H "Authorization: …"`) can end up in the panel and `state.json`; avoid passing secrets on command lines. The dashboard also stores the latest snapshot in browser `localStorage` (`agent-pixel.snapshot.v1`) so it can show saved data while offline; it contains exactly what `/api/state` returns and is cleared with site data.
- **Defensive state loading.** `~/.agent-pixel/state.json` is treated as untrusted input: keys such as `__proto__`/`constructor` are rejected, values are type-checked and clamped, and sessions that were active before a restart are reset to `idle`. Writes are atomic (exclusive temporary file + rename). On POSIX, newly created state directories use owner-only permissions (0700), and saved state files use 0600; rewriting state replaces an older permissive file. Existing directories are not chmodded, so inspect their permissions if shared. Windows access depends on filesystem ACLs.
- **No third-party dependencies.** The runtime uses only Node.js built-ins and browser APIs, keeping the supply chain empty.
- **Bounded resources.** Session count, event count, title/detail lengths and the fallback tool-name cache are capped; malformed events or hook payloads can never throw into OpenCode's tool execution.

The service worker caches only the static app shell; `/api/*` requests always bypass the cache and go straight to the local server.

## Out of scope

- Misconfiguration such as binding to `0.0.0.0` and exposing the panel to an untrusted network without an authenticating proxy.
- Vulnerabilities in OpenCode itself, your browser, or third-party reverse proxies.
- Denial of service caused by someone with local access to your machine's loopback interface.
