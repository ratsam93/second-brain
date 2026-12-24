// Cloudflare's tool is renewed only when the program asks for a newer one.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { cloudflareTool } from "../deploy.mjs";

test("it is installed if it is missing or older than what the program asks for, and else left alone", async () => {
  const folder = mkdtempSync(join(tmpdir(), "tool-")), ran = [];
  after(() => rmSync(folder, { recursive: true, force: true }));
  const wanted = join(folder, "package-lock.json"), there = join(folder, "node_modules", ".package-lock.json");
  let ok = true;
  const go = async () => {
    ran.length = 0;
    await cloudflareTool(() => {}, { run: async (program, args) => { ran.push(args.slice(1).join(" ")); return { ok, all: "the reason" }; } }, folder);
    return ran.length;
  };
  writeFileSync(wanted, "{}");
  utimesSync(wanted, 1000, 1000);
  assert.equal(await go(), 1);
  assert.equal(ran[0], `ci --prefix ${folder} --no-fund --no-audit`);
  mkdirSync(join(folder, "node_modules"));
  writeFileSync(there, "{}");
  utimesSync(there, 2000, 2000);
  assert.equal(await go(), 0);
  utimesSync(wanted, 3000, 3000);
  ok = false;
  await assert.rejects(go(), /Nothing was changed: .*the reason/s);
});
