import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import json
from unittest import mock

from brain import ai as providers
from brain import notes, sources, video
from brain.bot import Brain


def place(title, city, diet, serves=()):
    return {"type": "place", "title": title, "city": city, "diet": diet, "serves": list(serves)}


class FakeAI:
    times = ()

    def __init__(self, result=None, fail=False):
        self.result, self.fail, self.sent, self.status = result, fail, [], "unused"

    def read(self, typed, material="", files=()):
        self.sent.append(typed + material)
        if self.fail:
            raise TimeoutError
        return self.result

    def works(self):
        return not self.fail


def still(value, changed=0.0, other=255):
    """A grey picture with some share of its pixels different."""
    size = video.WIDE * video.HIGH
    n = int(size * changed)
    return bytes([other] * n + [value] * (size - n))


class SourcesTest(unittest.TestCase):
    def test_page_text_without_scripts(self):
        title, about, body, _ = sources.read_page(
            b"<title>T</title><meta name=description content='D &amp; E'><script>bad()</script>"
            b"<nav>menu</nav><p>Hello <b>world</b></p>")
        self.assertEqual((title, about, body), ("T", "D & E", "Hello world"))

    def test_links_cannot_reach_the_home_network(self):
        for url in ("http://127.0.0.1:8799/", "http://192.168.1.1/", "file:///c:/x", "http://[::1]/"):
            with self.assertRaises(sources.Gone, msg=url):
                sources.fetch(url)

    def test_which_links_are_videos(self):
        for url in ("https://www.instagram.com/reel/a/", "https://youtu.be/a",
                    "https://www.youtube.com/watch?v=a"):
            self.assertTrue(sources.VIDEO_LINK.match(url), url)
        for url in ("https://www.instagram.com/p/a/", "https://www.youtube.com/@name",
                    "https://evil.example/https://youtu.be/a"):
            self.assertFalse(sources.VIDEO_LINK.match(url), url)


def x_card(words):
    return json.dumps({"url": "https://x.com/a/status/5", "author_name": "Asha",
                       "html": f"<blockquote><p>{words}</p>&mdash; Asha</blockquote>"}).encode()


class XTest(unittest.TestCase):
    def read(self, words, full=("", []), download=RuntimeError, last=True):
        def fetch(url):
            return (b"pic", "image/jpeg", "") if "pbs.twimg" in url else (x_card(words), "", "")
        tools = sources.Tools()
        with mock.patch.object(sources, "fetch", fetch), mock.patch.object(tools, "full_post", return_value=full), \
                mock.patch.object(sources.video, "download", side_effect=download):
            return tools.from_link("https://x.com/a/status/5?s=46", last)

    def test_links(self):
        for url in ("https://x.com/a/status/5/photo/1", "https://twitter.com/a/status/5",
                    "https://mobile.twitter.com/a_b/status/5?s=20", "https://x.com/i/web/status/5",
                    "https://x.com/i/article/5"):
            self.assertEqual(sources.X_POST.match(url)[1], "5", url)
        for url in ("https://x.com/a", "https://netflix.com/a/status/5", "https://evil.example/https://x.com/a/status/5"):
            self.assertIsNone(sources.X_POST.match(url), url)

    def test_the_whole_post_and_its_pictures_are_read(self):
        found = self.read("Ten rules: one\u2026 pic.twitter.com/z", ("Ten rules: " + "rule, " * 40, ["https://pbs.twimg.com/media/q"]))
        self.assertIn("rule, rule", found.text)
        self.assertIn("by Asha", found.text)
        self.assertEqual((len(found.files), found.issues), (1, []))

    def test_what_the_author_added_below_is_read(self):
        thread = json.dumps({"thread": [{"text": "A film studio"}, {"text": None}, {"text": "Code: https://github.com/a/film"}]}).encode()
        tools, asked = sources.Tools(), []
        with mock.patch.object(sources, "fetch", lambda url: asked.append(url) or (
                thread if "fxtwitter" in url else x_card("A film\u2026"), "", "")), \
                mock.patch.object(tools, "full_post") as opened:
            found = tools.from_link("https://x.com/a/status/5?s=46")
        self.assertIn("A film studio\n\nCode: https://github.com/a/film", found.text)
        self.assertEqual((found.issues, opened.called, asked[1]), ([], False, "https://api.fxtwitter.com/2/thread/5"))

    def test_a_cut_page_is_tried_again(self):
        long = "Ten rules: " + "rule, " * 40
        tries = [("Scan to get the app", []), (long, []), ("Ten", ["https://pbs.twimg.com/media/q"])]
        tools = sources.Tools()
        with mock.patch.object(tools, "full_post", side_effect=tries), \
                mock.patch.object(sources.video, "download", side_effect=RuntimeError), \
                mock.patch.object(sources, "fetch", lambda url: (b"pic", "image/jpeg", "")
                                  if "pbs.twimg" in url else (x_card("Ten\u2026 pic.twitter.com/z"), "", "")):
            found = tools.from_link("https://x.com/a/status/5")
        self.assertIn(long.strip(), found.text)
        self.assertEqual((len(found.files), found.issues), (1, []))

    def test_what_is_missing_is_said(self):
        issues = " ".join(self.read("My thread \U0001F447 one\u2026 pic.twitter.com/z", ("Scan to get the app", [])).issues)
        for part in ("only the start", "looks like a thread", "picture or video"):
            self.assertIn(part, issues)

    def test_a_video_that_may_work_later_is_waited_for(self):
        with self.assertRaises(sources.Later):
            self.read("Look pic.twitter.com/z", last=False)
        found = self.read("Look pic.twitter.com/z", download=video.NoVideo, last=False)
        self.assertIn("picture or video", found.issues[0])

    def test_a_thread_always_carries_a_warning(self):
        found = self.read("1/ Ten rules", ("1/ Ten rules " * 20, []))
        self.assertIn("may be missing", found.issues[0])

    def test_a_hidden_post_asks_for_a_screenshot(self):
        with mock.patch.object(sources, "fetch", side_effect=sources.Gone("dead link (404)")):
            with self.assertRaisesRegex(sources.Gone, "send a screenshot"):
                sources.Tools().from_link("https://x.com/a/status/5")


