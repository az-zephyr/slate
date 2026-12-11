# Slate · Local Multi-Agent Task Board

[中文](README.md) | English

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A local multi-agent task board for solo workflows. Slate replaces constant chat-window monitoring with persistent task cards, connecting the **Codex, Claude Code, and Antigravity** CLIs already installed on your machine onto a single board—agents maintain docs, checklists, and progress while saving your attention for setting direction, resolving decisions, and final sign-off.

![Slate Board Overview](docs/assets/board-overview.png)

## Why Slate

When running multiple tasks in parallel—or combining Codex, Claude Code, and Antigravity—terminal and chat-based workflows quickly hit practical limits:

- Across several open sessions, it is hard to see overall progress, completed work, or tasks waiting on your input;
- Mid-run questions from an agent get buried in long terminal output and stall once you switch context;
- Plans, decisions, and deliverables stay scattered across chat logs and are hard to revisit later;
- Parallel agents working on the same repository can easily interfere with each other's branches and working tree.

Slate moves the center of work from chronological chat threads back to current-state task cards—neither a chatbox wrapper nor a traditional ticket board maintained by hand:

| Dimension | Terminal / Chat Sessions | Traditional Boards | **Slate** |
| :--- | :--- | :--- | :--- |
| **Attention Cost** | Switching tabs and scrolling logs to reconstruct state | Clear layout, but manual upkeep drains focus | **Steps stay folded; current state is front and center—step in only to decide or accept** |
| **Progress Tracking** | Spread across windows, tracked mentally | Clear layout, but updated manually | **Agents update docs, checklists, and status as they work** |
| **Multi-Agent Work** | Isolated sessions, fragmented context | No native local CLI orchestration | **Codex / Claude Code / Antigravity in parallel, with `@mentions` per card** |
| **Decisions** | Buried in scrollback, easy to miss | No live agent loop | **Pending choices surfaced at card top & status bar; one click resumes the run** |
| **Deliverables** | Lost in chat history | Manual copy-paste | **Markdown / Mermaid living docs + inline output previews + read-only history** |
| **Isolation & Privacy** | Easy to dirty your working tree | Cloud-hosted, account required | **100% local (`127.0.0.1`), reuses local CLIs, on-demand `git worktree` isolation** |

---

## Core Capabilities

### 1. Cards Over Chat, Built to Protect Your Attention
Chat threads record chronological transcripts, which forces you to re-read scrollback every time you switch back to a parallel task—while traditional boards shift the burden onto manual ticket upkeep. In Slate, raw execution steps stay folded away and agents maintain each card as a **living current-state view**: updating Markdown/Mermaid docs, checking off checklists, splitting sub-cards, attaching reports, files, or Git branches, and advancing cards through `Todo → Doing → Review` with read-only change history. You spend attention only where it matters: key decisions and final **`Done`** sign-off.

### 2. Reuses Your Signed-In Local CLIs, Fully Local
No cloud accounts or extra API relay setup required. Running `slate` automatically detects and connects the official **Codex, Claude Code, and Antigravity** CLIs already signed in on your machine. Slate never reads, stores, or forwards your credentials, and keeps all services and SQLite data strictly on `127.0.0.1`.

### 3. Multi-CLI Parallelism & On-Demand Worktree Isolation
- **Default lead + `@mention` routing**: Configure a default agent per project or card, or `@mention` multiple CLIs in comments to collaborate in parallel or hand off work on the same card.
- **On-demand workspace isolation**: Research, writing, and review tasks run in lightweight isolated directories without creating unnecessary branches. When a task needs to modify a Git repository, the agent creates a dedicated `git worktree` via `slate worktree` so parallel runs do not collide.

### 4. Structured Pending Decisions
When an agent encounters a trade-off or needs confirmation, it creates a structured decision card surfaced at the top of the card and on the bottom status bar. Picking an option (with optional notes) logs the response and wakes the asking agent to continue.

![Card Collaboration Drawer: Structured Decisions, Multi-Agent Teamwork & Mermaid Living Docs](docs/assets/card-collaboration.png)

### 5. Read-Only Sandboxed Project Assistant & AI Card Drafting
Drop rough notes, documents, or screenshots to let AI draft structured, editable cards grounded in your board and workspace context. Press `⌘K` anytime to open the side **Project Assistant** to review progress, identify blockers, or organize follow-up cards. The assistant runs in a strict read-only sandbox—all create/update/archive proposals appear as a checklist that only applies after you confirm.

![Project Assistant: Board Review & Confirmable Action Checklist](docs/assets/project-assistant.png)

---

## Typical Workflow

1. **Create a Task**: Add a brief, screenshot, or reference file to **Todo**, or use AI drafting to turn notes into structured cards.
2. **Hand Off to Agents**: Click **Run**, drag to **Doing**, or `@mention` an agent in comments. Local CLIs pick up the task in isolated workspaces with collapsible live step history.
3. **Steer & Decide**: Monitor progress from the board; resolve structured decisions in one click or leave a comment when direction changes.
4. **Preview & Sign Off**: Agents attach reports, images, files, or Git branches and move the card to **Review**. Preview outputs inline, reveal files in Finder, and mark **Done** once satisfied.

---

## Quick Start

Make sure you have **Node.js 22.18+** installed, along with at least one signed-in local CLI (**Codex**, **Claude Code**, or **Antigravity**)—or pass `--no-agents` to explore the UI on its own:

```sh
npm i -g @az-zephyr/slate
slate
```

This launches the board in your browser (default `http://127.0.0.1:3100`), automatically connects installed local CLIs, and stores data locally under `~/.slate`.

Common options:

```sh
slate --port 3200            # Use a custom port
slate --home ~/my-slate      # Use a custom local data directory
slate --no-agents            # Open the board without auto-connecting local agents
slate --no-open              # Do not open the browser automatically
slate agents --drivers codex # Manage or reconnect specific CLIs separately
```

## Development & Docs

If you want to run from source, contribute, or inspect the underlying protocol:

```sh
pnpm install --frozen-lockfile   # Install dependencies (requires pnpm 9.x)
pnpm start:local                 # Start local dev servers and auto-connect installed CLIs
pnpm check                       # Lint, typecheck, and unit tests
pnpm build                       # Full build check
```

- Architecture, data model & collaboration rules: [docs/architecture.md](docs/architecture.md)
- Agent card workflow & `slate` CLI guide: [skills/slate-card/SKILL.md](skills/slate-card/SKILL.md)
- Repository engineering guidelines: [AGENTS.md](AGENTS.md)

## License

[MIT](LICENSE)

## Acknowledgments

Thanks to **Antigravity**, **Codex**, and **GrokBots** for helping power this project—especially **Antigravity**, whose addition accelerated Slate's development and brought the project to life.
