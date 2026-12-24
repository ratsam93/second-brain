import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import worker from "../src/index.js";
import { readFileSync } from "node:fs";
import { deploy, ownConfig } from "../deploy.mjs";

const live = { server: "https://cf.example", vps: "https://vps.example", host: "root@vps.example" };
let ran, failing, dirty, versions, said;

const world = {
  run: async (program, args, { input } = {}) => {
    const line = [program === process.execPath ? "node" : program, ...args].join(" ");
    ran.push({ line, input });
    const out = line.includes("status") ? dirty : line.includes("rev-parse") ? "abc1234\n" : line.includes("archive") ? "files" : "";
    return { ok: !(failing && line.includes(failing)), out: Buffer.from(out), all: "the reason" };
  },
  version: async (url) => versions[url],
  wait: async () => {},
};
const go = (cfg = live) => deploy(cfg, (text) => said.push(text), world);
const order = () => ["--test", "-m unittest", "brain backup", "migrations apply", "wrangler.js deploy", "archive", "ssh"]
  .filter((step) => ran.some((r) => r.line.includes(step)));

beforeEach(() => {
  ran = []; said = []; failing = ""; dirty = "";
  versions = { "https://cf.example": "abc1234", "https://vps.example": "abc1234" };
});

test("every step in its order, with the version", async () => {
  await go();
  const at = (words) => ran.findIndex((r) => r.line.includes(words));
  const steps = ["status", "--test", "brain backup", "migrations apply second-brain --remote", "deploy --var VERSION:abc1234", "archive HEAD:server", "ssh"];
  assert.deepEqual(steps.map(at), steps.map(at).toSorted((a, b) => a - b));
  assert.ok(steps.every((s) => at(s) >= 0));
  const ssh = ran.find((r) => r.line.startsWith("ssh"));
  assert.equal(String(ssh.input), "files");
  assert.match(ssh.line, /echo abc1234 > version; .*build --pull/);
  assert.match(said.at(-1), /abc1234 is live on both servers/);
});

test("it stops at the first problem, before anything later", async () => {
  dirty = " M server/src/ask.js";
  await assert.rejects(go(), /not committed yet[\s\S]*ask\.js/);
  assert.deepEqual(order(), []);
  dirty = "";
  for (const [step, words, done] of [["--test", /a test failed/, 2], ["unittest", /a test failed/, 2],
    ["brain backup", /the backup failed/, 3], ["migrations", /old version is still live/, 4],
    ["wrangler.js deploy", /old version is still live/, 5], ["ssh", /own server was not updated/, 7]]) {
    ran = []; failing = step;
    versions["https://cf.example"] = step === "ssh" ? "abc1234" : "old";
    await assert.rejects(go(), (error) => words.test(error.message) && Boolean(error.live) === (step === "ssh"));
    assert.equal(order().length, done, step);
  }
});

test("both servers must report the new version", async () => {
  versions["https://vps.example"] = "old";
  await assert.rejects(go(), /Your own server does not report version abc1234 .* but old/);
});

test("if Cloudflare fails after it took the new version, that is not called the old one", async () => {
  for (const [found, words, all] of [["old", "the reason", false], ["abc1234", "the reason", true], [undefined, "the reason", true], ["old", "Uploaded second-brain", true]]) {
    const marks = [];
    const half = { ...world, version: async () => found, run: async (program, args, more) => {
      if (args[0] === "update-ref") marks.push(args.slice(1).join(" "));
      if (args[0] === "show-ref") return { ok: false, out: Buffer.from(""), all: "" };
      return args.includes("--var") ? { ok: false, out: Buffer.from(""), all: words } : world.run(program, args, more);
    } };
    await assert.rejects(deploy({ server: live.server }, () => {}, half), (error) => Boolean(error.live) === all);
    assert.deepEqual(marks, ["refs/second-brain/live HEAD", ...(all ? [] : ["-d refs/second-brain/live"])]);
  }
});

test("a server that does not start can be repaired: then the update goes on without a new backup", async () => {
  failing = "brain backup";
  const copied = [];
  for (const kind of ["cloudflare", "own", "pc"]) {
    ran = [];
    let marked = false;
    const down = { ...world, version: async () => { if (kind === "pc" ? !marked : !order().includes(kind === "own" ? "ssh" : "wrangler.js deploy")) throw new Error("down"); return "abc1234"; },
      mark: () => { marked = true; }, copy: (now) => { copied.push(now); return "data/copy"; } };
    await deploy({ kind, server: live.server, host: live.host }, (text) => said.push(text), down);
    assert.match(said.at(-1), /is live/);
  }
  assert.deepEqual(copied, ["abc1234"], "the database on this PC is copied first");
});

test("without an own server, and with a wrong sign-in for it", async () => {
  await go({ server: live.server });
  assert.ok(!order().includes("ssh"));
  for (const host of [undefined, "", "root", "-oProxyCommand=x"]) {
    ran = [];
    await assert.rejects(go({ ...live, host }), /VPS_SSH/);
    assert.deepEqual(ran, []);
  }
});

test("a server says which version it runs, and its text stays as the VPS expects it", async () => {
  const response = await worker.fetch(new Request("https://cf.example/"), { VERSION: "abc1234" }, {});
  assert.equal(response.headers.get("x-version"), "abc1234");
  assert.equal(await response.text(), "running");
});

test("your own values are put into the shared settings, and nothing goes live without them", () => {
  const shared = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const parse = (text) => JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));
  const own = { database: "01234567-89ab-cdef-0123-456789abcdef", vps: "https://vps.example", host: "root@vps.example" };
  const [before, after] = [parse(shared), parse(ownConfig(shared, { ...own, timezone: "Europe/Paris" }))];
  assert.equal(after.d1_databases[0].database_id, own.database);
  assert.deepEqual(after.vars, { ...before.vars, VPS_URL: own.vps, TIMEZONE: "Europe/Paris" });
  assert.deepEqual(Object.keys(after), Object.keys(before));
  assert.equal(parse(ownConfig(shared, own)).vars.TIMEZONE, before.vars.TIMEZONE);
  assert.equal(parse(ownConfig(shared, { database: own.database })).vars.VPS_URL, "");
  assert.throws(() => ownConfig(shared, { ...own, database: "" }), /DATABASE_ID/);
  assert.throws(() => ownConfig(shared, { ...own, vps: "" }), /VPS_URL/);
  assert.throws(() => ownConfig("{}", own), /missing/);
  assert.doesNotMatch(shared, /https?:|[0-9a-f]{8}-/); // nothing of one person is in the shared file
});
