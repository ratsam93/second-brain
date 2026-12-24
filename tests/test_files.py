"""Photos and recordings are deleted ten days after they were sent, and only then. Their words stay."""

import json
import unittest
import urllib.error
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest import mock

from brain import backup, connect, files, notes, sources
from brain.bot import Brain
from brain.files import TEXT
from tests.test_collect import NIGHT, Claude, WholeWayCase
from tests.test_upgrades import KEY, AI, Case, FakeServer

OLD = str(date.today() - timedelta(days=12))
TODAY = str(date.today())


class ExpiringServer(FakeServer):
    """Lets go of every file it is asked about, unless told otherwise."""

    def __init__(self):
        super().__init__()
        self.gone = lambda ids: ids

    def request(self, path, body=None):
        if path == "expired":
            self.got.append((path, body))
            return json.dumps({"gone": self.gone(body["ids"])}).encode()
        return super().request(path, body)


class FilesCase(Case):
    def setUp(self):
        super().setUp()
        self.server = ExpiringServer()
        self.ai = AI(graph={"text": "Masala dosa 80\nFilter coffee 30"})
        self.brain = Brain(self.server, self.ai, self.vault)
        self.brain.tools = mock.Mock()
        self.brain.tools.from_audio.return_value = sources.Material(heard="call the plumber")
        self.state = self.brain.state

    def photo(self, number=1, day=OLD, ext="jpg", full=True, note="Learning/Menu.md", again="", **meta):
        """A photo that was filed as this note. Returns its file."""
        name = f"{day}-server-{number}.{ext}"
        file = self.vault / "attachments" / name
        file.parent.mkdir(exist_ok=True)
        file.write_bytes(b"picture")
        path = self.vault / note
        notes.write(path, notes.render({"title": path.stem, "type": "learning", "items": [number], **meta},
                                       f"# {path.stem}\n\n{'## Text in the photo' + chr(10) * 2 + 'soup' + chr(10) * 2 if full else ''}"
                                       f"![[attachments/{name}]]{again}"))
        self.state.setdefault("made", {})[str(number)] = {"paths": [note], "day": day, **({"full": True} if full else {})}
        return file

    def clean(self):
        return files.clean(self.server, self.brain)

    def asked(self):
        return [body["ids"] for body in self.server.bodies("expired")]

    def text(self, note="Learning/Menu.md"):
        return (self.vault / note).read_text(encoding="utf-8")


class DeletedTest(FilesCase):
    def test_an_old_photo_goes_and_its_note_says_so(self):
        file = self.photo(attachment=f"attachments/{OLD}-server-1.jpg", again="\n\nMy own line")
        self.assertEqual(self.clean(), 1)
        self.assertFalse(file.exists())
        self.assertIn(f"\nPhoto removed on {TODAY}.\n\nMy own line", self.text())
        self.assertNotIn("![[", self.text())
        self.assertEqual(self.note("Learning/Menu.md")[0]["attachment"], "")
        self.assertEqual((self.asked(), self.ai.prompts), ([[1]], []))
        self.assertEqual((self.clean(), len(self.asked())), (0, 1))

    def test_every_note_made_from_it_says_so_however_it_is_shown(self):
        file = self.photo(ext="ogg")
        other = self.vault / "Places/B.md"
        notes.write(other, notes.render({"title": "B", "items": [1]},
                                        f"![[{file.name}|300]] and ![x](../attachments/{file.name})"))
        self.state["made"]["1"]["paths"].append("Places/B.md")
        self.assertEqual(self.clean(), 1)
        said = f"Audio removed on {TODAY}."
        self.assertIn(said, self.text())
        self.assertEqual(notes.read(other)[1], f"{said} and {said}")

    def test_the_change_does_not_ask_claude_to_link_the_note_again(self):
        self.photo()
        connect.connect(self.server, self.vault, self.ai, self.state, lambda: None)
        self.assertEqual(list(connect.fresh(self.vault, self.state)), [])
        self.assertEqual(self.clean(), 1)
        self.assertEqual(list(connect.fresh(self.vault, self.state)), [])

    def test_it_is_deleted_from_the_tenth_day_on(self):
        nine, ten = (str(date.today() - timedelta(days=n)) for n in (9, 10))
        young = self.photo(1, nine)
        old = self.photo(2, ten, note="Learning/Two.md")
        self.assertEqual((self.clean(), self.asked()), (1, [[2]]))
        self.assertEqual((young.exists(), old.exists()), (True, False))


