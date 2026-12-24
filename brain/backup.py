"""Backups: a copy of the server's tables, an encrypted archive of the whole vault that leaves
this PC, and the way back from both.

Archive file: one line `SECONDBRAIN1 <HMAC> <SHA-256>`, then what openssl made of a .tar.gz.
Both cover everything after that line. The HMAC needs BACKUP_KEY and proves that nobody changed
the file. The SHA-256 needs no key, so the other end can refuse an upload that was cut short.
"""

import hashlib
import hmac
import io
import json
import logging
import os
import re
import shutil
import subprocess
import tarfile
import time
import urllib.error
from datetime import date, datetime, timezone
from pathlib import Path
from urllib.parse import quote

from . import HIDDEN, files, notes

log = logging.getLogger("brain")
FORMAT = 2  # copies without this number come from before items could be "done"
TABLES = ("items", "notes", "topics", "names", "mentions", "edges", "issues", "claims", "memory", "reminders")
NEW = {"claims", "memory", "reminders"}  # not on every server or in every copy yet
MAGIC = b"SECONDBRAIN1"
HEADER = len(MAGIC) + 1 + 64 + 1 + 64 + 1
ROUNDS = 600_000
KEEP_SERVER, KEEP_ARCHIVES = 14, 3
RETRY = 3600  # seconds before a failed backup is tried again
SSH = ["ssh"]


class BackupError(Exception):
    """Its text is safe to show: it never holds private words."""


def table_rows(server, table):
    """All rows of one table on the server, page by page."""
    rows, after = [], ""
    while after is not None:
        page = server.json(f"backup?table={table}&offset={len(rows)}&after={quote(after)}")
        rows += page["rows"]
        # The server of the version before this one has no "next" and goes by the offset, up to an empty page.
        after = page.get("next") if "next" in page or not page["rows"] else ""
    return rows


def _emptied(server, notes_there, state):
    """Whether the server lost notes of a guest, who left and was invited again. Then they are linked again.

    Not for the owner, who fills an empty server from a backup.
    """
    connected, there = state.get("connected", {}), {n.get("path") for n in notes_there}
    lost = [path for path in connected if path not in there]
    if not lost or not server.guest():
        return False
    for path in lost:
        connected.pop(path)
    return True


def server_copy(server, vault, state=None):
    """One file a day with everything on the server."""
    folder = Path(vault, ".brain", "backups")
    target = folder / f"server-{date.today()}.json"
    data = {"format": FORMAT}
    for table in TABLES:
        try:
            data[table] = table_rows(server, table)
        except urllib.error.HTTPError as exc:
            if table not in NEW or exc.code != 404:
                raise
            data[table] = []  # a server of an earlier version, whose backup comes before its update
    text = json.dumps(data, ensure_ascii=False)
    older = sorted(folder.glob("server-*.json"))
    if not _emptied(server, data["notes"], state or {}) and older:
        before = json.loads(older[-1].read_text(encoding="utf-8"))
        # Old reminders are deleted by age, so fewer of them is nothing strange.
        for table in (t for t in TABLES if t != "reminders"):
            was, now = len(before.get(table, [])), len(data[table])
            if now < was / 2 and was - now > 20:
                # Kept under another name, so it neither replaces nor pushes out a good copy.
                notes.write(folder / f"suspicious-{date.today()}.json", text)
                raise BackupError(f"the server's table '{table}' went from {was} to {now} rows, "
                                  "so the older backups were left as they are")
    notes.write(target, text)
    for old in sorted(folder.glob("server-*.json"))[:-KEEP_SERVER]:
        old.unlink()
    return target


def _openssl():
    found = shutil.which("openssl")
    for place in ([found] if found else []) + [r"C:\Program Files\Git\mingw64\bin\openssl.exe"]:
        if Path(place).exists():
            return place
    raise BackupError("openssl was not found. Install Git for Windows, which contains it")


def _cipher(key, *more, **streams):
    """openssl gets the key through its environment, because other programs can see a command line."""
    if len(key) < 20 or not key.isascii():
        raise BackupError("BACKUP_KEY must be at least 20 plain English letters and numbers")
    return subprocess.Popen(
        [_openssl(), "enc", "-aes-256-cbc", "-pbkdf2", "-iter", str(ROUNDS), "-pass", "env:BACKUP_KEY",
         *more], env={**os.environ, "BACKUP_KEY": key}, stderr=subprocess.DEVNULL, **streams, **HIDDEN)


