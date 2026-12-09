#!/usr/bin/env bash
# Installs the ccaccounts command into ~/.local/bin, adds the ccaccounts skill to
# ~/.claude/skills (so Claude Code can run the commands for you) and starts the setup wizard.
#   ./install.sh               install, add the skill, run the wizard
#   ./install.sh --no-setup    skip the wizard
#   ./install.sh --no-skill    do not add the skill
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
BIN_DIR="${CCACCOUNTS_BIN:-$HOME/.local/bin}"
setup=1; skill=1
for a in "$@"; do
  case "$a" in --no-setup) setup=0 ;; --no-skill) skill=0 ;; *) echo "unknown option: $a" >&2; exit 2 ;; esac
done

chmod +x "$HERE/ccaccounts"
mkdir -p "$BIN_DIR"
ln -sf "$HERE/ccaccounts" "$BIN_DIR/ccaccounts"
echo "✓ command: $BIN_DIR/ccaccounts"

[ "$skill" = 0 ] || "$HERE/ccaccounts" install-skill

case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *)
    rc="$HOME/.zshrc"; [ "${SHELL##*/}" = bash ] && rc="$HOME/.bashrc"
    line="export PATH=\"$BIN_DIR:\$PATH\""
    if ! grep -qsF "$line" "$rc"; then
      printf '\n# ccaccounts\n%s\n' "$line" >> "$rc"
      echo "✓ added $BIN_DIR to PATH in $rc (open a new terminal)"
    fi
    export PATH="$BIN_DIR:$PATH" ;;
esac

[ "$setup" = 0 ] || exec "$HERE/ccaccounts" setup
