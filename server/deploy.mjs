// node server/deploy.mjs   Run on the PC. Puts the committed version live, wherever your server is: at Cloudflare
// (and on your own server behind it), on your own server alone, or on this PC. SERVER_KIND in .env says which.
// It stops at the first problem, and says what is live by then. It ends with 1 if the new version is live nowhere, and
// with 3 if it may be live somewhere: brain/update.py goes back to the version before only after a 1.
import { spawn } from "node:child_process";
import { constants, copyFileSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const SERVER = fileURLToPath(new URL(".", import.meta.url));
export const WRANGLER = fileURLToPath(new URL("node_modules/wrangler/bin/wrangler.js", import.meta.url));
export const CONFIG = fileURLToPath(new URL("wrangler.local.jsonc", import.meta.url)); // made by writeConfig()
const LIVE = "refs/second-brain/live", BEFORE = "refs/second-brain/before"; // see brain/update.py
export const FOLDER = "/opt/second-brain"; // on your own server
export const HOST = /^[\w.-]+@[\w.-]+$/;
export const ENV_FILE = `${ROOT}.env`;

// Which account at Cloudflare, for people whose sign-in opens several.
export const account = () => {
  const id = readEnv().CLOUDFLARE_ACCOUNT_ID;
  return id ? { CLOUDFLARE_ACCOUNT_ID: id } : {};
};

// Everything it does to the world goes through these three, so that a test can stand in.
export const real = {
  run: (program, args, { cwd = ROOT, input, env } = {}) => new Promise((resolve) => {
    const child = spawn(program, args, { cwd, windowsHide: true, env: { ...process.env, CI: "true", ...account(), ...env } });
    const out = [], all = [];
    child.stdout.on("data", (d) => { out.push(d); all.push(d); });
    child.stderr.on("data", (d) => all.push(d));
    child.stdin.on("error", () => {}); // the program stopped early, and its result says so
    child.on("error", () => resolve({ ok: false, out: Buffer.alloc(0), all: `${program} was not found` }));
    child.on("close", (code) => resolve({ ok: code === 0, out: Buffer.concat(out), all: Buffer.concat(all).toString() }));
    child.stdin.end(input);
  }),
  version: async (url) => {
    const response = await fetch(`${url}/`, { signal: AbortSignal.timeout(15000), cache: "no-store" });
    return response.ok ? response.headers.get("x-version") : null;
  },
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  // `python -m brain serve` sees this file change and starts the server again.
  mark: (now) => writeFileSync(`${SERVER}/version`, `${now}\n`),
  // The database of a server on this PC that does not run, so nothing writes to it.
  copy: (now) => {
    const files = readdirSync(`${ROOT}data`).filter((name) => /^brain\.sqlite(-wal)?$/.test(name));
    if (!files.includes("brain.sqlite")) throw new Error("Nothing was changed: the server does not answer, and its database is not in the folder data.");
    // A name of its own each time: a second try must not write over the good copy.
    const copy = `before-${now}-${new Date().toISOString().replace(/\D/g, "").slice(0, 17)}.sqlite`;
    for (const name of files) copyFileSync(`${ROOT}data/${name}`, `${ROOT}data/${copy}${name.slice("brain.sqlite".length)}`, constants.COPYFILE_EXCL);
    return `data/${copy}`;
  },
};

// Gets Cloudflare's tool if it is missing, or if a new version of the program asks for a newer one.
export async function cloudflareTool(say, { run } = real, folder = SERVER) {
  const changed = (...path) => statSync(join(folder, ...path), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  // npm writes this file last, so without it an installation stopped half-way.
  if (changed("node_modules", ".package-lock.json") > changed("package-lock.json")) return;
  say("Getting Cloudflare's tool ...");
  const npm = join(process.execPath, "..", "node_modules", "npm", "bin", "npm-cli.js");
  const done = await run(process.execPath, [npm, "ci", "--prefix", folder, "--no-fund", "--no-audit"]);
  if (!done.ok) throw new Error(`Nothing was changed: Cloudflare's tool could not be installed.\n\n${done.all.slice(-2000)}`);
}

export const composeFile = (kind) => (kind === "own" ? "home/compose.yml" : "vps/compose.yml");

// Sends exactly the committed files, with the line ends that Linux needs, and starts them.
export async function sendFiles({ host, kind }, now, need, problem) {
  const files = await need(problem, "git", ["-c", "core.autocrlf=false", "-c", "tar.umask=022", "archive", "HEAD:server"]);
  const compose = `docker compose -f ${composeFile(kind)}`;
  await need(problem, "ssh", ["-o", "BatchMode=yes", host,
    `set -e; cd ${FOLDER}; tar -xf -; echo ${now} > version; ${compose} build --pull; ${compose} up -d`], { input: files });
}

export async function deploy({ kind = "cloudflare", server, vps, host }, say, { run, version, wait, mark, copy } = real) {
  const need = async (problem, ...command) => {
    const done = await run(...command);
    if (!done.ok) throw new Error(`${problem}\n\n${done.all.slice(-3000)}`);
    return done.out;
  };
  // From here on the new version may be live.
  // git keeps that too, so that brain/update.py knows it even if this is stopped.
  const git = async (...words) => (await run("git", words)).ok;
  const mayBeLive = async () => (await git("show-ref", "--verify", "--quiet", LIVE)) || !(await need("git could not store which version goes live.", "git", ["update-ref", LIVE, "HEAD"]));
  const settled = async () => { for (const ref of [LIVE, BEFORE]) await git("update-ref", "-d", ref); };
  const live = async (work) => { try { return await work(); } catch (error) { throw Object.assign(error, { live: true }); } };
  const answers = async (servers) => {
    say("Checking that the new version answers ...");
    for (const [name, url] of servers) {
      let found;
      for (let n = 0; url && found !== now; n++) {
        if (n === 18) throw new Error(`${name} does not report version ${now} at ${url}, but ${found || "none"}. Run this again.`);
        if (n) await wait(5000);
        found = await version(url).catch(() => null);
      }
    }
  };
  if (!server) throw new Error("Fill in SERVER_URL in .env.");
  if ((vps || kind === "own") && !HOST.test(host ?? "")) {
    throw new Error("Fill in VPS_SSH in .env, such as root@203.0.113.5: the sign-in for your own server.");
  }
  const changes = await need("git does not work here.", "git", ["status", "--porcelain", "--", "server", "brain", "tests"]);
  if (changes.length) {
    throw new Error(`Nothing was changed: these files are not committed yet.\n\n${changes}`);
  }
  const now = (await need("There is no commit yet.", "git", ["rev-parse", "--short", "HEAD"])).toString().trim();

  if (kind === "cloudflare" && !vps) say("VPS_URL in .env is empty, so this is without a server of your own.");
  say(`Version ${now}. Running all tests, about two minutes ...`);
  // Each file of the PC's tests on its own, three at a time next to the server's.
  const files = readdirSync(`${ROOT}/tests`).filter((f) => /^test_\w+\.py$/.test(f)).map((f) => `tests.${f.slice(0, -3)}`);
  const tests = [], some = async () => { while (files.length) tests.push(await run("python", ["-m", "unittest", files.shift()])); };
  await Promise.all([run(process.execPath, ["--test"], { cwd: SERVER }).then((t) => tests.push(t)), some(), some(), some()]);
  const bad = tests.filter((t) => !t.ok);
  if (bad.length) throw new Error(`Nothing was changed: a test failed.\n\n${bad.map((t) => t.all.slice(-3000)).join("\n\n")}`);

  say("Making a backup of the server ...");
  let down = false;
  const backup = await run("python", ["-m", "brain", "backup"]);
  if (!backup.ok) {
    let up = null;
    for (let n = 0; n < 3 && !up; n++) { if (n) await wait(5000); up = await version(server).catch(() => null); }
    if (up) throw new Error(`Nothing was changed: the backup failed.\n\n${backup.all.slice(-3000)}`);
    // Otherwise a version that does not start could never be repaired.
    down = true;
    say(kind === "pc" ? `The server does not answer. Its database was copied to ${copy(now)}, and the update goes on to repair it.`
      : "The server does not answer, so there is no new backup. The daily ones are in the vault, in .brain/backups. The update goes on to repair the server.");
  }
  if (kind !== "cloudflare") {
    // These update their own database when they start.
    say("Updating the server ...");
    await mayBeLive();
    await live(async () => {
      if (kind === "own") await sendFiles({ host, kind }, now, need, "The server was not updated. The old version should still be live. Run this again.");
      else await mark(now);
      // What starts it may have given up too. If it runs already, this does nothing.
      if (kind === "pc" && down) await run("powershell", ["-NoProfile", "-Command", "Start-ScheduledTask 'Second brain server'"]);
      await answers([["The server", server]]);
    });
    await settled();
    return say(`Done. Version ${now} is live.`);
  }
  say("Updating the database ...");
  // Only adds to the database, so the version that is live goes on working.
  await need("The database was not updated. The old version is still live.",
    process.execPath, [WRANGLER, "d1", "migrations", "apply", "second-brain", "--remote", "--config", CONFIG], { cwd: SERVER });
  say("Updating Cloudflare ...");
  const earlier = await mayBeLive();
  const sent = await run(process.execPath, [WRANGLER, "deploy", "--var", `VERSION:${now}`, "--config", CONFIG], { cwd: SERVER });
  if (!sent.ok) {
    // It can also fail after the new version is live, for example at the times when Cloudflare starts it.
    let old = !/uploaded|deployed|trigger|version id/i.test(sent.all);
    for (let n = 0; old && n < 3; n++) { if (n) await wait(5000); const found = await version(server).catch(() => null); old = Boolean(found) && found !== now; }
    if (old && !earlier) await git("update-ref", "-d", LIVE);
    throw Object.assign(new Error(`${old ? "Cloudflare was not updated. The old version is still live." : "Cloudflare did not finish. It may have the new version already. Run this again."}\n\n${sent.all.slice(-3000)}`), { live: !old });
  }

  await live(async () => {
    if (vps) {
      say("Updating your own server ...");
      await sendFiles({ host, kind }, now, need, "Cloudflare has the new version, but your own server was not updated. Run this again.");
    }
    await answers([["Cloudflare", server], ["Your own server", vps]]);
  });
  await settled();
  say(`Done. Version ${now} is live${vps ? " on both servers" : ""}.`);
}

export const readEnv = (file = ENV_FILE) => Object.fromEntries((existsSync(file) ? readFileSync(file, "utf8") : "").replace(/^\uFEFF/, "")
  .split(/\r?\n/).filter((line) => /^\s*[A-Z_]+\s*=/.test(line))
  .map((line) => [line.split("=")[0].trim(), line.slice(line.indexOf("=") + 1).trim().replace(/^['"]|['"]$/g, "")]));

// Puts values into .env and leaves everything else in it as it is.
export function writeEnv(values, file = ENV_FILE) {
  const text = readFileSync(file, "utf8"), end = text.includes("\r\n") ? "\r\n" : "\n", left = new Map(Object.entries(values));
  // Every line with that name, because the last one counts.
  const lines = text.split(/\r?\n/).map((line) => {
    const name = line.match(/^\s*([A-Z_]+)\s*=/)?.[1];
    if (!Object.hasOwn(values, name ?? "")) return line;
    left.delete(name);
    return `${name}=${values[name]}`;
  });
  if (left.size && lines.at(-1) === "") lines.pop();
  lines.push(...[...left].map(([name, value]) => `${name}=${value}`), ...(left.size ? [""] : []));
  writeFileSync(file, lines.join(end)); // in place, so that it keeps its access rights
}

// Gives secrets to the server, wherever it is. An empty value takes one away. They go through standard input, so
// that they show in no list of running programs. `alsoBehind`: also to your own server behind Cloudflare.
export async function giveSecrets({ kind, host, vps, file }, secrets, say, { run }, { alsoBehind = false, has = Object.keys(secrets) } = {}) {
  const need = async (problem, ...command) => {
    const done = await run(...command);
    if (!done.ok) throw new Error(`${problem}\n\n${done.all.slice(-2000)}`);
  };
  if (kind === "pc") return writeEnv(secrets, file); // `python -m brain serve` sees it and starts the server again
  if (kind !== "own") {
    // It refuses to take away what it does not have. `has` says what that is.
    const changes = Object.entries(secrets).filter(([name, value]) => value || has.includes(name)).map(([name, value]) => [name, value || null]);
    if (changes.length) {
      await need("Cloudflare did not take it. Nothing was changed.", process.execPath, [WRANGLER, "secret", "bulk"],
        { cwd: SERVER, input: JSON.stringify(Object.fromEntries(changes)) });
    }
    if (!vps || !alsoBehind) return;
    say("The same on your own server ...");
  }
  const names = Object.keys(secrets).map((k) => `-e '^${k}='`).join(" ");
  await need(kind === "own" ? "Your server did not take it. Run this again." : "Cloudflare is ready, but your own server was not changed. Run this again.",
    "ssh", ["-o", "BatchMode=yes", host, `set -e; cd ${FOLDER}; umask 077; { grep -v ${names} .env || true; cat; } > .env.new; mv .env.new .env; `
      + `docker compose -f ${composeFile(kind)} up -d second-brain`],
    { input: Object.entries(secrets).filter(([, v]) => v).map(([k, v]) => `${k}=${v}\n`).join("") });
}

// From .env on the PC.
export function settings(file = ENV_FILE) {
  const cfg = readEnv(file);
  return { all: cfg, kind: cfg.SERVER_KIND || "cloudflare", server: cfg.SERVER_URL?.replace(/\/+$/, ""), vps: cfg.VPS_URL?.replace(/\/+$/, ""), host: cfg.VPS_SSH,
    pcKey: cfg.SERVER_KEY, database: cfg.DATABASE_ID, timezone: cfg.TIMEZONE };
}

// The shared settings for Cloudflare with your own values in them.
export function ownConfig(shared, { vps, host, database, timezone }) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(database ?? "")) {
    throw new Error("Nothing was changed. Fill in DATABASE_ID in .env: the ID of the database second-brain at Cloudflare.");
  }
  if (host && !vps) throw new Error("Nothing was changed. Fill in VPS_URL in .env: the address of your own server.");
  let text = shared;
  for (const [name, value] of [["database_id", database], ["VPS_URL", vps], ["TIMEZONE", timezone]]) {
    if (!value) continue;
    const place = new RegExp(`("${name}":\\s*)"[^"]*"`);
    if (!place.test(text)) throw new Error(`Nothing was changed. ${name} is missing in server/wrangler.jsonc.`);
    text = text.replace(place, (_, before) => before + JSON.stringify(value));
  }
  return text;
}

export const writeConfig = (cfg) => writeFileSync(CONFIG, ownConfig(readFileSync(`${SERVER}/wrangler.jsonc`, "utf8"), cfg));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const cfg = settings();
    if (cfg.kind === "cloudflare") {
      writeConfig(cfg);
      await cloudflareTool(console.log);
    }
    await deploy(cfg, console.log);
  } catch (error) {
    console.error(`\n${error.message}`);
    process.exitCode = error.live ? 3 : 1;
  }
}
