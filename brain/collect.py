"""Brings what the always-on server has saved into the vault on this PC."""

import json
import logging
import mimetypes
import re
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from . import extra, files, notes, sources
from .bot import URL, make_private, saved_words

log = logging.getLogger("brain")


class Server:
    """The always-on server. Also stands in for Telegram: replies become one message.

    outbox: a file that keeps the replies until they are sent, so a crash does not lose them.
    """

    def __init__(self, url, key, outbox=None):
        parts = urllib.parse.urlsplit(url)
        if parts.scheme != "https" and parts.hostname not in ("127.0.0.1", "localhost"):
            raise SystemExit("SERVER_URL must start with https://")
        self.url, self.key, self.outbox = url.rstrip("/"), key, outbox and Path(outbox)
        self.replies = []
        self.lists = {}  # note path -> the lists it was linked to in this run, for its card
        if self.outbox and self.outbox.exists():
            self.replies = json.loads(self.outbox.read_text(encoding="utf-8"))

    def request(self, path, body=None):
        request = urllib.request.Request(
            f"{self.url}/pc/{path}", None if body is None else json.dumps(body).encode(),
            {"Authorization": f"Bearer {self.key}", "Content-Type": "application/json",
             "User-Agent": "second-brain-pc"})
        with urllib.request.urlopen(request, timeout=120) as response:
            return response.read()

    def json(self, path, body=None):
        reply = json.loads(self.request(path, body))
        if path == "graph" and body:
            for link in body.get("links") or []:
                if str(link.get("rel")).strip().lower() == "in list" and link.get("note"):
                    self.lists.setdefault(link["note"], []).append(str(link.get("to")))
        return reply

    def guest(self):
        """Whether this key is that of a person whom the owner of the server invited."""
        try:  # only the owner may restore, and restoring nothing changes nothing
            self.json("restore", {"table": "", "rows": []})
            return False
        except urllib.error.HTTPError as exc:
            if exc.code not in (403, 404) or b"no such table" in exc.read():
                return False
        try:
            self.json("graph?for=[]")
            return True
        except urllib.error.HTTPError as exc:  # only a guest has a limit. Else a wrong key, which says nothing
            return exc.code == 429

    def call(self, method, **params):
        if method == "sendMessage" and params["text"] not in self.replies:
            self.replies.append(params["text"])
            self._keep()

    def _keep(self):
        if self.outbox:
            notes.write(self.outbox, json.dumps(self.replies, ensure_ascii=False))

    def send_replies(self):
        while self.replies:
            count, size = 0, 0  # Telegram takes 4096 characters in one message
            while count < len(self.replies) and (not count or size + len(self.replies[count]) < 3900):
                size += len(self.replies[count]) + 1
                count += 1
            self.json("message", {"text": "\n".join(self.replies[:count])})
            self.replies = self.replies[count:]
            self._keep()


def _suffix(item):
    suffix = Path(item["file_name"]).suffix
    if re.fullmatch(r"\.[A-Za-z0-9]{1,8}", suffix):
        return suffix.lower()
    return mimetypes.guess_extension(item["mime"]) or ".bin"


def _status(item):
    if item["private"]:
        return "private"
    readable = (item["kind"] != "file" or item["mime"] == "application/pdf"
                or sources.is_document(item["file_name"], item["mime"]))
    return "unread" if readable and item["kind"] != "other" and not item["issue"] else "kept"


def _issue(item):
    kept = _status(item) == "kept" and not item["issue"]
    return "this kind of file cannot be read yet" if kept else item["issue"]


def _joined(item):
    """What the person sent about this item in messages of their own: [{"id", "text", "day"}]."""
    return [one for one in item.get("joined") or [] if one.get("id")]


def _own(item, day):
    """The words that are the person's own, so only these may change a list."""
    own = [notes.own_words(day, item["typed"], item["id"])] if item.get("own_text") else []
    return own + [notes.own_words(str(one.get("day") or day)[:10], one["text"], one["id"])
                  for one in _joined(item) if one.get("text")]


def _own_of(vault, entry, i):
    """The person's words from this message and those about it, as its notes have them in "own"."""
    ids = "|".join(map(str, [i, *entry.get("joined", [])]))
    found = [x for path in (Path(vault, name) for name in entry["paths"]) if path.exists()
             for x in notes.strings(notes.read(path)[0].get("own")) if re.match(rf"\S+ #({ids}): ", x)]
    return list(dict.fromkeys(found))


