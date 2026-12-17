#!/usr/bin/env python3
"""ccaccounts ui: agents, nodes, accounts, usage and health on one screen.

It only draws and reads keys. Everything it knows or does is a ccaccounts command, run in the background, so the
screen never waits. Needs Python 3.8 or newer and nothing else.
"""
import json
import os
import queue
import re
import select
import shutil
import signal
import subprocess
import sys
import termios
import threading
import time
import tty
import unicodedata
from datetime import datetime

CLI = os.environ.get("CCACCOUNTS_SELF") or "ccaccounts"
TABS = ["Agents", "Nodes", "Accounts", "Usage", "Health"]
AGENTS, NODES, ACCOUNTS, USAGE, HEALTH = range(5)
MODELS = ["default", "haiku", "sonnet", "opus"]
EFFORTS = ["default", "low", "medium", "high", "xhigh", "max"]
# state -> sign, style, what it says, order in the list
LOOKS = {
    "waiting": ("◐", "wait", "waiting for you", 0),
    "working": ("●", "ok", "working", 1),
    "idle": ("○", "dim", "idle", 2),
    "done": ("✓", "dim", "done", 3),
    "failed": ("✗", "bad", "failed", 3),
    "stopped": ("■", "dim", "stopped", 3),
    "ok": ("✓", "ok", "ok", 0),
    "problem": ("✗", "bad", "problem", 0),
    "unknown": ("·", "dim", "", 0),
}
ALIASES = {"busy": "working", "blocked": "waiting"}
# The screen's own colours, for a dark and a light terminal: (exact, nearest of the 256 that every terminal has)
DARK = {"back": ("151c22", 234), "ink": ("d9e1e8", 253), "dim": ("8797a5", 246), "line": ("2c3842", 238), "acc": ("74b8f0", 75), "on": ("0d1216", 233),
        "pick": ("21374a", 24), "soft": ("a3b4c3", 152), "ok": ("6cc890", 78), "wait": ("e3ab55", 179), "bad": ("f08a84", 210)}
LIGHT = {"back": ("fbfcfd", 231), "ink": ("1d2730", 235), "dim": ("5d6b78", 242), "line": ("c9d2da", 252), "acc": ("0b62a8", 25), "on": ("ffffff", 231),
         "pick": ("d8e7f4", 189), "soft": ("4b5966", 240), "ok": ("1c7a46", 29), "wait": ("96590a", 94), "bad": ("b3302f", 124)}
EXACT = os.environ.get("COLORTERM", "") in ("truecolor", "24bit")
RECENT = 3  # finished agents of one computer that show without /finished
BIG = ("memory", "history", "sessions")  # shared items worth a question before they change


def clean(text):
    """Text from an agent or another computer, with nothing in it that could steer this terminal."""
    text = re.sub(r"\x1b(\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)?|.)", "", str(text or ""))
    return re.sub(r"[\x00-\x09\x0b-\x1f\x7f-\x9f‎‏‪-‮⁦-⁩]", " ", text)


def one(text):
    return " ".join(clean(text).split())


def width(text):
    if text.isascii():
        return len(text)
    return sum(0 if unicodedata.combining(c) or c in "​‍️" else 2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in text)


def cut(text, room):
    if width(text) <= room:
        return text
    out, used = [], 0
    for c in text:
        used += width(c)
        if used > room - 1:
            break
        out.append(c)
    return "".join(out) + "…" if room > 0 else ""


def wrap(text, room):
    """Lines of at most `room` cells, broken at spaces where there are any."""
    lines = []
    for line in text.split("\n"):
        while width(line) > room:
            at, used = 0, 0
            for c in line:
                if used + width(c) > room:
                    break
                used += width(c)
                at += 1
            at = max(1, at)
            space = line.rfind(" ", 1, at + 1)
            if space > room // 4:
                lines.append(line[:space])
                line = line[space + 1:]
            else:
                lines.append(line[:at])
                line = line[at:]
        lines.append(line)
    return lines


def fit(parts, room):
    """[(style, text)] cut or padded to exactly `room` cells."""
    out, left = [], room
    for style, text in parts:
        if left <= 0:
            break
        text = cut(text, left)
        left -= width(text)
        out.append((style, text))
    if left > 0:
        out.append(("", " " * left))
    return out


def spread(left, right, room):
    """Two ends of one line."""
    need = sum(width(t) for _, t in right)
    return fit(left, max(0, room - need - 1)) + [("", " ")] + right


def flow(parts, room, first="", rest=""):
    """[(style, text)] as lines of at most `room` cells, the first led by `first` and the others by `rest`."""
    plain, styles = "".join(t for _, t in parts), [style for style, t in parts for _ in t]
    lines, at = [], 0
    for piece in wrap(plain, max(4, room - width(rest))):
        at = max(at, plain.find(piece, at))
        line = [("dim", rest if lines else first)]
        for c, style in zip(piece, styles[at:]):
            if line[-1][0] == style and len(line) > 1:
                line[-1] = (style, line[-1][1] + c)
            else:
                line.append((style, c))
        lines.append(line)
        at += len(piece)
    return lines


def inline(text, base=""):
    """One line of markdown without its marks."""
    parts, at = [], 0
    for m in re.finditer(r"`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\([^)\s]+\)", text):
        parts.append((base, text[at:m.start()]))
        if m[1]:
            parts.append(("acc", m[1]))
        elif m[2]:
            parts += [("b" if style == "" else style, t) for style, t in inline(m[2])]
        else:
            parts.append((base, m[3]))
        at = m.end()
    return [p for p in parts + [(base, text[at:])] if p[1]]


def table(rows, room):
    """Rows of cells as columns; a cell too long for its column goes on below."""
    cells = [[inline(c, "b" if i == 0 else "") for c in row] for i, row in enumerate(rows)]
    count = max(len(row) for row in rows)
    size = [max([1] + [sum(width(t) for _, t in row[c]) for row in cells if c < len(row)]) for c in range(count)]
    if count * 8 > room:  # no room for columns
        return [line for row in cells for line in flow([p for c in row for p in c + [("", "  ")]], room)]
    while sum(size) + 2 * (count - 1) > room:
        size[size.index(max(size))] -= 1
    lines = []
    for i, row in enumerate(cells):
        tall = [flow(row[c], size[c]) if c < len(row) else [] for c in range(count)]
        for y in range(max(len(t) for t in tall)):
            line = []
            for c in range(count):
                line += fit(tall[c][y] if y < len(tall[c]) else [], size[c]) + [("", "  ")] * (c < count - 1)
            lines.append(line)
        if i == 0:
            lines.append([("line", "─" * (sum(size) + 2 * (count - 1)))])
    return lines


def markdown(text, room):
    lines, rows, fence = [], [], False
    for line in text.split("\n") + [None]:
        if line is not None and not fence and re.match(r"\s*\|.*\|\s*$", line):
            if not re.match(r"[\s|:-]+$", line):
                rows.append([c.strip().replace("\\|", "|") for c in re.split(r"(?<!\\)\|", line.strip()[1:-1])])
            continue
        if rows:
            lines += table(rows, room)
            rows = []
        if line is None:
            break
        if re.match(r"\s*(```|~~~)", line):
            fence = not fence
            continue
        head, item = re.match(r"#+\s+(.*)", line), re.match(r"(\s*)([-*+]|1?\d[.)])\s+(.*)", line)
        if fence:
            lines += flow([("dim", line)], room, "  ", "  ")
        elif head:
            lines += flow([("b", head[1].replace("**", "").replace("`", ""))], room)
        elif re.match(r"\s*([-*_])(\s*\1){2,}\s*$", line):
            lines.append([("line", "─" * room)])
        elif item:
            lead = item[1][:8] + ("•" if item[2] in "-*+" else item[2]) + " "
            lines += flow(inline(item[3]), room, lead, " " * len(lead))
        elif line.startswith("> "):
            lines += flow(inline(line[2:], "dim"), room, "│ ", "│ ")
        elif line.strip() or lines and lines[-1]:
            lines += flow(inline(line), room) if line.strip() else [[]]
    return lines


