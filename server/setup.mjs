// node server/setup.mjs   Sets up a second brain from nothing, by asking a few questions. install.ps1 starts it.
// Run it again at any time: it goes on where it stopped, or offers what can be added later.
import { spawn } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { lookup } from "node:dns/promises";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { aiKey, looksRight, models } from "./ai-key.mjs";
import { claudeKey } from "./claude-key.mjs";
import { CONFIG, ENV_FILE, FOLDER, HOST, SERVER, WRANGLER, giveSecrets, readEnv, real, sendFiles, settings, writeConfig, writeEnv } from "./deploy.mjs";
import { PROVIDERS } from "./src/providers.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const secret = () => randomBytes(32).toString("hex");
const PORT = 8799;

/* What it does to the world. A test puts its own in place of these. */

// One line from the keyboard. `hidden`: shows stars, for keys. What was pasted after the end of the line is kept for
// the next question.
let pending = "", ended = false;
export function line(question, { hidden } = {}, stdin = process.stdin, out = process.stdout) {
  const stopped = () => new Error("Stopped. Run this again to go on.");
  out.write(question);
  return new Promise((resolve, reject) => {
    let typed = "";
    const tty = stdin.isTTY;
    const end = (settle, value) => {
      if (tty) stdin.setRawMode(false);
      stdin.off("data", read).off("end", closed).pause();
      out.write("\n");
      settle(value);
    };
    const closed = () => { ended = true; end(typed ? resolve : reject, typed ? typed.trim() : stopped()); };
    // True once the line is complete.
    const take = (data) => {
      const text = [...String(data).replace(/\x1b(\[[0-9;?]*[ -/]*[@-~]|.)/g, "")]; // arrows and the marks around pasted text
      for (const [at, c] of text.entries()) {
        if (c === "\r" || c === "\n") {
          pending = text.slice(at + (c === "\r" && text[at + 1] === "\n" ? 2 : 1)).join("");
          end(resolve, typed.trim());
          return true;
        }
        if (c === "\x03") {
          end(reject, stopped());
          return true;
        }
        if (c === "\x7f" || c === "\b") {
          if (typed && tty) out.write("\b \b");
          typed = typed.slice(0, -1);
        } else if (c >= " ") {
          typed += c;
          if (tty) out.write(hidden ? "*" : c);
        }
      }
      return false;
    };
    const read = (data) => { take(data); };
    if (tty) stdin.setRawMode(true);
    const before = pending;
    pending = "";
    if (take(before)) return;
    if (ended || stdin.readableEnded || stdin.destroyed) return closed();
    stdin.on("data", read).on("end", closed).resume();
  });
}

const world = {
  ...real, line, models, say: (text = "") => console.log(text),
  // A program that talks to the person itself, such as a sign-in.
  show: (program, args, { cwd = ROOT } = {}) => new Promise((resolve) => {
    spawn(program, args, { cwd, stdio: "inherit" }).on("error", () => resolve(false)).on("close", (code) => resolve(code === 0));
  }),
  bot: async (token, method, body = {}, ms = 30000) => {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", signal: AbortSignal.timeout(ms),
      headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return response.json();
  },
  ip: async (name) => (await lookup(name, 4)).address,
};

export async function setup(w = world) {
  const { say } = w;
  // PowerShell finds `claude` whichever way it was installed.
  const claude = (words) => w.show("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `$ErrorActionPreference = "Stop"; claude ${words}; exit $LASTEXITCODE`]);
  const python = (...args) => w.show("python", ["-m", "brain", ...args]);
  const need = async (problem, ...command) => {
    const done = await w.run(...command);
    if (!done.ok) throw new Error(`${problem}\n\n${done.all.slice(-2000)}`);
    return String(done.out);
  };
  // Asks until the answer is usable. `check` returns what to take, or throws what is wrong with it.
  const ask = async (question, check = (x) => x, options) => {
    for (;;) {
      const said = await w.line(question, options);
      try {
        return await check(said);
      } catch (error) {
        say(`  ${error.message}`);
      }
    }
  };
  const choose = (question, most) => ask(question, (said) => {
    if (!/^\d$/.test(said) || said < 1 || said > most) throw new Error(`Please type a number from 1 to ${most}.`);
    return Number(said);
  });
  const yes = (question) => ask(`${question} [Y/n] `, (said) => {
    if (!/^(y|yes|n|no|)$/i.test(said)) throw new Error("Please type y or n.");
    return !/^n/i.test(said);
  });
  const store = (values) => writeEnv(values, w.envFile);
  const stored = () => readEnv(w.envFile);

  /* The questions */

  async function askFolder() {
    const usual = stored().VAULT_DIR || join(homedir(), "Second brain");
    const folder = await ask(`\nThe folder for your notes. Press Enter for ${usual}\n> `, (said) => {
      const path = said.replace(/^["']|["']$/g, "") || usual;
      if (!isAbsolute(path)) throw new Error("Please give the whole path, such as C:\\Users\\Ravi\\Second brain");
      mkdirSync(path, { recursive: true });
      return path;
    });
    // The password of the backups. Whoever has none yet gets one, because it cannot be added to an old backup.
    store({ VAULT_DIR: folder, ...(!stored().BACKUP_KEY && { BACKUP_KEY: secret() }) });
  }

  async function askBot() {
    if (stored().TELEGRAM_BOT_TOKEN && stored().OWNER_ID) return stored().TELEGRAM_BOT_TOKEN;
    say("\nYour own Telegram bot. In Telegram, open https://t.me/BotFather, send /newbot and answer its two questions.");
    say("It gives you a long token. Paste it here. It stays on this computer and your server, and you will not see it as you paste.");
    let name;
    const token = await ask("Token: ", async (said) => {
      if (!/^\d{5,}:[\w-]{30,}$/.test(said)) throw new Error("That does not look like a token. It is a number, a colon and a long text.");
      const me = await w.bot(said, "getMe").catch(() => { throw new Error("Telegram cannot be reached. Check the internet connection."); });
      if (!me.ok) throw new Error("Telegram does not know this token. Copy it again.");
      const hook = await w.bot(said, "getWebhookInfo");
      if (hook.result?.url) throw new Error(`@${me.result.username} is in use already: its messages go to ${new URL(hook.result.url).host}. Please make a new bot.`);
      name = me.result.username;
      return said;
    }, { hidden: true });

    // Whoever sends this code is the owner. Nobody else knows it.
    const code = String(randomInt(100000, 1000000));
    say(`\nNow the bot has to know you. Open https://t.me/${name}?start=${code} and press Start,`);
    say(`or send the bot this number: ${code}`);
    let offset = 0;
    for (let n = 0; ; n++) {
      if (n === 60) throw new Error("No message came from you. Run this again.");
      const got = await w.bot(token, "getUpdates", { offset, timeout: 20, allowed_updates: ["message"] }, 40000).catch(() => null);
      if (!got?.ok) await w.wait(3000);
      const updates = got?.result ?? [];
      const mine = updates.find((u) => u.message?.chat.type === "private" && u.message.text?.trim().split(/\s+/).at(-1) === code);
      if (updates.length) offset = updates.at(-1).update_id + 1;
      if (!mine) continue;
      await w.bot(token, "getUpdates", { offset, timeout: 0 }).catch(() => {}); // so that the code is not saved as a note
      store({ TELEGRAM_BOT_TOKEN: token, OWNER_ID: String(mine.message.from.id) });
      say(`  Hello ${mine.message.from.first_name ?? ""}. The bot listens to you alone.`);
      return token;
    }
  }

  async function askKeys(kind) {
    say("\nFree AIs. They word the answers to your questions, look at photos and hear voice notes, also while Claude is not running.");
    say(kind === "cloudflare" ? "Cloudflare's is there already. These step in when it fails or its free day is used up. All are optional."
      : "Without any, a question gets you the closest notes instead of an answer. One is enough to begin with, and more can follow later.");
    say("Each needs a free account of your own. Paste its key, or press Enter to leave it out.");
    for (const p of PROVIDERS) {
      if (stored()[p.key]) { say(`\n${p.name}: has a key already.`); continue; }
      say(`\n${p.name}: ${p.about}\n  Get a key: ${p.get}`);
      const key = await ask("  Key: ", async (said) => {
        if (!said) return "";
        if (!looksRight(said)) throw new Error("That does not look like a key. Copy it again.");
        const there = await w.models(p, said).catch(() => { throw new Error(`${p.name} cannot be asked right now. Try again, or press Enter to leave it out.`); });
        if (!there) throw new Error(`${p.name} does not accept this key. Copy it again.`);
        return said;
      }, { hidden: true });
      if (key) store({ [p.key]: key });
    }
  }
  const keysGiven = () => Object.fromEntries(PROVIDERS.map((p) => [p.key, stored()[p.key]]).filter(([, key]) => key));

  /* The three places for the server */

  async function atCloudflare(token) {
    // npm writes this file last, so without it an installation stopped half-way.
    if (!existsSync(join(SERVER, "node_modules", ".package-lock.json"))) {
      say("\nGetting Cloudflare's tool ...");
      await need("Cloudflare's tool could not be installed.", process.execPath, [w.npm(), "ci", "--prefix", "server", "--no-fund", "--no-audit"]);
    }
    const wrangler = (...args) => [process.execPath, [WRANGLER, ...args], { cwd: SERVER }];
    let who = await w.run(...wrangler("whoami", "--json"));
    if (!who.ok) {
      say("\nYour browser opens now. Sign in at Cloudflare, or make a free account there, and press Allow.");
      if (!await w.show(...wrangler("login"))) throw new Error("The sign-in at Cloudflare did not work. Run this again.");
      who = await w.run(...wrangler("whoami", "--json"));
    }
    const accounts = JSON.parse(String(who.out).match(/\{[^]*\}/)?.[0] ?? "{}").accounts ?? [];
    if (accounts.length > 1 && !stored().CLOUDFLARE_ACCOUNT_ID) {
      say("\nYour sign-in opens more than one Cloudflare account. Which one is for the second brain?\n");
      accounts.slice(0, 9).forEach((a, i) => say(`  ${i + 1}  ${a.name}`));
      store({ CLOUDFLARE_ACCOUNT_ID: accounts[await choose("> ", Math.min(accounts.length, 9)) - 1].id });
    }
    say("\nMaking the database ...");
    const databases = async () => JSON.parse(await need("Cloudflare does not show its databases.", ...wrangler("d1", "list", "--json")));
    let base = (await databases()).find((d) => d.name === "second-brain");
    // "new" stands there from before it is made until its number is known, so that a run that stopped can go on.
    if (base && !["new", base.uuid].includes(stored().DATABASE_ID)) {
      throw new Error("This Cloudflare account has a second brain already, and nothing of it was changed. To use it on this PC, "
        + "put its SERVER_URL, SERVER_KEY and DATABASE_ID into .env (see \"Rebuild this PC\" in SETUP.md).");
    }
    if (!base) {
      store({ DATABASE_ID: "new" });
      await need("The database could not be made.", ...wrangler("d1", "create", "second-brain"));
      base = (await databases()).find((d) => d.name === "second-brain");
      if (!base) throw new Error("Cloudflare made the database but does not show it yet. Run this again.");
    }
    store({ DATABASE_ID: base.uuid });
    w.writeConfig({ database: base.uuid, timezone: stored().TIMEZONE });
    await need("The tables could not be made.", ...wrangler("d1", "migrations", "apply", "second-brain", "--remote", "--config", CONFIG));

    say("Putting the server online ...");
    const now = (await need("git does not work here.", "git", ["rev-parse", "--short", "HEAD"])).trim();
    let address;
    while (!address) {
      const done = await w.run(...wrangler("deploy", "--var", `VERSION:${now}`, "--config", CONFIG));
      address = done.ok && done.all.match(/https:\/\/[\w.-]+\.workers\.dev/)?.[0];
      if (address) break;
      if (!/workers\.dev subdomain/i.test(done.all)) throw new Error(`The server could not be put online.\n\n${done.all.slice(-2000)}`);
      say("\nA new Cloudflare account first needs a name for its addresses. Open https://dash.cloudflare.com, then Workers & Pages,");
      await w.line("and choose one there. Then press Enter here. ");
    }
    const key = stored().SERVER_KEY || secret();
    store({ SERVER_KEY: key });
    say("Giving it its keys ...");
    await giveSecrets({ kind: "cloudflare" }, { TELEGRAM_BOT_TOKEN: token, WEBHOOK_SECRET: secret(), PC_KEY: key,
      OWNER_ID: stored().OWNER_ID, ...keysGiven() }, say, w);
    return address;
  }

  async function onThisPc() {
    store({ SERVER_KEY: stored().SERVER_KEY || secret() });
    say("\nStarting the server on this PC, and with every sign-in from now on ...");
    await need("Windows did not take the job.", "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(ROOT, "evening.ps1"), "-Server"]);
    return `http://127.0.0.1:${PORT}`;
  }

  async function askServer() {
    say("\nYour Linux server needs Docker, and this PC has to sign in to it with an SSH key, without a password.");
    const host = await ask("How do you sign in to it? Such as root@203.0.113.5\n> ", async (said) => {
      if (!HOST.test(said)) throw new Error("It has to look like root@203.0.113.5");
      const ssh = (command) => w.run("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "StrictHostKeyChecking=accept-new", said, command]);
      const first = await ssh("true");
      if (!first.ok) throw new Error(`This PC cannot sign in there: ${first.all.trim().split("\n").at(-1).slice(0, 200)}`);
      if (!(await ssh("docker compose version")).ok) throw new Error("Docker with Compose is missing there. See https://docs.docker.com/engine/install");
      if (stored().VPS_SSH !== said && (await ssh(`test -e ${FOLDER}/.env`)).ok) throw new Error(`There is a second brain on that server already, in ${FOLDER}. Nothing was changed.`);
      if (!(await ssh(`mkdir -p ${FOLDER} && test -w ${FOLDER}`)).ok) throw new Error(`This user may not write to ${FOLDER} there. Sign in as root, or make that folder theirs.`);
      return said;
    });
    const used = String((await w.run("ssh", ["-o", "BatchMode=yes", host, "ss -ltnH 2>/dev/null | awk '{print $4}'; docker ps --format '{{.Names}}'"])).out);
    // Its own web server, from an earlier try, may hold them.
    const taken = /:(80|443)\s/.test(used) && !/^second-brain-web$/m.test(used);
    const usual = taken ? "" : `${(await w.ip(host.split("@")[1])).replaceAll(".", "-")}.sslip.io`;
    say(taken ? "\nThat server has a web server already, and it stays as it is. You need an address for the second brain in it, such as brain.example.com."
      : "\nThe address of the second brain, such as brain.example.com. Its DNS has to lead to that server.");
    if (usual) say(`Without a domain press Enter. Then it is ${usual}, a free name that leads to your server's number.`);
    const domain = await ask("> ", (said) => {
      const name = (said || usual).toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name)) throw new Error("Please give an address such as brain.example.com");
      return name;
    });
    return { host, domain, taken };
  }

  async function onOwnServer({ host, domain, taken }, token) {
    const key = stored().SERVER_KEY || secret();
    store({ VPS_SSH: host, SERVER_KEY: key });
    say("\nSending the program and its keys to your server ...");
    const lines = { TELEGRAM_BOT_TOKEN: token, OWNER_ID: stored().OWNER_ID, PC_KEY: key, PUBLIC_URL: `https://${domain}`, TIMEZONE: stored().TIMEZONE,
      ADDRESS: domain, COMPOSE_PROFILES: taken ? "" : "web", ...keysGiven() };
    await need("The keys did not reach your server.", "ssh", ["-o", "BatchMode=yes", host, `set -e; cd ${FOLDER}; umask 077; cat > .env.new; mv .env.new .env; mkdir -p home; ln -sf ../.env home/.env`],
      { input: Object.entries(lines).map(([k, v]) => `${k}=${v ?? ""}\n`).join("") });
    const now = (await need("git does not work here.", "git", ["rev-parse", "--short", "HEAD"])).trim();
    await sendFiles({ host, kind: "own" }, now, need, "The server did not start.");
    if (taken) {
      say(`\nNow tell the web server there to pass ${domain} on to 127.0.0.1:${PORT}. For Caddy it is this:\n\n  ${domain} {\n    reverse_proxy 127.0.0.1:${PORT}\n  }\n`);
      await w.line("Press Enter when that is done. ");
    }
    return `https://${domain}`;
  }

  async function answers(url, tries = 60) {
    say(`Waiting for ${url} ...`);
    for (let n = 0; (await w.version(url).catch(() => null)) === null; n++) {
      if (n === tries) throw new Error(`${url} does not answer. Run this again. If it stays so, see "When something stops" in SETUP.md.`);
      await w.wait(5000);
    }
  }

  /* Everything after the server. Safe to run again. */

  async function finish(owner) {
    await answers(stored().SERVER_URL);
    if (owner && !await python("connect")) throw new Error("Telegram could not be connected. Run this again.");
    if (!await claude("auth status")) {
      say("\nYour browser opens now. Sign in with your Claude account: Claude reads what you save, on this PC.");
      if (!await claude("auth login")) say("Claude is not signed in yet. Run `claude` later and sign in. Until then everything waits safely.");
    }
    say("\nGetting the video downloader and the speech reader. This takes a few minutes ...");
    if (!await python("tools")) say("That did not work. Run later: python -m brain tools");
    await need("Windows did not take the job that reads.", "powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(ROOT, "evening.ps1")]);
    if (owner && await yes("\nMay Claude Code on this PC read your notes, so that you can ask it about them (MCP)? It cannot change anything.")) await toClaude(true);
    say("\nReading what is waiting, and making the first backup ...");
    await python("analyze");
    say("\nA last look at everything:\n");
    await python("doctor");
    say(`\nReady. Send your bot a link, a photo or a thought. Your notes: ${stored().VAULT_DIR}`);
    say("Open that folder in Obsidian (https://obsidian.md) to browse them.");
    say("Important: copy the line BACKUP_KEY of the file .env into your password manager. Without it no backup can be opened.");
  }

  const toClaude = (here) => claudeKey(w.settings(), say, w.claude, here).catch((error) => say(`\n${error.message}`));

  async function later() {
    say("\nThis PC is set up already. What would you like to do?\n");
    say("  1  Finish or repair the setup\n  2  Add free AIs\n  3  Let Claude Code on this PC read my notes (MCP)");
    say("  4  Let Claude on the web and phone read my notes (MCP)\n  5  Check that all is well\n  6  Nothing");
    say("  7  Get the newest version");
    const wish = await choose("> ", 7), guest = stored().SERVER_KIND === "guest";
    if (guest && [2, 3, 4].includes(wish)) return say("The owner of the bot decides about AIs. For your own Claude, send the bot /claude.");
    if (wish === 1) await finish(!guest);
    if (wish === 2) {
      await askKeys(w.settings().kind);
      await aiKey(w.settings(), say, w);
    }
    if (wish === 3 || wish === 4) await toClaude(wish === 3);
    if (wish === 5) await python("doctor");
    if (wish === 7) await python("update");
  }

  say("Second brain: setup\n===================");
  // The jobs of Windows exist once. A second copy would take them away from the first.
  const jobs = await w.run("powershell.exe", ["-NoProfile", "-Command",
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-ScheduledTask -TaskName 'Second brain', 'Second brain server' -ErrorAction SilentlyContinue | ForEach-Object { $_.Actions[0].WorkingDirectory }; exit 0"]);
  const same = (path) => path.trim().replace(/[\\/]+$/, "").toLowerCase();
  const other = String(jobs.out).split("\n").find((path) => path.trim() && same(path) !== same(w.root ?? ROOT));
  if (other) throw new Error(`This PC has a second brain already, in ${other.trim()}. Nothing was changed. To add something to it, run there: node server/setup.mjs`);
  if (!existsSync(w.envFile ?? ENV_FILE)) copyFileSync(join(ROOT, ".env.example"), w.envFile ?? ENV_FILE);
  if (stored().SERVER_URL && stored().SERVER_KEY) return later();

  say("\nWhere should your server run? It takes what you send to your bot, day and night, and answers your questions.\n");
  say("  1  At Cloudflare (recommended). Free, and it answers while this PC is off. You need a free account.");
  say("  2  On this PC. Nothing else is needed. The bot answers only while this PC is on; what you send meanwhile waits");
  say("     at Telegram for up to 24 hours and is lost after that.");
  say("  3  On a Linux server of your own, with Docker.");
  say("  4  Nowhere: somebody invited me to theirs.");
  const kind = ["cloudflare", "pc", "own", "guest"][await choose("\n> ", 4) - 1];
  const git = ["cloudflare", "own"].includes(kind) ? await w.run("git", ["rev-parse", "--short", "HEAD"]) : { ok: true };
  if (!git.ok && String(git.all).includes("dubious ownership")) {
    throw new Error(`Git does not trust this folder, because it seems to belong to somebody else. Copy it to a disk of this PC and start there, or do what git says:\n${git.all}`);
  }
  if (!git.ok) {
    throw new Error("This copy of the program came without its history (the hidden folder .git), which sending it to a server needs. "
      + "Get it with `git clone`, see README.md. Nothing was changed.");
  }
  store({ SERVER_KIND: kind, TIMEZONE: stored().TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || "" });
  await askFolder();
  if (kind === "guest") {
    say("\nSend the bot /connect. It shows an address and a key.");
    const url = await ask("Address (SERVER_URL): ", (said) => {
      if (!/^https:\/\/[\w.-]+\/?$/.test(said)) throw new Error("It starts with https://");
      return said;
    });
    const key = await ask("Key (SERVER_KEY): ", (said) => {
      if (!looksRight(said)) throw new Error("That does not look like the key. Copy it again.");
      return said;
    }, { hidden: true });
    store({ SERVER_URL: url, SERVER_KEY: key });
    say("Now delete that message in Telegram.");
    return finish(false);
  }
  const token = await askBot();
  const own = kind === "own" ? await askServer() : null;
  await askKeys(kind);
  const url = kind === "cloudflare" ? await atCloudflare(token) : kind === "own" ? await onOwnServer(own, token) : await onThisPc();
  await answers(url);
  // Only a server that answers counts as set up. The token stays on this PC only if the server is here too.
  store({ SERVER_URL: url, ...(kind !== "pc" && { TELEGRAM_BOT_TOKEN: "" }) });
  return finish(true);
}

Object.assign(world, { envFile: ENV_FILE, settings, writeConfig,
  npm: () => join(process.execPath, "..", "node_modules", "npm", "bin", "npm-cli.js") });

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await setup().catch((error) => { console.error(`\n${error.message}`); process.exitCode = 1; });
  process.stdin.destroy();
}
