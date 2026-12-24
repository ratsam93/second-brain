// Runs the server on this PC with a stand-in Telegram: node dev/local.js [port] [database file]
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import worker from "../src/index.js";
import { TELEGRAM_KEY, bucket, database, initData, telegram } from "./fakes.js";

const [port = "8798", path = ":memory:"] = process.argv.slice(2);
const tg = telegram();
// GET /sent lists what went to Telegram, GET /files our own copies of files,
// GET /opened what the app gets from Telegram, and GET /hour runs the hourly job.
// With SQL_LOG set, every database call is written there, so that its cost can be counted.
// With LLM_URL set, questions go to a real model; Telegram stays a stand-in.
const { LLM_URL, LLM_KEY, LLM_MODEL } = process.env;
const realFetch = globalThis.fetch;
globalThis.fetch = (url, options) => (LLM_URL && String(url).startsWith(LLM_URL) ? realFetch : tg.fetch)(url, options);
const env = { DB: database(path), TELEGRAM_BOT_TOKEN: "test", WEBHOOK_SECRET: "test-hook",
              PC_KEY: "test-key", MCP_KEY: "test-mcp", TEST_TELEGRAM_KEY: TELEGRAM_KEY, FILES: bucket(), OWNER_ID: "7", LLM_URL, LLM_KEY, LLM_MODEL };

if (process.env.SQL_LOG) {
  const { sqlite } = env.DB, prepare = sqlite.prepare.bind(sqlite);
  sqlite.prepare = (sql) => {
    const statement = prepare(sql);
    const logged = (name) => (...values) => {
      appendFileSync(process.env.SQL_LOG, `${JSON.stringify([sql, values])}\n`);
      return statement[name](...values);
    };
    return { get: logged("get"), all: logged("all"), run: logged("run") };
  };
}

const host = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (request.url === "/sent") return response.end(JSON.stringify(tg.calls));
  if (request.url === "/files") return response.end(JSON.stringify([...env.FILES.files.keys()]));
  if (request.url === "/opened") return response.end(initData({ token: "test" }));
  if (request.url === "/hour") {
    await worker.scheduled({ cron: "17 * * * *" }, env);
    return response.end();
  }
  const answer = await worker.fetch(new Request(`http://127.0.0.1${request.url}`, {
    method: request.method, headers: request.headers,
    body: chunks.length ? Buffer.concat(chunks) : undefined,
  }), env, { waitUntil: () => {} });
  response.writeHead(answer.status, Object.fromEntries(answer.headers));
  response.end(Buffer.from(await answer.arrayBuffer()));
});
host.listen(Number(port), "127.0.0.1", () => console.log(`ready ${host.address().port}`));
