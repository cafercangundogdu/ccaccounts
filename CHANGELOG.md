# Changelog

## Unreleased

- `ccaccounts ui`: everything on one screen in the terminal. Agents here and on every node with their conversations, nodes, accounts and what they share, plan usage, and the health check. The line at the bottom starts an agent, answers one, or runs any command after `/`. Needs `python3`; the other commands do not.
- `ccaccounts node continue` also reaches an agent that is working: it reads the message at its next step and loses no work (needs `python3` on that computer). With the `nodes` plugin, SendMessage reaches every background agent on a node, by its ID.
- Waiting for agents on a node outlasts a lost connection: `node wait` keeps trying for about an hour, and the `nodes` plugin no longer reports agents as ended while they work (it happened after about two minutes with several at once).
- `ccaccounts ui` shows the subagents at work inside a session under it, with their conversations (`node agents --subagents` for scripts).
- `node agents` also shows a running session that Claude Code leaves out of its own list because the file it keeps about it is damaged.
- `node run` in a git repository inside a trusted folder no longer stops at "Workspace not trusted": the trust of the folder above goes on to the repository (needs `jq` on that computer). Folders outside trusted ones still ask.
- `nodes` plugin: a `nodes:NAME` subagent whose agent cannot start on the node fails at once with the reason, instead of ending after a second as if it had run.
- A node where Claude Code does not start says so, instead of showing no agents.
- The answer taken from an agent on a node is its whole report, also when a late notification made it say something after it.
- `ccaccounts list --json` and `ccaccounts node check NAME`, for scripts.
- `ccaccounts node`: use other computers over SSH as nodes that run Claude Code agents. `node add`, `list`, `remove`; `node agents` shows the agents on this computer and on every node in one table; `node run` starts a background agent that survives a lost connection, `node ask` waits for the answer; `node logs`, `wait`, `continue`, `attach`, `stop` and `open` work with them. `node send` copies a conversation to a node, to go on with it there. The name `local` is this computer.
- New `nodes` plugin: a live `/nodes` pane (or ctrl+x n) in Claude Code (what every agent is doing, start one, open one in place), a status line count, every node as a subagent type (`nodes:NAME`, answered by the agent there, with no model running on this computer for it), and the nodes' agents when Claude lists agents.
- Fix: accounts that share `plugins` kept separate marketplace lists, because Claude Code replaces the linked file when it writes it. Each start now merges the account's changes into the group's list and links it again (needs `jq`).
- Fix: `ccaccounts help` ran `claude` by accident and dropped the word from the help text.

## 0.3.0

- `ccaccounts default [NAME|main] [--off]`: choose which account plain `claude` opens. A small `claude` shell function in `~/.zshrc` (or `~/.bashrc`) reads the choice each time, so switching works at once in every terminal. Scripts, IDEs and the Claude Desktop app keep using the main account; `command claude` always opens it.
- `list` and `doctor` show the default; `doctor --fix` repairs a missing function or a default that points at a removed account; `remove` and `uninstall` clean up after it.

## 0.2.0

- `ccaccounts usage [NAME...]`: plan usage of every account (what `/usage` shows), one live `claude -p /usage` per account, run side by side.

## 0.1.0

First public release.

- One command per account (`claude-NAME`), each with its own `CLAUDE_CONFIG_DIR` (`~/.claude-NAME`) and sign-in, so accounts run side by side.
- Groups: `main` shares with `~/.claude`, a named group shares only among its members (`~/.claude-shared/GROUP`, optionally seeded from the main setup), `none` is isolated. Each account picks which items it shares.
- Account-bound `synced/` skills and plugins are never shared.
- Commands: `setup`, `add`, `list`, `groups`, `group`, `share`, `unshare`, `sync-mcp`, `doctor`, `remove`, `items`, `update`, `install-skill`, `uninstall-skill`, `uninstall`.
- `ccaccounts update` updates a git checkout (`git pull`) or a Homebrew install (`brew upgrade`) and refreshes the account commands and the skill link.
- Skill that lets Claude Code manage accounts, installed with `ccaccounts install-skill` or as the `multi-account` plugin.
- Homebrew formula in `cafercangundogdu/homebrew-tap`.
