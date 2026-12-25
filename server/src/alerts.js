// What the PC reports after a run, and one message when something stops or works again.

import { local } from "./message.js";

const HOUR = 3600_000, DAY = 24 * HOUR;
const CLAUDE = { ok: "Claude works", logged_out: "Claude is signed out",
                 no_plan: "Claude does not accept the plan of the account on your PC", limit: "Claude's limit is used up",
                 error: "Claude gave an error", unused: "Claude was not needed" };
const bad = (claude) => ["logged_out", "no_plan", "limit"].includes(claude);

const count = (value) => Math.max(0, Math.trunc(Number(value)) || 0);
const strings = (value, most) => (Array.isArray(value) ? value : []).slice(0, most).map((v) => String(v).slice(0, 100));
const time = (value) => (Number.isNaN(Date.parse(value)) ? "" : new Date(value).toISOString());

export async function saveReport(db, user, given, now) {
  const report = {
    read: count(given.read), failed: count(given.failed), collected: count(given.collected),
    connected: count(given.connected), claude: Object.hasOwn(CLAUDE, given.claude) ? given.claude : "error",
    backup_error: String(given.backup_error ?? "").slice(0, 200),
    downloads_failed_in_a_row: count(given.downloads_failed_in_a_row),
    claude_calls: count(given.claude_calls), claude_seconds: count(given.claude_seconds),
    stuck: strings(given.stuck, 5), errors: strings(given.errors, 10),
  };
  const last = await db.prepare("SELECT claude, bad_since, backup_at FROM reports WHERE user_id = ?")
    .bind(user).first();
  // A run that did not need Claude does not show that it works again.
  const claude = report.claude === "unused" && ["logged_out", "no_plan"].includes(last?.claude) ? last.claude : report.claude;
  const since = bad(claude) ? last?.bad_since || now : "";
  await db.prepare("INSERT OR REPLACE INTO reports (user_id, at, data, claude, bad_since, backup_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(user, now, JSON.stringify(report), claude, since, time(given.backup_at) || last?.backup_at || "").run();
}

export async function lastRun(db, user, zone) {
  const row = await db.prepare("SELECT at, data, backup_at FROM reports WHERE user_id = ?").bind(user).first();
  if (!row) return "";
  const r = JSON.parse(row.data);
  return [
    `Last run: ${local(row.at, zone)}. Collected ${r.collected}, read ${r.read}, not read ${r.failed}, `
      + `linked ${r.connected}. ${CLAUDE[r.claude]}.`,
    r.claude_calls && `Claude was asked ${r.claude_calls} times, ${r.claude_seconds} seconds in all.`,
    `Last backup: ${row.backup_at ? local(row.backup_at, zone) : "none yet"}.`
      + (r.backup_error ? ` The newest one failed: ${r.backup_error}.` : ""),
    r.downloads_failed_in_a_row && `Downloads that failed in a row: ${r.downloads_failed_in_a_row}.`,
    r.stuck.length && `Still not read: ${r.stuck.join("; ")}.`,
    r.errors.length && `Steps that failed: ${r.errors.join(", ")}.`,
  ].filter(Boolean).join("\n");
}

const SOLVED = {
  pc: "Your PC is collecting your saved items again.",
  claude: "Claude works again on your PC.",
  backup: "Backups work again.",
  vps: "Your own server checks in again, so the fallback is back.",
  stuck: "The items that were stuck have been dealt with.",
  downloads: "Downloads work again.",
  telegram: "Telegram delivers your messages normally again.",
};

// Text: a problem. Empty: all is well. Undefined: not known, so nothing changes.
function problems({ items, seen, report, stamp }, hook, vpsUrl, now, zone) {
  const age = (iso) => now - Date.parse(iso);
  const run = report ? JSON.parse(report.data) : null;
  const found = { pc: "", claude: "", backup: "", vps: "", stuck: "", downloads: "", telegram: undefined };

  if (items.n && age(seen?.pc_at ?? items.first) > 48 * HOUR) {
    found.pc = `Items waiting for your PC: ${items.n}. It has not collected anything for `
      + `${Math.floor(age(seen?.pc_at ?? items.first) / DAY)} days. Please switch it on and sign in to Windows.`;
  }
  // Counted up to the last report, because a sleeping PC does not know whether it still lasts.
  if (bad(report?.claude) && Date.parse(report.at) - Date.parse(report.bad_since) > 6 * HOUR) {
    found.claude = (report.claude === "logged_out"
      ? "Claude is signed out on your PC, so nothing is being read. Please open Claude Code there and sign in."
      : report.claude === "no_plan"
      ? "Claude does not accept the plan of the account on your PC, so nothing is being read. Usually the plan has ended "
        + "or a payment is due: https://claude.ai/settings/billing. To use another account, run on your PC: claude auth login."
      : "Claude's usage limit is used up, so nothing is being read. It continues by itself once the limit resets.")
      + ` First noticed: ${local(report.bad_since, zone)}.`;
  }
  if (report?.backup_at && age(report.backup_at) > 3 * DAY) {
    found.backup = `The last backup that worked was on ${local(report.backup_at, zone)}.`
      + (run.backup_error ? ` The newest one failed: ${run.backup_error}.` : "");
  }
  if (vpsUrl && !(age(stamp?.checked_at) <= HOUR / 2)) {
    found.vps = "Your own server has not checked in for over 30 minutes, so there is no fallback right now. "
      + "Your messages are still being saved.";
  }
  // The PC asked for items after this one was sent and still did not take it.
  const missed = items.oldest && age(items.oldest) > DAY && Date.parse(seen?.pc_at) > Date.parse(items.oldest) + HOUR / 6;
  // While Claude is off, notes wait on the PC for that reason, which has its own message.
  if (!missed && run?.stuck.length && bad(report.claude)) {
    found.stuck = undefined;
  } else if (missed || run?.stuck.length) {
    found.stuck = "Something you saved has been stuck for over a day, although your PC was on"
      + (run?.stuck.length ? `: ${run.stuck.join("; ")}.` : ". Send /status to see what is waiting.");
  }
  if (run?.downloads_failed_in_a_row >= 3) {
    found.downloads = `The last ${run.downloads_failed_in_a_row} downloads failed in a row. `
      + "The video downloader on your PC may need an update.";
  }
  if (hook?.url !== undefined) {
    const own = [seen?.address, stamp?.address].filter(Boolean);
    const allowed = [...own, vpsUrl].filter(Boolean).map((a) => `${new URL(a).origin}/telegram`);
    found.telegram = !hook.url ? "Telegram is not connected to your server, so new messages are not saved. "
        + "On your PC, run: python -m brain connect"
      : own.length && !allowed.includes(hook.url) ? "Telegram sends your messages to an address that is not yours. "
        + "On your PC, run: python -m brain connect"
      // Telegram keeps the last error after it was solved, so it only counts while something is held back.
      : hook.pending_update_count > 0 && hook.last_error_date * 1000 > now - HOUR ? "Telegram had trouble delivering your messages in the last hour: "
        + `${hook.last_error_message || "no reason given"}. It keeps trying, so nothing is lost yet.`
      : "";
  }
  return found;
}

// Corrections and the like wait for the PC too, but they may need Claude, so they never count as stuck.
const WAITING = (user) => `SELECT created_at, updated_at FROM items WHERE user_id = ${user} AND status = 'waiting' AND kind <> 'question'
  UNION ALL SELECT created_at, NULL FROM commands WHERE user_id = ${user} AND status = 'waiting'`;

// Says what is new and what is solved. Written down only after the message went out, so a failed one is
// sent again next hour.
async function tell(env, user, found, open, now, say) {
  for (const [problem, text] of Object.entries(found)) {
    if (text && !open.has(problem)) {
      await say(text);
      await env.DB.prepare("INSERT INTO alerts (user_id, problem, since) VALUES (?, ?, ?)")
        .bind(user, problem, new Date(now).toISOString()).run();
    } else if (text === "" && open.has(problem)) {
      await say(SOLVED[problem]);
      await env.DB.prepare("DELETE FROM alerts WHERE user_id = ? AND problem = ?").bind(user, problem).run();
    }
  }
}

export async function checkAlerts(env, user, zone, telegram, say) {
  const one = (sql) => env.DB.prepare(sql).bind(user);
  const [items, seen, report, stamp, alerts] = (await env.DB.batch([
    one(`SELECT COUNT(*) AS n, MIN(created_at) AS first, MIN(updated_at) AS oldest FROM (${WAITING("?1")})`),
    one("SELECT pc_at, address FROM seen WHERE user_id = ?"),
    one("SELECT at, data, claude, bad_since, backup_at FROM reports WHERE user_id = ?"),
    one("SELECT checked_at, address FROM stamps WHERE user_id = ?"),
    one("SELECT problem FROM alerts WHERE user_id = ?"),
  ])).map((r) => r.results);
  const hook = await telegram(env, "getWebhookInfo", {}).catch(() => null);
  const now = Date.now();
  const found = problems({ items: items[0], seen: seen[0], report: report[0], stamp: stamp[0] },
    hook, env.VPS_URL, now, zone);
  await tell(env, user, found, new Set(alerts.map((a) => a.problem)), now, say);
}

// Each guest with a PC hears about that PC, and about nothing else. One call reads them all, and only so
// many messages go out in one hour, because of the 50 calls a request may make.
export async function checkGuests(env, zone, say) {
  const { results } = await env.DB.prepare(
    `SELECT p.user_id, s.pc_at, r.at, r.data, r.claude, r.bad_since, r.backup_at,
       (SELECT json_group_array(problem) FROM alerts a WHERE a.user_id = p.user_id) AS open,
       (SELECT json_object('n', COUNT(*), 'first', MIN(created_at), 'oldest', MIN(updated_at)) FROM (${WAITING("p.user_id")})) AS items
     FROM people p LEFT JOIN seen s ON s.user_id = p.user_id LEFT JOIN reports r ON r.user_id = p.user_id
     WHERE p.status = 'active' AND p.pc_key_hash <> ''`).all();
  const now = Date.now();
  let left = 6;
  for (const row of results) {
    if (left <= 0) return;
    const found = problems({ items: JSON.parse(row.items), seen: row.pc_at && { pc_at: row.pc_at }, report: row.at && row },
      null, "", now, zone);
    // Someone who has blocked the bot must not keep the others from being told.
    await tell(env, row.user_id, found, new Set(JSON.parse(row.open)), now, (text) => {
      left--;
      return say(row.user_id, text);
    }).catch((error) => console.log(`telling a guest failed: ${error?.name}`));
  }
}
