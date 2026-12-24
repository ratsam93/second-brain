"""Pages that make the vault useful in Obsidian: Home.md, Segments/, Lists/, Topics/ and the .base tables.

They are made from the knowledge graph and the notes, and only for looking at: nothing reads them
back. Every page ends in a line with a hash of its text. A page without that line, or with another
text, was made or changed by a person and is never written or removed.
"""

import hashlib
import json
import logging
import re
import shutil
import time
import unicodedata
from collections import defaultdict
from datetime import date
from itertools import count
from pathlib import Path

from . import backup, memory, notes, segments

log = logging.getLogger("brain")
TABLES = ("notes", "topics", "names", "mentions", "edges", "issues")
OURS = ("Segments", "Lists", "Topics")  # folders with pages from here
NOTE_FOLDERS = [*notes.FOLDERS.values(), "reels"]
SEAL = "made automatically. If you change this page, it is yours and is no longer updated."

HOW_PLANS_WORK = """# How plans work

This folder is yours. Nothing here is ever changed or removed for you, so write and tick freely.

- **A new plan:** right-click the folder Plans on the left and choose New note.
- **A step** is a line that starts with a box. Type `- [ ] Call the school` and it becomes one.
- **Done?** Click the box.
- **Point to a saved note:** type `[[` and then part of its name.

Home shows every plan with open steps, with the next step. It catches up when your PC does its next
run, about every 10 minutes while the PC is on.
"""


# Text from the graph and from notes was written by strangers, so none of it may act as Markdown.

def clean(value):
    """One line without control characters, and without Obsidian's sign for hidden text."""
    kept = "".join(" " if unicodedata.category(c) in ("Cc", "Zl", "Zp") else c for c in str(value or "")
                   if unicodedata.category(c) != "Cs" and c not in "\u202a\u202b\u202c\u202d\u202e\ufffe\uffff")
    return re.sub("%{2,}", "%", " ".join(kept.split()))


def _cut(text, most):
    return text if len(text) <= most else text[:most].rsplit(" ", 1)[0] + "..."


def plain(value, most=300):
    """Text that shows exactly as it is written."""
    text = _cut(clean(value), most)
    text = re.sub(r"([\\`*_\[\]<>|#~$^=])", r"\\\1", text)
    return re.sub(r"^([-+]|\d+(?=[.)]))", lambda m: "\\" + m[1] if m[1] in "-+" else m[1] + "\\", text)


def link(path, name, most=200):
    """A link by full path, because other folders may hold a file with the same name."""
    if re.search(r"[#^\[\]|]|%%", path):
        return plain(name)  # Obsidian cannot link to such a file
    label = " ".join(re.sub(r"[\[\]|`<>\\]", " ", _cut(clean(name), most)).split())
    return f"[[{path}|{label or Path(path).stem}]]"


def _row(*cells):
    return "| " + " | ".join(re.sub(r"(?<!\\)\|", r"\\|", c) for c in cells) + " |"


def _day(value):
    found = re.match(r"\d{4}-\d\d-\d\d", str(value or ""))
    return found[0] if found else ""


def _key(name):
    return clean(name).casefold()


# Files

def _hash(text):
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def _seal(text):
    """A hash that stays the same when Obsidian updates the links in a page after a file was renamed.

    It then changes the path, and also the label if that was just the name of the file.
    """
    def label(match):
        name = match[1].rstrip("\\").rsplit("/", 1)[-1]
        return "[[=]]" if match[2] in (name, name.rsplit(".", 1)[0]) else f"[[={match[2]}]]"

    return _hash(re.sub(r"\[\[([^\[\]|]+)\|([^\[\]]*)\]\]", label, text))


def _sealed(text, sign="%%"):
    end = " %%" if sign == "%%" else ""
    return f"{text.rstrip()}\n\n{sign} {_seal(text.rstrip())}: {SEAL}{end}\n"


def ours(path):
    """This file was made here and nobody changed it since."""
    text = path.read_text(encoding="utf-8", errors="replace")
    found = re.fullmatch(r"(.*)\n\n(?:%%|#) (\w{16}): [^\n]*\n", text, re.S)
    return bool(found) and _seal(found[1]) == found[2]


def _page(meta, lines):
    return _sealed(notes.render({"generated": True, **meta}, "\n".join(lines)))


def _put(vault, name, text):
    """Write one of our files, unless it is the same already or belongs to a person."""
    path = vault / name
    if not path.exists() or (path.read_text(encoding="utf-8", errors="replace") != text and ours(path)):
        notes.write(path, text)


# What there is to show

