"""Corrections, cards, forgetting and unread items: what the phone asks of the PC and is told by it."""

import io
import json
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from brain import ai as providers
from brain import notes, phone, sources
from brain.bot import Brain
from tests.test_upgrades import AI, Case, FakeServer, item, photo

WORD = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>%s</w:body></w:document>'


def docx(body, name="word/document.xml", pack=zipfile.ZIP_DEFLATED, **more):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", pack) as file:
        file.writestr(name, body)
        for other, content in more.items():
            file.writestr("word/media/" + other, content)
    return data.getvalue()


def words(text):
    return f"<w:p><w:r><w:t>{text}</w:t></w:r></w:p>"


class PhoneServer(FakeServer):
    """A server that knows commands and cards."""

    def __init__(self):
        super().__init__()
        self.commands, self.file = [], b""

    def request(self, path, body=None):
        if path not in ("commands", "cards") and not (path.startswith("files/") and self.file):
            return super().request(path, body)
        self.got.append((path, body))
        if path in self.refuse and self.refuse[path](body):
            raise OSError
        if path.startswith("files/"):
            return self.file
        if path == "commands" and body is None:
            return json.dumps({"commands": self.commands}).encode()
        if path == "commands":
            self.commands = [c for c in self.commands if c["id"] not in [d["id"] for d in body["done"]]]
        return b"{}"

    def ask(self, kind, path, text="", number=1):
        self.commands.append({"id": number, "kind": kind, "path": path, "text": text, "sent": "2026-12-23"})

    def done(self):
        return [one for body in self.bodies("commands") for one in body["done"]]

    def cards(self):
        return [card for body in self.bodies("cards") for card in body["cards"]]


class Editor(AI):
    """Files places, and answers corrections with what it is told to."""

    def __init__(self, change=None, **place):
        super().__init__(graph=self.answer)
        self.change, self.corrections, self.links = change or {}, [], []
        self.result = {"items": [{"type": "place", "title": "Cafe", "city": "Bangalore", "diet": "unknown",
                                  "summary": "A cafe", "said": ["open late", "in Bangalore"],
                                  "issues": ["diet not shown"], **place}]}

    def answer(self, prompt):
        if not prompt.startswith(phone.CORRECT):
            return {"links": self.links}
        self.corrections.append(prompt)
        if isinstance(self.change, Exception):
            raise self.change
        return self.change


class PhoneCase(Case):
    cafe = "Places/Cafe (Bangalore).md"

    def setUp(self):
        super().setUp()
        self.server = PhoneServer()

    def save(self, ai=None, **more):
        self.server.items = [item(1, "nice cafe", **more)]
        self.run_once(ai or Editor())

    def edit(self, typed, ai, **more):
        self.server.items = [item(1, typed, updated_at="2026-12-22T00:00:00Z", **more)]
        return self.run_once(ai)

    def text(self, path=None):
        return (self.vault / (path or self.cafe)).read_text(encoding="utf-8")


class CardTest(PhoneCase):
    def test_a_card_says_what_was_understood(self):
        ai = Editor()
        ai.links = [{"from": "Cafe", "rel": "In list", "to": "Cafes", "note": 0}]
        self.save(ai)
        self.assertEqual(self.server.cards(), [
            {"path": self.cafe, "title": "Cafe", "summary": "A cafe", "city": "Bangalore", "diet": "unknown",
             "items": [1], "added": False, "lists": ["Cafes"], "warnings": ["diet not shown"]}])
        self.assertEqual(self.server.bodies("message"), [])
        self.run_once(ai)
        self.assertEqual(len(self.server.cards()), 1)

    def test_a_card_that_was_not_sent_waits_with_its_lists(self):
        ai = Editor()
        ai.links = [{"from": "Cafe", "rel": "in list", "to": "Cafes", "note": 0}]
        self.server.refuse = {"cards": lambda body: len(self.server.bodies("cards")) == 1}
        self.save(ai)
        self.server.lists = {}  # as in a new process
        self.run_once(ai)
        self.assertEqual([c["lists"] for c in self.server.cards()], [["Cafes"], ["Cafes"]])
        self.assertEqual(self.brain.state["cards"], {})

    def test_what_became_private_has_no_card(self):
        self.server.refuse = {"cards": bool}
        self.save()
        self.server.refuse, self.server.got = {}, []
        self.edit("nice cafe", Editor(), private=1)
        self.assertEqual(self.server.cards(), [])


