import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { TELEGRAM_KEY, database, initData as sign, telegram } from "../dev/fakes.js";
import { saveGraph } from "../src/graph.js";

const worker = (await import("../src/index.js")).default;
const { signedBy } = await import("../src/app.js");
const NOW = "2026-12-01T00:00:00Z";
let env, tg;

const data = {
  topics: [{ name: "Marketing websites", kind: "list", names: ["marketing sites"] }, { name: "Spectacles", names: ["chasma"] }],
  notes: [
    { path: "Places/a.md", title: "Lens Corner", type: "place", city: "Jaipur", summary: "चश्मे की दुकान", topics: ["Spectacles"],
      body: "frames <img src=x onerror=alert(1)>", saved: "2026-11-20", issues: [{ text: "an advert" }] },
    { path: "Places/b.md", title: "Niros", type: "place", city: "Jaipur", diet: "non-veg", body: "laal maas", saved: "2026-10-02" },
    { path: "Learning/c.md", title: "Growth Memo", type: "learning", url: "https://g.example/", body: "growth", saved: "2026-09-01" }],
  links: ["Growth Memo", "Neil Patel"].map((from) => ({ from, rel: "in list", to: "Marketing websites", note: "Learning/c.md", since: "2026-09-01" })),
};

beforeEach(async () => {
  env = { DB: database(), TELEGRAM_BOT_TOKEN: "t", WEBHOOK_SECRET: "h", PC_KEY: "k", MCP_KEY: "m", OWNER_ID: "7", TEST_TELEGRAM_KEY: TELEGRAM_KEY };
  tg = telegram();
  globalThis.fetch = tg.fetch;
  await saveGraph(env.DB, "7", data, NOW);
  await saveGraph(env.DB, "7", { ends: [{ from: "Neil Patel", rel: "in list", to: "Marketing websites", on: "2026-11-05",
    reason: "too basic", replaced_by: "Growth Memo" }] }, NOW);
  await saveGraph(env.DB, "8", { notes: [{ path: "x.md", title: "Someone else's", city: "Pune", body: "secret" }] }, NOW);
});

const visit = (path, options) => worker.fetch(new Request(`https://s.example${path}`, options), env, { waitUntil: () => {} });
async function call(name, body = {}, signed = sign()) {
  const response = await visit(`/app/api/${name}`, { method: "POST", headers: { authorization: `tma ${signed}` }, body: JSON.stringify(body) });
  return { status: response.status, ...await response.json() };
}

test("only the owner gets in, and only with a fresh signature from Telegram", async () => {
  assert.equal((await call("start")).status, 200);
  const changed = new URLSearchParams(sign({ id: 8 }));
  changed.set("user", JSON.stringify({ id: 7 }));
  for (const [why, signed] of Object.entries({ "another person": sign({ id: 8 }), "another bot": sign({ token: "x" }),
    old: sign({ age: 24 * 3600 + 5 }), changed: changed.toString(), empty: "", "no date": sign({ auth_date: "soon" }),
    "short hash": sign().replace(/hash=.*/, "hash=ab"), "no user": sign({ user: "{}" }),
    "made with the bot token alone": sign({ signature: "A".repeat(86) }), "no signature": sign({ signature: "" }) })) {
    const { status, error } = await call("start", {}, signed);
    assert.deepEqual([status, Boolean(error)], [403, true], why);
  }
  assert.equal(await signedBy(sign({ user: "{}" }), "t", TELEGRAM_KEY), "");
  assert.equal(await signedBy(sign(), "t", TELEGRAM_KEY), "7");
  assert.equal(await signedBy(sign(), "t"), "", "Telegram's real key counts when no other is set");
  assert.equal((await visit("/app/api/start")).status, 404);
  assert.equal((await call("constructor")).status, 404);
});