def server_copy(vault):
    """The newest daily copy of the server that can be read, for when the server is away."""
    for path in sorted(Path(vault, ".brain", "backups").glob("server-*.json"), reverse=True):
        try:
            return {**_from_tables(json.loads(path.read_text(encoding="utf-8"))), "day": path.stem[7:]}
        except (ValueError, KeyError, TypeError) as exc:
            log.warning("%s cannot be used for the pages: %s", path.name, type(exc).__name__)
    return {**_from_tables(dict.fromkeys(TABLES, ())),
            "day": ""}


def _from_tables(data):
    path = {n["id"]: n["path"] for n in data["notes"]}
    topic = {t["id"]: t["name"] for t in data["topics"]}
    names = defaultdict(list)
    for row in data["names"]:
        names[row["topic_id"]].append(row["name"])
    facts = [{**{k: e[k] for k in ("rel", "since", "until", "reason", "replaced_by")},
              "from": topic[e["from_id"]], "to": topic[e["to_id"]], "note": path.get(e["note_id"], "")}
             for e in data["edges"] if e["from_id"] in topic and e["to_id"] in topic]
    return {
        "topics": [{**{k: t[k] for k in ("name", "kind", "about")}, "names": names[t["id"]]}
                   for t in data["topics"]],
        "links": [f for f in facts if not f["until"]], "facts": facts, "known": list(path.values()),
        "mentions": [{"note": path[m["note_id"]], "topic": topic[m["topic_id"]]} for m in data["mentions"]
                     if m["note_id"] in path and m["topic_id"] in topic],
        "issues": [{"note": path[i["note_id"]], "text": i["text"]} for i in data["issues"]
                   if i["ask"] and i["status"] == "open" and i["note_id"] in path]}


def hide(vault, state, remember):
    """Runs before connect.forget(), which empties its list as soon as the server confirms.

    The day's copy still has what those notes said, so they are remembered with the day, but not by
    name, because nothing here may still name a forgotten note. A note that
    the person made private by hand joins them, so that the server forgets it too.
    """
    connected = state.get("connected", {})
    private = [name for note in notes.load(vault) if _private(note)
               and (name := note["path"].relative_to(vault).as_posix()) in connected]
    paths = list(dict.fromkeys([*state.get("forget", []), *private]))
    if paths:
        state["forget"] = paths
        state.setdefault("hidden", {}).update(dict.fromkeys(map(_hash, paths), str(date.today())))
        state["obsidian_now"] = True  # for update(), because the server may confirm before it runs
        for name in private:
            connected.pop(name)
        remember()


def _private(meta):
    return meta.get("private") or meta.get("status") == "private"


def _link_targets(*values):
    """Names that a note links to in its properties, such as its city. Obsidian makes these clickable."""
    found = [re.fullmatch(r"\[\[([^\[\]|#^]+)(?:\|[^\[\]]*)?\]\]", str(v).strip())
             for value in values for v in (value if isinstance(value, list) else [value])]
    return [name for m in found if m and (name := m[1].strip()) == notes.safe_name(name)]


def saved_notes(vault):
    """Every note that is not private, by its path in the vault."""
    found = {}
    for note in notes.load(vault):
        if _private(note):
            continue
        found[note["path"].relative_to(vault).as_posix()] = {
            "title": clean(note["title"]) or note["path"].stem, "type": str(note["type"]),
            "day": _day(note.get("saved") or note.get("saved_at")), "status": str(note.get("status") or ""),
            "old": bool(note.get("archived")) or note.get("status") in ("archived", "trash"),
            "city": clean(notes.city_name(note["city"])) if note.get("city") else "",
            "links": {"place": _link_targets(note.get("city")), "dish": _link_targets(note.get("serves"))},
            "segment": str(note.get("segment") or ""), "summary": clean(note.get("summary")),
            "url": str(note.get("url") or note.get("source") or ""), "issue": note.get("issue"),
            "body": note["body"]}
    return found


