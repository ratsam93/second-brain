"""Turns a link, recording or video into text and pictures that an AI can read."""

import html
import http.client
import ipaddress
import json
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import zipfile
import zlib
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
from xml.etree import ElementTree

from . import HIDDEN, video

VIDEO_LINK = re.compile(
    r"https?://(www\.|m\.)?(instagram\.com/(reel|reels|tv)/|youtube\.com/(watch|shorts/)|youtu\.be/"
    r"|tiktok\.com/|vm\.tiktok\.com/|vimeo\.com/\d|facebook\.com/(watch|reel)|fb\.watch/)", re.I)
SHEETS = ("The attached pictures are contact sheets of one video: its different screens in time "
          "order, left to right, then top to bottom, then the next sheet. Spell names the way the "
          "screens do, because the sound was turned into text by a machine.")
HEARD = ("What is said in the video follows, turned into text by a machine, so spell names the way the title and "
         "caption do. Nobody looked at its pictures: never guess what they show. If the speaker points to something "
         "that is only on the screen, such as a list or a link, say so in issues.")
TALK = 1  # words a second. People say two or three. Below this, a video shows what it has to tell
PAGE_LIMIT = 3_000_000
MAX_PICTURES = 6
PAGE_TEXT = 30_000  # characters of one page
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
TEXTS = ("text/plain", "text/markdown", "text/csv", "text/comma-separated-values", DOCX)
DOCX_TEXT = 100_000  # characters, more than the AI is given
DOCX_LIMIT = 50_000_000  # bytes unpacked, because a small file can hold a huge one
PAUSES = (0.5, 1, 3, 6, 12)  # hours between tries of a link that may work later
PATIENCE = timedelta(days=3)
MARKS = ("attempts", "tries", "trying_since", "next_try")  # what a waiting note remembers of its tries
X_POST = re.compile(r"https?://(?:www\.|mobile\.|m\.)?(?:x|twitter)\.com/(?:i/(?:web/)?|\w+/)"
                    r"(?:status|article)/(\d+)", re.I)
X_PROFILE = re.compile(r"https?://(?:www\.|mobile\.|m\.)?(?:x|twitter)\.com/(?!(?:home|explore|search|settings|messages|"
                       r"notifications|login|compose|hashtag|share|intent|tos|privacy|i)\b)([A-Za-z0-9_]{1,15})/?(?:[?#].*)?$", re.I)
X_FILLER = re.compile(r"\s*(?:Scan to get the app\s*$|We.{1,3}ve detected that JavaScript is disabled)")
X_THREAD = re.compile(r"\U0001F9F5|\U0001F447|\bthread\b|\b1/", re.I)
POSTS = 5  # the newest ones of a profile
ALMOST_EMPTY = "the page showed almost no text, so this may be incomplete"


@dataclass
class Material:
    text: str = ""
    files: list = field(default_factory=list)  # (bytes, mime)
    issues: list = field(default_factory=list)
    heard: str = ""  # the words of a recording, without anything of ours around them
    empty: bool = False  # the page was opened, but showed almost nothing


class Gone(Exception):
    """The link or file will not become readable by trying again."""


class Later(Exception):
    """The link cannot be read now, but may work in a few hours."""


class NoSpeech(Exception):
    """The program that turns speech into text did not work."""


def _when(value):
    try:
        return datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return None


def due(mark):
    """Whether something that failed before may be tried again now."""
    when = _when(mark.get("next_try"))
    return not when or when <= datetime.now(timezone.utc)


def expired(mark):
    """True once it has been failing for three days, so this is the last try."""
    since = _when(mark.get("trying_since"))
    return bool(since) and datetime.now(timezone.utc) - since >= PATIENCE


