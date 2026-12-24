"""Runs the real server code (Node) and the PC side against each other."""

import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.request
from contextlib import closing
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

from brain import ai as providers
from brain import backup, connect as linking, notes, segments, sources, tools
from brain.__main__ import main
from brain.bot import Brain
from brain.collect import Server, collect
from brain.backup import server_copy
from brain.connect import connect
from brain.hourly import run

LOCAL = Path(__file__).parents[1] / "server" / "dev" / "local.js"
NODE = shutil.which("node")
HINT = "Something wrong? Reply to this message and say what."


class Reader:
    times, status = (), "ok"

    def __init__(self):
        self.seen = []

    def read(self, typed, material="", files=()):
        self.seen.append(typed)
        return {"intent": "save", "items": [{"type": "learning", "title": f"Read {typed[:9]}"}]}

    def works(self):
        return True

    def complete(self, prompt, files=(), want=str):
        return {}


@unittest.skipUnless(NODE, "needs Node 24")
class ServerCase(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.vault, self.db = Path(folder.name, "vault"), Path(folder.name, "db.sqlite")
        self.start()

    def start(self, **env):
        self.node = subprocess.Popen([NODE, str(LOCAL), "0", str(self.db)], env={**os.environ, **env},
                                     stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        self.addCleanup(self.stop, self.node)
        port = re.search(r"ready (\d+)", self.node.stdout.readline())[1]
        self.base = f"http://127.0.0.1:{port}"
        self.server = Server(self.base, "test-key")

    @staticmethod
    def stop(node):
        node.kill()
        node.wait()
        node.stdout.close()

    def send(self, number, **message):
        self.post({"message": {"message_id": number, "chat": {"id": 7}, **message}})

    def post(self, body):
        urllib.request.urlopen(urllib.request.Request(
            f"{self.base}/telegram", json.dumps(body).encode(),
            {"X-Telegram-Bot-Api-Secret-Token": "test-hook"})).read()

    def sql(self, text, *values):
        with closing(sqlite3.connect(self.db, timeout=10)) as db, db:
            return db.execute(text, values).fetchall()

    def albums_are_complete(self):
        """As if the three minutes were over in which more pictures, or words about them, can still arrive."""
        self.sql("UPDATE items SET created_at = ?", (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat())


class CollectTest(ServerCase):
    def inbox(self):
        return {n["kind"]: n for n in notes.load(self.vault) if n["path"].parent.name == "Inbox"}

    def test_items_survive_a_restart_and_arrive_once(self):
        self.send(1, text="चश्मा idea")
        self.send(2, photo=[{"file_id": "p"}], caption="menu")
        self.send(3, voice={"file_id": "v"})
        self.send(4, text="https://a.example/?utm_source=x")
        self.send(5, text="private: secret")
        self.stop(self.node)
        self.start()
        self.albums_are_complete()
        self.assertEqual(collect(self.server, self.vault), (5, 0))
        self.assertEqual(collect(self.server, self.vault), (0, 0))
        found = {(n["kind"], n["status"]) for n in notes.load(self.vault)}
        self.assertEqual(found, {("text", "unread"), ("photo", "unread"), ("voice", "unread"),
                                 ("link", "unread"), ("text", "private")})
        photo = self.inbox()["photo"]
        self.assertEqual((self.vault / photo["attachment"]).read_bytes(), b"file bytes")
        self.assertEqual(self.inbox()["link"]["url"], "https://a.example/")

    def test_a_failed_write_leaves_the_item_on_the_server(self):
        self.send(1, text="one")
        self.send(2, text="two")
        write = notes.write
        with mock.patch.object(notes, "write", side_effect=[OSError, None]):
            self.assertEqual(collect(self.server, self.vault), (1, 1))
        self.assertIs(notes.write, write)
        self.assertEqual(collect(self.server, self.vault), (1, 0))
        self.assertEqual(self.inbox()["text"]["title"], "one")

    def test_more_than_one_page(self):
        for number in range(1, 53):
            self.send(number, text=f"n{number}")
        self.assertEqual(collect(self.server, self.vault), (52, 0))

    def test_analyze_reads_and_reports_in_one_message_without_private_items(self):
        self.send(1, text="lesson")
        self.send(2, text="private: secret")
        ai = Reader()
        brain = Brain(self.server, ai, self.vault)
        self.assertIn("Read 1 of 1", run(brain, self.server, {}))
        self.assertEqual(run(brain, self.server, {}), "")
        self.assertEqual(ai.seen, ["lesson"])
        sent = json.load(urllib.request.urlopen(f"{self.base}/sent"))
        self.assertEqual([c["text"] for c in sent if c["text"] != "Saved your note."],  # that is only the receipt
                         ["Saved your note privately. No AI will read it.", "Read lesson\n\n" + HINT])

    def test_notes_are_connected_once_and_again_when_changed(self):
        notes.write(self.vault / "Learning" / "a.md", notes.render(
            {"title": "Lens shops", "type": "learning", "source": "https://a.example"},
            "Good frames\n\n## Check before relying on it\n- an advert\n\n**Source:** x"))
        notes.write(self.vault / "Inbox" / "p.md",
                    notes.render({"title": "S", "status": "private", "private": True}, "secret"))
        prompts = []

        class Links:
            def complete(self, prompt, files=(), want=str):
                prompts.append(prompt)
                return {"topics": [{"name": "Spectacles", "names": ["chasma"]}],
                        "notes": [{"id": 0, "topics": ["Spectacles"], "ask": ["same as b"]}],
                        "links": [{"from": "Lens", "rel": "sells", "to": "Spectacles", "note": 9}]}

        state = {}
        def go():
            return connect(self.server, self.vault, Links(), state, lambda: None)
        self.assertEqual([go(), go()], [(1, 0), (0, 0)])
        self.assertNotIn("secret", prompts[0])
        data = json.loads(server_copy(self.server, self.vault).read_text(encoding="utf-8"))
        self.assertEqual({(i["text"], i["ask"]) for i in data["issues"]},
                         {("an advert", 0), ("same as b", 1)})
        self.assertIn("https://a.example", self.server.json("ask", {"question": "chasma"})["answer"])
        with (self.vault / "Learning" / "a.md").open("a", encoding="utf-8") as file:
            file.write("\nmy own words\n")
        self.assertEqual(go(), (1, 0))
        self.assertIn("Spectacles (topic): chasma", prompts[1])

    def test_the_job_that_windows_starts(self):
        self.send(1, text="private: secret")
        env = {**os.environ, "SERVER_URL": self.base, "SERVER_KEY": "test-key", "ANALYZE_PROVIDER": "later",
               "VAULT_DIR": str(self.vault), "PYTHONPATH": str(LOCAL.parents[2]),
               "BACKUP_KEY": "a long test key 0123456789", "BACKUP_SSH": ""}

        def command(*words):
            return subprocess.run([sys.executable, "-m", "brain", *words], env=env, cwd=self.vault.parent,
                                  capture_output=True, encoding="utf-8")
        for _ in range(3):  # only the first run has something to do and to say
            self.assertEqual(command("analyze", "--log").returncode, 0)
        log = (self.vault / ".brain" / "analyze.log").read_text(encoding="utf-8")
        self.assertRegex(log, r"\A\d{4}-\d\d-\d\d [\d:]+ Collected 1 items\..*only on this PC\.\n\Z")
        self.assertEqual(self.server.json("items")["items"], [])
        archive = next(self.vault.glob(".brain/archives/*.sbk"))
        out = self.vault.parent / "out"
        self.assertIn("Restored", command("restore", str(archive), str(out)).stdout)
        self.assertEqual([n["status"] for n in notes.load(out)], ["private"])
        self.assertIn("not empty", command("restore", str(archive), str(out)).stderr)

    def test_connect_command(self):
        with mock.patch.dict("os.environ", SERVER_URL=self.base, SERVER_KEY="test-key"), \
                mock.patch("builtins.print"):
            main(["connect"])
        sent = json.load(urllib.request.urlopen(f"{self.base}/sent"))
        self.assertEqual(sent[0]["method"], "setWebhook")

    def test_the_key_never_travels_unprotected(self):
        with self.assertRaises(SystemExit):
            Server("http://example.com", "k")


class Claude:
    """Stands in for Claude Code itself, so everything the PC does around it is real."""

    name = "claude"

    def __init__(self, title="Note", graph=None):
        self.title, self.graph, self.down, self.prompts = title, graph or {}, "", []

    def complete(self, prompt, files=()):
        self.prompts.append(prompt)
        if self.down:
            raise providers.ClaudeError("no", self.down)
        if prompt.startswith(linking.CONNECT):
            return json.dumps(self.graph)
        if prompt.startswith(segments.SORT):
            return json.dumps({"notes": [{"note": int(n), "segment": "Ideas and personal"}
                                         for n in re.findall(r'^\{"note": (\d+)', prompt, re.M)]})
        if prompt.startswith(providers.READ):
            return json.dumps({"intent": "save", "items": [{"type": "learning", "title": self.title}]})
        return "OK"


class Model(BaseHTTPRequestHandler):
    """Stands in for the small model that words answers: it repeats the facts it was given."""

    def do_POST(self):
        prompt = json.loads(self.rfile.read(int(self.headers["Content-Length"])))["messages"][0]["content"]
        _, _, given = prompt.partition("\n\nFacts:\n")
        said = given.split("\n\nNotes:\n")[0] or "{}"
        body = json.dumps({"choices": [{"message": {"content": said}}]}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


NIGHT = int(datetime(2026, 12, 1, 20, tzinfo=timezone.utc).timestamp())  # 2 December, 01:30 in India
SENT = "2026-12-02"


class WholeWayCase(ServerCase):
    """From a Telegram message to a note, the graph and an answer, with the real server."""

    def setUp(self):
        super().setUp()
        patches = (mock.patch.object(tools, "FOLDER", self.vault.parent / "no-tools"),
                   mock.patch.object(sources.Tools, "from_link",
                                     lambda _, url, last=True: sources.Material(f"page of {url}")))
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)

    def run_once(self, claude, cfg=None):
        brain = Brain(self.server, providers.AI([claude]), self.vault)
        return run(brain, self.server, cfg or {})

    def ask(self, question):
        return self.server.json("ask", {"question": question})["answer"]

    def get(self, path):
        return urllib.request.urlopen(f"{self.base}/{path}").read()

    def told(self):
        return [c["text"] for c in json.loads(self.get("sent")) if c["method"] == "sendMessage"]


class WholeWayTest(WholeWayCase):
    def test_thirteen_links_are_found_before_and_after_reading(self):
        model = HTTPServer(("127.0.0.1", 0), Model)
        threading.Thread(target=model.serve_forever, daemon=True).start()
        self.addCleanup(model.server_close)
        self.addCleanup(model.shutdown)
        self.stop(self.node)
        self.start(LLM_URL=f"http://127.0.0.1:{model.server_port}", LLM_KEY="k", LLM_MODEL="m")
        links = [f"https://site{n}.example/" for n in range(13)]
        self.send(1, date=NIGHT, text="My marketing websites\n" + "\n".join(links))

        before = self.ask("which marketing websites")
        self.assertTrue(before.startswith(f"Saved, not read yet:\n- My marketing websites | {SENT}\n"), before)
        for link in links:
            self.assertIn(link, before)

        claude = Claude("Marketing websites", {"links": [
            {"from": f"Site {n}", "rel": "in list", "to": "Marketing websites", "note": 0,
             "since": str(datetime.now().date())} for n in range(13)]})
        self.assertIn("Read 1 of 1", self.run_once(claude))
        after = self.ask("which marketing websites")
        self.assertTrue(after.startswith("Marketing websites: 13\n"), after)
        for n, link in enumerate(links):
            self.assertIn(f". Site {n} | {SENT}", after)
            self.assertIn(f"page of {link}", claude.prompts[0])
        self.assertNotIn("not read yet", after)
        note = next(n for n in notes.load(self.vault) if n["title"] == "Marketing websites")
        self.assertEqual(note["saved"], SENT)
        self.assertEqual([link for link in links if link not in note["body"]], [])

    def test_only_typed_words_change_a_list(self):
        self.server.json("graph", {"links": [{"from": "Neil Patel", "rel": "in list", "to": "Sites",
                                              "since": "2026-11-01"}]})
        change = {"links": [{"from": "Growth Memo", "rel": "in list", "to": "Sites", "note": 0}],
                  "ends": [{"from": "Neil Patel", "rel": "in list", "to": "Sites", "note": 0,
                            "reason": "too basic", "replaced_by": "Growth Memo"}]}

        def on_list():
            return {(e["from"], e["since"]) for e in self.server.json("graph")["links"]}
        self.send(1, date=NIGHT, photo=[{"file_id": "p"}])
        self.albums_are_complete()  # so are the words that may still come after a photo
        self.run_once(Claude("Screenshot", change))
        self.assertEqual(on_list(), {("Neil Patel", "2026-11-01")})
        self.assertIn("Nothing was changed", self.sql("SELECT text FROM issues WHERE ask = 1")[0][0])

        self.send(2, date=NIGHT, text="Drop Neil Patel, use https://growthmemo.example instead")
        self.run_once(Claude("Change", change))
        self.assertEqual(on_list(), {("Growth Memo", SENT)})
        self.assertEqual(self.sql("SELECT until, reason, replaced_by FROM edges WHERE until <> ''"),
                         [(SENT, "too basic", "Growth Memo")])

    def test_a_private_album_never_reaches_the_ai(self):
        for number, captions in ((1, ("private passport", None)), (3, (None, "private passport"))):
            for n, caption in enumerate(captions):
                self.send(number + n, date=NIGHT, media_group_id=f"album{number}",
                          photo=[{"file_id": f"p{n}"}], **({"caption": caption} if caption else {}))
        claude = Claude()
        self.assertIn("Collected 0 items", self.run_once(claude))  # a late picture could still come
        self.albums_are_complete()
        self.assertIn("Collected 4 items. Read 0 of 0", self.run_once(claude))
        self.assertEqual(claude.prompts, [])
        self.assertEqual([n["status"] for n in notes.load(self.vault)], ["private"] * 4)
        self.assertNotIn("passport", self.ask("passport"))
        self.assertEqual(self.sql("SELECT DISTINCT status FROM items"), [("done",)])

    def test_making_it_private_later_takes_everything_back(self):
        self.send(1, date=NIGHT, text="clinic report")
        self.run_once(Claude("Clinic report", {"notes": [{"id": 0, "topics": ["Clinic"]}]}))
        self.assertIn("Clinic report", self.ask("clinic"))
        body = {"edited_message": {"message_id": 1, "chat": {"id": 7}, "text": "private clinic report"}}
        self.post(body)
        claude = Claude()
        self.assertNotIn("Failed steps", self.run_once(claude))
        self.assertEqual((claude.prompts, self.ask("clinic")), ([], "I found nothing saved about that."))
        self.assertEqual(self.sql("SELECT (SELECT COUNT(*) FROM notes) + (SELECT COUNT(*) FROM topics)"), [(0,)])

    def test_an_edit_while_the_pc_collects_is_not_read_in_its_old_form(self):
        self.send(1, text="bank details")
        fetch = self.server.json

        def slow(path, body=None):
            reply = fetch(path, body)
            if path == "items?joined=1&after=0" and reply["items"] and not reply["items"][0]["private"]:
                self.post({"edited_message": {"message_id": 1, "chat": {"id": 7}, "text": "private bank details"}})
            return reply
        claude = Claude()
        with mock.patch.object(self.server, "json", slow):
            self.run_once(claude)
            self.run_once(claude)
        self.assertEqual(claude.prompts, [])
        self.assertEqual([n["status"] for n in notes.load(self.vault)], ["private"])

    def test_an_album_made_private_while_the_pc_collects_is_not_read(self):
        for number, more in ((1, {"caption": "bank"}), (2, {})):
            self.send(number, media_group_id="a", photo=[{"file_id": f"p{number}"}], **more)
        self.albums_are_complete()
        private = {"edited_message": {"message_id": 2, "chat": {"id": 7}, "media_group_id": "a",
                                      "photo": [{"file_id": "p2"}], "caption": "private bank"}}
        fetch, folder = self.server.json, self.vault
        for moment in ("items?joined=1&after=0", "collected"):  # before and after the first picture was confirmed
            with self.subTest(moment):
                edited = []

                def slow(path, body=None):
                    reply = fetch(path, body)
                    if path == moment and not edited:
                        edited.append(self.post(private))
                    return reply
                claude = Claude()
                with mock.patch.object(self.server, "json", slow):
                    self.run_once(claude)
                self.assertEqual(claude.prompts, [])
                self.assertEqual([n["status"] for n in notes.load(self.vault)], ["private"] * 2)
                self.assertEqual(self.sql("SELECT DISTINCT status FROM items"), [("done",)])
            self.vault = folder.with_name("second")
            self.sql("UPDATE items SET status = 'waiting', private = 0, typed = '', raw = '{}'")

    def test_claude_signed_out_is_told_once_and_so_is_its_return(self):
        self.server.json("connect", {})
        self.send(1, text="lesson")
        receipts = len(self.told())
        claude = Claude()
        claude.down = "logged_out"
        with mock.patch.object(self.server, "json", wraps=self.server.json) as calls:
            self.assertIn("logged out", self.run_once(claude))
        reports = [c.args[1] for c in calls.call_args_list if c.args[0] == "report"]
        self.assertEqual([r["claude"] for r in reports], ["logged_out"])
        self.get("hour")
        self.assertEqual(self.told()[receipts:], [])  # it may be back within hours
        self.sql("UPDATE reports SET bad_since = ?",
                 (datetime.now(timezone.utc) - timedelta(hours=7)).isoformat())
        self.run_once(claude)
        for _ in range(2):
            self.get("hour")
        self.assertEqual(len(self.told()[receipts:]), 1, self.told())
        self.assertIn("Claude is signed out on your PC", self.told()[-1])
        claude.down = ""
        self.assertIn("Read 1 of 1", self.run_once(claude))
        for _ in range(2):
            self.get("hour")
        self.assertEqual(self.told()[receipts + 1:], ["Note\n\n" + HINT, "Claude works again on your PC."])

    def test_everything_comes_back_from_a_backup(self):
        self.send(1, date=NIGHT, text="चश्मा shop https://lens.example")
        self.send(2, date=NIGHT, photo=[{"file_id": "p"}], caption="private: card")
        self.send(3, date=NIGHT, text="which shops")
        self.send(5, date=NIGHT, text="remember that I like round glasses")
        self.send(6, date=NIGHT, text="remind me to call Raj on Friday at 5")
        key = "a long test key 0123456789"
        line = self.run_once(Claude("Lens shop", {
            "topics": [{"name": "Spectacles", "names": ["chasma", "चश्मा"]}],
            "notes": [{"id": 0, "topics": ["Spectacles"], "ask": ["keep it?"]}],
            "links": [{"from": "Lens", "rel": "sells", "to": "Spectacles", "note": 0}]}), {"BACKUP_KEY": key})
        self.assertIn("Backup made", line)
        self.send(4, text="sent after the backup")

        def tables(server):
            return {t: server.json(f"backup?table={t}&offset=0")["rows"] for t in backup.TABLES}

        def files(folder):
            # The state is written once more after the backup, to say that it worked.
            return {p.relative_to(folder).as_posix(): p.read_bytes() for p in folder.rglob("*") if p.is_file()
                    and "archives" not in p.parts and p.name not in ("run.lock", "state.json")}
        old = tables(self.server)
        self.assertEqual([t for t in old if not old[t]], [])
        answer = self.ask("chasma")
        self.assertIn("lens.example", answer)
        new_vault = self.vault.parent / "new vault"
        backup.restore(next(self.vault.glob(".brain/archives/*.sbk")), new_vault, key)
        self.assertEqual(files(new_vault), files(self.vault))
        self.assertTrue((new_vault / ".brain" / "state.json").exists())

        self.db = self.db.with_name("new.sqlite")
        self.start()
        copy = next(new_vault.glob(".brain/backups/server-*.json"))
        backup.restore_server(self.server, copy)
        old["items"] = [i for i in old["items"] if i["message_id"] != 4]
        self.assertEqual(tables(self.server), old)
        self.assertEqual(self.ask("chasma"), answer)
        self.send(4, text="life goes on")
        self.assertEqual([i["typed"] for i in self.server.json("items")["items"]], ["life goes on"])
        self.vault = new_vault
        self.assertIn("Read 1 of 1", self.run_once(Claude("Next")))
        with self.assertRaisesRegex(backup.BackupError, "not empty"):
            backup.restore_server(self.server, copy)


if __name__ == "__main__":
    unittest.main()
