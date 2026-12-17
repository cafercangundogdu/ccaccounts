#!/usr/bin/env python3
"""Tests of ui.py with a made-up ccaccounts behind it: nothing real is read or run."""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.dont_write_bytecode = True
import ui  # noqa: E402

AGENTS = [
    {"node": "local", "name": "here", "status": "busy", "kind": "interactive", "account": "shared", "cwd": "/h", "startedAt": 1000, "sessionId": "s-local", "info": {"tool": "Bash run the tests", "model": "claude-opus-5-5", "tokens": 84000}},
    {"node": "office", "id": "abc1", "name": "question \x1b[2Jğ", "state": "blocked", "account": "work", "cwd": "/w", "startedAt": 2000, "sessionId": "s-abc1", "info": {"text": "Which branch?"}},
    {"node": "office", "id": "abc2", "name": "busy one", "state": "working", "account": "work", "cwd": "/w", "startedAt": 3000, "sessionId": "s-abc2"},
    {"node": "office", "id": "abc3", "name": "old one", "state": "done", "account": "work", "cwd": "/w", "startedAt": 1500, "sessionId": "s-abc3"},
]
SETUP = {
    "default": "work", "groups": ["main", "none", "team"],
    "accounts": [{"name": "main", "command": "claude", "group": "main", "email": "a@b.c", "shared": []}, {"name": "work", "command": "claude-work", "group": "main", "email": "w@b.c", "shared": ["settings", "memory"]}],
    "items": [{"name": n, "recommended": True, "about": n} for n in ("settings", "skills", "memory")],
    "nodes": [{"name": "office", "host": "me@box", "account": "work", "folder": "~/projects"}],
}
DOCTOR = "General\n  ok      Claude Code 2.1.347\n\nwork  (/h/.claude-work, group main)\n  ok      command: claude-work\n  PROBLEM settings should be shared but it is a real file\n           Keep it separate: ccaccounts unshare work settings\n\n1 problem(s) found.\n"
USAGE = "work claude-work  w@b.c\n  Current session: 3% used · resets today\n  Current week (all models): 100% used · resets Saturday\n"
TALK = "\n".join(json.dumps(e) for e in [
    {"who": "user", "text": "hi"}, {"who": "tool", "name": "Read", "text": "/a"}, {"who": "tool", "name": "Bash", "text": "cd /x && make\nall"},
    {"who": "user", "text": "<task-notification>\n<task-id>1</task-id>\n<summary>Agent &quot;x&quot; finished</summary>\n<result>**secret**</result>\n</task-notification>"},
    {"who": "assistant", "text": "## Result\n**all done** with `make`\n\n| Where | What |\n|---|---|\n| home | a \x1b[2Jlong cell |\n\n- one\n- two"}])


