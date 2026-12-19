<h1 align="center">
  <img src="docs/assets/logo.svg" alt="Slate" width="26" height="28" /> Slate
</h1>

<div align="center">

**Orchestrate Codex, Claude Code, Antigravity, and Pi Agent on one local Kanban board**

Write a goal on a card. Agents work in parallel, surface structured decisions when blocked, and deliver documents or Git branches—so you can see what’s running, what needs your input, and what’s ready for review without scrolling through chat logs.

[![npm version](https://img.shields.io/npm/v/@az-zephyr/slate?color=e85828&label=npm)](https://www.npmjs.com/package/@az-zephyr/slate)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.4-3262d9)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

[中文](README.md) · English · [Quick start](#quick-start) · [How it works](#how-it-works) · [Development](#development)

<br />

![Six real development cards on the board: one running, one waiting for a decision, one in review, and one completed.](docs/assets/board-overview.png)

</div>

<details>
<summary><strong>Watch the 44-second demo (in Chinese)</strong></summary>

https://github.com/user-attachments/assets/4423ec20-85f3-45d8-ab14-a04bb6cf123b

</details>

## Why Slate

- **Bring your signed-in CLIs, no extra API keys**: Connects directly to your local **Codex, Claude Code, Antigravity, and Pi Agent** installations using their official sign-in flows. Slate never reads or forwards your credentials.
- **One board for parallel runs and human decisions**: Stop juggling terminal tabs. When an agent hits a fork in the road, it posts a structured decision card and increments the status-bar badge; confirm your choice to resume automatically.
- **Seamless multi-agent handoffs on the same card**: Mention `@` or click **Assign Agent** to hand off work or split tasks across agents—all prior decisions, comments, and deliverables stay right on the card.
- **Beyond code—built for rich deliverables**: Agents can edit Markdown specs and Mermaid diagrams, check off tasks, and create subcards. Preview HTML mockups, images, and docs inline with initial drafts and revisions kept side by side.
- **Lightweight isolation with on-demand Git worktrees**: Each agent gets its own working directory per card. Research and writing stay branch-free; when code changes are needed, the agent creates an isolated branch via `slate worktree`.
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

### Decide, hand off, and review in one place

- **Structured decisions**: When an agent needs your call, the question appears at the top of the card while the status bar tracks pending decisions across the board. Pick an option, add notes, and confirm to wake the agent back up.
- **Handoffs and audit trail**: Set a default agent per project or card, or `@` mention another agent in comments to pass the baton. Execution steps stay collapsed until you expand them, and every edit is logged in a read-only revision history.
- **Side-by-side output revisions**: Reply to any comment with feedback, screenshots, or files. When an agent uploads a new version, both the initial draft and revised deliverables stay in **Outputs** for inline preview (HTML, images, Markdown, Mermaid). Only you can mark a card **Done**.

![The agent proposes two execution motion designs. The user selects the warm paper shimmer option and adds a compact-height constraint.](docs/assets/card-collaboration.png)

![Outputs keep both the initial draft and v2 deliverables side by side, with the revision comment and agent response below.](docs/assets/card-outputs.png)

### Workspace Assistant and AI Draft

- **Board-wide triage**: Press `⌘K` or `Ctrl+K` and ask “Which tasks need my input? What should I tackle first?” The assistant cites relevant cards and proposes cards to create, update, or archive—applying only the items you select and confirm.
- **Turn rough inputs into cards**: Drop notes, docs, or screenshots into **AI Draft** to generate editable card drafts before adding them to the board.

![The Workspace Assistant cites two cards and proposes two actions—creating a regression card and raising a card's priority—ready for selective confirmation.](docs/assets/project-assistant.png)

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
slate --port 3200            # Change the board port
slate --home ~/my-slate      # Change the data directory
slate --no-open              # Skip opening a browser
slate --concurrency 3        # Max concurrent cards per agent (default: 5)
slate --drivers codex        # Start the board with Codex only
slate agents --drivers codex # Start or reconnect Codex to a running board
```

## FAQ

- **Do I need separate API keys?** No. Slate launches your locally installed official CLIs and reuses their own login sessions and settings—it never reads, extracts, or forwards OAuth credentials.
- **Will agents mess up my current Git branch?** No. Research, writing, and reviews run in isolated per-card working directories with read-only access to your repo. When code edits are needed, agents use `slate worktree` to work on an isolated branch and worktree.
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
