"""Everything together: Telegram, the real local server, the PC's run, the app and the door for Claude.
Only Telegram and Claude are stand-ins, and there is no model to word an answer."""

import json
import re
import sqlite3
import unittest
import urllib.error
import urllib.parse
import urllib.request
from contextlib import closing
from pathlib import Path

from brain import ai as providers
from brain import backup, connect, notes, phone
from brain.collect import Server
from tests.test_collect import NIGHT, SENT, Claude, WholeWayCase
from tests.test_phone import WORD, docx, words


class Reader(Claude):
    """Files what it is told to, by the words in the message."""

    def __init__(self, items=None, graph=None, fix=None):
        super().__init__(graph=graph)
        self.items, self.fix = items or {}, fix or {}

    def complete(self, prompt, files=()):
        if prompt.startswith(providers.READ):
            self.prompts.append(prompt)
            typed = prompt.split("typed words: ", 1)[1]
            return json.dumps({"intent": "save", "items": [i for word, i in self.items.items() if word in typed]})
        if prompt.startswith(phone.CORRECT):
            self.prompts.append(prompt)
            return json.dumps(self.fix)
        return super().complete(prompt, files)


def cafe(title="Cafe Lotus", **more):
    return {"type": "place", "title": title, "city": "Jaipur", "diet": "unknown", "summary": "Good momos", **more}


class WholeBase(WholeWayCase):
    def call(self, path, body, **headers):
        """(status, text) of any route."""
        request = urllib.request.Request(f"{self.base}/{path}", None if body is None else json.dumps(body).encode(),
                                         {"content-type": "application/json", **headers})
        try:
            with urllib.request.urlopen(request) as reply:
                return reply.status, reply.read().decode()
        except urllib.error.HTTPError as error:
            with error:
                return error.code, error.read().decode()

    def app(self, name, **asked):
        return self.call(f"app/api/{name}", asked, authorization=f"tma {self.get('opened').decode()}")[1]

    def mcp(self, tool, **asked):
        return self.call("mcp", {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                 "params": {"name": tool, "arguments": asked}}, authorization="Bearer test-mcp")[1]

    def message(self, words):
        """(number, message) of the newest one from the bot that holds these words."""
        sent = list(enumerate(json.loads(self.get("sent")), 1001))
        return next((n, m) for n, m in reversed(sent) if m["method"] == "sendMessage" and words in m["text"])

    def press(self, data, number):
        self.post({"callback_query": {"id": "1", "from": {"id": 7}, "data": data,
                                      "message": {"message_id": number, "chat": {"id": 7}}}})

    def reply(self, number, to, text):
        self.send(number, date=NIGHT, text=text, reply_to_message={"message_id": to})


