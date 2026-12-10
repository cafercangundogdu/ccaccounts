# Changelog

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
