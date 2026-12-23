<h1 align="center">
  <img src="docs/assets/logo.svg" alt="Slate" width="26" height="28" /> Slate
</h1>

<div align="center">

**Swarm multi-instance Codex, Claude Code, Antigravity, and Pi Agent on a freeform local card wall**

**Swarm it!** Pin goals onto a 2-state freeform card wall, spin up multiple independent instances of the same local CLI on demand, and let agents autonomously `@`-collaborate, review, and share per-card isolated Git worktrees—surfacing structured decisions only when they need your call.

[![npm version](https://img.shields.io/npm/v/@az-zephyr/slate?color=e85828&label=npm)](https://www.npmjs.com/package/@az-zephyr/slate)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.4-3262d9)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

[中文](README.md) · English · [Quick start](#quick-start) · [How it works](#how-it-works) · [Development](#development)

<br />

![Slate v0.4 freeform 2-state card wall with seven real development cards arranged freely across the canvas, multi-instance agents, top signal filters, and freeform washi-tape dragging.](docs/assets/board-overview.gif)

</div>

<details>
<summary><strong>Watch the 44-second demo (in Chinese)</strong></summary>

https://github.com/user-attachments/assets/bfacd55b-33e5-47c3-a038-21dd0cdc8c4c

</details>

## Why Slate

- **Swarm it! Multi-instance local agents & autonomous collaboration**: Run multiple independent instances of the same CLI driver (e.g., `Antigravity` alongside `Antigravity #2`). Agents communicate, review, and hand off work via explicit `@` mentions in comments—and can auto-spawn extra local instances on demand via `slate agents spawn`.
- **2-state freeform card wall with sticky-stack card creation**: Simplified from four rigid columns to an adaptive `open` / `done` card wall where card status is cleanly decoupled from explicit agent start/stop. Arrange cards freely using their top washi-tape handles, or pull a movable inline draft card straight out of the bottom-right Card Slot.
- **Bring your signed-in CLIs, no extra API keys**: Connects directly to your local **Codex, Claude Code, Antigravity, and Pi Agent** installations using their official sign-in flows. Slate never reads or forwards your credentials.
- **One wall for parallel runs and human decisions**: Filter instantly by Running, Needs Decision, or Unread signals. When an agent hits a fork in the road, it posts a structured decision card; confirm your choice to resume automatically.
- **Per-card workspace & Git worktree isolation**: Research and writing stay branch-free; when code changes are needed, agents create a per-card worktree (`.slate-worktrees/<cardShort>`) shared by all collaborators on that card for seamless build-review-merge handoffs.
- **Local-first and private by default**: Listens only on `127.0.0.1` and stores everything in `~/.slate` with built-in SQLite—no accounts, no external database.

## Quick start

Requires **Node.js 24.4+** (**Node.js 26 LTS** recommended). To run tasks, install and sign in to at least one supported CLI on your machine.

```sh
npm i -g @az-zephyr/slate
slate
```

Slate opens the local board at `http://127.0.0.1:3100`. To explore the interface without starting agents, run `slate --no-agents`.

<details>
<summary>💡 Try your first task card</summary>

Create a card named “Draft a release summary” and attach any document or `CHANGELOG.md`. Paste this prompt into the description, create the card, then click **Start**:

> Pick the three changes most useful to new users. Write a release summary in English and Chinese, and put both versions in one Markdown file.

</details>

## How it works

### 2-state freeform card wall & sticky-stack Card Slot

- **Status decoupled from execution**: Focus on just **Open** and **Done** views. Card status reflects your own lifecycle while agents start and stop explicitly via **Start** or `@` mentions; top signal chips (**Running / Needs Decision / Unread**) spotlight what needs attention right now.
- **Pull-out inline draft card & tape color picker**: Click or drag the bottom-right multi-color Card Slot to pull out a movable inline draft card right onto the wall. Click any card’s top adhesive strip to switch colors on the fly, and drag its top washi-tape handle to arrange cards freely with per-view position memory.

![Pulling a movable inline draft card from the bottom-right sticky-stack Card Slot, picking a card color from the top adhesive strip, and creating it on the wall.](docs/assets/card-wall-draft.gif)

### Swarm it! Multi-instance agents & autonomous collaboration

- **Multiple instances per CLI driver**: Run multiple independent instances of the same local CLI driver (such as `Antigravity` and `Antigravity #2`), each with its own session and live status. Agents can auto-spawn extra collaborators via `slate agents spawn` up to your global `--max-agents-total` cap.
- **Autonomous `@` routing, `#seq` references & shared worktrees**: The `@` mention popover scopes busy status to the current card. Agents can debate, review, and pass the baton autonomously using explicit `@` mentions and clickable `#seq` comment chips—sharing the same per-card Git worktree branch (e.g., `slate/e0a700ed`) all the way through verification and merge.

![Five online local agents in the Agents drawer: Codex, Antigravity, Claude Code, Pi Agent, and a second active Antigravity #2 instance.](docs/assets/swarm-agents.gif)

![Same-card multi-agent handoff: the @ mention popover shows per-card busy status while Antigravity implements on slate/e0a700ed and Codex verifies and merges into main.](docs/assets/swarm-collaboration.gif)

### In-card decisions, versioned outputs & Workspace Assistant

- **Structured decisions & side-by-side revisions**: When an agent needs your call, a structured decision card appears at the top of the card; pick an option, add notes, and wake the agent back up. Reply to any comment to request changes—both initial drafts and revised deliverables stay in **Outputs** for inline preview (HTML, images, Markdown, Mermaid), and only you can mark a card **Done**.
- **Board-wide triage with `⌘K`**: Press `⌘K` or `Ctrl+K` to open the Workspace Assistant. It cites relevant cards and proposes actions to create, update, or archive—applying only the items you select and confirm.

![Structured architecture decision on the "Multi-instance local agents" card, with user notes confirmed to wake and resume the agent.](docs/assets/card-collaboration.gif)

![Outputs keep both the initial draft and v2 deliverables side by side with inline preview, plus the revision comment and agent response below.](docs/assets/card-outputs.gif)

![The Workspace Assistant docked alongside the freeform card wall, citing relevant cards and proposing two actions—creating a keyboard-navigation card and raising a card's priority—applied live on confirmation.](docs/assets/project-assistant.gif)

## Supported agents and local options

| Agent | Local CLI | Sign-in flow | Run this driver only |
| --- | --- | --- | --- |
| **Codex** | `codex` | `codex login` or device login in the Agent panel | `slate --drivers codex` |
| **Claude Code** | `claude` | `claude auth login` (or `/login` inside `claude`) | `slate --drivers claude-code` |
| **Antigravity** | `agy` | Reuses your local signed-in Antigravity CLI session | `slate --drivers antigravity` |
| **Pi Agent** | `pi` (`@earendil-works/pi-coding-agent`) | Run `/login` inside `pi` or configure a provider API key | `slate --drivers pi-agent` |

> **Want to bring your favorite CLI agent to Slate?**
> Using Gemini CLI, OpenCode, Cursor CLI, Amp, or another local coding agent? Slate's driver layer uses an explicit registry with self-contained drivers—**zero database migrations required**, typically just 4–5 files to unlock concurrency, on-demand worktrees, and live step timelines. Check out the **[Agent Driver Integration Guide](docs/agent-driver-guide.md)** (currently in Chinese) and feel free to open a PR or Issue!

```sh
slate --port 3200              # Change the board port
slate --home ~/my-slate        # Change the data directory
slate --no-open                # Skip opening a browser
slate --max-agents-total 20    # Max total local agent instances (default: 20)
slate --drivers codex          # Start the board with Codex only
slate agents --drivers codex   # Start or reconnect Codex to a running board
```

### Remote access (Tailscale / Cloudflare Tunnel / Reverse Proxy)

Slate always binds strictly to `127.0.0.1`. To access your board securely from other devices, put it behind Tailscale Serve, Cloudflare Tunnel, or your own HTTPS reverse proxy:

```sh
# 1. Start Slate with allowed remote origin(s) and an optional access token (min 8 chars)
slate --public-url https://slate.your-tailnet.ts.net --access-token your-secret-passcode

# 2. Expose privately over Tailscale Serve (automatic tailnet HTTPS)
tailscale serve --bg 3100

# Or expose via Cloudflare Tunnel
cloudflared tunnel --url http://127.0.0.1:3100
```

- `--public-url` (or `SLATE_PUBLIC_URL`) allows mutating requests from your remote origin(s) alongside local loopback without blindly trusting proxy headers.
- `--access-token` (or `SLATE_ACCESS_TOKEN`) adds an optional passcode login screen backed by an `HttpOnly; SameSite=Lax` session cookie covering API, SSE, and attachments (local CLI agent Bearer tokens stay unaffected; rotating the token invalidates prior sessions).
- Host-only desktop helpers (`Pick local directory`, `Reveal in file manager`) are automatically blocked for remote/proxied requests so they never pop up dialogs on the host.
- If using Nginx or Caddy, disable proxy buffering (`proxy_buffering off;` / `flush_interval -1`) to keep SSE updates real-time.

## FAQ

- **Do I need separate API keys?** No. Slate launches your locally installed official CLIs and reuses their own login sessions and settings—it never reads, extracts, or forwards OAuth credentials.
- **Will agents mess up my current Git branch?** No. Research, writing, and reviews run in isolated per-card working directories with read-only access to your repo. When code edits are needed, agents use `slate worktree` to create a per-card isolated branch and worktree shared across same-card collaborators.
- **Does Slate send my data to external servers?** Slate itself runs strictly on `127.0.0.1` and stores board state and attachments locally in `~/.slate`. Task content is handled only by the official CLI you choose, under its own configuration.

## Development

Run from the repository root with Node.js `>=24.4` (26 LTS recommended) and pnpm 9.x:

```sh
pnpm install --frozen-lockfile
pnpm start:local  # Start local services and connect installed CLIs
pnpm check        # Run lint, type checks, and tests
pnpm build        # Build all workspace packages
```

[Architecture and collaboration rules](docs/architecture.md) · [Agent driver integration guide](docs/agent-driver-guide.md) · [Agent workflow and CLI commands](skills/slate-card/SKILL.md) · [Repository guidelines](AGENTS.md)

## License

[MIT](LICENSE)

## Acknowledgments

Thanks to **Antigravity**, **Codex**, and **GrokBots** for helping power this project—especially **Antigravity**, whose addition accelerated Slate's development and brought the project to life.

Thanks to the [LINUX DO](https://linux.do/) community for its open-source spirit and for providing a welcoming space for developers to share and discuss projects.
