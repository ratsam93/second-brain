"""The pages for Obsidian: made from the graph, never over something a person wrote."""

import json
import os
import re
import tempfile
import unittest
from pathlib import Path

from brain import collect, connect, notes, obsidian
from tests.test_upgrades import AI, Case, FakeServer, item

NOTE = "Learning/Seeing.md"
ENDED = {"until": "2026-12-05", "reason": "Too basic", "replaced_by": "Good Site"}


class PagesTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.vault, self.state, self.server = Path(tmp.name), {}, FakeServer()
        self.save(NOTE, "Eyes")
        self.save("Learning/Sites.md", "Sites")
        self.topic("Spectacles", "chasma", "चश्मा", "glasses")
        self.topic("Eyes")
        self.topic("Marketing sites", kind="list")
        self.topic("Good Site")
        self.topic("Old Site")
        self.facts, self.mentions, self.issues = [], [(NOTE, "Eyes")], []
        self.fact("Spectacles", "used for", "Eyes", NOTE)
        self.fact("Good Site", "in list", "Marketing sites", "Learning/Sites.md")
        self.fact("Old Site", "in list", "Marketing sites", "Learning/Sites.md", **ENDED)

    def save(self, path, title, body="", **meta):
        meta = {"title": title, "type": "learning", "saved": "2026-12-01", **meta}
        notes.write(self.vault / path, notes.render(meta, body))

    def topic(self, name, *names, kind="subject", about="a thing"):
        self.server.topics.append({"name": name, "kind": kind, "about": about, "names": [name, *names]})

    def fact(self, a, rel, b, note, **ended):
        self.facts.append({"from": a, "rel": rel, "to": b, "note": note, "since": "2026-12-01",
                           "until": "", "reason": "", "replaced_by": "", **ended})

    def tables(self):
        paths = sorted({f["note"] for f in self.facts} | {n for n, _ in self.mentions} | {n for n, *_ in self.issues})
        names = [t["name"] for t in self.server.topics]
        return {
            "notes": [{"id": i, "path": p} for i, p in enumerate(paths)],
            "topics": [{"id": i, **t} for i, t in enumerate(self.server.topics)],
            "names": [{"topic_id": i, "name": n} for i, t in enumerate(self.server.topics) for n in t["names"]],
            "mentions": [{"note_id": paths.index(n), "topic_id": names.index(t)} for n, t in self.mentions],
            "edges": [{**f, "from_id": names.index(f["from"]), "to_id": names.index(f["to"]),
                       "note_id": paths.index(f["note"])} for f in self.facts],
            "issues": [{"note_id": paths.index(n), "text": text, "ask": ask, "status": status}
                       for n, text, ask, status in self.issues]}

    def copy(self):
        """The day's copy of the server, as backup.py writes it."""
        notes.write(self.vault / ".brain/backups/server-2026-12-20.json", json.dumps(self.tables()))

    def update(self, copy=True):
        if copy:
            self.copy()
        self.server.tables = self.tables()
        self.state.pop("obsidian", None)
        return obsidian.update(self.server, self.vault, self.state, lambda: None)

    def text(self, path):
        return (self.vault / path).read_text(encoding="utf-8")

    def made(self, folder):
        return sorted(p.name for p in (self.vault / folder).glob("*.md"))

    def test_a_topic_is_found_by_its_other_names_and_links_to_its_notes(self):
        self.update()
        page = self.text("Topics/Spectacles.md")
        self.assertEqual(notes.parse(page)[0], {"generated": True, "kind": "subject",
                                                "aliases": ["chasma", "glasses", "चश्मा"]})
        self.assertIn("**Used for:** [[Topics/Eyes.md|Eyes]] (noted 2026-12-01)", page)
        self.assertIn("[[Learning/Seeing.md|Eyes]]", page)

    def test_a_list_shows_what_is_in_it_and_what_no_longer_is(self):
        self.update()
        now, before = self.text("Lists/Marketing sites.md").split("## No longer in this list")
        self.assertIn("| Good Site | a thing | 2026-12-01 | [[Learning/Sites.md\\|Sites]] |", now)
        self.assertNotIn("Old Site", now)
        self.assertIn("| Old Site | 2026-12-01 | 2026-12-05 | Too basic | Good Site |", before)
        # In one list and in one note: the list says it all.
        self.assertEqual(self.made("Topics"), ["Eyes.md", "Spectacles.md"])

    def test_a_change_of_today_shows_before_the_next_copy(self):
        self.copy()
        self.facts[1]["until"] = "2026-12-20"
        self.topic("New Site")
        self.fact("New Site", "in list", "Marketing sites", "")
        self.save("Learning/Today.md", "About Eyes")
        self.update(copy=False)
        now, before = self.text("Lists/Marketing sites.md").split("## No longer in this list")
        self.assertIn("New Site", now)
        self.assertIn("| Good Site | 2026-12-01 | 2026-12-20 |", before)
        self.assertIn("[[Learning/Today.md|About Eyes]]", self.text("Topics/Eyes.md"))

    def test_names_that_clash_get_pages_of_their_own(self):
        self.save("concepts/Eyes.md", "Eyes")
        for name in ("eyes?", "CON", "A/B: test", "x" * 300):
            self.topic(name)
            self.fact(name, "used for", "Spectacles", NOTE)
        self.update()
        self.assertEqual(self.made("Topics"), ["A B test.md", "Eyes (topic).md", "Spectacles.md", "_CON.md",
                                               "eyes (topic 2).md", "x" * 80 + ".md"])
        self.assertIn("[[Topics/Eyes (topic).md|Eyes]]", self.text("Topics/Spectacles.md"))

    def test_saved_text_cannot_break_a_page(self):
        bad = 'x"]]\n---\nevil: 1 | a %% b [[Home]] `c` <b> #tag \x00\x85\u2028\ud800'
        self.topic(bad, bad + "2", about=bad)
        self.fact(bad, "in list", "Marketing sites", NOTE)
        self.fact(bad, bad, "Eyes", NOTE)
        self.fact(bad, "in list", "Eyes", NOTE, until="2026-12-05", reason=bad, replaced_by=bad)
        saved = bad.rstrip("\ud800")  # a file cannot hold that one
        self.save("Learning/Bad.md", saved, status="failed", issue=saved, url="javascript:alert(1)")
        self.issues = [(NOTE, bad, 1, "open")]
        self.update()
        pages = [self.vault / "Home.md", *self.vault.glob("Topics/*.md"), *self.vault.glob("Lists/*.md")]
        for path in pages:
            text = path.read_text(encoding="utf-8")
            meta, body = notes.parse(text)
            self.assertNotIn("evil", meta)
            self.assertEqual(text.count("%%"), 2)  # only the two of our own last line
            self.assertNotIn("[[Home]]", body)
            self.assertNotRegex(re.sub(r"\[\[.*?\]\]", "", body), r"(?<!\\)<b>|(?<!\\)#tag|javascript")
            for target in re.findall(r"\[\[([^\]|\\]+)", body):
                self.assertTrue((self.vault / target).exists(), target)
            tables = re.findall(r"(?:^\|.*\n)+", body, re.M)
            for table in tables:
                self.assertEqual(len({len(re.findall(r"(?<!\\)\|", row)) for row in table.splitlines()}), 1)

    def test_what_a_person_wrote_or_changed_stays(self):
        notes.write(self.vault / "Topics/Eyes.md", "mine")
        self.update()
        changed = self.vault / "Lists/Marketing sites.md"
        changed.write_text(self.text("Lists/Marketing sites.md").replace("Good Site", "Best Site"), encoding="utf-8")
        places = self.vault / "Places.base"
        places.write_text(self.text("Places.base") + "x: 1\n", encoding="utf-8")
        before = [changed.read_bytes(), places.read_bytes()]
        self.facts = self.facts[:1]
        self.update()
        self.assertEqual(self.text("Topics/Eyes.md"), "mine")
        self.assertEqual([changed.read_bytes(), places.read_bytes()], before)
        left = self.text("Home.md").split("## Pages that are yours now")[1]
        for name in ("Topics/Eyes.md", "Lists/Marketing sites.md", "Places.base"):
            self.assertIn(f"[[{name}|", left)

    def test_a_changed_home_stays_and_the_new_one_stands_next_to_it(self):
        notes.write(self.vault / "Home.md", "my own home")
        self.update()
        self.assertEqual(self.text("Home.md"), "my own home")
        self.assertIn("[[Home.md|", self.text("Home (automatic).md"))
        (self.vault / "Home.md").unlink()
        self.update()
        self.assertIn("generated: true", self.text("Home.md"))
        self.assertFalse((self.vault / "Home (automatic).md").exists())

    def test_pages_without_a_topic_go(self):
        self.update()
        self.facts, self.server.topics, self.mentions = [], [], []
        self.update()
        self.assertEqual(self.made("Topics") + self.made("Lists"), [])

    def test_same_content_is_not_written_again(self):
        self.update()
        old = 1_000_000_000
        files = [p for p in self.vault.rglob("*") if p.is_file()]
        for path in files:
            os.utime(path, (old, old))
        self.update(copy=False)
        self.assertEqual({p.stat().st_mtime for p in files}, {old})

    def test_only_a_change_makes_work(self):
        self.update()
        asked = len(self.server.got)
        again = lambda: obsidian.update(self.server, self.vault, self.state, lambda: None)
        self.assertFalse(again())
        self.assertEqual(len(self.server.got), asked)
        self.save("Plans/Trip.md", "Trip", "- [x] Book\n- [ ] Pack [[Learning/Seeing.md|glasses]]\n```\n- [ ] no\n```")
        self.assertTrue(again())
        self.assertIn("[[Plans/Trip.md|Trip]]: 1 of 2 steps done. Next: Pack glasses", self.text("Home.md"))

    def test_with_many_notes_the_graph_is_read_less_often(self):
        for n in range(100):
            self.fact("Good Site", "in list", "Marketing sites", f"Learning/Site {n}.md")
        self.update()
        at = self.state["obsidian_at"]
        later = lambda seconds: obsidian.update(self.server, self.vault, self.state, lambda: None, lambda: at + seconds)
        self.save("Learning/New.md", "New one")
        self.assertFalse(later(600))
        self.assertNotIn("New one", self.text("Home.md"))
        self.assertTrue(later(1100))
        self.assertIn("New one", self.text("Home.md"))
        self.state["forget"] = [NOTE]
        self.assertTrue(later(1101))  # what has to leave does not wait
        self.assertNotIn("Spectacles", self.everything())

    def test_what_is_forgotten_a_second_time_does_not_wait_either(self):
        for n in range(100):
            self.fact("Good Site", "in list", "Marketing sites", f"Learning/Site {n}.md")
        self.state["forget"] = [NOTE]
        obsidian.hide(self.vault, self.state, lambda: None)
        connect.forget(self.server, self.state, lambda: None)
        self.copy()  # a copy of an earlier day, so that the note, saved again, is on the pages
        self.state["hidden"] = dict.fromkeys(self.state["hidden"], "2026-01-01")
        self.update()
        self.assertIn("Spectacles", self.everything())
        self.assertNotIn("obsidian_now", self.state)
        at = self.state["obsidian_at"]

        self.state["forget"] = [NOTE]
        obsidian.hide(self.vault, self.state, lambda: None)
        connect.forget(self.server, self.state, lambda: None)
        (self.vault / NOTE).unlink()
        self.assertTrue(obsidian.update(self.server, self.vault, self.state, lambda: None, lambda: at + 60))
        self.assertNotIn("Spectacles", self.everything())

    def test_private_things_never_appear(self):
        self.save("Inbox/a.md", "Secret one", status="private", private=True)
        self.save("Plans/b.md", "Secret two", "- [ ] Secret three", private=True)
        self.topic("Secret four")
        self.fact("Secret four", "used for", "Eyes", "Learning/Gone.md")
        self.fact("Secret four", "in list", "Marketing sites", "Learning/Gone.md", **ENDED)
        self.issues = [("Learning/Gone.md", "Secret five", 1, "open")]
        self.state["forget"] = ["Learning/Gone.md"]
        self.update()
        self.assertNotIn("Secret", self.everything())
        # The server is away at the very moment that a shown note becomes private.
        self.state["forget"] = [NOTE]
        self.server.refuse["backup"] = lambda body: True
        self.assertIn("Spectacles", self.everything())
        self.update()
        self.assertNotIn("Spectacles", self.everything())

    def everything(self):
        return "".join(self.text(p) for p in ("Home.md", *(f"{d}/{n}" for d in ("Lists", "Topics")
                                                           for n in self.made(d))))

    def test_what_became_private_is_gone_before_the_next_copy(self):
        self.save("Learning/Mixed.md", "Mixed", "one" + notes.SEEN + "2026-12-02 %% item 2 %%\n\nmore", items=[1])
        self.topic("Good Doctor")
        self.topic("Best Doctor")
        self.topic("Doctors", kind="list")
        for name in ("Good Doctor", "Best Doctor"):
            self.fact(name, "used for", "Eyes", NOTE)
        self.fact("Best Doctor", "in list", "Doctors", NOTE)
        self.fact("Good Doctor", "in list", "Doctors", "Learning/Mixed.md")
        self.issues = [("Learning/Mixed.md", "SECRET: is it right?", 1, "open")]
        self.state |= {"made": {"2": {"paths": ["Learning/Mixed.md"]}}, "connected": {"Learning/Mixed.md": "x"}}
        self.update()
        self.assertIn("SECRET", self.everything())

        collect.hide(self.vault, self.state, {"id": 2, "album": "", "updated_at": "b", "created_at": "a"})
        obsidian.hide(self.vault, self.state, lambda: None)
        connect.forget(self.server, self.state, lambda: None)
        self.assertEqual(self.state["forget"], [])
        self.facts.pop()  # the server dropped it, and the copy still has it
        self.update(copy=False)
        self.assertTrue((self.vault / "Learning/Mixed.md").exists())
        self.assertNotIn("SECRET", self.everything())
        self.assertNotIn("Good Doctor", self.text("Lists/Doctors.md"))
        # The same when the server cannot be reached, and the next run tries again.
        self.server.refuse["backup"] = lambda body: True
        self.update(copy=False)
        self.assertNotIn("obsidian", self.state)
        self.assertNotIn("Good Doctor", self.text("Lists/Doctors.md"))

    def test_a_note_made_private_by_hand_is_forgotten_everywhere(self):
        self.state["connected"] = {NOTE: "x", "Learning/Sites.md": "x"}
        self.update()
        self.assertIn("Spectacles", self.everything())
        path = self.vault / NOTE
        notes.write(path, notes.with_property(self.text(NOTE), "private", True))
        obsidian.hide(self.vault, self.state, lambda: None)
        self.update()
        self.assertNotIn("Spectacles", self.everything())
        connect.forget(self.server, self.state, lambda: None)
        self.assertEqual(self.server.bodies("graph")[0]["forget"], [NOTE])
        self.server.got.clear()
        obsidian.hide(self.vault, self.state, lambda: None)
        connect.forget(self.server, self.state, lambda: None)
        self.assertEqual(self.server.got, [])  # told once

    def test_a_note_renamed_in_obsidian_does_not_freeze_the_pages(self):
        self.save("Learning/Eye test.md", "Eye test")  # its label is its file name, which Obsidian changes too
        self.mentions.append(("Learning/Eye test.md", "Eyes"))
        self.update()
        for old, new, label in (("Eye test", "Renamed v1.2", "Renamed v1"), ("Sites", "Moved", "Moved")):
            (self.vault / f"Learning/{old}.md").rename(self.vault / f"Learning/{new}.md")
            for path in (self.vault / "Home.md", *self.vault.glob("Topics/*.md"), *self.vault.glob("Lists/*.md")):
                text = path.read_text(encoding="utf-8")
                text = re.sub(rf"\[\[Learning/{old}\.md(\\?\|){old}\]\]", rf"[[{new}\1{label}]]", text)
                path.write_text(text, encoding="utf-8")
                self.assertTrue(obsidian.ours(path), path)
        self.save("Learning/New.md", "Brand new")
        self.update()
        self.assertIn("Brand new", self.text("Home.md"))
        self.assertNotIn("yours now", self.text("Home.md"))
        self.assertFalse((self.vault / "Home (automatic).md").exists())

    def test_a_page_keeps_its_name_when_a_note_of_that_name_is_saved(self):
        self.update()
        self.save("Companies/Eyes.md", "Eyes")
        self.save("Plans/Marketing sites.md", "Marketing sites")
        self.update()
        self.assertEqual(self.made("Topics"), ["Eyes.md", "Spectacles.md"])
        self.assertEqual(self.made("Lists"), ["Marketing sites.md"])

    def test_a_city_or_dish_that_a_note_links_to_has_a_page(self):
        self.save("Places/Cafe.md", "Cafe", type="place", city="[[Pune]]", serves=["[[Dal Baati]]"])
        self.save("Places/Bar.md", "Bar", type="place", city="[[Goa]]")
        self.save("Places/Hidden.md", "Hidden", type="place", city="[[Agra]]", private=True)
        self.save("concepts/Goa.md", "Goa")
        self.update()
        self.assertEqual(self.made("Topics"), ["Dal Baati.md", "Eyes.md", "Pune.md", "Spectacles.md"])
        self.assertIn("[[Places/Cafe.md|Cafe]]", self.text("Topics/Pune.md"))
        self.topic("Pune", kind="place", about="a city")  # and now the graph knows it too
        self.update()
        self.assertIn("A city.", self.text("Topics/Pune.md"))

    def test_a_thing_without_a_page_is_found_through_its_list(self):
        self.server.topics[3]["names"].append("Gud Site")
        self.update()
        page = self.text("Lists/Marketing sites.md")
        self.assertEqual(notes.parse(page)[0]["aliases"], ["Good Site", "Gud Site"])
        self.assertNotIn("Gud Site", notes.parse(page)[1])

    def test_home_names_what_is_open(self):
        self.issues = [(NOTE, "Keep it?", 1, "open"), (NOTE, "Just a warning", 0, "open"), (NOTE, "Done?", 1, "kept")]
        self.save("Inbox/x.md", "Unread link", status="unread", url="https://example.com/a")
        self.save("Learning/Old.md", "Old one", archived=True)
        self.update()
        home = self.text("Home.md")
        self.assertIn("Keep it? [[Learning/Seeing.md|See the note]]", home)
        self.assertIn("[open the original](<https://example.com/a>)", home)
        for absent in ("Just a warning", "Done?", "Old one"):
            self.assertNotIn(absent, home)

    def test_a_copy_that_cannot_be_read_is_passed_over(self):
        self.copy()
        notes.write(self.vault / ".brain/backups/server-2026-12-21.json", "not json")
        self.update(copy=False)
        self.assertIn("Too basic", self.text("Lists/Marketing sites.md"))

    def test_settings_and_plans_are_made_once(self):
        self.update()
        self.assertEqual(json.loads(self.text(".obsidian/app.json"))["openBehavior"], "file:Home.md")
        self.assertEqual(json.loads(self.text(".obsidian/app.json"))["propertiesInDocument"], "hidden")
        (self.vault / ".obsidian/graph.json").write_text("{}")
        (self.vault / "Plans/How plans work.md").unlink()
        self.update()
        self.assertEqual(self.text(".obsidian/graph.json"), "{}")
        self.assertEqual(self.made("Plans"), [])

    def test_the_tables_use_only_properties_that_notes_have(self):
        for kind in ("place", "company", "learning"):
            notes.save_item(self.vault, {"type": kind, "title": kind, "city": "Pune", "tags": ["a"]}, source="x")
        known = {"private", "archived", "category", "creator", "cover", "saved_at", "segment"}  # added later
        for note in notes.load(self.vault):
            known |= set(note)
        for name, text in obsidian.BASES.items():
            self.assertLessEqual(set(re.findall(r"note\.(\w+)", text)), known, name)
            self.assertLessEqual(set(re.findall(r"formula\.(\w+)", text)), set(re.findall(r"^  (\w+): '", text, re.M)))


class RunTest(Case):
    def test_a_run_makes_the_pages_and_does_not_read_them_back(self):
        self.server.items = [item(1, "one")]
        ai = AI("Fresh note")
        self.run_once(ai)
        self.assertIn("|Fresh note]]", (self.vault / "Home.md").read_text(encoding="utf-8"))
        self.server.got.clear()
        self.assertEqual(self.run_once(ai), "")
        self.assertEqual([route for route, _ in self.server.got], ["items", "commands", "memory", "report"])
        self.assertEqual({n["path"].parent.name for n in notes.load(self.vault)}, {"Learning"})

    def test_a_failure_does_not_stop_the_run(self):
        self.server.refuse["backup"] = lambda body: True
        self.server.items = [item(1, "one")]
        self.run_once(AI())
        self.assertEqual(self.names("Learning"), ["Note.md"])
        self.assertIn("obsidian", self.server.bodies("report")[0]["errors"])


if __name__ == "__main__":
    unittest.main()
