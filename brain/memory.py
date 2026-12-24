"""The page "What I know about you.md": the rules that you taught the bot, to read and to change.

It goes both ways. The page is compared with what stood on it after the last run and with the server, so a
line that you changed, added or took away is told to the server, and what you told the bot appears here.
"""

import logging
import re
import urllib.error
from pathlib import Path

from . import notes

log = logging.getLogger("brain")
PAGE = "What I know about you.md"
MOST = 500  # characters of one rule
HEADINGS = {"about": "## About you", "instruction": "## Your instructions", "learned": "## Learned from your answers"}
INTRO = """# What I know about you

Claude reads these lines when it files what you save. Change a line, take one away or add one that starts
with `- `, and it counts from the next run. You can also tell your Telegram bot: "remember that ...".
"""
RULE = re.compile(r"[-*+][ \t]+(.*)")
NUMBER = re.compile(r"(?<!\S)\^m(\d+)(?!\w)")  # counts wherever it stands, so that no change to the line loses it
SIGNS = re.compile(r"[\s>]*(?:(?:[-*+]|\d+[.)])\s+)?")  # in front of a line that Obsidian indented, numbered or quoted


def rules(state):
    """The rules as they were at the last contact with the server, newest first."""
    return state.get("memory", {}).get("rules", [])


def _line(text):
    """A rule on one line, that cannot pass for another one or hide what follows it."""
    text = re.sub("%{2,}", "%", str(text or ""))
    return " ".join(NUMBER.sub(" ", text).split())[:MOST].strip()


def _read(text):
    """(lines, headings that are there, numbers that stand on the page without being the one of a rule).

    A line is ("heading", kind), ("rule", id or 0, words, kind) or its text.
    """
    lines, kind, there, seen, loose = [], "", set(), set(), set()
    names = {heading.casefold(): k for k, heading in HEADINGS.items()}
    for line in text.replace("\r\n", "\n").split("\n"):
        numbers = [int(n) for n in NUMBER.findall(line)]
        words = SIGNS.sub("", line, count=1) if numbers else (RULE.fullmatch(line) or ["", ""])[1]
        name = names.get(" ".join(line.split()).casefold())
        if name and name not in there:
            kind = name
            there.add(name)
            lines.append(("heading", name))
        elif re.match(r"#{1,6}\s", line):
            kind = ""
            loose.update(numbers)
            lines.append(line)
        elif (numbers or kind) and _line(words):
            number = numbers[0] if numbers else 0
            loose.update(numbers[1:])
            number = 0 if number in seen else number  # a line that was copied and changed is a new rule
            if not number and not kind:
                lines.append(line)
                continue
            seen.add(number)
            lines.append(("rule", number, _line(words), kind))
        elif numbers:
            continue  # only its number is left, so its words were taken away
        else:
            lines.append(line)
    return lines, there, loose


def _write(lines, there, known):
    """The page with the rules that the server knows now, and everything else as it was."""
    shown = {line[1] for line in lines if line[0:1] == ("rule",)}
    new = {k: [f"- {_line(r['text'])} ^m{r['id']}" for r in known.values()
               if r["id"] not in shown and (r["kind"] if r["kind"] in HEADINGS else "instruction") == k]
           for k in HEADINGS}
    out, pending = [], []
    for line in lines:
        if pending and line != "":  # they stand below the empty line after the heading
            out += pending + ([""] if isinstance(line, str) or line[0] == "heading" else [])
            pending = []
        if isinstance(line, str):
            out.append(line)
            if pending:
                out += pending
                pending = []
                if out[-1] != "":
                    out.append(None)  # an empty line, unless a rule follows
        elif line[0] == "heading":
            out.append(HEADINGS[line[1]])
            pending = new[line[1]]
        elif not line[1]:
            out.append(f"- {line[2]}")  # the server did not take it, so it is tried again
        elif line[1] in known:
            out.append(f"- {_line(known[line[1]]['text'])} ^m{line[1]}")
    out += pending
    for n, line in enumerate(out):
        if line is None:
            after = out[n + 1] if n + 1 < len(out) else ""
            out[n] = "" if after and not after.startswith("- ") else None
    text = "\n".join(line for line in out if line is not None).strip("\n")
    for kind in HEADINGS:
        if kind not in there:
            text += "\n\n" + "\n".join([HEADINGS[kind], "", *new[kind]]).rstrip()
    return text.strip("\n") + "\n"


def sync(server, vault, state, remember):
    """Bring the page, the server and the rules that the AI gets to the same state."""
    path, mind = Path(vault, PAGE), state.setdefault("memory", {})
    try:
        found = server.json("memory").get("rules")
    except urllib.error.HTTPError as exc:
        if exc.code not in (403, 404):  # 403 is what a guest gets for what it does not know
            raise
        return  # the server of the version before this one
    if not isinstance(found, list):
        return
    mind["rules"] = found
    remember()
    text = path.read_text(encoding="utf-8") if path.exists() else ""
    lines, there, loose = _read(text or INTRO)
    before, known = mind.get("page", {}), {r["id"]: r for r in found}  # page: what we wrote there, by id
    edit = []
    for n, line in enumerate(lines):
        if line[0:1] != ("rule",):
            continue
        _, number, words, kind = line
        was = before.get(str(number))
        if number in known:
            if was is not None and words not in (was, _line(known[number]["text"])):
                edit.append({"id": number, "text": words})
        elif number and words == was:
            continue  # you took it away on the phone
        else:
            lines[n] = ("rule", 0, words, kind or "instruction")
    on_page = {line[1] for line in lines if line[0:1] == ("rule",)}

    def adopt():
        """A new line that the server knows by now gets its number."""
        free = {_line(r["text"]).casefold(): r["id"] for r in reversed(known.values()) if r["id"] not in on_page}
        for n, line in enumerate(lines):
            if line[0:2] == ("rule", 0) and line[2].casefold() in free:
                number = free.pop(line[2].casefold())
                lines[n] = ("rule", number, line[2], line[3])
                on_page.add(number)

    adopt()  # the last run told the server, but could not write the page
    add = [{"text": line[2], "kind": line[3]} for line in lines if line[0:2] == ("rule", 0)]
    # A page that is gone or lost its headings is damaged, which is never a wish to remove what stood there.
    whole = bool(text) and there == set(HEADINGS)
    remove = [int(i) for i in before if int(i) in known and int(i) not in on_page | loose] if whole else []
    if edit or remove or add:
        answer = server.json("memory", {"edit": edit, "remove": remove, "add": add})
        mind["rules"] = answer["rules"]
        remember()
        known = {r["id"]: r for r in answer["rules"]}
        adopt()
    new = _write(lines, there, known)
    if (path.read_text(encoding="utf-8") if path.exists() else "") != text:
        return  # you are writing on it now, so the next run does it
    if new != text:
        notes.write(path, new)
    mind["page"] = {str(i): _line(r["text"]) for i, r in known.items()}
    remember()


def learned(server, item, found):
    """Tell the server a rule that an answer showed. It asks nobody, but the person can undo it."""
    text = _line(found.get("text")) if isinstance(found, dict) else ""
    if not text or not item:
        return
    replaces = found.get("replaces") if isinstance(found.get("replaces"), list) else []
    try:
        server.json("memory", {"learned": {"item": item, "text": text,
                                           "replaces": [i for i in replaces if type(i) is int]}})
    except Exception as exc:  # what was saved is filed all the same
        log.warning("a rule was not remembered: %s", type(exc).__name__)
