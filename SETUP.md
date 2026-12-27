# Second brain: how it runs and how to keep it running

You send things to one Telegram bot. They are saved at once, read by Claude on your PC, filed as notes
in Obsidian and linked, so that you can ask for them later. Not sure what is wrong? Run
`python -m brain doctor`. It changes nothing and says what to do.

New here? `install.ps1` sets everything up, see [README.md](README.md). Run `node server/setup.mjs` again at any time: it
adds free AIs or connects Claude (MCP), and repairs a setup that stopped half-way.

Commands are for PowerShell, in this project's folder. How the server works inside: [server/README.md](server/README.md).

This page is for the owner of the bot. Were you invited to somebody else's, or do you want to invite somebody?
See [For other people](docs/for-other-people.md).

## What runs where

| Where | What it does | If it stops |
| --- | --- | --- |
| **Cloudflare** (folder `server`) | Takes your Telegram messages, answers questions, tells you when something is wrong | Your own server takes over after about six minutes |
| **Your own server** (`server/vps`) | Words the answers, stands in for Cloudflare, keeps the encrypted backups | Cloudflare goes on alone |
| **This PC** (folder `brain`) | Every 10 minutes: collects, reads with your Claude subscription, writes and links notes. Backs up once a day | Everything waits safely at Cloudflare until the PC is on |

That is with a server at Cloudflare, `SERVER_KIND=cloudflare` in `.env`. The same server can also run without Cloudflare:

- **On this PC** (`pc`): the Windows job "Second brain server" runs it while you are signed in, and starts it again if it
  stops. It fetches your messages from Telegram itself, so nothing on the internet can reach it. While the PC is off or
  asleep the bot is silent. Telegram keeps what you send for 24 hours; what is older then is lost. Its database and log
  are in the folder `data`.
- **On your own Linux server** (`own`): day and night, in `/opt/second-brain`, with Docker. On the server,
  `docker compose -f home/compose.yml logs` shows what it does.

