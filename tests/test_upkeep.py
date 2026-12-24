"""What is sent to be linked, the tidy-up of deleted notes, and the commands doctor, update and backup."""

import contextlib
import io
import json
import subprocess
import tempfile
import unittest
import urllib.error
import urllib.parse
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from brain import ai as providers
from brain import backup, connect, doctor, notes, serve, tools, update
from brain.__main__ import main
from brain.collect import Server
from tests.test_upgrades import AI, Case, FakeServer


def topic(name, *names, kind="website"):
    return {"name": name, "kind": kind, "names": [name, *names]}


def fact(start, end, rel="in list"):
    return {"from": start, "rel": rel, "to": end}


class GraphServer(FakeServer):
    """Also knows deleted paths, archived notes and which topics were asked for."""

    def __init__(self):
        super().__init__()
        self.archived, self.answer_paths, self.asked = [], {"refused": False}, []

    def request(self, path, body=None):
        reply = json.loads(super().request(path, body))
        if path.startswith("graph?for="):
            asked = urllib.parse.parse_qs(path.split("?")[1])
            self.asked.append([w for name in ("for", "own") for w in json.loads(asked.get(name, ["[]"])[0])])
            reply["archived"] = self.archived
        elif path == "graph" and body and "paths" in body:
            reply = self.answer_paths
        return json.dumps(reply).encode()


class LinkCase(Case):
    def setUp(self):
        super().setUp()
        self.server = GraphServer()
        self.state = {}

    def write(self, name, body="text", **meta):
        path = self.vault / name
        notes.write(path, notes.render({"title": path.stem, **meta}, body))
        return path

    def connect(self, ai=None, keep_day=True):
        ai = ai or AI()
        if not keep_day:
            self.state.update(archive_checked="", paths_told="")
        connect.tell_paths(self.server, self.vault, self.state, lambda: None)
        self.result = connect.connect(self.server, self.vault, ai, self.state, lambda: None)
        return ai

    def sent(self):
        return [n for b in self.server.bodies("graph") for n in b["notes"]]

    def paths(self):
        return [b["paths"] for b in self.server.bodies("graph") if "paths" in b]


class MatchingTest(LinkCase):
    def prompt(self):
        """What Claude sees of the graph."""
        return self.connect().prompts[-1].split("Topics in the graph:")[1].split("<notes>")[0]

    def test_only_matching_topics_and_facts_and_every_list_are_sent(self):
        self.server.topics = [topic("Neil Patel", "NP Digital"), topic("Sites", "my websites", kind="list"),
                              topic("Spectacles", "chasma", "चश्मा"), topic("Growth Memo"), topic("Semrush"),
                              topic("Growth hacking", "how to grow with tricks")]
        self.server.links = [fact("Neil Patel", "Sites"), fact("Growth Memo", "Sites"), fact("Spectacles", "Lens")]
        self.write("Learning/a.md", "Neil  Patel writes about growth. See https://www.semrush.com/blog")
        seen = self.prompt()
        for expected in ("Neil Patel (website)", "Sites (list)", "Semrush (website)", "Neil Patel | in list | Sites"):
            self.assertIn(expected, seen)
        for absent in ("Spectacles", "Growth Memo", "Growth hacking"):
            self.assertNotIn(absent, seen)
        asked = self.server.asked[-1]
        self.assertLessEqual({"neil", "patel", "semrush"}, set(asked))
        self.assertNotIn("spectacles", asked)

    def test_hindi_names_match(self):
        self.server.topics = [topic("Spectacles", "चश्मा"), topic("Clock", "घड़ी")]
        self.write("Learning/a.md", "नया चश्मा लेना है")
        self.assertIn("Spectacles", seen := self.prompt())
        self.assertNotIn("Clock", seen)

    def test_part_of_a_name_is_enough_in_own_words_only(self):
        self.server.topics = [topic("Neil Patel"), topic("Neil Armstrong Museum")]
        self.write("Learning/a.md", "Neil said so")
        self.assertNotIn("Neil", self.prompt())
        self.write("Learning/b.md", "x", own=["2026-12-20: drop Neil"])
        self.assertIn("Neil Patel", self.prompt())

    def test_a_note_that_is_read_again_keeps_seeing_its_topics(self):
        path = self.write("Learning/a.md", "frames")
        self.connect(AI(graph={"notes": [{"id": 0, "topics": ["Spectacles"]}],
                               "links": [{"from": "Lens Corner", "rel": "sells", "to": "Spectacles", "note": 0}]}))
        self.assertEqual(self.state["topics"], {"Learning/a.md": ["Lens Corner", "Spectacles"]})
        self.server.topics = [topic("Spectacles"), topic("Lens Corner"), topic("Clock")]
        self.server.links = [fact("Lens Corner", "Spectacles", "sells")]
        path.write_text(path.read_text(encoding="utf-8") + "more", encoding="utf-8")
        seen = self.prompt()
        self.assertIn("Lens Corner | sells | Spectacles", seen)
        self.assertNotIn("Clock", seen)
        self.state["connected"].pop("Learning/a.md")  # as when it was made private
        path.unlink()
        self.connect()
        self.assertEqual(self.state["topics"], {})

    def test_the_address_stays_short_and_every_note_has_its_share(self):
        for n in range(5):
            self.write(f"Learning/note{n}.md", " ".join(f"चश्मा{n}x{i}" for i in range(400)), own=[f"2026-12-20: mine{n}"])
        self.connect()
        address = connect._query(list(connect.fresh(self.vault, {})), {})
        self.assertLess(len(address), 8200)
        self.assertLessEqual({f"mine{n}" for n in range(5)}, set(self.server.asked[-1]))


