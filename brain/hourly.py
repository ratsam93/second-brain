"""One run of the PC's job: every step on its own, so that a failing one does not stop the rest."""

import logging
import os
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import backup, connect, extra, files, memory, notes, obsidian, phone, segments, tools
from .ai import DOWN
from .collect import collect

log = logging.getLogger("brain")


@contextmanager
def only_one(vault):
    """Yields whether no other run is working. Windows itself lets go of the lock after a crash."""
    path = Path(vault, ".brain", "run.lock")
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as file:
        try:
            if os.name == "nt":
                import msvcrt
                file.seek(0)
                msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            yield False
            return
        yield True  # closing the file lets go of the lock


def stuck(vault):
    """Titles of notes that have been waiting here for over a day, without a planned next try."""
    limit = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
    return [str(n["title"]) for n in notes.load(vault) if n.get("status") == "unread"
            and not n.get("next_try") and limit > str(n.get("collected") or "9")][:5]


def run(brain, server, cfg, reading=True):
    """Returns what happened in one line, or "" if there was nothing to do."""
    state, errors, ai = brain.state, [], brain.ai
    brain.tools.failing = state.setdefault("downloads_failing", [])

    def step(name, work, otherwise=None):
        try:
            return work()
        except Exception as exc:  # never log the message: it can hold private words
            safe = isinstance(exc, backup.BackupError)
            log.warning("%s failed: %s", name, exc if safe else type(exc).__name__)
            errors.append(name)
            return otherwise

    collected = missed = read = waiting = watched = unwatched = made = 0
    if reading:
        step("tools", lambda: tools.update(state, brain.remember))
        collected, missed = step(
            "collect", lambda: collect(server, brain.vault, state, brain.remember), (0, 0))
    # After trouble with Claude, one short question comes before any slow downloading.
    if state.get("claude") in DOWN and not ai.works():
        brain.ai_down = True
    asked = step("commands", lambda: phone.commands(server, brain), 0)
    step("memory", lambda: memory.sync(server, brain.vault, state, brain.remember))
    if reading and not brain.ai_down:
        read, waiting = step("read", brain.read_waiting, (0, 0))
        if brain.no_speech:
            errors.append("speech")
    if reading and not brain.ai_down:
        watched, unwatched = step("watch", brain.watch, (0, 0))
    if reading and not brain.ai_down:
        made = step("enrich", lambda: brain.enrich(), 0)
    step("private recordings", lambda: phone.say_private(server, brain))
    step("questions", lambda: phone.questions(server, brain))
    step("replies", server.send_replies)
    step("unread", lambda: phone.unread(server, brain))
    step("deleted notes", lambda: connect.deleted(brain.vault, state, brain.remember))
    step("private notes", lambda: obsidian.hide(brain.vault, state, brain.remember))
    step("forget", lambda: connect.forget(server, state, brain.remember))
    step("deleted files", lambda: connect.tell_paths(server, brain.vault, state, brain.remember))
    linked = unlinked = placed = 0
    if not brain.ai_down:
        linked, unlinked = step("connect", lambda: connect.connect(
            server, brain.vault, ai, state, brain.remember), (0, 0))
    step("starter pages", lambda: obsidian.first_time(brain.vault, state))
    if not brain.ai_down:
        placed = step("segments", lambda: segments.sort(brain.vault, ai, state, brain.remember), 0)
    step("cards", lambda: phone.cards(server, brain))
    worked = step("extra work", lambda: extra.run(server, brain), 0)
    step("done", lambda: connect.settle(server, brain.vault, state, brain.remember))
    cleaned = step("clean files", lambda: files.clean(server, brain), 0)
    step("obsidian", lambda: obsidian.update(server, brain.vault, state, brain.remember))
    backed_up = step("backup", lambda: backup.daily(server, brain.vault, cfg, state, brain.remember))
    if server.replies and "replies" not in errors:
        step("replies", server.send_replies)

    state["claude"] = ai.status
    brain.remember()
    kept = state.get("backup", {})
    step("report", lambda: server.json("report", {
        "read": read, "failed": brain.failed + missed, "collected": collected, "connected": linked,
        "claude": ai.status, "claude_calls": len(ai.times), "claude_seconds": round(sum(ai.times)),
        "backup_at": kept.get("at", ""), "backup_error": kept.get("error", ""),
        "downloads_failed_in_a_row": len(brain.tools.failing), "stuck": stuck(brain.vault),
        "errors": list(errors)}))

    trouble = ai.status not in ("ok", "unused")
    if not any((asked, collected, missed, waiting, watched, unwatched, made, linked, unlinked, placed, worked, cleaned,
                backed_up, errors, trouble)):
        return ""
    line = (f"{datetime.now():%Y-%m-%d %H:%M:%S} Collected {collected} items. "
            f"Read {read} of {waiting} waiting. Watched {watched} reels, {unwatched} failed. "
            f"Made {made} place or company notes. Connected {linked} notes, {unlinked} failed.")
    if asked:
        line += f" Did {asked} things asked for on the phone."
    if placed:
        line += f" Sorted {placed} notes into segments."
    if worked:
        line += f" Did extra work {worked} times."
    if cleaned:
        line += f" Deleted {cleaned} old photos or recordings, their notes stay."
    if backed_up:
        line += " Backup made" + (
            ", but only on this PC." if not (cfg.get("BACKUP_KEY") and cfg.get("BACKUP_SSH")) else " and sent.")
    if trouble:
        line += {"logged_out": " Claude is logged out: run `claude` once and sign in.",
                 "no_plan": " Claude does not accept the plan of the account on this PC: it has ended, a payment is due, "
                            "or it is the wrong account.",
                 "limit": " Claude's limit is used up for now."}.get(ai.status, " Claude did not answer.")
    return line + (f" Failed steps: {', '.join(errors)}." if errors else "")
