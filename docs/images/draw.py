"""Draws the pictures of README.md as SVG, for GitHub's light and dark pages. Run it again after a change:

    python docs/images/draw.py

The bot's fixed phrases in the chats are the real ones. The people and places are invented."""

from html import escape
from pathlib import Path

HERE = Path(__file__).parent
FONT = "'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, 'Helvetica Neue', Arial, sans-serif"
MENU = "Georgia, 'Times New Roman', serif"
PINE, MOSS, AMBER, INK = "#23413b", "#2f6b5e", "#f2b84b", "#1d2630"
LOOKS = {
    "light": {"ground": "#dfe6e4", "bot": "#ffffff", "words": INK, "quiet": "#4c6660", "key": "#c4d0cc", "line": "#8fa8a1", "me": MOSS},
    "dark": {"ground": "#1b2a27", "bot": "#2b3d39", "words": "#edf3f1", "quiet": "#9fb8b1", "key": "#3a514b", "line": "#577069", "me": "#2f7a6a"},
}
STILL = "@media (prefers-reduced-motion: reduce) { * { animation: none !important } }"


def svg(name, width, height, body, style="", label=""):
    text = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}" role="img" '
            f'aria-label="{escape(label)}">\n<style>text {{ font-family: {FONT} }} {style} {STILL}</style>\n{body}\n</svg>\n')
    (HERE / f"{name}.svg").write_text(text, encoding="utf-8", newline="\n")


def words(x, y, text, size, colour, weight=400, anchor="start", more=""):
    return f'<text x="{x}" y="{y}" font-size="{size}" fill="{colour}" font-weight="{weight}" text-anchor="{anchor}" {more}>{escape(text)}</text>'


def width_of(text, size):
    """Wide enough for every font in the list."""
    return sum(.34 if c in "iljtf.,:;'!|I()[]\"" else .86 if c in "mwMW" else .69 if c.isupper() else .58 for c in text) * size


def wrapped(text, size, most):
    lines = [""]
    for word in text.split():
        longer = f"{lines[-1]} {word}".strip()
        if width_of(longer, size) > most and lines[-1]:
            lines.append(word)
        else:
            lines[-1] = longer
    return lines


# The banner: what you saved lies around loose, finds its place, and is found again.

def card(inside, x, y, start, name):
    dx, dy, turn = start
    return (f'<g transform="translate({x} {y})"><g class="card {name}" style="--from: translate({dx}px, {dy}px) rotate({turn}deg)">{inside}</g></g>')


