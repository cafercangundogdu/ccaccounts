#!/usr/bin/env bash
# Runs ccaccounts against a throwaway HOME with a stand-in `claude`. Never touches your real setup.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
export HOME="$T/home" CCACCOUNTS_BIN="$T/home/.local/bin"; unset CLAUDE_CONFIG_DIR CCACCOUNTS_GROUPS CCACCOUNTS_MAIN || true
mkdir -p "$HOME/.claude/skills/synced/acct-uuid/docx" "$HOME/.claude/skills/my-skill" "$HOME/.claude/plugins/synced" "$T/fakebin"
printf '{"permissions":{"defaultMode":"bypassPermissions"}}\n' > "$HOME/.claude/settings.json"
printf '{"oauthAccount":{"emailAddress":"me@personal.test"},"mcpServers":{"fs":{"command":"x"}}}\n' > "$HOME/.claude.json"
printf '#!/bin/sh\n[ "$1" = --version ] && { echo "2.1.337 (Claude Code)"; exit 0; }\n[ "$1 $2" = "-p /usage" ] && { echo intro; echo "Current week (all models): 7%% used CFG=${CLAUDE_CONFIG_DIR:-unset}"; exit 0; }\necho "CFG=$CLAUDE_CONFIG_DIR"\n' > "$T/fakebin/claude"
chmod +x "$T/fakebin/claude"
ln -s "$ROOT/ccaccounts" "$T/fakebin/ccaccounts"     # the claude-NAME commands find ccaccounts on PATH
export PATH="$T/fakebin:$CCACCOUNTS_BIN:$PATH"
CA="$ROOT/ccaccounts"
pass=0; fail() { echo "FAIL: $*"; exit 1; }; ok() { pass=$((pass+1)); }
run() { "$CA" "$@" </dev/null >/dev/null 2>&1; }

# --- the screen (ui.py), with a made-up ccaccounts behind it
python3 "$ROOT/tests/ui_test.py" > "$T/ui.out" 2>&1 && ok || { cat "$T/ui.out"; fail "ui_test.py"; }

# --- group main (shares with ~/.claude)
run add work --yes
A="$HOME/.claude-work"
[ "$(readlink "$A/settings.json")" = "$HOME/.claude/settings.json" ] && ok || fail "settings linked to main"
[ -L "$A/skills/my-skill" ] && ok || fail "own skill linked"
[ ! -e "$A/skills/synced" ] && ok || fail "synced skills must not be shared"
[ ! -e "$A/plugins/synced" ] && ok || fail "synced plugins must not be shared"
[ ! -e "$A/projects" ] && ok || fail "memory not shared by default"
[ "$(jq -r '.mcpServers.fs.command' "$A/.claude.json")" = x ] && ok || fail "mcp copied"
[ "$(jq -r '.oauthAccount // "none"' "$A/.claude.json")" = none ] && ok || fail "login must not be copied"
[ "$("$CCACCOUNTS_BIN/claude-work")" = "CFG=$A" ] && ok || fail "wrapper sets CLAUDE_CONFIG_DIR"

mkdir "$HOME/.claude/skills/new-skill"; "$CCACCOUNTS_BIN/claude-work" >/dev/null
[ -L "$A/skills/new-skill" ] && ok || fail "new skill linked at start"
rmdir "$HOME/.claude/skills/new-skill"; run relink work --quiet
[ ! -L "$A/skills/new-skill" ] && ok || fail "stale link removed"

run unshare work settings
[ -f "$A/settings.json" ] && [ ! -L "$A/settings.json" ] && grep -q bypass "$A/settings.json" && ok || fail "unshare copies"
run share work settings
[ -L "$A/settings.json" ] && ls "$A"/settings.json.backup-* >/dev/null && ok || fail "share backs up own copy"

