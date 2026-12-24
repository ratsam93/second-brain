"""Plain Markdown notes in an Obsidian vault."""

import json
import os
import re
from datetime import date
from pathlib import Path

FOLDERS = {"place": "Places", "company": "Companies", "learning": "Learning", "note": "Inbox"}
CITY_ALIASES = {
    "bengaluru": "Bangalore", "blr": "Bangalore", "bombay": "Mumbai", "gurgaon": "Gurugram",
    "calcutta": "Kolkata", "madras": "Chennai", "new delhi": "Delhi", "mysore": "Mysuru",
}


def city_name(raw):
    name = " ".join(unlink(raw).split())
    return CITY_ALIASES.get(name.lower(), name.title())


def unlink(value):
    return str(value or "").replace("[[", "").replace("]]", "").strip()


def safe_name(text):
    """A file name that Windows and Obsidian both accept."""
    name = re.sub(r'[<>:"/\\|?*#^\[\]\x00-\x1f]', " ", str(text))
    name = " ".join(name.split())[:80].strip(". ") or "untitled"
    if re.fullmatch(r"(?i)(con|prn|aux|nul|com\d|lpt\d)(\..*)?", name):
        name = "_" + name
    return name


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(".tmp_" + path.name)
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def _value(value):
    # These three characters are line breaks to some programs, so they must not stand in a property.
    return json.dumps(value, ensure_ascii=False).translate(
        {0x85: "\\u0085", 0x2028: "\\u2028", 0x2029: "\\u2029"})


def render(meta, body):
    # JSON values are valid YAML, so Obsidian reads them as properties.
    head = "\n".join(f"{k}: {_value(v)}" for k, v in meta.items())
    return f"---\n{head}\n---\n\n{body.strip()}\n"


def _scalar(raw):
    raw = raw.strip()
    try:
        return json.loads(raw)
    except ValueError:
        pass
    if raw.startswith("[") and raw.endswith("]") and not raw.startswith("[["):
        return [_scalar(x) for x in raw[1:-1].split(",") if x.strip()]
    return raw.strip("'\"")


def parse(text):
    """Read the simple properties that we, Reel Mind and Obsidian write."""
    match = re.match(r"---\r?\n(.*?)\r?\n---\r?\n?(.*)", text, re.S)
    if not match:
        return {}, text
    meta, key = {}, None
    # Not splitlines(): it also breaks at rare characters, and saved text could then pass for a property.
    for line in match[1].replace("\r\n", "\n").split("\n"):
        item = re.match(r"\s*-\s+(.*)", line)
        if item and key:
            if not isinstance(meta[key], list):
                meta[key] = []
            meta[key].append(_scalar(item[1]))
        elif line[:1] in (" ", "\t") and key and isinstance(meta[key], list) and meta[key]:
            meta[key][-1] = f"{meta[key][-1]} {line.strip()}".strip("'\"")
        elif line[:1] in (" ", "\t") and key and isinstance(meta[key], str):
            meta[key] = f"{meta[key]} {line.strip()}".strip("'\"")
        elif ":" in line:
            key, raw = line.split(":", 1)
            key = key.strip()
            meta[key] = _scalar(raw) if raw.strip() else ""
    return meta, match[2].strip()


def read(path):
    """(properties, body) of a file. An older waiting note has its item's number only in its name."""
    meta, body = parse(path.read_text(encoding="utf-8", errors="replace"))
    number = re.search(r"-server-(\d+)$", path.stem)
    if number:
        meta.setdefault("item", int(number[1]))
    return meta, body


def with_property(text, key, value):
    """Set one property of a note and leave the rest as the person has it. None removes it."""
    match = re.match(r"---\r?\n(.*?\r?\n)---\r?\n?", text, re.S)
    head, body = (match[1], text[match.end():]) if match else ("", "\n" + text)
    head = re.sub(rf"^{re.escape(key)}:.*\n(?:[ \t-].*\n)*", "", head, flags=re.M)
    if value is not None:
        head += f"{key}: {_value(value)}\n"
    return f"---\n{head}---\n{body}"