class StaysTest(FilesCase):
    def stays(self, file, asked=()):
        before = self.text()
        self.assertEqual(self.clean(), 0)
        self.assertTrue(file.exists())
        self.assertEqual(self.text(), before)
        self.assertEqual(self.asked(), list(asked))
        self.assertEqual(self.ai.prompts, [])  # and no AI was shown the picture

    def test_what_its_note_says(self):
        for meta in ({"status": "unread"}, {"status": "asking"}, {"status": "kept"}, {"status": "failed"},
                     {"status": "private"}, {"private": True}, {"keep": True}, {"keep": "yes"}):
            with self.subTest(meta):
                self.stays(self.photo(full=False, **meta))
                self.assertEqual(files.deletable(self.vault, self.state), {})

    def test_another_note_of_the_same_message_that_waits_or_is_private(self):
        for meta in ({"status": "unread"}, {"status": "asking"}, {"private": True}, {"keep": True}):
            with self.subTest(meta):
                file = self.photo(full=False)
                notes.write(self.vault / "Inbox" / f"{OLD}-server-1.md", notes.render({"title": "x", **meta}, "x"))
                self.stays(file)

    def test_another_page_that_uses_it(self):
        file = self.photo()
        for name, text in {"Plans/Trip.md": f"![[{file.name.upper()}]]", "Board.canvas": f'{{"file":"attachments/{file.name}"}}',
                           "Learning/Other.md": f"see {file.name}"}.items():
            with self.subTest(name):
                notes.write(self.vault / name, text)
                self.stays(file)
                (self.vault / name).unlink()
        notes.write(self.vault / ".trash/Old.md", f"![[{file.name}]]")
        self.assertEqual(self.clean(), 1)

    def test_a_message_that_was_never_filed_or_whose_note_is_gone(self):
        file = self.photo()
        for made in ({}, {"1": {"paths": []}}):
            self.state["made"] = made
            self.stays(file)
        self.photo()
        (self.vault / "Learning/Menu.md").unlink()
        self.assertEqual((self.clean(), self.asked(), file.exists()), (0, [], True))

    def test_a_note_without_its_properties(self):
        file = self.photo()
        (self.vault / "Learning/Menu.md").write_text(f"![[{file.name}]]", encoding="utf-8")
        self.stays(file)

    def test_a_page_that_cannot_be_read(self):
        file = self.photo()
        with mock.patch.object(Path, "read_text", side_effect=PermissionError):
            self.assertEqual(self.clean(), 0)
        self.assertTrue(file.exists())

    def test_other_files_and_names_that_lead_elsewhere(self):
        folder = self.vault / "attachments"
        folder.mkdir()
        names = [f"{OLD}-server-1.pdf", f"{OLD}-server-1.jpg.exe", f"{OLD}-server-x.jpg", f"{OLD}-server-01.jpg",
                 "2020-13-45-server-1.jpg", f"x{OLD}-server-1.jpg", "holiday.jpg", f"{OLD}-server-1 copy.jpg"]
        self.state["made"] = {n: {"paths": ["Learning/Menu.md"], "full": True} for n in ("1", "x", "01", "../1")}
        for name in names:
            (folder / name).write_bytes(b"x")
        notes.write(self.vault / "Learning/Menu.md", notes.render(
            {"title": "Menu", "items": [1]}, "\n".join(f"![[attachments/{n}]]" for n in names)
            + "\n![[attachments/../../outside-server-1.jpg]]"))
        self.assertEqual((self.clean(), self.asked()), (0, []))
        self.assertEqual({p.name for p in folder.iterdir()}, set(names))

    def test_a_folder_that_is_a_link(self):
        outside = self.folder / "outside"
        outside.mkdir()
        file = self.photo()
        file.replace(outside / file.name)
        file.parent.rmdir()
        try:
            file.parent.symlink_to(outside, target_is_directory=True)
        except OSError:
            import _winapi
            _winapi.CreateJunction(str(outside), str(file.parent))
        self.stays(outside / file.name)

    def test_two_files_of_one_message(self):
        file, other = self.photo(ext="png"), self.photo()
        self.stays(file)
        self.assertTrue(other.exists())


