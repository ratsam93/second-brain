// The second free AI steps in when Cloudflare's does not answer, and only then.
import assert from "node:assert/strict";
import { test } from "node:test";
import { aiKey } from "../ai-key.mjs";
import { chat, photo, voice } from "../dev/chat.js";
import { PROVIDERS } from "../src/providers.js";

const GROQ = PROVIDERS[0].base, MODELS = [...PROVIDERS[0].words.map((w) => w.model), PROVIDERS[0].hears.model];

// `said`: what Groq says for each kind of call, or a number to refuse with.
function withGroq(given, said) {
  const c = chat({ GROQ_API_KEY: "g", ...given }), old = globalThis.fetch;
  c.groq = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith(GROQ)) return old(url, options);
    const form = options.body instanceof FormData;
    const body = form ? Object.fromEntries(options.body) : JSON.parse(options.body);
    c.groq.push({ url: String(url), body, key: options.headers.authorization, type: options.headers["content-type"] });
    const answer = await said[form ? "hear" : Array.isArray(body.messages[0].content) ? "see" : "think"]?.(body);
    if (!answer || typeof answer === "number") return new Response("no", { status: answer || 429 });
    return Response.json(form ? { text: answer } : { choices: [{ message: { content: answer } }] });
  };
  return c;
}

test("a photo and a voice note go to Groq only if Cloudflare fails", async () => {
  const said = { see: () => '{"shows": "a menu", "text": "idli"}', hear: () => "Call Raj about the frames." };
  const works = withGroq({ ai: { see: () => '{"shows": "a bill"}', hear: () => "" } }, said);
  assert.equal((await works.send(photo())).text, "Saved your photo. I see: a bill.");
  await works.send(voice());
  assert.equal(works.groq.length, 0, "hearing nothing is an answer too");

  const c = withGroq({}, said);
  assert.equal((await c.send(photo())).text, "Saved your photo. I see: a menu.");
  assert.match((await c.send(voice({ date: c.now + 999 }))).text, /I heard: "Call Raj about the frames\."/);
  const [see, hear] = c.groq;
  assert.deepEqual([see.body.model, see.body.reasoning_effort, see.key], [MODELS[1], "none", "Bearer g"]);
  assert.match(see.body.messages[0].content[1].image_url.url, /^data:image\/jpeg;base64,/);
  assert.deepEqual([hear.url, hear.body.model, hear.body.file.name, hear.type], [`${GROQ}/audio/transcriptions`, MODELS[2], "voice.ogg", undefined]);
});

test("an answer is worded by the next model that is free, and the closest notes come if none is", async () => {
  const note = { notes: [{ path: "a.md", title: "Lens Corner", body: "Lens Corner sells frames" }] };
  const c = withGroq({}, { think: ({ model }) => (model === MODELS[0] ? 429 : "Lens Corner [1]") });
  await c.pc("POST graph", note);
  assert.match((await c.pc("POST ask", { question: "where are frames" })).answer, /^Lens Corner \[1\]/);
  assert.deepEqual([...new Set(c.groq.map((g) => g.body.model))], MODELS.slice(0, 2));
  const none = withGroq({}, {});
  await none.pc("POST graph", note);
  assert.match((await none.pc("POST ask", { question: "where are frames" })).answer, /Lens Corner/);
});

test("nothing private and nothing of a guest goes to Groq", async () => {
  const c = withGroq({}, {});
  await c.send(photo({ caption: "private my card" }));
  await c.send("private pin 1234");
  assert.equal(c.groq.length, 0);
  const guest = withGroq({ guest: true }, {});
  await guest.send(voice());
  await guest.send("?where are my frames");
  await guest.send(photo());
  await guest.send("remember that I am vegetarian");
  await guest.send("save this under food");
  await guest.pc("POST ask", { question: "where are my frames" });
  assert.equal(guest.groq.length, 0);
});

test("a slow Cloudflare leaves time for Groq", async () => {
  const { think } = await import("../src/ask.js");
  const c = withGroq({}, { think: () => "here" });
  c.env.AI = { run: () => new Promise(() => {}) };
  const start = Date.now();
  assert.equal(await think(c.env, "x", start + 2400), "here");
  assert.ok(Date.now() - start < 2000);
});

/* The key */

const live = { server: "https://cf.example", vps: "https://vps.example", host: "root@vps.example", groq: "gsk_0123456789abcdef0123" };
const go = async (cfg, { fails, models = MODELS, has = '[{"name": "GROQ_API_KEY"}]' } = {}) => {
  const ran = [], said = [];
  cfg = { kind: "cloudflare", ...cfg, all: { GROQ_API_KEY: cfg.groq } };
  const world = { models: async () => models, run: async (program, args, { input } = {}) => {
    const line = [program, ...args].join(" ");
    ran.push({ line, input });
    return { ok: !(fails && line.includes(fails)), all: "the reason", out: line.includes("secret list") ? has : "" };
  } };
  await aiKey(cfg, (text) => said.push(text), world).catch((error) => said.push(error.message));
  return { ran, said };
};

test("the key goes to both servers and shows nowhere", async () => {
  const { ran, said } = await go(live);
  assert.deepEqual(ran.slice(1).map((r) => r.input.trim()), [`{"GROQ_API_KEY":"${live.groq}"}`, `GROQ_API_KEY=${live.groq}`]);
  assert.ok(![...said, ...ran.map((r) => r.line)].join().includes(live.groq));
  assert.match(said.at(-1), /^Done/);
  assert.equal((await go({ ...live, vps: "", host: "" })).ran.length, 2);
});

test("a wrong key changes nothing, a missing model is said, and an empty one switches it off", async () => {
  for (const [cfg, how, words] of [[{ ...live, groq: "x y" }, {}, /does not look like a key/], [live, { models: null }, /does not accept/],
    [{ ...live, host: "" }, {}, /VPS_SSH/]]) {
    const { ran, said } = await go(cfg, how);
    assert.equal(ran.length, 0);
    assert.match(said.at(-1), words);
  }
  assert.match((await go(live, { models: [MODELS[0]] })).said[0], /no longer offers/);
  assert.match((await go(live, { fails: "ssh" })).said.at(-1), /Cloudflare is ready, but/);
  const off = await go({ ...live, groq: "" });
  assert.equal(off.ran[1].input, '{"GROQ_API_KEY":null}');
  assert.match(off.said.at(-1), /No other free AI is on/);
  const again = await go({ ...live, groq: "" }, { has: "[]" });
  assert.deepEqual(again.ran.map((r) => r.line.startsWith("ssh")), [false, true], "your own server is told also if Cloudflare had none");
});

test("your own server behind Cloudflare takes the key of every one of them", async () => {
  const { readFileSync } = await import("node:fs");
  const code = readFileSync(new URL("../vps/main.js", import.meta.url), "utf8");
  assert.match(code, /PROVIDERS\.map\(\(p\) => \[p\.key, process\.env\[p\.key\]/);
});
