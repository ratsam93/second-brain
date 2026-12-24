import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { setKey } from "../vps/set-key.mjs";

const live = { server: "https://cf.example", vps: "https://vps.example", host: "root@vps.example", pcKey: "pc" };
let ran, said, failing, given, answers;
const world = {
  run: async (program, args, { input } = {}) => {
    const line = args.join(" ");
    ran.push({ line, input });
    if (failing && line.includes(failing)) return { ok: false, all: "the reason" };
    if (line.includes("secret put")) given.cf = input;
    if (line.includes(".env.new")) given.vps = input.trim();
    return { ok: true, all: "" };
  },
  status: async (url, key) => answers[url]?.(key) ?? 500,
  wait: async () => {},
};
const go = (cfg = live) => setKey(cfg, (text) => said.push(text), world);

beforeEach(() => {
  ran = []; said = []; failing = ""; given = {};
  answers = {
    "https://cf.example/pc/health": (key) => [given.cf, "pc"].includes(key) ? 200 : 403,
    "https://cf.example/pc/items": (key) => key === "pc" ? 200 : 403,
    "https://vps.example/pc/ask": (key) => key === (given.vps ?? "pc") ? 409 : 403,
  };
});

test("both servers get the same new key, which shows nowhere", async () => {
  await go();
  assert.match(given.cf, /^[0-9a-f]{64}$/);
  assert.equal(given.vps, given.cf);
  assert.ok(!said.join().includes(given.cf) && !ran.some((r) => r.line.includes(given.cf)));
  assert.match(ran.at(-1).line, /-e '\^PC_KEY='/);
  assert.match(said.at(-1), /^Done/);
});

test("it stops at the first problem", async () => {
  for (const [step, words, done] of [["test -w", /Nothing was changed/, 1], ["secret put", /was not changed/, 2], [".env.new", /did not take/, 3]]) {
    ran = []; failing = step;
    await assert.rejects(go(), words);
    assert.equal(ran.length, done);
  }
});

test("a key that opens too much, or an old key that still works, is reported", async () => {
  const items = answers["https://cf.example/pc/items"];
  answers["https://cf.example/pc/items"] = () => 200;
  await assert.rejects(go(), /can read your messages/);
  assert.equal(given.vps, undefined, "your own server never got it");
  answers["https://cf.example/pc/items"] = items;
  answers["https://vps.example/pc/ask"] = () => 409;
  await assert.rejects(go(), /still accepts the PC's key/);
  await assert.rejects(go({ ...live, host: "" }), /VPS_SSH/);
});