def load(vault):
    """Every saved note as a dict of its properties plus body and path."""
    notes = []
    for folder in [*FOLDERS.values(), "reels"]:
        for path in sorted(Path(vault, folder).glob("*.md")):
            if path.name.startswith(".tmp_"):
                continue
            meta, body = read(path)
            meta.setdefault("type", "reel" if folder == "reels" else "note")
            meta.setdefault("title", path.stem)
            notes.append({**meta, "body": body, "path": path})
    return notes


def strings(value):
    values = value if isinstance(value, list) else [value] if value else []
    return [str(v).strip() for v in values if str(v).strip()]


def own_words(date, words, item=""):
    """One entry of the property "own": the day, the message it came from, and the words."""
    return f"{date}{f' #{item}' if item else ''}: {' '.join(words.split())[:4000]}"


def own_of(note, item):
    """The person's words from this message, as they stand in the note."""
    return next((x.split(": ", 1)[1] for x in strings(note.get("own")) if re.match(rf"\S+ #{item}: ", x)), "")


def read_own(note):
    """[(date, words)] that the person wrote or said themselves."""
    found = []
    for entry in strings(note.get("own")):
        match = re.match(r"(\d{4}-\d\d-\d\d)(?: #\d+)?: (.*)", entry, re.S)
        found.append(match.groups() if match else (str(note.get("saved") or "")[:10], entry))
    return found


SEEN = "\n\n---\n\n### Seen again "


def marked(part):
    """The numbers of the messages that a later part of a note (cut at SEEN) came from."""
    mark = re.match(r"\S+ %% item ([\d, ]+) %%", part)
    return {int(i) for i in mark[1].split(",") if i.strip()} if mark else set()


def part_of(parts, items):
    """Which of these parts of a note came from one of these messages. The first, if no other says so.

    What belongs to a message must stand in its part, because that goes when the message becomes private.
    """
    ids = {int(i) for i in items if str(i).isdigit()}
    return next((n for n in range(len(parts) - 1, 0, -1) if ids & marked(parts[n])), 0)


def items_of(meta):
    """The numbers of all messages that this note was made from, the later ones too.

    Only from the properties: the text can come from others, who could write any number into it.
    """
    found = [i for key in ("items", "item", "later_items") for i in strings(meta.get(key))]
    return list(dict.fromkeys(int(i) for i in found if i.isdigit()))


CORRECTED = re.compile(r"\n*^## Corrected by you \S+\n\n(?:>.*(?:\n|\Z))+", re.M)


def warnings(body):
    """What to check, from the part of a note that was added last."""
    found = re.search(r"^## Check before relying on it\n+((?:- .*(?:\n|\Z))+)", body.split(SEEN)[-1], re.M)
    return [line[2:] for line in found[1].splitlines()] if found else []


def join(path, items, own=()):
    """These messages belong to the message that made this note, so it goes when one of them becomes private."""
    text = path.read_text(encoding="utf-8")
    meta = parse(text)[0]
    there = strings(meta.get("items"))
    # In a note that already was there, they are named in later_items, and only their part goes with them.
    new = [str(i) for i in items if str(i) not in [*there, *strings(meta.get("later_items"))]]
    if new:
        text = with_property(text, "items", [int(i) for i in [*there, *new]])
    if own:
        before = [x for x in strings(meta.get("own")) if not any(re.match(rf"\S+ #{i}: ", x) for i in items)]
        text = with_property(text, "own", list(dict.fromkeys([*before, *own])))
    if new or own:
        write(path, text)


def keep(path):
    """The files in this note are never deleted by themselves."""
    text = path.read_text(encoding="utf-8")
    if not parse(text)[0].get("keep"):
        write(path, with_property(text, "keep", True))


def _note_for(folder, stem):
    """Its file. A corrected note keeps its file name, so its new title and city are looked at too."""
    path = Path(folder, stem + ".md")
    if path.exists():
        return path
    for other in sorted(Path(folder).glob("*.md")):
        meta, _ = read(other)
        if meta.get("corrected") and not meta.get("private"):
            title, city = str(meta.get("title")), unlink(meta.get("city"))
            if safe_name(f"{title} ({city})" if city else title).lower() == stem.lower():
                return other
    return path


