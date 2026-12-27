<p align="center">
  <img src="docs/images/banner.svg" width="100%" alt="Second brain. Send anything to your Telegram bot. Claude files it. You just ask. In the drawing, a photo of a menu, a reel, a link, a voice note and a PDF join up as linked notes, and the question Where did I want to take Nina? finds the menu.">
</p>

<p align="center">
  <a href="#install-it"><img src="docs/images/go-install.svg" height="38" alt="Install it"></a>&nbsp;
  <a href="#send-it-something"><img src="docs/images/go-try.svg" height="38" alt="See it work"></a>&nbsp;
  <a href="#how-it-works"><img src="docs/images/go-way.svg" height="38" alt="How it works"></a>&nbsp;
  <a href="#privacy"><img src="docs/images/go-privacy.svg" height="38" alt="Privacy"></a>&nbsp;
  <a href="#questions"><img src="docs/images/go-questions.svg" height="38" alt="Questions"></a>
</p>

<p align="center">
  <a href="https://github.com/ratsam93/second-brain/actions/workflows/tests.yml"><img src="https://github.com/ratsam93/second-brain/actions/workflows/tests.yml/badge.svg?branch=main" alt="Tests"></a>
  <a href="https://github.com/ratsam93/second-brain/actions/workflows/install.yml"><img src="https://github.com/ratsam93/second-brain/actions/workflows/install.yml/badge.svg?branch=main" alt="Trial install"></a>
</p>

