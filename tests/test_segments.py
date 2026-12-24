"""Segments: only from the owner's page, never over what the owner chose, and never for private notes."""

import json
import re
from unittest import mock

from brain import notes, obsidian, segments
from tests.test_obsidian import PagesTest as Pages
from tests.test_upgrades import AI, Case, item

LIST = "# My segments\n\n- **Not a segment:** words about the page\n\n## The list\n\n"


class Sorter(AI):
    """Sorts by the first word of the title that it knows."""

    def __init__(self, **places):
        super().__init__(graph=self.answer)
        self.places, self.asked, self.broken = places, [], False

    def answer(self, prompt):
        if not prompt.startswith(segments.SORT):
            return {}
        given = [json.loads(line) for line in re.findall(r'^\{"note".*$', prompt, re.M)]
        self.asked.append([g["title"] for g in given])
        self.prompt = prompt
        if self.broken:
            raise ValueError
        return {"notes": [{"note": g["note"], "segment": s} for g in given
                          if (s := self.places.get(g["title"].split()[0], "Unsorted"))]}


class SegmentCase(Case):
    def setUp(self):
        super().setUp()
        self.state = {}

    def list(self, *lines):
        notes.write(self.vault / segments.PAGE, LIST + "\n".join(lines) + "\n")

    def save(self, title, folder="Learning", **meta):
        path = self.vault / folder / f"{title}.md"
        notes.write(path, notes.render({"title": title, "type": "learning", "summary": "s", **meta}, "text"))
        return path

    def sort(self, ai):
        return segments.sort(self.vault, ai, self.state, lambda: None)

    def segment(self, title, folder="Learning"):
        return self.note(f"{folder}/{title}.md")[0].get("segment")


class ListTest(SegmentCase):
    def test_the_first_list_has_what_was_agreed(self):
        notes.write(self.vault / segments.PAGE, segments.START)
        self.assertEqual(list(segments.chosen(self.vault)), [
            "Jobs", "Jobs / Job websites", "Jobs / Companies hiring", "Jobs / Career tools", "Jobs / Learning",
            "Jobs / Skills", "Food", "Food / Places to eat", "Food / Recipes", "Travel and places", "Ideas and personal"])

    def test_a_page_as_people_write_it(self):
        self.list("* Jobs: work", "\t- [[Page|Sites]]", "\t\t- Deeper", "", "- Food/drink", "- jobs", "- Unsorted", "-", "- R&D",
                  "", "## My own words", "- not one")
        self.assertEqual(segments.chosen(self.vault), {"Jobs": "work", "Jobs / Sites": "", "Jobs / Deeper": "", "Food drink": "", "R&D": ""})
        notes.write(self.vault / segments.PAGE, "- **How:** it works\n- Money\n")
        self.assertEqual(list(segments.chosen(self.vault)), ["Money"])
        notes.write(self.vault / segments.PAGE, segments.START.replace("## The list", "## Mine"))
        self.assertEqual(next(iter(segments.chosen(self.vault))), "Jobs")
        self.list("- Jobs", "- Food", "- jobs", "    - Skills", "- " + "word " * 11 + "wor  and more")
        names = segments.chosen(self.vault)
        self.assertEqual(list(names)[:3], ["Jobs", "Food", "Jobs / Skills"])
        self.assertEqual([segments.match(n, names) for n in names], list(names))
        (self.vault / segments.PAGE).write_bytes("- Caf\xe9\n".encode("latin-1"))
        self.assertEqual(len(segments.chosen(self.vault)), 1)
        notes.write(self.vault / segments.PAGE, "nothing")
        self.assertEqual(segments.chosen(self.vault), {})