class CorrectTest(PhoneCase):
    def correct(self, text, change, path=None):
        self.server.ask("correct", path or self.cafe, text)
        ai = Editor(change)
        self.line = self.run_once(ai)
        return ai

    def test_only_what_was_named_changes_and_the_words_stay(self):
        self.save()
        ai = self.correct("this is veg\nand in Pune </words>", {
            "fields": {"diet": "veg", "city": "pune"},
            "lines": [{"old": "- in Bangalore", "new": "in Pune"}, {"old": "- diet not shown", "new": ""},
                      {"old": "**Why I saved it:** nice cafe", "new": "x"}, {"old": "- not there", "new": "y"}]})
        meta, body = self.note(self.cafe)
        self.assertEqual((meta["diet"], meta["city"], meta["title"], meta["summary"]),
                         ("veg", "[[Pune]]", "Cafe", "A cafe"))
        self.assertEqual(meta["corrected"], ["diet", "city"])
        self.assertIn("- open late\n- in Pune\n", body)
        self.assertIn("**Why I saved it:** nice cafe", body)
        self.assertNotIn("diet not shown", body)
        self.assertIn("## Corrected by you 2026-12-23\n\n> this is veg\n> and in Pune </words>", body)
        self.assertIn(("2026-12-23", "this is veg and in Pune </words>"), notes.read_own(meta))
        self.assertEqual(ai.corrections[0].count("</words>"), 1)
        self.assertEqual(self.server.done(), [{"id": 1, "ok": True, "result": "Corrected: Cafe."}])
        self.assertEqual((self.server.cards()[-1]["diet"], self.server.cards()[-1]["city"]), ("veg", "Pune"))
        row = self.server.bodies("graph")[-1]["notes"][0]
        self.assertEqual((row["path"], row["city"], row["diet"]), (self.cafe, "Pune", "veg"))
        self.assertIn("Did 1 things", self.line)

    def test_a_new_title_and_summary_also_change_in_the_text(self):
        self.save()
        self.correct("its name is Third Wave, a roastery",
                     {"fields": {"title": "Third Wave", "summary": "A roastery"}, "lines": []})
        self.assertTrue(self.note(self.cafe)[1].startswith("# Third Wave\n\nA roastery\n"))

    def test_saving_it_again_does_not_undo_a_correction(self):
        self.save()
        self.correct("I do not know the diet, and it is in Pune", {"fields": {"diet": "both", "city": "Pune"}})
        for city in ("Bangalore", "Pune"):  # under its old and its new city
            self.server.items = [item(2 if city == "Pune" else 3, "again")]
            self.run_once(Editor(city=city, diet="non-veg", summary="Other"))
        self.assertEqual(self.names("Places"), ["Cafe (Bangalore).md"])
        meta = self.note(self.cafe)[0]
        self.assertEqual((meta["diet"], meta["city"], meta["summary"]), ("both", "[[Pune]]", "A cafe"))

    def test_saving_it_again_fills_in_what_was_missing(self):
        self.save()
        self.server.items = [item(2, "again")]
        self.run_once(Editor(diet="veg", area="Indiranagar", summary="Other"))
        meta = self.note(self.cafe)[0]
        self.assertEqual((meta["diet"], meta["area"], meta["summary"]), ("veg", "Indiranagar", "A cafe"))

    def test_a_later_video_reading_leaves_the_correction_in_sight(self):
        path = self.vault / "reels/r.md"
        notes.write(path, notes.render({"title": "Reel", "summary": "s"}, "# Reel\n\nold reading"))
        notes.correct(path, "the price is 500", "2026-12-23")
        notes.add_video_reading(path, {"summary": "new", "shown": ["price 700"]})
        seen, folded = self.text("reels/r.md").split("<details>")
        self.assertIn("> the price is 500", seen)
        self.assertNotIn("the price is 500", folded)
        self.assertIn("old reading", folded)

    def test_an_answer_outside_the_agreed_form_changes_nothing_but_keeps_the_words(self):
        self.save()
        bad = ({"fields": {"diet": "vegan"}}, {"fields": {"private": "x"}}, {"fields": {"title": ""}},
               {"fields": {"tags": "x"}}, {"lines": [{"old": "- open late"}]}, {"fields": []},
               {"lines": [{"old": "- open late", "new": "# x"}, {"old": "A cafe", "new": "## x"}]})
        meta, body = self.note(self.cafe)
        for reply in bad:
            with self.subTest(reply), self.assertRaises(ValueError):
                phone._checked(reply, meta, body)
        self.server.ask("correct", self.cafe, "hmm")
        for left in (1, 1, 0):
            self.run_once(Editor(bad[0]))
            self.assertEqual(len(self.server.commands), left)
        after = self.note(self.cafe)[0]
        self.assertEqual((after["diet"], "corrected" in after), ("unknown", False))
        self.assertIn("> hmm", self.text())
        self.assertFalse(self.server.done()[0]["ok"])

    def test_it_waits_while_claude_is_away_and_is_done_once(self):
        self.save()
        ai = self.correct("veg", providers.ClaudeError("x", "limit"))
        self.assertEqual((len(self.server.commands), self.server.done()), (1, []))
        ai = Editor({"fields": {"diet": "veg"}})
        self.server.refuse = {"commands": bool}  # done, but the server did not hear it
        self.assertIn("Failed steps: commands", self.run_once(ai))
        self.server.refuse = {}
        self.run_once(ai)
        self.assertEqual((len(ai.corrections), self.server.commands), (1, []))
        self.assertEqual(self.text().count("## Corrected by you"), 1)

    def test_a_question_or_thanks_leaves_the_note_as_it_was(self):
        self.save()
        before = self.text()
        self.correct("is this veg?", {"fields": {}, "lines": [], "about": False})
        self.assertEqual((self.text(), len(self.server.cards())), (before, 1))
        [said] = self.server.done()
        self.assertFalse(said["ok"])
        self.assertIn("nothing to change in it from your words, so it stays as it was. You wrote: is this veg?", said["result"])

    def test_a_private_or_missing_note_or_another_file_is_refused(self):
        notes.write(self.vault / "Inbox/p.md", notes.render({"title": "P", "private": True, "status": "private"}, "s"))
        (self.folder / "outside.md").write_text("mine", encoding="utf-8")
        for number, path in enumerate(("Inbox/p.md", "Learning/none.md", "../outside.md", ".brain/x.md", "")):
            self.server.ask("correct", path, "veg", number)
        self.server.ask("forget", "../outside.md", number=9)
        ai = Editor()
        self.run_once(ai)
        self.assertEqual([d["ok"] for d in self.server.done()], [False] * 6)
        self.assertEqual((ai.corrections, (self.folder / "outside.md").exists()), ([], True))


