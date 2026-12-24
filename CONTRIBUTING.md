# Helping with the second brain

Bugs, ideas and small changes are welcome. For anything bigger, open an issue first, so that nobody works for nothing.

## Get it

You need Windows, [Git](https://git-scm.com), Python 3.13 and Node.js 24. Nothing else has to be installed, and you need no
Telegram bot, account or key.

```powershell
git clone https://github.com/ratsam93/second-brain.git
cd second-brain
```

Work in a copy of its own, not in the folder of a second brain that you use.

- `server`: takes the messages and answers questions (JavaScript). [server/README.md](server/README.md) says how it works.
- `brain`: reads and writes the notes on the PC (Python).

## Run the tests

```powershell
npm test --prefix server
python -m unittest
```

The first takes about two minutes, the second several. While you work, run only the file that matters:

```powershell
node --test server/test/people.test.js
python -m unittest tests.test_phone
```

GitHub runs all of them for every pull request. If you change the installer, the setup or the update, it also installs
the whole program on a clean Windows (`.github/workflows/install.yml`). Never run `.github/trial/install.py` on your own PC.

## Try the bot without Telegram

```powershell
node server/dev/local.js
```

This is the real server with a stand-in for Telegram. It forgets everything when you stop it. In a second window, send it a
message as the owner and look at what the bot sent back:

```powershell
$say = @{ message = @{ message_id = 1; chat = @{ id = 7 }; text = "Lens Corner sells good frames" } } | ConvertTo-Json -Depth 5
Invoke-RestMethod http://127.0.0.1:8798/telegram -Method Post -Body $say -Headers @{ "X-Telegram-Bot-Api-Secret-Token" = "test-hook" }
Invoke-RestMethod http://127.0.0.1:8798/sent | ConvertTo-Json -Depth 8
```

Use a new `message_id` for each message.

## What makes a good change

- It does one thing, and says in plain words what is better for the person who uses the bot.
- It has a test that fails without it. Tests use made-up people, shops and keys, never real ones.
- It is as small as it can be, and adds no package unless there is no other way. The server has none at all.
- Nothing private reaches an AI, a log or another person. `server/test/people.isolation.test.js` fails until a new route,
  command, button or table is in it.
- The database only grows: add the next file in `server/migrations`, and never change one that is there.
- What the bot or the program says is short and in everyday words, and says what to do next.
- If it changes what somebody sees or has to do, the pages (`README.md`, `SETUP.md`, `docs`) say so too.

Never put your `.env`, keys, notes or screenshots of your chat into an issue or a pull request. Found a way to get at
somebody's notes or keys? See [SECURITY.md](SECURITY.md). What you send in is under the [MIT licence](LICENSE).
