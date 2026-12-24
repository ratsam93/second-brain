"""This project's own copy of yt-dlp and faster-whisper, in the folder .tools."""

import logging
import os
import subprocess
import venv
from datetime import date, timedelta
from pathlib import Path

from . import HIDDEN

log = logging.getLogger("brain")
PROJECT = Path(__file__).resolve().parents[1]
FOLDER = PROJECT / ".tools"


def program(name):
    """Where a program of our own environment is, or would be."""
    return FOLDER / ("Scripts" if os.name == "nt" else "bin") / (f"{name}.exe" if os.name == "nt" else name)


def choose(setting, name, otherwise):
    """The program from .env (a path may start at this project's folder), else our own copy."""
    if setting:
        here = PROJECT / setting
        return str(here if here.exists() else setting)
    return str(program(name)) if program(name).exists() else otherwise


def _install(*packages, show=False):
    kept = {} if show else {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL, **HIDDEN}
    subprocess.run([str(program("python")), "-m", "pip", "install", "--upgrade",
                    "--disable-pip-version-check", *packages], check=True, timeout=1800, **kept)


def install():
    if not program("python").exists():
        venv.create(FOLDER, with_pip=True)
    _install("yt-dlp", "faster-whisper", show=True)


def update(state, remember):
    """Video sites change often, so yt-dlp is updated once a week, but only our own copy."""
    week_ago = str(date.today() - timedelta(days=7))
    if not program("python").exists() or state.get("tools_updated", "") > week_ago:
        return
    state["tools_updated"] = str(date.today())  # also after a failure: next week again
    remember()
    _install("yt-dlp")