class Graph:
    """Topics with their facts and notes, as far as they may be shown."""

    def __init__(self, data, saved, pending=()):
        """pending: notes that became private or were deleted, and that the server still knows.

        While there are any, a fact is only shown if its note is known.
        """
        self.topics = {_key(t["name"]): t for t in data.get("topics", []) if _key(t["name"])}
        self.by_name = {_key(n): k for k, t in self.topics.items() for n in t["names"]} | {
            k: k for k in self.topics}
        self.saved = {p: n for p, n in saved.items()
                      if not n["old"] and n["status"] not in ("unread", "asking", "kept", "failed")}

        def fact(f):
            return (_key(f["from"]), clean(f["rel"]), _key(f["to"]))

        source = {fact(f): f.get("note", "") for f in data.get("facts", [])}
        self.now = {fact(f): {**f, "note": source.get(fact(f), "")} for f in data.get("links", [])}
        if pending:
            self.now = {k: f for k, f in self.now.items() if f["note"] in saved}
        # A fact that the copy still has and the server does not was ended after the copy was made.
        self.ended = {fact(f): f for f in data.get("facts", [])
                      if fact(f) not in self.now and f["note"] in saved}
        for facts in (self.now, self.ended):
            for k in [k for k in facts if k[0] not in self.topics or k[2] not in self.topics]:
                del facts[k]

        self.notes = defaultdict(set)
        for m in data.get("mentions", []):
            self.notes[_key(m["topic"])].add(m["note"])
        # The copy is made once a day. Until then, a newer note belongs to the topics that it names.
        newer = self.saved.keys() - set(data.get("known", []))
        for k, t in self.topics.items():
            name = re.compile(rf"(?<!\w){re.escape(clean(t['name']))}(?!\w)")
            self.notes[k] |= {p for p in newer if name.search(f"{self.saved[p]['title']}\n{self.saved[p]['body']}")}
        for (a, _, b), f in self.now.items():
            self.notes[a].add(f["note"])
            self.notes[b].add(f["note"])
        self.notes = {k: found & self.saved.keys() for k, found in self.notes.items()}

        members = {k[2] for k in (*self.now, *self.ended) if k[1] == "in list"}
        self.lists = [k for k in self.topics if k in members]
        self.paths = {}

    def facts(self, topic, ended=False):
        return [(k, f) for k, f in (self.ended if ended else self.now).items() if topic in (k[0], k[2])]

    def worth_a_page(self, topic):
        """A thing with one note that is only in a list already stands in that list, and is found there."""
        others = [k for ended in (False, True) for k, _ in self.facts(topic, ended) if k[1] != "in list"]
        return bool(others) or len(self.notes[topic]) > 1

    def add_linked(self, taken):
        """A city without a file gets a page, because a click on it would make an empty note."""
        needed = set()
        for path, note in self.saved.items():
            for kind, names in note["links"].items():
                for name in names:
                    k = _key(name)
                    if name.casefold() in taken:
                        continue
                    if k not in self.topics:
                        self.topics[k] = {"name": name, "kind": kind, "about": "", "names": [name]}
                        self.by_name.setdefault(k, k)
                    self.notes.setdefault(k, set()).add(path)
                    needed.add(k)
        return needed

    def name_pages(self, taken, made):
        """taken: names of other files, so that a short link to one of those never lands on a new page.
        made: the title line of each page that is there. Those keep their name, because plans link to them."""
        needed, taken, waiting = self.add_linked(taken), set(taken), []
        for k, topic in self.topics.items():
            is_list = k in self.lists
            if not is_list and k not in needed and not self.worth_a_page(k):
                continue
            folder, label = ("Lists", "list") if is_list else ("Topics", "topic")
            stem = notes.safe_name(clean(topic["name"]).replace("`", " "))
            names = [stem, f"{stem} ({label})", *(f"{stem} ({label} {n})" for n in range(2, 10))]
            title = f"# {plain(topic['name'])}"
            before = next((n for n in names if made.get(f"{folder}/{n}.md".casefold()) == title), None)
            if before:
                self.paths[k] = f"{folder}/{before}.md"
                taken.add(before.casefold())
            else:
                waiting.append((k, folder, label, stem))
        for k, folder, label, stem in waiting:
            names = (stem if n == 0 else f"{stem} ({label}{f' {n}' if n > 1 else ''})" for n in count())
            name = next(n for n in names if n.casefold() not in taken)
            taken.add(name.casefold())
            self.paths[k] = f"{folder}/{name}.md"

    def show(self, name):
        """A thing as a link to its page, to a note about just this thing, or as plain text."""
        k = self.by_name.get(_key(name), _key(name))
        if k in self.paths:
            return link(self.paths[k], self.topics[k]["name"])
        for path in sorted(self.notes.get(k, ())):
            if self.by_name.get(_key(self.saved[path]["title"])) == k:
                return link(path, name)
        return plain(name)

    def note(self, path, most=200):
        return link(path, self.saved[path]["title"], most) if path in self.saved else ""


# Pages

