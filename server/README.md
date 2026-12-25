# Always-on server

Saves everything you send the Telegram bot, sends a receipt, holds it until the PC collects it,
and answers questions from the knowledge graph while the PC is off. Each item is saved before Telegram is told "ok", so if saving fails, Telegram sends it again.

It runs on Cloudflare's free plan with one database. File storage is optional: without it, files
stay at Telegram and pass through when the PC asks for them. Your own server can stand behind it,
see [Fallback](#fallback-on-your-own-server).

It also runs without Cloudflare, on a PC or a Linux server: `home/main.js` starts the same code on an SQLite file, fetches
the messages from Telegram (`getUpdates`) and starts the hourly and weekly jobs. `python -m brain serve` runs it on a PC,
`home/compose.yml` on a server. `setup.mjs` sets up each of the three by asking questions; the steps under "Go live" are
what it does for Cloudflare.

## Test on the PC

The tests need Node 24 and nothing else. Going live needs `npm install --prefix server` once.

```powershell
npm test --prefix server
```

`python -m unittest` in the main folder also runs the PC side against this server.

`test/people.isolation.test.js` checks that nobody sees or changes what belongs to somebody else. It fails when a new
route, command, button, app call, tool, job or table is not in it yet: add it there.

`test/questions.json` holds fixed questions in English, Hindi and Hinglish on a made-up vault. The tests check
that the right notes are found without a model. To check the real server and its model before and after a
change, keep a file of your own questions outside this folder and run it here:

```powershell
node --env-file=../.env dev/check-answers.mjs C:/path/to/my-questions.json
```

The form of the file is explained at the top of `dev/check-answers.mjs`.

## Go live

You need a free Cloudflare account and a **new** Telegram bot
from [@BotFather](https://t.me/BotFather); a bot already used by Reel Mind cannot be shared.
Run them in this folder.

1. `npx wrangler login` and `npx wrangler d1 create second-brain`. Put the printed ID in
   the main folder's `.env` as `DATABASE_ID`.
2. `node wrangler.mjs d1 migrations apply second-brain --remote` creates the tables.
3. `node wrangler.mjs deploy`. Note the address it prints.
4. Set three secrets. Each command asks for the value, so it never appears in a file or a chat:
   - `npx wrangler secret put TELEGRAM_BOT_TOKEN`: from BotFather
   - `npx wrangler secret put WEBHOOK_SECRET`: a long random value of letters and numbers
   - `npx wrangler secret put PC_KEY`: another one
5. In the main folder's `.env`, set `SERVER_URL` to the address and `SERVER_KEY` to the `PC_KEY` value.
6. Connect Telegram, from the main folder: `python -m brain connect`. This also puts the Browse button
   next to the message field, see [The app inside Telegram](#the-app-inside-telegram).
7. Send the bot any message. It replies with your ID. Store it with
   `npx wrangler secret put OWNER_ID`. Until then nothing is saved.
8. From the main folder, `python -m brain graph` sends your existing notes to the graph.
9. `powershell -ExecutionPolicy Bypass -File evening.ps1` starts the reading by itself: 3 minutes
   after you sign in, then every 10 minutes. Add `-Remove` to undo it.

Cloudflare's free plan allows about 10 ms of processing per request. Answering a question there
took 7 to 19 ms, and nothing was refused. With the fallback below it takes 1 to 5 ms.

## Fallback on your own server

Optional. A small container on a Linux server with Docker does two things:

- It keeps a copy of the graph and answers questions. If it is down, Cloudflare answers.
- It checks Cloudflare every two minutes. After three failures in a row, about six minutes, it
  receives your messages itself. After three good checks it hands back and copies over what it
  saved. The bot tells you both times. Telegram keeps what you send in between.

The free AI model runs at Cloudflare, so while Cloudflare is down you get the closest notes instead
of a worded answer. The server is reached through a Cloudflare Tunnel, a second small container that
connects outwards: no open port, no web server, nothing shared with other projects. So it cannot take
over when Cloudflare's whole network is down. The domain must be in the same Cloudflare account.

1. Copy this folder to the server without `.env` files, for example to `/opt/second-brain`.
2. There, create `.env` (chmod 600) with `PRIMARY_URL` (the Cloudflare address), `PUBLIC_URL` (the
   server's own address), the same `WEBHOOK_SECRET` and `OWNER_ID` as Cloudflare, and `VPS_KEY`: a new
   long random value. Add `TIMEZONE` if you do not live in India. Give Cloudflare the same `VPS_KEY` with
   `npx wrangler secret put VPS_KEY`. This key opens only what the fallback needs: the graph, the model and
   handing back messages. It cannot read your messages and files. `PC_KEY` stays on the PC and at Cloudflare.
3. On the PC, run `node vps/make-tunnel.mjs brain.example.com root@your-server`. It creates the tunnel
   with your `wrangler login` and sends the server a key that can run only this tunnel.
4. In Cloudflare, under the domain's DNS records, add the CNAME it prints, Proxied.
5. On the server, run `vps/set-token.sh`. It asks for the bot token, hides it and starts both containers.
6. Set `VPS_URL` in the main folder's `.env` to the same address as `PUBLIC_URL` and deploy.

For a new key, run `node server/vps/set-key.mjs` on the PC, from the main folder. It makes one, gives it to both
and checks the result. It never shows the key. A fallback from before it had its own key needs this once: it no
longer accepts or uses `PC_KEY`.

It copies the graph at once if the last copy is over ten minutes old, and otherwise waits. Until then
Cloudflare answers.

[Updating](#updating) updates it too. It updates its own database when it starts.
If its address stops working, the bot tells you.

## Updating

Database changes are numbered files in `migrations/`. Never edit one that has been applied; add the next
number, and only add to the database, because the old code goes on working during an update.

`node server/deploy.mjs`, in the main folder on the PC, does the whole update and stops at the first problem:
it refuses code that is not committed, runs both test suites, copies the server's tables into the vault, applies
the new migrations, deploys Cloudflare, sends the committed files to your own server and rebuilds its container
with the newest base image. Then it checks that both report the same version (`x-version` in the answer to `GET /`).
It gets Cloudflare's tool by itself, and needs, in the main `.env`, `DATABASE_ID`, `VPS_URL` and `VPS_SSH`.
`wrangler.jsonc` holds nothing of yours, so use `node server/wrangler.mjs deploy`, never `npx wrangler deploy`.

`python -m brain update` does all of this too, after it got the newest version of the program (only forward, `git merge
--ff-only`), renewed the helper programs on the PC and raised the tunnel's version in `vps/compose.yml`. The PC's job waits
meanwhile, so that it does not meet the old server. If you get new code by hand, turn that job off before:
`Disable-ScheduledTask "Second brain"`, and afterwards `Enable-ScheduledTask "Second brain"`.

## Daily use

- Send anything. Start with a question mark to ask. One line that ends with a question mark is also
  answered at once, and so is a short typed message that starts with a word such as show, find, which,
  how many, batao or dikhao, ends with dikhao or batao, or has kitne in it. If you meant it as a note, press "Save as a note instead". Forwarded
  messages are always saved. Without a question mark, so is a message with a line break, more than 12
  words or a word such as drop, add or replace. With a link, everything is saved. While your own server
  stands in, only a question mark asks, and there is no button.
- After each run you get a card for every new note, or one numbered list when there are more than five.
  To correct a note, reply to its card in plain words: "this is veg", "wrong city, it is Pune". In a list,
  start with the number: "2 this is veg". The reply itself is not saved as a note, unless it has a link or names
  no number. A reply that ends with a question mark asks about that note, and "ok" or "thanks" does nothing.
- "Undo save" under a card archives the note: it is kept, but no longer used, and "Bring it back" returns
  it. "Forget" asks once and then deletes the note, its facts and your message here at once, and the note
  and its file on the PC's next run. Replying "undo", "delete" or "forget" does the same. Older backups and
  Cloudflare's 7-day history keep a copy for a while, and the chat keeps your own message until you delete it.
  Something you save again is added to its older note, and brings it back if it was archived. The buttons are
  then about the whole note, and "Forget" deletes every message it was made from.
- `/status` shows what is waiting, how much was read, what could not be read and how the PC's last run
  went. "Try again" lets the PC read the failed ones once more. `/review` shows what needs a decision,
  and comes by itself on Sunday morning. "Undo" takes back an Archive.
- Ask for a list or a number, such as "show all veg places in Jaipur" or "how many websites did I save last month",
  and you get every match with the total, and how many were left out because their city or food is not known. A long list comes in pages: press "More".
- Go on asking within 10 minutes: "which one is near the station?", "only veg ones?", "what about Mumbai?".
  Or reply in Telegram to any answer. A reply needs a question mark or a word that asks, like any question.
- Ask with a voice note of up to 60 seconds. If the words heard are one clear question, you get them back with
  the answer. Everything else stays a voice note. Cloudflare's speech model listens to short voice notes for
  this as soon as they arrive, before you can add a caption. If you start by saying
  "private", it is heard that once and then kept from every AI. To have no recording heard there at all, put
  `"SPOKEN_QUESTIONS": "off"` in `vars` in `wrangler.jsonc` and deploy.
- The owner's photos (up to 5 MB) and voice notes (up to 1 MB, also long and forwarded ones) are looked at or heard once
  by Cloudflare's free models, so that the receipt says what it is and a search finds it at once. Never anything
  private. Put `"QUICK_LOOK": "off"` in `vars` to switch that off. Photos of other people are not looked at here.
- What you type or say within 3 minutes after a photo, recording, file, place or link, or as a reply to something
  you sent, is added to it if it is about it. Press "No, a separate note" if it is not. The PC therefore gets a
  photo, recording or file only after 3 minutes.
- "Remember that I am vegetarian" or "always put cafes in Work places" teaches a rule. It is not saved as a note.
  `/memory` shows all rules, and "forget that rule" takes the last one away.
- "Remind me to call Raj on Friday at 5" sets a reminder (`src/reminders.js`, the time is read in `src/when.js`). A job that
  runs every minute sends what is due. It is not saved as a note, unless it has a link or a file. Only if the time in the owner's words
  is unclear is the free AI asked for it, never for something private. `/reminders` lists them, at most 200 for each person. While
  your own server stands in for Cloudflare, no reminder comes: what is due comes once Cloudflare works again.
- When the PC cannot tell what you want with something, it asks. Answer or press Skip.
- Photos and recordings are deleted 10 days after they were sent, once their note holds the text. Reply
  "keep this photo" to keep one.
- Reply to a card with "compare these" or "research this" and the PC does that and sends you the result.
- Press "Wrong" under a wrong answer. It is stored with its notes, to improve the answers later.
- To change something, just say it: "Drop Neil Patel from my marketing websites, too basic. Use
  Growth Memo instead". It takes effect on the PC's next run. The old version stays, with dates.
- To teach it a word: "chasma means spectacles".
- `python -m brain analyze` runs the evening job now. `python -m brain ask "..."` asks from the PC.

## The app inside Telegram

Press **Browse** next to the message field of your bot. After an update that brings the app for the first
time, run `python -m brain connect` once to get the button.

- **Search**: words, and filters for kind, city, veg or non-veg, list and time.
- **Lists**: what is in a list now, and what was dropped, when, why and what took its place.
- **To decide**: warnings and questions about your notes, with Keep and Archive.
- In a note: Correct (write what is wrong, the PC changes it on its next run), Archive and Forget.

There is no password. Telegram signs who opened the app, the server checks that and shows each person only their own notes. Whoever is not invited gets nothing. The
signature is Telegram's own, so the bot token alone does not open the app. It counts for 24 hours; after that,
close the app and open it again. While Cloudflare is down, the app does not work.

## Ask your own Claude

Optional. Claude on the web, the PC or the phone can read your notes: search, read a note, read a list with
its history, and see open issues. It cannot change anything, and private things are never in there.

1. On the PC, from the main folder: `node server/claude-key.mjs`. It makes a new key, gives it to your server and
   puts it on your clipboard for step 3, without showing it. For Claude Code on this PC add `--here`, and you are done. Until you do this, the door stays shut.
2. Open [Claude's connectors](https://claude.ai/customize/connectors), then Add, Add custom connector. The address
   is the one of your server with `/mcp` at the end.
3. As sign-in method choose **API key**, paste the value and send it as **Authorization: Bearer**. If the
   dialog has no API key, choose No sign-in and, under Request headers, add `authorization` with the word `Bearer`, a space and the value.
4. In a chat, turn the connector on under **+**, Connectors. It is one connector for all your devices.

This works on every Claude plan ([Anthropic's instructions](https://claude.com/docs/connectors/custom/add-unlisted)).
What Claude reads goes to Anthropic, like anything you type there. To end the access, remove the connector
and run `npx wrangler secret delete MCP_KEY`.

## Other people

Off until you invite someone. A guest saves, asks, corrects and forgets like you, always on their own data only.

- `/invite Ravi` gives you a link for one person. It works for 24 hours and for the first who opens it. They read
  a short privacy notice, and nothing they send is kept before they press Agree.
- `/people` lists them, each with a Remove button. It asks once more and then deletes everything they saved here, and
  all invitations that nobody has used yet.
- A guest sends `/connect` for a key for their own PC, `/claude` for a key for their own Claude, `/export` for all
  their data as one file, and `/deleteme` to delete it all. A new key replaces the old one. Only a hash of it is stored.
- Each guest has 200 messages, 30 questions and 10 minutes of spoken questions a day, so that one person cannot use up
  the free allowance. Their PC, app and Claude may make 3,000 calls and their PC may write about 6,000 things a day, and
  there is room for 5,000 notes of each. The numbers are in `src/people.js`.
- You run the database, so technically you can read what guests save. The privacy notice says so.
- Your Claude subscription and your own server never work for guests: Cloudflare answers their questions. `/pc/connect`,
  `/pc/health`, `/pc/think`, `/pc/import` and `/pc/restore` stay yours.
- Your daily backup holds only your own rows. Each guest's PC backs up theirs.
- You hear nothing about a guest's PC. They get those messages themselves.

While your own server stands in, it knows only the Telegram numbers of your guests and answers their messages with
503. Telegram then keeps each message for up to 24 hours and tries again, at most two minutes apart. It keeps a separate
queue for every chat, so your own messages do not wait
([its source](https://github.com/tdlib/telegram-bot-api/blob/master/telegram-bot-api/WebhookActor.cpp)). A press on a
button is kept for only 150 seconds, so there the guest is told to try again later.

## When something stops

Every hour the server looks for problems. You get one message when a problem starts and one when it is
solved:

- something is waiting and the PC has not collected for 48 hours
- Claude has been signed out, without a usable plan or at its limit for over 6 hours, as far as the PC has seen
- no backup has worked for 3 days (only after the first one)
- your own server has not checked in for 30 minutes
- something has been stuck for over 24 hours although the PC was on
- three or more downloads in a row failed
- Telegram had trouble delivering in the last hour and still holds messages back, or delivers to an unknown address

## When a note changes on the PC

- A note that is read again loses the facts that are no longer in it. They stay in the history, with the
  reason "note corrected". A fact that another note states too stays.
- A note you delete in Obsidian is archived here, and comes back if its file does. If more than a fifth of
  your notes, and more than three, are gone at once, nothing is archived.
- A warning that is gone after a new reading is closed.
- What could not be read is kept with its title, your words, the date and the reason, so it can be found.

## Private and albums

If one picture of an album is private, the whole album is. This also holds when you add "private" later
by editing: the album goes to the PC again, marked private. A new album waits 3 minutes before the PC
gets it, so that a late picture is not missed.

If a note had been made from it, the PC takes that note back and the server deletes it, with its facts
and any topic that nothing else uses. A list change that you made with those words stays, with its reason.

Dates follow `TIMEZONE` in `.env` (India unless changed) and are the day you sent the message.

## How a question is answered

Questions for a list or a number go to the database alone, without a model, and only when every word of
the question is understood: a list you keep, places, companies, lessons or notes, a city, veg or non-veg, and
the time it was saved. A word such as "restaurant" counts the places that mention it, and the
answer says how many do not. All other questions take these steps, for at most 25 seconds in all:

1. A small model gets your question and the topic list, and picks the topics that are meant.
2. Topics are also matched by all their names (Spectacles, glasses, chasma, चश्मा) without a model.
3. The notes of those topics, of linked topics and of matching words are ranked. City and
   veg/non-veg are strict. Archived notes are left out.
4. The small model words the answer from those notes and links to them. If no model answers, you
   get the closest notes instead. Warnings about a note that was used follow in one line. If you asked for
   several things and more notes matched than the six it read, the answer says so.
5. Cloudflare adds up to 15 matching things that are saved but not in a note yet, under "Saved, not
   read yet". What does not fit in one message is counted. This needs no model. Private ones are never
   listed. While Cloudflare is down, this part is missing.

The last 200 questions and answers are kept for follow-ups, and the ones you marked as wrong for longer
(`GET /pc/asked`). An answer is deleted, within the hour at the latest, when a note it was made from is
deleted or made private.

The model is `CHAT_MODEL` in `wrangler.jsonc`, on Cloudflare's free allowance. The secrets
named in `src/providers.js`, such as `GROQ_API_KEY`, add other free AIs behind it: see "More free AIs" in SETUP.md.

## Limits

- Past 400 topics, the model sees only the 400 most used; names and words still match the rest.
- Instagram image posts: caption and first picture only. Send screenshots of the others.
- X posts are read without an account: long posts, articles, pictures and videos. The PC does it with
  the free TinyFish command (`tinyfish`, signed in once); without it, only the first 280 characters.
  Replies and long threads may be cut, and private posts cannot be read. Send screenshots of those.
- Files over 20 MB: the message is saved, but Telegram does not hand over the file.
- Voice questions in Hindi and Hinglish have not been tested on many real recordings yet.
- Other people can use it too, within the daily limits under [Other people](#other-people).
