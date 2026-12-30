import assert from "node:assert/strict";
import { run } from "./docker.mjs";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { createServer as secureServer } from "node:https";
import { certificate } from "../postgres/sessions/browser.mjs";
import { desktop } from "./browser.mjs";
import { enrollment } from "./enrollment.mjs";
import { operate } from "./manual.mjs";
import { buildPage, publisher } from "./publisher.mjs";
import { rehearse } from "./rehearsal.mjs";
import { ready, boundaries } from "./service-checks.mjs";

const [database, builder, sdk, mode] = process.argv.slice(2);
const manual = mode === "manual";
const rehearsal = mode === "rehearsal";
const docker = (...args) => run(args);
const service = "http://" + docker("port", database, "8080/tcp");
assert.match(service, /^http:\/\/127\.0\.0\.1:\d+$/);
let active = "first";
const sql = (query, user = "mood_migration", name = active) => run([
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
const cancellation = new AbortController();
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {
  // Let the nested rehearsal visits close Chrome before removing either profile.
  if (rehearsal) cancellation.abort();
  else process.exit(1);
});

async function start(name, origin) {
  const id = identity(name);
  if (rehearsal) assert.ok(id === instance, "Wrong restored instance");
  active = name;
  const directory = name === "updated" ? "/out/updated" : "/out";
  container = docker("run", "--rm", "-d", "--init", "--ulimit", "core=0", "--pull=never", "--network=container:" + database,
    "--volumes-from", builder + ":ro", "-w", directory, sdk, "dotnet", "Home.dll", origin, id,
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
  let largeAudit = false;
  let lost, lastLogin, unsafe = false;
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
            try {
              lastLogin = JSON.parse(received).handle;
              remember(lastLogin);
            } catch { unsafe = true; }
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
  function inspect(...additional) {
    const rows = sql(["invitations", "local_accounts", "sessions", "first_enrollments", "revisions", "pairings"]
      .map(table => "COPY mood." + table + " TO STDOUT;").join("\n"));
    const logs = (container ? run(["logs", container], null, true) : "") +
      run(["exec", database, "cat", "/tmp/server.log"], null, true);
    for (const secret of secrets) {
      assert.ok(secret && [logs, rows, ...additional].every(item => !item.includes(secret) &&
        !item.includes(Buffer.from(secret).toString("hex"))), "Setup secret retained in logs or database");
    }
    const wire = traffic.join("\n").toLowerCase();
    for (const secret of privateValues)
      assert.ok(!wire.includes(secret.toLowerCase()), "Local setup secret in transit");
    assert.ok(!unsafe && !lost, "Unexpected enrollment traffic or missing interruption");
    if (!largeAudit && Buffer.byteLength(rows) > 1024 * 1024) {
      largeAudit = true;
      console.log("Home audit passed beyond 1 MiB of synthetic rows.");
    }
  }
  return {
    remember, inspect, sql,
    async session(previous) {
      const handle = previous ?? lastLogin;
      assert.ok(handle, "Missing browser login");
      const response = await fetch(service + "/session", {
        headers: { Origin: origin, Authorization: "Bearer " + handle },
        redirect: "error", signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, previous ? 401 : 200);
      return handle;
    },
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
  const page = buildPage();
  function publish(build) {
    site.removeAllListeners("request");
    const html = build ? page.replace("<html ", `<html data-build="${build}" `) : page;
    site.on("request", publisher(api, instance, { html }));
  }
  publish(rehearsal ? "baseline" : null);
  const origin = await listen(site);
  const audit = manual ? null : observe(origin, api);
  if (!manual && !rehearsal) {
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
  else if (rehearsal) {
    await rehearse({
      ...audit, database, builder, sdk, origin, pin: tls.pin, publish,
      stop() {
        audit.inspect();
        shutdown();
      },
      async start(name) {
        await start(name, origin);
        await boundaries(service, origin);
      },
    }, cancellation.signal);
  } else {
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
