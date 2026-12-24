// node vps/main.js   Settings come from the environment, see compose.yml.
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import worker from "../src/index.js";
import { PROVIDERS } from "../src/providers.js";
import { database } from "../src/sqlite.js";
import { check, model } from "./standby.js";

const NEEDED = ["PRIMARY_URL", "PUBLIC_URL", "WEBHOOK_SECRET", "OWNER_ID", "TELEGRAM_BOT_TOKEN", "VPS_KEY"];
const missing = NEEDED.filter((name) => !process.env[name]);
if (missing.length) {
  console.error(`Fill these in: ${missing.join(", ")}`);
  process.exit(1);
}
const file = new URL("../version", import.meta.url); // written by deploy.mjs
const env = { ...Object.fromEntries(NEEDED.map((n) => [n, process.env[n].trim()])),
              ...Object.fromEntries(PROVIDERS.map((p) => [p.key, process.env[p.key]?.trim()])),
              TIMEZONE: process.env.TIMEZONE, STANDBY: true,
              VERSION: existsSync(file) ? readFileSync(file, "utf8").trim() : "",
              DB: database(process.env.DB_FILE || "/data/brain.sqlite") };
env.DB.sqlite.exec("PRAGMA journal_mode = WAL");
env.AI = model(env);

const OPEN = ["GET /", "HEAD /", "POST /telegram", "POST /pc/ask"];
const MAX_BODY = 1_000_000;

createServer(async (request, response) => {
  try {
    const path = request.url.split("?")[0];
    // Cloudflare says how the visitor came. An unencrypted request could carry the key.
    if (request.headers["x-forwarded-proto"] === "http") {
      return response.writeHead(308, { location: `${env.PUBLIC_URL}${path}` }).end();
    }
    if (!OPEN.includes(`${request.method} ${path}`)) return response.writeHead(404).end("not found");
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      if ((size += chunk.length) > MAX_BODY) return response.writeHead(413).end();
      chunks.push(chunk);
    }
    const answer = await worker.fetch(new Request(`${env.PUBLIC_URL}${path}`, {
      method: request.method, headers: request.headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    }), env, { waitUntil: (work) => work.catch(() => {}) });
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    response.end(Buffer.from(await answer.arrayBuffer()));
  } catch (error) {
    console.log(`failed: ${error?.name}`);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
}).listen(Number(process.env.PORT) || 8080, () => console.log("ready"));

// One check at a time, every two minutes. Three failures in a row take about six minutes.
const every = Number(process.env.CHECK_SECONDS || 120) * 1000;
async function loop() {
  await check(env).catch((error) => console.log(`check failed: ${error?.name}`));
  setTimeout(loop, every);
}
loop();
process.on("SIGTERM", () => process.exit(0));