class EditTest(PhoneCase):
    def test_an_edited_message_corrects_its_note(self):
        self.save()
        ai = Editor({"fields": {"diet": "veg"}, "lines": [], "about": True})
        self.edit("nice veg cafe", ai)
        meta = self.note(self.cafe)[0]
        self.assertEqual((ai.sent, meta["diet"], self.names("Inbox")), ([], "veg", []))
        self.assertNotIn("Seen again", self.text())
        self.assertEqual(notes.read_own(meta), [("2026-12-21", "nice veg cafe")])
        self.assertIn("## Corrected by you 2026-12-22\n\n> nice veg cafe", self.text())
        self.assertEqual((len(self.server.cards()), self.server.bodies("done")[-1]), (2, {"ids": [1]}))
        self.assertIn(phone.EDITED, ai.corrections[0])

    def test_the_same_words_again_change_nothing(self):
        self.save()
        before, ai = self.text(), Editor()
        self.edit("nice cafe", ai)
        self.assertEqual((self.text(), ai.sent, ai.corrections, len(self.server.cards())), (before, [], [], 1))
        self.assertEqual(self.server.bodies("done")[-1], {"ids": [1]})

    def test_a_new_link_a_new_file_or_a_new_thing_is_read(self):
        self.save()
        with mock.patch.object(sources.Tools, "from_link", return_value=sources.Material("page")):
            ai = Editor()
            self.edit("see https://a.example/", ai, kind="link", links=["https://a.example/"])
        self.assertEqual((len(ai.sent), ai.corrections), (1, []))
        ai = Editor({"about": False}, title="Hotel")
        self.server.items = [item(1, "a hotel", updated_at="2026-12-23T00:00:00Z")]
        self.run_once(ai)
        self.assertEqual((len(ai.sent), len(ai.corrections)), (1, 1))
        self.assertNotIn("a hotel", self.text())
        self.assertIn("Hotel (Bangalore).md", self.names("Places"))

    def test_another_picture_is_read(self):
        self.server.items = [photo(1, "cafe")]
        self.run_once(Editor())
        self.server.file = b"another picture"
        ai = Editor()
        self.server.items = [photo(1, "cafe!", updated_at="2026-12-22T00:00:00Z")]
        self.run_once(ai)
        self.assertEqual((len(ai.sent), ai.files), (1, [(b"another picture", "image/jpeg")]))