# --- Claude Code replaces linked plugin registries with files of its own: changes go back to the group
K=plugins/known_marketplaces.json; M="$HOME/.claude"
echo '{"a":{"p":"1"},"b":{"p":"1"}}' > "$M/$K"; run relink work --quiet
[ -L "$A/$K" ] && ok || fail "marketplace list linked"
rm "$A/$K"; printf '{"b":{"p":"2"},"c":{"p":"%s"}}' "$A/plugins/marketplaces/c" > "$A/$K"      # removed a, changed b, added c
echo '{"a":{"p":"1"},"b":{"p":"1"},"d":{"p":"1"}}' > "$M/$K"                                    # main added d meanwhile
run relink work --quiet
[ -L "$A/$K" ] && ok || fail "marketplace list linked again"
[ "$(jq -cS . "$M/$K")" = "{\"b\":{\"p\":\"2\"},\"c\":{\"p\":\"$M/plugins/marketplaces/c\"},\"d\":{\"p\":\"1\"}}" ] && ok || fail "marketplace changes merged: $(cat "$M/$K")"
rm "$A/$K"; echo 'not json' > "$A/$K"; run relink work --quiet || true
[ ! -L "$A/$K" ] && [ "$(jq 'length' "$M/$K")" = 3 ] && ok || fail "a broken list is left alone"
rm "$A/$K" "$M/$K"; run relink work --quiet

# --- named groups
run add p1 --group personal --seed --share settings,skills,claudemd
run add p2 --group personal --share settings,skills
G="$HOME/.claude-shared/personal"
[ -f "$G/settings.json" ] && [ ! -L "$G/settings.json" ] && ok || fail "seeded group has its own settings copy"
[ -d "$G/skills/my-skill" ] && [ ! -e "$G/skills/synced" ] && ok || fail "seed copies skills but not synced"
[ "$(readlink "$HOME/.claude-p1/settings.json")" = "$G/settings.json" ] && [ "$(readlink "$HOME/.claude-p2/settings.json")" = "$G/settings.json" ] && ok || fail "group members share"
echo '{"x":1}' > "$G/settings.json"; grep -q bypass "$HOME/.claude/settings.json" && ok || fail "group does not touch main"
mkdir "$G/skills/group-skill"; run relink p2 --quiet
[ -L "$HOME/.claude-p2/skills/group-skill" ] && [ ! -e "$A/skills/group-skill" ] && ok || fail "group skill only in group"

run add c1 --group clients --no-seed --share settings
[ -d "$HOME/.claude-shared/clients" ] && [ ! -e "$HOME/.claude-shared/clients/settings.json" ] && ok || fail "unseeded group starts empty"

run add iso --group none
iso_files=("$HOME/.claude-iso"/* "$HOME/.claude-iso"/.[!.]*); iso_n=0
for f in "${iso_files[@]}"; do [ -e "$f" ] && [ "${f##*/}" != .ccaccounts.conf ] && iso_n=$((iso_n+1)); done
[ "$iso_n" = 0 ] && ok || fail "isolated account has nothing linked"
if run share iso settings; then fail "share on isolated account must fail"; else ok; fi

# --- moving between groups
run group p2 clients
[ "$(readlink "$HOME/.claude-p2/settings.json")" = "$HOME/.claude-shared/clients/settings.json" ] && ok || fail "move relinks to new group"
[ "$(jq -r .x "$HOME/.claude-shared/clients/settings.json")" = 1 ] && ok || fail "empty group adopts the moved account's copy"
run group p2 none
[ -f "$HOME/.claude-p2/settings.json" ] && [ ! -L "$HOME/.claude-p2/settings.json" ] && ok || fail "isolating keeps a copy"

"$CA" list </dev/null > "$T/out"; grep -q '^p1 .*personal' "$T/out" && ok || fail "list shows group"
"$CA" groups </dev/null > "$T/out"; grep -q 'personal.*claude-p1' "$T/out" && ok || fail "groups shows members"
run doctor && ok || fail "doctor clean"
rm "$A/settings.json"; echo '{}' > "$A/settings.json"
if run doctor; then fail "doctor should see replaced symlink"; else ok; fi