def put_off(mark):
    """Sets the next try, with a longer pause each time and never past the three days."""
    now = datetime.now(timezone.utc)
    since = _when(mark.get("trying_since")) or now
    tries = int(mark.get("tries") or 0)
    pause = timedelta(hours=PAUSES[min(tries, len(PAUSES) - 1)])
    mark.update(tries=tries + 1, trying_since=since.isoformat(timespec="seconds"),
                next_try=min(now + pause, since + PATIENCE).isoformat(timespec="seconds"))


class _Page(HTMLParser):
    SKIP = {"script", "style", "noscript", "svg", "nav", "footer", "form", "template"}
    BREAK = {"p", "br", "li", "div", "h1", "h2", "h3", "h4", "tr", "section", "article"}

    def __init__(self):
        super().__init__()
        self.parts, self.meta, self.title, self.skip, self.in_title = [], {}, "", 0, False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "meta":
            name = attrs.get("property") or attrs.get("name")
            if name and attrs.get("content"):
                self.meta.setdefault(name.lower(), attrs["content"])
        self.skip += tag in self.SKIP
        self.in_title = tag == "title"
        if tag in self.BREAK:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in self.SKIP and self.skip:
            self.skip -= 1
        if tag == "title":
            self.in_title = False

    def handle_data(self, data):
        if self.in_title:
            self.title += data
        elif not self.skip:
            self.parts.append(data)


def _public(url):
    """Saved links must not be able to reach this PC or the home network."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise Gone("not a web link")
    try:
        found = socket.getaddrinfo(parts.hostname, None)
    except socket.gaierror:  # also happens when this PC's own connection is down
        raise Later("the site could not be found") from None
    if not all(ipaddress.ip_address(info[4][0]).is_global for info in found):
        raise Gone("the link points inside a private network")


class _Redirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, url):
        _public(url)
        return super().redirect_request(request, fp, code, msg, headers, url)


def fetch(url):
    """Returns (bytes, mime, charset)."""
    _public(url)
    opener = urllib.request.build_opener(_Redirects)
    request = urllib.request.Request(url, headers={
        "User-Agent": "Mozilla/5.0 (compatible; personal-notes)", "Accept-Language": "en"})
    try:
        with opener.open(request, timeout=30) as response:
            return (response.read(PAGE_LIMIT), response.headers.get_content_type(),
                    response.headers.get_content_charset() or "utf-8")
    except urllib.error.HTTPError as exc:
        if exc.code in (404, 410):
            raise Gone(f"dead link ({exc.code})") from None
        if exc.code in (408, 425, 429) or exc.code >= 500:
            raise Later(f"the site was too busy or broken ({exc.code})") from None
        raise Gone(f"the site refused to show the page ({exc.code})") from None
    except (OSError, http.client.HTTPException):
        raise Later("the site did not answer") from None


class _Stay(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None


def _x_card(url):
    """X's own reader for embedding: the author, the date and the first 280 characters of a post."""
    return json.loads(fetch("https://publish.x.com/oembed?omit_script=1&url=" + urllib.parse.quote(url, safe=""))[0])


def _x_thread(number):
    """A public post and what its author added below it, whole and with full addresses. "" if that did not work.
    From FxTwitter, a free reader without an account. It is told only the number of the post."""
    try:
        posts = json.loads(fetch(f"https://api.fxtwitter.com/2/thread/{int(number)}")[0])["thread"]
        return "\n\n".join(filter(None, (str(post.get("text") or "").strip() for post in posts[:30])))
    except (Gone, Later, ValueError, LookupError, TypeError, AttributeError):
        return ""


def _addresses(links, but=()):
    """Where the short links of X among these lead, without those to other posts."""
    short = dict.fromkeys(link for link in links if re.match(r"https://t\.co/\w+$", str(link)) and link not in but)
    return [*dict.fromkeys(link for link in map(_behind, [*short][:30]) if link and not X_POST.match(link))]


