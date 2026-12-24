# If something leaks

Do the lines for what leaked, in order. If you are not sure what leaked, do all of them.
Type every new value only where a command asks for it, and never in a chat. Keep each one in your
password manager. Run `npx` and `node` commands in the `server` folder on your PC, and
`python -m brain` in the main folder.

| What leaked | What someone could do | What to do |
| --- | --- | --- |
| **Telegram bot token** | Read what you send the bot from then on, write as the bot, and show you a false app that could pass on your sign-in for a day and so read, change and delete your notes | 1. In Telegram, message `@BotFather`, send `/revoke` and choose the bot. The old token stops at once. 2. `npx wrangler secret put TELEGRAM_BOT_TOKEN`. 3. On your own server, run `vps/set-token.sh`. 4. `python -m brain connect`. |
| **PC key** (`PC_KEY`, called `SERVER_KEY` in the PC's `.env`) | Read everything you saved, private items too | 1. Make a new long random value. 2. `npx wrangler secret put PC_KEY`. 3. Put it in `SERVER_KEY` in `.env` on the PC. Your own server does not have this key. |
| **Key of your own server** (`VPS_KEY`) | Read your notes and links and add messages that look like yours, but not read your messages, files or private items | Run `node server/vps/set-key.mjs` on the PC, from the main folder. It gives a new key to both servers. The old one stops at once. |
| **Key for Claude's access** (`MCP_KEY`) | Search and read your notes | 1. Run `node server/claude-key.mjs` on the PC, from the main folder. The old key stops at once and the new one is on your clipboard. 2. In Claude, remove the connector and add it again with the new key. |
| **A key of somebody you invited** (from `/connect` or `/claude`) | With the first, read and change everything that person saved. With the second, read their notes. Nothing of yours or of others | They send the bot `/connect` or `/claude` again. The old key stops at once. The new one goes into `SERVER_KEY` on their PC, or into Claude. |
| **Webhook secret** (`WEBHOOK_SECRET`) | Send messages and press buttons that look like yours, so also change and delete notes | 1. Make a new long random value. 2. `npx wrangler secret put WEBHOOK_SECRET`. 3. Put it in `.env` on your own server and run `docker compose -f vps/compose.yml up -d` there. 4. `python -m brain connect`. |
| **Tunnel key** | Receive the questions meant for your own server | 1. In the Cloudflare dashboard, find the tunnel under Tunnels and delete it. 2. Make a new one with `node vps/make-tunnel.mjs`, as in `server/README.md`. |
| **Backup upload key** (the file in `BACKUP_SSH_KEY`) | Add backups, but not read or delete them | 1. On your own server, delete its line from `~/.ssh/authorized_keys`. 2. Make a new key as in `SETUP.md`. |
| **Backup password** (`BACKUP_KEY`) | Open every backup they have a copy of | 1. Put a new value in `.env`. 2. Once a new backup exists, delete the older ones on your own server and in `.brain\archives`. |
| **Claude login** | Use your Claude plan | On claude.ai, open Settings, then Account, and log out of all devices. Then run `claude` on the PC and sign in. |
| **Cloudflare login** | Read and change the server | 1. Change the password and end the other sessions in your Cloudflare profile. 2. `npx wrangler logout`, then `npx wrangler login`. 3. Replace the bot token, all the keys and the webhook secret as above. |
| **The whole PC, lost or broken into** | All of the above | From another device: Cloudflare first, then the bot token, Claude and GitHub (Settings, then Sessions). Then the other lines. |

Afterwards, send the bot a message and `/status`. Both should be answered.

## Before anything happens

- Turn on two-step login for Telegram, Cloudflare, GitHub and your email.
- Turn on device encryption in Windows and keep its recovery key somewhere other than this PC.
- Run `secure-folders.ps1` for this project's folder and for the vault, so that other accounts on
  the PC cannot read them.
- If you send a password to the bot by mistake, change that password. Deleting the message does not
  remove it from backups.
