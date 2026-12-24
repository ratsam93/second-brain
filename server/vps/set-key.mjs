// node server/vps/set-key.mjs   Run on the PC. Makes a new key for your own server, gives it to Cloudflare
// and to that server, and takes the PC's key off that server. The key is never shown and need not be kept:
// run this again for a new one. If it stops half-way, run it again: until then Cloudflare works alone.
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { FOLDER, SERVER, WRANGLER, real, settings } from "../deploy.mjs";

// What an address answers to a key. The question is marked as being about notes that no copy has, so no AI is asked.
const world = { run: real.run, wait: real.wait,
  status: async (url, key, body) => (await fetch(url, { method: body ? "POST" : "GET", signal: AbortSignal.timeout(20000),
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body && JSON.stringify(body) })).status };
const QUESTION = { question: "test", graph_at: "none" };

export async function setKey({ server, vps, host, pcKey }, say, { run, wait, status } = world) {
  if (!server || !vps || !pcKey) throw new Error("Needed in .env: SERVER_URL, SERVER_KEY and VPS_URL.");
  if (!/^[\w.-]+@[\w.-]+$/.test(host ?? "")) throw new Error("Fill in VPS_SSH in .env, such as root@203.0.113.5.");
  const need = async (problem, ...command) => {
    const done = await run(...command);
    if (!done.ok) throw new Error(`${problem}\n\n${done.all.slice(-2000)}`);
  };
  const until = async (problem, works) => {
    for (let n = 0; !await works().catch(() => false); n++) {
      if (n === 24) throw new Error(problem);
      await wait(5000);
    }
  };
  const ssh = (command, input) => ["ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host, `set -e; cd ${FOLDER}; ${command}`], { input }];

  await need("Nothing was changed: your own server cannot be reached.", ...ssh("test -w .env"));
  const key = randomBytes(32).toString("hex");
  say("Giving the new key to Cloudflare ...");
  // Through standard input, so that it shows in no list of running programs.
  await need("Cloudflare did not take the key. Your own server was not changed.",
    process.execPath, [WRANGLER, "secret", "put", "VPS_KEY"], { cwd: SERVER, input: key });
  await until("Cloudflare does not accept the new key yet. Run this again.",
    async () => await status(`${server}/pc/health`, key) === 200);
  if (await status(`${server}/pc/items`, key) !== 403) throw new Error("Stopped: the new key can read your messages, and it must not.");

  say("Giving it to your own server, and taking the PC's key away there ...");
  await need("Your own server did not take the key. Run this again.", ...ssh("umask 077; read -r key; test ${#key} -eq 64; "
    + "{ grep -v -e '^VPS_KEY=' -e '^PC_KEY=' .env; printf 'VPS_KEY=%s\\n' \"$key\"; } > .env.new; mv .env.new .env; "
    + "docker compose -f vps/compose.yml up -d second-brain", `${key}\n`));
  await until("Your own server does not accept the new key. Run this again.", async () => {
    const found = await status(`${vps}/pc/ask`, key, QUESTION);
    return found === 409 || found === 200;
  });
  if (await status(`${vps}/pc/ask`, pcKey, QUESTION) !== 403) throw new Error("Your own server still accepts the PC's key. Run this again.");
  say("Done. Your own server has its own key, which cannot read your messages or files. The PC's key is gone from there.");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await setKey(settings(), console.log).catch((error) => { console.error(`\n${error.message}`); process.exitCode = 1; });
}
