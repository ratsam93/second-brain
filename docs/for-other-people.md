# Using somebody else's bot

A friend runs this second brain and invited you. You get your own, separate one: your messages, notes and
answers are yours, and nobody else who uses the bot sees them. Commands are for PowerShell.

## What you need

- **Telegram**, and the link from your friend. It works once and for 24 hours.
- To have things read in depth: a **Windows PC of your own** and **your own Claude subscription**. Your friend's
  Claude never reads your things. Without a PC you can still save, search what you saved and ask.

## Start on the phone

1. Open the link and press Start. Read the notice about privacy and press **Agree**. Before that nothing is saved.
2. Send anything: links, photos, voice, files, thoughts. Start a text or a caption with `private` to keep it from
   every AI. Saying it in a voice note is not enough, see [below](#who-can-see-what).
3. Ask with a question mark. `/status` shows what is waiting, `/review` what needs a decision.

After a photo you can write what it is for, and "remember that ..." teaches the bot a rule (`/memory` shows them).
"Remind me to call Raj on Friday at 5" sets a reminder (`/reminders` shows them). Once your
PC is connected, your Claude may ask you something it does not understand, and can look things up for you.

**Photos and recordings are deleted 10 days after you sent them, once your PC has made their note.** The note keeps the text.
Reply `keep this photo` to keep one. Private ones are never deleted.

A day holds 200 saved messages, 30 questions and 10 minutes of speech. After that, go on the next day. Your PC, the app
and your own Claude have a daily limit too, which ordinary use does not reach. The server has room for 5,000 notes of yours.

## Connect your PC

The short way: `install.ps1` in the program's folder does all of this with you, see [README.md](../README.md). Choose
"somebody invited me". The steps by hand:

1. Install the programs, then open a new PowerShell window:

   ```powershell
   winget install --id Git.Git -e
   winget install --id Python.Python.3.13 -e
   winget install --id Gyan.FFmpeg -e
   winget install --id Anthropic.ClaudeCode -e
   winget install --id Obsidian.Obsidian -e
   ```

2. Run `claude` and sign in with your own account.
3. Get the program: `git clone https://github.com/ratsam93/second-brain.git`, then `cd second-brain`.
4. Make an empty folder for your notes, then run `copy .env.example .env` and open the file `.env`. Fill in:
   - `VAULT_DIR`: the full path of that folder
   - `SERVER_URL` and `SERVER_KEY`: send the bot `/connect`. It shows both, the key only once. Copy it, then
     **delete that message from the chat**. Never use a key of your friend.
   - `BACKUP_KEY`: a long random value that you make up. Keep it in your password manager too: without it nobody
     can open your backup.

   Leave the rest empty.
5. `python -m brain tools` gets the video downloader and the speech reader.
6. `python -m brain doctor` checks everything and says what to do. Three things can still need you now: TinyFish,
   which is only for long X posts and can wait, and the Windows job and the last run, which step 7 takes care of.
7. `python -m brain analyze` reads what is waiting. `powershell -ExecutionPolicy Bypass -File evening.ps1` lets
   Windows do that every 10 minutes from now on.
8. Open the folder with your notes in Obsidian.

`python -m brain connect`, `restore-server` and everything in the folder `server` are only for your friend.

**Backup:** once a day your notes become one encrypted file in `.brain\archives`, in the folder with your notes. It is
only on this PC, so copy the newest one to another disk now and then. [SETUP.md](../SETUP.md) says how to get notes back.

**Once a month:** `python -m brain update`. It gets the newest version of the program, renews the helper programs on your
PC and leaves the server alone.

**A new PC, or the key got out:** send `/connect` again. The old key stops at once.

**Invited again,** after you had left or the server was lost: send `/connect` and put the new key into `.env`. Within a day
your PC notices that the server has none of your notes and sends them again. That uses your Claude, and with
many notes it takes a few days. Messages that your PC had not collected are lost, and notes you had archived count again.

## Your own Claude, on any device

Optional. Send the bot `/claude`. It shows a second key once, with which Claude can read your notes and change
nothing. Add it in Claude under Settings, Connectors, Add custom connector, as the bot says. Delete that message too.

## Who can see what

| Who | What |
| --- | --- |
| Other people who use the bot | Nothing of yours |
| Your friend | The bot shows them your name in their list, and nothing you save. But they run the server, so they **could technically read everything on it**, private items too. Only join if you trust them |
| Telegram | Everything you send the bot and its answers, as in any chat with a bot |
| Cloudflare | Keeps your messages, and your notes once your PC sends them. Its AI gets your questions, spoken ones too, with the few notes that fit. It gets the rules you taught the bot too. It never gets private notes, and never looks at your photos |
| Your friend's second server, if they have one | It is for when Cloudflare is down. It knows your Telegram number. Your messages reach it then, but it does not keep or answer them |
| Claude, on your PC | What is read, under your own account. Never private items |

Your friend's own server never answers for you. If Cloudflare is down, you wait: Telegram holds your messages and
sends them later.

Cloudflare's speech model listens to voice notes of up to a minute to find out whether they ask something, even if you
say "private" in them. Type what no AI may get, with the word `private` in front.

## Leave

- `/export` sends you everything the server holds of you, as one file.
- `/deleteme` asks once and then deletes all of it. Cloudflare's 7-day history may keep a copy that long. The notes on your
  PC stay, and so does the chat until you delete it.
- On your PC, `powershell -ExecutionPolicy Bypass -File evening.ps1 -Remove` ends the job.

---

# For the owner of the bot

- **Invite:** send `/invite Name` to the bot and pass on the link it gives you. Use a new one for each person.
- **See and remove:** `/people`. Remove asks once more and then deletes everything that person has on the server. All
  links that nobody has used yet stop working too, so that an older one does not bring them back.
- **Costs:** they share your free Cloudflare allowance, which is why their days are limited. Your Claude
  subscription and your own server are never used for them.
- **Your responsibility:** you hold their things. Be honest that you could read them, and tell them if a key of
  yours leaks: see [If something leaks](if-something-leaks.md).
- **Backups:** yours hold only what is yours. If the server is ever lost, fill the new one
  from your backup first and then invite them again. Their notes are on their own PCs, which send them again.
- **The program:** they get it from GitHub, as in step 3. Never give them your own folder: its file `.env` holds your keys.
- Updating, `python -m brain connect` and the fallback stay with you.
