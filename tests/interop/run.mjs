// Local, disposable interoperability experiment. No production service or browser profile.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { inBrowser } from "./chrome.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "mood-interop-"));
const profile = join(temp, "chrome");
const passphrase = JSON.stringify(randomBytes(32).toString("hex"));
const prefix = process.env.OPENSSL_PREFIX || "/opt/homebrew/opt/openssl";
const sdk = "mcr.microsoft.com/dotnet/sdk:10.0-noble";
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", timeout: 60000 }).trim();
const assets = ["index.html", "start.mjs", "sw.js", "vault.mjs", "transfer.mjs", "hpke.mjs"];
const publisher = createServer((req, res) => {
  const asset = req.url === "/" ? "index.html" : req.url.slice(1);
  if (!assets.includes(asset)) return res.writeHead(404).end();
  res.writeHead(200, {
    "Content-Type": asset === "index.html" ? "text/html" : "text/javascript",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'self' http://localhost:*",
  });
  res.end(readFileSync(join(root, "web", asset)));
});

let container;
async function startRelay(origin, spki) {
  container = docker("run", "-d", "--rm", "--pull=never", "-p", "127.0.0.1::8080",
    "-v", `${join(root, "relay")}:/src:ro`, "-e", "ASPNETCORE_URLS=http://+:8080",
    "-e", `CLIENT_ORIGIN=${origin}`, "-e", `WRITER_SPKI=${spki}`,
    "-e", "DOTNET_CLI_TELEMETRY_OPTOUT=1", sdk, "sh", "-ec",
    "mkdir /tmp/test && cd /tmp/test && cp /src/Relay.csproj /src/Program.cs . && " +
    "dotnet build -c Release -p:NuGetAudit=false --source /tmp/test && exec dotnet bin/Release/net10.0/Relay.dll");
  const port = docker("port", container, "8080/tcp").match(/^127\.0\.0\.1:(\d+)$/)?.[1];
  assert.ok(port, "Expected a loopback-only relay");
  for (let i = 0; i < 120; i++) {
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(1000),
    }).catch(() => null);
    if (response?.ok) {
      const spki = await response.text();
      assert.match(spki, /^[A-Za-z0-9+/]+=*$/);
      return { url: `http://localhost:${port}/sync`, spki };
    }
    await delay(250);
  }
  throw Error("ASP.NET Core failed to start");
}

async function exchange(origin, relay, queued) {
  const child = spawn(join(temp, "peer"), [], { stdio: ["pipe", "pipe", "inherit"] });
  const closed = once(child, "close");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function read(length) {
    const { value } = await lines.next();
    assert.ok(value?.length === length * 2 && /^[0-9a-f]+$/.test(value), "OpenSSL peer failed");
    return value;
  }
  try {
    const point = await read(65);
    await inBrowser(profile, origin, true, async (evaluate, setOffline) => {
      await offlineUnlock(evaluate);
      assert.deepEqual(await snapshot(evaluate), queued);
      await setOffline(false);
      await evaluate(`fixture.transfer.submit(${JSON.stringify(relay)}, "${point}")`);
      assert.deepEqual(await snapshot(evaluate), queued);
    });
    console.log("Cold start 2: three records committed, eight invalid requests rejected. Queue retained.");
    await inBrowser(profile, origin, true, async (evaluate, setOffline) => {
      await offlineUnlock(evaluate);
      assert.deepEqual(await snapshot(evaluate), queued);
      await setOffline(false);
      for (let n = 0; n < queued.ids.length; ++n) {
        const inputs = await evaluate(`fixture.transfer.retry(${JSON.stringify(relay)}, "${point}")`);
        child.stdin.write(inputs.join("\n") + "\n");
        await evaluate(`fixture.transfer.confirm("${await read(65)}", "${await read(48)}")`);
      }
      assert.deepEqual(await snapshot(evaluate), { ...queued, ids: [] });
    });
    child.stdin.end();
    assert.equal((await closed)[0], 0);
  } finally {
    if (child.exitCode === null) child.kill();
  }
}

const snapshot = evaluate => evaluate(`fixture.vault.state().then(({active, pending, spki}) =>
  ({ active, ids: pending.map(item => item.id), spki }))`);

async function offlineUnlock(evaluate) {
  assert.equal(await evaluate("navigator.onLine"), false);
  assert.equal(await evaluate("fetch('/uncached').then(() => true, () => false)"), false);
  assert.equal(await evaluate("fixture.vault.state()"), null);
  assert.equal(await evaluate("fixture.vault.inspect()"), true);
  assert.equal(await evaluate("fixture.vault.unlock('wrong').then(() => false, e => e.name === 'OperationError')"), true);
  assert.equal(await evaluate("fixture.vault.state()"), null);
  await evaluate(`fixture.vault.unlock(${passphrase})`);
  assert.equal(await evaluate("fixture.vault.inspect()"), true);
  assert.equal(await evaluate("localStorage.length + sessionStorage.length"), 0);
  const paths = await evaluate(`caches.open("shell").then(c => c.keys()).then(
    requests => requests.map(r => new URL(r.url).pathname).sort())`);
  assert.deepEqual(paths, ["/", "/hpke.mjs", "/start.mjs", "/transfer.mjs", "/vault.mjs"]);
}

try {
  execFileSync("cc", ["-std=c17", "-Wall", "-Wextra", "-Werror", "-I" + join(prefix, "include"),
    join(root, "peer.c"), "-L" + join(prefix, "lib"), "-lcrypto", "-o", join(temp, "peer")]);
  publisher.listen(0, "127.0.0.1");
  await once(publisher, "listening");
  const origin = `http://127.0.0.1:${publisher.address().port}`;
  const first = await inBrowser(profile, origin, false, async (evaluate, setOffline) => {
    console.log("Browser:", await evaluate("navigator.userAgent"));
    console.log("Persistent storage granted:", await evaluate("navigator.storage.persist()"));
    await evaluate(`fixture.vault.setup(${passphrase})`);
    await setOffline(true);
    await evaluate("fixture.vault.edit('break')");
    assert.equal(await evaluate("fixture.vault.edit('break', true).then(() => false, e => e.name === 'AbortError')"), true);
    return snapshot(evaluate);
  });
  assert.equal(first.active, 1);
  assert.equal(first.ids.length, 1);
  await new Promise(resolve => publisher.close(resolve));

  const queued = await inBrowser(profile, origin, true, async evaluate => {
    await offlineUnlock(evaluate);
    assert.deepEqual(await snapshot(evaluate), first);
    const undo = await evaluate("fixture.vault.edit('undo')");
    assert.equal(undo.target, first.ids[0]);
    assert.equal((await snapshot(evaluate)).active, 0);
    await evaluate("fixture.vault.edit('break')");
    return snapshot(evaluate);
  });
  assert.equal(queued.active, 1);
  assert.equal(new Set(queued.ids).size, 3);
  console.log("Cold start 1: offline shell, wrong passphrase rejection, unlock, undo and save passed.");

  const relay = await startRelay(origin, first.spki);
  await exchange(origin, relay, queued);
  console.log("Cold start 3: re-encrypted retries, receipt matching and HPKE round trips passed.");
  await inBrowser(profile, origin, true, async evaluate => {
    await offlineUnlock(evaluate);
    assert.deepEqual(await snapshot(evaluate), { ...queued, ids: [] });
  });
  console.log("Cold start 4: one active break and no pending operations. All checks passed.");
} finally {
  if (publisher.listening) publisher.close();
  try {
    if (container) docker("stop", "--time", "3", container);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