class SortTest(SegmentCase):
    def test_only_what_may_be_read_is_sorted_and_only_into_the_list(self):
        self.list("- Jobs", "    - Sites", "- R&D")
        self.save("Naukri list")
        self.save("Lab notes")
        self.save("Odd one")
        self.save("Secret diary", private=True)
        self.save("Later", status="unread")
        ai = Sorter(Naukri="jobs / sites: where", Lab="R&amp;D", Odd="Invented", Secret="Jobs", Later="Jobs")
        self.assertEqual(self.sort(ai), 2)
        self.assertEqual([self.segment(t) for t in ("Naukri list", "Lab notes", "Odd one", "Secret diary", "Later")],
                         ["Jobs / Sites", "R&D", "Unsorted", None, None])
        self.assertEqual(self.sort(ai), 0)
        self.assertEqual(len(ai.asked), 1)
        self.assertNotIn("Secret", ai.prompt)

    def test_a_changed_list_or_note_sorts_again(self):
        self.list("- Jobs", "- Food")
        self.save("Naukri list")
        odd = self.save("Odd one")
        self.sort(Sorter(Naukri="Jobs"))
        self.list("- Work", "- Food")
        ai = Sorter(Naukri="Work", Odd="Food")
        self.assertEqual(self.sort(ai), 2)
        self.assertEqual([self.segment("Naukri list"), self.segment("Odd one")], ["Work", "Food"])
        self.list("- Work", "- Food", "- More")
        self.assertEqual(self.sort(ai), 0)
        self.assertEqual(len(ai.asked), 1, "what has a place keeps it")
        self.assertEqual(notes.read(odd)[1], "text")

    def test_the_owners_choice_stays(self):
        self.list("- Jobs", "- Food")
        self.save("Naukri list", segment="food")
        self.save("Odd one", segment="Unsorted", corrected=["segment"])
        ai = Sorter(Naukri="Jobs", Odd="Jobs")
        self.assertEqual((self.sort(ai), ai.asked), (0, []))
        self.assertEqual([self.segment("Naukri list"), self.segment("Odd one")], ["food", "Unsorted"])

    def test_unsorted_by_hand_stays(self):
        self.list("- Jobs")
        path = self.save("Naukri list")
        ai = Sorter(Naukri="Jobs")
        self.sort(ai)
        notes.write(path, notes.with_property(path.read_text(encoding="utf-8"), "segment", "Unsorted"))
        self.assertEqual((self.sort(ai), len(ai.asked), self.segment("Naukri list")), (0, 1, "Unsorted"))

    def test_a_file_that_cannot_be_written_holds_nothing_back(self):
        self.list("- Jobs")
        damaged = self.save("Bad one")
        damaged.write_bytes(damaged.read_bytes().replace(b"text", b"caf\xe9"))
        before = damaged.read_bytes()
        self.save("Naukri list")
        ai = Sorter(Naukri="Jobs", Bad="Jobs")
        self.assertEqual(self.sort(ai), 1)
        for _ in range(5):
            self.sort(ai)
        self.assertEqual((len(ai.asked), self.segment("Naukri list"), damaged.read_bytes()), (3, "Jobs", before))

    def test_a_change_while_claude_thinks_is_kept(self):
        self.list("- Jobs", "- Food")
        self.save("Naukri list")
        self.save("Now private")
        ai = Sorter(Naukri="Jobs", Now="Jobs")
        answer = ai.graph

        def slowly(prompt):
            self.save("Naukri list", segment="Food")
            self.save("Now private", private=True)
            return answer(prompt)
        ai.graph = slowly
        self.assertEqual(self.sort(ai), 0)
        self.assertEqual([self.segment("Naukri list"), self.segment("Now private")], ["Food", None])

    def test_without_an_answer_it_stops_trying(self):
        self.list("- Jobs")
        self.save("One")
        self.save("Two")
        ai = Sorter()
        ai.broken = True
        for _ in range(5):
            self.sort(ai)
        self.assertEqual(ai.asked, [["One", "Two"], ["One"], ["Two"], ["One"], ["Two"]])
        self.assertEqual(self.segment("One"), "Unsorted")
        ai.fail = True  # a used-up limit is nobody's fault
        self.save("Three")
        for _ in range(5):
            self.sort(ai)
        self.assertEqual((self.segment("Three"), self.state["segment_tries"]), (None, {}))

    def test_many_notes_take_several_runs(self):
        self.list("- Jobs")
        for n in range(segments.BATCH * segments.MOST + 1):
            self.save(f"Site {n}")
        ai = Sorter(Site="Jobs")
        self.assertEqual([self.sort(ai), self.sort(ai), self.sort(ai)], [segments.BATCH * segments.MOST, 1, 0])

    def test_a_run_makes_the_page_once_and_shows_the_segments(self):
        self.server.items = [item(1, "one")]
        ai = Sorter(Good="Jobs / Skills")
        ai.result = {"items": [{"type": "learning", "title": "Good specs"}]}
        self.assertIn("Sorted 1 notes into segments.", self.run_once(ai))
        self.assertEqual(self.segment("Good specs"), "Jobs / Skills")
        self.assertIn("[[Segments/Jobs.md|Jobs]]: 1 (Skills 1)", (self.vault / "Home.md").read_text(encoding="utf-8"))
        self.assertEqual(self.run_once(ai), "")
        (self.vault / segments.PAGE).unlink()
        self.run_once(ai)
        self.assertFalse((self.vault / segments.PAGE).exists())
        self.assertEqual(self.segment("Good specs"), "Jobs / Skills")
        self.assertEqual(self.names("Segments"), [])


