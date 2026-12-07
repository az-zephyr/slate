# Slate · Human-Agent Collaborative Kanban

[中文](README.md) | English

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A local-first human-agent collaborative kanban board for solo workflows—bringing tasks scattered across separate CLI chat windows together onto shared cards co-maintained by you and your agents.

![Slate Board Overview](docs/assets/board-overview.png)

## Why Slate

Collaborating with AI agents through **chat windows** breaks down as soon as you juggle multiple tasks or mix Codex, Claude Code, and Antigravity: goals, progress, follow-up questions, and outputs end up buried across separate threads, making it hard to keep an overview, work in parallel, or retain outcomes.

Slate moves the center of collaboration from ephemeral chats back to **task cards**, built around three core principles:

- **Visual Kanban Over Endless Chat Threads**: Track everything across a four-column board. Inside each card, Slate uses a living document, issue-style comments, and structured decisions instead of wrapping yet another chatbox around your work.
- **Agents as First-Class Collaborators With Full Card Editing**: Cards aren't static forms maintained only by humans—agents directly update docs and checklists, split sub-cards, attach outputs, and move work through `Todo → Doing → Review` with automatic change history. You stay focused on setting direction, making key calls, and final sign-off (`Done`).
- **True Local Multi-CLI Parallelism Beyond Coding**: Auto-connects your locally installed CLIs so multiple agents can divide work in parallel on the same card via `@mentions`. Every task starts in a lightweight isolated workspace, with on-demand branch isolation only when editing a Git repo—so research, writing, reviews, and coding all share one clean loop.

## What You Get

- **Private, Local, Out-of-the-Box**: Runs entirely on your machine with all data kept locally—no sign-ups, no cloud sync required. Slate reuses the official CLIs you are already signed into without storing or forwarding your credentials.
- **Living Cards Co-Edited by Humans & Agents**: Every card brings together Markdown & Mermaid docs, checklists, tags, sub-cards, reference images, deliverables, and clean issue-style comments—with automatic read-only history so you can compare any change at a glance.
- **Parallel Multi-Agent Collaboration Without Collisions**: Connects **Codex**, **Claude Code**, and **Antigravity** side by side. Set a default lead agent per project or card, or `@mention` different agents in comments to split work in parallel—each running in its own workspace with collapsible live step history.
- **One-Click Decisions When Agents Need Your Call**: When an agent hits a trade-off or blocker, it surfaces clear choices right at the top of the card and on the status bar instead of burying questions in chat. Pick an option and the agent resumes right where it left off.
- **AI Card Drafting & Read-Only Project Assistant**: Turn rough notes or screenshots into structured, editable task drafts using your board and workspace context, or open the side assistant to review progress, spot risks, and tidy up cards. The assistant stays strictly read-only—nothing changes on your board until you confirm.

## Typical Workflow

1. **Capture Tasks Effortlessly**: Drop a quick idea, screenshot, or brief into Todo—write it yourself or let AI draft the card with doc and checklist.
2. **Start or `@` Delegate**: Click **Run**, drag a card to **Doing**, or `@mention` an agent in comments. Your local CLI picks it up in an isolated workspace with live progress steps.
3. **Decide & Co-Edit Along the Way**: Resolve structured decision prompts in one click to unblock agents, and keep refining docs, checklists, or comments together.
4. **Review Deliverables & Sign Off**: Agents attach reports, images, files, or code changes and move the card to **Review**. Preview everything inside the drawer and mark **Done** when ready.

## Screenshots

### Card Drawer: Structured Decisions, Multi-Agent Collaboration & Mermaid Living Docs

![Card Collaboration Drawer](docs/assets/card-collaboration.png)

### Project Assistant: Read-Only Review & Confirmable Action Proposals

![Project Assistant Panel](docs/assets/project-assistant.png)

## Quick Start

Make sure you have **Node.js 22.18+** installed, along with at least one signed-in local CLI (**Codex**, **Claude Code**, or **Antigravity**)—or pass `--no-agents` to try the board UI on its own.

```sh
npm i -g @az-zephyr/slate
slate
```

Running `slate` launches the board in your browser (default `http://127.0.0.1:3100`), automatically detects and connects your installed local CLIs, and stores data locally under `~/.slate`.

Common options:

```sh
slate --port 3200            # Use a custom port
slate --home ~/my-slate      # Use a custom local data directory
slate --no-agents            # Open the board without auto-connecting local agents
slate --no-open              # Do not open the browser automatically
slate agents --drivers codex # Manage or reconnect specific CLIs separately
```

## Development & Architecture

If you want to run from source, contribute, or inspect the underlying design:

```sh
pnpm install --frozen-lockfile   # Install dependencies (requires pnpm 9.x)
pnpm start:local                 # Start local dev servers and auto-connect installed CLIs
pnpm check                       # Lint, typecheck, and unit tests
pnpm build                       # Full build check
```

- Architecture, data model & collaboration rules: [docs/architecture.md](docs/architecture.md)
- Agent card collaboration & `slate` CLI guide: [skills/slate-card/SKILL.md](skills/slate-card/SKILL.md)
- Repository engineering guidelines: [AGENTS.md](AGENTS.md)

## License

[MIT](LICENSE)

## Acknowledgments

Thanks to **Antigravity**, **Codex**, and **GrokBots** for helping power this project—especially **Antigravity**, whose addition accelerated Slate's development and brought the project to life.