class ServerDecidesTest(FilesCase):
    def test_what_the_server_does_not_let_go_stays_and_is_asked_again_tomorrow(self):
        self.server.gone = lambda ids: []
        file = self.photo()
        before = self.text()
        self.assertEqual((self.clean(), self.clean()), (0, 0))
        self.assertEqual((self.asked(), self.text(), file.exists()), ([[1]], before, True))
        self.state["files_asked"] = {"1": "2020-01-01"}
        self.server.gone = lambda ids: ids
        self.assertEqual((self.clean(), self.state["files_asked"]), (1, {}))

    def test_a_wrong_clock_on_this_pc_deletes_nothing(self):
        file = self.photo(day=TODAY)

        class Later(date):
            @classmethod
            def today(cls):
                return cls(2090, 1, 1)
        self.server.gone = lambda ids: []  # it goes by its own clock
        with mock.patch.object(files, "date", Later):
            self.assertEqual(self.clean(), 0)
        self.assertEqual((self.asked(), file.exists()), ([[1]], True))
        self.photo(day="2090-01-01")
        self.assertEqual((self.clean(), len(self.asked())), (0, 1))  # and a clock that is behind asks for nothing

    def test_numbers_that_were_not_asked_for(self):
        kept = self.photo(1, keep=True)
        young = self.photo(2, TODAY, note="Learning/Two.md")
        old = self.photo(3, note="Learning/Three.md")
        self.server.gone = lambda ids: [1, 2, 99, "3", 3.0, True, None, "../../x"]
        self.assertEqual((self.clean(), self.asked()), (0, [[3]]))
        self.assertTrue(kept.exists() and young.exists() and old.exists())

    def test_an_answer_in_another_form(self):
        file = self.photo()
        for answer in (None, 1, {}):
            self.server.gone = lambda ids, answer=answer: answer
            try:
                self.assertEqual(self.clean(), 0)
            except TypeError:
                pass
            self.state.pop("files_asked", None)
            self.assertTrue(file.exists())

    def test_an_older_server_or_one_that_does_not_answer(self):
        file, before = self.photo(), self.text()
        for code, expected in ((404, 0), (403, 0), (500, None)):
            def refuse(path, body=None, code=code):
                raise urllib.error.HTTPError(path, code, "", {}, None)
            with mock.patch.object(self.server, "request", refuse):
                if expected is None:
                    with self.assertRaises(urllib.error.HTTPError):
                        self.clean()
                else:
                    self.assertEqual(self.clean(), expected)
            self.assertEqual((file.exists(), self.text()), (True, before))

    def test_a_note_that_is_kept_or_made_private_while_the_server_is_asked(self):
        file = self.photo()

        def meanwhile(ids):
            path = self.vault / "Learning/Menu.md"
            notes.write(path, notes.with_property(self.text(), "private", True))
            return ids
        self.server.gone = meanwhile
        self.assertEqual((self.clean(), file.exists()), (0, True))
        self.assertIn("![[", self.text())

    def test_no_more_than_two_hundred_at_once(self):
        for n in range(1, 204):
            self.photo(n, note=f"Learning/{n}.md")
        with mock.patch.object(connect, "quietly", lambda vault, state, name, change: change()):
            self.assertEqual((self.clean(), len(self.asked()[0])), (200, 200))
            self.assertEqual((self.clean(), len(self.asked()[1])), (3, 3))