def _again(vault, i, entry, own):
    """Put a part of an album back into Inbox, because the note with it is gone and the server does not send it."""
    if any(Path(vault, "Inbox").glob(f"*-server-{i}.md")):
        return
    attachment, words = entry.get("attachment", ""), entry.get("words", "")
    name, suffix = Path(attachment).stem or f"{entry['day']}-server-{i}", Path(attachment).suffix
    mime = files.PICTURES.get(suffix) or ("audio/ogg" if suffix in files.AUDIO else mimetypes.guess_type(attachment)[0] or "")
    # An older version did not say what it was.
    file = entry.get("file", "photo" if suffix in files.PICTURES else "audio" if suffix in files.AUDIO else "")
    there = bool(attachment) and Path(vault, attachment).is_file()
    meta = {"type": "note", "title": words[:60] or "Part of an album", "status": "unread", "private": False,
            "kind": {"photo": "photo", "audio": "voice"}.get(file, "file"), "attachment": attachment if there else "",
            "mime": mime, "album": entry["album"], "saved": entry["day"], "item": int(i),
            "issue": "" if there or not attachment or entry.get("gone") else "a file of this album is not on your PC any more",
            "updated_at": entry["updated_at"], "links": URL.findall(words), "own": own,
            "theirs": bool(words) and not any(re.match(rf"\S+ #{i}: ", x) for x in own),
            "collected": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    if entry.get("joined"):
        meta["joined"] = list(entry["joined"])
    notes.write(Path(vault, "Inbox", name + ".md"),
                notes.render(meta, words + (f"\n\n![[{attachment}]]" if there else "")))


def hide(vault, state, item):
    """An item is private. Take back what was already made from it and from the rest of its album."""
    made, gone = state.setdefault("made", {}), {str(item["id"])}
    if item["album"]:
        gone |= {i for i, entry in made.items() if entry.get("album") == item["album"]}
    gone |= {i for i, entry in made.items() if str(entry.get("joined_to")) in gone}
    for path in Path(vault, "Inbox").glob("*.md"):
        meta, _ = notes.read(path)
        if (item["album"] and meta.get("album") == item["album"]) or (
                meta.get("status") in ("unread", "asking", "kept", "failed") and str(meta.get("item")) in gone):
            make_private(path)
            gone.add(str(meta.get("item") or item["id"]))
        elif gone & {str(i) for i in meta.get("joined") or []}:
            make_private(path)  # it still holds these words. The server sends it again without them
    paths = [path for i in gone for path in made.get(i, {}).get("paths", [])]
    edited = item["updated_at"] != item["created_at"]
    # What it was said about is not private. The server sends that again, and it is read anew without this.
    about = {i: entry for i, entry in made.items() if i not in gone and gone & {str(j) for j in entry.get("joined", [])}}
    # If it was said about one part of an album, the other parts can lose their note too.
    albums = {entry.get("album") for entry in about.values()} - {"", None}
    rest = {i: entry for i, entry in made.items()
            if entry.get("album") in albums and i not in gone and i not in about}
    for i, entry in (about | rest).items():
        entry["saved"] = saved_words(vault, entry, i)
    own = {i: _own_of(vault, entry, i) for i, entry in rest.items()}
    changed = notes.forget(vault, gone) if paths or edited else []
    extra.withdraw(state, gone, [*paths, *changed])
    for entry in about.values():
        entry["paths"] = [path for path in entry["paths"] if path not in changed]
        entry["joined"] = [i for i in entry["joined"] if str(i) not in gone]
        entry.pop("words", None)  # they can hold what is private now
    for i, entry in rest.items():
        entry["paths"] = [name for name in entry["paths"] if Path(vault, name).exists()
                          and (name not in changed or int(i) in notes.items_of(notes.read(Path(vault, name))[0]))]
        if not entry["paths"]:
            _again(vault, i, entry, own[i])
    # The picture of another part of the album is kept, with a private note of its own.
    for i in gone - {str(item["id"])}:
        entry = made.get(i, {})
        if entry.get("attachment") and entry["paths"]:
            meta = {"type": "note", "title": "Private picture", "status": "private", "private": True,
                    "attachment": entry["attachment"], "album": item["album"], "item": int(i),
                    "saved": entry.get("day", "")}
            notes.write(Path(vault, "Inbox", Path(entry["attachment"]).stem + ".md"),
                        notes.render(meta, f"{entry.get('words', '')}\n\n![[{entry['attachment']}]]"))
    for i in gone:
        made.pop(i, None)
        state.get("put_back", {}).pop(i, None)
    pending = state.setdefault("forget", [])
    for path in dict.fromkeys([*paths, *changed]):
        state.setdefault("connected", {}).pop(path, None)
        if path not in pending:
            pending.append(path)
    return changed


def _inbox(vault, item):
    return Path(vault, "Inbox", f"{item['created_at'][:10]}-server-{int(item['id'])}.md")


def _known(vault, state, item):
    """This very version was stored before, and only the server's reply got lost."""
    entry, path = state.get("made", {}).get(str(item["id"]), {}), _inbox(vault, item)
    return entry.get("updated_at") == item["updated_at"] or (
        path.exists() and notes.read(path)[0].get("updated_at") == item["updated_at"])


# What a waiting note knows and the server does not send again.
ANSWER = ("question", "answer", "answered", "no_question")
OURS = (*ANSWER, "keep", "new_file")


def store(server, vault, item, state=None):
    """Write one item. The name comes from its number, so doing it twice changes nothing."""
    state = {} if state is None else state
    path = _inbox(vault, item)
    name = path.stem
    attachment, new_file = "", False
    before = notes.read(path)[0] if path.exists() else state.get("put_back", {}).get(str(item["id"]), {})
    if item["has_file"] and not item["issue"] and not item.get("file_gone"):
        attachment = f"attachments/{name}{_suffix(item)}"
        target = Path(vault, attachment)
        target.parent.mkdir(parents=True, exist_ok=True)
        part = target.with_name(".tmp_" + target.name)
        part.write_bytes(server.request(f"files/{int(item['id'])}"))
        # Also if it was new the last time, and nobody has read it yet.
        new_file = bool(before.get("new_file")) or (target.exists() and target.read_bytes() != part.read_bytes())
        part.replace(target)
    typed = "\n".join(filter(None, [item["typed"], *(str(one.get("text") or "") for one in _joined(item))]))
    day = item.get("sent") or item["created_at"][:10]
    meta = {"type": "note", "title": typed[:60] or item["file_name"] or f"Unread {item['kind']}",
            "status": _status(item), "private": bool(item["private"]), "kind": item["kind"],
            "attachment": attachment, "mime": item["mime"], "url": item["url"],
            "album": item["album"], "issue": _issue(item), "saved": day,
            "item": item["id"], "updated_at": item["updated_at"],
            "links": item.get("links") or [], "own": _own(item, day),
            "theirs": bool(item["typed"] and not item.get("own_text")),  # forwarded, or the name of a place
            # Telegram's own recordings have no file name; a sent music or voice file does.
            "own_voice": bool(item.get("own") and item["kind"] == "voice"
                              and item["mime"] == "audio/ogg" and not item["file_name"]),
            "as_note": bool(item.get("as_note")),  # the person chose "Save as a note instead"
            "new_file": new_file,  # the message was edited and holds another file now
            "collected": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    if _joined(item):
        meta["joined"] = [one["id"] for one in _joined(item)]
    if item.get("keep") or before.get("keep"):
        meta["keep"] = True  # its file is never deleted by itself
    if not item["private"]:  # what was answered before an edit still counts
        kept = ANSWER if before.get("answer") else ("no_question",)
        meta |= {key: before[key] for key in kept if before.get(key)}
    notes.write(path, notes.render(meta, typed + (f"\n\n![[{attachment}]]" if attachment else "")))
    state.get("put_back", {}).pop(str(item["id"]), None)


def collect(server, vault, state=None, remember=lambda: None):
    """Returns (collected, failed). An item leaves the server's list only once it is on disk."""
    done = failed = after = 0
    edited, restarts = False, 3
    state = {} if state is None else state
    undone = state.setdefault("undone", [])  # finished here, but not yet reported to the server
    since = state.setdefault("made_since", datetime.now(timezone.utc).isoformat())
    while items := server.json(f"items?joined=1&after={after}")["items"]:
        for item in items:
            after = item["id"]
            try:
                if item["kind"] == "question":  # answered by the server; kept to test it with
                    asked = Path(vault, ".brain", "questions.txt")
                    asked.parent.mkdir(parents=True, exist_ok=True)
                    with asked.open("a", encoding="utf-8") as file:
                        file.write(item["typed"].lstrip("? ") + "\n")
                elif not _known(vault, state, item):
                    known = str(item["id"]) in state.get("made", {}) or any(
                        Path(vault, "Inbox").glob(f"*-server-{int(item['id'])}.md"))
                    if item["private"]:  # first, because fetching its file can fail
                        hide(vault, state, item)
                        remember()
                    store(server, vault, item, state)
                    if _issue(item) != item["issue"]:  # the server could not know this
                        server.call("sendMessage", text=(
                            f"Saved, but not read: {item['file_name'] or item['typed'][:60] or 'a file'}. "
                            "I cannot read this kind of file yet. PDF, Word (docx), text and CSV files work."))
                    if item["private"]:
                        if not known and item["created_at"] < since and item["updated_at"] != item["created_at"]:
                            server.call("sendMessage", text=(
                                f"You made something from {item.get('sent') or item['created_at'][:10]} "
                                "private. If it was read before, a note about it may still be in your "
                                "vault, from before I kept track of that. Please look and delete it. "
                                "The server then forgets it too."))
                            state["expect_deleted"] = True
                            remember()
                # The second time, a note may be there already. The server does not know that yet.
                if (item["kind"] == "question" or _status(item) != "unread"
                        or str(item["id"]) in state.get("made", {})):
                    if item["id"] not in undone:
                        undone.append(item["id"])
                    remember()
                taken = server.json("collected", {"id": item["id"], "updated_at": item["updated_at"]})
                if not taken["collected"] and item["kind"] != "question":
                    path = _inbox(vault, item)
                    ours = {k: v for k, v in notes.read(path)[0].items() if k in OURS and v} if path.exists() else {}
                    if ours and not item["private"]:
                        state.setdefault("put_back", {})[str(item["id"])] = ours
                        remember()
                    path.unlink(missing_ok=True)
                    edited = True
                    continue
                done += 1
            except Exception as exc:  # stays on the server for the next run
                log.warning("item %s was not collected: %s", item["id"], type(exc).__name__)
                failed += 1
        # An item was edited a moment ago, perhaps to private, and then its whole album is. So the list
        # is asked for again before anything is read.
        if edited and restarts:
            after, edited, restarts = 0, False, restarts - 1
    return done, failed