Send anything to your own Telegram bot, let Claude file it as linked [Obsidian](https://obsidian.md) notes, and ask for it
any time. The notes are ordinary files on your own PC. If you stop using this, they stay.

> [!IMPORTANT]
> You need a **Windows PC**, **Telegram** and a **paid Claude plan** with Claude Code, such as Pro or Max. The rest is free.

## Send it something

Click a line to see what the bot does with it.

<details open>
<summary>&nbsp;📷&nbsp; <b>A photo of a menu</b>, and weeks later a question</summary>
<br>
<p align="center">
  <img src="docs/images/demo.gif" width="440" alt="A photo of a cafe menu is sent to the bot, with the words: Lunch with Nina when she visits in May. The bot saves it, and Claude files a note with the city, the dishes and those words. Weeks later the question: Where did I want to take Nina for lunch? The bot names the cafe and the note it is in.">
</p>
</details>

<details>
<summary>&nbsp;🎙️&nbsp; <b>A voice note</b> on the way home</summary>
<br>
<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-voice-dark.svg">
  <img src="docs/images/chat-voice-light.svg" width="520" alt="You send a voice note. The bot: Saved your audio. I heard: The hiking trail Omar mentioned starts behind the station in Sintra.">
</picture>
</p>

The words go into a note, linked with everything else about Sintra. You can also ask your questions by voice.
</details>

<details>
<summary>&nbsp;⏰&nbsp; <b>"Remind me to call Raj on Friday at 5"</b></summary>
<br>
<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-reminder-dark.svg">
  <img src="docs/images/chat-reminder-light.svg" width="520" alt="You: remind me to call Raj on Friday at 5. The bot: I'll remind you tomorrow, Friday 25 December, at 5:00 pm: call Raj. On Friday at 5 it writes: Reminder: call Raj, with the buttons Done, In 1 hour and Tomorrow.">
</picture>
</p>

Typed or spoken, in English, Hindi or a mix, and also repeating: "every Monday at 9".
</details>

<details>
<summary>&nbsp;📌&nbsp; <b>A rule</b> for how you want things</summary>
<br>
<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-rule-dark.svg">
  <img src="docs/images/chat-rule-light.svg" width="520" alt="You: always put cafes under Places to eat. The bot: I'll remember: always put cafes under Places to eat, with an Undo button.">
</picture>
</p>

From then on Claude files by it. `/memory` lists your rules.
</details>

<details>
<summary>&nbsp;🔒&nbsp; <b>Something private</b></summary>
<br>
<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-private-dark.svg">
  <img src="docs/images/chat-private-light.svg" width="520" alt="You: private The spare key is with aunt Rosa. The bot: Saved your note privately. No AI will read it.">
</picture>
</p>

Start a message with `private`, and it is only kept.
</details>

<sub>Invented people and places. The bot's fixed phrases are the real ones, the AI's words in the first example are made up.</sub>

## How it works

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/way-dark.svg">
  <img src="docs/images/way-light.svg" width="100%" alt="Telegram, then your server, which saves it at once and answers any time, then your PC, where Claude reads it every 10 minutes, then your notes in Obsidian. A copy of the notes goes back to the server, so that the bot can answer while the PC is off.">
</picture>
</p>

<table>
  <tr><td><b>Reads what you send</b></td><td>Links, what is said in reels and videos, photos, voice notes, PDF and Word files, thoughts</td></tr>
  <tr><td><b>Shows its sources</b></td><td>Facts from the source and what AI added stand apart. Advertising and claims without a source get a warning</td></tr>
  <tr><td><b>Links it</b></td><td>Topics, cities and lists get pages of their own, linked with your notes</td></tr>
  <tr><td><b>Answers from your notes</b></td><td>"Which cafes in Lisbon did I save?" The answer names the notes it used</td></tr>
  <tr><td><b>Takes corrections</b></td><td>Reply "this is veg" to a note's card</td></tr>
  <tr><td><b>Looks things up</b></td><td>Reply "compare these prices": Claude searches the web and adds the result to the note</td></tr>
  <tr><td><b>Works with your own Claude</b></td><td>Over MCP, Claude on the web, PC or phone can search your notes, but not change them</td></tr>
</table>

## Install it

On your Windows PC, open PowerShell and paste this:

```powershell
irm https://raw.githubusercontent.com/ratsam93/second-brain/main/install.ps1 | iex
```

It asks before it installs anything, then asks a few questions, shows you how to make your bot, and does the rest. If it
stops, run it again: it goes on where it was.

<details>
<summary><b>Read the script first</b>, or install from a copy</summary>
<br>

The script is [install.ps1](install.ps1). From a copy that you got with `git clone`, run this in its folder:

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1
```
</details>

<details>
<summary><b>Update it</b> later with one command</summary>
<br>

In the program's folder:

```powershell
python -m brain update
```

It gets the newest version, runs all tests, makes a backup and brings your server up to date. Your notes and `.env` stay as
they are.
</details>

### Where should your server run?

A small server takes your messages and answers you. The setup asks where:

| | Cost | Answers and reminds while your PC is off | You need |
| --- | --- | --- | --- |
| ☁️ **Cloudflare** (recommended) | free | ✅ yes | a free Cloudflare account |
| 💻 **This PC** | free | ❌ no. Telegram keeps what you send for 24 hours, and what is older is lost | nothing |
| 🖥️ **Your own Linux server** | what the server costs | ✅ yes | Docker, and a sign-in with an SSH key |

New things are read in depth only while your PC is on and you are signed in. Without Cloudflare, add a
[free AI](#questions) to get answers in words. Until then the bot shows the closest notes. Inviting other people also needs
Cloudflare.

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

> [!CAUTION]
> Never pass on the folder of a second brain that is set up: its file `.env` holds your keys.

## Questions

<details>
<summary><b>What does it cost?</b></summary>
<br>

The program is free. Claude's reading counts towards the usage limits of your Claude plan. Telegram, the setup at Cloudflare and
the small AIs are free. Only a Linux server of your own costs what it costs.
</details>

<details>
<summary><b>Which free AIs can I add?</b></summary>
<br>

Claude does the thorough reading. Small free AIs answer your questions at any time and take a first look at photos and
voice notes. Cloudflare's comes with the server there. Groq, Z.ai, OpenRouter and Google Gemini can be added, and step in
one after the other: run `node server/setup.mjs` and choose "Add free AIs". They differ in what they do with your data, and
Google may use it and let people read it: [see the table](SETUP.md#more-free-ais).
</details>

<details>
<summary><b>What can it not do?</b></summary>
<br>

- Instagram posts with several pictures: only the caption and the first picture are read.
- Whole posts on X come from FxTwitter, a free public reader that is told only the number of the post. Pictures,
  articles and profiles need the free `tinyfish` command. A profile is saved with its newest five posts and the links
  in them.
- Files over 20 MB: the message is saved, but Telegram does not hand over the file.
- AI makes mistakes. What it adds from its own knowledge stands under "Added by AI" in the note, so check that.
</details>

<details>
<summary><b>Is there a version for Mac or Linux?</b></summary>
<br>

The server runs on Linux already. The part that reads runs on Windows only, so far.
[Help with that](https://github.com/ratsam93/second-brain/issues/4) would be useful to the most people.
</details>

<details>
<summary><b>Is there something that suits me better?</b></summary>
<br>

[Engram](https://github.com/mishablank/Engram) does a similar job with a paid Anthropic API key instead of a Claude plan.
[tg2obsidian](https://github.com/dimonier/tg2obsidian) puts Telegram messages into a vault, and leaves the sorting to you.
</details>

<details>
<summary><b>How do I take it off again?</b></summary>
<br>

In the program's folder, run `powershell -ExecutionPolicy Bypass -File evening.ps1 -Remove`, and the same with `-Server` if
the server is on this PC. Then delete the folder. Your notes stay.
</details>

## More

<table>
  <tr><td>📖 <a href="SETUP.md">SETUP.md</a></td><td>How it works, what the bot understands, backups, and what to do when something stops</td></tr>
  <tr><td>👥 <a href="docs/for-other-people.md">For other people</a></td><td>Using somebody else's bot, or inviting somebody to yours</td></tr>
  <tr><td>⚙️ <a href="server/README.md">server/README.md</a></td><td>How the server works inside</td></tr>
  <tr><td>🛠️ <a href="CONTRIBUTING.md">CONTRIBUTING.md</a></td><td>Changing something yourself. <a href="https://github.com/ratsam93/second-brain/labels/good%20first%20issue">Small first tasks</a> are waiting</td></tr>
  <tr><td>🔑 <a href="SECURITY.md">SECURITY.md</a></td><td>Reporting a problem with security</td></tr>
</table>

**Did the setup stop, or is something unclear?** [Open an issue](https://github.com/ratsam93/second-brain/issues) and say
what you saw. Please leave out keys and private notes.

[MIT licence](LICENSE): use it, change it and share it, as long as the copyright notice stays with it.
