# Second brain

[![Tests](https://github.com/ratsam93/second-brain/actions/workflows/tests.yml/badge.svg?branch=main)](https://github.com/ratsam93/second-brain/actions/workflows/tests.yml)
[![Trial install](https://github.com/ratsam93/second-brain/actions/workflows/install.yml/badge.svg?branch=main)](https://github.com/ratsam93/second-brain/actions/workflows/install.yml)

Send anything to your own Telegram bot, let Claude file it as linked [Obsidian](https://obsidian.md) notes, and ask for it
any time.

<p align="center">
  <img src="docs/images/demo.gif" width="480" alt="An example conversation. A photo of a cafe menu is sent to the bot, with the words: Lunch with Nina when she visits in May. The bot saves it, and Claude files a note with the city, the dishes and those words. Weeks later the question: Where did I want to take Nina for lunch? The bot names the cafe and the note it is in.">
  <br>
  <em>An example conversation with an invented cafe. The bot's fixed phrases are the real ones, the AI's words are made up.</em>
</p>

## What it does

- **Saves what you send:** links, reels and videos, photos, voice notes, PDF and Word files, thoughts.
- **Files it for you.** Claude reads it on your PC and writes a note with a summary, the facts, the source, and warnings
  such as advertising or claims without a source.
- **Links it.** Topics, cities and lists get pages of their own, linked with your notes.
- **Answers from your notes,** and says which ones it used: "which cafes in Lisbon did I save?", "how many websites did I
  save last month?"
- **Learns your rules:** "always put cafes under Places to eat".
- **Takes corrections:** reply "this is veg" to a note's card.
- **Looks things up:** reply "compare these prices", and Claude searches the web and adds the result to the note.
- **Reminds you:** "remind me to call Raj on Friday at 5", typed or spoken, also repeating.
- **Works with your own Claude:** over MCP, Claude on the web, PC or phone can search your notes, but not change them.

The notes are ordinary Markdown files on your own PC. If you stop using this, they stay.

## Quick start

On a Windows PC, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/ratsam93/second-brain/main/install.ps1 | iex
```

It asks before it installs anything, then asks a few questions and does the rest. If it stops, run it again: it goes on
where it was. To read the script first, open [install.ps1](install.ps1).

From a copy that you got with `git clone`, run this in its folder instead:

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1
```

## Update

In the program's folder:

```powershell
python -m brain update
```

It gets the newest version, runs all tests, makes a backup and brings your server up to date. Your notes and `.env` stay as
they are.

## What you need

- **A Windows PC.** It does the reading, every 10 minutes while it is on and you are signed in. There is no Mac or Linux version of this part yet.
- **A paid Claude plan that includes Claude Code,** such as Pro or Max. The reading counts towards that plan's usage limits.
- **Telegram,** and a bot of your own. Making one is free, and the setup shows you how.

Everything else is free, unless you choose to run your own Linux server.

## Where the server runs

A small server takes your messages and answers you. You choose where:

| | Cost | Answers and reminds while your PC is off | You need |
| --- | --- | --- | --- |
| **Cloudflare** (recommended) | free | yes | a free Cloudflare account |
| **This PC** | free | no. Telegram keeps what you send for 24 hours, and what is older is lost | nothing |
| **Your own Linux server** | what the server costs | yes | Docker, and a sign-in with an SSH key |

New things are read in depth only while your PC is on. Without Cloudflare, add a free AI (below) to get answers in words.
Until then the bot shows the closest notes. Inviting other people also needs Cloudflare.

## Privacy

There is no central server: you run all of it yourself. But it uses other services, and they see this:

- **Telegram** sees everything you send to the bot, and its answers.
- **Your server** keeps your messages and a copy of the notes. At Cloudflare, its free AI also looks at your photos, hears
  your voice notes, and gets your questions with the few notes that fit them.
- **Claude** (Anthropic) reads what you save, except private things.
- **Other free AIs** get something only if you add their key.

Start a message with `private` and no AI gets it. If you only say "private" in a voice note, it has to be heard once first.
Photos and recordings are deleted from your notes after 10 days, once their text is in the note. Reply `keep this photo` to
keep one. Your Telegram chat keeps them until you delete them there. The whole list is in [SETUP.md](SETUP.md#who-sees-what).

Never pass on the folder of a second brain that is set up: its file `.env` holds your keys.

## Free AIs

Claude does the thorough reading. Small free AIs answer your questions at any time and take a first look at photos and
voice notes. Cloudflare's comes with the server there. Groq, Z.ai, OpenRouter and Google Gemini can be added, and step in
one after the other: run `node server/setup.mjs` and choose "Add free AIs". They differ in what they do with your data, and
Google may use it and let people read it: [see the table](SETUP.md#more-free-ais).

## Known limits

- Instagram posts with several pictures: only the caption and the first picture are read.
- Whole posts on X need the free `tinyfish` command. Without it, only the first 280 characters are read.
- Files over 20 MB: the message is saved, but Telegram does not hand over the file.
- AI makes mistakes. What it adds from its own knowledge stands under "Added by AI" in the note, so check that.

**Something else may suit you better.** [Engram](https://github.com/mishablank/Engram) does a similar job with a paid
Anthropic API key instead of a Claude plan. [tg2obsidian](https://github.com/dimonier/tg2obsidian) puts Telegram messages
into a vault, and leaves the sorting to you.

## More

- [SETUP.md](SETUP.md): how it works, what the bot understands, updates, backups, and what to do when something stops
- [For other people](docs/for-other-people.md): using somebody else's bot, or inviting somebody to yours
- [server/README.md](server/README.md): how the server works inside

To take it off a PC again: `powershell -ExecutionPolicy Bypass -File evening.ps1 -Remove`, the same with `-Server` if the
server is on it, and delete the program's folder. Your notes stay.

## Help and feedback

Did the setup stop, or is something unclear? [Open an issue](https://github.com/ratsam93/second-brain/issues) and say what
you saw. Please leave out keys and private notes. For a problem with security, see [SECURITY.md](SECURITY.md). To change something yourself, see [CONTRIBUTING.md](CONTRIBUTING.md). A
version for Mac and Linux would help the most people.

## Licence

[MIT](LICENSE): use it, change it and share it, as long as the copyright notice stays with it.