class ProfileTest(unittest.TestCase):
    def read(self, pages, last=True, cards=None, threads=None):
        """pages: what TinyFish says, by the end of the address. The last one is said again and again.
        cards: the html of X's own cards, and threads: what FxTwitter says, by the number of the post."""
        self.asked = []

        def card(url):
            if (cards or {}).get(url.rsplit("/", 1)[1]):
                return {"html": cards[url.rsplit("/", 1)[1]]}
            raise sources.Gone("no card")
        threads = threads or {}

        def signed_out(_, url, links):
            self.asked.append(url)
            said = pages.get(url.rsplit("/", 1)[1], [{}])
            return said.pop(0) if len(said) > 1 else said[0]
        with mock.patch.object(sources.Tools, "_signed_out", signed_out), mock.patch.object(sources, "_x_card", card), \
                mock.patch.object(sources, "_x_thread", lambda number: threads.get(str(number), "")), \
                mock.patch.object(sources.shutil, "which", return_value="tinyfish"), \
                mock.patch.object(sources, "_behind", lambda short: "https://github.com/a/film" if short.endswith("abc") else ""), \
                mock.patch.object(sources, "fetch", return_value=(b"<title>X</title>", "text/html", "utf-8")):
            return sources.Tools().from_link("https://x.com/byte_ai?s=11", last)

    def test_links(self):
        for url in ("https://x.com/byte_ai", "https://twitter.com/byte_ai/", "https://mobile.x.com/byte_ai?s=11"):
            self.assertEqual(sources.X_PROFILE.match(url)[1], "byte_ai", url)
        for url in ("https://x.com/home", "https://x.com/a/status/5", "https://x.com/search?q=a", "https://x.com/i/lists/5",
                    "https://x.com/a&calc", "https://netflix.com/a", "https://x.com/"):
            self.assertIsNone(sources.X_PROFILE.match(url), url)

    def test_the_newest_posts_and_their_links_are_read(self):
        links = [f"https://x.com/byte_ai/status/{n}" for n in (11, 17, 12, 13, 14, 15, 16)]
        found = self.read({"byte_ai": [{"text": "JavaScript is disabled"}, {"title": "byte", "description": "tools", "text": "p",
                                        "links": [*links, links[0] + "/photo/1", "https://x.com/other/status/99"]}],
                           "17": [{"text": "A film studio" + "." * 100, "links": ["https://t.co/abc", "https://t.co/zzz", "https://x.com/tos"]}]})
        for part in ("tools", "status/17\nA film studio" + "." * 100 + "\nThe full addresses in it: https://github.com/a/film"):
            self.assertIn(part, found.text)
        self.assertEqual({url.rsplit("/", 1)[1] for url in self.asked}, {"byte_ai", "17", "16", "15", "14", "13"})
        self.assertFalse(found.empty)
        self.assertIn("newest posts were read (1)", found.issues[0])

    def test_short_posts_come_from_the_card_and_the_link_of_the_profile_is_named_once(self):
        found = self.read({"byte_ai": [{"title": "byte", "description": "Code: https://t.co/1abc", "text": "p",
                                        "links": ["https://x.com/byte_ai/status/17", "https://x.com/byte_ai/status/16"]}],
                           "16": [{"text": "", "links": []}, {"text": "The long words. " * 20, "links": ["https://t.co/1abc"]}]},
                          cards={"17": '<p>Reviews <a href="https://t.co/2abc">t.co/2abc</a></p>', "16": "<p>The long\u2026</p>"})
        self.assertNotIn("https://x.com/i/status/17", self.asked)
        self.assertEqual(self.asked.count("https://x.com/i/status/16"), 2)
        self.assertIn("status/17\nReviews", found.text)
        self.assertTrue(found.text.endswith("The long words."), found.text[-200:])
        self.assertEqual(found.text.count("https://github.com/a/film"), 2)
        self.assertIn("in the description: https://github.com/a/film", found.text)

    def test_a_thread_is_read_without_opening_the_post(self):
        found = self.read({"byte_ai": [{"text": "p", "links": ["https://x.com/byte_ai/status/17"]}]},
                          threads={"17": "A studio\n\nCode: https://github.com/a/film"})
        self.assertEqual(self.asked, ["https://x.com/byte_ai"])
        self.assertIn("status/17\nA studio\n\nCode: https://github.com/a/film", found.text)

    def test_what_x_shows_in_place_of_a_page_is_not_taken_for_its_words(self):
        for said, kept in (("Scan to get the app", ""), ("We\u2019ve detected that JavaScript is disabled in this browser.", ""),
                           ("Scan to get the app I made", "Scan to get the app I made")):
            done = mock.Mock(stdout=json.dumps({"results": [{"text": said}]}))
            with mock.patch.object(sources.shutil, "which", return_value="tinyfish"), \
                    mock.patch.object(sources.subprocess, "run", return_value=done):
                self.assertEqual(sources.Tools().full_post("https://x.com/i/status/5"), (kept, []))

    def test_a_profile_that_is_not_shown_is_waited_for_and_then_called_empty(self):
        with self.assertRaises(sources.Later):
            self.read({}, last=False)
        self.assertTrue(self.read({}).empty)