# --- removing
run remove c1
[ ! -e "$CCACCOUNTS_BIN/claude-c1" ] && [ -d "$HOME/.claude-c1" ] && ok || fail "remove keeps data"
run remove c1 --delete-data || true            # no terminal: the typed confirmation is refused
[ -d "$HOME/.claude-c1" ] && ok || fail "delete without a terminal must be refused"
[ -f "$HOME/.claude/settings.json" ] && [ -d "$HOME/.claude/skills/my-skill" ] && [ -d "$G" ] && ok || fail "main and groups untouched"

# --- skill, versions, update, uninstall
run install-skill
[ "$(readlink "$HOME/.claude/skills/ccaccounts")" = "$ROOT/plugin/skills/ccaccounts" ] && ok || fail "install-skill links the repo skill"
run relink work --quiet || true; [ -L "$A/skills/ccaccounts" ] && ok || fail "main-group accounts get the skill"
[ "$("$CA" version)" = "ccaccounts $(jq -r .version "$ROOT/plugin/.claude-plugin/plugin.json")" ] && ok || fail "script and plugin.json versions match"
grep -q "^## $("$CA" version | cut -d' ' -f2)" "$ROOT/CHANGELOG.md" && ok || fail "CHANGELOG has a section for this version"
grep -q 'command -v ccaccounts' "$CCACCOUNTS_BIN/claude-work" && ok || fail "wrapper finds ccaccounts on PATH"
printf '#!/bin/sh\n# ccaccounts wrapper (account: work)\nexec claude "$@"\n' > "$CCACCOUNTS_BIN/claude-work"
"$CA" doctor </dev/null > "$T/out" 2>&1 || true; grep -q 'older format' "$T/out" && ok || fail "doctor sees an old wrapper"
run post-update 0.0.1
grep -q 'command -v ccaccounts' "$CCACCOUNTS_BIN/claude-work" && ok || fail "post-update rewrites wrappers"

# update from a git checkout: a clone of a throwaway origin
git -c init.defaultBranch=main init -q "$T/origin"; cp -R "$ROOT/ccaccounts" "$ROOT/plugin" "$ROOT/CHANGELOG.md" "$T/origin/"
GITC=(git -C "$T/origin" -c user.name=t -c user.email=t@t.test); "${GITC[@]}" add -A; "${GITC[@]}" commit -qm v1
git clone -q "$T/origin" "$T/checkout"
"$T/checkout/ccaccounts" update </dev/null > "$T/out" 2>&1; grep -q 'Already up to date' "$T/out" && ok || fail "update with nothing new"
sed -i.bak 's/^VERSION=".*"/VERSION="9.9.9"/' "$T/origin/ccaccounts"; "${GITC[@]}" commit -qam v2
"$T/checkout/ccaccounts" update </dev/null > "$T/out" 2>&1; grep -q -- '-> 9.9.9' "$T/out" && ok || fail "update pulls the new version"
[ "$("$T/checkout/ccaccounts" version)" = "ccaccounts 9.9.9" ] && ok || fail "checkout is on the new version"

# --- usage: one /usage run per account, main without CLAUDE_CONFIG_DIR
"$CA" usage </dev/null > "$T/out" 2>&1
grep -q '^  Current week (all models): 7% used CFG=unset$' "$T/out" && ok || fail "usage runs main without a config dir"
grep -q "Current week (all models): 7% used CFG=$HOME/.claude-work\$" "$T/out" && ok || fail "usage runs each account with its folder"
"$CA" usage work </dev/null > "$T/out" 2>&1
grep -q 'CFG=unset' "$T/out" && fail "usage NAME shows only that account" || ok
if run usage nosuch; then fail "usage of an unknown account"; else ok; fi