def step(name, text):
    """What a tool call does, in a few words."""
    text = re.sub(r"^(cd \S+ *(&&|;) *)+| *<<-?['\"]?\w.*", "", one(text))
    return f"{name}: {text}" if text else name


def told(text):
    """What a user's entry is: (what was written, [what Claude Code itself reported in it])"""
    notes = [one(re.sub(r"&lt;|&gt;|&quot;|&amp;", lambda m: {"&lt;": "<", "&gt;": ">", "&quot;": '"', "&amp;": "&"}[m[0]], m[1]))
             for m in re.finditer(r"<task-notification>.*?<summary>(.*?)</summary>.*?(?:</task-notification>|$)", text, re.S)]
    text = re.sub(r"<task-notification>.*?(</task-notification>|$)", "", text, flags=re.S)
    command = re.search(r"<command-name>(.*?)</command-name>", text, re.S)
    if command:
        args = re.search(r"<command-args>(.*?)</command-args>", text, re.S)
        return one(f"{command[1]} {args[1] if args else ''}"), notes
    text = re.sub(r"<(system-reminder|local-command-\w+|bash-std\w+)>.*?(</\1>|$)", "", text, flags=re.S)
    text = re.sub(r"</?pasted_content[^>]*>\n?", "", text)
    if text.startswith("This session is being continued from a previous conversation"):
        return "", notes + ["The earlier conversation was summarized"]
    if text.startswith("[Request interrupted"):
        return "", notes + ["Interrupted"]
    return text.strip(), notes


def talk(entries, room):
    """A conversation as lines: what was asked, what was answered, and the steps between in one line."""
    lines, steps, last = [], [], None

    def put(kind, new):
        nonlocal last
        if lines and not (kind == last == "note"):
            lines.append([])
        lines.extend(new)
        last = kind

    def flush():
        if steps:
            put("note", [[("dim", cut(f"· {steps[-1]}" if len(steps) == 1 else f"· {len(steps)} steps, last {steps[-1]}", room))]])
            steps.clear()

    for entry in entries:
        text = clean(entry.get("text"))
        if entry.get("who") == "tool":
            steps.append(step(one(entry.get("name")), text))
            continue
        notes = []
        if entry.get("who") == "user":
            text, notes = told(text)
        if not text.strip() and not notes or text.strip() == "No response requested.":
            continue
        flush()
        for note in notes:
            put("note", [[("dim", cut(f"↳ {note}", room))]])
        if not text.strip():
            continue
        if entry.get("who") == "user":
            asked = [line for part in text.strip().split("\n") for line in flow([("acc", part)], room, "  ", "  ")]
            asked[0][0] = ("accb", "› ")
            if len(asked) > 10:  # a long brief: the answer matters more here
                asked[8:] = [[("dim", f"  … {len(asked) - 8} more lines")]]
            put("asked", asked)
        else:
            put("said", markdown(text.strip(), room))
    flush()
    return lines


