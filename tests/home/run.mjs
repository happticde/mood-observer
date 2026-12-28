import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { createServer as secureServer } from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import { certificate } from "../postgres/sessions/browser.mjs";
import { desktop } from "./browser.mjs";
import { operate } from "./manual.mjs";
import { publisher } from "./publisher.mjs";
import { together } from "./together.mjs";

const [database, builder, sdk, mode, transport] = process.argv.slice(2);
const manual = mode === "manual";
const paired = mode === "android" || mode === "emulator";
const usb = manual || paired;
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
  return (usb ? "http" : "https") + "://127.0.0.1:" + server.address().port;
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
const controller = new AbortController();
process.on("exit", shutdown);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {
  if (!paired) process.exit(1);
  process.exitCode = 1;
  controller.abort(Error("Two-device check interrupted"));
});

async function start(name, origin) {
  const id = identity(name);
  container = docker("run", "--rm", "-d", "--init", "--pull=never", "--network=container:" + database,
    "--volumes-from", builder + ":ro", "-w", "/out", sdk, "dotnet", "Home.dll", origin, id);
  for (let i = 0; i < 60; ++i) {
    const response = await fetch(service + "/instance", {
      headers: { Origin: origin }, redirect: "error", signal: AbortSignal.timeout(1000),
    }).catch(() => null);
    if (response?.ok) {
      assert.ok(await response.text() === id, "Service started with a different identity");
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("access-control-allow-origin"), origin);
      assert.ok(!response.headers.has("set-cookie") && !response.headers.has("access-control-allow-credentials"));
      return;
    }
    await delay(150);
  }
  throw Error("Home service did not start");
}

async function boundaries(origin) {
  for (const [status, headers, path = "/instance", method = "GET"] of [
    [403, {}], [403, { Origin: "https://other.invalid" }],
    [400, { Origin: origin, "X-Account-Id": "synthetic" }], [400, { Origin: origin }, "/instance?test"],
    [404, { Origin: origin }, "/login"], [405, { Origin: origin }, "/instance", "POST"],
  ]) {
    const reply = await fetch(service + path, { method, headers, redirect: "error" });
    assert.equal(reply.status, status);
    assert.equal(await reply.text(), "");
    if (status === 403) assert.ok(!reply.headers.has("access-control-allow-origin"));
  }
  console.log("Instance origin, read-only route and response checks passed.");
}

// Desktop automation pins this run's test certificate. USB uses two direct loopback ports.
const tls = usb ? null : certificate();
const site = usb ? createServer() : secureServer(tls);
let probes = 0;
const gateway = usb ? null : secureServer(tls, (req, res) => {
  if (req.method !== "GET" || req.url !== "/instance") return res.writeHead(404).end();
  ++probes;
  const upstream = request(service + "/instance", { headers: req.headers }, response => {
    response.pipe(res.writeHead(response.statusCode, response.headers));
  });
  upstream.on("error", () => res.destroy()).end();
});
try {
  const api = usb ? service : await listen(gateway);
  const publish = publisher(api, instance);
  site.on("request", (req, res) => {
    if (paired && /^\/[a-f0-9-]{36}$/.test(req.url))
      return res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" }).end("<title>Fixture</title>");
    publish(req, res);
  });
  const origin = await listen(site);
  await start("first", origin);
  await boundaries(origin);
  const fixture = {
    origin, api, instance, pin: tls?.pin, requests: () => probes,
    signal: controller.signal,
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
  if (paired) await together(fixture, mode, transport);
  else await (manual ? operate : desktop)(fixture);
  assert.ok(identity("first") === instance, "Original instance changed");
} finally {
  if (site.listening) close(site);
  if (gateway) close(gateway);
  shutdown();
}