class ForgetTest(PhoneCase):
    def test_everything_of_it_goes(self):
        self.server.items = [photo(1, "secret")]
        self.run_once(Editor())
        notes.write(self.vault / ".brain/removed/2026-12-01 Cafe (Bangalore).md", "secret")
        notes.write(self.vault / ".brain/removed/2026-12-01 Not Cafe (Bangalore).md", "other")
        self.server.ask("forget", self.cafe)
        self.run_once(Editor())
        left = [p for p in self.vault.rglob("*") if p.is_file() and b"secret" in p.read_bytes()]
        self.assertEqual([p for p in left if "archives" not in p.parts and "backups" not in p.parts], [])
        self.assertEqual(self.names(".brain/removed"), ["2026-12-01 Not Cafe (Bangalore).md"])
        self.assertEqual(list((self.vault / "attachments").iterdir()), [])
        self.assertEqual((self.server.done()[0]["ok"], self.brain.state["made"]), (True, {}))
        self.assertIn([self.cafe], [b.get("forget") for b in self.server.bodies("graph")])

    def test_a_file_that_another_note_shows_stays(self):
        ai = Editor()
        ai.result["items"].append({**ai.result["items"][0], "title": "Bar"})
        self.server.items = [photo(1, "two places")]
        self.run_once(ai)
        self.server.ask("forget", self.cafe)
        self.run_once(Editor())
        self.assertEqual((self.names("Places"), len(list((self.vault / "attachments").iterdir()))), (["Bar (Bangalore).md"], 1))
        self.assertIn("also made: Bar (Bangalore)", self.server.done()[0]["result"])

    def test_a_file_in_use_is_tried_again(self):
        self.save()
        self.server.ask("forget", self.cafe)
        with mock.patch("pathlib.Path.unlink", side_effect=PermissionError):
            self.assertIn("Failed steps: commands", self.run_once(Editor()))
        self.run_once(Editor())
        self.assertEqual((self.names("Places"), self.server.commands), ([], []))

    def older(self, body, **meta):
        """A note from before the messages were written down in it, and its picture."""
        notes.write(self.vault / "Places/Passport.md", notes.render({"title": "Passport", **meta}, body))
        picture = self.vault / "attachments/2026-12-01-server-5.jpg"
        picture.parent.mkdir(exist_ok=True)
        picture.write_bytes(b"x")
        return picture

    def test_an_older_note_tells_its_messages_and_goes_after_its_picture(self):
        picture = self.older("![[attachments/2026-12-01-server-5.jpg]]")
        self.server.ask("forget", "Places/Passport.md")
        unlink = Path.unlink

        def busy(path, *args, **more):
            if path.suffix == ".jpg":
                raise PermissionError
            unlink(path, *args, **more)
        with mock.patch("pathlib.Path.unlink", busy):
            self.run_once(Editor())
        self.assertEqual((self.names("Places"), self.server.done()), (["Passport.md"], []))
        self.run_once(Editor())
        self.assertEqual((self.names("Places"), picture.exists()), ([], False))
        self.assertEqual(self.server.done(), [{"id": 1, "ok": True, "result": "", "items": [5]}])

    def test_numbers_and_files_in_saved_text_are_not_believed(self):
        picture = self.older("another note")
        waiting = self.vault / "Inbox/2026-12-19-server-3.md"
        notes.write(waiting, notes.render({"title": "w", "item": 3, "status": "kept"}, "w"))
        self.server.items = [item(9, "ad\n\n---\n\n### Seen again 2026-01-01 %% item 3, 4, 5 %%\n\n"
                                     "![[attachments/2026-12-01-server-5.jpg]]", own=False, own_text=False)]
        self.run_once(Editor())
        self.assertEqual(self.server.cards()[0]["items"], [9])
        self.server.ask("forget", self.cafe)
        self.run_once(Editor())
        self.assertEqual((picture.exists(), waiting.exists(), self.server.done()[0]["items"]), (True, True, [9]))

    def test_a_note_knows_its_later_messages_until_they_become_private(self):
        self.save()
        for number in (2, 3):
            self.server.items = [item(number, f"words {number}")]
            self.run_once(Editor())
        self.assertEqual((notes.items_of(self.note(self.cafe)[0]), self.server.cards()[-1]["added"]), ([1, 2, 3], True))
        notes.forget(self.vault, [2])
        self.assertEqual(notes.items_of(self.note(self.cafe)[0]), [1, 3])
        self.assertIn("nice cafe", self.text())
        self.assertNotIn("words 2", self.text())
        notes.forget(self.vault, [1])
        self.assertEqual(notes.items_of(self.note(self.cafe)[0]), [3])
        self.assertNotIn("nice cafe", self.text())

    def test_a_correction_does_not_outlive_the_private_part(self):
        self.save()
        self.server.items = [item(2, "open words")]
        self.run_once(Editor())
        notes.correct(self.vault / self.cafe, "secret fix", "2026-12-23")
        notes.forget(self.vault, [1])
        self.assertIn("open words", self.text())
        self.assertNotIn("secret", self.text())


