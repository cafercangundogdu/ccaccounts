#!/usr/bin/env bash
# Publish a new version:  scripts/release.sh 0.4.0
#
# Before running: add a "## 0.4.0" section to CHANGELOG.md and commit it.
# The script then sets the version in ccaccounts and both plugin.json files, runs the tests, commits, tags
# v0.4.0, pushes, creates the GitHub release (notes from CHANGELOG.md) and points the Homebrew
# formula in the tap repository at the new tag.
set -euo pipefail

die() { printf 'release: %s\n' "$*" >&2; exit 1; }
V="${1:-}"
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "usage: scripts/release.sh MAJOR.MINOR.PATCH"
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"; cd "$ROOT"
REPO="$(git remote get-url origin | sed -E 's#^(git@github.com:|https://github.com/)##; s#\.git$##')"
OWNER="${REPO%%/*}"
TAP_REPO="${TAP_REPO:-$OWNER/homebrew-tap}"

for c in git gh jq; do command -v "$c" >/dev/null || die "$c is needed"; done
[ "$(git branch --show-current)" = main ] || die "release from the main branch"
git diff --quiet && git diff --cached --quiet || die "commit or stash your changes first"
git fetch -q origin
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || die "main is not in sync with origin/main"
! git rev-parse -q --verify "refs/tags/v$V" >/dev/null || die "tag v$V already exists"
grep -q "^## $V\$" CHANGELOG.md || die "add a '## $V' section to CHANGELOG.md and commit it first"

# 1. version everywhere
sed -i.bak -E "s/^VERSION=\"[^\"]*\"/VERSION=\"$V\"/" ccaccounts && rm -f ccaccounts.bak
for p in plugin nodes; do
  jq --arg v "$V" '.version = $v' "$p/.claude-plugin/plugin.json" > plugin.json.tmp && mv plugin.json.tmp "$p/.claude-plugin/plugin.json"
done
bash tests/test.sh

# 2. commit, tag, push, GitHub release
git add ccaccounts plugin/.claude-plugin/plugin.json nodes/.claude-plugin/plugin.json
git diff --cached --quiet || git commit -qm "Release v$V"
git tag -a "v$V" -m "v$V"
git push -q origin main "v$V"
notes="$(awk -v v="## $V" '$0 == v { on = 1; next } /^## / { on = 0 } on' CHANGELOG.md)"
gh release create "v$V" --repo "$REPO" --title "v$V" --notes "$notes"

# 3. Homebrew formula
rev="$(git rev-parse "v$V^{commit}")"
tap="$(mktemp -d)/tap"
git clone -q "git@github.com:$TAP_REPO.git" "$tap"
f="$tap/Formula/ccaccounts.rb"; [ -f "$f" ] || die "$f not found"
sed -i.bak -E "s/(tag: +)\"v[^\"]*\"/\1\"v$V\"/; s/(revision: +)\"[0-9a-f]*\"/\1\"$rev\"/" "$f" && rm -f "$f.bak"
grep -q 'ui\.py' "$f" || { sed -i.bak -E 's/^( *)pkgshare\.install "plugin\/skills"$/&\n\1pkgshare.install "ui.py"/' "$f"; rm -f "$f.bak"; }
grep -q 'pkgshare.install "ui.py"' "$f" || die "add pkgshare.install \"ui.py\" to $f"
git -C "$tap" commit -qam "ccaccounts $V"
git -C "$tap" push -q
echo "Released v$V: https://github.com/$REPO/releases/tag/v$V"
echo "Homebrew users: brew update && brew upgrade ccaccounts. Plugin users: /plugin marketplace update multi-account-tools"
