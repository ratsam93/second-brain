"""Looks at every part of the system and says in plain words what to do. It changes nothing."""

import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

from . import HIDDEN, backup, notes, serve, tools
from .ai import DOWN
from .collect import Server

# SERVER_KIND in .env: cloudflare (also if empty), pc, own or guest.
NEEDED = ("VAULT_DIR", "SERVER_URL", "SERVER_KEY")


def _run(*command, seconds=60):
    """What the program printed, or None if it is missing or failed."""
    program = shutil.which(command[0])
    if not program:
        return None
    try:
        done = subprocess.run([program, *command[1:]], capture_output=True, encoding="utf-8",
                              errors="replace", timeout=seconds, **HIDDEN)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return None if done.returncode else done.stdout


# Every check yields (is it well, what was looked at, what to do if it is not well).

def settings(cfg):
    missing = [k for k in NEEDED if not cfg.get(k)]
    yield not missing, "Settings in .env", f"Fill these in .env: {', '.join(missing)}. .env.example explains them."
    if cfg.get("VAULT_DIR"):
        yield Path(cfg["VAULT_DIR"]).is_dir(), "The folder with your notes", (
            "VAULT_DIR in .env names a folder that is not there. Correct it, or bring the notes back "
            "from a backup, see SETUP.md.")


def programs(cfg):
    yield sys.version_info >= (3, 12), "Python", "Install Python 3.13 or newer."
    yield bool(shutil.which("ffmpeg")), "ffmpeg, for videos", "Run: winget install --id Gyan.FFmpeg -e"
    if not cfg.get("guest") and cfg.get("SERVER_KIND") != "guest":
        yield bool(serve._node()), "Node.js", "Install Node.js 24 or newer: winget install --id OpenJS.NodeJS.LTS -e"
    own = "Run: python -m brain tools. Then leave YT_DLP and SPEECH_PYTHON empty in .env."
    yield _run(tools.choose(cfg.get("YT_DLP"), "yt-dlp", "yt-dlp"), "--version") is not None, \
        "The video downloader", own
    speech = tools.choose(cfg.get("SPEECH_PYTHON"), "python", "")
    yield bool(speech) and _run(speech, "-c", "import faster_whisper", seconds=120) is not None, \
        "The speech reader", own
    yield bool(shutil.which(cfg.get("TINYFISH") or "tinyfish")), "TinyFish, for whole X posts", (
        "Without it only the first 280 characters of an X post are read. "
        "Install the command `tinyfish` and sign in once.")


def claude(cfg):
    if cfg.get("ANALYZE_PROVIDER") == "later":
        yield False, "Claude", "ANALYZE_PROVIDER in .env is later, so nothing is read. Remove that line to read again."
        return
    if not shutil.which("claude"):
        yield False, "Claude", "Install it: winget install Anthropic.ClaudeCode. Then run `claude` and sign in."
        return
    said = _run("claude", "auth", "status")
    yield said is not None and json.loads(said).get("loggedIn") is True, "Claude is signed in", \
        "Run `claude` and sign in."


def _version(url):
    """The version a server says it runs. Raises if it does not run."""
    request = urllib.request.Request(url.rstrip("/") + "/", headers={"User-Agent": "second-brain-pc"})
    with urllib.request.urlopen(request, timeout=30) as response:
        if response.read() != b"running":
            raise OSError("something else answered")
        return response.headers.get("x-version", "")


def other_ais():
    """The free AIs that can stand in: [(name, its line in .env, address that checks a key, where to get one)]."""
    text = (tools.PROJECT / "server" / "src" / "providers.js").read_text(encoding="utf-8")
    found = []
    for part in text.split("\n  {")[1:]:
        said = dict(re.findall(r'\b(name|key|base|check|get): "([^"]+)"', part))
        found.append((said["name"], said["key"], said.get("check") or f"{said['base']}/models", said["get"]))
    return found