def _digests(file, key):
    """(HMAC, SHA-256) of everything after the first line, as text."""
    file.seek(HEADER)
    start = file.read(16)  # openssl's own mark and random salt, so every archive gets its own key
    mac_key = hashlib.pbkdf2_hmac("sha256", key.encode(), b"second brain hmac" + start, ROUNDS)
    mac, plain = hmac.new(mac_key, start, "sha256"), hashlib.sha256(start)
    while block := file.read(1 << 20):
        mac.update(block)
        plain.update(block)
    return mac.hexdigest(), plain.hexdigest()


def _files(vault, newest):
    """Everything in the vault, except links that lead elsewhere and older backups."""
    own = Path(vault, ".brain")
    for folder, folders, names in os.walk(vault):
        if Path(folder) == own:
            folders[:] = [f for f in folders if f not in ("backups", "archives")]
        for name in names:
            path = Path(folder, name)
            if not name.startswith(".tmp_") and name != "run.lock" and not path.is_symlink():
                yield path
    if newest:
        yield newest


def _short_lived(vault, state, newest):
    """Photos and recordings that files.py deletes after ten days, so a backup need not hold them.

    The server only lets go of what came as a photo or voice message and was not kept, and its copy of
    today says which those are. When in doubt, a file is in the backup.
    """
    try:
        rows = json.loads(newest.read_text(encoding="utf-8"))["items"]
        albums = {r.get("album") for r in rows if r["private"] or r["keep"]} - {"", None}  # those stay together
        known = {r["id"] for r in rows if r["kind"] in ("photo", "voice") and not r["private"] and not r["keep"]
                 and r.get("album") not in albums}
        return {file for file in files.deletable(vault, state)
                if int(files.NAME.fullmatch(Path(file).name)[2]) in known}
    except Exception as exc:
        log.warning("all files go into the backup: %s", type(exc).__name__)
        return set()


def archive(vault, key, newest=None, state=None):
    """Write the encrypted archive. Returns (path, number of files that could not be read)."""
    vault, missed = Path(vault), 0
    without = _short_lived(vault, state, newest) if state and newest else ()
    target = vault / ".brain" / "archives" / f"vault-{date.today()}.sbk"
    target.parent.mkdir(parents=True, exist_ok=True)
    part = target.with_name(".tmp_" + target.name)
    try:
        with part.open("w+b") as file:
            file.write(b" " * HEADER)
            file.flush()
            work = _cipher(key, "-salt", stdin=subprocess.PIPE, stdout=file)
            try:
                with work.stdin, tarfile.open(fileobj=work.stdin, mode="w|gz") as tar:
                    for path in _files(vault, newest):
                        if path.relative_to(vault).as_posix() in without:
                            continue
                        try:
                            data = path.read_bytes()
                            info = tarfile.TarInfo(path.relative_to(vault).as_posix())
                            info.size, info.mtime = len(data), path.stat().st_mtime
                        except OSError:  # deleted or locked at this moment
                            missed += 1
                            continue
                        tar.addfile(info, io.BytesIO(data))
            except OSError:
                pass  # openssl stopped; its result below says so
            if work.wait():
                raise BackupError("openssl could not encrypt the archive")
            mac, plain = _digests(file, key)
            file.seek(0)
            file.write(b"%s %s %s\n" % (MAGIC, mac.encode(), plain.encode()))
        part.replace(target)
    finally:
        part.unlink(missing_ok=True)
    for old in sorted(target.parent.glob("vault-*.sbk"))[:-KEEP_ARCHIVES]:
        old.unlink()
    return target, missed