class CompleteTest(LinkCase):
    def complete(self, graph, body="text"):
        self.write("Learning/a.md", body)
        self.state.pop("connected", None)
        self.connect(AI(graph=graph))
        return self.sent()[-1]["links_complete"]

    def test_only_a_whole_reading_may_end_older_facts(self):
        link, about = {"from": "A", "rel": "is a", "to": "B", "note": 0}, [{"id": 0, "topics": ["A"]}]
        self.assertTrue(self.complete({"notes": about, "links": [link]}))
        self.assertTrue(self.complete({"notes": about, "links": []}))
        for case, graph in {"no answer": {}, "no links": {"notes": about}, "note not named": {"links": [link]},
                            "a link without its note": {"notes": about, "links": [link, {**link, "note": 7}]}}.items():
            with self.subTest(case):
                self.assertFalse(self.complete(graph))
        self.assertFalse(self.complete({"notes": about, "links": [link]}, "long " * 2000))


    def test_a_refused_link_makes_the_reading_incomplete(self):
        links = [{"from": n, "rel": "in list", "to": "Tools", "note": 0} for n in ("Tool A", "Tool B")]
        end = {"from": "Tool A", "rel": "in list", "to": "Tools", "note": 0, "replaced_by": "Tool B"}
        self.assertFalse(self.complete({"notes": [{"id": 0, "topics": []}], "links": links, "ends": [end]}))

    def test_a_correction_is_told_once(self):
        path = self.write("Learning/a.md")
        self.connect()
        for change in (lambda: notes.correct(path, "it is B", "2026-12-23"),
                       lambda: notes.write(path, path.read_text(encoding="utf-8") + "\nmore")):
            change()
            self.connect()
        self.assertEqual([n["corrected"] for n in self.sent()], [False, True, False])


class PathsTest(LinkCase):
    def test_once_a_day_and_after_a_deletion(self):
        self.write("Learning/a.md")
        self.write("Inbox/secret.md", status="private", private=True)
        self.connect()
        self.connect()
        self.assertEqual(self.paths(), [["Learning/a.md"]])
        self.write("Learning/b.md")
        self.connect()
        self.assertEqual(len(self.paths()), 1)
        (self.vault / "Learning/a.md").unlink()
        self.connect()
        self.connect()
        self.assertEqual(self.paths()[1:], [["Learning/b.md"]])
        self.connect(keep_day=False)
        self.assertEqual(len(self.paths()), 3)

    def test_a_note_that_comes_back_is_sent_again(self):
        path = self.write("Learning/a.md")
        self.write("Learning/b.md")
        text = path.read_text(encoding="utf-8")
        self.connect()
        path.unlink()
        self.connect()
        path.write_text(text, encoding="utf-8")
        before = len(self.sent())
        self.connect()
        self.assertEqual([n["path"] for n in self.sent()[before:]], ["Learning/a.md"])

    def test_a_refusal_is_said_once_and_linking_goes_on(self):
        self.write("Learning/a.md")
        self.server.answer_paths = {"refused": True}
        self.connect()
        self.connect(keep_day=False)
        self.assertEqual(len(self.server.replies), 1)
        self.assertIn("missing from the folder", self.server.replies[0])
        self.assertEqual([n["path"] for n in self.sent()], ["Learning/a.md"])

    def test_an_empty_folder_is_never_told(self):
        self.write("Learning/a.md").unlink()
        self.state["connected"] = {"Learning/a.md": "x"}
        self.connect()
        self.assertEqual(self.paths(), [])

    def test_archiving_and_taking_it_back_show_in_the_note(self):
        path, own = self.write("Learning/a.md", "body: x"), self.write("Learning/b.md", archived=True)
        self.server.archived = ["Learning/a.md", "../outside.md"]
        self.connect()
        self.assertIs(self.note("Learning/a.md")[0]["archived"], True)
        self.assertEqual(self.connect(keep_day=False).prompts, [])  # not linked again for that
        self.server.archived = []
        self.connect(keep_day=False)
        self.assertNotIn("archived", self.note("Learning/a.md")[0])
        self.assertIn("body: x", path.read_text(encoding="utf-8"))
        self.assertIs(notes.read(own)[0]["archived"], True)  # yours, not from Telegram


