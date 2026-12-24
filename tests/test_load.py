"""What a normal day costs with 1,000 notes. D1's free plan allows 5 million rows read and 100,000 written a day."""

import json
import random
import re
import shutil
import sqlite3
import unittest
import urllib.parse
from contextlib import closing

from brain import backup, connect, notes
from tests.test_whole import Reader, WholeBase, cafe

NOTES, TOPICS, LISTS = 1000, 2500, 15
PLACES = "Jaipur Pune Delhi Mumbai Goa".split()


def spent(before, log):
    """(rows read, rows written) of the logged calls, repeated on a copy of the database.

    Python's SQLite counts steps, not rows. The simplest scan here takes five steps for a row and most calls
    take more, so a quarter of the steps is a careful, high count. A page of a table is counted by its rows,
    and twice if the owner of each has to be looked up. A written row counts once more for every index.
    """
    steps, read = [0], 0

    def step():
        steps[0] += 1
    with closing(sqlite3.connect(before)) as db:
        indexes = {t: 1 + len(db.execute(f"PRAGMA index_list('{t}')").fetchall()) for (t,) in
                   db.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()}
        db.set_progress_handler(step, 1)
        written = 0
        for line in log.read_text(encoding="utf-8").splitlines():
            sql, values = json.loads(line)
            changes = db.total_changes
            steps[0] = 0
            rows = len(db.execute(sql, values).fetchall())
            read += rows * (1 + ("EXISTS" in sql)) if re.match(r"SELECT \* FROM \w+ WHERE .+ OFFSET \?$", sql, re.S) else steps[0] // 4
            target = re.match(r"\s*(?:INSERT (?:OR \w+ )?INTO|UPDATE(?: OR \w+)?|DELETE FROM)\s+(\w+)", sql)
            written += (db.total_changes - changes) * indexes.get(target[1] if target else "", 1)
    return read, written


