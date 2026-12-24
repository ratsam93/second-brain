"""The monthly update of everything that does not update itself."""

import json
import re
import subprocess
import sys
import urllib.request

from . import tools

COMPOSE = "server/vps/compose.yml"
LATEST = "https://api.github.com/repos/cloudflare/cloudflared/releases/latest"
NOTHING_NEWER = 0x8A15002B  # what winget answers when a program is up to date


def _run(*command, **more):
    return subprocess.run(command, cwd=tools.PROJECT, **more)


def _tunnel():
    """Write the newest tunnel version into compose.yml. Returns it, or "" if it was there already."""
    request = urllib.request.Request(LATEST, headers={"User-Agent": "second-brain-pc"})
    with urllib.request.urlopen(request, timeout=60) as response:
        newest = json.load(response)["tag_name"]
    if not re.fullmatch(r"\d{4}\.\d+\.\d+", newest):
        raise ValueError("unexpected version")
    path = tools.PROJECT / COMPOSE
    old = path.read_text(encoding="utf-8")
    new = re.sub(r"(cloudflare/cloudflared:)[\d.]+", rf"\g<1>{newest}", old)
    if new == old:
        return ""
    path.write_text(new, encoding="utf-8", newline="\n")
    return newest


def run(guest=False, behind=True):
    """`behind`: there is a server of your own behind Cloudflare, whose tunnel is renewed too. `guest`: the server belongs to somebody else, so only the programs on this PC are updated."""
    if not guest:
        changes = _run("git", "status", "--porcelain", "--", "server", "brain", "tests",
                       capture_output=True, encoding="utf-8")
        if changes.returncode or changes.stdout.strip():
            sys.exit("Nothing was updated: the program has changes that are not committed yet. "
                     "Commit or undo them first.")

    done = _run("winget", "upgrade", "--id", "Gyan.FFmpeg", "-e",
                "--accept-source-agreements", "--accept-package-agreements")
    if done.returncode not in (0, NOTHING_NEWER):
        print("ffmpeg was not updated. The old one still works, so the rest goes on.")
    # Another Python named in .env belongs to another project and is left alone.
    if tools.program("python").exists():
        tools.install()
    if guest:
        return print("The helper programs on this PC are updated. The server is updated by its owner.")
    newest = _tunnel() if behind else ""
    if newest:
        _run("git", "commit", "-q", "-m", f"Update the tunnel to {newest}", "--", COMPOSE, check=True)
        print(f"The tunnel on your own server will be updated to {newest}.")
    # It fetches the newest base image too, and runs all tests before anything goes live.
    if _run("node", "server/deploy.mjs").returncode:
        sys.exit("The helper programs on this PC are updated, but the servers are not. The reason is above.")