class CallsTest(unittest.TestCase):
    def test_every_call_is_counted_also_a_failed_one(self):
        ai = providers.AI([mock.Mock(complete=mock.Mock(side_effect=["one", TimeoutError()]))])
        ai.complete("x")
        with self.assertRaises(TimeoutError):
            ai.complete("x")
        self.assertEqual(len(ai.times), 2)

    def test_the_setting(self):
        self.assertEqual(providers.from_settings({}).providers[0].name, "claude")
        self.assertEqual(providers.from_settings({"ANALYZE_PROVIDER": "later"}).providers, [])
        with self.assertRaisesRegex(SystemExit, "claude"):
            providers.from_settings({"ANALYZE_PROVIDER": "gemini"})


class DoctorNodeTest(unittest.TestCase):
    def setUp(self):
        for patch in (mock.patch.object(doctor, "_run", return_value=""),
                      mock.patch.object(doctor.tools, "choose", return_value="program"),
                      mock.patch.object(doctor.shutil, "which", return_value="program")):
            patch.start()
            self.addCleanup(patch.stop)

    def checks(self, cfg):
        return [check for check in doctor.programs(cfg) if check[1] == "Node.js"]

    def test_an_owner_needs_node_for_the_server_or_updates(self):
        for kind in ("", "pc", "own", "cloudflare"):
            with self.subTest(kind=kind), mock.patch.object(serve, "_node", return_value=None) as node:
                checks = self.checks({"SERVER_KIND": kind})
                self.assertEqual(len(checks), 1)
                self.assertFalse(checks[0][0])
                self.assertIn("winget install --id OpenJS.NodeJS.LTS -e", checks[0][2])
                node.assert_called_once_with()

    def test_a_guest_does_not_need_node(self):
        for cfg in ({"guest": True}, {"SERVER_KIND": "guest"}):
            with self.subTest(cfg=cfg), mock.patch.object(serve, "_node") as node:
                self.assertEqual(self.checks(cfg), [])
                node.assert_not_called()

    def test_doctor_prints_the_node_advice_only_to_the_owner(self):
        for guest in (False, True):
            empty = lambda _: ()
            with self.subTest(guest=guest), mock.patch.object(doctor, "_guest", return_value=guest), \
                    mock.patch.multiple(doctor, settings=empty, claude=empty, servers=empty,
                                        windows_job=empty, vault=empty, backups=empty), \
                    mock.patch.object(serve, "_node", return_value=None), contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(doctor.run({}), int(not guest))
                self.assertEqual("LOOK    Node.js" in out.getvalue(), not guest)
                self.assertEqual("All is well." in out.getvalue(), guest)

    def test_node_search_passes_over_an_old_version(self):
        import os
        for candidates, expected in (({"old": "v23.9.0"}, False),
                                     ({"old": "v23.9.0", "new": "v24.0.0"}, True),
                                     ({}, False)):
            with self.subTest(candidates=candidates):
                with mock.patch.dict(os.environ, {"PATH": os.pathsep.join(candidates)}), \
                        mock.patch.object(serve.shutil, "which",
                                          side_effect=lambda name, path=None: path if path in candidates else None), \
                        mock.patch.object(serve.subprocess, "run",
                                          side_effect=lambda command, **_: subprocess.CompletedProcess(
                                              command, 0, candidates[command[0]])):
                    checks = self.checks({"SERVER_KIND": "pc"})
                self.assertEqual(len(checks), 1)
                self.assertEqual(checks[0][0], expected)


