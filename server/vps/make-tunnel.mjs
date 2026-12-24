// node vps/make-tunnel.mjs brain.example.com user@server
// Run once on the PC. Creates the tunnel with your `wrangler login` and sends the server a key that
// can run only this tunnel. The account sign-in never leaves this PC.
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

const [host, server] = process.argv.slice(2);
if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host ?? "") || !/^[\w.-]+@[\w.-]+$/.test(server ?? "")) {
  console.error("Use: node vps/make-tunnel.mjs brain.example.com user@server");
  process.exit(1);
}
const FOLDER = "/opt/second-brain/vps/tunnel", NAME = "second-brain";
// One fixed command line, because npx is a .cmd file on Windows.
const signIn = execFileSync("npx wrangler auth token --json", { shell: true, encoding: "utf8" });
const { token } = JSON.parse(signIn.slice(signIn.indexOf("{")));

async function api(path, body) {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method: body ? "POST" : "GET", body: body && JSON.stringify(body),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
  const data = await response.json();
  if (!data.success) throw new Error(`Cloudflare refused: ${data.errors.map((e) => e.message).join("; ")}`);
  return data.result;
}

const accounts = await api("/accounts");
if (accounts.length !== 1) throw new Error("this sign-in has more than one account");
const account = accounts[0].id;
const existing = await api(`/accounts/${account}/cfd_tunnel?name=${NAME}&is_deleted=false`);
if (existing.length) throw new Error(`a tunnel named ${NAME} already exists: ${existing[0].id}`);
if (process.argv.includes("--check")) {
  console.log("The sign-in can read tunnels, and the name is free.");
  process.exit(0);
}
const secret = randomBytes(32).toString("base64");
const { id } = await api(`/accounts/${account}/cfd_tunnel`, { name: NAME, config_src: "local", tunnel_secret: secret });
console.log(`Tunnel created: ${id}`);

const config = `tunnel: ${id}
credentials-file: /etc/tunnel/key.json
ingress:
  - hostname: ${host}
    service: http://second-brain:8080
  - service: http_status:404
`;
const key = JSON.stringify({ AccountTag: account, TunnelID: id, TunnelSecret: secret });
// Through standard input, so the key shows in no list of running programs. 65532 is cloudflared's user.
const send = (text, file) => spawnSync("ssh", ["-o", "BatchMode=yes", server,
  `umask 077 && mkdir -p ${FOLDER} && cat > ${FOLDER}/${file} && chown -R 65532:65532 ${FOLDER} && chmod 500 ${FOLDER} && chmod 400 ${FOLDER}/${file}`],
  { input: text, stdio: ["pipe", "inherit", "inherit"] }).status;
if (send(config, "config.yml") || send(key, "key.json")) {
  throw new Error(`the files did not reach the server. Delete the tunnel: npx wrangler tunnel delete ${id}`);
}
console.log(`Now set the DNS record: CNAME ${host.split(".")[0]} -> ${id}.cfargotunnel.com, Proxied`);
