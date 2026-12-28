import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { createServer as secureServer } from "node:https";
import { certificate } from "../postgres/sessions/browser.mjs";
import { desktop } from "./browser.mjs";
import { operate } from "./manual.mjs";
import { publisher } from "./publisher.mjs";
import { ready, boundaries } from "./service-checks.mjs";

const [database, builder, sdk, mode] = process.argv.slice(2);
const manual = mode === "manual";
function docker(...args) {
  try {
    return execFileSync("docker", args, { encoding: "utf8", timeout: 30000, stdio: "pipe" }).trim();
  } catch {
    // Docker arguments can include the instance identifier.
    throw Error("Home fixture Docker command failed: " + args[0]);
  }
}
const service = "http://" + docker("port", database, "8080/tcp");
assert.match(service, /^http:\/\/127\.0\.0\.1:\d+$/);
function identity(name) {
  return docker("exec", database, "psql", "-XqAt", "-h", "/tmp", "-U", "mood_migration", "-d", name,
    "-c", "SELECT instance_id FROM mood.registration_policy");
}
const instance = identity("first");
assert.ok(instance !== identity("second"), "Expected distinct test instances");

async function listen(server) {
  await once(server.listen(0, "127.0.0.1"), "listening");
  return (manual ? "http" : "https") + "://127.0.0.1:" + server.address().port;
}
function close(server) {
  server.close();
  server.closeAllConnections();
}

let container;
function shutdown() {
  if (container) docker("stop", "-t", "2", container);
  container = undefined;
}
process.on("exit", shutdown);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(1));

async function start(name, origin) {
  const id = identity(name);
  container = docker("run", "--rm", "-d", "--init", "--pull=never", "--network=container:" + database,
    "--volumes-from", builder + ":ro", "-w", "/out", sdk, "dotnet", "Home.dll", origin, id);
  await ready(service, origin, id);
}

// Desktop automation pins this run's test certificate. USB uses two direct loopback ports.
const tls = manual ? null : certificate();
const site = manual ? createServer() : secureServer(tls);
let probes = 0;
const gateway = manual ? null : secureServer(tls, (req, res) => {
  if (req.method !== "GET" || req.url !== "/instance") return res.writeHead(404).end();
  ++probes;
  const upstream = request(service + "/instance", { headers: req.headers }, response => {
    response.pipe(res.writeHead(response.statusCode, response.headers));
  });
  upstream.on("error", () => res.destroy()).end();
});
try {
  const api = manual ? service : await listen(gateway);
  site.on("request", publisher(api, instance));
  const origin = await listen(site);
  await start("first", origin);
  await boundaries(service, origin);
  const fixture = {
    origin, api, instance, pin: tls?.pin, requests: () => probes,
    stop() {
      close(site);
      shutdown();
    },
    replace: () => start("second", origin),
    restore() {
      shutdown();
      return start("first", origin);
    },
  };
  await (manual ? operate : desktop)(fixture);
  assert.ok(identity("first") === instance, "Original instance changed");
} finally {
  if (site.listening) close(site);
  if (gateway) close(gateway);
  shutdown();
}
