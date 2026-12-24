// node server/claude-key.mjs   Run on the PC. Makes a new key with which your own Claude can read your notes (MCP),
// gives it to your server and puts it on the clipboard, for you to paste into Claude. It is never shown.
// node server/claude-key.mjs --here   does not use the clipboard: it adds the notes to Claude Code on this PC.
// Run it again for a new key. The old one stops at once, so then add it again wherever you use it.
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { giveSecrets, real, settings } from "./deploy.mjs";

// Marked so that Windows keeps it out of the clipboard history and does not send it to your other devices.
const COPY = `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Windows.Forms
$key = [Console]::In.ReadToEnd().Trim(); $data = New-Object System.Windows.Forms.DataObject
$data.SetText($key); $data.SetData('ExcludeClipboardContentFromMonitorProcessing', (New-Object IO.MemoryStream (,[byte[]](0,0,0,0))))
[System.Windows.Forms.Clipboard]::SetDataObject($data, $true, 5, 200)
if ([System.Windows.Forms.Clipboard]::GetText() -cne $key) { exit 1 }`;

const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
const world = { run: real.run, wait: real.wait,
  status: async (url, key, body) => (await fetch(url, { method: body ? "POST" : "GET", signal: AbortSignal.timeout(20000),
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body && JSON.stringify(body) })).status };

// PowerShell finds `claude` whichever way it was installed. The key stays in Claude's own settings on this PC.
const ADD = `$key = [Console]::In.ReadToEnd().Trim(); $ErrorActionPreference = 'SilentlyContinue'
claude mcp remove --scope user second-brain *> $null
claude mcp add --scope user --transport http second-brain $env:SECOND_BRAIN_MCP --header "Authorization: Bearer $key"
exit $LASTEXITCODE`;

// `here`: for Claude Code on this PC. Otherwise for claude.ai, which only reaches an address on the internet.
export async function claudeKey(cfg, say, { run, wait, status } = world, here = false) {
  const { server } = cfg;
  if (!server) throw new Error("Fill in SERVER_URL in .env.");
  const address = !here && cfg.all?.PUBLIC_URL ? cfg.all.PUBLIC_URL.replace(/\/+$/, "") : server;
  if (!here && !address.startsWith("https://")) {
    throw new Error("Nothing was changed. Your server is only on this PC, so Claude on the web or phone cannot reach it. "
      + "For Claude Code on this PC, run: node server/claude-key.mjs --here");
  }
  const need = async (problem, ...command) => {
    const done = await run(...command);
    if (!done.ok) throw new Error(`${problem}\n\n${done.all.slice(-2000)}`);
  };
  const key = randomBytes(32).toString("hex");
  say("Giving a new key to your server ...");
  await giveSecrets(cfg, { MCP_KEY: key }, say, { run });
  for (let n = 0; await status(`${server}/mcp`, key, PING).catch(() => 0) !== 200; n++) {
    if (n === 24) throw new Error("The server does not accept the new key yet. Run this again.");
    await wait(5000);
  }
  // It opens the notes, read-only, and nothing that the PC's key opens.
  if (await status(`${server}/pc/items`, key) !== 403) throw new Error("Stopped: the new key can read your messages, and it must not.");
  if (here) {
    await need("The key works, but Claude Code did not take it. Is `claude` installed? Then run this again.",
      "powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ADD],
      { input: key, env: { SECOND_BRAIN_MCP: `${server}/mcp` } });
    return say("Done. Claude Code on this PC can read your notes now. Start it anew and ask it about something you saved.");
  }
  await need("The key works but could not be copied. Run this again.",
    "powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", COPY], { input: key });
  say(`Done. The key is on your clipboard. Paste it into Claude now, before you copy anything else.\nAddress for Claude: ${address}/mcp`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await claudeKey(settings(), console.log, world, process.argv.includes("--here")).catch((error) => { console.error(`\n${error.message}`); process.exitCode = 1; });
}
