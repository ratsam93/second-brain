// The guided setup with a stand-in person, keyboard, Telegram, Cloudflare and SSH. .env is a real file in a folder of its own.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { after, test } from "node:test";
import { readEnv, settings, writeEnv } from "../deploy.mjs";
import { line, setup } from "../setup.mjs";
import { PROVIDERS } from "../src/providers.js";

const TOKEN = `12345678:${"A".repeat(35)}`, GROQ = "gsk_0123456789abcdef0123", ID = "01234567-89ab-cdef-0123-456789abcdef";

// `answers`: [part of the question, what is typed], used in this order. A question without an answer fails the test.
function person(answers, { ran: does = () => undefined, hook = "", envText, updates } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "setup-")), envFile = join(folder, ".env");
  after(() => rmSync(folder, { recursive: true, force: true }));
  if (envText === undefined) copyFileSync(new URL("../../.env.example", import.meta.url), envFile);
  else writeFileSync(envFile, envText);
  const p = { folder, envFile, said: [], ran: [], shown: [], left: [...answers], written: null, code: "" };
  const has = { database: false };
  p.world = {
    envFile, root: folder, npm: () => "npm", wait: async () => {}, ip: async () => "203.0.113.5", writeConfig: (c) => { p.written = c; },
    settings: () => ({ ...settings(envFile), file: envFile }),
    say: (text = "") => { p.said.push(text); p.code = text.match(/start=(\d{6})/)?.[1] ?? p.code; },
    line: async (question) => {
      const [part, typed] = p.left.shift() ?? [];
      const asked = `${p.said.slice(-6).join("\n")}\n${question}`;
      assert.ok(part && asked.includes(part), `asked: ${asked}\nexpected: ${part}`);
      return typed.replace("FOLDER", folder);
    },
    models: async (provider, key) => (key.includes("bad") ? null : ["x"]),
    version: async () => (p.down ? null : "v"),
    bot: async (token, method, body) => {
      p.ran.push(`bot ${method}`);
      if (method === "getMe") return token === TOKEN ? { ok: true, result: { username: "my_bot" } } : { ok: false };
      if (method === "getWebhookInfo") return { ok: true, result: { url: hook } };
      if (method === "getUpdates") return { ok: true, result: body.offset ? [] : updates?.(p.code) ?? [
        { update_id: 1, message: { chat: { type: "private" }, from: { id: 666, first_name: "Stranger" }, text: "/start 1" } },
        { update_id: 2, message: { chat: { type: "private" }, from: { id: 7, first_name: "Asha" }, text: `/start ${p.code}` } }] };
    },
    show: async (program, args) => { p.shown.push([program.replace(/.*node(\.exe)?$/, "node"), ...args].join(" ")); return true; },
    run: async (program, args, { input } = {}) => {
      const line = [program === process.execPath ? "node" : program, ...args].join(" ");
      p.ran.push(line);
      if (input !== undefined) p.ran.push(`< ${input}`);
      const given = does(line, p);
      if (given) return { ok: true, out: "", all: "", ...given };
      let out = "";
      if (line.includes("d1 create")) has.database = true;
      if (line.includes("d1 list")) out = JSON.stringify(has.database ? [{ name: "second-brain", uuid: ID }] : []);
      if (line.includes(" deploy --var")) out = "Published\n  https://second-brain.asha.workers.dev\n";
      if (line.includes("rev-parse")) out = "abc1234\n";
      if (line.includes("test -e /opt/second-brain/.env")) return { ok: false, out: "", all: "" };
      return { ok: true, out, all: out };
    },
    claude: { run: async (program, args, { input } = {}) => { p.key = input; return { ok: true, all: "" }; }, wait: async () => {},
      status: async (url) => (url.endsWith("/mcp") ? 200 : 403) },
  };
  p.go = () => setup(p.world);
  p.env = () => readEnv(envFile);
  p.leaks = (secret) => [...p.said, ...p.ran.filter((l) => !l.startsWith("< ")), ...p.shown].some((l) => l.includes(secret));
  return p;
}
const keys = (...given) => PROVIDERS.map((x, i) => ["Key: ", given[i] ?? ""]);
const start = (kind) => [["Where should your server run", kind], ["folder for your notes", "FOLDER"]];

