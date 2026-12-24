import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { claudeKey } from "../claude-key.mjs";

let ran, said, failing, given, items;
const world = {
  run: async (program, args, { input, env } = {}) => {
    const line = [program, ...args].join(" ");
    ran.push(line);
    if (failing && line.includes(failing)) return { ok: false, all: "the reason" };
    if (line.includes("secret bulk")) given.cloudflare = JSON.parse(input).MCP_KEY;
    else given.clipboard = input;
    given.address = env?.SECOND_BRAIN_MCP;
    return { ok: true, all: "" };
  },
  status: async (url, key) => url.endsWith("/mcp") ? (key === given.cloudflare ? 200 : 401) : items,
  wait: async () => {},
};
const go = () => claudeKey({ server: "https://cf.example" }, (text) => said.push(text), world);

beforeEach(() => { ran = []; said = []; failing = ""; given = {}; items = 403; });

test("Cloudflare and the clipboard get the same key, which shows nowhere", async () => {
  await go();
  assert.match(given.cloudflare, /^[0-9a-f]{64}$/);
  assert.equal(given.clipboard, given.cloudflare);
  assert.ok(![...said, ...ran].join().includes(given.cloudflare));
  assert.match(said.at(-1), /https:\/\/cf\.example\/mcp$/);
});

test("nothing is copied when a step fails or the key opens too much", async () => {
  failing = "secret bulk";
  await assert.rejects(go(), /Nothing was changed/);
  failing = ""; items = 200;
  await assert.rejects(go(), /can read your messages/);
  assert.equal(given.clipboard, undefined);
  items = 403; failing = "powershell.exe";
  await assert.rejects(go(), /could not be copied/);
});

test("Claude Code on this PC gets the address and the key, and the clipboard is not used", async () => {
  await claudeKey({ server: "https://cf.example" }, (text) => said.push(text), world, true);
  assert.equal(given.address, "https://cf.example/mcp");
  assert.match(ran.at(-1), /claude mcp add --scope user --transport http second-brain/);
  assert.doesNotMatch(ran.at(-1), /Clipboard/);
  assert.ok(![...said, ...ran].join().includes(given.cloudflare));
});

test("Claude on the web is refused before anything changes if the server is only on this PC", async () => {
  await assert.rejects(claudeKey({ kind: "pc", server: "http://127.0.0.1:8799", all: {} }, () => {}, world), /cannot reach it/);
  assert.deepEqual(ran, []);
});