def _behind(short):
    """Where a short link of X leads. The page itself is not opened. "" if that is not known."""
    try:
        urllib.request.build_opener(_Stay).open(
            urllib.request.Request(short, headers={"User-Agent": "personal-notes"}), timeout=20).close()
    except urllib.error.HTTPError as exc:
        return exc.headers.get("Location") or ""
    except (OSError, http.client.HTTPException, ValueError):
        pass
    return ""


def read_page(raw, charset="utf-8"):
    page = _Page()
    try:
        page.feed(raw.decode(charset, errors="replace"))
    except LookupError:
        page.feed(raw.decode("utf-8", errors="replace"))
    lines = (" ".join(line.split()) for line in "".join(page.parts).splitlines())
    body = "\n".join(line for line in lines if line)
    title = html.unescape(page.meta.get("og:title") or page.title).strip()
    about = html.unescape(page.meta.get("og:description") or page.meta.get("description") or "")
    return title, about, body, page.meta.get("og:image", "")


def is_document(name, mime):
    """Whether from_document can read it. Telegram's word for the kind is not always right."""
    return Path(name).suffix.lower() in (".txt", ".md", ".csv", ".docx") or mime in TEXTS


class _Docx:
    """Collects the words of a Word document while it is unpacked, so nothing big is ever held."""

    def __init__(self):
        self.parts, self.size, self.cells, self.skip, self.in_text = [], 0, 0, 0, False

    def add(self, text):
        self.parts.append(text)
        self.size += len(text)

    def start(self, tag, attrs):
        name = tag.rpartition("}")[2]
        self.skip += name == "Fallback"  # the same text box again, for old programs
        self.cells += name == "tc"
        self.in_text = name == "t"
        if name in ("tab", "br", "cr"):
            self.add("\t" if name == "tab" else "\n")

    def end(self, tag):
        name = tag.rpartition("}")[2]
        self.skip -= name == "Fallback"
        self.cells -= name == "tc"
        self.in_text = False
        if name == "p":
            self.add(" " if self.cells else "\n")
        elif name in ("tc", "tr"):
            self.add("| " if name == "tc" else "\n")

    def data(self, text):
        if self.in_text and not self.skip:
            self.add(text)

    def doctype(self, *_):  # Word never writes one, and it could define text that grows without end
        raise ValueError("a document type")

    def close(self):
        return "".join(self.parts)


def _from_docx(path):
    words, size, issues = _Docx(), 0, []
    parser = ElementTree.XMLParser(target=words)
    with zipfile.ZipFile(path) as file:
        main = file.getinfo("word/document.xml")
        if main.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise ValueError("packed in a way Word does not use")
        with file.open(main) as part:
            while data := part.read(65536):
                size += len(data)
                if size > DOCX_LIMIT:
                    issues.append("the document is too big, so only the start was read")
                    break
                parser.feed(data)
                if words.size > DOCX_TEXT:
                    break
            else:
                parser.close()
        if any(name.startswith("word/media/") for name in file.namelist()):
            issues.append("the pictures inside the document were not read")
    return words.close(), issues


def from_document(path):
    """A text, Markdown, CSV or Word file."""
    path, issues = Path(path), []
    data = path.read_bytes()
    if path.suffix.lower() == ".docx" or data[:4] == b"PK\x03\x04":
        try:
            text, issues = _from_docx(path)
        except (zipfile.BadZipFile, zlib.error, ElementTree.ParseError, LookupError, ValueError,
                RuntimeError, EOFError):
            raise Gone("the document is damaged or locked with a password") from None
    elif data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        text = data.decode("utf-16", errors="replace")
    else:
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:  # older Windows programs
            text = data.decode("cp1252", errors="replace")
    if "\0" in text:
        raise Gone("this is not a text file")
    if not text.strip():
        raise Gone("there is no text in this file")
    return Material(f"The text of the file:\n{text.strip()}", [], issues)