def save_item(vault, item, *, source="", why="", attachments=(), issues=(), links=(),
              saved="", own=(), items=(), forwarded=False, full=""):
    """Write one classified item. A repeat is added to the existing note.

    saved: the day it was sent. own: own_words() entries. items: the messages it came from.
    full: the whole text of its photo or recording, with its heading.
    """
    kind = item.get("type") if item.get("type") in FOLDERS else "note"
    title = str(item.get("title") or "").strip() or "Untitled"
    saved = saved or str(date.today())
    city = city_name(item["city"]) if item.get("city") else ""
    stem = safe_name(f"{title} ({city})" if city else title)
    path = _note_for(Path(vault, FOLDERS[kind]), stem)

    extra = []
    if item.get("said"):
        extra += ["## From the source", *(f"- {x}" for x in strings(item["said"]))]
    if item.get("added"):
        extra += ["", "## Added by AI (check before relying on it)",
                  *(f"- {x}" for x in strings(item["added"]))]
    if why:
        extra += ["", f"**{'Forwarded message' if forwarded else 'Why I saved it'}:** {why}"]
    if len(links) > 1:
        extra += ["", "**Links:**", "", *(f"- {x}" for x in links)]
    elif source:
        extra += ["", f"**Source:** {source}"]
    warnings = list(dict.fromkeys([*issues, *strings(item.get("issues"))]))
    if warnings:
        extra += ["", "## Check before relying on it", *(f"- {x}" for x in warnings)]
    if full:
        extra += ["", full]
    for attachment in attachments:
        extra += ["", f"![[{attachment}]]"]

    if path.exists():
        old = path.read_text(encoding="utf-8")
        meta = parse(old)[0]
        diet = item.get("diet") if item.get("diet") in ("veg", "non-veg", "both") else ""
        for key, value in (("diet", diet if kind == "place" else ""), ("area", item.get("area")),
                           ("summary", item.get("summary"))):
            # Only what was missing is filled in, and never what the person corrected.
            if value and key in meta and meta[key] in ("", "unknown") and key not in strings(meta.get("corrected")):
                old = with_property(old, key, str(value))
        if own:
            # An edited message comes again, and its new words take the place of the old ones.
            before = [x for x in strings(parse(old)[0].get("own"))
                      if not any(re.match(rf"\S+ #{i}: ", x) for i in items)]
            old = with_property(old, "own", list(dict.fromkeys([*before, *own])))
        first, later = strings(meta.get("items")), strings(meta.get("later_items"))
        later = list(dict.fromkeys([*later, *(str(i) for i in items if str(i) not in first)]))
        if later:
            old = with_property(old, "later_items", [int(i) for i in later])
        # Obsidian does not show what stands between %% signs.
        mark = f" %% item {', '.join(map(str, items))} %%" if items else ""
        write(path, f"{old.rstrip()}{SEEN}{saved}{mark}\n\n" + "\n".join(extra).strip() + "\n")
        return path

    meta = {"title": title, "type": kind}
    if city:
        meta["city"] = f"[[{city}]]"
    if kind == "place":
        meta["area"] = str(item.get("area") or "")
        meta["serves"] = [f"[[{safe_name(d.title())}]]" for d in strings(item.get("serves"))]
        diet = item.get("diet")
        meta["diet"] = diet if diet in ("veg", "non-veg", "both") else "unknown"
        meta["status"] = "to-try"
    meta["tags"] = strings(item.get("tags"))
    meta["summary"] = str(item.get("summary") or "")
    meta["source"] = source
    meta["saved"] = saved
    if own:
        meta["own"] = list(own)
    if items:
        meta["items"] = list(items)
    if item.get("confidence"):
        meta["confidence"] = str(item["confidence"])
    write(path, render(meta, "\n".join([f"# {title}", "", meta["summary"], "", *extra])))
    return path


