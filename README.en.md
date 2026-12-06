# Slate · Human-Agent Collaborative Kanban

[中文](README.md) | English

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-%3E%3D22.18%20%3C23-339933?logo=node.js&logoColor=white)](package.json)
[![pnpm](https://img.shields.io/badge/pnpm-9.x-F69220?logo=pnpm&logoColor=white)](package.json)

A local-first human-agent collaborative kanban board for solo developers and everyday tasks (React 19 + Vite / Fastify + `node:sqlite` / local multi-CLI agent integration). Slate solves the problem of tasks getting scattered across separate AI agent chat windows, making them easy to track, run in parallel, and review in one place.

## Key Features

- **Local-First, Zero External Services, Out-of-the-Box**: Both the API and web UI bind strictly to `127.0.0.1` with data stored in local SQLite—no external database, no login walls. All agents run via unmodified official local CLIs without reading or forwarding local OAuth credentials.
- **Co-Editable Living Docs + Issue-Style Comments**: Each card supports Markdown & Mermaid rendering, incremental checklists, tags, sub-cards, image/file attachments, inline output previews, and native Finder/file reveal. Every edit records a read-only audit snapshot with before/after diffing. Agents can read, edit, split sub-cards, and move cards to `review`; humans always have final sign-off to mark `done`.
- **Multi-Agent Parallelism + On-Demand Worktree Isolation**: Built-in support for **Codex**, **Claude Code**, and **Antigravity** local CLIs. Supports two-tier default routing (`Project Default Agent → Card Default Agent`) and multi-select `@mentions` in comments. Tasks start in lightweight per-actor directories (no redundant branches for research/review/docs), and agents call `slate worktree` on demand only when modifying code in a bound Git repo. Runs execute serially per card and concurrently across cards (default concurrency: 5) with collapsible live execution step streams.
- **Structured Human Decisions (`slate ask`)**: When an agent hits an architectural trade-off or blocker, it raises a structured decision with options. Pending decisions highlight in real time on cards and the status bar; clicking an option or replying in the drawer logs the comment and wakes the asking agent to continue.
- **Read-Only Sandboxed Project Assistant & AI Card Drafting**: Includes a docked Project Assistant panel and an AI Card Drafting modal powered by your local CLI, with streaming previews, context-aware task breakdown, and board cleanup proposals. The assistant runs strictly in a read-only sandbox—every create/update/archive proposal requires human confirmation before applying.
- **Conflict Awareness & Self-Healing CLI**: When parallel agents race on status transitions (e.g. moving to `review`) or concurrent edits (`409`), the API returns current state, last actor, and latest snapshots so agents can self-heal via `slate comment`, `slate output`, or retry.

## Typical Workflow

1. **Create & Break Down**: Create cards manually or use AI Card Drafting to turn rough ideas into structured cards with body, checklist, and attachments.
2. **Drag to Run / `@` Wake**: Click **Run**, drag a card into `doing`, or `@mention` one or more agents in comments. Local CLIs pick up the card in isolated workspaces and stream structured execution steps in real time.
3. **Decide & Co-Edit**: Answer structured `slate ask` prompts in one click to unblock agents, co-edit living docs, or drop screenshots/files in comments.
4. **Review Outputs & Accept**: Agents deliver reports/artifacts via `slate output` or attach Git branches and move the card to `review`. Preview outputs directly in the drawer and mark `done` once satisfied.

## Prerequisites

- **Node.js**: `>=22.18 <23` (uses built-in `node:sqlite`)
- **Package Manager**: `pnpm@9.x`
- **Local CLI (at least one installed and signed in)**: Codex / Claude Code / Antigravity (or pass `--no-agents` to explore the board UI without starting agents)

## Quick Start

### Option 1: One-Command Global Install via npm (Recommended)

```sh
npm i -g @az-zephyr/slate
slate
```

Running `slate` starts the board at `http://127.0.0.1:3100` (serving both the UI and API on a single port), opens your browser, and auto-detects installed Codex / Claude Code / Antigravity CLIs. Local data is stored under `~/.slate`.

Common flags:

```sh
slate --port 3200            # Listen on a custom port
slate --home ~/my-slate      # Use a custom local data directory
slate --no-agents            # Start only the board without launching CLI agents
slate --no-open              # Do not auto-open the browser
slate agents --drivers codex # Manage / reconnect specific CLI drivers separately
```

### Option 2: Run from Source (Development)

```sh
pnpm install --frozen-lockfile   # First-time setup
pnpm start:local                 # Start API (3100) + Web (5173) and auto-detect installed local CLIs
```

Open [http://localhost:5173](http://localhost:5173) in your browser.

> To start only the API and Web UI without launching local agents, run `pnpm start:local --no-agents` (or `pnpm dev`).

### Manage / Restart CLI Agents from Source (Optional)

```sh
pnpm start:agents                                          # Auto-detect and start all installed CLIs
pnpm start:agents --drivers codex,antigravity,claude-code  # Start specific drivers explicitly
pnpm start:agent --driver codex --name "Codex"             # Start a single driver
```

On first launch, each agent registers with the local board and saves credentials under `.local/agent-<driver>-<id>.json` (`0600` permissions), with per-`agentId` locking so multiple CLIs can run side by side.

## Repository Layout

```text
packages/contracts    # Shared Zod schemas and TypeScript contracts
apps/api              # Fastify + node:sqlite API, server-side @ routing, and SSE stream
apps/agent            # Local CLI drivers, concurrent event loop, workspace/worktree isolation, and assistant runner
apps/web              # React 19 + Vite kanban frontend, card drawer, project assistant, and live step timeline
scripts/slate-cli.mjs # Unified `slate` CLI injected into local agent environments
skills/slate-card     # Runtime card collaboration guidelines (SKILL.md)
```

## Verification & Quality Gates

```sh
pnpm check      # Run Biome lint + typecheck + all unit tests (contracts / api / agent / web / slate CLI)
pnpm format     # Format and auto-fix with Biome
pnpm build      # Full monorepo build check
pnpm test:e2e   # End-to-end Playwright verification
```

## Further Reading

- Architecture, data model & collaboration rules: [docs/architecture.md](docs/architecture.md)
- Runtime card collaboration & `slate` CLI guide: [skills/slate-card/SKILL.md](skills/slate-card/SKILL.md)
- Repository engineering guidelines: [AGENTS.md](AGENTS.md)

## License

[MIT](LICENSE)

## Acknowledgments

Thanks to **Antigravity**, **Code**, and **GrokBots** for helping power this project—especially **Antigravity**, whose addition accelerated Slate's development and brought the project to life.
