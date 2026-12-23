import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inBrowser } from "../interop/chrome.mjs";
import { certificate } from "../postgres/sessions/browser.mjs";
import { createPublisher } from "./publisher.mjs";
import { checkOffline } from "./check.mjs";

const [, , bundle, mode] = process.argv;
const { key, cert, pin } = certificate();
const instanceId = randomUUID(), accounts = [];
let accountId, commitment, diagnostics = "", requests = "";
const observe = data => { diagnostics += data; };
const random = () => randomBytes(32).toString("hex");

// Supply only the online setup responses needed by two synthetic first writers.
const service = createServer({ key, cert }, async (req, res) => {
  if (req.headers.origin !== origin) return res.writeHead(403).end();
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.writeHead(204).end();
  let body = "";
  for await (const chunk of req) body += chunk;
  requests += body;
  switch (req.url) {
    case "/registration-scope":
      accountId ??= randomUUID();
      return res.end(JSON.stringify({ accountId, instanceId }));
    case "/register":
      commitment = JSON.parse(body).commitment;
      return res.writeHead(201).end();
    case "/login": return res.end(JSON.stringify({ handle: random() }));
    case "/session": return res.end(JSON.stringify({ accountId }));
    case "/enrollment":
      accountId = undefined;
      return res.end(JSON.stringify({ commitment }));
    default: return res.writeHead(404).end();
  }
});
const listen = async server => {
  await once(server.listen(0, "127.0.0.1"), "listening");
  return server.address().port;
};
const api = "https://127.0.0.1:" + await listen(service);
const { server, assets, version } = createPublisher(bundle, api);
const origin = "http://127.0.0.1:" + await listen(server);
async function stop() {
  await Promise.all([service, server].filter(s => s.listening).map(s =>
    new Promise(resolve => { s.close(resolve); s.closeAllConnections(); })));
}

if (mode === "--manual") {
  console.log("Prepare a synthetic account at " + origin + "/prepare/");
  console.log("Wait for offline readiness at " + origin + "/ then stop both servers with Ctrl+C.");
  process.once("SIGINT", stop);
} else {
  const profile = mkdtempSync(join(tmpdir(), "mood-offline-"));
  try {
    await inBrowser(profile, origin + "/prepare", false, async evaluate => {
      // Exercise the non-destructive upgrade from the previous vault schema.
      await evaluate(`new Promise((resolve, reject) => {
        const request = indexedDB.open("mood-observer", 3);
        request.onupgradeneeded = () => {
          for (const name of ["vaults", "attempts", "recovery"]) request.result.createObjectStore(name);
          request.transaction.objectStore("attempts").add("prior-bytes", "prior");
        };
        request.onerror = reject;
        request.onsuccess = () => { request.result.close(); resolve(); };
      })`);
      for (let i = 0; i < 2; i++) {
        const passphrase = random();
        const accountId = await evaluate(`fixture("${passphrase}")`);
        accounts.push({ accountId, passphrase });
      }
      assert.ok(await evaluate(`(async () => {
        const { transaction } = await import(location.origin + "/storage.js");
        const prior = await transaction(true, tx => {
          const attempts = tx.objectStore("attempts"), read = attempts.get("prior");
          attempts.delete("prior");
          return read;
        });
        return prior === "prior-bytes";
      })()`));
    }, { pin, requireWorker: false, observe });
    async function disconnect(evaluate) {
      assert.ok(await evaluate(`new Promise((resolve, reject) => {
        const probe = new Worker("/probe.js", { type: "module" });
        probe.onmessage = event => { probe.terminate(); resolve(event.data); };
        probe.onerror = () => reject(Error("Worker probe failed"));
        probe.postMessage(${JSON.stringify({ api, account: accounts[0].accountId })});
      })`));
      console.log("Worker unlock refused. Persistent storage granted:", await evaluate("navigator.storage.persist()"));
      await stop();
    }
    await checkOffline({ profile, origin, api, accounts, assets, version, disconnect, observe });
    for (const { passphrase } of accounts)
      assert.ok(!requests.includes(passphrase) && !diagnostics.includes(passphrase));
  } finally {
    await stop();
    rmSync(profile, { recursive: true, force: true });
  }
}
