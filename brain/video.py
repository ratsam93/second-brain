"""Gets the sound of a video behind a link, and turns a video that was sent, or in which hardly anything
is said, into a few contact sheets, so an AI that reads only images can follow it.

Needs ffmpeg on PATH and nothing else. Two frames a second are compared as small grey
pictures, repeats are dropped, and the rest are tiled in order.
Downloading a link also needs yt-dlp.
"""

import re
import subprocess
import tempfile
from pathlib import Path

from . import HIDDEN

RATE = 2                # frames looked at per second
WIDE, HIGH = 48, 84     # size of the grey pictures used for comparing
COLUMNS, ROWS = 5, 4    # frames on one sheet
MAX_FRAMES = 60         # three sheets
CHANGED = 25            # how different (0-255) a pixel must be to count
LEAST = 0.02            # share of changed pixels below which a frame is a repeat
LONGEST = 3600          # seconds of video read
# What yt-dlp says when trying again cannot help.
NEVER = re.compile(r"private video|video unavailable|has been removed|no longer available|no video"
                   r"|unsupported url|been terminated|members-only|HTTP Error 4(04|10)", re.I)


class NoVideo(RuntimeError):
    """There is no video to have, now or later."""


def _ffmpeg(*args, timeout=300):
    done = subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-y", *map(str, args)],
                          capture_output=True, timeout=timeout, **HIDDEN)
    if done.returncode:
        raise RuntimeError("ffmpeg could not read the video")
    return done.stdout


def difference(a, b):
    """Share of pixels that clearly changed between two grey pictures."""
    return sum(abs(x - y) > CHANGED for x, y in zip(a, b)) / len(a)


def pick(pictures, limit=MAX_FRAMES):
    """Indexes worth keeping, in order.

    A run of similar frames is one screen, and its last frame is kept, because lists often
    fill in line by line. If there are too many screens, the least important go first: a
    change counts for more the longer the screen stays up. Slides are held still to be read,
    while a moving person makes a new "screen" every half second.
    """
    if not pictures:
        return []
    starts = [0]
    for i in range(1, len(pictures)):
        if difference(pictures[starts[-1]], pictures[i]) >= LEAST:
            starts.append(i)
    ends = [s - 1 for s in starts[1:]] + [len(pictures) - 1]

    def worth(a, b):
        return difference(pictures[a], pictures[b]) * (b - a) ** 2

    gaps = [worth(a, b) for a, b in zip(ends, ends[1:])]
    while len(ends) > limit:
        i = min(range(len(gaps)), key=gaps.__getitem__)
        del ends[i]  # the later of the two screens stays
        del gaps[i]
        if i:
            gaps[i - 1] = worth(ends[i - 1], ends[i])
    return ends


def sheets(video, limit=MAX_FRAMES):
    """Return (list of JPEG sheets, list of the seconds shown, in reading order)."""
    size = WIDE * HIGH
    raw = _ffmpeg("-i", video, "-t", LONGEST, "-vf",
                  f"fps={RATE},scale={WIDE}:{HIGH},format=gray", "-f", "rawvideo", "-")
    pictures = [raw[i:i + size] for i in range(0, len(raw) - size + 1, size)]
    keep = pick(pictures, limit)
    if not keep:
        raise RuntimeError("the video has no pictures")
    chosen = "+".join(f"eq(n,{i})" for i in keep)
    with tempfile.TemporaryDirectory() as folder:
        _ffmpeg("-i", video, "-t", LONGEST, "-vf",
                f"fps={RATE},select='{chosen}',scale=480:-2,"
                f"tile={COLUMNS}x{ROWS}:padding=6",
                "-fps_mode", "vfr", "-q:v", 3, Path(folder, "%03d.jpg"))
        made = [p.read_bytes() for p in sorted(Path(folder).glob("*.jpg"))]
    return made, [i / RATE for i in keep]


def seconds(path):
    """How long it lasts, or 0 if that is not known."""
    try:
        done = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                              capture_output=True, encoding="utf-8", timeout=60, **HIDDEN)
        return float(done.stdout)
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return 0


def download(url, folder, program="yt-dlp", pictures=False):
    """Save the sound of a public video of up to an hour, or its pictures. Never signs in.

    Some sites have sound and pictures in one file only, and then that file comes."""
    if not re.match(r"https?://", url):
        raise ValueError("not a link")
    name, kind = ("pictures", ["-f", "bv*/b"]) if pictures else ("video", ["-f", "ba/b", "--write-info-json"])
    done = subprocess.run([program, "--quiet", "--no-progress", "--no-playlist",
                           "--ignore-config", *kind, "-S", "res:720",
                           "--match-filter", f"duration <=? {LONGEST}", "--max-filesize", "500M",
                           "-o", str(Path(folder, f"{name}.%(ext)s")), "--", url],
                          capture_output=True, encoding="utf-8", errors="replace",
                          timeout=900, **HIDDEN)
    found = [p for p in Path(folder).glob(f"{name}.*") if p.suffix != ".json"]
    if done.returncode == 0 and not found:
        raise NoVideo("the video is too long or too big")
    if done.returncode and NEVER.search(done.stderr) and "try again later" not in done.stderr:
        raise NoVideo("the video is not available")
    if done.returncode or not found:
        raise RuntimeError("the video could not be downloaded")
    return found[0]
