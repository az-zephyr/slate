# Slate · Work with Agents Through Task Cards

[中文](README.md) · English · [Quick start](#quick-start) · [Development](#development) · [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Write a goal on a card. The agent updates it as it works, so you can see **what’s in progress, what needs your input, and what’s ready for review** without scrolling through chat history.

Slate runs on your machine and brings your signed-in **Codex, Claude Code, and Antigravity** CLIs together on one board.

https://github.com/user-attachments/assets/4423ec20-85f3-45d8-ab14-a04bb6cf123b

The 44-second demo (in Chinese) uses screenshots from a real local run. Follow a real feature card (“Add execution motion feedback for agents”) from **To Do** to **Done**—covering automatic progress updates, in-card decision making, comment revisions with versioned outputs, and board triage with the `⌘K` Workspace Assistant.

## Quick start

Slate requires **Node.js** `>=24.4` (**Node.js 26 LTS** recommended). To run tasks, install and sign in to at least one of the three CLIs above. Install and launch Slate with npm:

```sh
npm i -g @az-zephyr/slate
slate
```

Slate opens the local board at `http://127.0.0.1:3100` in your browser. To explore the interface without starting agents, run `slate --no-agents`.

### Your first task card

Name a new card “Draft a release summary” and attach a document or `CHANGELOG.md`. Paste this prompt into the description, create the card, then click **Start**.

> Pick the three changes most useful to new users. Write a release summary in English and Chinese, and put both versions in one Markdown file.

## Working on a card

### See where each task stands

| Column | What’s on the card | What you can do |
| --- | --- | --- |
| To Do | Goal, reference files, and checklist | Click **Start** or drag the card to **In Progress** to start the default agent. |
| In Progress | Active agents, checklist progress, and questions | Answer a question, add instructions, or move the card back to **To Do** to stop the run. |
| In Review | Documents, images, files, or Git branches | Preview the **Outputs** and request changes. Only you can mark the card **Done**. |
| Done | Deliverables, discussion, and revision history | Revisit the decisions and results. |

![Six real development cards on the board: one running, one waiting for a decision, one in review, and one completed.](docs/assets/board-overview.png)

Agents can update Markdown documents and Mermaid diagrams, check off steps, and create subcards. Expand the run history to see individual steps, or open the read-only revision history to see how the card changed.

### Decide, hand off, and review in one place

When an agent needs a decision, the question appears at the top of the card. The status bar shows how many decisions are pending across the board. Pick an option, add any instructions, and confirm to resume the agent that asked.

![The agent proposes two execution motion designs. The user selects the warm paper shimmer option and adds a compact-height constraint.](docs/assets/card-collaboration.png)

You can set a default agent for a project or an individual card. To **hand off work**, type `@` in a comment or click **Assign Agent** and choose one or more agents. The decisions and files stay on the card.

To **request a revision**, reply to the relevant comment with feedback, a screenshot, or a file. When the agent uploads a revised version, the initial draft stays in **Outputs** so you can compare them before signing off.

![Outputs keep both the initial draft and v2 deliverables side by side, with the revision comment and agent response below.](docs/assets/card-outputs.png)

### Review the board with the Workspace Assistant

Press `⌘K` or `Ctrl+K` and ask “Which tasks need my input? What should I tackle first?” The assistant links to the relevant cards and proposes cards to create, update, or archive. It applies only the changes you select and confirm.

![The Workspace Assistant cites two cards and proposes two actions—creating a regression card and raising a card's priority—ready for selective confirmation.](docs/assets/project-assistant.png)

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

Run these commands from the repository root with Node.js `>=24.4` (26 LTS recommended) and pnpm 9.x.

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

Thanks to the [LINUX DO](https://linux.do/) community for its open-source spirit and for providing a welcoming space for developers to share and discuss projects.