def upload(path, host, key_file):
    """Send the archive. The other end stores it and answers with the SHA-256 of what it stored."""
    if not re.fullmatch(r"\w[\w.-]*@\w[\w.-]*", host):
        raise BackupError("BACKUP_SSH must look like user@host")
    if not Path(key_file).is_file():
        raise BackupError("the key file in BACKUP_SSH_KEY was not found")
    with path.open("rb") as file:
        ours = hashlib.file_digest(file, "sha256").hexdigest()
        file.seek(0)
        try:
            done = subprocess.run([*SSH, "-i", str(key_file), "-o", "BatchMode=yes", "-o",
                                   "IdentitiesOnly=yes", host, "put"], stdin=file,
                                  capture_output=True, encoding="utf-8", errors="replace",
                                  timeout=3600, **HIDDEN)
        except (OSError, subprocess.TimeoutExpired):
            raise BackupError("the upload did not finish") from None
    if done.returncode:
        raise BackupError("the other computer did not take the archive")
    if done.stdout.strip() != ours:
        raise BackupError("the other computer stored something else than what was sent")


def daily(server, vault, cfg, state, remember, now=time.time):
    """The day's backup, if it was not made yet. Returns whether one was made."""
    mark = state.setdefault("backup", {})
    if mark.get("day") == str(date.today()) or now() - mark.get("tried", 0) < RETRY:
        return False
    mark.update(tried=now(), error="stopped halfway")
    remember()
    try:
        newest = server_copy(server, vault, state)
        missed = 0
        if cfg.get("BACKUP_KEY"):
            made, missed = archive(vault, cfg["BACKUP_KEY"], newest, state)
            if cfg.get("BACKUP_SSH"):
                upload(made, cfg["BACKUP_SSH"], cfg.get("BACKUP_SSH_KEY", ""))
        elif cfg.get("BACKUP_SSH"):
            raise BackupError("BACKUP_KEY is missing in .env, so nothing was sent")
    except Exception as exc:
        mark["error"] = str(exc) if isinstance(exc, BackupError) else type(exc).__name__
        remember()
        raise
    mark.update(day=str(date.today()), at=f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%M:%SZ}",
                error=f"{missed} files could not be read, so they are not in it" if missed else "")
    remember()
    return True


def restore(path, folder, key):
    """Check, decrypt and unpack an archive into an empty folder. Returns the number of files."""
    folder = Path(folder)
    if folder.exists() and (not folder.is_dir() or any(folder.iterdir())):
        raise BackupError("the folder is not empty. Choose a new or empty one")
    with Path(path).open("rb", buffering=0) as file:
        header = file.read(HEADER).split()
        if len(header) != 3 or header[0] != MAGIC:
            raise BackupError("this is not a second brain archive")
        if not hmac.compare_digest(_digests(file, key)[0].encode(), header[1]):
            raise BackupError("the key is wrong or the file was changed. Nothing was unpacked")
        file.seek(HEADER)
        folder.mkdir(parents=True, exist_ok=True)
        work = _cipher(key, "-d", stdin=file, stdout=subprocess.PIPE)
        try:
            with work.stdout, tarfile.open(fileobj=work.stdout, mode="r|gz") as tar:
                tar.extractall(folder, filter="data")
        except (tarfile.TarError, OSError) as exc:
            work.kill()
            work.wait()
            raise BackupError(f"unpacking stopped halfway: {type(exc).__name__}") from None
        if work.wait():
            raise BackupError("openssl could not decrypt the archive")
    return sum(p.is_file() for p in folder.rglob("*"))


def restore_server(server, path):
    """Send a server copy back to a server with an empty database. Returns the number of rows."""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not set(TABLES) - NEW <= set(data):
        raise BackupError("this is not a copy of the server")
    for table in TABLES:
        if server.json(f"backup?table={table}&offset=0")["rows"]:
            raise BackupError("the server's database is not empty, so nothing was sent")
    if "format" not in data:
        for item in data["items"]:
            if item.get("status") == "collected":
                item["status"] = "done"
    sent = 0
    for table in TABLES:
        rows, size = [], 0
        for row in data.get(table, []):
            length = len(json.dumps(row, ensure_ascii=False).encode())
            if rows and (len(rows) == 200 or size + length > 500_000):
                server.json("restore", {"table": table, "rows": rows})
                rows, size = [], 0
            rows.append(row)
            size += length
            sent += 1
        if rows:
            server.json("restore", {"table": table, "rows": rows})
    return sent