def _facts(graph, topic):
    """Facts of one kind and day share a line."""
    groups = defaultdict(list)
    for (a, rel, b), f in graph.facts(topic):
        if rel == "in list" and b == topic:
            continue  # these are in the table
        own = "In the list" if rel == "in list" else f"{rel[:1].upper()}{rel[1:]}"
        head = own if a == topic else f"{own} {clean(graph.topics[topic]['name'])}"
        groups[head, _day(f["since"])].append(graph.show(graph.topics[b if a == topic else a]["name"]))
    return [f"- **{plain(head)}:** {', '.join(sorted(things, key=str.casefold))}"
            + (f" (noted {day})" if day else "") for (head, day), things in groups.items()]


def _after(f):
    """Why and by what something ended."""
    return clean(f["reason"]), clean(f["replaced_by"])


def _no_longer(graph, topic):
    lines = []
    for (a, rel, b), f in graph.facts(topic, ended=True):
        if rel == "in list" and b == topic:
            continue
        reason, by = _after(f)
        lines.append(f"- {graph.show(graph.topics[a]['name'])} {plain(rel)} {graph.show(graph.topics[b]['name'])}, "
                     + (f"until {_day(f['until'])}" if _day(f["until"]) else "ended recently")
                     + (f". Reason: {plain(reason)}" if reason else "")
                     + (f". Instead: {graph.show(by)}" if by else ""))
    return lines


def topic_page(graph, topic):
    t = graph.topics[topic]
    is_list = topic in graph.lists
    kind = "" if clean(t["kind"]) in ("topic", "list", "") else clean(t["kind"])
    about = clean(t["about"])
    lines = [f"# {plain(t['name'])}", "", f"{plain(about[:1].upper() + about[1:])}." if about else ""]
    names = {clean(n) for n in t["names"]}
    if is_list:
        members = sorted(((graph.topics[k[0]], f) for k, f in graph.now.items()
                          if k[1:] == ("in list", topic)), key=lambda m: _key(m[0]["name"]))
        lines += ["", f"## In this list ({len(members)})", ""]
        if members:
            lines += [_row("Name", "What it is", "Since", "From"), _row(*["---"] * 4)]
        lines += [_row(graph.show(m["name"]), plain(m["about"]), _day(f["since"]), graph.note(f["note"], 40))
                  for m, f in members]
        # Something without a page of its own is found here, by any of its names.
        names.update(clean(n) for m, _ in members if _key(m["name"]) not in graph.paths
                     for n in (m["name"], *m["names"]))
        gone = [(graph.topics[k[0]], f) for k, f in graph.ended.items() if k[1:] == ("in list", topic)]
        if gone:
            lines += ["", "## No longer in this list", "",
                      _row("Name", "Since", "Until", "Reason", "Replaced by"), _row(*["---"] * 5)]
            for m, f in sorted(gone, key=lambda g: str(g[1]["until"] or "9"), reverse=True):
                reason, by = _after(f)
                lines.append(_row(graph.show(m["name"]), _day(f["since"]), _day(f["until"]) or "recently",
                                  plain(reason), graph.show(by) if by else ""))
    for heading, found in (("What is known", _facts(graph, topic)),
                           ("No longer true", _no_longer(graph, topic))):
        if found:
            lines += ["", f"## {heading}", "", *found]
    found = sorted(graph.notes[topic], key=lambda p: (graph.saved[p]["day"], p), reverse=True)
    if found:
        lines += ["", "## Your notes about this", ""]
        lines += [f"- {graph.note(p)} ({', '.join(x for x in (graph.saved[p]['type'], graph.saved[p]['day']) if x)})"
                  for p in found]
    names = sorted(names - {clean(t["name"]), ""}, key=lambda n: (n.casefold(), n))
    meta = {"kind": kind} if kind else {}
    return _page({**meta, "aliases": names}, lines)