def banner():
    paper = '<rect x="-62" y="-46" width="124" height="92" rx="10" fill="{}"/>'
    wave = "".join(f'<rect x="{-26 + i * 9}" y="{-h / 2}" width="5" height="{h}" rx="2.5" fill="{PINE}"/>' for i, h in enumerate((10, 22, 34, 16, 28, 40, 20, 12)))
    menu = ('<rect x="-78" y="-62" width="156" height="124" rx="12" fill="#b88a5b"/><rect x="-52" y="-52" width="104" height="104" rx="4" fill="#23352f"/>'
            + words(0, -22, "Moss &", 21, "#fff6e0", 700, "middle", f'style="font-family: {MENU}"') + words(0, 2, "Kettle", 21, "#fff6e0", 700, "middle", f'style="font-family: {MENU}"')
            + f'<path d="M-28 14h56" stroke="{AMBER}" stroke-width="2"/>' + words(0, 36, "Soup €7", 15, AMBER, 400, "middle", f'style="font-family: {MENU}"')
            + f'<rect class="found" x="-84" y="-68" width="168" height="136" rx="17" fill="none" stroke="{AMBER}" stroke-width="5"/>')
    reel = paper.format("#e9c9b4") + f'<circle r="21" fill="{PINE}"/><path d="M-6 -10L11 0L-6 10Z" fill="#fff"/>'
    voice = paper.format("#a9d3c5") + f'<circle cx="-43" r="9" fill="{PINE}"/>' + f'<g transform="translate(2 0)">{wave}</g>'
    link = paper.format("#fff") + f'<rect x="-46" y="-30" width="92" height="30" rx="4" fill="#bcd3e0"/><path d="M-46 14h82M-46 28h56" stroke="#8da0a8" stroke-width="6" stroke-linecap="round"/>'
    file = '<path d="M-38 -50h54l24 24v76h-78z" fill="#fff"/><path d="M16 -50v24h24z" fill="#c9d6d2"/>' + words(1, 16, "PDF", 24, "#a84a32", 700, "middle")
    topics = {"Food": (846, 226), "Lisbon": (1086, 236), "Nina": (864, 356)}
    lines = [((962, 284), topics["Food"]), ((762, 142), topics["Food"]), ((962, 284), topics["Lisbon"]), ((1150, 118), topics["Lisbon"]),
             ((1158, 366), topics["Lisbon"]), ((752, 424), topics["Nina"])]
    body = f'<rect width="1280" height="560" rx="28" fill="{PINE}"/>'
    body += words(64, 226, "Second", 104, "#fff", 700, more='letter-spacing="-3"') + words(64, 330, "brain", 104, "#fff", 700, more='letter-spacing="-3"')
    for i, line in enumerate(("Send anything to your Telegram bot.", "Claude files it. You just ask.")):
        body += words(68, 396 + i * 44, line, 31, "#d9e8e2")
    for (a, b), (c, d) in lines:
        body += f'<path class="thread" pathLength="1" d="M{a} {b}L{c} {d}" stroke="#6f9d90" stroke-width="3" fill="none"/>'
    x, y = topics["Nina"]
    body += f'<path class="answer" pathLength="1" d="M962 502L{x} {y}L962 284" stroke="{AMBER}" stroke-width="5" fill="none" stroke-linejoin="round"/>'
    for name, (x, y) in topics.items():
        wide = width_of(name, 20) + 30
        body += f'<g class="topic"><rect x="{x - wide / 2}" y="{y - 18}" width="{wide}" height="36" rx="18" fill="#3b665b"/>{words(x, y + 7, name, 20, "#fff", 600, "middle")}</g>'
    for inside, x, y, start, name in ((reel, 762, 142, (150, 210, -24), "a"), (link, 1150, 118, (-190, 70, 17), "b"), (file, 1158, 366, (-70, -210, -14), "c"),
                                      (voice, 752, 424, (330, 20, 21), "d"), (menu, 962, 284, (40, 60, 11), "e")):
        body += card(inside, x, y, start, name)
    asked = "Where did I want to take Nina?"
    body += (f'<g class="ask"><rect x="{962 - 204}" y="482" width="408" height="52" rx="18" fill="{AMBER}"/>'
             + words(962, 516, asked, 25, PINE, 600, "middle") + "</g>")
    svg("banner", 1280, 560, body, """
.card { animation: settle 14s cubic-bezier(.3, 0, .15, 1) infinite backwards }
.b { animation-delay: .15s } .c { animation-delay: .3s } .d { animation-delay: .45s } .e { animation-delay: .1s }
.thread { stroke-dasharray: 1; animation: join 14s ease-in-out infinite }
.topic { animation: show 14s ease infinite }
.ask { animation: ask 14s ease infinite }
.answer { stroke-dasharray: 1; animation: answer 14s ease-in-out infinite }
.found { animation: found 14s ease infinite }
@keyframes settle { 0%, 8% { transform: var(--from) } 26%, 94% { transform: none } 100% { transform: var(--from) } }
@keyframes join { 0%, 24% { stroke-dashoffset: 1 } 36%, 92% { stroke-dashoffset: 0; opacity: 1 } 95% { stroke-dashoffset: 0; opacity: 0 } 95.1%, 100% { stroke-dashoffset: 1; opacity: 0 } }
@keyframes show { 0%, 20% { opacity: 0 } 30%, 92% { opacity: 1 } 95%, 100% { opacity: 0 } }
@keyframes ask { 0%, 44% { opacity: 0; transform: translateY(14px) } 49%, 92% { opacity: 1; transform: none } 95%, 100% { opacity: 0 } }
@keyframes answer { 0%, 53% { stroke-dashoffset: 1 } 63%, 92% { stroke-dashoffset: 0; opacity: 1 } 95%, 100% { stroke-dashoffset: 0; opacity: 0 } }
@keyframes found { 0%, 61% { opacity: 0 } 65%, 92% { opacity: 1 } 95%, 100% { opacity: 0 } }
""", "Second brain. A photo of a menu, a reel, a link, a voice note and a PDF lie around loose, then join up as linked notes. "
        "The question: Where did I want to take Nina? leads to the menu.")


