"""Reads what waits in the vault and files it as notes."""

import json
import logging
import re
import tempfile
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

from . import ai, extra, files, memory, notes, phone, sources, video

log = logging.getLogger("brain")
MAX_LINKS = 15   # read from one message
MAX_FILES = 40   # pictures given to the AI at once
MAX_TEXT = 40000  # characters of a photo's or recording's full text in its note
URL = re.compile(r"https?://\S+")
WONDER = 3   # times a day that a card asks what something is for
PRIVATE = re.compile(r"[\W\d_]*(private\b|प्राइवेट)", re.I)  # as in the server's message.js
FILE = {"photo": "photo", "voice": "audio"}  # the kinds of messages whose files are deleted after some days
GONE = r"(?:Photo|Audio) removed on [\d-]+\."  # what files.py writes in place of a file
SAVED = {kind: re.compile(rf"^## (?:{heading})\n\n(.+?)(?=\n\n(?:#|!\[\[|---|{GONE})|\Z)", re.S | re.M)
         for kind, heading in (("photo", "Text in the (?:photo|pictures)"), ("audio", "What was said"))}


def links_of(meta):
    return meta.get("links") or ([meta["url"]] if meta.get("url") else [])


def split(text, most=3800):
    """Telegram takes 4096 characters in one message, so a long text becomes several, cut at line breaks."""
    while len(text) > most:
        end = text.rfind("\n", 1, most)
        end = end if end > 0 else most
        yield text[:end]
        text = text[end:].removeprefix("\n")
    yield text


def make_private(path):
    """Mark a waiting note as private, so that nothing sends it to an AI."""
    meta, body = notes.read(path)
    if not meta.get("private"):
        meta.update(status="private", private=True)
        notes.write(path, notes.render(meta, body))


def saved_words(vault, entry, item):
    """What is known of a photo or recording without its file, which may be deleted by now.

    text: its words, as its notes hold them. shows: see Brain.recall().
    """
    saved = dict(entry.get("saved") or {})
    if entry.get("shows"):
        saved["shows"] = entry["shows"]
    # An older version did not say which of the two it is.
    kinds = [entry["file"]] if entry.get("file") else [] if "file" in entry else [*SAVED]
    for path in (Path(vault, name) for name in entry.get("paths", [])):
        meta, body = notes.read(path) if path.exists() else ({"private": True}, "")
        parts = body.split(notes.SEEN)
        part = "" if meta.get("private") else parts[notes.part_of(parts, [item])]
        # The pictures of an album have one part together, and files.py gives each a section of its own.
        found = [text for kind in kinds for text in SAVED[kind].findall(part)]
        if found:
            saved["text"] = "\n\n".join(found)
    return saved