def correct(path, words, day, fields=None, lines=(), item="", edited=True, asked=""):
    """Change these properties and lines of a note, and keep the person's words in it.

    lines: [(old, new)], where an empty new one removes the line. item: the message of this note that the
    words belong to. edited: they take the place of what it said before. asked: the question that they answer.
    """
    text = path.read_text(encoding="utf-8")
    before, fields = parse(text)[0], fields or {}
    for key, value in fields.items():
        text = with_property(text, key, value)
    if fields:
        text = with_property(text, "corrected", list(dict.fromkeys([*strings(before.get("corrected")), *fields])))
    own = strings(before.get("own"))
    older = [x for x in own if item and edited and re.match(rf"\S+ #{item}: ", x)]
    entry = own_words(older[0][:10] if older else day, words, item)  # an edit keeps the day of its message
    text = with_property(text, "own", list(dict.fromkeys([*(x for x in own if x not in older), entry])))

    head, body = re.match(r"(---\n.*?\n---\n)(.*)", text, re.S).groups()
    first, *again = body.split(SEEN)
    if "title" in fields:
        first = first.replace(f"# {before.get('title')}\n", f"# {fields['title']}\n", 1)
    if fields.get("summary") and before.get("summary"):
        first = first.replace(f"\n{before['summary']}\n", f"\n{fields['summary']}\n", 1)
    rows = SEEN.join([first, *again]).split("\n")
    for old, new in lines:
        rows = [new if row == old else row for row in rows if new or row != old]
    parts = "\n".join(rows).split(SEEN)
    at = part_of(parts, [item])
    question = [f"*{' '.join(str(asked).split())}*"] if asked else []
    quoted = "\n".join(f"> {line}" for line in [*question, *words.splitlines()])
    section = f"## Corrected by you {day}\n\n{quoted}"
    if section not in parts[at]:  # it is there already if the last run stopped halfway
        parts[at] = f"{parts[at].rstrip()}\n\n{section}" + ("\n" if at == len(parts) - 1 else "")
    write(path, head + SEEN.join(parts))


def forget(vault, item_ids):
    """Take what came from these messages out of every note, because they became private.

    A note made only from them leaves the vault's folders. If other messages added to it, their
    parts stay. The note as it was is kept in .brain/removed, which nothing reads.
    Returns the changed notes' paths, relative to the vault.
    """
    ids, changed = {int(i) for i in item_ids}, []
    for path in sorted(Path(vault).rglob("*.md")):
        name = path.relative_to(vault)
        if name.parts[0].startswith(".") or path.name.startswith(".tmp_"):
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        meta, body = parse(text)
        first, *again = body.replace("\r\n", "\n").split(SEEN)
        from_them = bool(ids & {int(i) for i in strings(meta.get("items")) if i.isdigit()})
        kept = [s for s in again if not ids & marked(s)]
        if not from_them and len(kept) == len(again):
            continue
        write(Path(vault, ".brain", "removed", f"{date.today()} {path.name}"), text)
        changed.append(name.as_posix())
        if from_them and not kept:
            path.unlink()
            continue
        later = [int(i) for i in strings(meta.get("later_items")) if int(i) not in ids]
        own = [x for x in strings(meta.get("own"))
               if not any(re.match(rf"\S+ #{i}: ", x) for i in ids)]
        if from_them:
            own = [x for x in own if re.match(r"\S+ #\d+: ", x)]  # a correction can repeat what is private
            # Only what the other messages would have given the note on their own.
            meta = {k: meta[k] for k in ("title", "type", "city") if meta.get(k)}
            meta |= {"summary": "", "saved": kept[0][:10]}
            first = f"# {meta.get('title', path.stem)}"
        meta = {**meta, "own": own} if own else {k: v for k, v in meta.items() if k != "own"}
        meta.pop("later_items", None)
        if later:
            meta["later_items"] = later
        write(path, render(meta, SEEN.join([first, *kept])))
    return changed


def add_video_reading(path, reading):
    """Put what the screens showed at the top of a reel note and fold the older reading."""
    text = path.read_text(encoding="utf-8")
    match = re.match(r"(---\r?\n.*?\r?\n---\r?\n)(.*)", text, re.S)
    head, body = match.groups() if match else ("", text)
    yours = "".join(CORRECTED.findall(body))  # stays in sight, because it is newer than any reading
    body = CORRECTED.sub("\n\n", body)
    parts = ["## Seen in the video", "", str(reading.get("summary") or "").strip(), ""]
    parts += [f"- {x}" for x in strings(reading.get("shown"))]
    for heading, key in (("Corrected", "corrections"), ("Check before relying on it", "issues")):
        lines = strings(reading.get(key))
        if lines:
            parts += ["", f"### {heading}", *(f"- {x}" for x in lines)]
    write(path, f"{head}\n" + "\n".join(parts) + ("\n\n" + yours.strip() if yours else "")
          + "\n\n<details><summary>Earlier reading, mostly from the sound</summary>\n\n"
          + body.strip() + "\n\n</details>\n")