# The chats

SIZE, WIDE = 22, 760


def chat(name, talk):
    for look, c in LOOKS.items():
        y, body = 26, ""
        for who, said, *buttons in talk:
            if who == "later":
                body += words(WIDE / 2, y + 22, said, 18, c["quiet"], 600, "middle")
                y += 42
                continue
            colour, ground = ("#ffffff", c["me"]) if who == "me" else (c["words"], c["bot"])
            sound = said.startswith("~")
            lines = [said] if sound else wrapped(said, SIZE, 500)
            wide = 300 if sound else max(width_of(line, SIZE) for line in lines) + 40
            if buttons:
                wide = max(wide, sum(width_of(b, 19) + 44 for b in buttons[0]))
            high, x = len(lines) * 30 + 26, WIDE - 26 - wide if who == "me" else 26
            body += f'<rect x="{x:.0f}" y="{y}" width="{wide:.0f}" height="{high}" rx="16" fill="{ground}"/>'
            if sound:
                body += f'<circle cx="{x + 34:.0f}" cy="{y + 28}" r="17" fill="#fff"/><path d="M{x + 29:.0f} {y + 19}l14 9l-14 9z" fill="{c["me"]}"/>'
                body += "".join(f'<rect x="{x + 64 + i * 8:.0f}" y="{y + 28 - h / 2}" width="4" height="{h}" rx="2" fill="#fff"/>'
                                for i, h in enumerate((8, 14, 24, 18, 30, 12, 20, 28, 10, 16, 26, 34, 18, 12, 22, 14, 8, 18, 10)))
                body += words(x + wide - 18, y + 35, said[1:], 18, "#fff", anchor="end")
            else:
                body += "".join(words(f"{x + 20:.0f}", y + 35 + i * 30, line, SIZE, colour) for i, line in enumerate(lines))
            y += high + 8
            if buttons:
                each = (wide - 8 * (len(buttons[0]) - 1)) / len(buttons[0])
                for i, button in enumerate(buttons[0]):
                    left = x + i * (each + 8)
                    body += f'<rect x="{left:.0f}" y="{y}" width="{each:.0f}" height="42" rx="11" fill="{c["key"]}"/>' + words(f"{left + each / 2:.0f}", y + 28, button, 19, c["words"], 600, "middle")
                y += 50
            y += 8
        said = " ".join(("You: " if w == "me" else "" if w == "later" else "Bot: ") + ("a voice note." if s.startswith("~") else s) for w, s, *_ in talk)
        svg(f"{name}-{look}", WIDE, y + 14, f'<rect width="{WIDE}" height="{y + 14}" rx="18" fill="{c["ground"]}"/>{body}', label=said)


# The way of a message

