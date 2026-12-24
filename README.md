# Second brain

Send anything to your own Telegram bot: links, photos, voice notes, files, thoughts. Claude reads it on your PC and files
it as notes in [Obsidian](https://obsidian.md), linked with each other. Ask the bot later and it answers from your notes,
or let Claude itself look things up in them (MCP).

## Set it up with one command

On a Windows PC, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/ratsam93/second-brain/main/install.ps1 | iex
```

It asks before it installs anything, then asks a few questions and does the rest. If it stops, run it again: it goes on
where it was. From a copy that you got with `git clone`, run this in its folder instead:

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1
```

**You need** a Claude subscription for the reading, and Telegram. Everything else is free.

**You choose where the server runs:**

| | Cost | Answers while your PC is off | You need |
| --- | --- | --- | --- |
| **Cloudflare** (recommended) | free | yes | a free Cloudflare account |
| **This PC** | free | no. Telegram keeps what you send for 24 hours, and what is older is lost | nothing |
| **Your own Linux server** | what the server costs | yes | Docker, and a sign-in with an SSH key |

The notes are always ordinary files on your own PC.

Never pass on the folder of a second brain that is set up: its file `.env` holds your keys.

## Free AIs

Claude does the thorough reading. Small free AIs answer your questions at any time and take a first look at photos and voice
notes. Cloudflare's comes with the server there. Groq, Z.ai, OpenRouter and Google Gemini can be added, and step in one
after the other: run `node server/setup.mjs` and choose "Add free AIs". What each of them does with what it gets:
[SETUP.md](SETUP.md#more-free-ais). What you mark `private` never goes to any of them.

## More

- [SETUP.md](SETUP.md): how it works, what the bot understands, updates, backups, and what to do when something stops
- [For other people](docs/for-other-people.md): using somebody else's bot, or inviting somebody to yours
- [server/README.md](server/README.md): how the server works inside

To take it off a PC again: `powershell -ExecutionPolicy Bypass -File evening.ps1 -Remove`, the same with `-Server` if the
server is on it, and delete the program's folder. Your notes stay.

## Licence

[MIT](LICENSE): use it, change it and share it, as long as the copyright notice stays with it.
