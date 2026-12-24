"""python -m brain COMMAND

analyze      collect, read, link and back up. Windows runs this every 10 minutes
ask "..."    ask from the PC
doctor       check everything without changing anything, and say what to do
update       once a month: the newest program and helper programs, then the owner's servers
collect      only fetch what is waiting
graph        only link the notes again and make the day's backup
connect      let Telegram send the bot's messages to the server. Only for its owner
tools        give this project its own yt-dlp and speech reader
serve        run the server on this PC, if it is not at Cloudflare. Windows starts this when you sign in
backup       copy the server's tables into the vault now
restore ARCHIVE EMPTY_FOLDER       unpack a backup of the vault
restore-server SERVER_JSON         fill a new, empty server from a backup. Only for its owner"""

import logging
import os
import sys
import urllib.error
from pathlib import Path

from . import backup, doctor, hourly, serve, tools, update
from .ai import from_settings
from .bot import Brain
from .collect import Server, collect
from .sources import Tools

# What each command needs from .env.
SERVER, VAULT = ("SERVER_URL", "SERVER_KEY"), ("VAULT_DIR",)
COMMANDS = {"analyze": SERVER + VAULT, "collect": SERVER + VAULT, "graph": SERVER + VAULT,
            "backup": SERVER + VAULT, "update": SERVER + VAULT, "ask": SERVER, "connect": SERVER,
            "restore-server": SERVER, "restore": ("BACKUP_KEY",), "tools": (), "doctor": (),
            "serve": ("TELEGRAM_BOT_TOKEN", "OWNER_ID", "SERVER_KEY")}
WORDS = {"ask": 1, "restore": 2, "restore-server": 1}  # how many must follow the command


def from_file():
    values = {}
    env = Path(".env")
    if env.exists():
        for line in env.read_text(encoding="utf-8-sig").splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                key, value = line.split("=", 1)
                values[key.strip()] = value.strip().strip("'\"")
    return values


def settings():
    # A key that Windows holds for another program is not one of ours.
    return {**from_file(), **{k: v for k, v in os.environ.items() if not k.endswith("_API_KEY")}}


def log_file(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and path.stat().st_size > 1_000_000:
        try:
            path.replace(path.with_suffix(".old.log"))
        except OSError:  # another run is writing to it
            pass
    return path.open("a", encoding="utf-8", buffering=1)


def main(argv):
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    command = argv[0] if argv else ""
    if command not in COMMANDS or len(argv) <= WORDS.get(command, 0):
        sys.exit(__doc__)
    if command == "tools":
        tools.install()
        return print("Ready. This project now has its own yt-dlp and speech reader.")
    if command == "serve" and "--log" in argv:  # started by Windows. Whatever goes wrong from here on is in the log
        sys.stdout = sys.stderr = log_file(serve.DATA / "server.log")
    cfg = settings()
    if command == "doctor":
        sys.exit(doctor.run(cfg))
    missing = [k for k in COMMANDS[command] if not cfg.get(k)]
    if missing:
        sys.exit("Fill these in .env: " + ", ".join(missing))

    if command == "serve":
        if cfg.get("SERVER_KIND") != "pc":
            sys.exit("Your server is not on this PC, so there is nothing to run here.")
        quiet = "--log" in argv
        sys.exit(serve.run(from_file, sys.stderr if quiet else None, quiet=quiet))

    if "--log" in argv:  # started by Windows, with no window to print to
        sys.stdout = sys.stderr = log_file(Path(cfg["VAULT_DIR"], ".brain", "analyze.log"))
        logging.basicConfig(level=logging.INFO, force=True, stream=sys.stderr,
                            format="%(asctime)s %(levelname)s %(message)s")

    try:
        if command == "restore":
            count = backup.restore(argv[1], argv[2], cfg["BACKUP_KEY"])
            return print(f"Restored {count} files into {argv[2]}.")
        server = Server(cfg["SERVER_URL"], cfg["SERVER_KEY"])
        if command == "restore-server":
            if server.guest():
                sys.exit("Nothing was sent. Only the owner of the server can fill it from a backup. Your notes on "
                         "this PC are not affected.")
            return print(f"Sent {backup.restore_server(server, argv[1])} rows to the server.")
        if command == "backup":
            return print(f"Copied the server's tables to {backup.server_copy(server, cfg['VAULT_DIR'])}.")
    except (backup.BackupError, OSError) as exc:
        sys.exit(f"{'Not copied' if command == 'backup' else 'Not restored'}: {exc}")
    if command == "connect":
        try:
            server.json("connect", {})
        except urllib.error.HTTPError:
            if not server.guest():
                raise
            sys.exit("You do not need this. The owner of the bot has connected it to Telegram already, and only they "
                     "can. Your PC is ready: run python -m brain doctor to see that all is well.")
        return print("Telegram now sends messages to your server.")
    if command == "ask":
        return print(server.json("ask", {"question": " ".join(argv[1:])})["answer"])

    with hourly.only_one(cfg["VAULT_DIR"]) as alone:
        if not alone:
            return None if "--log" in argv else print(
                "Another run is still working. Please try again in a few minutes.")
        if command == "update":
            try:  # the owner's is not asked, because an update may be what repairs it
                owner = cfg.get("SERVER_KIND") in ("pc", "own") or cfg.get("DATABASE_ID")
                guest = not owner and Server(cfg["SERVER_URL"], cfg["SERVER_KEY"]).guest()
            except OSError:
                sys.exit("The server cannot be reached, so nothing was updated. Check the internet connection and "
                         "try again.")
            return update.run(guest, bool(cfg.get("VPS_URL")))
        server = Server(cfg["SERVER_URL"], cfg["SERVER_KEY"], Path(cfg["VAULT_DIR"], ".brain", "replies.json"))
        work(command, cfg, server, quiet="--log" in argv)


def work(command, cfg, server, quiet):
    """The commands that write to the vault. Only one runs at a time."""
    ai = from_settings(cfg)
    brain = Brain(server, ai, cfg["VAULT_DIR"])
    brain.tools = Tools(tools.choose(cfg.get("YT_DLP"), "yt-dlp", "yt-dlp"),
                        tools.choose(cfg.get("SPEECH_PYTHON"), "python", ""),
                        cfg.get("TINYFISH") or "tinyfish")
    if command == "collect":
        done, failed = collect(server, brain.vault, brain.state, brain.remember)
        server.send_replies()
        return print(f"Collected {done} items, {failed} failed.")
    line = hourly.run(brain, server, cfg, reading=command == "analyze")
    if line or not quiet:
        print(line or "There was nothing to do.")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except KeyboardInterrupt:
        pass