# --- default account: the claude function in the shell startup file
export CCACCOUNTS_RC="$HOME/.zshrc"
[ "$("$CA" default)" = main ] && ok || fail "default is main at first"
run default work
[ "$("$CA" default)" = work ] && ok || fail "default work is saved"
run default work
[ "$(grep -c '^# >>> ccaccounts default account >>>$' "$HOME/.zshrc")" = 1 ] && ok || fail "the claude function is added once"
typed() { bash -c 'source "$HOME/.zshrc"; claude' 2>&1; }   # what typing claude in a new terminal runs
[ "$(typed)" = "CFG=$HOME/.claude-work" ] && ok || fail "typing claude opens the default account"
[ "$(CLAUDE_CONFIG_DIR=/x bash -c 'source "$HOME/.zshrc"; claude' 2>&1)" = "CFG=/x" ] && ok || fail "a set CLAUDE_CONFIG_DIR wins over the default"
[ "$(bash -c 'source "$HOME/.zshrc"; command claude' 2>&1)" = "CFG=" ] && ok || fail "command claude still opens main"
"$CA" list </dev/null > "$T/out" 2>&1; grep -q "Typing claude opens 'work'" "$T/out" && ok || fail "list names the default"
"$CA" doctor </dev/null > "$T/out" 2>&1 || true; grep -q "typing claude opens 'work'" "$T/out" && ok || fail "doctor reports the default"
if run default nosuch; then fail "default of an unknown account"; else ok; fi
run default main
[ "$(typed)" = "CFG=" ] && ok || fail "default main opens the main account again"
grep -qF '# >>> ccaccounts default account >>>' "$HOME/.zshrc" && ok || fail "default main keeps the function"
run add tmpacct --group none
run default tmpacct
run remove tmpacct
[ "$("$CA" default)" = main ] && ok || fail "removing the default account resets it to main"
run default work
run default main --off
! grep -qF 'ccaccounts default account' "$HOME/.zshrc" && ok || fail "--off removes the function"
run default work
# --- nodes (a stand-in ssh that runs the command in another HOME)
NH="$T/nodehome"; mkdir -p "$NH/work dir" "$NH/.claude/projects/p" "$NH/.local/bin"
cat > "$T/fakebin/ssh" <<'S'
#!/bin/sh
for c in "$@"; do host="$prev"; prev="$c"; done
[ "$host" = me@down ] && { echo "ssh: no route" >&2; exit 255; }
[ -s "$NODE_HOME/away" ] && { sed -i.bak 1d "$NODE_HOME/away"; echo "ssh: lost" >&2; exit 255; }
cd "$NODE_HOME" && HOME="$NODE_HOME" exec sh -c "$c"
S
cat > "$NH/.local/bin/claude" <<'S'
#!/bin/sh
[ ! -e "$HOME/broken" ] || { echo "Error: no binary" >&2; exit 126; }
case "$1 $2" in
  "--version "*) echo "2.1.347 (Claude Code)" ;;
  "auth status") echo '{ "loggedIn": true }' ;;
  "agents --json") echo '[{"id":"abc12345","sessionId":"abc12345-x","kind":"background","state":"working","name":"job","cwd":"/w","startedAt":1}]' | sed "s/working/$(cat "$HOME/state" 2>/dev/null || echo working)/" ;;
  "--bg "*) printf 'DIR=%s\n' "$(pwd)" > "$HOME/ran"; for a in "$@"; do printf '[%s]\n' "$a" >> "$HOME/ran"; done; echo "backgrounded · abc12345 · job" ;;
  "-p "*) for a in "$@"; do last="$a"; done; echo "ANSWER $last" ;;
  "stop "*) echo "stopped $2"; echo "$2" >> "$HOME/stopped" ;;
  "attach "*) [ ! -e "$HOME/menu" ] || { stty -echo; cat > "$HOME/typed"; exit; }
    IFS= read -r l; printf '%s\n' "$l" | tr -d '\033' | sed 's/\[20[01]~//g' | jq -Rc '{type: "queue-operation", operation: "enqueue", content: .}' >> "$HOME/.claude/projects/p/$2-x.jsonl"; cat > /dev/null ;;