class Segments:
    """The segments on the owner's page with their notes, and the pages of the main ones."""

    def __init__(self, names, graph, taken, made):
        """taken and made: see Graph.name_pages(). Goes first, so that a new topic makes way for a segment."""
        self.names, self.graph, self.notes = names, graph, defaultdict(list)
        if not names:
            self.paths = {}
            return
        for path in sorted(graph.saved, key=lambda p: (graph.saved[p]["day"], p), reverse=True):
            self.notes[segments.match(graph.saved[path]["segment"], names) or segments.UNSORTED].append(path)
        self.mains = [n for n in names if " / " not in n] + [segments.UNSORTED]
        self.paths, used = {}, set()
        for main in self.mains:
            stem = notes.safe_name(clean(main))
            options = [stem, f"{stem} (segment)", *(f"{stem} (segment {n})" for n in range(2, len(self.mains) + 2))]
            options = [o for o in options if o.casefold() not in used]
            name = next((o for o in options if made.get(f"Segments/{o}.md".casefold()) == f"# {plain(main)}"),
                        None) or next((o for o in options if o.casefold() not in taken), options[-1])
            used.add(name.casefold())
            self.paths[main] = f"Segments/{name}.md"

    def inside(self, main):
        """[(name without its main segment, notes)]"""
        return [(n.split(" / ", 1)[1], self.notes[n]) for n in self.names if n.startswith(f"{main} / ")]

    def every(self, main):
        return [*self.notes[main], *(p for _, found in self.inside(main) for p in found)]

    def _line(self, path):
        n = self.graph.saved[path]
        about = plain(n["summary"], 160)
        return f"- {self.graph.note(path)}{f': {about}' if about else ''}"

    def page(self, main):
        here = self.every(main)
        lines = [f"# {plain(main)}", "", f"{len(here)} {'note' if len(here) == 1 else 'notes'}. "
                 f"To change the segments, open {link(segments.PAGE, 'My segments')}."]
        if main == segments.UNSORTED:
            lines += ["", "These fit none of your segments, or are not sorted yet. A new line on that page can take them in."]
        about = self.names.get(main)
        if about:
            lines += ["", f"For: {plain(about)}"]
        # A list belongs here if at least half of the notes it comes from do.
        lists = [k for k in sorted(self.graph.lists)
                 if (of := self.graph.notes[k]) and 2 * len(of & set(here)) >= len(of)]
        if lists:
            lines += ["", "**Lists:** " + ", ".join(self.graph.show(self.graph.topics[k]["name"]) for k in lists)]
        if self.notes[main]:
            lines += ["", *map(self._line, self.notes[main])]
        for name, found in self.inside(main):
            lines += ["", f"## {plain(name)} ({len(found)})", "", *(map(self._line, found) if found else ["Nothing yet."])]
        return _page({}, lines)

    def home(self):
        if not self.names:
            return []
        lines = ["## Your segments", ""]
        for main in self.mains:
            parts = ", ".join(f"{plain(name)} {len(found)}" for name, found in self.inside(main) if found)
            lines.append(f"- {link(self.paths[main], main)}: {len(self.every(main))}{f' ({parts})' if parts else ''}")
        return [*lines, "", f"Change them in {link(segments.PAGE, 'My segments')}.", ""]


def plans(vault):
    """(path, title, open steps, all steps, next step) of every plan that has steps."""
    found = []
    for path in sorted(Path(vault, "Plans").rglob("*.md")):
        meta, body = notes.read(path)
        if _private(meta):
            continue
        body = re.sub(r"^(```|~~~).*?^\1", "", body, flags=re.S | re.M)
        steps = re.findall(r"^[ \t>]*(?:[-*+]|\d+[.)])[ \t]+\[(.)\][ \t]+(.+)$", body, re.M)
        if steps:
            todo = [step for tick, step in steps if tick == " "]
            title = meta.get("title") or path.stem
            found.append((path.relative_to(vault).as_posix(), title, len(todo), len(steps), todo[0] if todo else ""))
    return found


def _words(step):
    """A step of a plan without its links and stars."""
    step = re.sub(r"\[\[(?:[^\]|]*\|)?([^\]]*)\]\]", r"\1", step)
    return plain(re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", step).replace("*", "").replace("`", ""), 100)


def _web(url):
    return f" [open the original](<{url}>)" if re.fullmatch(r"https?://[^\s<>\\|`]+", url) and "%%" not in url else ""


