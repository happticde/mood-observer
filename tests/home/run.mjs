import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { createServer as secureServer } from "node:https";
import { certificate } from "../postgres/sessions/browser.mjs";
import { desktop } from "./browser.mjs";
import { enrollment } from "./enrollment.mjs";
import { operate } from "./manual.mjs";
import { publisher } from "./publisher.mjs";
import { ready, boundaries } from "./service-checks.mjs";

const [database, builder, sdk, mode] = process.argv.slice(2);
const manual = mode === "manual";
function run(args, input, logs = false) {
  const result = spawnSync("docker", args, { input, encoding: "utf8", timeout: 30000 });
  // Keep the query, returned rows and logs private, including on failure.
  if (result.status !== 0) throw Error("Home fixture Docker command failed: " + args[0]);
  return logs ? result.stdout + result.stderr : result.stdout.trim();
}
const docker = (...args) => run(args);
const service = "http://" + docker("port", database, "8080/tcp");
assert.match(service, /^http:\/\/127\.0\.0\.1:\d+$/);
const sql = (query, user = "mood_migration", name = "first") => run([
  "exec", "-i", database, "psql", "-XqAt", "-h", "/tmp", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", name,
], query);
function identity(name) {
  return sql("SELECT instance_id FROM mood.registration_policy", "mood_migration", name);
}
const instance = identity("first");
assert.ok(instance !== identity("second"), "Expected distinct test instances");

async function listen(server, port = 0) {
  await once(server.listen(port, "127.0.0.1"), "listening");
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
  container = docker("run", "--rm", "-d", "--init", "--ulimit", "core=0", "--pull=never", "--network=container:" + database,
    "--volumes-from", builder + ":ro", "-w", "/out", sdk, "dotnet", "Home.dll", origin, id,
    ...(origin.startsWith("https:") ? [name] : []));
  await ready(service, origin, id);
}

// Desktop automation pins this run's test certificate. USB uses two direct loopback ports.
const tls = manual ? null : certificate();
const site = manual ? createServer() : secureServer(tls);
let probes = 0;
const gateway = manual ? null : secureServer(tls);
const paths = ["/registration-scope", "/register", "/login", "/session", "/enrollment", "/comparison", "/qr",
  "/pairing-root", "/pairing", "/revision-challenge", "/revocations", "/relay", "/sync", "/revisions", "/devices"];

function observe(origin, api) {
  const host = new URL(api).host;
  const secrets = new Set(), privateValues = new Set(), traffic = [], responses = [];
  const remember = (...values) => values.forEach(secret => secrets.add(secret));
  let lost, unsafe = false;
  gateway.on("request", (req, res) => {
    const { method, url, headers } = req;
    const probe = method === "GET" && url === "/instance";
    if (headers.host !== host || headers.origin !== origin || headers.cookie || headers.referer ||
        (!probe && (!paths.includes(url) || !["OPTIONS", url === "/session" ? "GET" : "POST"].includes(method)))) {
      unsafe = true;
      return res.writeHead(403).end();
    }
    if (probe) ++probes;
    // Include requests even when the disposable service is stopped or a reply is lost.
    let sent = "";
    req.on("data", data => { sent += data; });
    req.on("end", () => traffic.push(JSON.stringify([headers, sent])));
    const upstream = request(service + url, { method, headers }, response => {
      const { statusCode: status, headers: reply } = response;
      let received = "";
      response.on("data", data => { received += data; });
      response.on("end", () => {
        traffic.push(JSON.stringify([reply, received]));
        if (reply["cache-control"] !== "no-store" || reply["set-cookie"] ||
            reply["access-control-allow-credentials"] || reply["access-control-allow-origin"] !== origin) unsafe = true;
        if (method !== "OPTIONS") {
          responses.push({ url, status });
          if (url === "/login" && status === 200) {
            try { remember(JSON.parse(received).handle); } catch { unsafe = true; }
          }
          // The service has committed, but the client never receives the receipt.
          const action = url === "/pairing" ? JSON.parse(sent).fields[2] : url;
          if (lost === action && (status === 201 || status === 200)) {
            lost = undefined;
            return res.writeHead(503, { "Access-Control-Allow-Origin": origin, "Cache-Control": "no-store" }).end();
          }
        }
        res.writeHead(status, reply).end(received);
      });
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  function inspect() {
    const rows = sql(["invitations", "local_accounts", "sessions", "first_enrollments", "revisions", "pairings"]
      .map(table => "COPY mood." + table + " TO STDOUT;").join("\n"));
    const logs = run(["logs", container], null, true) + run(["exec", database, "cat", "/tmp/server.log"], null, true);
    for (const secret of secrets) {
      assert.ok(secret && [logs, rows].every(item => !item.includes(secret) &&
        !item.includes(Buffer.from(secret).toString("hex"))), "Setup secret retained in logs or database");
    }
    const wire = traffic.join("\n").toLowerCase();
    for (const secret of privateValues)
      assert.ok(!wire.includes(secret.toLowerCase()), "Local setup secret in transit");
    assert.ok(!unsafe && !lost, "Unexpected enrollment traffic or missing interruption");
  }
  return {
    remember, inspect, sql,
    local(...values) {
      remember(...values);
      values.forEach(secret => privateValues.add(secret));
    },
    drop(path) {
      assert.ok(!lost && ["/register", "/enrollment", "pair-approve"].includes(path));
      lost = path;
    },
    attempts: path => responses.filter(item => item.url === path),
  };
}
try {
  const api = manual ? service : await listen(gateway);
  site.on("request", publisher(api, instance));
  const origin = await listen(site);
  const audit = manual ? null : observe(origin, api);
  if (!manual) {
    // The connection-only rehearsal must never expose pairing or enrollment.
    const probeOrigin = origin.replace("https:", "http:");
    await start("first", probeOrigin);
    await boundaries(service, probeOrigin);
    shutdown();
  }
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
  if (manual) await operate(fixture);
  else {
    await enrollment({
      ...fixture, ...audit,
      stop() {
        audit.inspect();
        fixture.stop();
      },
      async restore() {
        if (container) audit.inspect();
        await fixture.restore();
        if (!site.listening) await listen(site, Number(new URL(origin).port));
      },
    });
    audit.inspect();
    probes = 0;
    await desktop(fixture);
  }
  assert.ok(identity("first") === instance, "Original instance changed");
} finally {
  if (site.listening) close(site);
  if (gateway) close(gateway);
  shutdown();
}
