# ccaccounts

Run several Claude Code accounts **at the same time**, each signed in on its own, and choose what they share: one setup for your personal accounts, another for client work, and isolated accounts that share nothing.

```
claude           → your main account (~/.claude), or the default you pick
claude-work      → another account (~/.claude-work), its own sign-in
claude-client-a  → ...
```

No more `/logout` → `/login`: every account has its own command, and they run side by side in different terminals.

## How it works

This is Anthropic's documented approach: give each account its own configuration folder and start Claude Code with `CLAUDE_CONFIG_DIR` pointing at it ([Authentication: multiple accounts](https://code.claude.com/docs/en/authentication)). The folder holds settings, history, `.claude.json` (MCP servers, account info) and the sign-in. On macOS the Keychain entry is keyed to the folder too (Claude Code **2.1.144+**).

On top of that, `ccaccounts`:

- writes a `claude-NAME` command for each account (in `~/.local/bin`),
- puts accounts in **groups** and asks **what each account shares** with its group; shared items are symlinks,
- **never shares account-bound content** (`skills/synced`, `plugins/synced`, synced from your claude.ai account),
- links new skills and plugins of the group each time an account starts,
- ships a **skill**, so you can ask Claude Code to manage accounts for you.

## Default account

`ccaccounts default work` makes plain `claude` open the `work` account; `ccaccounts default main` brings back your main account. With many accounts this saves typing the long names for the one you use most.

The first time, a small `claude` shell function goes into `~/.zshrc` (`~/.bashrc` for bash). It reads the chosen account from `~/.config/ccaccounts/default` each time you type `claude`, so after one new terminal, switching works at once everywhere.

- Only what you type in a terminal changes. Scripts, IDE extensions and the Claude Desktop app keep using the real `claude` binary, so they stay on the main account.
- `command claude` always opens the main account. A set `CLAUDE_CONFIG_DIR` always wins.
- `ccaccounts default` shows the current default; `ccaccounts default main --off` also removes the function.

## Groups

| Group | Shares with | Shared setup lives in |
|---|---|---|
| `main` | your main account (`claude`) | `~/.claude` |
| any name, e.g. `personal`, `clients` | only the other accounts in that group | `~/.claude-shared/GROUP` |
| `none` | nothing (isolated) | — |

For example, three personal accounts in `main`, two client accounts in `clients` and one isolated account:

```bash
ccaccounts add personal2 --group main --yes
ccaccounts add personal3 --group main --yes
ccaccounts add client-a  --group clients --no-seed --share settings,skills,claudemd
ccaccounts add client-b  --group clients --share settings,skills,claudemd
ccaccounts add sandbox   --group none
```

A new group can start empty (`--no-seed`) or with a copy of your main setup (`--seed`). Accounts never share across groups. `ccaccounts group NAME GROUP` moves an account to another group later.

## Requirements

- Claude Code **2.1.144** or later (`claude update`).
- `bash` and `jq`. jq copies MCP servers and shows which email each account is signed in with; recent macOS ships it, and Homebrew installs it for you.

## Install

Pick one of these.

**Homebrew**

```bash
brew install cafercangundogdu/tap/ccaccounts
ccaccounts install-skill     # optional: let Claude Code manage accounts for you
ccaccounts setup
```

**git**

```bash
git clone https://github.com/cafercangundogdu/ccaccounts.git ~/tools/ccaccounts
~/tools/ccaccounts/install.sh    # installs the command and the skill, then starts the wizard
```

The wizard asks for an account name, its group and what it shares. Then, once per account:

```bash
claude-work             # type /login and sign in with that account
```

### Let Claude Code do it

The `ccaccounts` skill lets you manage accounts in plain words from any Claude Code session: *"add a client-b account to the clients group, sharing only settings and skills"* or *"isolate the sandbox account"*. `install.sh` adds it, and `ccaccounts install-skill` adds it for a Homebrew install.

The skill also ships as a plugin. The plugin brings only the skill, so install the command first (above):

```text
/plugin install multi-account --marketplace cafercangundogdu/ccaccounts
```

Use either the skill link or the plugin, not both; `ccaccounts doctor` tells you when you have both.

## Update

```bash
ccaccounts update
```

It runs `git pull` or `brew upgrade` (whichever way you installed it), then refreshes your `claude-NAME` commands and the skill link. Your accounts, sign-ins and groups stay as they are. Plugin users also run `/plugin marketplace update multi-account-tools`. What changed: [CHANGELOG.md](CHANGELOG.md).

## Uninstall

```bash
ccaccounts uninstall --all   # removes the skill link, the command (git install) and every claude-NAME command
brew uninstall ccaccounts    # Homebrew install only
```

Account folders (`~/.claude-NAME`) and group folders (`~/.claude-shared`) are kept, and `~/.claude` is never touched. To delete an account's data as well, run `ccaccounts remove NAME --delete-data` before uninstalling.

## What can be shared

| Item | Recommended | What |
|---|---|---|
| `settings` | shared | `settings.json`: permissions (bypass mode included), hooks, model, theme, status line, enabled plugins |
| `claudemd` | shared | Your personal `CLAUDE.md` |
| `skills` | shared | Your own skills (`synced/` excluded) |
| `agents`, `commands`, `hooks`, `rules`, `output-styles` | shared | Subagents, slash commands, hook scripts, rules, output styles |
| `plugins` | shared | Installed plugins and marketplaces (`synced/` excluded) |
| `keybindings` | shared | Keyboard shortcuts |
| `mcp` | copied | User MCP servers are copied once (`.claude.json` also holds account data, so it cannot be linked); refresh with `sync-mcp` |
| `memory` | **separate** | `projects/`: project memory and transcripts. Shared, work data reaches the other accounts |
| `history` | **separate** | Prompt history |
| `sessions` | **separate** | Experimental: shared, sessions may see each other through `ListAgents`/`SendMessage` |

