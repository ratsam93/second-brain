// node server/wrangler.mjs deploy   Cloudflare's tool with your own settings from .env, see wrangler.jsonc.
import { spawnSync } from "node:child_process";
import { CONFIG, SERVER, WRANGLER, account, settings, writeConfig } from "./deploy.mjs";

try {
  writeConfig(settings());
  process.exitCode = spawnSync(process.execPath, [WRANGLER, ...process.argv.slice(2), "--config", CONFIG],
    { cwd: SERVER, stdio: "inherit", env: { ...process.env, ...account() } }).status ?? 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