test("the page allows only its own script and Telegram's, and never builds HTML from data", async () => {
  const response = await visit("/app");
  const page = await response.text(), policy = response.headers.get("content-security-policy");
  const nonce = policy.match(/script-src 'nonce-([^']+)'/)[1];
  assert.equal(page.split(`nonce="${nonce}"`).length, 4);
  assert.doesNotMatch(page, /NONCE|innerHTML|insertAdjacentHTML|document\.write|\son[a-z]+="/);
  assert.deepEqual(page.match(/(?:src|href)="[^"]+"/g), ['src="https://telegram.org/js/telegram-web-app.js"']);
  assert.match(policy, /default-src 'none'.*frame-ancestors https:\/\/web\.telegram\.org/);
  assert.notEqual(nonce, (await visit("/app")).headers.get("content-security-policy").match(/nonce-([^']+)/)[1]);
  new Function(page.split(`<script nonce="${nonce}">`)[1].split("</script>")[0]); // it can be read as JavaScript
});

test("the first screen, search and filters", async () => {
  const start = await call("start");
  assert.deepEqual([start.lists.map((l) => [l.name, l.count]), start.issues, start.cities], [[["Marketing websites", 1]], 1, ["Jaipur"]]);
  assert.deepEqual(start.types.sort(), ["learning", "place"]);
  const titles = async (asked) => (await call("search", asked)).rows.map((r) => r.title);
  assert.deepEqual(await titles({}), ["Lens Corner", "Niros", "Growth Memo"]);
  assert.deepEqual(await titles({ words: " laal  maas " }), ["Niros"]);
  assert.deepEqual(await titles({ city: "Jaipur", diet: "non-veg" }), ["Niros"]);
  assert.deepEqual(await titles({ from: "2026-11-01" }), ["Lens Corner"]);
  assert.deepEqual(await titles({ list: start.lists[0].key }), ["Growth Memo"]);
  assert.deepEqual(await titles({ words: "secret" }), []);
  assert.deepEqual(await titles({ offset: -5 }), await titles({ offset: "x" }));
});

test("a list shows what was dropped, when and why", async () => {
  const { lists } = await call("start");
  const list = await call("list", { key: lists[0].key });
  assert.deepEqual(list.current.map((i) => i.name), ["Growth Memo"]);
  assert.deepEqual(list.ended.map((i) => [i.name, i.since, i.until, i.reason, i.replaced_by]),
    [["Neil Patel", "2026-09-01", "2026-11-05", "too basic", "Growth Memo"]]);
  assert.equal((await call("list", { key: "nothing" })).status, 422);
});

test("a note can be read, archived and brought back, and an issue decided", async () => {
  const note = await call("note", { path: "Places/a.md" });
  assert.deepEqual([note.title, note.issues.length], ["Lens Corner", 1]);
  assert.equal((await call("note", { path: "x.md" })).status, 422, "a note of someone else");
  await call("archive", { path: "Places/a.md", archived: true });
  assert.equal((await call("search")).total, 2);
  await call("archive", { path: "Places/a.md", archived: false });
  assert.equal((await call("search")).total, 3);
  const { rows } = await call("issues");
  assert.deepEqual(rows.map((r) => [r.title, r.text]), [["Lens Corner", "an advert"]]);
  assert.equal((await call("decide", { id: rows[0].id, archive: false })).done, true);
  assert.equal((await call("decide", { id: rows[0].id, archive: false })).done, false);
  assert.equal((await call("issues")).total, 0);
});

test("correct and forget become work for the PC", async () => {
  const commands = () => env.DB.sqlite.prepare("SELECT user_id, kind, path, text, status FROM commands ORDER BY id").all().map((r) => ({ ...r }));
  assert.equal((await call("correct", { path: "Places/a.md", words: "  " })).status, 422);
  assert.equal((await call("correct", { path: "x.md", words: "mine now" })).status, 422);
  assert.equal((await call("correct", { path: "Places/a.md", words: "शहर जोधपुर है" })).done, true);
  assert.deepEqual(commands(), [{ user_id: "7", kind: "correct", path: "Places/a.md", text: "शहर जोधपुर है", status: "waiting" }]);
  assert.match(env.DB.sqlite.prepare("SELECT sent FROM commands").get().sent, /^\d{4}-\d\d-\d\d$/);
  assert.equal((await call("forget", { path: "Places/b.md" })).done, true);
  assert.equal((await call("note", { path: "Places/b.md" })).status, 422);
  assert.deepEqual(commands().slice(1).map((c) => [c.kind, c.path]), [["forget", "Places/b.md"]]);
  assert.equal((await call("forget", { path: "Places/b.md" })).status, 422);
});

test("connecting adds the Browse button, and a refused button does not stop it", async () => {
  const connect = () => visit("/pc/connect", { method: "POST", headers: { authorization: "Bearer k" } });
  await connect();
  assert.deepEqual(tg.calls.at(-1).menu_button, { type: "web_app", text: "Browse", web_app: { url: "https://s.example/app" } });
  globalThis.fetch = async (url, options) => (url.endsWith("setChatMenuButton") ? Response.json({ ok: false }) : tg.fetch(url, options));
  assert.deepEqual(await (await connect()).json(), { connected: true });
});

test("your own server has neither the app nor the door for Claude", async () => {
  env.STANDBY = true;
  assert.equal((await visit("/app")).status, 404);
  assert.equal((await visit("/app/api/start", { method: "POST", headers: { authorization: `tma ${sign()}` }, body: "{}" })).status, 404);
  assert.equal((await visit("/mcp", { method: "POST", headers: { authorization: "Bearer m" }, body: "{}" })).status, 404);
});

/* The door for Claude */
const mcp = (body, headers = {}) => visit("/mcp", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
  headers: { authorization: "Bearer m", "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } });
const ask = async (method, params) => (await mcp({ jsonrpc: "2.0", id: 1, method, params })).json();
const use = async (name, args) => {
  const { result } = await ask("tools/call", { name, arguments: args });
  return result.isError ? result : JSON.parse(result.content[0].text);
};
const V = "2026-07-28";
const modern = (method, params = {}, headers = {}, version = V) => mcp({ jsonrpc: "2.0", id: "a", method, params: { ...params,
  _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} } } },
{ "mcp-protocol-version": version, "mcp-method": method, ...(params.name && { "mcp-name": params.name }), ...headers });

test("Claude needs its own key", async () => {
  const hello = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  for (const authorization of ["", "Bearer k", "Bearer x", "m x"]) {
    assert.equal((await mcp(hello, { authorization })).status, 401, authorization);
  }
  assert.equal((await visit("/mcp?key=m", { method: "POST", body: JSON.stringify(hello) })).status, 401);
  assert.equal((await mcp(hello, { origin: "https://evil.example" })).status, 403);
  assert.equal((await mcp(hello, { origin: "https://claude.ai" })).status, 200);
  assert.equal((await visit("/pc/items", { headers: { authorization: "Bearer m" } })).status, 403);
  delete env.MCP_KEY;
  for (const authorization of ["", "Bearer m", "Bearer undefined"]) assert.equal((await mcp(hello, { authorization })).status, 401);
});

test("Claude can start the older way, with a handshake", async () => {
  const { result } = await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: {} });
  assert.deepEqual([result.protocolVersion, result.serverInfo.name], ["2025-06-18", "second-brain"]);
  assert.equal((await ask("initialize", { protocolVersion: "1999-01-01" })).result.protocolVersion, "2025-11-25");
  const note = await mcp({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.deepEqual([note.status, await note.text()], [202, ""]);
  assert.deepEqual((await ask("ping")).result, {});
  const { tools } = (await ask("tools/list")).result;
  assert.deepEqual(tools.map((t) => t.name), ["search", "get_note", "list_with_history", "open_issues"]);
  assert.ok(tools.every((t) => t.annotations.readOnlyHint));
  assert.equal((await ask("prompts/list")).error.code, -32601);
  assert.equal((await mcp("nonsense")).status, 400);
  assert.equal((await visit("/mcp", { headers: { authorization: "Bearer m" } })).status, 405);
});

test("and the current way, where every request names its version", async () => {
  const found = await (await modern("server/discover")).json();
  assert.equal(found.result.resultType, "complete");
  assert.ok(found.result.supportedVersions.includes(V));
  const { result } = await (await modern("tools/call", { name: "search", arguments: { words: "growth" } })).json();
  assert.equal(JSON.parse(result.content[0].text).total, 1);
  assert.equal((await modern("tools/call", { name: "search" }, { "mcp-name": "=?base64?c2VhcmNo?=" })).status, 200);
  const problem = async (response) => [response.status, (await response.json()).error.code];
  assert.deepEqual(await problem(await modern("tools/list", {}, { "mcp-method": "ping" })), [400, -32020]);
  assert.deepEqual(await problem(await modern("tools/call", { name: "search" }, { "mcp-name": "get_note" })), [400, -32020]);
  assert.deepEqual(await problem(await modern("tools/list", {}, {}, "2030-01-01")), [400, -32022]);
  assert.deepEqual(await problem(await modern("prompts/list")), [404, -32601]);
});

test("Claude reads notes, lists by any of their names, and issues, and changes nothing", async () => {
  const before = env.DB.sqlite.prepare("SELECT total_changes() AS n").get().n;
  assert.deepEqual((await use("search", { city: "Jaipur" })).rows.map((r) => r.title), ["Lens Corner", "Niros"]);
  assert.equal((await use("search", { list: "Marketing Sites" })).total, 1);
  assert.equal((await use("get_note", { path: "Places/a.md" })).title, "Lens Corner");
  assert.equal((await use("list_with_history", { list: "marketing sites" })).ended[0].reason, "too basic");
  assert.equal((await use("list_with_history", {})).lists.length, 1);
  assert.equal((await use("open_issues", {})).total, 1);
  assert.match((await use("get_note", { path: "x.md" })).content[0].text, /no note at this path/);
  assert.match((await use("search", { list: "Spectacles" })).content[0].text, /no list named "Spectacles"/);
  assert.equal((await ask("tools/call", { name: "constructor" })).error.code, -32602);
  assert.equal(env.DB.sqlite.prepare("SELECT total_changes() AS n").get().n, before);
});