class Screen(unittest.TestCase):
    def setUp(self):
        self.ran, self.taken, self.fail = [], [], set()
        self.app = ui.App(self.cli, lambda job: job())
        self.app.takeover = lambda argv, pause: self.taken.append(list(argv[1:]) or list(argv))
        self.settle()

    def cli(self, *args, timeout=0):
        self.ran.append(list(args))
        if args[:2] in self.fail:
            return False, "", "it broke"
        out = json.dumps(AGENTS) if args[:2] == ("node", "agents") else json.dumps(SETUP) if args[0] == "list" else DOCTOR if args[0] == "doctor" else USAGE if args[0] == "usage" else \
            TALK if args[:2] == ("node", "logs") else "Started on office: agent abc2 (account work)" if args[:2] == ("node", "run") else "ok"
        return args[0] != "doctor", out, "" if out[0] in "[{" else out.splitlines()[-1]

    def settle(self):
        for _ in range(4):
            self.app.moved = 0
            self.app.tick()
            self.app.settle()

    def press(self, *keys):
        for key in keys:
            self.app.key(*(key if isinstance(key, tuple) else (key, "")))
        self.settle()

    def write(self, text):
        self.press(("text", text))

    def did(self, *args):
        return list(args) in self.ran

    def see(self, w=120, h=34):
        lines, _ = self.app.render(w, h)
        self.assertEqual(len(lines), h)
        for line in lines:
            self.assertLessEqual(sum(ui.width(t) for _, t in line), w)
        return "\n".join("".join(t for _, t in line) for line in lines)

    def choose(self, name):
        names = [r["name"] for r in self.app.rows()]
        self.app.select(next(i for i, n in enumerate(names) if n.startswith(name)))
        self.settle()

    def test_every_screen_fits_every_size(self):
        for tab in range(5):
            self.app.go(tab)
            self.settle()
            for size in ((50, 16), (80, 24), (90, 20), (200, 60)):
                self.see(*size)
                self.app.line = "/"
                self.see(*size)
                self.app.line = "ğ界" * 80
                self.app.at = len(self.app.line)
                self.see(*size)
                self.app.clear()

    def test_shows_agents_and_their_conversation(self):
        self.choose("question")
        seen = self.see()
        for text in ("1 waiting for you", "◐ question ğ", "   Which branch?", "all done", "question ğ", "office"):
            self.assertIn(text, seen)
        self.assertNotIn("\x1b", seen)

    def test_a_conversation_reads_as_text(self):
        seen = self.see(160, 40)
        for text in ("› hi", "· 2 steps, last Bash: make all", '↳ Agent "x" finished', "all done with make", "Where  What", "home   a long cell", "• two"):
            self.assertIn(text, seen)
        for text in ("**", "`", "|", "<", "secret", "##"):
            self.assertNotIn(text, seen)

    def test_markdown_fits_and_loses_no_words(self):
        text = "**bold words** and `some code` in a long line with ğ界界 wide letters\n1. a numbered item that goes on\n```\nx = **kept**\n```\n| a | b |\n|---|---|\n| many words in here | and as many more here |"
        for room in (16, 20, 33, 110):
            lines = ui.markdown(text, room)
            self.assertTrue(all(sum(ui.width(t) for _, t in line) <= room for line in lines))
            words = " ".join("".join(t for _, t in line) for line in lines).split()
            for word in ("bold", "code", "letters", "numbered", "**kept**", "many"):
                self.assertIn(word, words)

    def test_old_finished_agents_take_one_line(self):
        self.app.agents += [{**self.app.agents[-1], "key": f"office/{i}", "name": f"older {i}"} for i in range(5)]
        self.assertIn("3 more finished", self.see())
        self.assertNotIn("older 4", self.see())
        spot = next(s for s in self.app.spots if s[4] == ("finished",))
        self.press(("click", (5, spot[0])))
        self.app.agents += [{**self.app.agents[-1], "key": f"office/{i}", "name": f"older {i}"} for i in range(5)]
        self.assertIn("older 4", self.see())
        self.app.finished, self.app.find = False, "older 4"
        self.assertIn("older 4", self.see())

    def test_starts_an_agent_and_keeps_the_text_if_that_fails(self):
        self.press(("text", "/model opus"), "enter", ("text", "/effort high"), "enter")
        self.write("fix -- it\nnow")
        self.press("enter")
        self.assertTrue(self.did("node", "run", "office", "--name", "fix -- it now", "--model", "opus", "--effort", "high", "--", "fix -- it\nnow"))
        self.assertEqual(self.app.row()["id"], "abc2")
        self.fail.add(("node", "run"))
        self.write("again")
        self.press("enter")
        self.assertEqual((self.app.line, self.app.note), ("again", "it broke"))

    def test_message_goes_to_background_agents_only(self):
        self.choose("here")
        self.press("tab", ("text", "main"), "enter")
        self.assertFalse(any(r[:2] == ["node", "continue"] for r in self.ran))
        self.assertEqual(self.app.line, "main")
        for name, agent in (("question", "abc1"), ("busy one", "abc2")):
            self.choose(name)
            self.app.mode, self.app.line = "reply", "main"
            self.press("enter")
            self.assertTrue(self.did("node", "continue", "office", agent, "--", "main"))

    def test_subagents_stand_under_their_session(self):
        sub = {"node": "office", "parent": "s-abc3", "name": "helper", "state": "working", "kind": "subagent", "account": "shared", "cwd": "/w", "sessionId": "agent-a1", "info": {"tool": "Bash look around"}}
        AGENTS.append(sub)
        self.addCleanup(AGENTS.remove, sub)
        self.app.next["agents"] = 0
        self.settle()
        names = [r["name"] for r in self.app.rows()]
        self.assertEqual(names.index("helper"), names.index("old one") + 1)
        self.assertIn("    ● helper", self.see())
        self.choose("helper")
        self.assertTrue(self.did("node", "logs", "office", "agent-a1", "--json"))
        self.press("enter")
        self.assertEqual(self.taken, [])
        self.app.mode, self.app.line = "reply", "hello"
        self.press("enter")
        self.assertFalse(any(r[:2] == ["node", "continue"] for r in self.ran))

    def test_stop_asks_first(self):
        self.choose("busy one")
        self.press(("text", "/stop"), "enter", ("text", "n"))
        self.assertFalse(self.did("node", "stop", "office", "abc2"))
        self.press(("text", "/stop"), "enter", ("text", "y"))
        self.assertTrue(self.did("node", "stop", "office", "abc2"))

    def test_a_paste_never_answers_or_sends(self):
        self.choose("busy one")
        self.press(("text", "/stop"), "enter", ("text", "yes please"))
        self.assertFalse(self.did("node", "stop", "office", "abc2"))
        keys, rest = ui.parse("\x1b[200~one\rtwo\x1b[201~", False)
        self.assertEqual((keys, rest), ([("text", "one\ntwo")], ""))

    def test_opens_in_the_terminal(self):
        self.choose("question")
        self.press("enter")
        self.choose("here")
        self.press("enter")
        self.assertEqual(self.taken, [["node", "attach", "office", "abc1"], ["node", "open", "local", "--dir", "/h", "--resume", "s-local", "--copy"]])

    def test_menu_completes_word_by_word(self):
        self.write("/sha")
        self.press("enter")
        self.assertEqual(self.app.line, "/share ")
        self.press("enter")
        self.assertEqual(self.app.line, "/share work ")
        self.press("down", "enter")
        self.assertTrue(self.did("share", "work", "skills"))
        self.write("/nonsense")
        self.press("enter")
        self.assertIn("No command", self.app.note)

    def test_shares_with_enter_and_asks_for_the_big_ones(self):
        self.app.go(2, "work")
        self.press("enter", "enter")
        self.assertTrue(self.did("unshare", "work", "settings"))
        self.press("down", "down", "enter")
        self.assertFalse(self.did("unshare", "work", "memory"))
        self.press(("text", "y"))
        self.assertTrue(self.did("unshare", "work", "memory"))

    def test_removals_ask_first(self):
        for line, command in (("/remove work", ["remove", "work"]), ("/node remove office", ["node", "remove", "office"])):
            self.write(line)
            self.press("enter")
            self.assertNotIn(command, self.ran)
            self.press(("text", "y"))
            self.assertIn(command, self.ran)

    def test_usage_and_health(self):
        self.app.go(3, "work")
        self.settle()
        self.assertIn("100%", self.see())
        self.app.go(4)
        self.settle()
        self.app.go(4, "work")
        self.assertIn("settings should be shared", self.see())
        self.press("enter")
        self.assertTrue(self.did("doctor", "--fix"))

    def test_mouse(self):
        self.see()
        spot = next(s for s in self.app.spots if s[4] == ("tab", 1))
        self.press(("click", (spot[2] + 1, 0)))
        self.assertEqual(self.app.tab, 1)
        self.see()
        self.press(("click", (3, 4)))
        self.assertEqual(self.app.row()["name"], "office")

    def test_cursor_is_in_the_input(self):
        self.write("ğ界a")
        lines, (y, x) = self.app.render(100, 30)
        row = "".join(t for _, t in lines[y])
        self.assertTrue(row.startswith("│ › ğ界a "))
        self.assertEqual(x, 8)
        click = next(s for s in self.app.spots if s[4] == ("mode", "reply"))
        self.assertIn("message to", "".join(t for _, t in lines[click[0]]))

    def test_every_style_has_a_colour(self):
        for tab in range(5):
            self.app.go(tab)
            self.settle()
            for light in (None, True, False):
                for exact in (True, False):
                    for line in self.app.render(120, 34)[0]:
                        self.assertIn("".join(t for _, t in line), ui.re.sub(r"\x1b\[[0-9;]*m", "", ui.paint(line, light, exact)))

    def test_keys(self):
        keys, rest = ui.parse("a\x1b[A\x1bOB\x1b[<0;5;6M\x1b[<64;1;1M\x1b]11;rgb:ffff/ffff/ffff\x07\r\x1b[", False)
        self.assertEqual([k[0] for k in keys], ["text", "up", "down", "click", "wheel", "background", "enter"])
        self.assertEqual(rest, "\x1b[")
        self.assertEqual(ui.parse("\x1b", True)[0], [("escape", "")])


if __name__ == "__main__":
    unittest.main()