test("on this PC: no account, no address, and all that was given ends up in .env only", async () => {
  const p = person([...start("2"), ["Token", "nonsense"], ["does not look like a token", TOKEN], ...keys(GROQ), ["May Claude Code", "y"]]);
  await p.go();
  assert.deepEqual(p.left, []);
  const env = p.env();
  assert.deepEqual([env.SERVER_KIND, env.SERVER_URL, env.OWNER_ID, env.TELEGRAM_BOT_TOKEN, env.GROQ_API_KEY, env.VAULT_DIR],
    ["pc", "http://127.0.0.1:8799", "7", TOKEN, GROQ, p.folder]);
  assert.match(env.SERVER_KEY, /^[0-9a-f]{64}$/);
  assert.match(env.BACKUP_KEY, /^[0-9a-f]{64}$/);
  assert.ok(env.TIMEZONE);
  assert.ok(p.ran.some((l) => l.includes("evening.ps1 -Server")));
  assert.deepEqual(p.shown.map((l) => l.match(/python -m brain|claude auth \w+/)?.[0]),
    ["python -m brain", "claude auth status", "python -m brain", "python -m brain", "python -m brain"]);
  assert.match(p.shown[0], /connect$/);
  assert.ok(!p.ran.some((l) => /wrangler|ssh/.test(l)));
  for (const secret of [TOKEN, GROQ, env.SERVER_KEY, env.BACKUP_KEY]) assert.ok(!p.leaks(secret));
});

test("at Cloudflare: database, tables, server, then the keys in one go, and the token does not stay here", async () => {
  const p = person([...start("1"), ["Token", TOKEN], ...keys(), ["May Claude Code", "n"]]);
  await p.go();
  const at = (words) => p.ran.findIndex((l) => l.includes(words));
  const order = ["d1 create second-brain", "migrations apply", "deploy --var VERSION:abc1234", "secret bulk"].map(at);
  assert.ok(order.every((n) => n >= 0));
  assert.deepEqual(order, order.toSorted((a, b) => a - b));
  const given = JSON.parse(p.ran[at("secret bulk") + 1].slice(2)), env = p.env();
  assert.deepEqual(Object.keys(given), ["TELEGRAM_BOT_TOKEN", "WEBHOOK_SECRET", "PC_KEY", "OWNER_ID"]);
  assert.deepEqual([given.PC_KEY, given.OWNER_ID, given.TELEGRAM_BOT_TOKEN], [env.SERVER_KEY, "7", TOKEN]);
  assert.deepEqual([env.SERVER_URL, env.DATABASE_ID, env.TELEGRAM_BOT_TOKEN], ["https://second-brain.asha.workers.dev", ID, ""]);
  assert.equal(p.written.database, ID);
  assert.ok(!p.leaks(TOKEN) && !p.leaks(env.SERVER_KEY));
});

test("a second brain that is there already is never touched", async () => {
  const there = person([...start("1"), ["Token", TOKEN], ...keys()],
    { ran: (line) => (line.includes("d1 list") ? { out: JSON.stringify([{ name: "second-brain", uuid: ID }]) } : undefined) });
  await assert.rejects(there.go(), /has a second brain already/);
  assert.ok(!there.ran.some((l) => /migrations|deploy|secret/.test(l)));

  const pc = person([], { ran: (line) => (line.includes("Get-ScheduledTask") ? { out: "D:\\mine\r\n" } : undefined) });
  await assert.rejects(pc.go(), /has a second brain already, in D:\\mine/);
  assert.equal(pc.ran.length, 1);

  const bot = person([...start("2"), ["Token", TOKEN], ["is in use already", "x"]], { hook: "https://other.example/telegram" });
  await assert.rejects(bot.go()); // it goes on asking, and this person has no more answers
  assert.ok(!bot.env().TELEGRAM_BOT_TOKEN);
  assert.deepEqual(bot.ran.filter((l) => /getUpdates|deleteWebhook/.test(l)), []);
});

test("a run that stopped after it made the database goes on with it", async () => {
  let lists = 0;
  const p = person([...start("1"), ["Token", TOKEN], ...keys(), ...start("1"), ...keys(), ["May Claude Code", "n"]],
    { ran: (line) => (line.includes("d1 list") && ++lists === 2 ? { ok: false, all: "fetch failed" } : undefined) });
  await assert.rejects(p.go());
  assert.equal(p.env().DATABASE_ID, "new");
  await p.go();
  assert.equal(p.ran.filter((l) => l.includes("d1 create")).length, 1);
  assert.equal(p.env().DATABASE_ID, ID);
});