def _accepts(url, key):
    request = urllib.request.Request(url, headers={"Authorization": f"Bearer {key}", "User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.status == 200
    except urllib.error.HTTPError as exc:
        return exc.code not in (400, 401, 403)  # busy is not broken
    except OSError:
        return True


def _guest(cfg):
    try:
        return Server(cfg["SERVER_URL"], cfg["SERVER_KEY"]).guest()
    except (KeyError, OSError, ValueError, SystemExit):  # the checks below say what is wrong
        return False


def servers(cfg):
    if not cfg.get("SERVER_URL"):
        return
    kind = cfg.get("SERVER_KIND") or "cloudflare"
    where = {"pc": "The server on this PC", "own": "Your own server"}.get(kind, "The server at Cloudflare")
    try:
        main = _version(cfg["SERVER_URL"])
    except (OSError, ValueError):
        yield False, where, (
            "It does not answer. Run: Start-ScheduledTask \"Second brain server\". If that does not help, the reason is at "
            "the end of data\\server.log. If the job is missing: powershell -ExecutionPolicy Bypass -File evening.ps1 -Server"
            if kind == "pc" else
            f"It does not answer. On that server run, in /opt/second-brain: docker compose -f home/compose.yml up -d. If its "
            "address does not work either, look at its web server and the DNS of SERVER_URL." if kind == "own" else
            "It does not answer. Check the internet connection and SERVER_URL in .env. If both are right, "
            "wait an hour: Telegram keeps what you send for 24 hours.")
        return
    yield True, where, ""
    try:
        Server(cfg["SERVER_URL"], cfg.get("SERVER_KEY", "")).json("graph?for=[]")
        yield True, "The key for the server", ""
        known = True
    except urllib.error.HTTPError as exc:
        known = False  # so whether this is a guest is not known either
        yield False, "The key for the server", {
            403: "SERVER_KEY in .env is not the PC_KEY of the server. Set both to the same new value: "
                 "npx wrangler secret put PC_KEY, in the folder server, if it is at Cloudflare. If you were invited to somebody else's bot, "
                 "send it /connect instead and put the new key into SERVER_KEY.",
            429: "Your PC has used up what it may do in one day. It goes on by itself tomorrow.",
            409: "OWNER_ID is not set. Send the bot a message and follow server/README.md, step 7.",
        }.get(exc.code, "The server has a problem of its own. Try again in an hour, then ask for help.")

    if cfg.get("guest"):  # the other server is the owner's, and so is updating both
        return
    if known and kind == "cloudflare" and not cfg.get("DATABASE_ID"):
        yield False, "The settings for updates", (
            "DATABASE_ID in .env is empty, so the server cannot be updated. .env.example says where to find it.")
    given = [ai for ai in other_ais() if cfg.get(ai[1])]
    for name, line, url, get in given:
        yield _accepts(url, cfg[line]), f"The free AI of {name}", (
            f"{name} does not accept {line} in .env. Make a new key at {get}, put it there and run: node server/ai-key.mjs")
    if kind in ("pc", "own"):
        if not given:
            yield False, "A free AI for answers", (
                "There is none, so a question only gets you the closest notes. Run: node server/setup.mjs, and choose 2.")
        return
    if cfg.get("VPS_SSH") and not cfg.get("VPS_URL"):
        yield False, "The address of your own server", "Fill in VPS_URL in .env, such as https://brain.example.com."
    if not cfg.get("VPS_URL"):
        return
    try:
        other = _version(cfg["VPS_URL"])
    except (OSError, ValueError):
        yield False, "Your own server", (
            "It does not answer, so there is no fallback, but Cloudflare goes on. On that server run, in "
            "/opt/second-brain: docker compose -f vps/compose.yml up -d")
        return
    yield True, "Your own server", ""
    yield main == other, "Both servers run the same version", "Run: node server/deploy.mjs"


def windows_job(cfg):
    if os.name != "nt":
        return
    if cfg.get("SERVER_KIND") == "pc":
        there = _run("powershell", "-NoProfile", "-Command", "(Get-ScheduledTask -TaskName 'Second brain server').State") or ""
        yield there.strip() == "Running", "The job that keeps the server on this PC running", (
            "Run: powershell -ExecutionPolicy Bypass -File evening.ps1 -Server")
    state = (_run("powershell", "-NoProfile", "-Command", "(Get-ScheduledTask -TaskName 'Second brain').State") or "").strip()
    yield state in ("Ready", "Running", "Queued"), "The job that Windows starts every 10 minutes", (
        'It is switched off. Run in PowerShell: Enable-ScheduledTask "Second brain"' if state == "Disabled" else
        "It is missing. Run: powershell -ExecutionPolicy Bypass -File evening.ps1")


def vault(cfg):
    folder = Path(cfg.get("VAULT_DIR") or "-")
    if not folder.is_dir():
        return
    yield shutil.disk_usage(folder).free > 2 * 1024 ** 3, "Space on the disk", "Less than 2 GB is free. Make room."
    file = folder / ".brain" / "state.json"
    if not file.exists():
        yield False, "The last run", "It has never run here. Run: python -m brain analyze"
        return
    # Every run ends by writing this file.
    yield time.time() - file.stat().st_mtime < 86400, "The last run was within a day", (
        "Run: python -m brain analyze. If it fails, the reason is at the end of .brain\\analyze.log in your notes' folder.")
    state = json.loads(file.read_text(encoding="utf-8"))
    if state.get("claude") in DOWN:
        yield False, "Claude in the last run", {
            "logged_out": "It was signed out. Run `claude` and sign in.",
            "no_plan": "It is signed in, but Claude does not accept the plan of that account. Usually the plan has ended "
                       "or a payment is due: look at https://claude.ai/settings/billing. If you have another account "
                       "with a plan, run `claude auth login` and sign in with that one.",
            "limit": "Its limit was used up. It goes on by itself once the limit resets.",
            "error": "It did not answer. If this stays so for a day, run `claude` and see what it says."}[state["claude"]]
    failed = sum(n.get("status") == "failed" for n in notes.load(folder))
    yield not failed, "Notes that could not be read", (
        f"{failed} in the folder Inbox. Send screenshots of them instead, or in Obsidian change their status "
        "from failed to unread to have them tried again.")


def backups(cfg):
    yield bool(cfg.get("BACKUP_KEY")), "The password for backups", (
        "BACKUP_KEY in .env is empty, so your notes are only on this PC. SETUP.md says how to set it.")
    if cfg.get("BACKUP_KEY"):
        if not cfg.get("guest"):  # who was invited has no server for it, and copies the file by hand
            yield bool(cfg.get("BACKUP_SSH")), "A backup outside this PC", (
                "BACKUP_SSH in .env is empty, so a broken disk takes the backups with it. See SETUP.md.")
        try:
            backup._openssl()
            yield True, "openssl, for backups", ""
        except backup.BackupError as exc:
            yield False, "openssl, for backups", f"{exc}."
    file = Path(cfg.get("VAULT_DIR") or "-", ".brain", "state.json")
    if not file.exists():
        return
    mark = json.loads(file.read_text(encoding="utf-8")).get("backup", {})
    made = mark.get("at") and datetime.fromisoformat(mark["at"]).timestamp()
    yield bool(made and time.time() - made < 3 * 86400 and not mark.get("error")), "The last backup", (
        f"{'It is from ' + mark['at'][:10] if made else 'There is none yet'}."
        + (f" The newest try failed: {mark['error']}." if mark.get("error") else "")
        + " Run: python -m brain analyze")


def run(cfg):
    """Prints every check. Returns 1 if something needs you, else 0."""
    problems, cfg = 0, {**cfg, "guest": _guest(cfg)}
    for check in (settings, programs, claude, servers, windows_job, vault, backups):
        try:
            for well, what, fix in check(cfg):
                problems += not well
                print(f"ok      {what}" if well else f"LOOK    {what}\n        {fix}", flush=True)
        except Exception as exc:  # one broken check must not hide the others
            problems += 1
            print(f"LOOK    The check of {check.__name__.replace('_', ' ')} stopped: {type(exc).__name__}. Please ask for help.")
    print("\nAll is well." if not problems else
          f"\n{problems} {'thing needs' if problems == 1 else 'things need'} you. Do the first one, then run this again.")
    return int(bool(problems))