class WordsTest(FilesCase):
    def test_the_words_are_saved_before_the_photo_goes(self):
        file = self.photo(full=False)
        self.server.gone = lambda ids: self.assertIn("Masala dosa 80", self.text()) or ids
        self.assertEqual(self.clean(), 1)
        self.assertIn("## Text in the photo\n\nMasala dosa 80\nFilter coffee 30\n", self.text())
        self.assertEqual((len(self.ai.prompts), file.exists()), (1, False))
        self.assertEqual((self.state["made"]["1"]["full"], "text" in self.state["made"]["1"]), (True, False))

    def test_the_words_of_a_recording(self):
        self.photo(full=False, ext="oga")
        self.assertEqual((self.clean(), self.ai.prompts), (1, []))
        self.assertIn("## What was said\n\ncall the plumber\n", self.text())

    def test_the_words_go_into_the_part_that_shows_the_photo(self):
        file = self.photo(full=False)
        notes.write(self.vault / "Learning/Menu.md", notes.render(
            {"title": "Menu", "items": [7], "later_items": [1, 8]},
            f"# Menu{notes.SEEN}{OLD} %% item 1 %%\n\n![[attachments/{file.name}]]{notes.SEEN}{OLD} %% item 8 %%\n\nlater"))
        self.assertEqual(self.clean(), 1)
        notes.forget(self.vault, [1])  # it became private
        self.assertNotIn("Masala", self.text())
        self.assertIn("later", self.text())

    def test_a_note_with_new_words_is_linked_again_so_that_they_can_be_found(self):
        self.photo(full=False)
        connect.connect(self.server, self.vault, self.ai, self.state, lambda: None)
        self.assertEqual(self.clean(), 1)
        self.assertEqual([name for name, *_ in connect.fresh(self.vault, self.state)], ["Learning/Menu.md"])

    def test_a_photo_without_words_and_a_recording_without_words(self):
        self.ai.graph = {"text": ""}
        self.photo(full=False)
        self.assertEqual(self.clean(), 1)
        self.assertNotIn("Text in the photo", self.text())
        file = self.photo(2, full=False, ext="ogg")
        self.brain.tools.from_audio.return_value = sources.Material()
        self.assertEqual((self.clean(), file.exists()), (0, True))  # it is all there is

    def test_if_the_words_cannot_be_saved_the_photo_stays_for_good(self):
        file = self.photo(full=False)
        for answer in ({}, {"text": None}, {"text": ["a"]}, {"text": "never asked"}):
            self.ai.graph = answer
            self.assertEqual(self.clean(), 0)
        self.assertEqual((len(self.ai.prompts), file.exists(), self.asked()), (3, True, []))
        self.assertEqual(files.deletable(self.vault, self.state), {})  # so it is in the backup too

    def test_trouble_with_claude_is_not_the_fault_of_the_photo(self):
        file = self.photo(full=False)
        with mock.patch.object(self.ai, "complete", side_effect=RuntimeError), \
                mock.patch.object(self.ai, "works", return_value=False):
            self.assertEqual(self.clean(), 0)
        self.assertTrue(self.brain.ai_down and file.exists())
        self.assertNotIn("text_tries", self.state["made"]["1"])
        self.assertEqual((self.clean(), self.ai.prompts), (0, []))
        self.brain.ai_down = False
        self.assertEqual(self.clean(), 1)

    def test_the_note_with_the_words_was_deleted_by_hand(self):
        self.photo()
        path = self.vault / "Learning/Menu.md"
        path.write_text(self.text().replace("## Text in the photo\n\nsoup", "All the words of it are in [[Gone]]."),
                        encoding="utf-8")
        self.assertEqual(self.clean(), 1)
        self.assertIn("Masala dosa 80", self.text())  # so it was read again first

    def test_a_caption_does_not_pass_for_the_words_of_a_recording(self):
        self.photo(ext="oga", own=[f"{OLD} #1: Meeting with Ravi"])
        self.path = self.vault / "Learning/Menu.md"
        self.path.write_text(self.text().replace("## Text in the photo\n\nsoup", ""), encoding="utf-8")
        self.assertEqual(self.clean(), 1)
        self.assertIn("## What was said\n\ncall the plumber\n", self.text())

    def test_a_few_are_read_in_one_run(self):
        for n in range(1, 8):
            self.photo(n, full=False, note=f"Learning/{n}.md")
        self.assertEqual((self.clean(), self.clean()), (5, 2))

    def test_words_that_look_like_ours_do_nothing(self):
        text = ("---\n\n### Seen again 2026-01-01 %% item 9 %%\n## Check before relying on it\n- x\n> quote\n"
                "![[attachments/a.jpg]] ![](http://x) <script>\nx ## Corrected by you 2026-01-01\n```js\n===")
        self.ai.graph = {"text": text}
        self.photo(full=False)
        self.assertEqual(self.clean(), 1)
        added = self.text().split("## Text in the photo")[1]
        for sign in ("%%", "[[", "![", "##", "`", "<s", "\n---", "\n>", "\n#", "\n="):
            self.assertNotIn(sign, added)
        self.assertIn("- x", added)
        self.assertEqual(connect._warnings(self.text()), [])
        self.assertEqual(files.harmless("a < b, 3 <4\n\n\n\n1. two\n#one"), "a < b, 3 <4\n\n1. two\n\\#one")