def home_page(graph, saved, vault, questions, left, by_segment):
    current = {p: n for p, n in saved.items() if not n["old"]}
    unread = {p: n for p, n in current.items() if n["status"] in ("unread", "asking", "failed")}
    ready = {p: n for p, n in current.items() if p not in unread}
    newest = sorted(ready, key=lambda p: (ready[p]["day"], p), reverse=True)
    topics = [k for k in graph.paths if k not in graph.lists]

    lines = ["# Your second brain", "",
             f"{len(ready)} notes, {len(graph.lists)} lists and {len(topics)} topics. "
             "Click any name to open it.", "",
             "**Look through everything:** " + ", ".join(link(name, name[:-5]) for name in BASES), "",
             *([f"**What I know about you:** {link(memory.PAGE, 'your rules')}. You can change them there.", ""]
               if Path(vault, memory.PAGE).exists() else []),
             *by_segment.home(), "## Plans", ""]
    found = plans(vault)
    for path, title, todo, total, step in found:
        if todo:
            lines.append(f"- {link(path, title)}: {total - todo} of {total} steps done. Next: {_words(step)}")
    done = [link(path, title) for path, title, todo, *_ in found if not todo]
    if done:
        lines.append(f"- Finished: {', '.join(done)}")
    if not found:
        lines.append("No plans yet. Make a note in the folder Plans and add steps with boxes.")
    lines += ["", "## Newest notes", ""]
    if not ready:
        lines.append("Nothing yet. Send something to your Telegram bot.")
    for p in newest[:10]:
        n = ready[p]
        lines.append(f"- {link(p, n['title'])} ({', '.join(plain(x) for x in (n['type'], n['city'], n['day']) if x)})")
    if len(newest) > 10:
        lines += ["", f"All {len(newest)} are in {link('All notes.base', 'All notes')}."]

    if graph.lists:
        lines += ["", "## Lists", ""]
        for k in sorted(graph.lists):
            size = sum(f[1:] == ("in list", k) for f in graph.now)
            lines.append(f"- {graph.show(graph.topics[k]['name'])}: {size}")
    if topics:
        weight = {k: len(graph.facts(k)) + len(graph.notes[k]) for k in topics}
        top = sorted(topics, key=lambda k: (-weight[k], k))
        lines += ["", "## Topics", "", ", ".join(graph.show(graph.topics[k]["name"]) for k in top[:12])
                  + (f", and {len(top) - 12} more in the folder Topics." if len(top) > 12 else ".")]

    if questions:
        lines += ["", "## Worth a look", "",
                  "Doubts about single notes. Send `/review` to your Telegram bot to clear them: **Keep** leaves "
                  "the note as it is, **Archive** puts the whole note away. To change only a list, tell the bot "
                  "in words.", ""]
        lines += [f"- {plain(q['text'], 400)} {link(q['note'], 'See the note')}" for q in questions[:10]]
        if len(questions) > 10:
            lines.append(f"- And {len(questions) - 10} more.")
    if unread:
        lines += ["", "## Not read yet", "",
                  "Your PC reads these by itself while it is on. Failed ones say why.", ""]
        for p in sorted(unread, key=lambda p: (unread[p]["day"], p), reverse=True)[:15]:
            n = unread[p]
            why = f" Failed: {plain(n['issue'] or 'reason not known')}" if n["status"] == "failed" else ""
            why = " Waits for your answer in Telegram." if n["status"] == "asking" else why
            lines.append(f"- {link(p, n['title'])} {n['day']}{_web(n['url'])}{why}")
        if len(unread) > 15:
            lines.append(f"- And {len(unread) - 15} more.")

    lines += ["", "## Add something", "",
              "Send it to your Telegram bot: a link, a photo, a voice message or a few words. "
              "Start with `private` to keep it away from every AI. It appears here after your PC's next run.",
              "", "To change a list, just say so to the bot: \"Drop Growth Memo from my marketing websites\".",
              "", "## Ask something", "",
              "Send the bot a question that starts with a question mark: `? veg place in Jaipur`. "
              "It also understands Hindi and Hinglish.",
              "", "## Find your way in Obsidian", "",
              "- **Ctrl + O** jumps to a page. Other names work too.",
              "- **Ctrl + Shift + F** searches all text.",
              "- **Ctrl + G** shows how everything is connected. Each folder has its own colour.",
              "- **Ctrl + Alt + Left**, or the arrow at the top left of the page, goes back."]
    if left:
        lines += ["", "## Pages that are yours now", "",
                  "You made or changed these, so they are left alone and are no longer updated. To get "
                  "the automatic page back, rename or delete yours.", "", *(f"- {link(p, p)}" for p in left)]
    return _page({}, lines)


def _base(folders, columns, views):
    """A table for Obsidian's own Bases. JSON strings are valid YAML."""
    q = json.dumps
    lines = ["filters:", "  and:", "    - or:", *(f"        - {q(f'file.inFolder({q(f)})')}" for f in folders),
             "    - 'file.ext == \"md\"'", "    - 'note.private != true'", "    - 'note.status != \"private\"'",
             "formulas:", "  Note: 'file.asLink(if(note.title, note.title, file.basename))'",
             "  Kind: 'if(note.type, note.type, \"reel\")'",
             "  Saved: 'if(note.saved, note.saved, note.saved_at)'",
             "properties:", *(f"  {c}:\n    displayName: {q(name)}" for c, name in columns.items()), "views:"]
    for name, kind, wanted, extra in views:
        lines += [f"  - type: {kind}", f"    name: {q(name)}"]
        if wanted:
            lines += ["    filters:", "      and:", *(f"        - {q(w)}" for w in wanted)]
        lines += [f"    {x}" for x in extra]
        lines += ["    order:", *(f"      - {c}" for c in columns),
                  "    sort:", "      - property: formula.Saved", "        direction: DESC"]
    return _sealed("\n".join(lines), "#")


