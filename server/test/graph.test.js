import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import worker from "../src/index.js";
import { answer as full, closest, find, understand } from "../src/ask.js";
import { decide, key, readGraph, reviewList, saveGraph } from "../src/graph.js";
import { database, telegram } from "../dev/fakes.js";

const NOW = "2026-10-01T00:00:00Z", LATER = "2026-12-01T00:00:00Z";
let env, model;

beforeEach(() => {
  model = () => { throw new Error("off"); };
  env = { DB: database(), AI: { run: async (_, { messages }) => ({ response: model(messages[0].content) }) } };
});
const plain = { topics: [], words: [], city: "", diet: "", past: false };
const look = (question, sense = {}) => find(env.DB, "7", question, { ...plain, ...sense });
const answer = async (...args) => (await full(...args)).text;
const titles = async (...args) => (await look(...args)).notes.map((n) => n.title);

const shop = {
  topics: [{ name: "Spectacles", kind: "product", about: "worn on the eyes to see better",
             names: ["glasses", "chasma", "चश्मा"] }],
  notes: [{ path: "Places/a.md", title: "Lens Corner", city: "Jaipur", topics: ["Spectacles"] },
          { path: "Learning/b.md", title: "SEO basics", body: "rank pages", topics: ["SEO"] }],
};

test("every name leads to the same topic, without any AI", async () => {
  await saveGraph(env.DB, "7", shop, NOW);
  for (const q of ["chasma shop", "चश्मा वाली दुकान", "Glasses?", "spectacles"]) {
    assert.deepEqual(await titles(q), ["Lens Corner"], q);
  }
  assert.equal(key("  चश्मा, "), "चश्मा");
});

test("a description works through the model, which sees the topic list", async () => {
  await saveGraph(env.DB, "7", shop, NOW);
  model = (prompt) => {
    if (prompt.includes("Topic list")) {
      assert.match(prompt, /Spectacles: worn on the eyes/);
      return 'Sure: {"topics": ["Spectacles"], "words": ["eyewear"]}';
    }
    return "Lens Corner [1]";
  };
  assert.match(await answer(env, "7", "the thing which we use for our eyes"), /Lens Corner \[1\]\n\n\[1\] Note: Places\/a.md/);
});

test("city is strict, and another user sees nothing", async () => {
  await saveGraph(env.DB, "7", shop, NOW);
  assert.deepEqual(await titles("chasma", { city: "Mumbai" }), []);
  assert.deepEqual(await titles("chasma", { city: "jaipur" }), ["Lens Corner"]);
  await saveGraph(env.DB, "7", { notes: [{ path: "Companies/l.md", type: "company", title: "Workhaven",
    body: "10,000 customers, Berlin", topics: ["Workhaven"] },
  { path: "Places/x.md", type: "place", title: "Unknown city shop", topics: ["Spectacles"] }] }, NOW);
  assert.deepEqual(await titles("company with 10,000 customers", { city: "Berlin" }), ["Workhaven"]);
  assert.deepEqual(await titles("chasma", { city: "Mumbai" }), []);
  assert.deepEqual((await find(env.DB, "8", "chasma", plain)).notes, []);
});

test("13 websites: one is replaced, the list changes and the history stays", async () => {
  const sites = Array.from({ length: 13 }, (_, i) => `Site ${i + 1}`);
  const first = {
    topics: [{ name: "Marketing websites", kind: "list", names: ["marketing sites"] }],
    notes: [{ path: "Learning/m.md", title: "Marketing sites", topics: ["Marketing websites"] }],
    links: sites.map((s) => ({ from: s, rel: "in list", to: "Marketing websites", note: "Learning/m.md" })),
  };
  await saveGraph(env.DB, "7", first, NOW);
  await saveGraph(env.DB, "7", {
    notes: [{ path: "Inbox/n.md", title: "Drop site 4", topics: ["Marketing websites"] }],
    links: [{ from: "Better Site", rel: "in list", to: "marketing sites", note: "Inbox/n.md" }],
    ends: [{ from: "site 4", rel: "in list", to: "Marketing websites", reason: "too basic", replaced_by: "Better Site" }],
  }, LATER);
  await saveGraph(env.DB, "7", first, LATER); // the old note is read again

  const now = (await look("marketing sites")).edges.map((e) => e.a);
  assert.equal(now.length, 13);
  assert.ok(now.includes("Better Site") && !now.includes("Site 4"));
  const old = (await look("marketing sites", { past: true })).edges.find((e) => e.a === "Site 4");
  assert.deepEqual([old.since, old.until, old.reason, old.replaced_by],
    ["2026-10-01", "2026-12-01", "too basic", "Better Site"]);
});

test("reading a note again changes it and does not double it", async () => {
  await saveGraph(env.DB, "7", shop, NOW);
  await saveGraph(env.DB, "7", { notes: [{ ...shop.notes[1], body: "backlinks", topics: ["SEO"] }] }, LATER);
  assert.deepEqual(await titles("backlinks"), ["SEO basics"]);
  assert.deepEqual(await titles("rank pages"), []);
  assert.equal((await readGraph(env.DB, "7")).topics.length, 2);
});