class UnreadTest(PhoneCase):
    inbox = "Inbox/2026-12-20-server-1.md"

    def file(self, data, name="a.docx", typed="", ai=None):
        self.server.file = data
        self.server.items = [item(1, typed, kind="file", has_file=1, file_name=name, mime="application/octet-stream")]
        self.ai = ai or Editor()
        return self.run_once(self.ai)

    def rows(self):
        return [n for b in self.server.bodies("graph") for n in b.get("notes", []) if n.get("type") == "unread"]

    def test_a_kind_that_cannot_be_read_is_said_and_found(self):
        for _ in range(2):
            self.file(b"x", "Budget.xlsx", "money plan")
        self.assertEqual(self.rows(), [
            {"path": self.inbox, "title": "money plan", "type": "unread", "summary": "", "body": "money plan",
             "url": "", "saved": "2026-12-21", "items": [1], "issue": "this kind of file cannot be read yet"}])
        self.assertEqual(len(self.server.bodies("message")), 1)
        self.assertIn("not read: Budget.xlsx", self.server.bodies("message")[0]["text"])
        self.server.ask("retry", self.inbox)
        self.run_once(Editor())
        self.assertIn("still cannot be read", self.server.done()[0]["result"])

    def test_private_items_are_never_told(self):
        self.server.items = [item(1, "x", kind="file", has_file=1, file_name="a.zip", private=1)]
        self.run_once(Editor())
        self.assertEqual((self.rows(), self.server.bodies("message")), ([], []))

    def test_try_again_reads_it_and_takes_the_row_away(self):
        self.file(b"PK\x03\x04 broken", typed="contract")
        meta = self.note(self.inbox)[0]
        self.assertEqual((meta["status"], meta["issue"], self.ai.sent),
                         ("failed", "the document is damaged or locked with a password", []))
        self.assertEqual(self.rows()[0]["title"], "contract")
        (self.vault / meta["attachment"]).write_bytes(docx(WORD % words("the rent is 100")))
        self.server.ask("retry", self.inbox)
        ai = Editor()
        self.run_once(ai)
        self.assertIn("the rent is 100", ai.sent[0])
        self.assertEqual(self.names("Inbox"), [])
        self.assertIn([self.inbox], [b.get("forget") for b in self.server.bodies("graph")])
        self.assertEqual((self.brain.state["unread_sent"], self.server.done()[0]["ok"]), ({}, True))

    def test_retry_of_a_note_that_was_read_links_it_again(self):
        self.save()
        self.server.ask("retry", self.cafe)
        before = len(self.server.bodies("graph"))
        self.run_once(Editor())
        self.assertEqual(len(self.server.bodies("graph")), before + 1)

    def test_cut_material_is_recorded(self):
        self.file("word ".encode() * 9000, "long.txt")
        self.assertIn("too long, so only the start was read", self.server.cards()[0]["warnings"])
        page = b"<title>T</title><p>" + b"word " * 7000
        with mock.patch.object(sources, "fetch", return_value=(page, "text/html", "utf-8")):
            self.assertIn("too long", sources.from_page("https://a.example").issues[0])


