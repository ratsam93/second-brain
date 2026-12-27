"""The person at the keyboard, and Telegram, for the trial install in workflows/install.yml.

Only for a computer that is thrown away afterwards: it installs programs and makes and removes jobs of Windows."""

import ctypes
import json
import msvcrt
import os
import re
import subprocess
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[2]
PROGRAM, NOTES = Path.home() / "second-brain", Path.home() / "trial notes"
TOKEN, OWNER, STRANGER = "12345678:" + "A" * 35, 42, 666  # made up
THOUGHT = "Ask Meera about the blue lamp"
SERVER = "http://127.0.0.1:8799/"
NEW_WINDOW = "$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User'); "


def check(well, what):
    print(f"\n[trial] {'ok' if well else 'FAILED'}: {what}", flush=True)
    if not well:
        sys.exit(1)


def until(true, what, seconds=60):
    """Waits until something is so, and fails if it does not come."""
    end = time.monotonic() + seconds
    while not (found := true()) and time.monotonic() < end:
        time.sleep(1)
    check(found, what)
    return found


class Telegram(BaseHTTPRequestHandler):
    """Holds messages until the program asks for them, and keeps what it sends."""
    waiting, sent, number = [], [], 0

    @classmethod
    def write(cls, who, text):
        cls.number += 1
        cls.waiting.append({"update_id": cls.number, "message": {
            "message_id": cls.number, "date": int(time.time()), "text": text,
            "chat": {"id": who, "type": "private"}, "from": {"id": who, "first_name": "Trial"}}})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
        _, bot, method = self.path.split("/")
        answer = {"ok": True, "result": True}
        if bot != f"bot{TOKEN}":
            answer = {"ok": False, "error_code": 401}
        elif method == "getMe":
            answer["result"] = {"id": 12345678, "username": "trial_bot"}
        elif method == "getWebhookInfo":
            answer["result"] = {"url": ""}
        elif method == "getUpdates":
            cls, offset = Telegram, body.get("offset", 0)
            cls.waiting[:] = [u for u in cls.waiting if u["update_id"] >= offset]
            if not cls.waiting:
                time.sleep(min(body.get("timeout", 0), 1))
            answer["result"] = list(cls.waiting)
        else:
            self.sent.append({"method": method, **body})
            if method.startswith("send"):
                answer["result"] = {"message_id": 1000 + len(self.sent)}
        data = json.dumps(answer).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        try:
            self.end_headers()
            self.wfile.write(data)
        except OSError:  # the server was just started again
            pass

    def log_message(self, *_):
        pass


class Key(ctypes.Structure):
    """One key going down or up, as Windows wants it (INPUT_RECORD with a KEY_EVENT_RECORD)."""
    _fields_ = [("type", ctypes.c_ushort), ("down", ctypes.c_int), ("repeat", ctypes.c_ushort), ("key", ctypes.c_ushort),
                ("scan", ctypes.c_ushort), ("char", ctypes.c_wchar), ("control", ctypes.c_uint)]


class Window:
    """A PowerShell window: shows what the program says, and types on a real console when it is asked. A pipe in place of
    the keyboard is not enough: the programs that the setup starts would wait for it."""

    def __init__(self, command):
        self.said, self.at = "", 0
        ctypes.windll.kernel32.AllocConsole()  # does nothing if there is one already
        self.keyboard = open("CONIN$", "r+b", buffering=0)
        self.program = subprocess.Popen(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command],
                                        stdin=self.keyboard, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, cwd=Path.home())
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()

    def _read(self):
        while data := os.read(self.program.stdout.fileno(), 65536):
            text = data.decode("utf-8", "replace")
            sys.stdout.write(text)
            sys.stdout.flush()
            self.said += text

    def expect(self, *words, seconds=120):
        """Waits for one of these, after what was found before. Returns which."""
        end = time.monotonic() + seconds
        while True:
            over = not self.reader.is_alive()
            found = [(m.start(), m, w) for w in words if (m := re.compile(w).search(self.said, self.at))]
            if found:
                _, self.found, word = min(found, key=lambda one: one[0])
                self.at = self.found.end()
                return word
            if over or time.monotonic() > end:
                check(False, f"it says {' or '.join(words)}")
            time.sleep(0.2)

    def type(self, text):
        time.sleep(0.5)  # nobody types at the very moment of the question
        keys = [Key(1, down, 1, 13 if c == "\r" else 0, 0, c, 0) for c in f"{text}\r" for down in (1, 0)]
        written = ctypes.c_uint()
        if not ctypes.windll.kernel32.WriteConsoleInputW(ctypes.c_void_p(msvcrt.get_osfhandle(self.keyboard.fileno())),
                                                         (Key * len(keys))(*keys), len(keys), ctypes.byref(written)):
            check(False, "it can be typed on")

    def answer(self, question, text, seconds=120):
        self.expect(question, seconds=seconds)
        self.type(text)

    def end(self):
        self.program.wait(60)
        self.keyboard.close()


def powershell(command, seconds=120):
    done = subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", NEW_WINDOW + command],
                          cwd=PROGRAM if PROGRAM.exists() else Path.home(), stdin=subprocess.DEVNULL, capture_output=True,
                          encoding="utf-8", errors="replace", timeout=seconds)
    print(done.stdout + done.stderr, flush=True)
    return done


def job(name):
    return powershell(f"(Get-ScheduledTask -TaskName '{name}' -ErrorAction SilentlyContinue).State").stdout.strip()


def everywhere(**values):
    """Also for the jobs, which Windows starts with the settings of the person and not of this window."""
    os.environ.update(values)
    for name, value in values.items():
        subprocess.run(["setx", name, value], check=True, stdout=subprocess.DEVNULL)


