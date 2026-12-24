"""Runs the server on this PC, for people without one elsewhere. Starts it again when it stops, or when .env or the
program changed. Windows starts this when you sign in (evening.ps1 -Server)."""

import os
import shutil
import subprocess
import time

from . import HIDDEN, tools

NODE = tools.PROJECT / "server" / "home" / "main.js"
DATA = tools.PROJECT / "data"
WATCHED = (tools.PROJECT / ".env", tools.PROJECT / "server" / "version")
TAKEN, WRONG = 3, 2  # how main.js ends when it already runs, and when a setting is missing


def _stamp():
    return [p.stat().st_mtime_ns if p.exists() else 0 for p in WATCHED]


def _environment(settings):
    """What the server needs, and nothing else of .env, such as the backup's password."""
    names = ("TELEGRAM_BOT_TOKEN", "OWNER_ID", "MCP_KEY", "PUBLIC_URL", "TIMEZONE", "QUICK_LOOK", "SPOKEN_QUESTIONS",
             "SERVER_PORT")
    # Only .env counts: a key that Windows holds for another program must not switch an AI on here.
    keep = {k: v for k, v in os.environ.items() if k not in names and not k.endswith("_API_KEY")}
    given = {k: v for k, v in settings.items() if k in names or k.endswith("_API_KEY")}
    return {**keep, **given, "PC_KEY": settings.get("SERVER_KEY", ""), "DB_FILE": str(DATA / "brain.sqlite"),
            "END_WITH_PARENT": "1"}


def _node():
    """The first Node.js that is new enough. An older one may stand before it."""
    for folder in os.environ.get("PATH", "").split(os.pathsep):
        found = folder and shutil.which("node", path=folder)
        if found:
            said = subprocess.run([found, "--version"], capture_output=True, text=True, **HIDDEN).stdout
            if said[1:].split(".")[0].isdigit() and int(said[1:].split(".")[0]) >= 24:
                return found
    return None


def run(read_settings, log, pause=time.sleep, quiet=False):
    """`read_settings`: gives the settings as they are in .env now. Ends only when there is nothing to run."""
    node = _node()
    if not node:
        raise SystemExit("Install Node.js 24 or newer first: winget install --id OpenJS.NodeJS.LTS -e")
    DATA.mkdir(exist_ok=True)
    taken = 0  # an earlier one may still be sending its last answer, for up to 28 seconds
    short = 0  # how many times in a row it ended soon after its start
    while True:
        seen, start = _stamp(), time.monotonic()
        # A line at a time, straight into the log or window that this program has. Without a window, none flashes up.
        with subprocess.Popen([node, "--disable-warning=ExperimentalWarning", str(NODE)], cwd=tools.PROJECT, stdin=subprocess.PIPE,
                              stdout=log, stderr=log, env=_environment(read_settings()), **(HIDDEN if quiet else {})) as child:
            try:
                while child.poll() is None and _stamp() == seen:
                    pause(2)
            finally:
                changed = child.poll() is None
                if changed:
                    child.stdin.close()  # tells it to send the answer that it is wording, and then to end
                    try:
                        child.wait(30)
                    except subprocess.TimeoutExpired:
                        child.terminate()
        if changed:
            continue
        if child.returncode == TAKEN and taken < 4:
            taken += 1
            pause(10)
            continue
        if child.returncode in (TAKEN, WRONG):
            return child.returncode
        short = short + 1 if time.monotonic() - start < 60 else 0
        for _ in range(min(5 * 2 ** short, 300) // 5):  # a repaired version or setting is tried at once
            if _stamp() != seen:
                short = 0
                break
            pause(5)