def _by(column):
    return ["groupBy:", f"  property: {column}", "  direction: ASC"]


CURRENT = ["note.archived != true", 'note.status != "archived"', 'note.status != "trash"']
LOOK = {"formula.Note": "Note"}
END = {"note.tags": "Tags", "formula.Saved": "Saved"}
BASES = {
    "All notes.base": _base(NOTE_FOLDERS, {**LOOK, "formula.Kind": "Kind", "note.segment": "Segment", "note.city": "City",
                                           "note.summary": "In short", **END}, [
        ("Newest", "table", CURRENT, []),
        ("By segment", "table", CURRENT, _by("note.segment")),
        ("By kind", "table", CURRENT, _by("formula.Kind")),
        ("Not read yet", "table", ['note.status == "unread" || note.status == "asking" || '
                                    'note.status == "failed"'], []),
        ("Archived", "table", ['note.archived == true || note.status == "archived"'], [])]),
    "Places.base": _base(["Places"], {**LOOK, "note.city": "City", "note.area": "Area", "note.diet": "Food",
                                      "note.serves": "Serves", "note.status": "Status", **END}, [
        ("All places", "table", CURRENT, []),
        ("By city", "table", CURRENT, _by("note.city")),
        ("Veg", "table", [*CURRENT, 'note.diet == "veg" || note.diet == "both"'], []),
        ("To try", "table", ['note.status == "to-try"', "note.archived != true"], [])]),
    "Companies.base": _base(["Companies"], {**LOOK, "note.city": "City", "note.summary": "In short",
                                            "note.source": "Came from", **END}, [
        ("All companies", "table", CURRENT, []),
        ("By city", "table", CURRENT, _by("note.city"))]),
    "Learning.base": _base(["Learning", "reels"], {**LOOK, "note.category": "Subject", "note.creator": "Made by",
                                                   **END}, [
        ("All", "table", CURRENT, []),
        ("By subject", "table", CURRENT, _by("note.category")),
        ("With pictures", "cards", [*CURRENT, 'file.inFolder("reels")'], ["image: note.cover"])]),
}

SETTINGS = {
    "app.json": {
        "openBehavior": "file:Home.md",  # what Obsidian opens at its start
        "defaultViewMode": "preview",  # reading, so that a stray key changes nothing
        "propertiesInDocument": "hidden",  # technical, and search and the tables read them anyway
        "showInlineTitle": False, "showRibbon": True,  # notes start with their title already
        "attachmentFolderPath": "attachments", "userIgnoreFilters": [".brain/"]},
    "graph.json": {
        "hideUnresolved": True, "showAttachments": False, "showTags": False, "showOrphans": True,
        "search": "-path:\"Home.md\"",  # it links to everything new, which hides the real connections
        "colorGroups": [{"query": f'path:"{folder}/"', "color": {"a": 1, "rgb": colour}} for folder, colour in {
            "Segments": 0xF5C211, "Lists": 0xE5A50A, "Topics": 0x3584E4, "Plans": 0xE01B24, "Places": 0x2EC27E, "Companies": 0x9141AC,
            "Learning": 0x1AB5B5, "reels": 0xE66100, "Inbox": 0x986A44, "concepts": 0x77767B}.items()]},
    "bookmarks.json": {"items": [{"type": "file", "ctime": 0, "path": path, "title": path.rsplit(".", 1)[0]}
                                 for path in ("Home.md", "All notes.base")]},
}


def first_time(vault, state):
    """Obsidian's settings, the Plans folder and the list of segments. Once made they are the owner's."""
    vault = Path(vault)
    if not state.get("segments_made"):  # not again after the owner removed it
        if not (vault / segments.PAGE).exists():
            notes.write(vault / segments.PAGE, segments.START)
        state["segments_made"] = True
    if not (vault / "Plans").exists():
        notes.write(vault / "Plans" / "How plans work.md", HOW_PLANS_WORK)
    if not (vault / ".obsidian").exists():
        ready = vault / ".brain" / "obsidian-settings"  # moved in one go, so a stop never leaves half
        shutil.rmtree(ready, ignore_errors=True)
        for name, content in SETTINGS.items():
            notes.write(ready / name, json.dumps(content, indent=2) + "\n")
        ready.rename(vault / ".obsidian")