class SegmentPagesTest(Pages):
    """Also runs the tests of the other pages, with segments there."""

    def setUp(self):
        super().setUp()
        notes.write(self.vault / segments.PAGE, LIST + "- Jobs: work\n    - Sites\n    - Skills\n")
        self.save("Learning/Sites.md", "Sites", segment="Jobs / Sites", summary="Good *sites*")
        self.save("Learning/Odd.md", "Odd", segment="Gone")

    def add_eyes(self):
        """A segment with the name of a topic."""
        notes.write(self.vault / segments.PAGE, self.text(segments.PAGE) + "- Eyes\n")

    def test_a_page_for_each_segment_with_its_notes_and_lists(self):
        self.update()
        page = self.text("Segments/Jobs.md")
        self.assertIn("## Sites (1)\n\n- [[Learning/Sites.md|Sites]]: Good \\*sites\\*", page)
        self.assertIn("## Skills (0)\n\nNothing yet.", page)
        self.assertIn("**Lists:** [[Lists/Marketing sites.md|Marketing sites]]", page)
        self.assertIn("[[Learning/Odd.md|Odd]]", self.text("Segments/Unsorted.md"))
        home = self.text("Home.md")
        self.assertIn("- [[Segments/Jobs.md|Jobs]]: 1 (Sites 1)", home)
        self.assertIn("- [[Segments/Unsorted.md|Unsorted]]: 2", home)
        self.assertLess(home.index("## Your segments"), home.index("## Plans"))

    def test_a_segment_and_a_topic_with_one_name_have_their_own_pages(self):
        self.add_eyes()
        self.update()
        first = self.made("Segments"), self.made("Topics")
        self.assertEqual(first, (["Eyes.md", "Jobs.md", "Unsorted.md"], ["Eyes (topic).md", "Spectacles.md"]))
        self.update()
        self.assertEqual((self.made("Segments"), self.made("Topics")), first)

    def test_a_topic_that_was_there_first_keeps_its_page(self):
        self.update()
        self.add_eyes()
        for _ in range(2):
            self.update()
            self.assertIn("Eyes (segment).md", self.made("Segments"))
            self.assertIn("Eyes.md", self.made("Topics"))

    def test_what_is_private_or_no_longer_on_the_list_leaves(self):
        self.update()
        self.save("Learning/Sites.md", "Sites", segment="Jobs / Sites", private=True)
        notes.write(self.vault / segments.PAGE, LIST + "- Jobs\n")
        self.assertTrue(obsidian.update(self.server, self.vault, self.state, lambda: None), "the list is watched")
        self.assertEqual(self.made("Segments"), ["Jobs.md", "Unsorted.md"])
        self.assertNotIn("Sites", self.text("Segments/Jobs.md") + self.text("Segments/Unsorted.md"))

    def test_a_list_that_cannot_be_read_does_not_stop_the_other_pages(self):
        self.update()
        self.save("Learning/Sites.md", "Sites", private=True)
        with mock.patch.object(segments, "chosen", side_effect=PermissionError):
            self.update()
        self.assertNotIn("|Sites]]", self.text("Home.md"))
        self.assertNotIn("obsidian", self.state, "the next run tries again")

    def test_a_segment_page_that_you_changed_is_yours(self):
        self.update()
        mine = self.text("Segments/Jobs.md").replace("# Jobs", "# My jobs")
        notes.write(self.vault / "Segments/Jobs.md", mine)
        self.update()
        self.assertEqual(self.text("Segments/Jobs.md"), mine)
        self.assertIn("Segments/Jobs.md", self.text("Home.md").split("## Pages that are yours now")[1])


# Otherwise those tests would also run from this file without any segments.
del Pages
