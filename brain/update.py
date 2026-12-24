"""The monthly update of the program itself and of everything else that does not update itself."""

import json
import re
import subprocess
import sys
import urllib.request

from . import tools

COMPOSE = "server/vps/compose.yml"
LATEST = "https://api.github.com/repos/cloudflare/cloudflared/releases/latest"
NOTHING_NEWER = 0x8A15002B  # what winget answers when a program is up to date
# Two marks in git, until an update finishes: the version before it, and one that may have gone live since (deploy.mjs).
BEFORE, LIVE = "refs/second-brain/before", "refs/second-brain/live"
TUNNEL = "Update the tunnel to "  # how the commits begin that this file makes itself


def _run(*command, **more):
    return subprocess.run(command, cwd=tools.PROJECT, **more)


def _git(*words):
    return _run("git", *words, capture_output=True, encoding="utf-8", errors="replace")


def _known(mark):
    return _git("rev-parse", "--verify", "--quiet", mark).stdout.strip()


def _forget():
    for mark in (BEFORE, LIVE):
        _git("update-ref", "-d", mark)


def _program():
    """Gets the newest version of the program from where this copy came from. It only ever goes forward, and stops before
    it would touch a change of yours. .env and the notes are not part of the program. Returns the version before, or ""
    if it stayed the same."""
    changes = _git("status", "--porcelain", "--untracked-files=no")
    if changes.returncode:
        sys.exit(f"Nothing was updated: git does not work here.\n{changes.stderr.strip()}")
    if changes.stdout.strip():
        sys.exit(f"Nothing was updated: these files of the program were changed on this PC.\n\n{changes.stdout.rstrip()}\n\n"
                 "To put your changes aside, run: git stash. Then run this again.")
    upstream = _git("rev-parse", "--abbrev-ref", "@{upstream}")
    if upstream.returncode or not upstream.stdout.strip():
        print("This copy follows no branch of the project, so the program itself stays as it is.")
        return ""
    if _git("fetch", "--quiet").returncode:
        sys.exit("Nothing was updated: the newest version could not be fetched. Check the internet connection and try again.")
    before = _git("rev-parse", "HEAD").stdout.strip()
    new = _git("log", "--format=%s", "HEAD..@{upstream}").stdout.splitlines()
    if not new:
        print("The program is the newest version already.")
        return ""
    own = _git("log", "--format=%s", "@{upstream}..HEAD").stdout.splitlines()
    if not _known(BEFORE):  # already here, because the rest can be stopped at any time
        _git("update-ref", BEFORE, before)
    if own:
        # The tunnel's version is raised here by a commit of its own. That one is taken back, and made again further on.
        touched = _git("diff", "--name-only", "@{upstream}...HEAD").stdout.split()
        start = _git("merge-base", "HEAD", "@{upstream}").stdout.strip()
        if touched != [COMPOSE] or not all(one.startswith(TUNNEL) for one in own) or not start \
                or _git("reset", "--quiet", "--keep", start).returncode:
            if _known(BEFORE) == before:
                _git("update-ref", "-d", BEFORE)
            sys.exit("Nothing was updated: this copy has commits of its own, which the project does not have.\n\n  "
                     + "\n  ".join(own[:10]) + "\n\nTo put them on top of the newest version, run: git pull --rebase. Then run this again.")
    done = _git("merge", "--ff-only", "--no-overwrite-ignore", "--quiet", "@{upstream}")
    if done.returncode:
        sys.exit(f"Nothing was updated: git could not take the newest version.\n{done.stderr.strip()}")
    print("The program is updated. What is new:\n  " + "\n  ".join(new[:10])
          + (f"\n  and {len(new) - 10} more" if len(new) > 10 else ""))
    return before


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


def _raise_tunnel():
    """Newer tunnel, as a commit of its own. Without it the old one goes on working."""
    try:
        newest = _tunnel()
    except (OSError, ValueError, KeyError):
        return print("The newest tunnel for your own server could not be looked up. The old one still works, so the rest goes on.")
    if not newest:
        return None
    # With a name of its own, because git on this PC may have none.
    done = _git("-c", "user.name=Second brain", "-c", "user.email=second-brain@localhost", "-c", "commit.gpgsign=false",
                "commit", "-q", "-m", f"{TUNNEL}{newest}", "--", COMPOSE)
    if done.returncode:
        _git("checkout", "HEAD", "--", COMPOSE)
        return print("The tunnel on your own server stays as it is, because git could not store the change.")
    return print(f"The tunnel on your own server will be updated to {newest}.")


def _helpers():
    try:
        done = _run("winget", "upgrade", "--id", "Gyan.FFmpeg", "-e",
                    "--accept-source-agreements", "--accept-package-agreements").returncode
    except OSError:
        done = 1
    if done not in (0, NOTHING_NEWER):
        print("ffmpeg was not updated. The old one still works, so the rest goes on.")
    # Another Python named in .env belongs to another project and is left alone.
    if tools.program("python").exists():
        try:
            tools.install()
        except (OSError, subprocess.SubprocessError):
            print("The video downloader and the speech reader were not updated. Run this again later. The rest goes on.")


def run(guest=False, behind=True):
    """`behind`: there is a server of your own behind Cloudflare, whose tunnel is renewed too. `guest`: the server belongs
    to somebody else, so only what is on this PC is updated."""
    if not (tools.PROJECT / ".git").exists():
        print("This copy came without its history (the hidden folder .git), so the program and the server stay as they are. "
              "README.md says how to get one that can be updated.")
        return _helpers()
    # Also files that are new, because the deployment sends only what is committed.
    if not guest and _git("status", "--porcelain", "--", "server", "brain", "tests").stdout.strip():
        sys.exit("Nothing was updated: the program has changes that are not committed yet. Commit or undo them first.")
    _program()
    _helpers()
    if guest:
        _forget()
        return print("This PC is updated. The server is updated by its owner.")
    if behind:
        _raise_tunnel()
    possibly = _known(LIVE)
    # It fetches the newest base image too, and runs all tests before anything goes live.
    done = _run("node", "server/deploy.mjs").returncode
    if not done:
        return _forget()
    before, now = _known(BEFORE), _git("rev-parse", "HEAD").stdout.strip()
    if done == 1:
        # The new version is live nowhere. It must not stay here either, because the jobs on this PC would start it.
        # Back to the one that may be live, else to the one before. Never over a commit of yours.
        back = possibly or before
        own = _git("log", "--format=%s", "@{upstream}..HEAD")
        if back and back != now and not own.returncode and all(one.startswith(TUNNEL) for one in own.stdout.splitlines()) \
                and not _git("reset", "--quiet", "--keep", back).returncode:
            if not possibly:
                _forget()
            sys.exit("The new version was not taken. The reason is above. The program on this PC is the one from before again."
                     + (_way_back(before) if possibly and before != back else ""))
    elif not possibly:
        _git("update-ref", LIVE, now)
    sys.exit("The update did not finish. The reason is above. Run this again." + (_way_back(before) if before and before != now else ""))


def _way_back(before):
    short = _git("rev-parse", "--short", before).stdout.strip()
    return f" If that does not help, go back to the version before: git reset --keep {short}  and then: node server/deploy.mjs"
