# pi-online design

A browser harness around [pi](https://github.com/earendil-works/pi) for non-technical users. Users describe an app in chat. The app builds live next to the chat. Advanced users can open a terminal, editor, and file tree as extra widgets.

Status: design agreed, nothing built. Decisions below come from a design review. Spike results are marked **(tested)** or **(untested)**.

## Product

- Default layout: chat on the left, live app preview on the right.
- Terminal, editor (Monaco), and files are optional widgets for advanced users.
- Target user: non-technical, "Wix/Squarespace, but prompts build a real app".
- Runs locally with Docker. The same code runs on one cloud VM later.

## Architecture

Monorepo (`pnpm`, TypeScript):

- `apps/server`: Node, `ws`, `dockerode`, pi RPC client, login runner.
- `apps/web`: Vite, React, `dockview`, xterm.js (later).
- `packages/protocol`: shared message types.
- `images/workspace`: Dockerfile with pi, Node, git, Playwright + Chromium, the app template, and the reload extension.

### Per-project runtime

- One workspace container per project. Pi runs in RPC mode in it as a separate process. Pi's bash terminals are further separate processes.
- One Postgres container per project, same lifecycle as the workspace container. Postgres is used in dev and prod.
- Volumes per project: `/workspace` (code), Postgres data, and one credentials volume mounted at `~/.pi` (see Credentials).
- Containers stop when idle and restart on open. State lives in volumes, not live processes.
- `Sandbox` interface in the server (create, start, stop, exec, proxy port). One implementation: `DockerSandbox`. Cloud later adds another implementation or a deploy of the same one on a VM.

### Server and socket

- One WebSocket per project. Messages carry a channel tag (`agent`, `login`, later `term`, `files`) and a monotonically increasing sequence ID.
- The server proxies pi RPC events to the `agent` channel and stores them in an append-only log in the project volume.
- On reconnect, the client sends the last sequence ID per channel. The server replays from the log.
- Terminal (later): separate pty channel with a ring buffer (about 1 MB) for scrollback.

### Web app

- `dockview` with a default two-pane preset. Panels stay mounted (`renderer: 'always'`) so iframes do not reload. Layout JSON is saved per project.
- Preview widget: an iframe to the project's dev server, plus URL bar, reload button, and a resizable frame for phone sizes.
- An overlay covers the iframe during drag-resize, because iframes swallow mouse events.
- Each widget resizes through a `ResizeObserver` (xterm uses the `fit` addon).

### Preview routing

- Each project gets a hostname: `<project>.localhost` locally, `<project>.preview.<domain>` in cloud.
- Local: `*.localhost` resolves to 127.0.0.1 in modern browsers. No DNS, no TLS.
- Cloud: one wildcard DNS record, a wildcard TLS certificate (DNS-01 challenge), and a reverse proxy that looks up `Host` and forwards to the container. The proxy must forward WebSocket upgrades or HMR breaks.
- Proxy choice (Caddy or a small Node `http-proxy` in the server) is open. The Node proxy is simpler because routes are dynamic.
- Strip `X-Frame-Options` and CSP `frame-ancestors` for the preview origin.

## Agent and template

- One opinionated stack: Next.js, Drizzle, Postgres.
- The template ships an `AGENTS.md`. It tells the agent how to start the dev server detached, check the port, run migrations, test with the browser, and commit.
- The agent runs the dev server itself. It starts it detached through pi's bash tool. This is untested. Verify in milestone 2. If flaky, add a harness supervisor.
- The agent has Playwright + Chromium in the workspace image to screenshot and click its own preview. This is separate from the preview iframe, which the user uses directly.
- Git: commit every agent turn (hidden undo history in a "Versions" list), push on every commit.

## Credentials and login

- Pi reads credentials from `auth.json` in `~/.pi`. Pi will not run without it.
- `~/.pi` is a separate named Docker volume. The workspace container and the server both mount it.
- Credentials are readable by the agent in the container. Accepted for v1. Later option: an LLM proxy so the container never holds the real key.
- Keep `~/.pi` out of any git repo (it is not under `/workspace`; also add a global gitignore).

### Login flow (tested up to the code prompt)

Pi's built-in `/login` is TUI-only and RPC has no login command. The server runs login itself:

1. Web sends `login.start { provider }` on the `login` channel.
2. Server calls `ModelRuntime.login(providerId, type, interaction)` from `@earendil-works/pi-coding-agent`, with `authPath` set to the credentials volume.
3. `interaction.notify(event)` forwards `auth_url`, `device_code`, `info`, and `progress` events to the chat widget.
4. `interaction.prompt(prompt)` forwards `select`, `text`, `secret`, and `manual_code` prompts and waits for the reply.
5. The widget renders each type generically. It shows the URL as a button and a text box for the pasted code. It must not hardcode Anthropic-specific UI.
6. The credential is saved to `auth.json` on the volume.
7. The server sends `prompt "/reload-auth"` to the running pi.

Tested with Anthropic: `select` (browser or copy-code), `auth_url`, then `manual_code`. Not tested: the final token exchange, and other providers.

### Reload after login (tested)

- A running pi does not see a new `auth.json` until reload. `get_available_models` stayed at 0 after 6 seconds.
- Built-in `/reload` is TUI-only. The workspace image ships an extension in `~/.pi/agent/extensions/` that registers `/reload-auth` and calls `ctx.reload()`.
- Sending `/reload-auth` as an RPC `prompt` returns `disposition: "handled"`. Afterward, models appear and `set_model` works. The conversation is kept.
- Mid-conversation re-login (expired token) is untested.

```ts
export default function (pi) {
  pi.registerCommand("reload-auth", {
    description: "reload",
    handler: async (_args, ctx) => { await ctx.reload(); },
  });
}
```

### Concurrent writes (tested locally)

- The server writes at login. Pi in the container writes when it refreshes an OAuth token.
- Pi locks `auth.json` with `proper-lockfile`. Four processes each ran 50 `modify()` calls and the file ended with all 200 keys.
- Tested on a host filesystem. Not tested through a Docker volume. Not safe on network-shared storage.

## Deploy (later, not in milestone 1)

- `Deployer` interface. First implementation: Railway.
- Deploy into the user's own Railway account through OAuth. Code goes to the user's GitHub repo through GitHub OAuth. The harness acts on their behalf.
- Whether Railway offers third-party OAuth with project-create scope is unverified. Fallback: a pasted API token.
- App and Postgres deploy to the same host so the DB URL is injected automatically.

## Auth to the harness

- Local mode: no sign-in. "Connect GitHub/Railway" appears only at deploy time.
- Cloud mode (later): GitHub OAuth only.
- LLM access: the user's own subscription or API key through pi's login flow. The harness holds no LLM key.

## Milestone 1

Goal: pi chat works in a container.

1. Workspace image with pi, the reload extension, and a stub template.
2. Server creates a project: volumes, container, pi RPC process.
3. Web chat widget streams pi events over the project socket.
4. Login flow in the chat widget (generic prompt and event renderers), then `/reload-auth`.
5. Reconnect replay from the event log.

Out of scope for milestone 1: preview, Postgres wiring, terminal, editor, layout persistence, deploy, git undo.

## Milestone 2 (next)

Preview iframe through the subdomain proxy with HMR. Postgres container. Agent-run dev server. Check the detached dev server survives tool calls.

## Deferred

Secrets panel, auth inside built apps, payments, custom domains, sharing links, collaboration, egress policy, LLM key proxy, multi-VM scaling, mobile frame polish.

## Open risks

1. Agent-run dev server may die. Revisit in milestone 2.
2. Agent can read credentials in the container. Accepted for v1.
3. Railway OAuth for third parties is unverified.
4. Login only tested for Anthropic up to the code prompt.
5. Lock behavior on a real Docker volume is untested.
6. Mid-conversation re-login and reload are untested.
7. Playwright + Chromium adds about 400 MB to the workspace image.