def ago(then, now):
    minutes = max(0, int((now - then) // 60))
    if minutes < 1:
        return "now"
    return f"{minutes}m" if minutes < 60 else f"{minutes // 60}h" if minutes < 1440 else f"{minutes // 1440}d"


def stamp(text):
    try:
        return datetime.fromisoformat(str(text).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0


def place(node):
    return "this computer" if node == "local" else node


def run_cli(*args, timeout=120):
    """(worked, stdout, last line worth showing)"""
    try:
        ran = subprocess.run([CLI, *args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
    except subprocess.TimeoutExpired:
        return False, "", f"no answer after {timeout} seconds"
    except OSError as error:
        return False, "", str(error)
    out, err = (re.sub(r"\x1b\[[0-9;]*m", "", raw.decode("utf-8", "replace")) for raw in (ran.stdout, ran.stderr))
    worked = ran.returncode == 0
    data = worked and out[:1] in ("[", "{")  # then the warnings are what is worth saying
    said = [line for line in (err if data else out if worked else err or out).splitlines() if line.strip() and not line.startswith("  ")]
    return worked, out, one(said[-1]) if said else "" if worked else "it did not work"


class App:
    def __init__(self, cli=run_cli, spawn=None):
        self.cli = cli
        self.spawn = spawn or (lambda job: threading.Thread(target=job, daemon=True).start())
        self.results = queue.Queue()
        self.wake = lambda: None
        self.takeover = lambda argv, pause: None  # hands the terminal to a command
        self.jobs = set()
        self.tab, self.sel, self.keys = 0, [0] * 5, [None] * 5
        self.agents, self.setup, self.checks, self.usages, self.health = None, None, {}, {}, None
        self.agents_note, self.logs, self.finished, self.find = "", {}, False, ""  # finished: show all of them
        self.mode, self.target, self.model, self.effort, self.folder = "new", "local", "default", "default", ""
        self.line, self.at, self.pick, self.inside = "", 0, 0, -1
        self.note, self.note_style, self.question, self.quit = "", "wait", None, False
        self.fresh = None  # (node, id) of an agent just started here, to select once it is listed
        self.scroll, self.light, self.mouse = 0, None, True
        self.next = {"agents": 0, "setup": 0, "nodes": 0}
        self.last_key = self.moved = time.time()
        self.spots = []  # (top, bottom, left, right, action) of what a click can press
        self.wrapped = (None, [])

    # ---- background work -------------------------------------------------------------------------------------

    def work(self, key, job, done):
        if key in self.jobs:
            return
        self.jobs.add(key)

        def go():
            try:
                value = job()
            except Exception as error:  # a failed read must not end the screen
                value = error
            self.results.put((key, done, value))
            self.wake()

        self.spawn(go)

    def settle(self):
        """Takes in what the background work found. True if there was any."""
        some = False
        while True:
            try:
                key, done, value = self.results.get_nowait()
            except queue.Empty:
                return some
            some = True
            self.jobs.discard(key)
            if isinstance(value, Exception):
                self.say(f"{key}: {one(value)}", "bad")
            else:
                done(value)

    def say(self, text, style="wait"):
        self.note, self.note_style = text, style

    def tick(self):
        """Starts the reads that are due."""
        now = time.time()
        if now >= self.next["agents"]:
            # Rarely when nobody looks: it starts claude once for every account.
            self.next["agents"] = now + (5 if now - self.last_key < 180 and self.tab == AGENTS else 20)
            self.work("agents", lambda: self.cli("node", "agents", "--all", "--details", "--subagents"), self.got_agents)
        if now >= self.next["setup"]:
            self.next["setup"] = now + 60
            self.work("setup", lambda: self.cli("list", "--json"), self.got_setup)
        if self.tab == NODES and self.setup and now >= self.next["nodes"]:
            self.next["nodes"] = now + 60
            for node in ["local"] + [n["name"] for n in self.setup["nodes"]]:
                self.work(f"check {node}", lambda node=node: self.cli("node", "check", node, timeout=40), lambda got, node=node: self.checks.__setitem__(node, got))
        if self.tab == USAGE and self.setup:
            for account in self.setup["accounts"]:
                if account["name"] not in self.usages:
                    self.read_usage(account["name"])
        if self.tab == HEALTH and self.health is None:
            self.read_health()
        row = self.row() if self.tab == AGENTS else None
        if row and now - self.moved > 0.15 and self.logs.get(row["key"], (None, ""))[0] != row["sign"]:
            self.work("log", lambda: self.cli("node", "logs", row["node"], row["session"], "--json"), lambda got: self.got_log(row, got))

    def got_agents(self, got):
        worked, out, said = got
        try:
            found = json.loads(out) if worked else None
        except ValueError:
            found = None
        if found is None:
            self.agents_note = said or "could not read the agents"
            self.agents = self.agents or []
            return
        self.agents_note = said
        rows = []
        for a in found:
            info = a.get("info") or {}
            state = a.get("state") or a.get("status") or "unknown"
            state = ALIASES.get(state, state)
            if state not in LOOKS:
                state = "unknown"
            seen = stamp(info.get("at")) or (a.get("startedAt") or 0) / 1000
            doing = (info.get("tool") if state in ("working", "waiting") else "") or info.get("text") or info.get("prompt") or ""
            tool, _, what = str(doing).partition(" ") if doing == info.get("tool") else ("", "", "")
            doing = step(tool, what) if tool else re.sub(r"[*`]{1,2}", "", str(doing))
            about = [re.sub(r"^claude-", "", info.get("model") or ""), f"{round(info['tokens'] / 1000)}k context" if info.get("tokens") else "", "" if info.get("branch") == "HEAD" else info.get("branch") or ""]
            node, session = str(a.get("node")), str(a.get("sessionId") or "")
            rows.append({"key": f"{node}/{session}", "node": node, "id": a.get("id") or "", "session": session, "parent": f"{node}/{a['parent']}" if a.get("parent") else "", "state": state, "account": one(a.get("account")), "folder": one(a.get("cwd")),
                         "name": one(a.get("name")) or "unnamed", "doing": one(doing), "search": one(info.get("text")), "about": " · ".join(one(x) for x in about if x), "seen": seen,
                         "sign": (state, info.get("at"), info.get("tokens"))})
        busy = {r["parent"] for r in rows}
        for r in rows:  # it rests, but its subagents work
            if r["key"] in busy and r["state"] in ("idle", "done"):
                r["state"] = "working"
        rows.sort(key=lambda r: (r["node"] != "local", r["node"], LOOKS[r["state"]][3], -r["seen"]))
        # Subagents stand under the session they work for.
        self.agents = [x for r in rows if not r["parent"] for x in [r, *(s for s in rows if s["parent"] == r["key"])]]
        started = next((r for r in self.agents if (r["node"], r["id"]) == self.fresh), None)
        if started:
            self.keys[AGENTS], self.fresh = started["key"], None
        self.keep()

    def got_setup(self, got):
        worked, out, said = got
        if not worked:
            return self.say(said, "bad")
        first = self.setup is None
        self.setup = json.loads(out)
        names = [n["name"] for n in self.setup["nodes"]]
        if self.target != "local" and self.target not in names:
            self.target = "local"
        if first and names:
            self.target = names[0]
        self.keep()

    def got_log(self, row, got):
        worked, out, said = got
        # What was read is for the state it was asked in; if the agent went on since, it is read again.
        entries = []
        for line in out.splitlines() if worked else []:
            try:
                entries.append(json.loads(line))
            except ValueError:
                pass
        self.logs[row["key"]] = (row["sign"], entries if worked else [{"who": "assistant", "text": said}])

    def read_usage(self, name):
        self.usages[name] = None
        self.work(f"usage {name}", lambda: self.cli("usage", name), lambda got: self.usages.__setitem__(name, got))

    def read_health(self, fix=False):
        self.health = self.health or []
        self.say("Repairing…" if fix else "Checking…")

        def done(got):
            # doctor exits with 1 when it finds problems: read what it printed all the same.
            self.health = self.parse_health(got[1])
            count = sum(h["state"] == "problem" for h in self.health)
            self.say(f"{count} with problems. /doctor --fix repairs what it can." if count else "No problems found.", "wait" if count else "ok")
            self.next["setup"] = 0
            self.keep()

        self.work("doctor", lambda: self.cli("doctor", *(["--fix"] if fix else [])), done)

    @staticmethod
    def parse_health(text):
        parts = []
        for line in clean(text).split("\n"):
            if not line.strip():
                continue
            if not line.startswith(" "):
                if re.match(r"(No problems|\d+ problem)", line):
                    continue
                name, _, rest = line.partition("  ")
                parts.append({"key": name, "name": name, "state": "ok", "doing": rest.strip("()"), "lines": []})
            elif parts:
                kind = line.split()[0]
                parts[-1]["lines"].append((kind if kind in ("ok", "note", "PROBLEM", "fixed") else "", line.strip()))
                if kind == "PROBLEM":
                    parts[-1]["state"] = "problem"
        for part in parts:
            bad = [t for k, t in part["lines"] if k == "PROBLEM"]
            part["doing"] = one(bad[0][7:]) if bad else f"{len(part['lines'])} checks"
        return parts

    # ---- rows ------------------------------------------------------------------------------------------------

    def rows(self):
        if self.tab == AGENTS:
            rows = self.agents or []
            if self.find:
                return [r for r in rows if self.find.lower() in " ".join([r["node"], r["name"], r["folder"], r["doing"], r["search"], r["account"], r["state"]]).lower()]
            if not self.finished:
                shown, count = [], {}
                for r in rows:
                    if LOOKS[r["state"]][3] == 3:
                        count[r["node"]] = count.get(r["node"], 0) + 1
                        if count[r["node"]] > RECENT:
                            continue
                    shown.append(r)
                return shown
            return rows
        if self.tab == HEALTH:
            return self.health or []
        if not self.setup:
            return []
        if self.tab == NODES:
            rows = []
            for node in [{"name": "local", "host": "", "account": "", "folder": os.getcwd()}] + self.setup["nodes"]:
                got = self.checks.get(node["name"])
                count = sum(a["node"] == node["name"] for a in self.agents or [])
                rows.append({**node, "key": node["name"], "node": node["name"], "label": place(node["name"]), "state": "unknown" if got is None else "ok" if got[0] else "problem",
                             "doing": "checking…" if got is None else one(got[1]) if got[0] else got[2], "count": count})
            return rows
        rows = []
        for a in self.setup["accounts"]:
            row = {**a, "key": a["name"], "state": "ok" if a["email"] else "unknown"}
            if self.tab == USAGE:
                got = self.usages.get(a["name"])
                row["bars"] = [(m[1], int(m[2]), m[3].strip(" ·")) for m in re.finditer(r"^\s*Current (.+?): (\d+)% used(.*)$", got[1] if got else "", re.M)]
                row["top"] = max((b[1] for b in row["bars"]), default=None)
                row["state"] = "unknown" if row["top"] is None else "problem" if row["top"] >= 100 else "ok"
                row["said"] = "reading…" if not got else got[2] if not got[0] else "No plan limits reported for this account."
            rows.append(row)
        return rows

    def row(self):
        rows = self.rows()
        return rows[min(self.sel[self.tab], len(rows) - 1)] if rows else None

    def keep(self):
        """The same row stays selected when the order changes."""
        rows, key = self.rows(), self.keys[self.tab]
        at = next((i for i, r in enumerate(rows) if r["key"] == key), None)
        self.select(self.sel[self.tab] if at is None else at, moved=False)

    def select(self, at, moved=True):
        rows = self.rows()
        self.sel[self.tab] = at = max(0, min(at, len(rows) - 1))
        key = rows[at]["key"] if rows else self.keys[self.tab]
        if key != self.keys[self.tab]:
            self.keys[self.tab], self.scroll, self.inside = key, 0, -1
        if moved:
            self.moved = time.time()

    def go(self, tab, key=None):
        self.tab, self.inside, self.scroll = tab % 5, -1, 0
        if key:
            self.keys[self.tab] = key
        self.keep()

    # ---- commands --------------------------------------------------------------------------------------------

    def node_names(self):
        return ["local"] + [n["name"] for n in (self.setup or {}).get("nodes", [])]

    def account_names(self, main=False):
        return [a["name"] for a in (self.setup or {}).get("accounts", []) if main or a["name"] != "main"]

    def commands(self):
        """[name, what it does, one list of choices for each word after it, usage, whether it needs the words]"""
        row, own = self.row(), []
        others = self.node_names()[1:]
        items = [i["name"] for i in (self.setup or {}).get("items", [])]
        extra = self.account_names()
        if row and self.tab == AGENTS:
            if not row["parent"]:
                own.append(["/open", f"Open \"{row['name']}\" in this terminal", [], "", False])
            if row["id"] and LOOKS[row["state"]][3] < 3:
                own.append(["/stop", f"Stop \"{row['name']}\"", [], "", False])
            if row["node"] == "local" and others and not row["parent"]:
                own.append(["/send", f"Copy \"{row['name']}\" to another computer", [others], "NODE", True])
        if row and self.tab == NODES:
            own.append(["/open", f"Claude Code on {row['label']}", [], "", False])
        if row and self.tab == ACCOUNTS:
            own.append(["/open", f"Start {row['command']}", [], "", False])
        return own + [
            ["/on", "Computer for new agents", [self.node_names()], "NODE", True],
            ["/model", "Model for new agents", [MODELS], "MODEL", True],
            ["/effort", "Effort for new agents", [EFFORTS], "LEVEL", True],
            ["/dir", "Folder for new agents", [], "FOLDER, or nothing for the usual one", False],
            ["/find", "Show only the agents with these words", [], "WORDS, or nothing for all", False],
            ["/finished", "Only the latest finished agents" if self.finished else "Show every finished agent", [], "", False],
            ["/default", "Which account plain claude opens", [self.account_names(True)], "ACCOUNT", True],
            ["/node add", "Add a computer", [], "NAME USER@HOST [--account A] [--dir D]", True],
            ["/node remove", "Forget a computer; nothing changes there", [others], "NODE", True],
            ["/add", "Add an account", [], "NAME", True],
            ["/setup", "Add accounts step by step", [], "", False],
            ["/share", "Share an item with the account's group", [extra, items], "ACCOUNT ITEM", True],
            ["/unshare", "Stop sharing an item; the account keeps a copy", [extra, items], "ACCOUNT ITEM", True],
            ["/group", "Move an account to another group", [extra, (self.setup or {}).get("groups", [])], "ACCOUNT GROUP", True],
            ["/sync-mcp", "Copy MCP servers again", [extra], "ACCOUNT", True],
            ["/remove", "Remove an account's command; its data stays", [extra], "ACCOUNT", True],
            ["/usage", "Read the plan usage of every account", [], "", False],
            ["/doctor", "Check the setup", [], "", False],
            ["/doctor --fix", "Check the setup and repair it", [], "", False],
            ["/refresh", "Read everything again", [], "", False],
            ["/mouse", "Mouse on or off (off: select text as usual)", [], "", False],
            ["/install-skill", "Let Claude Code run these commands", [], "", False],
            ["/uninstall-skill", "Take that skill away again", [], "", False],
            ["/update", "Update ccaccounts", [], "", False],
            ["/uninstall", "Remove ccaccounts; accounts and their data stay", [], "", False],
            ["/quit", "Leave; agents keep running", [], "", False],
        ]

    def command_of(self, text):
        """The command a typed line names, and the rest of the line."""
        best = None
        for c in self.commands():
            if (text == c[0] or text.startswith(c[0] + " ")) and (best is None or len(c[0]) > len(best[0])):
                best = c
        return best, text[len(best[0]):].strip() if best else ""

    def menu(self):
        """[(line it completes to, what it does, whether more words must follow)]"""
        if not self.line.startswith("/") or self.question:
            return []
        command = next((c for c in sorted(self.commands(), key=lambda c: -len(c[0])) if self.line.startswith(c[0] + " ")), None)
        if command and command[2]:
            *before, last = self.line[len(command[0]) + 1:].split(" ")
            if len(before) >= len(command[2]):
                return []
            head = " ".join([command[0], *before])
            return [(f"{head} {x}", "", len(before) + 1 < len(command[2])) for x in command[2][len(before)] if x.startswith(last)]
        if command and not any(c[0].startswith(self.line) for c in self.commands()):
            return []
        return [(c[0], c[1], c[4]) for c in self.commands() if c[0].startswith(self.line)]

    def act(self, words, done=None, tab=None, key=None, wait="Working…"):
        """Runs a ccaccounts command in the background and says how it went."""
        def finish(got):
            self.say(got[2] or "Done.", "ok" if got[0] else "bad")
            self.next.update(agents=0, setup=0)
            if got[0] and tab is not None:
                self.go(tab, key)
            if done:
                done(got)
        if "act" in self.jobs:
            return self.say("The last command is still running.")
        self.say(wait)
        self.work("act", lambda: self.cli(*words), finish)

    def ask(self, text, yes):
        self.question = (text, yes)

    def hand_over(self, argv, pause=False):
        self.takeover(argv, pause)
        self.next.update(agents=0, setup=0)
        self.logs.clear()

    def submit(self):
        text = self.line.strip()
        if not text:
            return self.enter()
        if not text.startswith("/"):
            if self.mode == "reply" and self.tab == AGENTS:
                return self.reply(text)
            return self.start(text)
        command, rest = self.command_of(text)
        if not command:
            return self.say(f"No command {text.split()[0]}. / lists them.", "bad")
        words = rest.split()
        if command[0] in ("/share", "/unshare") and len(words) == 1 and self.tab == ACCOUNTS and self.row() and self.row()["name"] != "main":
            words.insert(0, self.row()["name"])  # on that screen the selected account is meant
        if command[4] and len(words) < max(1, len(command[2])) or command[0] == "/node add" and len(words) < 2:
            return self.say(f"{command[0]} {command[3]}")
        self.clear()
        self.do(command[0], words, rest)

    def clear(self):
        self.line, self.at, self.pick = "", 0, 0

    def start(self, text):
        args = ["node", "run", self.target, "--name", cut(one(text), 40)]
        if self.folder:
            args += ["--dir", self.folder]
        if self.model != "default":
            args += ["--model", self.model]
        if self.effort != "default":
            args += ["--effort", self.effort]

        def done(got):
            if not got[0] and not self.line:
                self.line, self.at = text, len(text)  # nothing typed is lost
            found = re.search(r"agent (\w+)", got[1])
            if got[0] and found:
                self.fresh = (self.target, found[1])

        self.clear()
        self.act([*args, "--", text], done, AGENTS, wait=f"Starting on {place(self.target)}…")

    def reply(self, text):
        row = self.row()
        if not row:
            return self.say("No agent is selected.")
        if row["parent"]:
            return self.say("A subagent takes messages only from the session it works for.")
        if not row["id"]:
            return self.say("Another terminal has that session open. Enter on an empty line opens a copy of it.")
        self.clear()
        self.mode = "new"

        def done(got):
            if not got[0] and not self.line:
                self.line, self.at, self.mode = text, len(text), "reply"
        self.act(["node", "continue", row["node"], row["id"], "--", text], done, wait=f"Sending to \"{row['name']}\"…")

    def enter(self):
        row = self.row()
        if not row:
            return
        if self.tab == AGENTS or self.tab == USAGE:
            if self.tab == AGENTS:
                self.do("/open", [], "")
            else:
                self.read_usage(row["name"])
        elif self.tab == NODES:
            self.target, self.mode = row["node"], "new"
            self.say(f"New agents start on {row['label']}. Write the task below.", "ok")
        elif self.tab == ACCOUNTS:
            if row["name"] == "main":
                self.say("The main account is the one the group main shares from.")
            elif row["group"] == "none":
                self.say(f"This account shares nothing. To change that: /group {row['name']} main")
            elif self.inside < 0:
                self.inside = 0
            else:
                self.toggle(self.setup["items"][self.inside]["name"])
        elif row["state"] == "problem":
            self.read_health(fix=True)

    def toggle(self, item):
        row = self.row()
        self.do("/unshare" if item in row["shared"] else "/share", [row["name"], item], "")

    def do(self, name, words, rest):
        row, first = self.row(), words[0] if words else ""
        if name == "/open":
            if self.tab == NODES:
                self.hand_over([CLI, "node", "open", row["node"]])
            elif self.tab == ACCOUNTS:
                self.hand_over([row["command"]])
            elif row["parent"]:
                self.say("A subagent has no screen of its own. Its conversation is shown here.")
            elif row["id"]:
                self.hand_over([CLI, "node", "attach", row["node"], row["id"]])
            else:  # open in another terminal: a copy, the original stays as it is
                account = [] if row["account"] == "shared" else ["--account", row["account"]]
                self.hand_over([CLI, "node", "open", row["node"], "--dir", row["folder"], *account, "--resume", row["session"], "--copy"])
        elif name == "/stop":
            self.ask(f"Stop \"{row['name']}\"?", lambda: self.act(["node", "stop", row["node"], row["id"]]))
        elif name == "/send":
            self.act(["node", "send", first, row["session"]], wait=f"Copying to {first}…")
        elif name in ("/on", "/model", "/effort"):
            choices = {"/on": self.node_names(), "/model": None, "/effort": EFFORTS}[name]
            if choices and first not in choices:
                return self.say(f"No {first}. Choose from: {', '.join(choices)}", "bad")
            setattr(self, {"/on": "target", "/model": "model", "/effort": "effort"}[name], first)
            self.mode = "new"
            if name == "/on":
                self.folder = ""
        elif name == "/dir":
            self.folder, self.mode = rest, "new"
        elif name == "/find":
            self.find = rest
            self.go(AGENTS)
        elif name == "/finished":
            self.finished = not self.finished
            self.go(AGENTS)
        elif name == "/default":
            self.act(["default", first], tab=ACCOUNTS, key=first)
        elif name == "/node add":
            self.act(["node", "add", *words], lambda got: self.next.update(nodes=0), NODES, first, wait=f"Connecting to {words[1]}…")
        elif name == "/node remove":
            self.ask(f"Forget {first}? Nothing changes on that computer.", lambda: self.act(["node", "remove", first], tab=NODES))
        elif name == "/add":
            self.hand_over([CLI, "add", *words], pause=True)
            self.go(ACCOUNTS, first)
        elif name in ("/setup", "/update"):
            self.hand_over([CLI, name[1:]], pause=True)
            if name == "/update":
                self.say("The screen itself is new after /quit and ccaccounts ui.")
        elif name == "/uninstall":
            self.ask("Remove ccaccounts from this computer? Accounts and their data stay.", lambda: (self.hand_over([CLI, "uninstall"], pause=True), setattr(self, "quit", True)))
        elif name in ("/share", "/unshare"):
            inside = self.inside
            def run():
                def done(got):
                    self.inside = inside
                self.act([name[1:], *words], done, ACCOUNTS, first)
            if set(words[1:]) & set(BIG):
                text = "joins it with the group's, for every project" if name == "/share" else "copies all of it first, which can take a while"
                self.ask(f"{name[1:].capitalize()} {words[1]} for {first}? This {text}.", run)
            else:
                run()
        elif name == "/group":
            self.ask(f"Move {first} to group {words[1]}?", lambda: (self.hand_over([CLI, "group", *words], pause=True), self.go(ACCOUNTS, first)))
        elif name == "/sync-mcp":
            self.act(["sync-mcp", *words])
        elif name == "/remove":
            self.ask(f"Remove the command claude-{first}? Its folder, sign-in and history stay.", lambda: self.act(["remove", first], tab=ACCOUNTS))
        elif name == "/usage":
            self.usages.clear()
            self.go(USAGE)
        elif name.startswith("/doctor"):
            self.go(HEALTH)
            self.read_health(fix=name.endswith("--fix"))
        elif name == "/refresh":
            self.next = dict.fromkeys(self.next, 0)
            self.usages.clear()
            self.checks.clear()
            self.health = None
            self.logs.clear()
        elif name == "/mouse":
            self.mouse = not self.mouse
            self.say(f"Mouse {'on' if self.mouse else 'off'}.")
        elif name in ("/install-skill", "/uninstall-skill"):
            self.act([name[1:]])
        elif name == "/quit":
            self.quit = True

    # ---- keys ------------------------------------------------------------------------------------------------

    def key(self, kind, value=""):
        """kind: text (typed or pasted), a key's name, or click / wheel with (x, y, direction)."""
        self.last_key = time.time()
        if kind == "background":  # the terminal's answer, not a key
            self.light = value
            return
        if self.question:
            if kind in ("wheel", "release"):
                return
            _, yes = self.question
            self.question = None
            if kind == "text" and value in ("y", "Y"):
                yes()
            else:
                self.say("Nothing changed.")
            return
        if kind not in ("wheel", "click") and "act" not in self.jobs and "doctor" not in self.jobs:
            self.note = ""
        menu, empty = self.menu(), not self.line
        self.pick = min(self.pick, max(0, len(menu) - 1))
        if kind == "text":
            self.line = self.line[:self.at] + value + self.line[self.at:]
            self.at += len(value)
            self.pick, self.inside = 0, -1
        elif kind in ("up", "down"):
            step = -1 if kind == "up" else 1
            if menu:
                self.pick = (self.pick + step) % len(menu)
            elif self.inside >= 0:
                self.inside = max(0, min(len(self.setup["items"]) - 1, self.inside + step))
            else:
                self.select(self.sel[self.tab] + step)
        elif kind in ("pageup", "pagedown"):
            # A conversation starts at its end, the other screens at their top.
            step = 10 if (kind == "pageup") == (self.tab == AGENTS) else -10
            self.scroll = max(0, self.scroll + step)
        elif kind in ("left", "right") and empty:
            self.go(self.tab + (1 if kind == "right" else -1))
        elif kind == "left":
            self.at = max(0, self.at - 1)
        elif kind == "right":
            self.at = min(len(self.line), self.at + 1)
        elif kind == "home":
            self.at = 0
        elif kind == "end":
            self.at = len(self.line)
        elif kind == "backspace" and self.at:
            self.line, self.at, self.pick = self.line[:self.at - 1] + self.line[self.at:], self.at - 1, 0
        elif kind == "delete":
            self.line = self.line[:self.at] + self.line[self.at + 1:]
        elif kind == "killword":
            keep = re.sub(r"\S+\s*$", "", self.line[:self.at])
            self.line, self.at, self.pick = keep + self.line[self.at:], len(keep), 0
        elif kind == "killstart":
            self.line, self.at, self.pick = self.line[self.at:], 0, 0
        elif kind == "killend":
            self.line = self.line[:self.at]
        elif kind == "tab":
            if menu:
                self.take(menu[self.pick], False)
            elif self.tab == AGENTS:
                self.mode = "reply" if self.mode == "new" else "new"
        elif kind == "enter":
            if menu:
                self.take(menu[self.pick], True)
            else:
                self.submit()
        elif kind == "escape":
            if not empty:
                self.clear()
            elif self.inside >= 0:
                self.inside = -1
            elif self.mode == "reply":
                self.mode = "new"
            elif self.find:
                self.find = ""
                self.keep()
        elif kind == "cancel":
            if empty:
                self.quit = True
            self.clear()
        elif kind == "wheel":
            x, y, up = value
            if any(top <= y <= bottom and left <= x <= right for top, bottom, left, right, what in self.spots if what == ("list",)):
                self.select(self.sel[self.tab] + (-1 if up else 1))
            else:
                self.scroll = max(0, self.scroll + (3 if up == (self.tab == AGENTS) else -3))
        elif kind == "click":
            x, y = value[:2]
            what = next((s[4] for s in self.spots if s[0] <= y <= s[1] and s[2] <= x <= s[3]), None)
            if not what:
                return
            if what[0] == "tab":
                self.go(what[1])
            elif what[0] == "row":
                self.select(what[1])
            elif what[0] == "menu" and what[1] < len(menu):
                self.take(menu[what[1]], True)
            elif what[0] == "finished":
                self.do("/finished", [], "")
            elif what[0] == "mode":
                self.mode = what[1]
            elif what[0] == "item":
                self.inside = what[1]
                self.toggle(self.setup["items"][what[1]]["name"])

    def take(self, choice, run):
        """A menu line: run it if it is complete, else put it in the input for the next word."""
        text, _, more = choice
        self.line = text + (" " if more or not run and any(c[0] == text and (c[2] or c[3]) for c in self.commands()) else "")
        self.at, self.pick = len(self.line), 0
        if run and not more:
            self.submit()

    # ---- drawing ---------------------------------------------------------------------------------------------

    def list_lines(self, room):
        """[(parts, row number or None)]"""
        lines, last, now, rows = [], None, time.time(), self.rows()

        def more():
            """The line that stands for the finished agents left out."""
            count = sum(r["node"] == last and LOOKS[r["state"]][3] == 3 for r in self.agents or []) - RECENT
            if self.tab == AGENTS and count > 0 and not self.find:
                lines.append((spread([("dim", "   only the latest" if self.finished else f"   {count} more finished")], [("dim", "/finished ")], room), "finished"))

        for i, r in enumerate(rows):
            sign, style, says, _ = LOOKS[r["state"]]
            name, right, below = r.get("label") or r["name"], "", [("dim", r.get("doing", ""))]
            if self.tab == AGENTS:
                if r["node"] != last:
                    if last is not None:
                        more()
                        lines.append(([], None))
                    last = r["node"]
                    lines.append(([("b", " " + place(last))], None))
                right = ago(r["seen"], now)
                # What an agent does matters while it works; what it said is in its conversation.
                below = [("wait", r["doing"] or says)] if r["state"] == "waiting" else [("dim", r["doing"] or says)] if r["state"] == "working" else None
            elif self.tab == NODES:
                right = f"{r['count']} agent{'' if r['count'] == 1 else 's'}" if r["count"] else ""
            elif self.tab == ACCOUNTS:
                right = "default" if r["name"] == self.setup["default"] else ""
                below = [("dim", f"{r['command']} · group {r['group']}" + ("" if r["email"] else " · not signed in"))]
            elif self.tab == USAGE:
                right = "" if r["top"] is None else f"{r['top']}%"
                fullest = max(r["bars"], key=lambda b: b[1], default=None)
                below = [("dim", f"{fullest[0]}: {fullest[2]}" if fullest else r["said"])]
            on = i == self.sel[self.tab]
            quiet = self.tab == AGENTS and LOOKS[r["state"]][3] == 3
            pad = "   " if r.get("parent") else ""
            lines.append((spread([(style, f"{pad} {sign} "), ("b" if on else "dim" if quiet else "", name)], [("dim", f"{right} ")] if right else [], room), i))
            if below:
                lines.append((fit([("", pad + "   "), *below], room - 1), i))
        if last is not None:
            more()
        if not lines:
            empty = {AGENTS: "Looking for agents…" if self.agents is None else f"No agent has \"{self.find}\". Esc shows all." if self.find else "No agents. Write a task below to start one."}
            lines.append(([("dim", " " + empty.get(self.tab, "Reading…"))], None))
        return lines

    def detail_lines(self, room):
        """(lines that stay, lines that scroll, number of the line to keep in view or None)"""
        r = self.row()
        if not r:
            return [], [], None
        sign, style, says, _ = LOOKS[r["state"]]
        rule = [("line", "─" * room)]
        if self.tab == AGENTS:
            folder = re.sub(r"^(/Users|/home)/[^/]+", "~", r["folder"])
            facts = [place(r["node"]), "" if r["account"] == "shared" else r["account"], folder, r["about"]]
            head = [[("b", r["name"])], [(style, f"{sign} {says}"), ("dim", " · " + " · ".join(x for x in facts if x))], rule]
            entries = self.logs.get(r["key"], (None, None))[1]
            if entries is None:
                return head, [[("dim", "Reading the conversation…")]], None
            if self.wrapped[0] != (id(entries), room):
                self.wrapped = ((id(entries), room), talk(entries, min(room, 110)))
            return head, self.wrapped[1] or [[("dim", "Nothing said yet.")]], None
        if self.tab == NODES:
            facts = [("Address", r["host"]), ("Account", r["account"]), ("Folder", r["folder"]), ("State", r["doing"])]
            lines = [[("dim", k.ljust(10)), (("bad" if r["state"] == "problem" else "") if k == "State" else "", v)] for k, v in facts if v]
            lines += [[], rule] + [[(LOOKS[a["state"]][1], LOOKS[a["state"]][0]), ("", " " + a["name"])] for a in self.agents or [] if a["node"] == r["node"]]
            return [[("b", r["label"])], rule], lines, None
        if self.tab == ACCOUNTS:
            head = [[("b", r["name"])], [("dim", f"{r['command']} · {r['email'] or 'not signed in: /open, then /login'} · group {r['group']}")], rule]
            if r["name"] == "main" or r["group"] == "none":
                return head, [[("dim", "The group main shares from this account." if r["name"] == "main" else "This account shares nothing.")]], None
            lines = [[("dim", f"Shared with the group {r['group']}")]]
            for i, item in enumerate(self.setup["items"]):
                on = item["name"] in r["shared"]
                mark = ("accb", "›") if i == self.inside else ("", " ")
                lines.append([mark, ("ok" if on else "dim", " [x] " if on else " [ ] "), ("b" if i == self.inside else "", item["name"].ljust(15)), ("dim", item["about"])])
            return head, lines, self.inside + 1 if self.inside >= 0 else None
        if self.tab == USAGE:
            lines = []
            for name, used, about in r["bars"]:
                size = max(10, min(40, room - 8))
                full = round(size * min(used, 100) / 100)
                lines += [[("", name[:1].upper() + name[1:])], [("bad" if used >= 100 else "wait" if used >= 75 else "ok", "█" * full), ("line", "█" * (size - full)), ("", f" {used:3d}%")], [("dim", about)], []]
            return [[("b", r["name"])], [("dim", f"{r['command']} · {r['email']}")], rule], lines or [[("dim", p)] for p in wrap(r["said"], room)], None
        lines = []
        for kind, text in r["lines"]:
            tone = {"ok": "dim", "note": "wait", "PROBLEM": "bad", "fixed": "ok"}.get(kind, "")
            lines += [[(tone, piece)] for piece in wrap(text, room)]
        return [[("b", r["name"])], rule], lines, None

    def render(self, w, h):
        """The screen as h lines of w cells, and where the cursor goes (None: hidden)."""
        self.spots = spots = []
        screen, n = [], lambda state: sum(a["state"] == state for a in self.agents or [])
        waiting = n("waiting")
        bar, x = [("b", " ccaccounts ")], 12
        for i, tab in enumerate(TABS):
            bar += [("tab" if i == self.tab else "dim", f" {tab} ")]
            spots.append((0, 0, x, x + len(tab) + 1, ("tab", i)))
            x += len(tab) + 2
        total = [("ok", f"● {n('working')} working  "), ("wait" if waiting else "dim", f"◐ {waiting} waiting for you ")]
        screen.append(spread(bar, total, w) if w >= 92 else fit(bar, w))
        screen.append([("line", "─" * w)])

        body, side = h - 8, w >= 90
        left = max(40, min(64, w * 2 // 5)) if side else w
        tall = body if side else max(3, body // 2)
        lines = self.list_lines(left)
        chosen = [i for i, (_, row) in enumerate(lines) if row == self.sel[self.tab]]
        top = 0
        if chosen and len(lines) > tall:
            top = max(0, min(chosen[-1] - tall // 2, len(lines) - tall))
        shown = []
        for y, (parts, row) in enumerate(lines[top:top + tall]):
            parts = fit(parts, left)
            if row is not None:
                spots.append((2 + y, 2 + y, 0, left - 1, ("finished",) if row == "finished" else ("row", row)))
                if row == self.sel[self.tab]:
                    parts = [(f"{style} on", text) for style, text in parts]
            shown.append(parts)
        shown += [fit([], left)] * (tall - len(shown))
        spots.append((2, 1 + tall, 0, left - 1, ("list",)))

        room = w - left - 3 if side else w - 2
        high = body if side else body - tall - 1
        head, text, view = self.detail_lines(room)
        space = max(0, high - len(head))
        most = max(0, len(text) - space)
        self.scroll = min(self.scroll, most)
        start = most - self.scroll if self.tab == AGENTS else self.scroll
        if view is not None and not start <= view < start + space:
            start = self.scroll = max(0, min(most, view - space // 2))
        detail = [fit(p, room) for p in (head + text[start:start + space])[:high]]
        detail += [fit([], room)] * (high - len(detail))
        if self.tab == ACCOUNTS and len(text) > 1:
            for i in range(len(text) - 1):
                y = 2 + (0 if side else tall + 1) + len(head) + i + 1 - start
                if i + 1 >= start and i + 1 < start + space:
                    spots.append((y, y, left + 1 if side else 0, w - 1, ("item", i)))
        if side:
            screen += [a + [("line", "│ ")] + b + [("", " ")] for a, b in zip(shown, detail)]
        else:
            screen += shown + [[("line", "─" * w)]] + [[("", " ")] + d + [("", " ")] for d in detail]

        menu = self.menu()
        if self.question:
            note = [("wait", " " + self.question[0]), ("b", "  y"), ("dim", " yes, any other key no")]
        elif self.line.startswith("/") and not menu and self.command_of(self.line)[0] and self.command_of(self.line)[0][3]:
            note = [("dim", f" {self.command_of(self.line)[0][0]} {self.command_of(self.line)[0][3]}")]
        else:
            note = [(self.note_style, " " + self.note)] if self.note else [("bad", " " + self.agents_note)]
        screen.append(fit(note, w))

        reply, row = self.mode == "reply" and self.tab == AGENTS, self.row()
        new = f"new agent on {place(self.target)}"
        to = [("dim" if reply else "accb", new)]
        spots.append((h - 4, h - 4, 2, 1 + len(new), ("mode", "new")))
        if self.tab == AGENTS and row:
            message = f"message to {cut(row['name'], 30)}"
            to += [("", "   "), ("accb" if reply else "dim", message)]
            spots.append((h - 4, h - 4, 5 + len(new), 4 + len(new) + width(message), ("mode", "reply")))
        if not reply:
            to += [("dim", "   " + " · ".join(x for x in ["" if self.model == "default" else self.model, "" if self.effort == "default" else f"{self.effort} effort", self.folder] if x))]
        inner = w - 4
        typed = self.line.replace("\n", "⏎")
        begin = 0
        while width(typed[begin:self.at]) > inner - 3:
            begin += 1
        hint = "Write your message" if reply else "Write a task, or / for commands"
        line = [("accb", "› "), ("", cut(typed[begin:], inner - 2)) if typed else ("dim", hint)]
        edge = "acc"
        screen.append([(edge, "╭" + "─" * (w - 2) + "╮")])
        screen.append([(edge, "│ ")] + fit(to, inner) + [(edge, " │")])
        screen.append([(edge, "│ ")] + fit(line, inner) + [(edge, " │")])
        screen.append([(edge, "╰" + "─" * (w - 2) + "╯")])
        enter = ["Enter open", "Enter use for new agents", "Enter change what is shared", "Enter read again", "Enter repair" if row and row["state"] == "problem" else ""][self.tab]
        keys = ["↑↓ choose", "Enter run", "Tab complete", "Esc clear"] if menu else ["↑↓ move", "Enter share or not", "Esc back"] if self.inside >= 0 else \
            ["Enter send" if reply else "Enter start the agent", "Esc clear"] if self.line and not self.line.startswith("/") else \
            ["↑↓ move", "←→ screens"] + [enter] * bool(enter) + ["Tab new agent or message"] * (self.tab == AGENTS) + ["/ commands", "ctrl+c quit"]
        screen.append(fit([("dim", " " + "   ".join(keys))], w))

        if menu:  # over the body, its last line just above the note
            size = min(len(menu), body - 1, 14)
            pick = min(self.pick, len(menu) - 1)
            first = max(0, min(pick - size + 2, len(menu) - size))
            name = max(width(m[0]) for m in menu) + 3
            base = 2 + body - size
            screen[base - 1] = [("line", "─" * w)]
            self.spots = [s for s in spots if s[1] < base - 1 or s[0] >= 2 + body]
            for y, (text, about, _) in enumerate(menu[first:first + size]):
                on = " on" if first + y == pick else ""
                screen[base + y] = [(style + on, t) for style, t in fit([("b" if on else "", "  " + text.ljust(name)), ("dim", about)], w)]
                self.spots.append((base + y, base + y, 0, w - 1, ("menu", first + y)))
        cursor = None if self.question or self.inside >= 0 else (h - 3, 4 + width(typed[begin:self.at]))
        return screen, cursor


def colour(name, light, behind=False, exact=EXACT):
    """The code that sets a colour of the palette, for the letters or what is behind them."""
    hexa, near = (LIGHT if light else DARK)[name]
    return f"{48 if behind else 38};" + (f"2;{int(hexa[:2], 16)};{int(hexa[2:4], 16)};{int(hexa[4:], 16)}" if exact else f"5;{near}")


def paint(parts, light, exact=EXACT):
    """Parts as text with colours. Ends in the plain colours, so what is cleared after it has the screen's background."""
    out = []
    for style, text in parts:
        on = style.endswith(" on")
        style = style[:-3] if on else style
        if style == "tab":
            front, back = "on", "acc"
        else:
            front = {"": "ink", "b": "ink", "accb": "acc", "dim": "soft" if on else "dim"}.get(style, style)
            back = "pick" if on else "back"
        out.append(f"\x1b[0;{'1;' if style in ('b', 'accb', 'tab') else ''}{colour(front, light, False, exact)};{colour(back, light, True, exact)}m{text}")
    return "".join(out) + f"\x1b[0;{colour('ink', light, False, exact)};{colour('back', light, True, exact)}m"



NAMED = {"[A": "up", "[B": "down", "[C": "right", "[D": "left", "[H": "home", "[F": "end", "[1~": "home", "[4~": "end", "[3~": "delete", "[5~": "pageup", "[6~": "pagedown",
         "OA": "up", "OB": "down", "OC": "right", "OD": "left", "OH": "home", "OF": "end", "\x7f": "killword"}
CONTROL = {"\r": "enter", "\n": "enter", "\t": "tab", "\x7f": "backspace", "\x08": "backspace", "\x03": "cancel", "\x01": "home", "\x05": "end", "\x15": "killstart", "\x17": "killword", "\x0b": "killend", "\x04": "delete"}
SEQUENCE = re.compile(r"\x1b(\[[0-?]*[ -/]*[@-~]|O[A-Za-z]|\][^\x07\x1b]*(?:\x07|\x1b\\)|\x7f)")


def parse(text, final):
    """([(kind, value)], rest): the keys in `text`; rest is the start of a sequence still on its way."""
    keys = []
    while text:
        if text.startswith("\x1b[200~"):
            end = text.find("\x1b[201~")
            if end < 0:
                return keys, text
            pasted = re.sub(r"\r\n?", "\n", text[6:end]).strip("\n").replace("\t", "    ")
            keys.append(("text", re.sub(r"[\x00-\x09\x0b-\x1f\x7f]", "", pasted)))
            text = text[end + 6:]
            continue
        if text[0] == "\x1b":
            found = SEQUENCE.match(text)
            if not found:
                if not final:
                    return keys, text
                keys.append(("escape", ""))
                text = text[1:]
                continue
            body, text = found[1], text[found.end():]
            mouse = re.match(r"\[<(\d+);(\d+);(\d+)([Mm])$", body)
            colour = re.match(r"\]11;rgb:([0-9a-fA-F]+)/([0-9a-fA-F]+)/([0-9a-fA-F]+)", body)
            if mouse:
                button, x, y = int(mouse[1]), int(mouse[2]) - 1, int(mouse[3]) - 1
                if button in (64, 65):
                    keys.append(("wheel", (x, y, button == 64)))
                elif button == 0 and mouse[4] == "M":
                    keys.append(("click", (x, y)))
            elif colour:
                r, g, b = (int(c, 16) / (16 ** len(c) - 1) for c in colour.groups())
                keys.append(("background", 0.3 * r + 0.59 * g + 0.11 * b > 0.5))
            elif body in NAMED:
                keys.append((NAMED[body], ""))
            continue
        if text[0] in CONTROL:
            keys.append((CONTROL[text[0]], ""))
            text = text[1:]
        elif text[0] < " ":
            text = text[1:]
        else:
            typed = re.match(r"[^\x00-\x1f\x7f]+", text)[0]
            keys.append(("text", typed))
            text = text[len(typed):]
    return keys, ""


class Terminal:
    def __init__(self, app):
        self.app, self.fd, self.drawn, self.size = app, sys.stdin.fileno(), [], None
        self.before = termios.tcgetattr(self.fd)
        self.reader, self.writer = os.pipe()
        os.set_blocking(self.writer, False)
        app.wake, app.takeover = self.wake, self.takeover

    def wake(self, *_):
        try:
            os.write(self.writer, b".")
        except OSError:
            pass  # the pipe is full: it wakes anyway

    def put(self, text):
        data = text.encode("utf-8", "replace")
        while data:
            data = data[os.write(sys.stdout.fileno(), data):]

    def enter(self):
        tty.setraw(self.fd)
        self.put("\x1b[?1049h\x1b[?2004h\x1b[2J" + ("\x1b[?1000h\x1b[?1006h" if self.app.mouse else ""))
        self.drawn, self.mouse = [], self.app.mouse

    def leave(self):
        self.put("\x1b[0m\x1b[?1006l\x1b[?1000l\x1b[?2004l\x1b[?25h\x1b[?1049l")
        termios.tcsetattr(self.fd, termios.TCSADRAIN, self.before)

    def takeover(self, argv, pause):
        self.leave()
        try:
            code = subprocess.call(argv)
        except OSError as error:
            print(f"{argv[0]}: {error.strerror}")
            code = 1
        if pause or code:
            try:
                input("\nEnter goes back to ccaccounts ui. ")
            except (EOFError, KeyboardInterrupt):
                pass
        termios.tcflush(self.fd, termios.TCIFLUSH)
        self.enter()

    def draw(self):
        size = shutil.get_terminal_size()
        w, h = size.columns, size.lines
        out = ["\x1b[?2026h\x1b[?25l" + paint([], self.app.light)]
        if (size, self.app.light) != self.size or not self.drawn:
            self.size, self.drawn = (size, self.app.light), []
            out.append("\x1b[2J")
        if self.mouse != self.app.mouse:
            self.mouse = self.app.mouse
            out.append("\x1b[?1000h\x1b[?1006h" if self.mouse else "\x1b[?1006l\x1b[?1000l")
        if w < 50 or h < 16:
            lines, cursor = [paint([("", "This window is too small."[:w])], self.app.light)], None
        else:
            parts, cursor = self.app.render(w, h)
            lines = [paint(p, self.app.light) for p in parts]
        for y, line in enumerate(lines):
            if y >= len(self.drawn) or self.drawn[y] != line:
                out.append(f"\x1b[{y + 1};1H\x1b[K{line}")
        self.drawn = lines
        if cursor:
            out.append(f"\x1b[{cursor[0] + 1};{cursor[1] + 1}H\x1b[?25h")
        self.put("".join(out) + "\x1b[0m\x1b[?2026l")

    def run(self):
        app, held, undecoded = self.app, "", b""
        signal.signal(signal.SIGWINCH, self.wake)
        signal.signal(signal.SIGINT, lambda *_: None)  # for the commands that take over the terminal, not for this one
        for number in (signal.SIGTERM, signal.SIGHUP):
            signal.signal(number, lambda *_: sys.exit(1))
        self.enter()
        try:
            self.put("\x1b]11;?\x07")  # is the background light or dark?
            while not app.quit:
                app.tick()
                self.draw()
                # A lone Esc looks like the start of a longer key: give the rest a moment to come.
                ready, _, _ = select.select([self.fd, self.reader], [], [], 0.05 if held else 0.25 if time.time() - app.moved < 0.5 else 1)
                if self.reader in ready:
                    os.read(self.reader, 4096)
                app.settle()
                if self.fd in ready:
                    data = os.read(self.fd, 65536)
                    if not data:
                        return
                    undecoded += data
                    try:
                        held, undecoded = held + undecoded.decode("utf-8"), b""
                    except UnicodeDecodeError as error:
                        if len(undecoded) - error.start < 4:  # a letter cut in two
                            held, undecoded = held + undecoded[:error.start].decode("utf-8"), undecoded[error.start:]
                        else:
                            held, undecoded = held + undecoded.decode("utf-8", "replace"), b""
                    keys, held = parse(held, False)
                elif held and not held.startswith("\x1b[200~"):
                    keys, held = parse(held, True)
                else:
                    keys = []
                for kind, value in keys:
                    app.key(kind, value)
                    if app.quit:
                        break
        finally:
            self.leave()


def main():
    if not (sys.stdin.isatty() and sys.stdout.isatty()) or os.environ.get("TERM", "dumb") == "dumb":
        sys.exit("ccaccounts ui needs a terminal. For scripts: ccaccounts node agents --json, ccaccounts list --json")
    Terminal(App()).run()


if __name__ == "__main__":
    main()
