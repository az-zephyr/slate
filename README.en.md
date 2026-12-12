# Slate · Work with Agents Through Task Cards

[中文](README.md) · English · [Quick start](#quick-start) · [Development](#development) · [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Write a goal on a card. The agent updates it as it works, so you can see **what’s in progress, what needs your input, and what’s ready for review** without scrolling through chat history.

Slate runs on your machine and brings your signed-in **Codex, Claude Code, and Antigravity** CLIs together on one board.

[![Watch Codex update a Slate task card as it drafts a release summary](docs/assets/promo/slate-zh-cover.jpg)](docs/assets/promo/slate-zh-720p.mp4?raw=true)

**[▶ Watch the 44-second demo](docs/assets/promo/slate-zh-720p.mp4?raw=true)** (Chinese, 720p, 9.0 MB) · [Full HD (1080p, 26.8 MB)](docs/assets/promo/slate-zh-1080p.mp4?raw=true) · [Run log (Chinese)](docs/assets/promo/run.md)

Follow a release summary from **To Do** to **In Review** as Codex drafts it. Two more cards show how to hand off work, answer a question, and request a revision. The video uses screenshots from a real local run.

## Quick start

Slate requires **Node.js** `>=22.18 <23`. To run tasks, install and sign in to at least one of the three CLIs above. The commands below use pnpm to install and launch Slate.

```sh
pnpm add -g @az-zephyr/slate
slate
```

Slate opens the [local board](http://127.0.0.1:3100) in your browser. To explore the interface without starting agents, run `slate --no-agents`.

### Your first task card

Name a new card “Draft a release summary” and attach a changelog. Paste this prompt into the description, create the card, then click **Start**.

> Pick the three changes most useful to new users. Write a release summary in English and Chinese, and put both versions in one Markdown file.

## Working on a card

### See where each task stands

| Column | What’s on the card | What you can do |
| --- | --- | --- |
| To Do | Goal, reference files, and checklist | Click **Start** or drag the card to **In Progress** to start the default agent. |
| In Progress | Active agents, checklist progress, and questions | Answer a question, add instructions, or move the card back to **To Do** to stop the run. |
| In Review | Documents, images, files, or Git branches | Preview the **Outputs** and request changes. Only you can mark the card **Done**. |
| Done | Deliverables, discussion, and revision history | Revisit the decisions and results. |

![Six cards on the board. Antigravity is working, Codex is waiting for a decision, and one card is ready for review.](docs/assets/board-overview.png)

Agents can update Markdown documents and Mermaid diagrams, check off steps, and create subcards. Expand the run history to see individual steps, or open the read-only revision history to see how the card changed.

### Decide, hand off, and review in one place

When an agent needs a decision, the question appears at the top of the card. The status bar shows how many decisions are pending across the board. Pick an option, add any instructions, and confirm to resume the agent that asked.

![Codex offers two options. The user selects a breakdown by package and asks for a bar chart.](docs/assets/card-collaboration.png)

You can set a default agent for a project or an individual card. To **hand off work**, type `@` in a comment or click **Assign Agent** and choose one or more agents. The decisions and files stay on the card.

To **request a revision**, reply to the relevant comment with feedback, a screenshot, or a file. In the demo, Codex uploads a revised chart alongside the first version so you can compare them before signing off.

### Review the board with the Workspace Assistant

Press `⌘K` or `Ctrl+K` and ask “Which tasks need my input? What should I tackle first?” The assistant links to the relevant cards and proposes cards to create, update, or archive. It applies only the changes you select and confirm.

![The Workspace Assistant cites two cards and proposes two follow-up tasks. The user selects one.](docs/assets/project-assistant.png)

If you have rough notes, documents, or screenshots, use **AI Draft** to turn them into editable drafts. Review them before creating the cards.

## Local setup and options

Slate listens on `127.0.0.1` and stores data in `~/.slate` by default. Each agent uses its own official CLI and sign-in flow. Slate does not read or forward your login credentials. Each CLI handles task content according to its configuration.

Each agent gets a separate working directory per card. Research and writing don’t require a branch. For code changes, an agent can run `slate worktree` to create a separate Git worktree and branch.

```sh
slate --port 3200            # Change the board port
slate --home ~/my-slate      # Change the data directory
slate --no-open              # Skip opening a browser
slate --drivers codex        # Start the board with Codex only
slate agents --drivers codex # Start or reconnect Codex to a running board
```

## Development

Run these commands from the repository root with Node.js `>=22.18 <23` and pnpm 9.x.

```sh
pnpm install --frozen-lockfile
pnpm start:local  # Start the local services and connect installed CLIs
pnpm check        # Run lint, type checks, and tests
pnpm build        # Build all workspace packages
```

[Architecture and collaboration rules](docs/architecture.md) · [Agent workflow and CLI commands](skills/slate-card/SKILL.md) · [Repository guidelines](AGENTS.md)

## License

[MIT](LICENSE)

## Acknowledgments

Thanks to **Antigravity**, **Codex**, and **GrokBots** for helping power this project—especially **Antigravity**, whose addition accelerated Slate's development and brought the project to life.