class LinkedVideoTest(unittest.TestCase):
    REEL = "https://www.instagram.com/reel/a/"

    def read(self, hear, last=False, seconds=2, pictures=None):
        """pictures: what fetching them raises."""
        self.fetched = []

        def download(url, folder, program, pictures=False):
            self.fetched.append("pictures" if pictures else "sound")
            if pictures and trouble:
                raise trouble
            Path(folder, "video.info.json").write_text(json.dumps(
                {"title": "Three tips", "uploader": "Asha", "description": "Save this"}), encoding="utf-8")
            return Path(folder, "pictures.mp4" if pictures else "video.m4a")
        tools, trouble = sources.Tools(), pictures
        with mock.patch.object(sources.video, "download", download), mock.patch.object(tools, "hear", side_effect=hear), \
                mock.patch.object(sources.video, "seconds", return_value=seconds), \
                mock.patch.object(sources.video, "sheets", return_value=([b"sheet"], [0])):
            return tools.from_link(self.REEL, last)

    def test_where_someone_talks_the_pictures_are_not_even_fetched(self):
        found = self.read(["Tip one: sleep."])
        for part in (self.REEL, "Three tips", "Asha", "Save this", "Tip one: sleep."):
            self.assertIn(part, found.text)
        self.assertEqual((found.files, found.issues, self.fetched), ([], [], ["sound"]))

    def test_the_pictures_are_the_backup_when_hardly_anything_is_said(self):
        for words, seconds in (("", 9), ("", 0), ("Save this now", 52)):
            with self.subTest(words=words, seconds=seconds):
                found = self.read([words], seconds=seconds)
                self.assertEqual((found.files, found.issues), ([(b"sheet", "image/jpeg")], []))
                self.assertIn(words or "(no speech)", found.text)
                self.assertIn("Three tips", found.text)
                self.assertEqual(self.fetched, ["sound", "pictures"])

    def test_pictures_that_do_not_come_are_waited_for_and_then_named(self):
        with self.assertRaises(sources.Later):
            self.read([""], pictures=RuntimeError("x"))
        for trouble, last in ((RuntimeError("x"), True), (video.NoVideo("x"), False)):
            found = self.read([""], pictures=trouble, last=last)
            self.assertIn("Save this", found.text)
            self.assertIn("send screenshots", found.issues[0])

    def test_a_broken_speech_reader_is_waited_for(self):
        with self.assertRaises(sources.Later):
            self.read(sources.NoSpeech)
        found = self.read(sources.NoSpeech, last=True)
        self.assertEqual(found.files, [(b"sheet", "image/jpeg")])
        self.assertIn("could not be turned into text", found.issues[0])

    def test_only_the_sound_is_fetched(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch("subprocess.run") as run:
            run.return_value.returncode = 0
            Path(folder, "video.m4a").write_bytes(b"x")
            video.download(self.REEL, folder)
        command = run.call_args.args[0]
        self.assertEqual(command[command.index("-f") + 1], "ba/b")


class VideoTest(unittest.TestCase):
    def test_repeats_are_dropped_and_the_filled_in_slide_is_kept(self):
        a, b, b_full = still(0), still(0, .10), still(0, .115)
        self.assertEqual(video.pick([a, a, a, b, b, b_full]), [2, 5])

    def test_held_slides_beat_a_moving_person(self):
        # Every movement changes far more of the picture than one slide to the next does.
        moving = [still(0, .4 if i % 2 else .9) for i in range(20)]
        slides = [still(60, .1 * n) for n in range(1, 9) for _ in range(4)]
        kept = video.pick(moving + slides, limit=12)
        self.assertEqual(len(kept), 12)
        self.assertEqual({(i - 20) // 4 for i in kept if i >= 20}, set(range(8)))

    @unittest.skipUnless(shutil.which("ffmpeg"), "needs ffmpeg")
    def test_sheets_from_a_real_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "v.mp4")
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                            "color=red:s=90x160:d=2[a];color=white:s=90x160:d=2[b];"
                            "[a][b]concat", str(path)], check=True)
            made, seconds = video.sheets(path)
        self.assertEqual((len(made), len(seconds)), (1, 2))
        self.assertTrue(made[0].startswith(b"\xff\xd8"))

    def test_only_links_are_downloaded(self):
        with self.assertRaises(ValueError):
            video.download("--exec=calc", ".")


class BrainTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.vault = Path(tmp.name)

    def brain(self, ai):
        return Brain(mock.Mock(), ai, self.vault)

    def seed(self):
        for item in (place("Example Grill", "Bengaluru", "non-veg", ["chicken"]),
                     place("Sample Thali", "Jaipur", "veg", ["thali"]),
                     place("Demo Dhaba", "Jaipur", "non-veg", ["chicken"]),
                     place("Test Cafe", "Jaipur", "unknown")):
            notes.save_item(self.vault, item, source="https://example.com/x")

    def test_properties_survive_obsidian_style_edits(self):
        meta, body = notes.parse(
            "---\ntitle: A long\n  title\ncity: \"[[Jaipur]]\"\nserves:\n- Thali\n- Dal\n"
            "diet: veg\n---\nbody")
        self.assertEqual(meta["title"], "A long title")
        self.assertEqual(meta["serves"], ["Thali", "Dal"])
        self.assertEqual((notes.city_name(meta["city"]), body), ("Jaipur", "body"))

    def test_file_names_are_safe(self):
        for bad in ("../../x", "a:b?*", "CON", "..."):
            name = notes.safe_name(bad)
            self.assertNotRegex(name, r'[/\\:?*]|^\.|^CON$')

    def test_repeat_adds_to_the_same_note(self):
        self.seed()
        self.seed()
        self.assertEqual(len(list(self.vault.glob("Places/*.md"))), 4)
        self.assertIn("Seen again", (self.vault / "Places/Sample Thali (Jaipur).md").read_text())

    def test_reel_notes_become_place_notes_once(self):
        notes.write(self.vault / "reels/abc.md",
                    "---\ntitle: Food reel\nurl: https://example.com/r\n---\nGrill in Jaipur")
        brain = self.brain(FakeAI({"items": [place("Demo Dhaba", "Jaipur", "non-veg")]}))
        self.assertEqual((brain.enrich(), brain.enrich()), (1, 0))

    def waiting(self, name, **meta):
        path = self.vault / "Inbox" / f"{name}.md"
        notes.write(path, notes.render({"title": name, "status": "unread", **meta}, name))
        return path

    def test_a_picture_is_filed_with_its_city_in_one_spelling(self):
        (self.vault / "a.jpg").write_bytes(b"a")
        self.waiting("a", attachment="attachments/../a.jpg", mime="image/jpeg")
        self.brain(FakeAI({"intent": "question", "items": [place("Example Grill", "blr", "both")]})).read_waiting()
        note = (self.vault / "Places/Example Grill (Bangalore).md").read_text(encoding="utf-8")
        self.assertIn("![[attachments/", note)
        self.assertEqual(list(self.vault.glob("Inbox/*.md")), [])

    def test_an_album_is_read_once_with_every_picture(self):
        for name in ("a", "b"):
            (self.vault / f"{name}.jpg").write_bytes(name.encode())
            self.waiting(name, album="g", attachment=f"{name}.jpg", mime="image/jpeg")
        ai = FakeAI({"items": [{"type": "learning", "title": "Both"}]})
        seen, read = [], ai.read
        ai.read = lambda typed, material, files: seen.append(files) or read(typed, material, files)
        self.assertEqual(self.brain(ai).read_waiting(), (2, 2))
        self.assertEqual(seen, [[(b"a", "image/jpeg"), (b"b", "image/jpeg")]])
        text = (self.vault / "Learning" / "Both.md").read_text(encoding="utf-8")
        self.assertTrue("![[a.jpg]]" in text and "![[b.jpg]]" in text)

    def test_a_dead_link_is_filed_with_a_warning(self):
        self.waiting("guide", url="https://a.example/x")
        brain = self.brain(FakeAI({"items": [{"type": "note", "title": "Guide 1"}]}))
        with mock.patch.object(brain.tools, "from_link", side_effect=sources.Gone("dead link (404)")):
            self.assertEqual(brain.read_waiting(), (1, 1))
        self.assertIn("dead link (404)", (self.vault / "Inbox" / "Guide 1.md").read_text("utf-8"))

    def test_a_used_up_limit_stops_the_run_and_a_bad_item_does_not(self):
        one, two = self.waiting("one"), self.waiting("two")
        brain = self.brain(FakeAI(fail=True))
        brain.read_waiting()
        self.assertEqual(len(brain.ai.sent), 1)
        self.assertNotIn("attempts", one.read_text("utf-8"))
        brain.ai.works = lambda: True
        with mock.patch.object(sources, "due", return_value=True):
            for _ in range(3):
                brain.read_waiting()
        self.assertIn('status: "failed"', two.read_text("utf-8"))
        self.assertEqual(brain.read_waiting(), (0, 0))