class DoctorTest(Case):
    def setUp(self):
        super().setUp()
        self.cfg = {"VAULT_DIR": str(self.vault), "SERVER_URL": "https://cf.example", "SERVER_KEY": "k",
                    "BACKUP_KEY": "x" * 20, "BACKUP_SSH": "a@b", "DATABASE_ID": "d", "VPS_SSH": "a@b",
                    "VPS_URL": "https://vps.example"}
        self.said = {"claude": '{"loggedIn": true}', "powershell": "Ready\n"}
        self.versions = mock.Mock(return_value="abc")
        self.graph = mock.Mock(return_value={})
        self.state(claude="ok")
        for patch in (mock.patch.object(doctor, "_run", lambda name, *_, **__: self.said.get(name, "")),
                      mock.patch.object(doctor, "_version", lambda url: self.versions(url)),
                      mock.patch.object(doctor.Server, "json", lambda _, path, body=None: self.graph(path)),
                      mock.patch.object(doctor.shutil, "which", lambda name: name),
                      mock.patch.object(serve, "_node", return_value="node"),
                      mock.patch.object(doctor.tools, "choose", lambda *_: "x"),
                      mock.patch.object(doctor.backup, "_openssl", lambda: "openssl"),
                      mock.patch.object(doctor.os, "name", "nt")):
            patch.start()
            self.addCleanup(patch.stop)

    def state(self, days=0, error="", **more):
        at = datetime.now(timezone.utc) - timedelta(days=days)
        notes.write(self.vault / ".brain/state.json", json.dumps(
            {"backup": {"at": f"{at:%Y-%m-%dT%H:%M:%SZ}", "error": error}, **more}))

    def look(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.code = doctor.run(self.cfg)
        return out.getvalue()

    def test_all_is_well_and_nothing_is_changed(self):
        before = {p: p.stat().st_mtime_ns for p in self.vault.rglob("*")}
        said = self.look()
        self.assertEqual((self.code, said.count("LOOK")), (0, 0), said)
        self.assertIn("All is well.", said)
        self.assertEqual({p: p.stat().st_mtime_ns for p in self.vault.rglob("*")}, before)
        self.assertEqual([c.args for c in self.graph.call_args_list], [("restore",), ("graph?for=[]",)])

    def test_a_guest_is_not_told_to_mend_what_is_the_owners(self):
        def guest(path):
            if path == "restore":
                raise urllib.error.HTTPError("", 403, "", {}, None)
            return {}
        self.graph, self.versions = guest, mock.Mock(side_effect=["abc", OSError])
        self.cfg["BACKUP_SSH"] = ""
        said = self.look()
        self.assertEqual((self.code, said.count("LOOK")), (0, 0), said)
        self.assertNotIn("Your own server", said)
        self.assertNotIn("Node.js", said)

    def test_each_problem_says_what_to_do(self):
        refused = lambda code: mock.Mock(side_effect=urllib.error.HTTPError("", code, "", {}, None))
        cases = {
            "Fill these in .env: SERVER_KEY": lambda: self.cfg.update(SERVER_KEY=""),
            "names a folder that is not there": lambda: self.cfg.update(VAULT_DIR=str(self.folder / "gone")),
            "Run `claude` and sign in": lambda: self.said.update(claude='{"loggedIn": false}'),
            "SERVER_KEY in .env is not the PC_KEY": lambda: setattr(self, "graph", refused(403)),
            "used up what it may do in one day": lambda: setattr(self, "graph", refused(429)),
            "Telegram keeps what you send for 24 hours": lambda: setattr(self, "versions", mock.Mock(side_effect=OSError)),
            "Run: node server/deploy.mjs": lambda: setattr(self, "versions", mock.Mock(side_effect=["a", "b"])),
            "vps/compose.yml up -d": lambda: setattr(self, "versions", mock.Mock(side_effect=["a", OSError])),
            'Enable-ScheduledTask "Second brain"': lambda: self.said.update(powershell="Disabled"),
            "evening.ps1": lambda: self.said.update(powershell=None),
            "The newest try failed: the disk is full": lambda: self.state(error="the disk is full"),
            "Its limit was used up": lambda: self.state(claude="limit"),
            "1 in the folder Inbox": lambda: notes.write(
                self.vault / "Inbox/a.md", notes.render({"title": "a", "status": "failed"}, "a")),
            "DATABASE_ID in .env is empty": lambda: self.cfg.update(DATABASE_ID=""),
            "Fill in VPS_URL in .env": lambda: self.cfg.update(VPS_URL=""),
            "check of claude stopped": lambda: self.said.update(claude="no json"),
        }
        for expected, cause in cases.items():
            with self.subTest(expected):
                self.doCleanups()
                self.setUp()
                cause()
                said = self.look()
                self.assertIn(expected, said)
                self.assertEqual(self.code, 1)
                self.assertIn("The password for backups", said)  # the other checks went on

    def test_a_guest_with_a_wrong_key_only_hears_of_the_key(self):
        self.graph = mock.Mock(side_effect=urllib.error.HTTPError("", 403, "", {}, None))
        for name in ("DATABASE_ID", "VPS_URL", "VPS_SSH"):
            self.cfg.pop(name)
        self.assertEqual(self.look().count("LOOK"), 1)

    def test_a_backup_too_old(self):
        self.state(days=4)
        self.assertIn("LOOK    The last backup", self.look())


class UpdateTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.compose = Path(tmp.name, update.COMPOSE)
        self.compose.parent.mkdir(parents=True)
        self.compose.write_text("image: cloudflare/cloudflared:2026.1.0\ncpus: 0.5\n", encoding="utf-8")
        Path(tmp.name, ".git").mkdir()
        self.results, self.ran = {}, []

        def run(command, **_):
            if command[1] not in ("rev-parse", "update-ref"):  # only its own marks
                self.ran.append(" ".join(command[:2]))
            return subprocess.CompletedProcess(command, *self.results.get(command[0], (0, "")))
        reply = mock.MagicMock()
        reply.__enter__.return_value = io.BytesIO(b'{"tag_name": "2026.12.2"}')
        for patch in (mock.patch.object(tools, "PROJECT", Path(tmp.name)), mock.patch("subprocess.run", run),
                      mock.patch.object(tools, "FOLDER", Path(tmp.name, "none")), mock.patch("builtins.print"),
                      mock.patch.object(update, "_program", return_value=""),  # tests/test_newest.py has it
                      mock.patch("urllib.request.urlopen", lambda *_, **__: reply)):
            patch.start()
            self.addCleanup(patch.stop)

    def test_the_tunnel_is_raised_committed_and_deployed(self):
        self.results["winget"] = (update.NOTHING_NEWER, "")
        update.run()
        self.assertEqual(self.compose.read_text(encoding="utf-8"), "image: cloudflare/cloudflared:2026.12.2\ncpus: 0.5\n")
        self.assertEqual(self.ran, ["git status", "winget upgrade", "git -c", "node server/deploy.mjs"])

    def test_a_guest_only_updates_this_pc(self):
        self.results["git"] = (0, " M brain/ai.py\n")
        update.run(guest=True)
        self.assertEqual(self.ran, ["winget upgrade"])
        self.assertIn("2026.1.0", self.compose.read_text(encoding="utf-8"))

    def test_nothing_happens_with_uncommitted_changes(self):
        self.results["git"] = (0, " M brain/ai.py\n")
        with self.assertRaisesRegex(SystemExit, "Nothing was updated"):
            update.run()
        self.assertEqual(self.ran, ["git status"])

    def test_a_failed_deploy_is_said(self):
        self.results["node"] = (1, "")
        with self.assertRaisesRegex(SystemExit, "did not finish"):
            update.run()


class GuestTest(Case):
    """What only the owner of the server may do is refused in words, and nothing else is tried."""

    def answers(self, **codes):
        def answer(_, path, body=None):
            self.asked.append(path)
            code, text = codes.get(path.split("?")[0], (200, b"{}"))
            if code != 200:
                raise urllib.error.HTTPError(path, code, "", {}, io.BytesIO(text))
            return b'{"rows": []}'
        self.asked = []
        for patch in (mock.patch("brain.collect.Server.request", answer), mock.patch("builtins.print"),
                      mock.patch.dict("os.environ", {"SERVER_URL": "http://localhost", "SERVER_KEY": "k", "VPS_URL": "", "SERVER_KIND": "", "DATABASE_ID": "",
                                                     "VAULT_DIR": str(self.vault)})):
            patch.start()
            self.addCleanup(patch.stop)

    def test_a_guest_is_told_in_words(self):
        copy = self.vault / "server.json"
        copy.write_text(json.dumps({t: [{"id": 1}] for t in backup.TABLES}), encoding="utf-8")
        for refusal in ((403, b"forbidden"), (404, b'{"error":"not found"}')):
            with self.subTest(refusal):
                self.answers(connect=refusal, restore=refusal)
                with self.assertRaisesRegex(SystemExit, "You do not need this"):
                    main(["connect"])
                self.asked.clear()
                with self.assertRaisesRegex(SystemExit, "Only the owner"):
                    main(["restore-server", str(copy)])
                self.assertEqual(self.asked, ["restore", "graph?for=[]"])
                with mock.patch.object(update, "run") as run:
                    main(["update"])
                run.assert_called_once_with(True, False)

    def test_without_the_server_nothing_is_updated_and_that_is_said(self):
        self.answers()
        with mock.patch("brain.collect.Server.request", side_effect=urllib.error.URLError("refused")), \
                mock.patch.object(update, "run") as run, self.assertRaisesRegex(SystemExit, "cannot be reached, so nothing was updated"):
            main(["update"])
        run.assert_not_called()

    def test_a_guest_at_the_limit_of_the_day_is_still_a_guest(self):
        self.answers(restore=(403, b"forbidden"), graph=(429, b"{}"))
        self.assertTrue(Server("http://localhost", "k").guest())

    def test_the_owner_and_a_wrong_key_are_not_taken_for_a_guest(self):
        self.answers(restore=(404, b'{"error":"no such table"}'))
        with mock.patch.object(update, "run") as run:
            main(["update"])
        run.assert_called_once_with(False, False)
        self.assertEqual(self.asked, ["restore"])
        self.answers(**dict.fromkeys(("connect", "restore", "graph"), (403, b"forbidden")))
        with self.assertRaises(urllib.error.HTTPError):
            main(["connect"])


class CommandsTest(Case):
    def test_fewer_old_reminders_do_not_stop_the_backup(self):
        def copy(day, table, count):
            sizes = {"notes": 30, table: count}
            with mock.patch.object(backup, "date") as today, mock.patch.object(
                    backup, "table_rows", lambda _, t: [{"id": n} for n in range(sizes.get(t, 0))]):
                today.today.return_value = day
                return backup.server_copy(mock.Mock(), self.vault / table)
        for table in ("reminders", "items"):
            copy("2026-12-01", table, 30)
        copy("2026-12-02", "reminders", 5)
        with self.assertRaises(backup.BackupError):
            copy("2026-12-02", "items", 5)

    def test_a_backup_works_with_the_server_of_the_version_before(self):
        rows = {"items": [{"id": n} for n in range(5)], "notes": [{"id": 1}]}

        def old(path):
            asked = {k: v[0] for k, v in urllib.parse.parse_qs(path.split("?")[1]).items()}
            if asked["table"] in ("claims", "memory", "reminders"):
                raise urllib.error.HTTPError(path, 404, "", {}, None)
            start = int(asked.get("offset", 0))
            return {"rows": rows.get(asked["table"], [])[start:start + 2]}
        data = json.loads(backup.server_copy(mock.Mock(json=old), self.vault).read_text(encoding="utf-8"))
        self.assertEqual((data["items"], data["notes"], data["claims"], data["memory"]),
                         (rows["items"], rows["notes"], [], []))
        copy = self.vault / "old.json"  # a copy from before these tables existed can still be sent back
        copy.write_text(json.dumps({t: rows.get(t, []) for t in backup.TABLES if t not in backup.NEW}), encoding="utf-8")
        self.assertEqual(backup.restore_server(self.server, copy), 6)

    def test_backup_and_help(self):
        env = {"SERVER_URL": "http://localhost", "SERVER_KEY": "k", "VAULT_DIR": str(self.vault)}
        with mock.patch.dict("os.environ", env), mock.patch("builtins.print"), \
                mock.patch("brain.__main__.Server", lambda *_: self.server):
            main(["backup"])
        self.assertEqual(len(list(self.vault.glob(".brain/backups/server-*.json"))), 1)
        for words in ([], ["run"], ["bridge"], ["ask"], ["restore", "only one"]):
            with self.assertRaisesRegex(SystemExit, "python -m brain COMMAND"):
                main(words)


if __name__ == "__main__":
    unittest.main()