test("when every model is off you still get the closest notes", async () => {
  await saveGraph(env.DB, "7", shop, NOW);
  assert.match(await answer(env, "7", "chasma shop?"), /not answering right now[^]*Lens Corner/);
  assert.match(await answer(env, "7", "quantum physics?"), /found nothing/);
});

test("a fact carries the number of the note it came from", async () => {
  await saveGraph(env.DB, "7", { ...shop,
    links: [{ from: "Lens Corner", rel: "sells", to: "Spectacles", note: "Places/a.md" }] }, NOW);
  let seen;
  model = (prompt) => (prompt.includes("Topic list") ? "{}" : (seen = prompt, "* Lens Corner [Fact]"));
  assert.equal(await answer(env, "7", "chasma?"), "* Lens Corner\n\n[1] Note: Places/a.md");
  assert.match(seen, /Lens Corner \| sells \| Spectacles \| since 2026-10-01 \[1\]\n/);
});

test("sources written as [1, 2] are both listed", async () => {
  await saveGraph(env.DB, "7", { ...shop, notes: ["a", "b"].map((n) =>
    ({ path: `${n}.md`, title: `Lens ${n}`, topics: ["Spectacles"] })) }, NOW);
  model = (prompt) => (prompt.includes("Topic list") ? "{}" : "Both [1, 2]");
  assert.match(await answer(env, "7", "chasma?"), /\n\n\[1\] Note: .\.md\n\[2\] Note: .\.md$/);
});

test("odd questions and odd model replies do not break the search", async () => {
  await saveGraph(env.DB, "7", shop, NOW);
  for (const q of ['"', "* OR NEAR(", "'; DROP TABLE notes;--", "?", "।"]) await look(q);
  for (const said of ["[]", '{"topics": "x", "words": [1], "city": null}', "no"]) {
    model = () => said;
    assert.deepEqual(await understand(env, "7", "x"), plain, said);
  }
});

test("only decisions come up for review, and archiving hides a note", async () => {
  await saveGraph(env.DB, "7", { ...shop, notes: [{ ...shop.notes[0],
    issues: [{ text: "an advert" }, { text: "says the opposite of another note", ask: true }] }] }, NOW);
  const list = await reviewList(env.DB, "7");
  assert.deepEqual(list.map((i) => i.text), ["says the opposite of another note"]);
  assert.equal(await decide(env.DB, "8", list[0].id, true), false);
  assert.equal(await decide(env.DB, "7", list[0].id, true), true);
  assert.deepEqual(await titles("chasma"), []);
  assert.deepEqual((await readGraph(env.DB, "7")).archived, ["Places/a.md"]);
});

test("Telegram: a question is answered, and only the owner's buttons work", async () => {
  const tg = telegram();
  globalThis.fetch = tg.fetch;
  Object.assign(env, { WEBHOOK_SECRET: "h", OWNER_ID: "7", TELEGRAM_BOT_TOKEN: "t" });
  await saveGraph(env.DB, "7", { ...shop, notes: [{ ...shop.notes[0], issues: [{ text: "x", ask: true }] }] }, NOW);
  const post = async (body) => {
    const later = [];
    await worker.fetch(new Request("https://s/telegram", { method: "POST",
      headers: { "x-telegram-bot-api-secret-token": "h" }, body: JSON.stringify(body) }),
    env, { waitUntil: (p) => later.push(p) });
    await Promise.all(later);
  };
  await post({ message: { message_id: 1, chat: { id: 7 }, text: "chasma shop?" } });
  assert.match(tg.calls.at(-1).text, /Lens Corner/);
  await worker.scheduled({ cron: "30 4 * * SUN" }, env);
  const data = tg.calls.at(-1).reply_markup.inline_keyboard[0][1].callback_data;
  await post({ callback_query: { id: "1", from: { id: 8 }, data } });
  assert.equal((await reviewList(env.DB, "7")).length, 1);
  await post({ callback_query: { id: "1", from: { id: 7 }, data } });
  assert.equal((await reviewList(env.DB, "7")).length, 0);
});

test("of a long note, the model is given the start and the lines that fit the question", async () => {
  const repos = Array.from({ length: 90 }, (_, i) => `- ${i} a repo for 3D shapes: https://github.com/x/${i}`);
  const body = ["# byte on X", ...repos, "- Bloodshot: a film studio, with videos and sound: https://github.com/a/bloodshot", "The end"].join("\n");
  await saveGraph(env.DB, "7", { notes: [{ path: "long.md", title: "byte on X", body, saved: "2026-12-28" }] }, "2026-12-28T00:00:00Z");
  let given = "";
  model = (prompt) => (prompt.includes("Return only JSON") ? '{"topics":[],"words":["film"]}' : (given = prompt, "Bloodshot [1]"));
  assert.match(await answer(env, "7", "the github repo for video generation"), /Bloodshot \[1\]/);
  assert.match(given, /# byte on X\n- 0 a repo[^]*\n\.\.\.\n- 89 a repo[^\n]*\n- Bloodshot: a film studio/);
  const text = closest(body, ["github", "repo", "video"]);
  assert.ok(text.length <= 3510 && text.includes("a/bloodshot"), text.length);
  assert.equal(closest("short", ["x"]), "short");
  assert.ok(closest("word ".repeat(3000), ["word"]).length <= 3510);
  assert.ok(closest("w".repeat(9000), ["none"]).startsWith("www"));
});