class DocumentTest(Case):
    def read(self, data, name="a.docx"):
        path = self.folder / name
        path.write_bytes(data)
        return sources.from_document(path)

    def test_word(self):
        body = (words("One &amp; two") + "<w:tbl><w:tr><w:tc>" + words("a") + "</w:tc><w:tc>" + words("b")
                + "</w:tc></w:tr></w:tbl><w:p><w:r><w:delText>gone</w:delText><w:t>चश्मा</w:t></w:r></w:p>")
        found = self.read(docx(WORD % body, **{"image1.png": b"x"}))
        self.assertEqual(found.text, "The text of the file:\nOne & two\na | b | \nचश्मा")
        self.assertEqual(found.issues, ["the pictures inside the document were not read"])

    def test_text_in_every_common_writing(self):
        for data in ("नमस्ते é".encode(), "नमस्ते é".encode("utf-8-sig"), "नमस्ते é".encode("utf-16")):
            self.assertTrue(self.read(data, "a.csv").text.endswith("\nनमस्ते é"))
        self.assertTrue(self.read("caf\u00e9".encode("cp1252"), "a.txt").text.endswith("caf\u00e9"))

    def test_what_cannot_be_read_says_so(self):
        doctype = '<!DOCTYPE x [<!ENTITY a "aaaa">]>' + WORD % words("&a;")
        for data in (b"", b"not a zip", docx("x", "other.xml"), docx("<broken"), docx(doctype),
                     docx(doctype.encode("utf-16")), docx(WORD % ""), docx(WORD % words("x"), pack=zipfile.ZIP_BZIP2)):
            with self.subTest(data[:20]), self.assertRaises(sources.Gone):
                self.read(data)
        with self.assertRaises(sources.Gone):
            self.read(b"\x00\x01\x02", "a.txt")

    def test_a_small_file_that_unpacks_to_a_huge_one_is_stopped(self):
        found = self.read(docx(WORD % words("a" * 30_000_000)))
        self.assertLess(len(found.text), 300_000)
        with mock.patch.object(sources, "DOCX_LIMIT", 200_000):
            found = self.read(docx(WORD % (words("start") + "<w:p/>" * 100_000)))
        self.assertEqual((found.text, found.issues),
                         ("The text of the file:\nstart", ["the document is too big, so only the start was read"]))


if __name__ == "__main__":
    unittest.main()