Without Cloudflare there is no AI until you add [a free one](#more-free-ais), nobody else can be invited, and no second
server stands in. The Browse button and Claude on the web or phone need an address on the internet: your own server has
one. For a PC, put one that leads to `127.0.0.1:8799` behind `PUBLIC_URL=` in `.env` and run `python -m brain connect`.

Your notes are ordinary files in the folder `VAULT_DIR` in `.env`. Open it in Obsidian.

## What you can say to the bot

- **After a photo, a voice note or a link**, write or say what it is for, within three minutes or as a reply to it: "save this
  under food, I want to go there". The bot says that it is about the photo. If it is not, press **No, a separate note**.
- **From a link to a video**, it reads what is said, the title and the caption. Only if hardly anything is said does it look at the
  pictures. Where someone talks while a list stands only on the screen, the note says so: send screenshots of what matters.
  A video *file* that you send is always looked at too.
- **It asks if it does not understand.** Press **Answer** and type or speak, or press **Skip** and it saves its best guess.
  The question comes from Claude, so when your PC is on. `/review` shows open questions again.
- **It may ask what something is for.** If you send a photo or a link without a word, its card can hold a question, at most
  three a day. The note is filed either way. Reply to the card, and your reason goes into the note.
- **It adds a little background** to a note when it knows something useful, under "Added by AI". Check that before you rely on it.
- **It remembers what you teach it:** "remember that I am vegetarian", "always put cafes under Places to eat". Answers can
  teach it too. Every rule comes with **Undo**. `/memory` lists them, and they stand in the page
  `What I know about you.md` in the vault, where you can change, add or remove lines.
- **It reminds you**, also while your PC is off if the server is on Cloudflare or your own server. Write or say "remind me to
  call Raj on Friday at 5", "remind me every Monday at 9 to water the plants" or "kal subah 9 baje yaad dilana". The bot says
  back when it will write to you, so look at that time. The reminder has the buttons **Done**, **In 1 hour** and
  **Tomorrow**, or reply "Friday at 6". Reply "remind me about this tomorrow" to a photo or a card to get back to it.
  Without a time it asks for one. `/reminders` shows what is waiting, with a button to cancel each. It may come up to a
  minute late.
- **More than saving:** reply to a card or a photo with "compare these prices" or "find which of these hire in India".
  Claude looks it up on the web on your PC, sends you the result and adds it to the note: at most 3 in a run, 10 a day.

## Photos and recordings are deleted after 10 days

Their notes stay, with all the text that was in the photo or said in the recording. The file goes from the vault and
Cloudflare forgets where it is. The note then says "Photo removed on ...". Your Telegram chat keeps them until you
delete them there. **To keep one, reply `keep this photo` to it or to its card.** What is never deleted: private ones, ones
that were not read yet or wait for your answer, recordings in which nothing was heard, videos and documents.
After that, Claude cannot look at the photo again, so correct mistakes within the 10 days.

## Segments

A segment says what a note is for, such as Jobs or Food. You choose them in `My segments.md` in the vault, with at
most two levels. After reading, Claude puts each note into one of them, and never makes up a new one. What fits
nowhere is under Unsorted. The page of each segment is in the folder `Segments`, and Home shows them all with their
numbers. Change the list, and the notes whose segment is gone are sorted again. A segment that you set yourself in
the property `segment` stays, as long as it is on the list. The files never move. If you delete `My segments.md`,
nothing is sorted any more. A run sorts at most 200 notes. Private notes are never sorted, because no AI may see them.

## Who sees what

| | Your messages | Files and pictures | Notes | Private items |
| --- | --- | --- | --- | --- |
| Telegram | yes | yes | short texts and answers | yes, you sent them there |
| Cloudflare | yes | passes them on. Its free AI looks at your photos and hears your voice notes once | yes | keeps them, shows them to no AI |
| The small free AI at Cloudflare | your questions, your rules, and what you write right after a photo | photos up to 5 MB, voice notes up to 1 MB | the few that fit the question | never |
| Groq, Z.ai, OpenRouter or Google, only if you add their key | the same, when Cloudflare's AI does not answer | the same | the few that fit the question | never |
| Your own server | your question; messages only while it stands in | no | a copy | not in its copy of the notes |
| Claude, on your PC | yes | yes | yes | never |
| Websites that Claude opens for work you ask for | its search words, made from your request and that one note | no | no | never |
| The backup on your own server | all of it, encrypted, but not the photos and recordings that will be deleted. Only `BACKUP_KEY` opens it | | | |

To switch the look at photos and voice notes off, see `QUICK_LOOK` in [server/README.md](server/README.md).

Start a message with `private` to keep it from every AI. If you make something private later by editing
the message, its notes leave the vault; a copy stays in `.brain\removed` and in older backups. What was
already read before that cannot be taken back.

People you invite see nothing of yours, and the bot shows you nothing of theirs. You run the server, so you
could read what they keep there. The bot tells them so before they agree.

Only your own words change a list: what you type or say yourself. A screenshot, web page or forwarded
message can only lead to a question in `/review`.

## More free AIs

Answers, the look at photos and the hearing of voice notes use Cloudflare's free AI. If it fails or its free day is used up,
others can step in, one after the other in this order. Each is off until you add its key. Without any you then get the
closest notes instead of an answer. A server without Cloudflare uses only these.

| | Can | What it says about your data (December 2026) |
| --- | --- | --- |
| [Groq](https://console.groq.com/keys) | answers, photos, voice notes. About 100 a day for each of its models | USA. Keeps nothing by default, may log for up to 30 days to look into errors or abuse; you can switch that off in its Data Controls |
| [Z.ai](https://z.ai/manage-apikey/apikey-list) | answers, photos. Shows its limits after you sign in | A Chinese company that says it handles this in Singapore. Does not train on it, except for safety |
| [OpenRouter](https://openrouter.ai/settings/keys) | answers. 50 a day | Passes your question on to other companies. Here only to those that say they keep nothing |
| [Google Gemini](https://aistudio.google.com/api-keys) | answers, photos. About 500 a day | **Uses what it gets for free to improve its products, and people there may read it.** Leave it out if that matters to you |

1. Make a free account at one of them and create a key.
2. In the folder of this program, open `.env` and put the key behind its name, such as `GROQ_API_KEY=`.
3. Run `node server/ai-key.mjs`. It checks the keys and gives them to your server, and to the one behind it.

`node server/setup.mjs` does all three steps with you. An empty line and step 3 switch one off again. Private items, and
people you invited, never go there. A voice note that only says "private" out loud has to be heard first, by one of them.

Not in the list, because they have no lasting free offer (December 2026): Grok by xAI, Mistral, Cerebras, Hugging Face and
GitHub Models.

## Update

Once a month, or when you want what is new, run this in the program's folder:

```powershell
python -m brain update
```

It gets the newest version of the program, renews ffmpeg, the video downloader, the speech reader and what your own server
is built on, and brings your server up to date, wherever it is. Before anything goes live it runs all tests and makes a
backup. The job that reads waits while it runs. If the new version is refused before it is live, the program goes back to
the one before by itself. If it stops later, it says why, and you can run it again.

- It never touches `.env` or your notes. If you changed the program yourself, it stops and leaves your changes as they are.
- For a server at Cloudflare it needs `DATABASE_ID` in `.env`, and with a server of your own behind it `VPS_URL` and `VPS_SSH`.
- Only the server, after a change or commit of your own: `node server/deploy.mjs`. It refuses code that is not committed.

## When something stops

The bot tells you by itself when the PC, Claude, the backup or your own server has stopped. `/status`
shows the last run.

| What you notice | What to do |
| --- | --- |
| Anything unclear | `python -m brain doctor` |
| "Node.js" needs you (bot owners only) | Install Node.js 24 or newer: `winget install --id OpenJS.NodeJS.LTS -e` |
| "Claude is signed out" | Run `claude` and sign in |
| "Claude does not accept the plan" | Look at your plan and payment at https://claude.ai/settings/billing. To use another account, run `claude auth login` |
| "Claude's usage limit is used up" | Nothing. It goes on when the limit resets |
| Nothing is read | Switch the PC on and sign in to Windows. Then the doctor |
| The bot does not answer at all | `python -m brain connect` (only the owner of the bot), then the doctor |
| Downloads fail in a row | `python -m brain update` |
| Something could not be read | Send `/status` and press "Try again". If that does not help, send a screenshot |
| "Many notes are missing" | If you did not delete them: see "Get notes back" |
| A key or password got out | [If something leaks](docs/if-something-leaks.md) |

A link that is busy is tried for three days, anything else three times. Nothing is thrown away. The log is
`.brain\analyze.log` in the vault.

A note that you delete in Obsidian is no longer used in answers after the next run. If more than a fifth
is gone at once, nothing changes and the bot asks.

## Get notes back

Copy a `.sbk` file from your own server (`/opt/second-brain-backups`) or from `.brain\archives`. With the
same `BACKUP_KEY` in `.env`, unpack it into a new, empty folder:

```powershell
python -m brain restore "C:\path\daily-2026-12-23.1.sbk" "C:\path\new-vault"
```

Take single files from there, or set `VAULT_DIR` to it. The server's own data is inside too. Only for a
**new, empty** server, before Telegram is connected to it and before you invite anybody:

```powershell
python -m brain restore-server "C:\path\new-vault\.brain\backups\server-2026-12-23.json"
```

It holds only what is yours, not what people you invited have saved.

If a table on the server shrank a lot overnight, the backup is reported as failed and the older files stay.
If the smaller number is right, move the older `server-` files out of `.brain\backups`.

## Rebuild this PC

1. Install the programs, then open a new PowerShell window:

   ```powershell
   winget install --id Git.Git -e
   winget install --id Python.Python.3.13 -e
   winget install --id OpenJS.NodeJS.LTS -e
   winget install --id Gyan.FFmpeg -e
   winget install --id Anthropic.ClaudeCode -e
   winget install --id Obsidian.Obsidian -e
   ```

2. Run `claude` and sign in. For the pictures of X posts, and for X profiles, also install the command `tinyfish` and sign in.
3. Get the program: `git clone https://github.com/ratsam93/second-brain.git`, then `cd second-brain`.
4. `copy .env.example .env` and fill it in from your password manager. The file explains every line.
   So keep a copy of the whole `.env` there: it also holds `DATABASE_ID` and `VPS_URL`, which are nowhere else.
5. Get your notes back as above, and set `VAULT_DIR` to that folder.
6. `python -m brain tools`, and `npm install --prefix server` for updates.
7. `python -m brain doctor`, and do what it says.
8. `powershell -ExecutionPolicy Bypass -File evening.ps1` starts the job: 3 minutes after you sign in and
   every 10 minutes. `-Remove` undoes it.
9. Keep other accounts on the PC out, once for this folder and once for the vault. Without `-WhatIf` it is done:
   `powershell -ExecutionPolicy Bypass -File secure-folders.ps1 -Folder "C:\path\to\vault" -WhatIf`

A new server at Cloudflare or a new one of your own: [server/README.md](server/README.md).

## Backups to your own server

Once a day the whole vault, with a copy of the server's data, becomes one encrypted file. Your own server
keeps the last 14 days and 6 months. **Keep `BACKUP_KEY` in your password manager too. Without it nobody can
open a backup, not even you.** To set it up:

1. Make a key only for this: `ssh-keygen -t ed25519 -N '""' -f "$HOME\.ssh\second-brain-backup"`
2. On the server, add one line to `~/.ssh/authorized_keys`, ending with the text of `second-brain-backup.pub`:
   `command="/opt/second-brain/vps/receive-backup.sh /opt/second-brain-backups",restrict ssh-ed25519 AAAA...`
   That key can add a backup, and cannot read or delete one.
3. Connect once: `ssh -i "$HOME\.ssh\second-brain-backup" user@host`. It answers "This key can only send a backup."
4. In `.env`, set `BACKUP_SSH` to `user@host` and `BACKUP_SSH_KEY` to the full path of the key file.