def from_page(url):
    raw, mime, charset = fetch(url)
    if mime == "application/pdf" or mime.startswith("image/"):
        cut = ["the file was too big to read whole"] if len(raw) == PAGE_LIMIT else []
        return Material(f"File at {url}", [] if cut else [(raw, mime)], cut)
    title, about, body, picture = read_page(raw, charset)
    result = Material(f"Page: {url}\nTitle: {title}\nDescription: {about}\n\n{body[:PAGE_TEXT]}")
    if re.search(r"//(www\.)?instagram\.com/", url):
        result.text = f"Instagram post: {url}\n{title}\n{about}"
        result.issues.append("only the caption and first picture could be read; "
                             "send screenshots of the other pictures if they matter")
        try:
            raw, mime, _ = fetch(html.unescape(picture))
            if mime in ("image/jpeg", "image/png", "image/webp"):
                result.files.append((raw, mime))
        except Exception:
            result.issues[-1] = "only the caption could be read; send screenshots of the pictures"
    elif len(body) < 200 and len(about) < 80:
        result.issues.append(ALMOST_EMPTY)
        result.empty = True
    elif len(body) > PAGE_TEXT or len(raw) == PAGE_LIMIT:
        result.issues.append("the page is too long, so only the start was read")
    return result


class Tools:
    """Where the outside programs are."""

    def __init__(self, yt_dlp="yt-dlp", speech_python="", tinyfish="tinyfish"):
        self.yt_dlp, self.speech_python = yt_dlp, speech_python or sys.executable
        self.tinyfish = tinyfish
        self.failing = []  # links whose video could not be downloaded since the last one that could

    def download(self, url, folder, **more):
        try:
            path = video.download(url, folder, self.yt_dlp, **more)
        except video.NoVideo:
            raise
        except (OSError, RuntimeError, subprocess.TimeoutExpired):
            if url not in self.failing:
                self.failing.append(url)
            raise
        self.failing.clear()
        return path

    def _signed_out(self, url, links):
        """A public page of X, read signed out by TinyFish. {} if that did not work.

        The url must be one made by from_x or from_profile: this may start a Windows .cmd file, where
        other characters in it could be taken as commands.
        """
        program = shutil.which(self.tinyfish)
        if not program:
            return {}
        try:
            done = subprocess.run([program, "fetch", "content", "get", links, url],
                                  capture_output=True, encoding="utf-8", timeout=90, **HIDDEN)
            page = json.loads(done.stdout)["results"][0]
        except (OSError, subprocess.TimeoutExpired, ValueError, LookupError, TypeError):
            return {}
        if not isinstance(page, dict):
            return {}
        if X_FILLER.match(str(page.get("text") or "")):  # X shows this at random, in place of the words
            page["text"] = ""
        return page

    def full_post(self, url):
        """Returns (text, picture links) of a public X post."""
        page = self._signed_out(url, "--image-links")
        names = {}
        for link in page.get("image_links") or []:
            found = re.match(r"https://pbs\.twimg\.com/media/([\w-]+)", link)
            if found:
                names[found[1]] = f"https://pbs.twimg.com/media/{found[1]}?format=jpg&name=large"
        return str(page.get("text") or "").strip(), list(names.values())

    def from_profile(self, name, last=True):
        """Somebody's page on X: who they are, and their newest posts with the links in them."""
        url, page, numbers = f"https://x.com/{name}", {}, []
        if not shutil.which(self.tinyfish):
            return from_page(url)
        own = re.compile(rf"https://x\.com/{name}/status/(\d+)", re.I)
        for _ in range(3):  # sometimes X shows only that it needs JavaScript
            page = self._signed_out(url, "--links")
            numbers = sorted({int(n[1]) for link in page.get("links") or [] if (n := own.match(str(link)))}, reverse=True)
            if numbers:
                break
        if not numbers:
            if not last:
                raise Later("X did not show this profile")
            return from_page(url)

        def post(number):
            if whole := _x_thread(number):
                return whole, []
            address, words, links = f"https://x.com/i/status/{number}", "", []
            try:
                html = str(_x_card(address)["html"])
                words, links = read_page(html.encode())[2], re.findall(r'href="(https://t\.co/\w+)"', html)
            except (Gone, Later, ValueError, LookupError, TypeError):
                pass
            if not words or "\u2026" in words or X_THREAD.search(words):  # there is more than the card holds
                for _ in range(3):
                    seen = self._signed_out(address, "--links")
                    text = str(seen.get("text") or "").strip()
                    if len(text) > max(len(words), 100):
                        words, links = text, [*links, *(seen.get("links") or [])]
                        break
            return words, _addresses(links, about)

        about = re.findall(r"https://t\.co/\w+", str(page.get("description") or ""))  # it stands on the page of every post
        with ThreadPoolExecutor(3) as several:
            posts = [*zip(numbers, several.map(post, numbers[:POSTS]))]
        result = Material(f"Profile on X: {url}\nTitle: {page.get('title')}\nDescription: {page.get('description')}\n\n"
                          f"The page:\n{str(page.get('text') or '')[:5000]}")
        if own_links := _addresses(about):
            result.text += "\nThe full addresses in the description: " + " ".join(own_links)
        for number, (text, links) in posts:
            if text:
                result.text += f"\n\nPost https://x.com/{name}/status/{number}\n{text[:PAGE_TEXT // POSTS]}"
                if links:
                    result.text += "\nThe full addresses in it: " + " ".join(links)
        result.issues.append(f"only the newest posts were read ({sum(bool(text) for _, (text, _) in posts)}), "
                             "without their pictures and videos")
        return result

    def from_x(self, number, last=True):
        """A post on X, without an account. X's own card gives the start of it, FxTwitter the whole thread;
        TinyFish gives articles and pictures, and the text if FxTwitter does not."""
        url = f"https://x.com/i/status/{number}"
        try:
            card = _x_card(url)
        except Gone:
            raise Gone("X does not show this post without an account (deleted, private or "
                       "restricted); send a screenshot if it matters") from None
        short = read_page(card["html"].encode())[2]
        thread = X_THREAD.search(short)
        own, full, pictures = _x_thread(number), "", []
        for _ in range(3):  # about one try in three comes back cut short or without the picture
            if own and (pictures or "pic.twitter.com" not in short):
                break
            text, seen = self.full_post(url)
            full, pictures = max(full, text, key=len), pictures or seen
            if (not (thread or "\u2026" in short) or len(full) > max(len(short), 100)) and (
                    pictures or "pic.twitter.com" not in short):
                break
        result = Material(f"Post on X by {card.get('author_name')}: {card['url']}\n{short}")
        if own:
            result.text += f"\n\nThe whole post, and what its author added below it:\n{own[:PAGE_TEXT]}"
            if len(own) > PAGE_TEXT:
                result.issues.append("the thread is too long, so only the start was read")
        elif len(full) > max(len(short), 100):
            result.text += ("\n\nThe whole page. After the post, under Conversation, other people's "
                            f"replies can be mixed with the author's own:\n{full[:PAGE_TEXT]}")
            if len(full) > PAGE_TEXT:
                result.issues.append("the page is too long, so only the start was read")
            if thread:
                result.issues.append("this looks like a thread, and some of its posts may be missing")
        else:
            if "\u2026" in short:
                result.issues.append("only the start of this post could be read; send screenshots of the rest")
            if thread:
                result.issues.append("this looks like a thread and only its first post could be "
                                     "read; send screenshots of the others if they matter")
        for picture in pictures[:MAX_PICTURES]:
            try:
                raw, mime, _ = fetch(picture)
                if mime in ("image/jpeg", "image/png", "image/webp"):
                    result.files.append((raw, mime))
            except Exception:
                pass
        if len(pictures) > len(result.files):
            result.issues.append("not every picture on the page was read")
        if "pic.twitter.com" in short:
            with tempfile.TemporaryDirectory() as folder:
                try:
                    said = self.from_sound(self.download(url, folder), url, last=last)
                    result.text += f"\n\nIts video. {said.text}"
                    result.files = said.files + result.files
                    result.issues += said.issues
                except (OSError, RuntimeError, subprocess.TimeoutExpired) as exc:
                    if not result.files and not last and not isinstance(exc, video.NoVideo):
                        raise Later("its picture or video could not be read") from None
                    if not result.files:
                        result.issues.append("its picture or video could not be read")
        return result

    def hear(self, path):
        try:
            done = subprocess.run([self.speech_python, str(Path(__file__).with_name("speech.py")),
                                   str(path)], capture_output=True, encoding="utf-8", timeout=3600,
                                  **HIDDEN)
        except (OSError, subprocess.TimeoutExpired):
            raise NoSpeech from None
        if done.returncode:
            raise NoSpeech
        return done.stdout.strip()

    def from_audio(self, path):
        words = self.hear(path)
        issues = [] if words else ["no speech was heard in this recording"]
        return Material(f"Recording, turned into text by a machine:\n{words}", [], issues, words)

    def from_video(self, path, about=""):
        made, _ = video.sheets(path)
        issues = []
        try:
            words = self.hear(path)
        except Exception:
            words = ""
            issues.append("the sound could not be read, only the pictures")
        return Material(f"{SHEETS}\n{about}\nSound:\n{words or '(no speech)'}",
                        [(sheet, "image/jpeg") for sheet in made], issues)

    def from_sound(self, path, url, about="", last=True):
        """The video behind a link: what is said in it, with its title and caption. Its pictures are only
        looked at if hardly anything is said."""
        issues = []
        try:
            words = self.hear(path)
        except NoSpeech:
            if not last:
                raise Later("what is said in the video could not be turned into text") from None
            words = ""
            issues.append("what is said in the video could not be turned into text")
        if len(words.split()) < max(1, TALK * video.seconds(path)):
            try:
                made, _ = video.sheets(self.download(url, path.parent, pictures=True))
                return Material(f"{SHEETS}\n{about}\nSound:\n{words or '(no speech)'}",
                                [(sheet, "image/jpeg") for sheet in made], issues)
            except (OSError, RuntimeError, subprocess.TimeoutExpired) as exc:
                if not last and not isinstance(exc, video.NoVideo):
                    raise Later("hardly anything is said in the video, and its pictures could not be read") from None
                issues.append("hardly anything is said in this video and its pictures could not be read; "
                              "send screenshots if the screens matter")
        return Material(f"{about}\n\n{HEARD}\nSpeech:\n{words or '(none)'}".strip(), [], issues)

    def from_link(self, url, last=True):
        """`last`: settle for the page or caption, because the video will not be tried again."""
        post = X_POST.match(url)
        if post:
            return self.from_x(post[1], last)
        profile = X_PROFILE.match(url)
        if profile:
            return self.from_profile(profile[1], last)
        if not VIDEO_LINK.match(url):
            return from_page(url)
        with tempfile.TemporaryDirectory() as folder:
            try:
                path = self.download(url, folder)
            except (OSError, RuntimeError, subprocess.TimeoutExpired) as exc:
                if not last and not isinstance(exc, video.NoVideo):
                    raise Later("the video could not be downloaded") from None
                result = from_page(url)
                result.issues.append("the video could not be downloaded; only its page was read")
                return result
            about = ""
            for info in Path(folder).glob("*.info.json"):
                data = json.loads(info.read_text(encoding="utf-8"))
                about = (f"Video: {url}\nTitle: {data.get('title')}\nBy: {data.get('uploader')}\n"
                         f"Caption: {str(data.get('description') or '')[:5000]}")
            return self.from_sound(path, url, about, last)