class LoadTest(WholeBase):
    def start(self, **env):
        self.log = self.db.with_name("sql.log")
        super().start(SQL_LOG=str(self.log), **env)

    def cost(self, work):
        before = self.db.with_name("before.sqlite")
        shutil.copy(self.db, before)
        self.log.write_text("")
        work()
        return spent(before, self.log)

    def fill(self):
        """A vault and a graph as they look after a few years."""
        chance = random.Random(1)
        word = [f"w{n}ord" for n in range(6000)]
        names = [f"{word[n]} {word[n + 2500]}" for n in range(TOPICS)]
        lists = [f"List number{n}" for n in range(LISTS)]
        rows, links = [], []
        for n in range(NOTES):
            kind = chance.choice(["place", "learning", "learning", "company"])
            body = " ".join(chance.choices(word, k=300))
            mine = [names[(n * 5 + i) % TOPICS] for i in range(5)]
            meta = {"title": f"Note {n}", "type": kind, "summary": body[:150], "saved": f"2026-{1 + n % 12:02}-10", "items": [n + 1]}
            if kind == "place":
                meta |= {"city": chance.choice(PLACES), "diet": chance.choice(["veg", "non-veg", "unknown"])}
            path = f"{notes.FOLDERS[kind]}/Note {n}.md"
            notes.write(self.vault / path, notes.render(meta, body))
            rows.append({**meta, "path": path, "body": body, "topics": mine})
            links += [{"from": mine[0], "rel": "in list", "to": lists[n % LISTS], "note": path, "since": meta["saved"]},
                      {"from": mine[1], "rel": "made by", "to": mine[2], "note": path, "since": meta["saved"]}]
        topics = [{"name": t, "kind": "tool", "names": [f"{t} app", f"the {t} thing", f"{t} hindi"]} for t in names]
        self.server.json("graph", {"topics": [{"name": name, "kind": "list"} for name in lists]})
        for i in range(0, NOTES, 100):
            some = {r["path"] for r in rows[i:i + 100]}
            self.server.json("graph", {"notes": rows[i:i + 100], "links": [l for l in links if l["note"] in some]})
        for i in range(0, TOPICS, 250):
            self.server.json("graph", {"topics": topics[i:i + 250]})
        state = {"enriched": [], "connected": {name: mark for name, _, _, mark in connect.fresh(self.vault, {})}}
        notes.write(self.vault / ".brain" / "state.json", json.dumps(state))
        return names, lists

    def copy_for_the_vps(self):
        self.server.json("health")
        for table in ("notes", "topics", "names", "mentions", "edges", "issues"):
            after = ""
            while after is not None:
                after = self.server.json(f"backup?table={table}&after={urllib.parse.quote(after)}")["next"]
        self.server.json("health")

    def test_a_normal_day_with_a_thousand_notes_stays_well_inside_the_free_plan(self):
        names, lists = self.fill()
        number = iter(range(1, 1000))
        # A long note that names much of what is already known, which is the most there is to send.
        long = "lotus " + " and ".join(names[:400])
        claude = Reader({"lotus": cafe(said=[long]), "tulip": cafe("Cafe Tulip")}, {
            "topics": [{"name": "Cafe Lotus", "kind": "place", "names": ["lotus"]}],
            "notes": [{"id": 0, "topics": ["Cafe Lotus", *names[:4]], "ask": []}],
            "links": [{"from": "Cafe Lotus", "rel": "in list", "to": lists[0], "note": 0}]},
            {"fields": {"diet": "veg"}})

        def save(typed):
            self.send(next(number), text=typed)
            self.run_once(claude)

        def correct():
            self.reply(next(number), self.message("Cafe Lotus")[0], "this is veg")
            self.run_once(claude)

        def pages():  # they wait 10 seconds for each note
            file = self.vault / ".brain" / "state.json"
            notes.write(file, json.dumps({**json.loads(file.read_text(encoding="utf-8")), "obsidian": "", "obsidian_at": 0}))
            self.run_once(claude)
        # 1,000 notes are about three a day for a year, so ten new ones are a busy day. After each of the runs
        # that change something, the VPS copies the graph at most twice.
        times = {  # what: (how often a day, what is done)
            "first run, with the backup": (1, lambda: self.run_once(claude)),
            "a run with something new": (10, lambda: save(f"{long} {next(number)}")),
            "a run with nothing to do": (129, lambda: self.run_once(claude)),
            "a correction": (3, correct),
            "a list question": (10, lambda: self.send(next(number), text="all veg places in Jaipur?")),
            "another question": (10, lambda: self.send(next(number), text=f"what is {names[7]}?")),
            "the pages for Obsidian": (9, pages),
            "a status": (5, lambda: self.send(next(number), text="/status")),
            "the app opened": (5, lambda: (self.app("start"), self.app("search"), self.app("issues"))),
            "a search in the app": (10, lambda: self.app("search", words=names[9].split()[0])),
            "a note deleted": (1, lambda: (next(self.vault.glob("Learning/*.md")).unlink(), self.run_once(claude))),
            "the hourly job": (24, lambda: self.get("hour")),
            "a check by the VPS": (720, lambda: self.server.json("health")),
            "a copy for the VPS": (28, self.copy_for_the_vps),
        }
        costs = {what: self.cost(work) for what, (_, work) in times.items()}
        read, written = (sum(times[what][0] * cost[i] for what, cost in costs.items()) for i in (0, 1))
        shown = "\n".join(f"{what}: {n} x {costs[what]}" for what, (n, _) in times.items()) + f"\nin all: {read}, {written}"
        self.assertLess(read, 3_000_000, shown)
        self.assertLess(written, 50_000, shown)
        self.assertGreater(written, 100, shown)

        prompts = [p for p in claude.prompts if p.startswith(connect.CONNECT)]
        self.assertIn(names[0], prompts[0].split("<notes>")[0])
        self.assertNotIn(names[2000], prompts[0].split("<notes>")[0])
        self.assertLess(max(map(len, prompts)), 30_000)


class PromptTest(unittest.TestCase):
    def test_a_long_prompt_is_cut_where_it_matters_least(self):
        text = "neil " + " ".join(f"thing{n}" for n in range(1100))
        note = {"title": "Note", "body": f"## Your words\n\n{text}"}
        graph = {"topics": [{"name": f"Thing{n}", "kind": "tool", "names": ["x" * 90]} for n in range(1100)]
                 + [{"name": "Neil Patel", "kind": "person", "names": []}],
                 "links": [{"from": f"Thing{n}", "rel": "is a", "to": "Tool"} for n in range(1100)]
                 + [{"from": "Neil Patel", "rel": "in list", "to": "People"}]}
        before = {"a": ["Neil Patel"]}
        batch = [("a", note, text, "")]
        prompt = connect._prompt(batch, connect._matching(batch, graph, before))
        self.assertIn("Neil Patel (person)", prompt)
        self.assertIn("Neil Patel | in list | People", prompt)
        self.assertLess(len(prompt), 30_000)


if __name__ == "__main__":
    unittest.main()