def way():
    stations = (("Telegram", "Your own bot"), ("Your server", "Saves it at once,", "answers any time"), ("Your PC", "Claude reads it,", "every 10 minutes"), ("Your notes", "Linked files", "in Obsidian"))
    signs = ('<path d="M-24 -4L26 -24L14 24L-2 8L-10 20L-12 4Z" fill="{}"/><path d="M-12 4L26 -24L-2 8" fill="none" stroke="{}" stroke-width="3"/>',
             '<path d="M-20 16a13 13 0 0 1 0 -26a18 18 0 0 1 34 -4a15 15 0 0 1 6 30z" fill="{}"/>',
             '<rect x="-26" y="-22" width="52" height="34" rx="5" fill="{}"/><path d="M-12 22h24M0 12v10" stroke="{}" stroke-width="5" stroke-linecap="round"/>',
             '<path d="M-14 -14L16 -6L-2 18Z" fill="none" stroke="{0}" stroke-width="4"/><circle cx="-14" cy="-14" r="9" fill="{0}"/><circle cx="16" cy="-6" r="9" fill="{0}"/><circle cx="-2" cy="18" r="9" fill="{0}"/>')
    for look, c in LOOKS.items():
        body = f'<rect width="1280" height="400" rx="24" fill="{c["ground"]}"/>'
        strong = PINE if look == "light" else "#bfe0d6"
        for i in range(3):
            body += f'<path class="go" d="M{262 + i * 300} 104H{418 + i * 300}" stroke="{AMBER}" stroke-width="7" stroke-linecap="round" stroke-dasharray="1 19" fill="none"/>'
        body += f'<path class="back" d="M1090 262V312Q1090 334 1068 334H512Q490 334 490 312V262" stroke="{c["line"]}" stroke-width="7" stroke-linecap="round" stroke-dasharray="1 19" fill="none"/>'
        body += words(790, 372, "A copy of the notes, so that the bot can answer while the PC is off", 23, c["quiet"], anchor="middle")
        for i, (name, *lines) in enumerate(stations):
            x = 190 + i * 300
            body += f'<circle cx="{x}" cy="104" r="54" fill="{c["bot"]}"/><g transform="translate({x} 104)">{signs[i].format(strong, c["bot"] if i == 0 else strong)}</g>'
            body += words(x, 196, name, 28, c["words"], 700, "middle") + "".join(words(x, 226 + n * 27, line, 22, c["quiet"], anchor="middle") for n, line in enumerate(lines))
        svg(f"way-{look}", 1280, 400, body, ".go, .back { animation: go 1.2s linear infinite } .back { animation-duration: 2.4s } @keyframes go { to { stroke-dashoffset: -20 } }",
            "Telegram, then your server, which saves it at once, then your PC, where Claude reads it every 10 minutes, then your notes in Obsidian. "
            "A copy of the notes goes back to the server.")


def button(name, text, strong=False):
    wide = round(width_of(text, 17) + 40)
    svg(f"go-{name}", wide, 42, f'<rect width="{wide}" height="42" rx="21" fill="{AMBER if strong else MOSS}"/>' + words(wide / 2, 27, text, 17, PINE if strong else "#fff", 600, "middle"), label=text)


if __name__ == "__main__":
    banner()
    way()
    chat("chat-voice", [("me", "~0:06"), ("bot", 'Saved your audio. I heard: "The hiking trail Omar mentioned starts behind the station in Sintra."')])
    chat("chat-reminder", [("me", "remind me to call Raj on Friday at 5"), ("bot", "I'll remind you tomorrow, Friday 25 December, at 5:00 pm: call Raj", ["Cancel"]),
                           ("later", "Friday, 5:00 pm"), ("bot", "Reminder: call Raj", ["Done", "In 1 hour", "Tomorrow"])])
    chat("chat-rule", [("me", "always put cafes under Places to eat"), ("bot", 'I\'ll remember: "always put cafes under Places to eat"', ["Undo"])])
    chat("chat-private", [("me", "private The spare key is with aunt Rosa"), ("bot", "Saved your note privately. No AI will read it.")])
    button("install", "Install it", True)
    button("try", "See it work")
    button("way", "How it works")
    button("privacy", "Privacy")
    button("questions", "Questions")
