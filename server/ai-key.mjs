// node server/ai-key.mjs   Run on the PC, once a key of another free AI is in .env, such as GROQ_API_KEY. Checks every
// key there and gives it to your server, wherever that is. Keys are never shown. Run it again after changing one, or
// with an empty line in .env to switch that AI off.
import { fileURLToPath } from "node:url";
import { HOST, SERVER, WRANGLER, giveSecrets, real, settings } from "./deploy.mjs";
import { PROVIDERS } from "./src/providers.js";

// Asks the provider itself. The names of its models, null if it refuses the key, and an error if it cannot say.
export async function models(provider, key) {
  const response = await fetch(provider.check ?? `${provider.base}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20000) });
  if ([400, 401, 403].includes(response.status)) return null;
  if (!response.ok) throw new Error(`${provider.name} has a problem right now.`);
  const said = await response.json();
  return (said.data ?? []).map((m) => String(m.id).replace(/^models\//, ""));
}

export const looksRight = (key) => /^[\w.:-]{16,300}$/.test(key);
export const modelsOf = (p) => [p.words, p.sees, p.hears].flat().filter(Boolean).map((how) => how.model);

const world = { run: real.run, models };

export async function aiKey(cfg, say, { run, models: ask } = world) {
  if (!cfg.server) throw new Error("Nothing was changed. Fill in SERVER_URL in .env.");
  if ((cfg.vps || cfg.kind === "own") && !HOST.test(cfg.host ?? "")) throw new Error("Nothing was changed. Fill in VPS_SSH in .env, such as root@203.0.113.5.");
  const given = PROVIDERS.map((p) => [p, cfg.all[p.key] ?? ""]), on = given.filter(([, key]) => key);
  for (const [p, key] of on) {
    if (!looksRight(key)) throw new Error(`Nothing was changed. ${p.key} in .env does not look like a key. Copy it again.`);
    const there = await ask(p, key).catch(() => { throw new Error(`Nothing was changed. ${p.name} has a problem right now. Run this again later.`); });
    if (!there) throw new Error(`Nothing was changed. ${p.name} does not accept ${p.key} in .env. Make a new key and copy it again.`);
    const missing = p.lists === false ? [] : modelsOf(p).filter((m) => !there.includes(m));
    if (missing.length) say(`${p.name} no longer offers ${missing.join(", ")}. The rest is used; ask for an update of the program.`);
  }
  let has;
  if (cfg.kind === "cloudflare") {
    const list = await run(process.execPath, [WRANGLER, "secret", "list"], { cwd: SERVER });
    if (!list.ok) throw new Error(`Nothing was changed. Cloudflare does not say which keys it has.\n\n${list.all.slice(-2000)}`);
    has = PROVIDERS.map((p) => p.key).filter((name) => String(list.out).includes(`"${name}"`));
  }
  say("Giving the keys to your server ...");
  await giveSecrets(cfg, Object.fromEntries(given.map(([p, key]) => [p.key, key])), say, { run }, { alsoBehind: true, has });
  say(on.length ? `Done. On: ${on.map(([p]) => p.name).join(", ")}. ${cfg.kind === "cloudflare" ? "They step in when Cloudflare's free AI does not answer." : "They answer in this order."}`
    : "Done. No other free AI is on.");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await aiKey(settings(), console.log).catch((error) => { console.error(`\n${error.message}`); process.exitCode = 1; });
}
