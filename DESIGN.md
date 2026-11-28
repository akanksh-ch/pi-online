# pi-online design

A browser harness around [pi](https://github.com/earendil-works/pi) for non-technical users. Users describe an app in chat. The app builds live next to the chat. Advanced users can open a terminal, editor, and file tree as extra widgets.

Status: design agreed, only `docker-compose.yml` written. Decisions below come from a design review. Spike results are marked **(tested)** or **(untested)**.

## Product

- Default layout: chat on the left, live app preview on the right.
- Terminal, editor (Monaco), and files are optional widgets for advanced users.
- Target user: non-technical, "Wix/Squarespace, but prompts build a real app".
- Runs locally with Docker. The same code runs on one cloud VM later.

## Architecture

Monorepo (`pnpm`, TypeScript):

- `apps/server`: Node, `ws`, pi RPC client, login runner, static web server, dev-server reverse proxy.
- `apps/web`: Vite, React, `dockview`, xterm.js (later).
- `packages/protocol`: shared message types.
- `docker-compose.yml` (root): one project = one compose stack. It is the only Docker file for now.
- The `harness` image (server, built web app, pi, git, Playwright + Chromium, reload extension) is not written yet. How it gets built and published is open.

### Per-project runtime

- One project = one `docker compose` stack: a `harness` container and a `db` container (Postgres, dev and prod).
- The harness server spawns `pi --mode rpc` as a child, as user `agent`. Pi's bash tools and the app dev server run as `agent` too. The server runs as root, so the agent cannot modify it. Pi restarts without restarting the container.
- No Docker socket and no `Sandbox` interface. Starting a project is outside the image: `docker compose up` locally, one platform service per project in cloud.
- Volumes: `workspace` (`/workspace`), `pi-home` (`/home/agent/.pi`, credentials and pi sessions), `pgdata`. No harness-owned volume: layout JSON lives in browser `localStorage` for v1.
- `/workspace` is the agent's working directory. The agent has the git CLI and clones, commits, and pushes as it needs. No `REPO_URL`, no seeding script.
- Pushing and cloning private repos needs a GitHub token. Not set up yet.
- Each project is its own URL (`localhost:8080`). No multi-project dashboard in v1.

### Server and socket

- One WebSocket per project. Messages carry a channel tag (`agent`, `login`, later `term`, `files`).
- The server proxies pi RPC events to the `agent` channel. It keeps no log of its own. Pi's session file in `~/.pi/agent/sessions` is the durable record.
- On reconnect, the client sends the last entry ID it saw. The server calls pi's `get_entries` with `since` and replays the missed entries. Text that was mid-stream when the connection dropped is picked up from the finished turn. This is untested.
- Terminal (later): separate pty channel with a ring buffer (about 1 MB) for scrollback.

### Web app

- `dockview` with a default two-pane preset. Panels stay mounted (`renderer: 'always'`) so iframes do not reload. Layout JSON is saved in browser `localStorage` per project.
- Preview widget: an iframe to the project's dev server, plus URL bar, reload button, and a resizable frame for phone sizes.
- An overlay covers the iframe during drag-resize, because iframes swallow mouse events.
- Each widget resizes through a `ResizeObserver` (xterm uses the `fit` addon).

### Preview routing

- The dev server runs in the same container as the harness server. The server reverse-proxies to `localhost:3000` and must forward WebSocket upgrades or HMR breaks.
- The iframe needs a different origin from the harness UI. Local: port 3000 is published, so the preview is `localhost:3000`. Cloud: the platform gives each project its own hostname, plus a second hostname or port for the preview.
- Strip `X-Frame-Options` and CSP `frame-ancestors` on the preview.

## Agent and template

- One opinionated stack: Next.js, Drizzle, Postgres. The agent scaffolds it in `/workspace`. How the template and `AGENTS.md` reach the agent is open.
- `AGENTS.md` It tells the agent how to start the dev server detached, check the port, run migrations, test with the browser, and commit.
- The agent runs the dev server itself. It starts it detached through pi's bash tool. This is untested. Verify in milestone 2. If flaky, add a harness supervisor.
- The agent has Playwright + Chromium in the image to screenshot and click its own preview. This is separate from the preview iframe, which the user uses directly.
- Git: the agent commits every turn (hidden undo history in a "Versions" list) and pushes on every commit. `AGENTS.md` instructs this. Nothing enforces it yet.

## Credentials and login

- Pi reads credentials from `auth.json` in `~/.pi` (`/home/agent/.pi`). Pi will not run without it.
- `~/.pi` is a separate named volume (`pi-home`) in the same container as the server. The server runs as root, so after login it must `chown agent` the file.
- Credentials are readable by the agent in the container. Accepted for v1. Later option: an LLM proxy so the container never holds the real key.
- Keep `~/.pi` out of any git repo. It is not under `/workspace`. A system-wide gitignore for `.pi/`, `auth.json`, `.env` in the image is planned.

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
- Built-in `/reload` is TUI-only. The image will ship this extension outside `~/.pi` (the credentials volume would hide it), for example `/opt/pi-extensions/reload-auth.ts`. The server starts pi with `-e` for it. It registers `/reload-auth` and calls `ctx.reload()`.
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

1. `harness` image and `docker-compose.yml` (compose drafted, image not written).
2. Server starts, spawns pi RPC as `agent`, serves the web app.
3. Web chat widget streams pi events over the project socket.
4. Login flow in the chat widget (generic prompt and event renderers), then `/reload-auth`.
5. Reconnect replay through `get_entries` with `since`.

Out of scope for milestone 1: preview, Postgres wiring, terminal, editor, layout persistence, deploy, git undo, template.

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
7. Playwright + Chromium adds about 400 MB to the image.
8. Agent shares a container with the harness server. Root-owned server files and a separate `agent` user mitigate this. Untested.
9. `docker-compose.yml` is untested and the `harness` image does not exist: no server code yet.
10. The agent has no GitHub token, so it cannot push or clone private repos yet.
