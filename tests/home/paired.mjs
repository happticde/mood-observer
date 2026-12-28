import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { bridge } from "./bridge.mjs";
import { publisher } from "./publisher.mjs";
import { ready, boundaries } from "./service-checks.mjs";
import { together } from "./together.mjs";

// stdout carries the pipe protocol. The driver shares the disposable
// database's network namespace. The browsers use its published host ports.
console.log = console.error;
const host = bridge();
const service = "http://127.0.0.1:8080";
const site = createServer();
const controller = new AbortController();
for (const event of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(event, () => {
  process.exitCode = 1;
  controller.abort(Error("Two-device check interrupted"));
});

function closeSite() {
  site.close();
  site.closeAllConnections();
}

try {
  const { mode, origin, api, first, second } = await host.call("setup");
  assert.ok(first !== second, "Expected distinct test instances");
  const { port, host: address } = new URL(origin);
  const publish = publisher(api, first, { port, html: readFileSync("index.html", "utf8") });
  site.on("request", (req, res) => {
    if (req.headers.host === address && req.method === "GET" && /^\/[a-f0-9-]{36}$/.test(req.url))
      return res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" }).end("<title>Fixture</title>");
    publish(req, res);
  });
  await once(site.listen(8081, "0.0.0.0"), "listening");
  async function start(name, id) {
    await host.call("start", name);
    await ready(service, origin, id);
  }
  await start("first", first);
  await boundaries(service, origin);
  await together({
    origin, api, instance: first, signal: controller.signal,
    async stop() {
      closeSite();
      await host.call("stop");
    },
    replace: () => start("second", second),
    async restore() {
      await host.call("stop");
      await start("first", first);
    },
  }, mode, host);
  controller.signal.throwIfAborted();
  await host.call("complete");
} finally {
  if (site.listening) closeSite();
  await host.close();
}