esac
S
chmod +x "$T/fakebin/ssh" "$NH/.local/bin/claude"; export NODE_HOME="$NH"
printf '%s\n' '{"type":"user","message":{"content":"hello"}}' '{"type":"assistant","message":{"content":[{"type":"text","text":"all done"}]}}' > "$NH/.claude/projects/p/abc12345-x.jsonl"
run node add office me@box --dir "$HOME/work dir"
grep -qxF 'office|me@box|main|~/work dir' "$HOME/.config/ccaccounts/nodes" && ok || fail "node add saves the node; this home becomes the node's home"
if run node add down me@down; then fail "unreachable node added"; else ok; fi
if run node add evil -oProxyCommand=x; then fail "ssh option accepted as a host"; else ok; fi
if run node add other me@box --account nosuch; then fail "node with an unknown account"; else ok; fi
"$CA" node agents office > "$T/out" 2>&1; grep -q '^office *abc12345 *working' "$T/out" && ok || fail "node agents lists the node's agents"
[ "$("$CA" list --json | jq -c '[.default, (.accounts[] | select(.name == "main") | .email), .nodes[0].name, .nodes[0].folder, (.items | length > 10)]')" = '["work","me@personal.test","office","~/work dir",true]' ] && ok || fail "list --json"
"$CA" node check office | grep -q 'Claude Code 2.1.347' && ok || fail "node check"
touch "$NH/broken"; "$CA" node agents office > "$T/out" 2>&1; grep -q 'office: Claude Code does not start.*no binary' "$T/out" && ok || fail "node agents says that Claude Code is broken there"
"$CA" node check office > "$T/out" 2>&1 || true; grep -q "does not start" "$T/out" && ok || fail "node check says that Claude Code is broken there"; rm "$NH/broken"
# A running session whose own file is damaged (one } too many), with one subagent at work, one that ended, one stopped, one on a node.
mkdir -p "$NH/.claude/sessions" "$NH/.claude/projects/p/lost-1/subagents"
bash -c 'exec -a claude sleep 60' & lost=$!
printf '{"pid":%s,"sessionId":"lost-1","cwd":"/w","kind":"interactive","name":"left out","status":"idle","startedAt":1}}' "$lost" > "$NH/.claude/sessions/$lost.json"
printf '%s\n' '{"type":"user","message":{"content":"go"}}' '{"type":"queue-operation","operation":"enqueue","timestamp":"2026-01-01T00:00:09Z","content":"<task-id>a3</task-id>"}' > "$NH/.claude/projects/p/lost-1.jsonl"
for i in "a1 tool_use general-purpose" "a2 end_turn general-purpose" "a3 tool_use general-purpose" "a4 tool_use nodes:x"; do read -r id stop type <<< "$i"; f="$NH/.claude/projects/p/lost-1/subagents/agent-$id"
  printf '{"agentType":"%s","description":"sub %s"}' "$type" "$id" > "$f.meta.json"
  printf '{"type":"assistant","isSidechain":true,"cwd":"/w","timestamp":"2026-01-01T00:00:05Z","message":{"model":"m","stop_reason":"%s","content":[{"type":"tool_use","name":"Bash","input":{"command":"ls"}}]}}\n' "$stop" > "$f.jsonl"; done
[ "$("$CA" node agents office --subagents | jq -c '[.[] | select(.sessionId != "abc12345-x") | [.name, .parent, .state // .status, .info.tool]] | sort')" = '[["left out",null,"busy",null],["sub a1","lost-1","working","Bash ls"]]' ] && ok || { "$CA" node agents office --subagents; fail "a session Claude Code leaves out, and its working subagent"; }
"$CA" node logs office agent-a1 --json | grep -q '"name":"Bash"' && ok || fail "node logs of a subagent"
kill "$lost"; wait "$lost" 2>/dev/null || true
"$CA" node agents office --subagents | grep -q 'left out' && fail "a session that ended is listed" || ok
echo "done" > "$NH/state"; printf '1\n2\n3\n4\n5\n' > "$NH/away"
CCACCOUNTS_WAIT_PAUSE=0 "$CA" node wait office abc12345 > "$T/out" 2>&1; grep -q 'state: done' "$T/out" && grep -q 'all done' "$T/out" && ok || { cat "$T/out"; fail "node wait outlasts a lost connection"; }
printf '1\n2\n3\n4\n5\n' > "$NH/away"
if CCACCOUNTS_WAIT_PAUSE=0 CCACCOUNTS_WAIT_TRIES=2 "$CA" node wait office abc12345 > "$T/out" 2>&1; then fail "node wait without an end"; else grep -q 'may still be running' "$T/out" && ok || fail "node wait says that the agent may still run"; fi
rm -f "$NH/state" "$NH/away"
if run ui; then fail "ui without a terminal"; else ok; fi
python3 - "$CA" > "$T/out" 2>&1 <<'P' && ok || { cat "$T/out"; fail "ui opens in a terminal, shows the agents and quits"; }
import os, pty, select, sys, time
pid, fd = pty.fork()
if pid == 0:
    os.environ.update(TERM="xterm", COLUMNS="100", LINES="30")
    os.execv(sys.argv[1], [sys.argv[1], "ui"])