def close_sign_in():
    """Nobody can sign in to Claude here, so the person closes that window."""
    subprocess.run(["taskkill", "/F", "/IM", "claude.exe"], capture_output=True)


def version():
    try:
        with urllib.request.urlopen(SERVER, timeout=5) as response:
            return response.headers.get("x-version", "") if response.read() == b"running" else None
    except OSError:
        return None


def git(*words):
    return subprocess.run(["git", "-c", "user.name=Trial", "-c", "user.email=trial@example.com", *words], cwd=SOURCE, check=True,
                          capture_output=True, encoding="utf-8").stdout.strip()


def settings():
    lines = (PROGRAM / ".env").read_text(encoding="utf-8").splitlines()
    return dict(line.split("=", 1) for line in lines if "=" in line and not line.startswith("#"))


def install():
    window = Window("Get-Content -Raw -Encoding UTF8 (Join-Path $env:SECOND_BRAIN_SOURCE 'install.ps1') | Invoke-Expression")
    first = r"Where should your server run"
    # Windows puts the question after this list on the screen only, not into what can be read here.
    if window.expect("These programs are missing or too old:", first, seconds=180) != first:
        window.type("y")
        window.expect(first, seconds=1500)
    window.answer(r"\n> ", "2")
    window.answer(r"folder for your notes[^>]*> ", str(NOTES))
    window.answer("Token: ", TOKEN)
    window.expect(r"start=(\d{6})")
    code = window.found[1]
    Telegram.write(STRANGER, "/start 1")
    Telegram.write(OWNER, f"/start {code}")
    window.expect("listens to you alone")
    for _ in range(4):  # the free AIs
        window.answer("Key: ", "")
    # Windows starts the server.
    window.expect("Waiting for http", seconds=120)
    if window.expect("Sign in with your Claude account", "Getting the video downloader", seconds=400).startswith("Sign"):
        until(lambda: close_sign_in() or "Claude is not signed in yet" in window.said, "the setup goes on without Claude", 300)
    window.answer("May Claude Code on this PC read your notes", "n", seconds=1200)
    window.expect(r"Ready\. Send your bot", seconds=600)
    window.end()


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    telegram = ThreadingHTTPServer(("127.0.0.1", 0), Telegram)
    telegram.handle_error = lambda *_: None  # the server hangs up whenever it is started again
    threading.Thread(target=telegram.serve_forever, daemon=True).start()
    git("switch", "-C", "trial")  # a pull request is on no branch, and an update needs one to follow
    os.environ["SECOND_BRAIN_SOURCE"] = str(SOURCE)
    everywhere(TRIAL_TELEGRAM=str(telegram.server_port), NODE_OPTIONS=f"--import {Path(__file__).with_name('telegram.mjs').as_uri()}")

    install()
    kept = settings()
    check(kept["SERVER_KIND"] == "pc" and kept["OWNER_ID"] == str(OWNER) and kept["VAULT_DIR"] == str(NOTES)
          and all(re.fullmatch("[0-9a-f]{64}", kept[name]) for name in ("SERVER_KEY", "BACKUP_KEY")), "the settings are in .env")
    check(job("Second brain server") == "Running", "Windows runs the server")
    check(job("Second brain") in ("Ready", "Running"), "Windows has the job that reads")
    check(version() is not None, "the server answers")
    check(powershell("ffmpeg -version | Select-Object -First 1; claude --version; .tools\\Scripts\\yt-dlp.exe --version; "
                     "exit $LASTEXITCODE").returncode == 0, "the helper programs run")

    Telegram.write(STRANGER, "Let me in")
    Telegram.write(OWNER, THOUGHT)
    sent = Telegram.sent
    until(lambda: any(s["method"] == "sendMessage" and str(s.get("chat_id")) == str(OWNER) and "Saved" in s.get("text", "") for s in sent),
          "the bot says that it saved what was sent")
    saved = time.monotonic()

    before = (PROGRAM / ".env").read_bytes()
    (SOURCE / "trial.txt").write_text("A new version\n", encoding="utf-8")
    git("add", "trial.txt")
    git("commit", "-q", "-m", "A new version for the trial")
    new = git("rev-parse", "--short", "HEAD")
    check(powershell("python -m brain update; exit $LASTEXITCODE", 2700).returncode == 0, "the update works")
    check((PROGRAM / "trial.txt").exists() and version() == new, "the new version is here, and the server runs it")
    check((PROGRAM / ".env").read_bytes() == before, "the update left .env alone")

    # What was sent becomes a note once the three minutes are over in which more words about it can still come.
    time.sleep(max(0, 200 - (time.monotonic() - saved)))
    powershell("python -m brain collect", 300)
    notes = [p.read_text(encoding="utf-8") for p in NOTES.rglob("*.md")]
    check(any(THOUGHT in note for note in notes), "what was sent is a note")
    check(not any("Let me in" in note for note in notes), "what a stranger sent is not")

    again = Window("Get-Content -Raw -Encoding UTF8 (Join-Path $env:SECOND_BRAIN_SOURCE 'install.ps1') | Invoke-Expression")
    again.expect("set up already", seconds=180)
    again.answer(r"\n> ", "7")  # Nothing
    again.end()
    check((PROGRAM / ".env").read_bytes() == before, "the installer can run again and changes nothing")

    for which in ("", " -Server"):
        powershell(f"Stop-ScheduledTask 'Second brain{which.replace(' -S', ' s')}'; .\\evening.ps1 -Remove{which}")
    check(not job("Second brain") and not job("Second brain server"), "the jobs are gone")
    check(any(NOTES.rglob("*.md")), "the notes stay")


if __name__ == "__main__":
    if os.environ.get("GITHUB_ACTIONS") != "true":
        sys.exit("This installs programs and changes the jobs of Windows. It only runs at GitHub.")
    main()