Change it later:

```bash
ccaccounts share work memory        # share (the account's own copy is backed up)
ccaccounts unshare work settings    # stop sharing (the account keeps a copy)
```

## Commands

| Command | What it does |
|---|---|
| `setup` | Interactive wizard |
| `add NAME [--group G\|main\|none] [--share a,b,…\|none] [--seed\|--no-seed] [--yes]` | Add an account (`--yes`: group main, recommended items) |
| `list` | Accounts, groups, who each is signed in as, shared items |
| `groups` | Groups and their members |
| `default [NAME\|main] [--off]` | Which account plain `claude` opens; no NAME shows it |
| `node …` | Agents on your other computers: see [Nodes](#nodes-agents-on-your-other-computers) |
| `usage [NAME…]` | Plan usage of each account (the limits `/usage` shows), read live from Claude Code |
| `group NAME GROUP\|main\|none` | Move an account to another group |
| `share / unshare NAME ITEM…` | Change what an account shares |
| `sync-mcp NAME [--from main\|ACCOUNT]` | Copy MCP servers again |
| `doctor [--fix]` | Check, and repair links and commands |
| `remove NAME [--delete-data]` | Remove the command; `--delete-data` also deletes the account folder (never `~/.claude` or group folders) |
| `update` | Update ccaccounts (`git pull` or `brew upgrade`) |
| `install-skill` / `uninstall-skill` | Add or remove the skill link in `~/.claude/skills` |
| `uninstall [--all]` | Remove ccaccounts; `--all` also removes every `claude-NAME` command |

## Nodes: agents on your other computers

A node is another computer, reached over your own SSH, that runs Claude Code agents for you:

```sh
ccaccounts node add office me@192.168.1.20 --account work --dir '~/projects'
ccaccounts node agents                     # this computer and every node, in one table
ccaccounts node run office --name tests "Run the test suite and fix what fails"
ccaccounts node ask office "Which branch is checked out?"   # waits, prints the answer
ccaccounts node logs office 1a2b3c4d       # also: wait, attach, stop
ccaccounts node continue office 1a2b3c4d "Now update the docs"   # same conversation, also while it works
ccaccounts node open office                # interactive Claude Code there
ccaccounts node send office SESSION-ID     # copy a conversation there, to go on with it
```

### One screen for everything

```sh
ccaccounts ui
```

Agents, nodes, accounts, usage and health, live in the terminal (needs `python3` and `jq`).

- Write a task and press Enter: an agent starts on the computer named above the line. Tab turns the line into a message to the selected agent.
- `/` lists every command and completes names: `/on office`, `/model opus`, `/effort high`, `/stop`, `/default work`, `/share work skills`, `/node add`, `/doctor --fix`.
- On an empty line, ↑ ↓ move, ← → change the screen and Enter opens the selected agent in this terminal. ctrl+z brings you back and the agent keeps running.
- The list shows the latest three finished agents of each computer; `/finished` shows them all. On the right, the conversation: questions, answers, and the steps between them in one line.
- The mouse works too. To select text, hold Option (Shift on Linux), or turn the mouse off with `/mouse`.

### Inside Claude Code

To see the agents inside Claude Code (a live `/nodes` pane, a status line count, and every node as a subagent type), add the plugin:

```text
/plugin install nodes --marketplace cafercangundogdu/ccaccounts
```

- The node needs: SSH with a key (no password prompt), Claude Code, and the account signed in. ccaccounts itself is only needed there for accounts other than `main`. `node agents` and `node logs` need `jq` on this computer.
- `node run` starts a Claude Code background session on the node, so it goes on when SSH disconnects. On Linux, run `loginctl enable-linger` there once so logging out never ends it. A reboot does end it.
- Agents work on the node's files, with the node's settings and permission mode, and use the plan of the account they run as.
- Claude Code asks once whether you trust a folder: `ccaccounts node open NAME --dir FOLDER`, accept, then `node run` works there and in every folder inside it. A git repository inside a trusted folder is trusted with it. `node ask` (`claude -p`) does not ask, so use it only in folders you trust.
- `node send` copies the conversation, not the files it worked on: have the same project on the node, and name its folder with `--dir`.
- Nodes are kept in `~/.config/ccaccounts/nodes`.

## Good to know

- **Shared means shared.** Sharing `settings` shares the permission mode too, bypass mode included.
- **If a tool rewrites a shared file instead of writing through the link**, that item quietly stops being shared. `ccaccounts doctor` catches it.
- **IDE extensions and the Claude Desktop Code tab** do not use these commands; they run as the main account.
- **Claude Console sign-ins without an API key** are stored outside the config folder, so they are not kept apart; claude.ai (Pro/Max/Team/Enterprise) sign-ins are.
- Run `/logout` in an account before deleting it, so its Keychain entry goes too.
- Using several accounts to get around usage limits is against Anthropic's terms. This tool is for keeping accounts you legitimately have (personal, work, clients) apart.

## Development

```bash
bash tests/test.sh            # throwaway HOME and a stand-in `claude`; your real setup is never touched
scripts/release.sh 0.4.0      # after adding "## 0.4.0" to CHANGELOG.md: bump, tag, GitHub release, Homebrew formula
```

CI runs the tests and ShellCheck on every push.

## License

[MIT](LICENSE). Not affiliated with Anthropic.