seen, end, asked = b"", time.time() + 30, False
while time.time() < end:
    if select.select([fd], [], [], 0.2)[0]:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        seen += data
    if not asked and b"job" in seen and b"office" in seen:
        asked = True
        os.write(fd, b"\x03")
code = os.waitpid(pid, 0)[1]
sys.exit(0 if asked and code == 0 and seen.rstrip().endswith(b"\x1b[?1049l") else f"asked={asked} code={code} {seen[-600:]!r}")
P
PROMPT="it's \"q\" \$HOME; touch pwned ğ"
# A repository inside a trusted folder is trusted with it; one outside is left alone.
mkdir -p "$NH/trusted/repo/deep" "$NH/other/repo"; git -C "$NH/trusted/repo" init -q; git -C "$NH/other/repo" init -q
TR="$(cd "$NH/trusted" && pwd -P)"; OT="$(cd "$NH/other" && pwd -P)"
jq -n --arg t "$TR" '{keep: 1, projects: {($t): {hasTrustDialogAccepted: true, x: 2}}}' > "$NH/.claude.json"; chmod 600 "$NH/.claude.json"
"$CA" node run office --dir "$TR/repo/deep" x > /dev/null 2>&1; "$CA" node run office --dir "$OT/repo" x > /dev/null 2>&1
[ "$(jq -c --arg t "$TR" --arg o "$OT" '[.keep, .projects[$t].x, .projects[$t + "/repo"].hasTrustDialogAccepted, (.projects | has($o + "/repo")), (.projects | length)]' "$NH/.claude.json")" = '[1,2,true,false,2]' ] && ok || { cat "$NH/.claude.json"; fail "trust goes on to a repository inside a trusted folder only"; }
"$CA" node run office --name job --effort low "$PROMPT" > "$T/out" 2>&1; grep -q 'agent abc12345' "$T/out" && ok || fail "node run reports the agent"
grep -qF "[$PROMPT]" "$NH/ran" && grep -qF -- "[--effort]" "$NH/ran" && grep -q 'DIR=.*/work dir$' "$NH/ran" && [ ! -e "$NH/work dir/pwned" ] && ok || fail "the prompt reaches the node unchanged"
[ "$("$CA" node ask office "$PROMPT")" = "ANSWER $PROMPT" ] && ok || fail "node ask prints the answer"
[ "$("$CA" node logs office abc12345)" = "> hello"$'\n'"all done" ] && ok || fail "node logs shows the conversation"
[ "$("$CA" node logs office abc12345 --json | jq -r '.who + ":" + .text' | paste -sd, -)" = "user:hello,assistant:all done" ] && ok || fail "node logs --json prints one entry a line"
[ "$("$CA" node logs office abc12345 --answer)" = "all done" ] && ok || fail "node logs --answer prints the last answer"
printf '%s\n' "{\"cwd\":\"$NH/work dir\"}" >> "$NH/.claude/projects/p/abc12345-x.jsonl"
# It is working: the message goes into its screen, and nothing is stopped.
"$CA" node continue office abc12345 "$PROMPT" > "$T/out" 2>&1; grep -q 'abc12345 is working' "$T/out" && [ ! -e "$NH/stopped" ] && tail -1 "$NH/.claude/projects/p/abc12345-x.jsonl" | jq -e --arg p "$PROMPT" '.content == $p' >/dev/null && ok || { cat "$T/out"; fail "a message to a working agent does not stop it"; }
touch "$NH/menu"; if "$CA" node continue office abc12345 "hello there" > "$T/out" 2>&1; then fail "a message that was not taken"; else grep -q 'Nothing was sent' "$T/out" && [ ! -e "$NH/stopped" ] && [ ! -s "$NH/typed" ] && ok || fail "a question on the screen is not answered by a message"; fi; rm "$NH/menu"
sed 's/"working"/"idle"/' "$NH/.local/bin/claude" > "$T/c"; cp "$NH/.local/bin/claude" "$T/working"; cat "$T/c" > "$NH/.local/bin/claude"
"$CA" node continue office abc12345 "$PROMPT" > "$T/out" 2>&1; grep -q 'agent abc12345' "$T/out" && grep -qF "[$PROMPT]" "$NH/ran" && grep -qF '[abc12345-x]' "$NH/ran" && grep -q 'DIR=.*/work dir$' "$NH/ran" && ok || fail "node continue goes on in the same session and folder"
cat "$T/working" > "$NH/.local/bin/claude"
F="$NH/.claude/projects/p/eeee1111-x.jsonl"; printf '%s\n' '{"type":"user","message":{"content":"old"}}' '{"type":"assistant","message":{"content":[{"type":"text","text":"old answer"}]}}' '{"type":"user","message":{"content":"task"}}' '{"type":"assistant","message":{"content":[{"type":"text","text":"the report"}]}}' '{"type":"queue-operation","operation":"dequeue"}' '{"type":"user","message":{"content":"a notification"}}' '{"type":"assistant","message":{"content":[{"type":"text","text":"nothing new"}]}}' > "$F"
[ "$("$CA" node logs office eeee1111 --answer)" = "the report"$'\n\n'"nothing new" ] && ok || fail "a late notification does not hide the report"; rm "$F"
sed 's/"working"/"done"/' "$NH/.local/bin/claude" > "$T/c" && cat "$T/c" > "$NH/.local/bin/claude"
[ "$("$CA" node wait office abc12345)" = "state: done"$'\n'"> hello"$'\n'"all done" ] && ok || fail "node wait"
[ "$("$CA" node stop office abc12345)" = "stopped abc12345" ] && ok || fail "node stop"
if run node stop office 'x;id'; then fail "bad agent id accepted"; else ok; fi
mkdir -p "$HOME/.claude/projects/q"; echo '{"type":"user","message":{"content":"from here"}}' > "$HOME/.claude/projects/q/feed-1.jsonl"
run node send office feed-1 --dir "$HOME/work dir"
S2="$(find "$NH/.claude/projects" -name feed-1.jsonl)"; [ -n "$S2" ] && cmp -s "$S2" "$HOME/.claude/projects/q/feed-1.jsonl" && ok || fail "node send copies the session"
if run node send office feed-1 --dir "$HOME/work dir"; then fail "node send overwrote a session"; else ok; fi
[ "$("$CA" node logs local feed-1)" = "> from here" ] && ok || fail "node commands work on this computer as local"
run node remove office
[ ! -e "$HOME/.config/ccaccounts/nodes" ] && ok || fail "node remove"

run uninstall-skill
[ ! -e "$HOME/.claude/skills/ccaccounts" ] && ok || fail "uninstall-skill removes the link"
run uninstall --all
! grep -qF 'ccaccounts default account' "$HOME/.zshrc" && [ ! -e "$HOME/.config/ccaccounts/default" ] && ok || fail "uninstall removes the claude function and the default"
[ ! -e "$CCACCOUNTS_BIN/claude-work" ] && [ -d "$A" ] && [ -f "$HOME/.claude/settings.json" ] && ok || fail "uninstall --all removes commands, keeps data"

if run add 'Bad Name' --yes; then fail "bad name accepted"; else ok; fi
if run add accounts --yes; then fail "reserved name accepted"; else ok; fi
echo "ok: $pass checks passed"