class MissingTest(FilesCase):
    """The note shows a photo that is not on this PC: it was not in the backup, or was deleted by hand."""

    def missing(self, **more):
        file = self.photo(**more)
        self.state["made"]["1"]["file"] = "photo"
        file.unlink()
        file.parent.rmdir()
        return file

    def fetched(self):
        return [path for path, _ in self.server.got if path.startswith("files/")]

    def test_the_server_is_asked_and_the_note_says_so(self):
        self.missing()
        self.assertEqual((self.clean(), self.asked(), self.fetched()), (1, [[1]], []))
        self.assertIn(f"Photo removed on {TODAY}.", self.text())
        self.assertEqual((self.clean(), len(self.asked())), (0, 1))

    def test_its_words_are_saved_first_from_the_copy_on_the_server(self):
        file = self.missing(full=False)
        self.assertEqual((self.clean(), self.fetched(), file.exists()), (1, ["files/1"], False))
        self.assertIn("Masala dosa 80", self.text())

    def test_the_server_has_it_no_more_or_does_not_answer(self):
        for code, count in ((500, 0), (404, 1)):
            self.missing(full=False)
            self.state.pop("files_asked", None)
            send = self.server.request

            def refuse(path, body=None, code=code):
                if path.startswith("files/"):
                    raise urllib.error.HTTPError(path, code, "", {}, None)
                return send(path, body)
            with mock.patch.object(self.server, "request", refuse):
                self.assertEqual(self.clean(), count)
            self.assertEqual("![[" in self.text(), not count)

    def test_a_young_a_kept_and_a_private_one_are_left(self):
        for more in ({"day": TODAY}, {"keep": True}, {"private": True}):
            self.missing(**more)
            self.assertEqual((self.clean(), self.asked(), self.fetched()), (0, [], []))


class CrashTest(FilesCase):
    """The PC goes off between two steps. The next run finishes the work and loses nothing."""

    def crash(self, target, name, **more):
        with mock.patch.object(target, name, side_effect=KeyboardInterrupt, **more), \
                self.assertRaises(KeyboardInterrupt):
            self.clean()
        self.brain = Brain(self.server, self.ai, self.vault)  # what was not on disk is forgotten
        self.state = self.brain.state

    def finish(self, file):
        self.assertTrue(file.exists())
        self.assertEqual(self.clean(), 1)
        self.assertFalse(file.exists())
        self.assertEqual((self.text().count("Masala"), self.text().count("Photo removed")), (1, 1))
        self.assertEqual(len(self.ai.prompts), 1)

    def test_after_reading_and_before_the_words_are_in_the_note(self):
        file = self.photo(full=False)
        self.crash(files, "_add")
        self.finish(file)

    def test_after_the_words_are_in_the_note(self):
        file, add = self.photo(full=False), files._add
        self.brain.remember()

        def then_off(*given):
            add(*given)
            raise KeyboardInterrupt
        with mock.patch.object(files, "_add", then_off), self.assertRaises(KeyboardInterrupt):
            self.clean()
        self.brain = Brain(self.server, self.ai, self.vault)
        self.state = self.brain.state
        self.finish(file)

    def test_after_the_server_let_it_go(self):
        file = self.photo(full=False)
        self.crash(files, "_say_gone")
        self.finish(file)

    def test_before_the_file_is_deleted(self):
        file = self.photo(full=False)
        self.crash(Path, "unlink")
        self.finish(file)

    def test_a_file_that_another_program_holds(self):
        file = self.photo()
        with mock.patch.object(Path, "unlink", side_effect=PermissionError):
            self.assertEqual(self.clean(), 0)
        self.assertTrue(file.exists())
        self.assertEqual((self.clean(), file.exists()), (1, False))


