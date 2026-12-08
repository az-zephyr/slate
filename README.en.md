# Slate · Local Multi-Agent Task Board

[中文](README.md) | English

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A local multi-agent task board for solo workflows—bringing tasks scattered across separate CLI chat windows onto one board where agents drive and maintain the cards, while you oversee progress, make key calls, and sign off.

## Why Slate

Working with AI agents through **chat windows** breaks down as soon as you juggle multiple tasks or mix Codex, Claude Code, and Antigravity: goals, progress, follow-up questions, and outputs end up buried across separate threads, making it hard to keep an overview, work in parallel, or retain outcomes.

Slate moves the center of work from ephemeral chats back to **task cards**, built around three core principles:

- **Board-Level Visibility Over Endless Chat Threads**: See every task's status at a glance across a four-column board. Inside each card, Slate uses a task doc, issue-style comments, and structured decisions instead of wrapping yet another chatbox around your work.
- **Agents Maintain the Cards; You Oversee, Decide, and Accept**: Cards aren't traditional tickets you have to update by hand—agents have full editing permissions to keep docs and checklists up to date, split sub-cards, attach deliverables, and advance work through `Todo → Doing → Review` with automatic change history. You stay mostly in the observer and decision-maker seat—setting direction, answering blockers, and signing off (`Done`), stepping in to edit only when you want to.
- **True Local Multi-CLI Parallelism Beyond Coding**: Auto-connects your locally installed CLIs so multiple agents can divide work in parallel on the same card via `@mentions`. Every task starts in a lightweight isolated workspace, with on-demand branch isolation only when editing a Git repo—so research, writing, reviews, and coding all share one clean loop.

## What You Get

- **Private, Local, Out-of-the-Box**: Runs entirely on your machine with all data kept locally—no sign-ups, no cloud sync required. Slate reuses the official CLIs you are already signed into without storing or forwarding your credentials.
- **Agent-Maintained Living Cards**: As work progresses, agents keep Markdown & Mermaid docs, checklists, sub-cards, and deliverables updated automatically—paired with clean issue-style comments and read-only change history so you can inspect any card at a glance.
- **Parallel Multi-Agent Execution Without Collisions**: Connects **Codex**, **Claude Code**, and **Antigravity** side by side. Set a default lead agent per project or card, or `@mention` different agents in comments to split work in parallel—each running in its own workspace with collapsible live step history.
- **One-Click Decisions When Agents Need Your Call**: When an agent hits a trade-off or blocker, it surfaces clear choices right at the top of the card and on the status bar instead of burying questions in chat. Pick an option and the agent resumes right where it left off.
- **AI Card Drafting & Read-Only Project Assistant**: Turn rough notes or screenshots into structured, editable task drafts using your board and workspace context, or open the side assistant to review progress, spot risks, and tidy up cards. The assistant stays strictly read-only—nothing changes on your board until you confirm.

## How It Works

1. **Drop in a Goal**: Add a one-line idea, screenshot, or brief to Todo—or let AI draft a structured card for you.
2. **Let Agents Drive**: Click **Run**, drag a card to **Doing**, or `@mention` an agent in comments. Your local CLI picks it up in an isolated workspace and keeps the card's doc, checklist, and live steps updated as it works.
3. **Inspect & Unblock When Needed**: Watch overall progress from the board, click an option whenever an agent asks for a decision, or drop a quick comment if you want to steer direction.
4. **Preview Deliverables & Sign Off**: Agents attach reports, images, files, or code changes and move the card to **Review**. Preview everything inside the drawer and mark **Done** once satisfied.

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
- Agent card workflow & `slate` CLI guide: [skills/slate-card/SKILL.md](skills/slate-card/SKILL.md)
- Repository engineering guidelines: [AGENTS.md](AGENTS.md)

## License

[MIT](LICENSE)

## Acknowledgments

Thanks to **Antigravity**, **Codex**, and **GrokBots** for helping power this project—especially **Antigravity**, whose addition accelerated Slate's development and brought the project to life.