class WholeTest(WholeBase):
    def test_this_is_veg_holds_after_the_note_is_read_again(self):
        self.send(1, date=NIGHT, text="lotus has good momos")
        self.run_once(Reader({"lotus": cafe()}))
        question = "all veg places in Jaipur"
        self.assertIn("nothing", self.ask(question))
        number, card = self.message("Cafe Lotus")
        self.assertNotIn("Food", card["text"])

        self.reply(2, number, "this is veg")
        self.assertEqual(self.sql("SELECT COUNT(*) FROM items"), [(1,)])  # an answer to a card is not a new note
        self.run_once(Reader(fix={"fields": {"diet": "veg"}}))
        self.assertTrue(self.ask(question).startswith("Places (Jaipur, veg): 1\n1. Cafe Lotus"), self.ask(question))
        self.assertIn("Food: veg", self.message("Cafe Lotus")[1]["text"])
        self.assertIn('"total":1', self.app("search", city="Jaipur", diet="veg"))
        self.assertNotIn("Cafe Lotus", self.ask("all non-veg places in Jaipur"))

        self.send(3, date=NIGHT, text="lotus again")
        self.run_once(Reader({"lotus": cafe(diet="non-veg")}))
        self.assertEqual(len(list(self.vault.glob("Places/*.md"))), 1)
        self.assertIn("1. Cafe Lotus", self.ask(question))
        self.assertNotIn("Cafe Lotus", self.ask("all non-veg places in Jaipur"))

    def test_what_was_taken_back_is_found_again_once_it_is_saved_again(self):
        self.send(1, date=NIGHT, text="lotus")
        self.run_once(Reader({"lotus": cafe()}))
        self.press("card:archive", self.message("Cafe Lotus")[0])
        self.assertIn("nothing", self.ask("all places in Jaipur"))
        self.send(2, date=NIGHT, text="lotus again, want to go")
        self.run_once(Reader({"lotus": cafe()}))
        self.assertIn("Added to a note", self.message("Cafe Lotus")[1]["text"])
        self.assertIn("1. Cafe Lotus", self.ask("all places in Jaipur"))

    def test_a_note_deleted_in_obsidian_is_no_longer_in_answers(self):
        self.send(1, date=NIGHT, text="lotus")
        self.send(2, date=NIGHT, text="tulip")
        self.run_once(Reader({"lotus": cafe(), "tulip": cafe("Cafe Tulip")}))
        self.assertIn("Places (Jaipur): 2", self.ask("all places in Jaipur"))
        path = next(self.vault.glob("Places/Cafe Lotus*.md"))
        text = path.read_text(encoding="utf-8")
        path.unlink()
        self.run_once(Reader())
        for question in ("all places in Jaipur", "momos in Jaipur", "lotus"):
            self.assertNotIn("Lotus", self.ask(question), question)
        self.assertIn("Tulip", self.ask("all places in Jaipur"))
        path.write_text(text, encoding="utf-8")
        self.run_once(Reader())
        self.assertIn("Places (Jaipur): 2", self.ask("all places in Jaipur"))

    def test_forget_leaves_nothing_anywhere(self):
        self.send(1, date=NIGHT, photo=[{"file_id": "p"}], caption="lotus has good momos")
        self.send(2, date=NIGHT, text="tulip")
        links = {"notes": [{"id": n, "topics": ["Cafe Lotus"] if n == 0 else []} for n in range(2)],
                 "topics": [{"name": "Cafe Lotus", "names": ["lotus cafe"]}],
                 "links": [{"from": "Cafe Lotus", "rel": "in list", "to": "Lotus list", "note": 0}]}
        claude = Reader({"lotus": cafe(), "tulip": {**cafe("Cafe Tulip"), "summary": "Tea"}}, links)
        self.albums_are_complete()
        self.run_once(claude)
        self.assertEqual((len(list(self.vault.glob("attachments/*"))), len(json.loads(self.get("files")))), (1, 1))
        self.send(3, date=NIGHT, text="? all places in Jaipur")
        self.assertIn("Cafe Lotus", self.told()[-1])
        path = next(self.vault.glob("Places/Cafe Lotus*.md")).relative_to(self.vault).as_posix()

        def everything():
            """What every way to look at the server gives."""
            pc = ["items", "commands", "graph", "graph?for=" + urllib.parse.quote('["cafe","lotus","list"]'), "asked",
                  *(f"backup?table={t}" for t in backup.TABLES)]
            seen = {p: self.call(f"pc/{p}", None, authorization="Bearer test-key")[1] for p in pc}
            for question in ("lotus", "momos in Jaipur", "all places in Jaipur", "show my lists", "all my notes"):
                seen[question] = self.ask(question).replace(f"({question})", "")
            for name, asked in {"start": {}, "search": {"words": "momos"}, "list": {"key": "lotus list"},
                                "note": {"path": path}, "issues": {}}.items():
                seen[f"app {name}"] = self.app(name, **asked)
            for name, asked in {"search": {"words": "momos"}, "get_note": {"path": path},
                                "list_with_history": {}, "open_issues": {}}.items():
                seen[f"mcp {name}"] = self.mcp(name, **asked)
            return {name: text for name, text in seen.items() if re.search("lotus|momos", text, re.I)}
        self.assertGreater(len(everything()), 15)

        self.reply(4, self.message("Good momos")[0], "please forget this")
        self.press("card:sure", self.message("for good?")[0])
        # At once at the server. Only the order for the PC still names it, because the PC has to find the file.
        self.assertEqual(set(everything()), {"commands"})
        self.assertEqual(json.loads(self.get("files")), [])
        self.assertEqual(self.call("pc/files/1", None, authorization="Bearer test-key")[0], 404)
        self.run_once(claude)
        self.assertEqual(everything(), {})
        with closing(sqlite3.connect(self.db)) as db:
            self.assertNotRegex("\n".join(db.iterdump()), "(?i)lotus|momos")
        left = [p for p in self.vault.rglob("*") if p.is_file() and "backups" not in p.parts
                and re.search(rb"(?i)lotus|momos", p.name.encode() + p.read_bytes())]
        self.assertEqual((left, list(self.vault.glob("attachments/*"))), ([], []))
        self.assertTrue(any(self.vault.glob("Topics/*.md")))  # the pages for Obsidian were made too
        self.assertIn("Tulip", self.ask("all places in Jaipur"))

    def test_all_thirteen_websites_are_listed_and_counted_without_a_model(self):
        self.send(1, date=NIGHT, text="My marketing websites\n" + "\n".join(f"https://site{n}.example/" for n in range(13)))
        self.run_once(Claude("Marketing websites", {
            "topics": [{"name": "Marketing websites", "kind": "list"}],
            "links": [{"from": f"Site {n}", "rel": "in list", "to": "Marketing websites", "note": 0} for n in range(13)]}))
        for number, question in enumerate(("How many marketing websites have I saved?", "list all my websites",
                                           "meri marketing websites dikhao"), 2):
            self.send(number, text=question)
            said = self.told()[-1]
            self.assertTrue(said.startswith("Marketing websites: 13\n"), said)
            self.assertEqual(len(re.findall(rf"^\d+\. Site \d+ \| {SENT}", said, re.M)), 13, said)
        self.assertEqual(len(json.loads(self.app("list", key="marketing websites"))["current"]), 13)
        self.assertEqual(self.mcp("list_with_history", list="Marketing websites").count("Site "), 13)

    def test_undo_after_archive(self):
        self.send(1, date=NIGHT, text="lotus")
        self.run_once(Reader({"lotus": cafe()}, {"links": [
            {"from": "Cafe Lotus", "rel": "in list", "to": "Cafes", "note": 0}]}))
        number = self.message("Cafe Lotus")[0]
        self.press("card:archive", number)
        for question in ("all places in Jaipur", "lotus"):
            self.assertNotIn("Cafe Lotus", self.ask(question))
        self.assertIn('"current":[]', self.app("list", key="cafes"))
        self.run_once(Reader())  # a run in between must not bring it back by itself
        self.assertNotIn("Cafe Lotus", self.ask("all places in Jaipur"))
        self.press("card:restore", number)
        self.assertIn("1. Cafe Lotus", self.ask("all places in Jaipur"))
        self.assertIn("Cafe Lotus", self.app("list", key="cafes"))

    def test_a_file_that_cannot_be_read_is_found_and_tried_again(self):
        self.send(1, date=NIGHT, caption="rent contract", document={
            "file_id": "d", "file_name": "contract.docx", "mime_type": "application/octet-stream"})
        self.albums_are_complete()
        self.run_once(Reader())
        self.assertIn("rent contract (saved, not read)", self.ask("contract"))
        self.assertIn("saved, not read", self.ask("all my notes"))
        self.assertIn('"type":"unread"', self.app("search", words="contract"))
        self.assertIn("damaged", self.app("issues"))
        status = json.loads(self.call("telegram", {"message": {"message_id": 2, "chat": {"id": 7}, "text": "/status"}},
                                      **{"X-Telegram-Bot-Api-Secret-Token": "test-hook"})[1])
        self.assertIn("could not be read: 1", status["text"])

        next(self.vault.glob("attachments/*")).write_bytes(docx(WORD % words("the rent is 100")))
        self.press(status["reply_markup"]["inline_keyboard"][0][0]["callback_data"], 1)
        claude = Reader({"contract": {"type": "note", "title": "Rent contract 2026", "summary": "100 a month"}})
        self.assertIn("Read 1 of 1", self.run_once(claude))
        self.assertIn("the rent is 100", claude.prompts[0])
        self.assertIn("Rent contract 2026", self.ask("contract"))
        self.assertNotIn("not read", self.ask("contract"))
        self.assertIn('"total":1', self.app("search", words="contract"))

    def test_a_guest_uses_their_own_pc_beside_the_owner(self):
        def say(chat, text):
            answer = self.call("telegram", {"message": {"message_id": next(numbers), "chat": {"id": chat}, "text": text}}, **hook)[1]
            return json.loads(answer) if answer.startswith("{") else {}

        def key(command, chat=8):
            return re.search(r"^(?:SERVER_KEY=)?([\w-]{43})$", say(chat, command)["text"], re.M)[1]

        numbers, hook = iter(range(1, 100)), {"X-Telegram-Bot-Api-Secret-Token": "test-hook"}
        self.send(90, date=NIGHT, text="lotus")
        self.run_once(Reader({"lotus": cafe()}))
        kept = self.sql("SELECT * FROM notes WHERE user_id = '7'")

        say(8, "/start " + say(7, "/invite Ravi")["text"].split("?start=")[1])
        self.post({"callback_query": {"id": "1", "from": {"id": 8}, "data": "agree"}})
        say(8, "lotus")
        owner, vault = self.server, self.vault
        self.server, self.vault = Server(self.base, key("/connect")), vault.parent / "guest"
        self.assertTrue(self.server.guest())
        self.assertFalse(owner.guest())
        # The same words, another note at the same path.
        claude = Reader({"lotus": cafe(summary="Ravi's own lotus", diet="veg")}, fix={"fields": {"city": "Pune"}})
        self.assertIn("Read 1 of 1", self.run_once(claude, {"BACKUP_KEY": "k" * 40}))
        path = "Places/Cafe Lotus"
        self.assertEqual([len(list(v.glob(f"{path}*.md"))) for v in (vault, self.vault)], [1, 1])
        number, card = self.message("Cafe Lotus")
        self.assertEqual(card["chat_id"], "8")
        self.call("telegram", {"message": {"message_id": 80, "chat": {"id": 8}, "text": "wrong city, it is Pune",
                                           "reply_to_message": {"message_id": number}}}, **hook)
        self.run_once(claude)
        self.assertIn("1. Cafe Lotus", self.ask("all veg places in Pune"))
        self.assertNotIn("Cafe Lotus", self.ask("all places in Jaipur"))
        copies = list(self.vault.glob(".brain/backups/server-*.json"))
        self.assertEqual({i["user_id"] for i in json.loads(copies[0].read_text(encoding="utf-8"))["items"]}, {"8"})
        self.assertEqual(self.sql("SELECT * FROM notes WHERE user_id = '7'"), kept)

        # Whoever left and was invited again starts with an empty server. The PC sends its notes again.
        def leave():
            say(8, "/deleteme")
            self.post({"callback_query": {"id": "1", "from": {"id": 8}, "data": "me:sure"}})
        leave()
        say(8, "/start " + say(7, "/invite Ravi")["text"].split("?start=")[1])
        self.post({"callback_query": {"id": "1", "from": {"id": 8}, "data": "agree"}})
        self.server = Server(self.base, key("/connect"))
        self.assertNotIn("Cafe Lotus", self.ask("all veg places in Pune"))
        state = self.vault / ".brain/state.json"
        notes.write(state, json.dumps({**json.loads(state.read_text(encoding="utf-8")), "backup": {}}))  # the next day
        self.run_once(claude)
        self.run_once(claude)
        self.assertIn("1. Cafe Lotus", self.ask("all veg places in Pune"))

        leave()
        with self.assertRaises(urllib.error.HTTPError) as refused:
            self.server.json("commands")
        refused.exception.close()
        self.assertEqual(refused.exception.code, 403)
        self.assertEqual(self.sql("SELECT * FROM notes"), kept)
        self.server = owner
        self.assertIn("1. Cafe Lotus", self.ask("all places in Jaipur"))


if __name__ == "__main__":
    unittest.main()