class Brain:
    def __init__(self, server, ai, vault):
        self.server, self.ai, self.vault = server, ai, Path(vault)
        self.tools = sources.Tools()
        self.ai_down, self.no_speech, self.failed = False, False, 0
        self.state_file = self.vault / ".brain" / "state.json"
        try:
            self.state = json.loads(self.state_file.read_text(encoding="utf-8"))
        except FileNotFoundError:
            self.state = {"enriched": []}

    def remember(self):
        notes.write(self.state_file, json.dumps(self.state))

    def reply(self, text):
        try:
            for part in split(text):
                self.server.call("sendMessage", text=part)
        except Exception as exc:
            log.warning("reply failed: %s", type(exc).__name__)

    def material(self, parts, last=False):
        """What the AI needs to see for these Inbox notes (more than one for an album).

        Returns (material, links to try again later, the reason). `last`: do not wait any longer.
        """
        result, later, reason = sources.Material(), [], ""
        result.said, result.spoken = [], set()  # everything heard in recordings, and in which items
        result.private = False  # the person began a recording with the word "private"
        result.cut = False  # not every picture was given to the AI
        result.photo = []  # the words of photos that are deleted by now
        for meta, _, _ in parts:
            attachment, mime = meta.get("attachment", ""), meta.get("mime", "")
            path = self.vault / attachment
            if not attachment:
                found, text = self.saved(meta)
                if meta.get("kind") == "photo" and text:
                    if text in result.photo:  # the pictures of an album have their words together
                        found.text = found.text.removesuffix(text).strip()
                    else:
                        result.photo.append(text)
            elif mime.startswith("audio/"):
                found = self.tools.from_audio(path)
            elif mime.startswith("video/"):
                found = self.tools.from_video(path)
            elif sources.is_document(attachment, mime):
                try:
                    found = sources.from_document(path)
                except sources.Gone as exc:
                    if len(parts) == 1:
                        raise
                    found = sources.Material(issues=[f"{path.name}: {exc}"])
            else:
                found = sources.Material(files=[(path.read_bytes(), mime)])
            if meta.get("own_voice") and found.heard:
                result.heard += found.heard + "\n"
                result.private = result.private or bool(PRIVATE.match(found.heard))
            if found.heard:
                result.said.append(found.heard)
                result.spoken.add(meta.get("item"))
            result.text += found.text + "\n\n"
            result.files += found.files
            result.issues += found.issues + ([meta["issue"]] if meta.get("issue") else [])
        links = [link for meta, _, _ in parts for link in links_of(meta)]
        room = ai.MATERIAL // max(1, len(links[:MAX_LINKS]))
        for link in links[:MAX_LINKS]:
            where = f"{link}: " if len(links) > 1 else ""
            try:
                one = self.tools.from_link(link, last)
            except sources.Gone as exc:
                result.issues.append(f"{where}{exc}")
                continue
            except Exception as exc:
                why = str(exc) if isinstance(exc, sources.Later) else "it could not be read"
                if last:
                    result.issues.append(f"{where}{why}, so only your message was saved")
                else:
                    later, reason = [*later, link], why
                continue
            if len(links) > 1 and len(one.text) > room:
                result.issues.append(f"{where}too long, so only the start was read")
                one.text = one.text[:room]
            result.text += one.text + "\n\n"
            result.files += one.files
            result.issues += [where + issue for issue in one.issues]
        if links[MAX_LINKS:]:
            result.issues.append(f"only the first {MAX_LINKS} links were read, not these: "
                                 + " ".join(links[MAX_LINKS:]))
        result.text = result.text.strip()
        if len(result.text) > ai.MATERIAL:
            result.issues.append("too long, so only the start was read")
        if len(result.files) > MAX_FILES:
            result.issues.append(f"only the first {MAX_FILES} pictures were read")
            del result.files[MAX_FILES:]
            result.cut = True
        return result, later, reason

    def saved(self, meta):
        """What is known of a photo or recording that was read once, was deleted since, and has to be filed
        anew. Returns (material, only the words that were in it)."""
        words = self.state.get("made", {}).get(str(meta.get("item")), {}).get("saved") or {}
        if meta.get("kind") not in ("photo", "voice") or not words:
            return sources.Material(), ""
        text = words.get("text", "")
        if meta["kind"] == "voice":
            return sources.Material(text, heard=text), text
        return sources.Material("\n\n".join(filter(None, [words.get("shows"), text]))), text

    def recall(self, meta):
        """Before something that was filed is read or corrected again, keep what its notes say of its photo or
        recording, because that file is deleted one day.

        "shows" is the part of the note about a photo, as it was before anything was said about the photo in
        messages of their own. One of those can become private alone, and then the rest is made anew from this.
        """
        made = self.state.get("made", {})
        entry = made.get(str(meta.get("item")), {})
        path = next((p for p in (self.vault / name for name in entry.get("paths", [])) if p.exists()), None)
        if not path and not meta.get("answer"):  # its note is gone, so what the person answered counts again
            meta.update(entry.get("asked", {}))
        if meta.get("kind") in FILE:  # an older version did not say it
            entry.setdefault("file", FILE[meta["kind"]])
        if not entry.get("file"):
            return
        album = {int(i) for i, e in made.items() if meta.get("album") and e.get("album") == meta["album"]}
        note, body = notes.read(path) if path else ({}, "")
        if entry["file"] == "photo" and path and not note.get("private"):
            parts = body.split(notes.SEEN)
            part = parts[notes.part_of(parts, [meta["item"]])]
            of = notes.marked(part) or {int(i) for i in notes.strings(note.get("items")) if i.isdigit()}
            if of <= album | {meta["item"]} and not any(notes.own_of(note, i) for i in meta.get("joined") or []):
                text = re.sub(rf"^(?:\S+ %% item .*%%|!\[\[.*\]\]|{GONE})$", "", SAVED["photo"].sub("", part), flags=re.M)
                entry["shows"] = re.sub(r"\n{3,}", "\n\n", text).strip()[:2000]
        if not meta.get("attachment"):
            entry["saved"] = saved_words(self.vault, entry, meta["item"])
        self.remember()

    def file(self, raw):
        """Read one waiting note and file it. Returns False if its link has to wait."""
        meta, body = notes.read(raw)
        parts = [(meta, body, raw)]
        if meta.get("album"):
            for path in sorted(raw.parent.glob("*.md")):
                other, words = notes.read(path)
                if path != raw and other.get("album") == meta["album"]:
                    parts.append((other, words, path))
            if any(m.get("private") for m, _, _ in parts):
                for _, _, path in parts:
                    make_private(path)
                self.made([m for m, _, _ in parts], [])
                return False
            whole, parts = parts, [p for p in parts if p[0].get("status") in ("unread", "asking")]
        else:
            whole = parts
        for m, _, _ in parts:
            self.recall(m)
        attachments = [m["attachment"] for m, _, _ in parts if m.get("attachment")]
        said = [re.sub(r"\s*!\[\[.*?\]\]$", "", b) for _, b, _ in parts]
        typed = "\n".join(filter(None, said))
        if len(parts) == 1 and self.correct_edit(raw, meta, typed):
            return True
        last = sources.expired(meta)
        found, later, reason = self.material(parts, last)
        if found.private:  # the server could not hear it, or it would have said so
            for _, _, path in whole:
                make_private(path)
            self.made([m for m, _, _ in whole], [])
            self.state["say_private"] = [*self.state.get("say_private", []), *(m["item"] for m, _, _ in whole if m.get("item"))]
            self.remember()
            self.reply(f"Your recording of {meta.get('saved')} begins with the word private, so it stays in Inbox as a "
                       "private item. It was turned into text only on your PC, and no AI was given it.")
            return False
        links = [link for m, _, _ in parts for link in links_of(m)]
        read = [link for link in links if link not in later]
        if later and not read and not attachments:
            self.put_off(raw, meta, body)
            return False
        answered = next((m for m, _, _ in parts if m.get("answer")), None)
        if not (typed or answered or links or found.text or found.files) and meta.get("kind") in ("photo", "voice"):
            raise sources.Gone("its file was deleted after ten days, and what its note said of it also came from words "
                               "that are private now. The old note is in the folder .brain/removed of your vault")
        settled = bool(answered) or any(m.get("no_question") for m, _, _ in parts)
        more = {"rules": memory.rules(self.state), "ask": False if settled else None,
                "answer": answered and (str(answered.get("question") or ""), str(answered["answer"]))}
        # Words that are not the person's own, such as a forwarded caption, are material and may ask for nothing.
        own_typed = "\n".join(filter(None, (
            "\n".join(words for _, words in notes.read_own({"own": m.get("own")})) if m.get("theirs") else text
            for (m, _, _), text in zip(parts, said))))
        theirs = "\n".join(text for (m, _, _), text in zip(parts, said) if m.get("theirs") and text)
        given = f"The message, with words that the person did not write:\n{theirs}\n\n{found.text}" if theirs else found.text
        result = self.ai.read(own_typed, given, found.files,
                              **{k: v for k, v in more.items() if v or v is False})
        # A question is only ever the person's own typed words, never something inside a
        # screenshot or a forwarded message.
        if (result.get("intent") == "question" and meta.get("own", True)
                and not meta.get("as_note") and not last and not attachments and not links
                and not meta.get("joined") and not settled):
            try:
                answer = self.server.json("ask", {"question": typed})["answer"]
            except Exception as exc:  # the note waits until there is an answer
                log.warning("a question was not answered: %s", type(exc).__name__)
                self.put_off(raw, meta, body)
                return False
            self.reply(f"You asked: {typed[:200]}\n{answer}")
            self.made([meta], [])
            raw.unlink()  # last, so that nothing is lost if the PC goes off in between
            return True
        items = [i for i in result.get("items") or [] if isinstance(i, dict)]
        if not settled and not last and self.ask(parts, result, items):
            return False
        if not items:
            raise ValueError("nothing recognised")
        day = str(meta.get("saved") or date.today())[:10]
        ids = [i for m, _, _ in parts if m.get("item") for i in (m["item"], *(m.get("joined") or []))]
        own = [entry for m, _, _ in parts for entry in m.get("own") or []]
        if found.heard:
            own.append(notes.own_words(day, found.heard, meta.get("item", "")))
        why = "" if URL.fullmatch(typed) else typed
        if answered:
            own.append(notes.own_words(str(answered.get("answered") or day), answered["answer"],
                                       answered.get("item", "")))
            why += "\n\n**Asked:** {}\n**You answered:** {}".format(
                *(" ".join(files.harmless(answered.get(k)).split()) for k in ("question", "answer")))
            why = why.strip()
        wanted = "\n".join(words for _, words in notes.read_own({"own": own}))

        def source(item):
            if item.get("link") in links:
                return item["link"]
            return links[0] if links and (len(links) == 1 or len(items) == 1) else ""

        if not links:
            links = URL.findall(typed)[:1]
        paths, (full, read_out) = [], self.full_text(parts, found, result)
        for i in items:
            path = notes.save_item(
                self.vault, i, source=source(i), why=why,
                attachments=attachments, links=links, saved=day, own=own, items=ids,
                forwarded="own" in meta and not any(m.get("own") for m, _, _ in parts),
                issues=found.issues + [f"{x}: {reason}, it will be tried again" for x in later], full=full)
            if full and not paths:  # once is enough, or every note of a menu would be found by any of its words
                full = f"All the words of it are in [[{path.stem}]]."
            paths.append(path)
        if any(m.get("keep") for m, _, _ in parts):
            for path in paths:
                notes.keep(path)
        if not settled and not URL.sub("", wanted).strip():
            self.wonder(paths[0], result.get("why"), ids)
        self.made([m for m, _, _ in parts], paths, said, read_out)
        if answered:
            memory.learned(self.server, answered.get("item"), result.get("remember"))
        if result.get("work") is True and wanted:  # the person's words as they are, never the AI's version
            extra.add(self, paths[0], wanted, day, ids)
        if later:
            # One slow site must not hold back the other links, so only it goes on waiting.
            rest = {**meta, "links": later, "url": later[0], "attachment": "", "album": ""}
            for key in ("own", "joined", "question", "answer", "answered", "keep"):
                rest.pop(key, None)
            self.put_off(raw, rest, f"From your message of {day}: " + " ".join(later))
        for _, _, path in parts:
            if path not in paths and not (later and path == raw):
                path.unlink(missing_ok=True)
        note = f"After three days of trying: {'; '.join(found.issues)}." if last and found.issues else ""
        self.show(paths)
        if note:
            self.reply(f"Not everything in {paths[0].stem} could be read. {note}")
        return True

    def wonder(self, path, why, ids):
        """The card of this note asks what the person wants it for. The note is filed either way, and a few a day are enough."""
        why, today = " ".join(why.split())[:200] if isinstance(why, str) else "", str(date.today())
        meta, asked = notes.read(path)[0], self.state.get("wondered", {})
        # It comes from an AI that read pages of others, so it may lead nowhere.
        if not why or re.search(r"https?:|www\.|\w\.[a-z]{2,}\b|@\w", why, re.I) or notes.items_of(meta) != ids or meta.get("private") or asked.get(today, 0) >= WONDER:
            return
        notes.write(path, notes.with_property(path.read_text(encoding="utf-8"), "asked_why", why))
        self.state["wondered"] = {today: asked.get(today, 0) + 1}
        self.remember()

    @staticmethod
    def ask(parts, result, items):
        """Keep it waiting with a question, if the AI has one. phone.questions() sends it."""
        question, guess = (" ".join(result[k].split()) if isinstance(result.get(k), str) else ""
                           for k in ("question", "guess"))
        if not question or not all(m.get("item") for m, _, _ in parts):
            return False
        guess = guess or next((str(i["title"]) for i in items if i.get("title")), "") or "a plain note"
        for meta, body, path in parts:
            meta = {k: v for k, v in meta.items() if k != "asked"}
            notes.write(path, notes.render(
                {**meta, "status": "asking", "question": question[:500], "guess": guess[:200]}, body))
        return True

    @staticmethod
    def full_text(parts, found, result):
        """(the full text of the photos and recordings, the numbers of the items whose text it holds)."""
        def kind(meta):
            return meta.get("mime", "").split("/")[0] if meta.get("attachment") else ""

        photos, sections, complete = any(kind(m) == "image" for m, _, _ in parts), [], set()
        seen = files.harmless(result["text"]) if isinstance(result.get("text"), str) and found.files else ""
        text = "\n\n".join(filter(None, [*map(files.harmless, found.photo), seen]))
        photos = photos or bool(found.photo)
        spoken = files.harmless("\n\n".join(found.said))
        if text:
            sections.append(f"## Text in the {'photo' if photos else 'pictures'}\n\n{text[:MAX_TEXT]}")
        if spoken:
            sections.append(f"## What was said\n\n{spoken[:MAX_TEXT]}")
        for meta, _, _ in parts:
            if (kind(meta) == "image" and seen and not found.cut and len(text) <= MAX_TEXT
                    or kind(meta) == "audio" and meta.get("item") in found.spoken and len(spoken) <= MAX_TEXT):
                complete.add(meta.get("item"))
        return "\n\n".join(sections), complete

    def show(self, paths):
        """These notes get a card at the end of the run, when their lists are known."""
        for path in paths:
            self.state.setdefault("cards", {}).setdefault(path.relative_to(self.vault).as_posix(), [])
        self.remember()

    def correct_edit(self, raw, meta, typed):
        """The message made notes before, and only its words were edited or more was said about it. So the
        words correct those notes.

        Returns False if it has to be read like a new one: it has a new file, a link that was not
        read, or something that none of its notes is about.
        """
        entry = self.state.get("made", {}).get(str(meta.get("item")), {})
        paths = [p for p in (self.vault / name for name in entry.get("paths", []))
                 if p.exists() and not notes.read(p)[0].get("private")]
        joined, before = meta.get("joined") or [], entry.get("joined", [])
        if (not paths or not typed or not meta.get("own") or meta.get("new_file") or meta.get("answer")
                or entry.get("updated_at") == meta.get("updated_at") or entry.get("joined_to")
                or set(before) - set(joined)):  # something that was said about it was taken back
            return False
        # Where this message only added a part to an older note, that part must hold what belongs to it.
        if set(joined) - set(before) and any(
                str(meta["item"]) in map(str, notes.read(p)[0].get("later_items") or []) for p in paths):
            return False
        text = "\n".join(p.read_text(encoding="utf-8") for p in paths)
        if "it will be tried again" in text or any(link not in text for link in links_of(meta)):
            return False
        edited, changed = str(meta.get("updated_at") or date.today())[:10], []
        for entry in meta["own"]:
            match = re.match(r"(\S+) #(\d+): (.*)", entry, re.S)
            if not match:  # from an older version
                return False
            day, item, words = match.groups()
            mine = int(item) == meta["item"]
            day, about = edited if mine else day, False
            words = typed if mine and not joined else words
            for path in paths:
                own = notes.read(path)[0].get("own") or []
                if any(re.match(rf"\S+ #{item}: ", x) and x.split(": ", 1)[1] == " ".join(words.split())[:4000]
                       for x in own):
                    about = True  # Telegram also reports an edit when only the preview changed
                    continue
                told = phone.correct(self.ai, path, words, day, int(item), follows=not mine and int(item) not in before)
                about = about or bool(told)
                if told == "work":
                    extra.add(self, path, words, day, [int(item)])
                    notes.join(path, [int(item)], [notes.own_words(day, words, item)])
                    break  # once, also if the message made more notes
                if told:
                    changed.append(path)
            if not about and mine:
                return False
            if not about:  # nothing to correct, but it was said about this, so the note holds it
                notes.correct(paths[0], words, day, item=int(item))
                changed.append(paths[0])
        for path in paths:
            if joined:
                notes.join(path, [meta["item"], *joined])
            if meta.get("keep"):
                notes.keep(path)
        changed = list(dict.fromkeys(changed))
        self.made([meta], paths, [typed])
        self.show(changed)
        raw.unlink()
        return True

    @staticmethod
    def put_off(raw, meta, body):
        sources.put_off(meta)
        notes.write(raw, notes.render(meta, body))

    def made(self, metas, paths, said=(), full=None):
        """Remember which notes came from which message, in case it is made private later.

        full: the items whose files were read, and whose whole text is in the notes now.
        """
        names = [p.relative_to(self.vault).as_posix() for p in paths]
        for n, meta in enumerate(metas):
            if not meta.get("item"):
                continue
            entry = self.state.setdefault("made", {}).setdefault(str(meta["item"]), {"paths": []})
            entry["paths"] = list(dict.fromkeys([*entry["paths"], *names]))
            entry["day"] = str(meta.get("saved") or "")
            entry["updated_at"] = meta.get("updated_at", "")
            mime = meta.get("mime", "").split("/")[0] if meta.get("attachment") else ""
            if mime not in ("image", "audio") or meta["item"] in (full or ()):
                entry["full"] = True
            elif full is not None:
                entry.pop("full", None)
            if mime and full is not None:  # what was known of the file before is not needed any more
                entry.pop("saved", None)
                entry.pop("shows", None)
            if meta.get("answer"):  # for the case that the item has to be read anew
                entry["asked"] = {k: meta[k] for k in ("question", "answer", "answered", "no_question") if meta.get(k)}
            if meta.get("kind") and meta["kind"] not in FILE:
                entry["file"] = ""
            elif mime and meta.get("kind"):
                entry["file"] = FILE[meta["kind"]]
                entry.pop("gone", None)
            self.family(entry, meta, names)
            if meta.get("album"):  # the only case where another message can make this one private
                entry.update(album=meta["album"], attachment=meta.get("attachment", ""),
                             words=said[n] if said else "")
            undone = self.state.setdefault("undone", [])
            if meta["item"] not in undone:
                undone.append(meta["item"])
        self.remember()

    def family(self, entry, meta, names):
        """What was said about this message in others is found under their own numbers too."""
        made = self.state["made"]
        apart = made.get(str(entry.pop("joined_to", "")), {}).get("joined", [])
        if meta["item"] in apart:  # it was joined to another, and is a note of its own now
            apart.remove(meta["item"])
        if meta.get("joined"):
            entry["joined"] = list(meta["joined"])
        for item in entry.get("joined", []):
            one = made.setdefault(str(item), {"paths": []})
            one["paths"] = list(dict.fromkeys([*one["paths"], *names]))
            one.update(day=str(meta.get("saved") or ""), updated_at="", joined_to=meta["item"], full=True)

    def waiting(self):
        """Unread notes whose turn it is."""
        return [n for n in notes.load(self.vault) if n.get("status") == "unread" and sources.due(n)]

    def read_waiting(self):
        """Read everything unread. Returns (read, waiting)."""
        waiting = [n["path"] for n in self.waiting()]
        read = 0
        for path in waiting:
            if not path.exists():  # read as part of an album
                read += 1
                continue
            if notes.read(path)[0].get("status") != "unread":  # its album waits for an answer, or became private
                continue
            try:
                read += self.file(path)
            except Exception as exc:
                log.warning("reading failed: %s", type(exc).__name__)
                if isinstance(exc, sources.Gone):
                    self.failed += 1
                    self.give_up(path, *notes.read(path), str(exc))
                    continue
                speech = isinstance(exc, sources.NoSpeech)
                self.no_speech = self.no_speech or speech
                if not speech and not self.ai.works():
                    log.warning("the AI is not answering, so the rest waits for the next run")
                    self.ai_down = True
                    break
                self.failed += 1
                self.try_later(path, speech)
        return read, len(waiting)

    def try_later(self, path, speech):
        """Give up after three tries, or after three days if it is the speech program that fails."""
        meta, body = notes.read(path)
        meta["attempts"] = int(meta.get("attempts") or 0) + (not speech)
        if meta["attempts"] >= 3 or (speech and sources.expired(meta)):
            why = "could not be " + ("turned into text for three days" if speech else "read after three tries")
            return self.give_up(path, meta, body, why)
        sources.put_off(meta)
        notes.write(path, notes.render(meta, body))

    def give_up(self, path, meta, body, why):
        meta["status"], meta["issue"] = "failed", why
        for mark in sources.MARKS:
            meta.pop(mark, None)  # you may set it back to unread
        self.reply(f"Not read: {meta.get('title')} ({why}). It stays in Inbox, so nothing is lost.")
        self.made([meta], [])
        notes.write(path, notes.render(meta, body))

    def watch(self):
        """Read the screens of every reel note that has not had it done. Returns (read, failed)."""
        done, marks = self.state.setdefault("watched", []), self.state.setdefault("watch_later", {})
        waiting = []
        for path in sorted(self.vault.glob("reels/*.md")):
            if path.name in done or not sources.due(marks.get(path.name, {})):
                continue
            meta, body = notes.parse(path.read_text(encoding="utf-8", errors="replace"))
            if meta.get("url") and not meta.get("private"):
                waiting.append((path, meta, body))

        def look(item):
            path, meta, body = item
            if self.ai_down:
                return path, None, False
            try:
                with tempfile.TemporaryDirectory() as folder:
                    sheets, _ = video.sheets(self.tools.download(meta["url"], folder))
                reading = self.ai.watch(sheets, f"{meta.get('title', '')}\n{body}")
                if not reading.get("shown") and not reading.get("summary"):
                    raise ValueError("nothing recognised")
                return path, reading, False
            except Exception as exc:  # left for a later run
                log.warning("%s was not watched: %s", path.stem, type(exc).__name__)
                return path, None, isinstance(exc, video.NoVideo)

        read = 0
        with ThreadPoolExecutor(2) as pool:  # two at a time; notes are written one by one
            for path, reading, hopeless in pool.map(look, waiting):
                if reading is None:
                    if self.ai.status in ("logged_out", "limit", "error") and not self.ai.works():
                        self.ai_down = True
                    if self.ai_down:
                        continue
                    mark = marks.setdefault(path.name, {})
                    if hopeless or sources.expired(mark):
                        done.append(path.name)
                        marks.pop(path.name)
                    else:
                        sources.put_off(mark)
                    self.remember()
                    continue
                notes.add_video_reading(path, reading)
                done.append(path.name)
                marks.pop(path.name, None)
                # Its places and companies are worth looking for again.
                self.state["enriched"] = [n for n in self.state["enriched"] if n != path.name]
                self.remember()
                read += 1
        return read, len(waiting) - read

    def enrich(self):
        """Turn places and companies inside Reel Mind's notes into their own notes."""
        done = set(self.state["enriched"])
        tries = self.state.setdefault("enrich_tries", {})
        new = [p for p in sorted(self.vault.glob("reels/*.md")) if p.name not in done]
        made = 0
        for path in new:
            meta, body = notes.parse(path.read_text(encoding="utf-8", errors="replace"))
            if not meta.get("private"):
                text = f"{meta.get('title', '')}\n{body}"
                cut = ["the note it came from is too long, so only the start was read"]
                try:
                    rules = memory.rules(self.state)
                    result = self.ai.read("", text, **({"rules": rules} if rules else {}))
                except Exception as exc:
                    log.warning("%s was not searched for places: %s", path.stem, type(exc).__name__)
                    if not self.ai.works():
                        self.ai_down = True
                        break
                    tries[path.name] = tries.get(path.name, 0) + 1
                    if tries[path.name] >= 3:
                        self.state["enriched"].append(path.name)
                        tries.pop(path.name)
                    self.remember()
                    continue
                day = re.match(r"\d{4}-\d\d-\d\d", str(meta.get("saved") or meta.get("saved_at") or ""))
                for item in result.get("items", []):
                    if isinstance(item, dict) and item.get("type") in ("place", "company"):
                        notes.save_item(self.vault, item, saved=day[0] if day else "",
                                        issues=cut if len(text) > ai.MATERIAL else (),
                                        source=meta.get("url") or f"[[{path.stem}]]")
                        made += 1
            self.state["enriched"].append(path.name)
            self.remember()
        return made