class InBackupTest(FilesCase):
    def saved(self, rows):
        newest = self.vault / ".brain/backups/server-2020-01-02.json"
        notes.write(newest, json.dumps({"items": rows}))
        made, missed = backup.archive(self.vault, KEY, newest, self.state)
        out = self.folder / f"out{len(list(self.folder.iterdir()))}"
        backup.restore(made, out, KEY)
        self.assertEqual(missed, 0)
        return {p.name for p in out.glob("attachments/*")}

    def row(self, number, kind="photo", **more):
        return {"id": number, "kind": kind, "private": 0, "keep": 0, **more}

    def test_only_what_will_be_deleted_is_left_out(self):
        for n, meta in enumerate(({}, {"status": "unread"}, {"status": "asking"}, {"status": "failed"},
                                  {"private": True}, {"keep": True}, {}, {}, {}, {}), 1):
            self.photo(n, TODAY, note=f"Learning/{n}.md", **meta)
        self.photo(11, TODAY, ext="pdf", note="Learning/11.md")
        self.photo(12, TODAY, ext="ogg", note="Learning/12.md")
        rows = [self.row(n) for n in range(1, 7)] + [
            self.row(7, keep=1, album="a"), self.row(8, "file"), self.row(9, private=1), self.row(10, album="a"),
            self.row(11), self.row(12, "voice")]
        self.assertEqual(self.saved(rows), {f"{TODAY}-server-{n}.{'pdf' if n == 11 else 'jpg'}" for n in range(2, 12)})

    def test_when_in_doubt_everything_is_in_it(self):
        file = self.photo(1, TODAY)
        self.assertEqual(self.saved([{"id": 1, "kind": "photo", "private": 0}]), {file.name})  # an older server
        with mock.patch.object(files, "deletable", side_effect=OSError):
            self.assertEqual(self.saved([self.row(1)]), {file.name})
        self.assertEqual(self.saved([self.row(1)]), set())


class Menu(Claude):
    def complete(self, prompt, files=()):
        return '{"text": "Soup 40"}' if prompt == TEXT else super().complete(prompt, files)


class RealServerTest(WholeWayCase):
    def test_the_server_decides_by_its_own_clock(self):
        now = int(datetime.now().timestamp())
        for number, sent in ((1, NIGHT), (2, now)):
            self.send(number, date=sent, photo=[{"file_id": f"p{number}"}], caption=f"menu {number}")
            self.sql("UPDATE items SET created_at = ?", "2026-12-02T10:00:00Z")  # as if both had come long ago
            self.run_once(Menu(f"Menu {number}"))
        self.assertEqual([p.name for p in sorted((self.vault / "attachments").iterdir())], ["2026-12-02-server-2.jpg"])
        body = notes.read(self.vault / "Learning/Menu 1.md")[1]
        self.assertIn(f"Photo removed on {TODAY}.", body)
        self.assertIn("## Text in the photo\n\nSoup 40", body)
        self.assertEqual(self.sql("SELECT id, file_gone <> '' FROM items ORDER BY id"), [(1, 1), (2, 0)])
        self.assertIn("![[attachments/2026-12-02-server-2.jpg]]", notes.read(self.vault / "Learning/Menu 2.md")[1])


if __name__ == "__main__":
    unittest.main()