class Stub:
    def __init__(self, name, reply):
        self.name, self.reply = name, reply

    def complete(self, prompt, files=()):
        if isinstance(self.reply, Exception):
            raise self.reply
        return self.reply


class ProviderTest(unittest.TestCase):
    def test_next_provider_takes_over(self):
        ai = providers.AI([Stub("a", TimeoutError()), Stub("b", "not json"),
                           Stub("c", 'Sure: ```{"ids": [1]}```')])
        self.assertEqual(ai.complete("q", want=providers.parse_json), {"ids": [1]})

    def run_claude(self, tools, claude=None):
        out = "\n".join(json.dumps(e) for e in (
            {"type": "system", "subtype": "init", "tools": tools},
            {"type": "result", "is_error": False, "result": "ok"}))
        with mock.patch("shutil.which", return_value="claude"), \
                mock.patch.dict("os.environ", {"ANTHROPIC_API_KEY": "secret"}), \
                mock.patch("subprocess.run") as run:
            run.return_value.stdout = out
            answer = (claude or providers.Claude()).complete("p", [(b"x", "image/png")])
        return answer, run.call_args

    def test_claude_runs_without_tools_or_api_key(self):
        answer, call = self.run_claude([])
        command = call.args[0]
        self.assertEqual((answer, command[command.index("--tools") + 1]), ("ok", ""))
        self.assertNotIn("ANTHROPIC_API_KEY", call.kwargs["env"])
        with self.assertRaises(RuntimeError):
            self.run_claude(["Bash"])

    def test_the_model_and_its_effort_come_from_the_settings(self):
        self.assertNotIn("--effort", self.run_claude([])[1].args[0])
        claude = providers.from_settings({"CLAUDE_MODEL": "m", "CLAUDE_EFFORT": "medium"}).providers[0]
        self.assertIn("--model m --effort medium", " ".join(self.run_claude([], claude)[1].args[0]))
        with self.assertRaises(SystemExit):
            providers.from_settings({"CLAUDE_EFFORT": "much"})

    def test_nothing_found_behind_a_link_is_empty(self):
        for said, found in (("NOTHING", ""), ("**NOTHING.**", ""), ("NOTHING much", "NOTHING much")):
            stub = Stub("a", "")
            stub.work = lambda prompt, said=said: said
            self.assertEqual(providers.AI([stub]).look("https://a.example"), found)


if __name__ == "__main__":
    unittest.main()