test("with more than one Cloudflare account the person chooses, once", async () => {
  const p = person([...start("1"), ["Token", TOKEN], ...keys(), ["Asha's shop", "2"], ["May Claude Code", "n"]], {
    ran: (line) => (line.includes("whoami") ? { out: JSON.stringify({ accounts: [{ id: "a1", name: "Work" }, { id: "b2", name: "Asha's shop" }] }) } : undefined) });
  await p.go();
  assert.deepEqual([p.left.length, p.env().CLOUDFLARE_ACCOUNT_ID], [0, "b2"]);
});

test("a copy without its history says so before anything is made", async () => {
  const p = person([["Where should your server run", "1"]], { ran: (line) => (line.includes("rev-parse") ? { ok: false } : undefined) });
  await assert.rejects(p.go(), /git clone/);
  assert.ok(!p.ran.some((l) => /wrangler|bot /.test(l)));
});

test("Windows tells the folder of its job also with letters outside English", { skip: process.platform !== "win32" }, async () => {
  let asked;
  const p = person([], { ran: (line) => { if (line.includes("Get-ScheduledTask")) asked = line; return undefined; } });
  await assert.rejects(p.go());
  assert.match(asked, /^powershell\.exe .*\[Console\]::OutputEncoding = \[Text\.Encoding\]::UTF8;/);
  const { real } = await import("../deploy.mjs");
  const said = await real.run("powershell.exe", ["-NoProfile", "-Command",
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8; 'C:\\Jos' + [char]0xE9 + '\\' + [char]0x0930"]);
  assert.equal(String(said.out).trim(), "C:\\José\\र");
});

test("a new account at Cloudflare chooses its name first, and then it goes on", async () => {
  let n = 0;
  const p = person([...start("1"), ["Token", TOKEN], ...keys(), ["needs a name for its addresses", ""], ["May Claude Code", "n"]], {
    ran: (line) => (line.includes(" deploy --var") && !n++ ? { ok: false, all: "You need to register a workers.dev subdomain" } : undefined) });
  await p.go();
  assert.deepEqual(p.left, []);
});

test("it goes on where it stopped, without asking for the bot again", async () => {
  const answers = [...start("2"), ["Token", TOKEN], ...keys(GROQ)];
  const p = person([...answers, ...start("2"), ...keys().slice(1), ["May Claude Code", "n"]]);
  p.down = true;
  await assert.rejects(p.go(), /does not answer/);
  assert.equal(p.env().SERVER_URL, "");
  const key = p.env().SERVER_KEY;
  p.down = false;
  await p.go();
  assert.deepEqual([p.left.length, p.env().SERVER_KEY, p.env().SERVER_URL], [0, key, "http://127.0.0.1:8799"]);
});

test("on an own server: a free address, https by itself, and the keys only through standard input", async () => {
  const p = person([...start("3"), ["Token", TOKEN], ["sign in to it?", "-oProxyCommand=x"], ["has to look like", "root@203.0.113.5"],
    ["203-0-113-5.sslip.io", ""], ...keys(GROQ), ["May Claude Code", "n"]]);
  await p.go();
  const sent = p.ran.filter((l) => l.startsWith("< TELEGRAM"))[0];
  assert.match(sent, /PUBLIC_URL=https:\/\/203-0-113-5\.sslip\.io\n/);
  assert.match(sent, /COMPOSE_PROFILES=web\n/);
  assert.match(sent, new RegExp(`GROQ_API_KEY=${GROQ}\n`));
  assert.ok(p.ran.some((l) => /home\/compose\.yml build --pull/.test(l)));
  assert.deepEqual([p.env().SERVER_URL, p.env().TELEGRAM_BOT_TOKEN, p.env().VPS_SSH], ["https://203-0-113-5.sslip.io", "", "root@203.0.113.5"]);
  assert.ok(!p.leaks(TOKEN) && !p.leaks(p.env().SERVER_KEY));
});

test("an own server that has a web server keeps it", async () => {
  const p = person([...start("3"), ["Token", TOKEN], ["sign in to it?", "root@203.0.113.5"], ["has a web server already", ""],
    ["such as brain.example.com", "https://brain.example.com/"], ...keys(), ["reverse_proxy 127.0.0.1:8799", ""], ["May Claude Code", "n"]],
  { ran: (line) => (line.includes("ss -ltnH") ? { out: "0.0.0.0:80 \n[::]:443 \n" } : undefined) });
  await p.go();
  assert.deepEqual(p.left, []);
  assert.match(p.ran.find((l) => l.startsWith("< TELEGRAM")), /COMPOSE_PROFILES=\n/);
});

test("someone who was invited only gives the address and the key", async () => {
  const p = person([...start("4"), ["Address", "https://friend.example"], ["Key", "k".repeat(43)]]);
  await p.go();
  assert.deepEqual([p.env().SERVER_KIND, p.env().SERVER_URL, p.env().SERVER_KEY], ["guest", "https://friend.example", "k".repeat(43)]);
  assert.ok(!p.shown.some((l) => l.endsWith("connect")));
  assert.ok(!p.ran.some((l) => l.startsWith("bot")));
});

test("later it only adds: a wrong key is refused, a right one reaches the server", async () => {
  const p = person([["What would you like", "2"], ["Key: ", `${GROQ}bad`], ["does not accept", GROQ], ...keys().slice(1)],
    { envText: "SERVER_KIND=pc\r\nSERVER_URL=http://127.0.0.1:8799\r\nSERVER_KEY=x\r\n# mine\r\n" });
  await p.go();
  assert.equal(p.env().GROQ_API_KEY, GROQ);
  assert.match(readFileSync(p.envFile, "utf8"), /^SERVER_KIND=pc\r\nSERVER_URL=http:\/\/127\.0\.0\.1:8799\r\nSERVER_KEY=x\r\n# mine\r\nGROQ_API_KEY=/);
});

test("the existing setup menu can get the newest version without changing other choices", async () => {
  const envText = "SERVER_KIND=pc\nSERVER_URL=http://127.0.0.1:8799\nSERVER_KEY=x\n";
  const update = person([["What would you like", "7"]], { envText });
  await update.go();
  assert.ok(update.said.some((s) => s.includes("7  Get the newest version")));
  assert.deepEqual(update.shown, ["python -m brain update"]);

  const check = person([["What would you like", "5"]], { envText });
  await check.go();
  assert.deepEqual(check.shown, ["python -m brain doctor"]);

  const nothing = person([["What would you like", "6"]], { envText });
  await nothing.go();
  assert.deepEqual(nothing.shown, []);
});

test("only the sender of the code becomes the owner", async () => {
  const p = person([...start("2"), ["Token", TOKEN]], { updates: () => [
    { update_id: 1, message: { chat: { type: "private" }, from: { id: 666 }, text: "hello" } },
    { update_id: 2, message: { chat: { type: "group" }, from: { id: 667 }, text: "/start" } }] });
  await assert.rejects(p.go(), /No message came from you/);
  assert.ok(!p.env().OWNER_ID);
});

test("writing .env changes only what is given", () => {
  const p = person([], { envText: "# a\nA=1\nB=2\n" });
  writeEnv({ B: "x=y", C: "3" }, p.envFile);
  assert.equal(readFileSync(p.envFile, "utf8"), "# a\nA=1\nB=x=y\nC=3\n");
  writeFileSync(p.envFile, "B=\nB=old\n");
  writeEnv({ B: "new" }, p.envFile);
  assert.equal(readEnv(p.envFile).B, "new", "also if the name is there twice");
});

test("typing: corrections, a pasted key that is not shown, several lines at once, and Ctrl-C", async () => {
  let shown = "", raw = [];
  const keyboard = Object.assign(new EventEmitter(), { isTTY: true, setRawMode: (on) => raw.push(on), resume() {}, pause() {} });
  const ask = (options) => line("? ", options, keyboard, { write: (text) => { shown += text; } });
  let said = ask();
  for (const c of ["a", "x", "\x7f", "\x1b[D", "b", "\r"]) keyboard.emit("data", c);
  assert.equal(await said, "ab");
  shown = "";
  said = ask({ hidden: true });
  keyboard.emit("data", "\x1b[200~secret\x1b[201~");
  keyboard.emit("data", "\r\nnext\r\n");
  assert.equal(await said, "secret");
  assert.equal(shown, "? ******\n");
  assert.equal(await ask(), "next");
  said = ask();
  keyboard.emit("data", "\x03");
  await assert.rejects(said, /Stopped/);
  assert.equal(raw.at(-1), false);
  assert.equal(keyboard.listenerCount("data"), 0);
});