def _mark(vault, state, hidden, copy):
    """Changes when a note, a plan or the graph did, without asking the server."""
    # This file too, so that an update of the program reaches the pages.
    seen = [*(_hash(Path(m).read_text(encoding="utf-8")) for m in (__file__, segments.__file__)), state.get("connected"), state.get("forget"),
            sorted(hidden), copy]
    paths = [p for folder in NOTE_FOLDERS for p in Path(vault, folder).glob("*.md")]
    paths += [*Path(vault, "Plans").rglob("*.md"), *Path(vault).glob(segments.PAGE)]
    for path in sorted(paths):
        stat = path.stat()
        seen.append([path.relative_to(vault).as_posix(), stat.st_mtime_ns, stat.st_size])
    return _hash(json.dumps(seen, sort_keys=True))


def update(server, vault, state, remember, now=time.time):
    """Make the pages again if something changed. Returns whether it did.

    This reads the whole graph. So with many notes it waits longer in between (1,000 notes: under three hours),
    except when something has to leave the pages.
    """
    vault = Path(vault)
    first_time(vault, state)
    copy = server_copy(vault)
    pending, day = state.get("forget") or [], copy.pop("day")
    # A copy of the same day may have been made before the server forgot them.
    gone = {p for p, since in state.get("hidden", {}).items() if since >= day}
    hidden = {*pending, *(p for p in copy["known"] if _hash(p) in gone)}
    mark = _mark(vault, state, hidden, copy)
    if state.get("obsidian") == mark:
        return False
    many = len(copy["known"])
    if many > 60 and now() - state.get("obsidian_at", 0) < many * 10 and not (pending or state.get("obsidian_now")):
        return False
    failed = 0
    try:
        data = _from_tables({table: backup.table_rows(server, table) for table in TABLES})
    except Exception:
        if not (hidden and copy["topics"]):
            raise
        data = copy  # what just became private must leave the pages also when the server is away
        failed += 1  # so that the next run tries again

    def attempt(work, *args):
        nonlocal failed
        try:
            return work(*args)
        except OSError as exc:  # one page that is locked must not hold back the others
            log.warning("a page for Obsidian was not written: %s", type(exc).__name__)
            failed += 1

    for part in ("facts", "links", "mentions", "issues"):
        data[part] = [x for x in data[part] if x.get("note") not in hidden]
    data["known"] = [p for p in data["known"] if p not in hidden]
    saved = {p: n for p, n in saved_notes(vault).items() if p not in pending}
    graph = Graph(data, saved, pending)
    folders = [p for p in vault.iterdir() if p.is_dir() and p.name[0] != "." and p.name not in OURS]
    others = [*vault.glob("*.md"), *(p for folder in folders for p in folder.rglob("*.md"))]
    made = {}
    for path in (p for folder in OURS for p in vault.glob(f"{folder}/*.md")):
        title = re.search(r"^# .*", attempt(path.read_text, "utf-8", "replace") or "", re.M)
        made[path.relative_to(vault).as_posix().casefold()] = title and title[0]
    taken = {"home", *(p.stem.casefold() for p in others)}
    of_topics = {Path(name).stem for name in made if not name.startswith("segments/")}
    by_segment = Segments(attempt(segments.chosen, vault) or {}, graph, taken | of_topics, made)
    graph.name_pages(taken | {Path(p).stem.casefold() for p in by_segment.paths.values()}, made)

    pages = {path: by_segment.page(main) for main, path in by_segment.paths.items()}
    pages |= {path: topic_page(graph, k) for k, path in graph.paths.items()} | BASES
    for name, text in pages.items():
        attempt(_put, vault, name, text)
    wanted, left = {name.casefold() for name in pages}, []
    for path in sorted([*(p for folder in OURS for p in vault.glob(f"{folder}/*.md")), *map(vault.joinpath, BASES)]):
        name = path.relative_to(vault).as_posix()
        if path.name.startswith(".tmp_") or not path.exists():
            continue
        if not attempt(ours, path):
            left.append(name)
        elif name.casefold() not in wanted:
            attempt(path.unlink)

    # A changed Home stays as it is, and the automatic one moves next to it.
    home, spare = vault / "Home.md", vault / "Home (automatic).md"
    yours = home.exists() and not ours(home)
    questions = [q for q in data.get("issues", []) if q["note"] in graph.saved]
    attempt(_put, vault, spare.name if yours else home.name,
            home_page(graph, saved, vault, questions, ["Home.md", *left] if yours else left, by_segment))
    if not yours and spare.exists() and ours(spare):
        attempt(spare.unlink)
    if not failed:
        state.update(obsidian=mark, obsidian_at=now())
        state.pop("obsidian_now", None)
        remember()
    return True
