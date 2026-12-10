---
name: ccaccounts
description: Manage several Claude Code accounts on this machine with the ccaccounts CLI - add an account (claude-work, claude-client...), put accounts in groups that share settings/skills/CLAUDE.md, isolate an account, share or unshare items, move accounts between groups, check or repair the setup. Use when the user asks to add, list, remove, group, isolate or share between Claude Code accounts, or mentions ccaccounts or a claude-NAME account command.
---

# ccaccounts

`ccaccounts` gives each extra Claude Code account its own config folder (`~/.claude-NAME`) and command (`claude-NAME`), so several accounts stay signed in at once. The plain `claude` command is the main account (`~/.claude`), unless the user picks another default with `ccaccounts default NAME`.

**Groups** decide what an account shares:
- `main`: shares with `~/.claude` (the main account).
- a named group (e.g. `personal`, `clients`): shares only with the other accounts in it, through `~/.claude-shared/GROUP`.
- `none`: fully isolated, shares nothing.

**Items** an account can share with its group: `settings`, `claudemd`, `skills`, `agents`, `commands`, `hooks`, `rules`, `output-styles`, `plugins`, `keybindings`, `mcp` (a one-time copy). These items are kept separate by default: `memory`, `history`, `sessions`. Run `ccaccounts items` for the descriptions.

## Running it

You run without a terminal, so the interactive wizard cannot ask its questions. **Always pass explicit flags** and never run `ccaccounts setup` yourself.

1. If `command -v ccaccounts` finds nothing, tell the user to install it: `brew install cafercangundogdu/tap/ccaccounts`, or `git clone https://github.com/cafercangundogdu/ccaccounts ~/tools/ccaccounts && ~/tools/ccaccounts/install.sh`.
2. Run `ccaccounts list` and `ccaccounts groups` first to see the current state.
3. Settle the account name, the group, and the items to share before you run anything. When the user's request does not say which group, ask. Suggest the recommended items (everything except memory, history and sessions) unless the user wants something else.

| Task | Command |
|---|---|
| Add to main | `ccaccounts add NAME --group main --share settings,claudemd,skills,...` (or `--yes` for group main with the recommended items) |
| Add to a new group, seeded with the main setup | `ccaccounts add NAME --group GROUP --seed --share ...` |
| Add to a new, empty group | `ccaccounts add NAME --group GROUP --no-seed --share ...` |
| Add an isolated account | `ccaccounts add NAME --group none` |
| Move to another group | `ccaccounts group NAME GROUP --seed` (or `--no-seed`, or `none`) |
| Share / stop sharing an item | `ccaccounts share NAME ITEM...` / `ccaccounts unshare NAME ITEM...` |
| Copy MCP servers again | `ccaccounts sync-mcp NAME [--from main\|ACCOUNT]` |
| Make plain `claude` open an account / show it / back to main | `ccaccounts default NAME` / `ccaccounts default` / `ccaccounts default main` |
| Plan usage of every account (or of some) | `ccaccounts usage` / `ccaccounts usage NAME...` |
| Check / repair | `ccaccounts doctor` / `ccaccounts doctor --fix` |
| Remove the command, keep the data | `ccaccounts remove NAME` |
| Update ccaccounts | `ccaccounts update` (then show what changed: the CHANGELOG link it prints) |
| Check the version | `ccaccounts version` |

Names use lowercase letters, digits and `-`.

## Things only the user can do

- **Sign in.** After adding an account, tell the user to run `claude-NAME` in a terminal and type `/login` (once). You cannot sign in for them.
- **Delete an account's data.** `ccaccounts remove NAME --delete-data` asks the user to type the name, and without a terminal it always refuses. Tell the user to run it themselves (in Claude Code: `! ccaccounts remove NAME --delete-data`). Suggest `/logout` in that account first so its Keychain entry is cleared.

## Things to tell the user

- Shared items are symlinks. A change made in one account shows up in every account of the group. For example, sharing `settings` also shares the permission mode, bypass mode included.
- Sharing `memory` mixes project memory and transcripts across the group, so work data can reach a personal account. Mention this before you share it.
- `doctor` reports a `PROBLEM` when a shared file was replaced by a real file. Offer the two fixes it prints: `unshare` keeps the account's version, and `share` backs up the account's version and relinks.
- IDE extensions and the Claude Desktop Code tab ignore these commands and use the main account.
- After the first `ccaccounts default NAME`, the user opens a new terminal once (the `claude` function goes into their shell startup file); later switches work at once. `command claude` opens the main account.

After any change, run `ccaccounts list` and show the result.
