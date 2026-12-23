// The driver plays the user and transports public messages. It supplies no trusted keys.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { inBrowser } from "../interop/chrome.mjs";
import { checkConflicts } from "./conflicts.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "mood-trust-"));
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", timeout: 60000 }).trim();
const modules = ["client", "conflicts", "crypto", "history", "pairing", "recovery", "service", "storage"]
  .map(name => "/trust/web/" + name + ".mjs").concat("/interop/web/hpke.mjs");
const publisher = createServer((req, res) => {
  const index = req.url === "/";
  if (!index && !modules.includes(req.url)) return res.writeHead(404).end();
  res.writeHead(200, {
    "Content-Type": index ? "text/html" : "text/javascript", "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; connect-src http://localhost:*",
  });
  res.end(index ? '<script type="module" src="/trust/web/client.mjs"></script>' : readFileSync(join(root, req.url)));
});

let container, origin, service;
async function start() {
  publisher.listen(0, "127.0.0.1");
  await once(publisher, "listening");
  origin = "http://127.0.0.1:" + publisher.address().port;
  container = docker("run", "-d", "--rm", "--pull=never", "-p", "127.0.0.1::8080",
    "-v", join(root, "trust/service") + ":/src:ro", "-e", "ASPNETCORE_URLS=http://+:8080",
    "-e", "CLIENT_ORIGIN=" + origin, "-e", "DOTNET_CLI_TELEMETRY_OPTOUT=1",
    "mcr.microsoft.com/dotnet/sdk:10.0-noble", "sh", "-ec",
    "mkdir /tmp/test && cd /tmp/test && cp /src/Trust.csproj /src/Program.cs . && " +
    "dotnet build -c Release -p:NuGetAudit=false --source /tmp/test && exec dotnet bin/Release/net10.0/Trust.dll");
  const port = docker("port", container, "8080/tcp").match(/^127\.0\.0\.1:(\d+)$/)?.[1];
  assert.ok(port, "Expected loopback-only service");
  service = "http://localhost:" + port;
  for (let i = 0; i < 120; i++) {
    const response = await fetch("http://127.0.0.1:" + port + "/health", {
      signal: AbortSignal.timeout(1000),
    }).catch(() => null);
    if (response?.ok && await response.text() === "ready") return;
    await delay(250);
  }
  throw Error("ASP.NET Core failed to start");
}

function browser(name, run) {
  return inBrowser(join(temp, name), origin, false, async evaluate => {
    const call = (step, ...args) => evaluate("fixture." + step + "(..." + JSON.stringify(args) + ")");
    await call("connect", service);
    return run(call);
  }, { requireWorker: false });
}

const secret = () => randomBytes(32).toString("base64");
const [password, owner, applicant, replacement, other, solo] = Array.from({ length: 6 }, secret);
const denied = /Service rejected prove \(400\)/;
const pending = /Wrong phase/;
const full = [
  { kind: "current-config", zone: "Europe/Berlin" },
  { kind: "break", day: "2026-03-31" },
  { kind: "break", day: "2026-04-01" },
];

async function setup() {
  const document = await browser("first", async a => {
    const doc = await a("prepare");
    const code = doc.accountCode.slice(5, 13), key = doc.secret.slice(11, 19);
    await assert.rejects(a("checkDocument", "", key, owner), /Document check failed/);
    await assert.rejects(a("checkDocument", code, "", owner), /Document check failed/);
    await assert.rejects(a("history"), pending);
    await a("checkDocument", code, key, owner);
    await a("register", password);
    await assert.rejects(a("alteredRegistration", password), /rejected register \(400\)/);
    await a("login", password);
    await assert.rejects(a("evidence"), /rejected evidence \(400\)/);
    return doc;
  });
  await browser("first", async a => {
    await assert.rejects(a("unlock", password), /OperationError/);
    assert.equal(await a("unlock", owner), "setup");
    await assert.rejects(a("history"), pending);
    await a("register", password);
    await assert.rejects(a("setup", true), /rejected setup \(400\)/);
    await a("setup"); // Drop the reply before local activation.
  });
  console.log("Registration resumed after a restart. Both document checks and the setup binding held.");
  return document;
}

async function beforePairing({ pin, secret }) {
  // The first browser has closed after setup. There is no signed secondary grant yet.
  return browser("solo", async c => {
    await c("recover", password, { pin, secret }, true, solo);
    await assert.rejects(c("history"), pending);
    const initial = await c("evidence");
    assert.ok(initial.latest === null && initial.tip === pin);
    return initial;
  });
}

async function afterPairing({ pin, secret }, initial) {
  await browser("solo", async c => {
    assert.equal(await c("unlock", solo), "recovering");
    await assert.rejects(c("recover", password, { pin, secret }, true, solo, initial), denied);
    await assert.rejects(c("recover", password, { pin, secret }, true), /Recovery parent changed/);
    await assert.rejects(c("history"), pending);
  });
}

async function pair() {
  const { substitute, expired } = await browser("other", async x => {
    await assert.rejects(x("evidence"), /rejected evidence \(400\)/);
    await x("login", password);
    assert.ok(!("archive" in await x("evidence")));
    await assert.rejects(x("accountOnly"), denied);
    return { substitute: await x("request", other), expired: await x("expired") };
  });
  return browser("first", async a => {
    assert.equal(await a("unlock", owner), "setup");
    await a("setup");
    await assert.rejects(a("register", password), /rejected register \(400\)/);
    await a("login", password);
    await a("activate");
    assert.deepEqual(await a("history"), full);
    await a("checkBoundary");
    const stale = await a("pendingProof");
    const excluded = await a("excluded");
    return browser("limited", async b => {
      await b("login", password);
      const envelope = await b("request", applicant);
      await assert.rejects(b("current"), denied);
      await assert.rejects(b("submit", stale), denied);
      await assert.rejects(a("offer", expired), /Expired request/);
      const changed = structuredClone(envelope);
      changed.request.target.recipient = substitute.request.target.recipient;
      await assert.rejects(a("offer", changed), /Invalid signature/);
      const alternate = await a("offer", substitute);
      await assert.rejects(b("inspect", alternate.offer), /Wrong exchange/);
      const { offer, display } = await a("offer", envelope);
      const screen = await b("inspect", offer);
      await assert.rejects(b("answer", alternate.display), /Comparison failed/);
      const response = await b("answer", display);
      await assert.rejects(a("compareAndSign", screen, response, password), /OperationError/);
      await assert.rejects(a("compareAndSign", alternate.display, response, owner), /Comparison failed/);
      await assert.rejects(a("compareAndSign", screen, { ...response, answer: secret() }, owner),
        /Wrong challenge answer/);
      const grant = await a("compareAndSign", screen, response, owner);
      await assert.rejects(a("submit", { ...grant, next: substitute.request.target.id }), denied);
      await assert.rejects(a("invalidApplicant"), denied);
      await assert.rejects(b("history"), pending);
      return { unsubmitted: grant, excluded };
    });
  });
}

async function deliver({ unsubmitted, excluded }) {
  const previous = await browser("first", async a => {
    assert.equal(await a("unlock", owner), "granting");
    await a("login", password);
    await assert.rejects(a("submit", unsubmitted), denied);
    await assert.rejects(a("finishGrant"), denied);
    const stale = await a("pendingProof");
    const grant = await a("retryGrant", owner);
    await a("submit", grant);
    await assert.rejects(a("submit", grant), denied);
    await assert.rejects(a("submit", stale), denied);
    return a("evidence");
  });
  const lost = await browser("first", async a => {
    assert.equal(await a("unlock", owner), "granting");
    await a("login", password);
    await assert.rejects(a("retryGrant", owner), denied);
    return a("finishGrant");
  });
  const { grant, items } = await browser("first", async a => {
    assert.equal(await a("unlock", owner), "paired");
    await a("login", password);
    return a("redeliver");
  });
  assert.deepEqual({ grant, items }, lost);
  await browser("limited", async b => {
    assert.equal(await b("unlock", applicant), "waiting");
    await b("login", password);
    await assert.rejects(b("accept", { ...grant, binding: secret() }, items), /Invalid signature/);
    await assert.rejects(b("accept", grant, items.slice(1)), /Missing current configuration/);
    const changed = structuredClone(items);
    changed[0].copies[0].sealed[1] = secret();
    await assert.rejects(b("accept", grant, changed), /Invalid signature/);
    await b("accept", grant, items);
    assert.deepEqual(await b("history"), [full[0], full[2]]);
    assert.equal(await b("verifyExclusion", [excluded]), 2);
    await assert.rejects(b("accept", grant, items), pending);
  });
  console.log("Independent profiles paired. Substitution and replay rejected. Prior day stayed encrypted.");
  return { grant, previous };
}

async function recover({ pin, secret: content, accountCode }, previous) {
  const document = { pin, secret: content };
  const rival = await browser("rival", async r => {
    await r("recover", password, document, true, secret());
    return r("recoveryEvidence");
  });
  const pendingRecovery = await browser("fresh", async c => {
    await assert.rejects(c("recover", secret(), document, true, replacement), /rejected login \(400\)/);
    await assert.rejects(c("recover", password, { pin, secret: accountCode }, true, replacement), /OperationError/);
    const swapped = await c("replacementRoot");
    await assert.rejects(c("recover", password, document, true, replacement, swapped), /Document mismatch/);
    await assert.rejects(c("recover", password, document, true, replacement,
      { ...previous, package: swapped.package }), /Wrong root/);
    await assert.rejects(c("recover", password, document, true, replacement,
      { ...previous, latest: { ...previous.latest, next: secret() } }), /Invalid signature/);
    await assert.rejects(c("recover", password, document, true, replacement,
      { ...previous, tip: secret() }), /Wrong membership digest/);
    await assert.rejects(c("recover", password, document, false, replacement), /Explicit confirmation/);
    await assert.rejects(c("history"), pending);
    await c("recover", password, document, true, replacement);
    return c("recoveryEvidence");
  });
  const id = pendingRecovery.device.id;
  const committed = await browser("fresh", async c => {
    assert.equal(await c("unlock", replacement), "recovering");
    await c("login", password);
    await assert.rejects(c("resume", document), /Unconfirmed transition/);
    await assert.rejects(c("commit"), denied); // Session changed before commit.
    await c("recover", password, document, true);
    assert.equal((await c("identity")).id, id);
    await c("commit"); // Lose the response and restart without the transient recovery keys.
    await assert.rejects(c("evidence"), /rejected evidence \(400\)/);
    await assert.rejects(c("history"), pending);
    return c("recoveryEvidence");
  });
  await browser("fresh", async c => {
    assert.equal(await c("unlock", replacement), "recovering");
    await c("login", password);
    await assert.rejects(c("recover", password, document, true, replacement, previous), denied);
    await assert.rejects(c("resume", { pin, secret: accountCode }), /OperationError/);
    await c("resume", document);
    assert.equal((await c("identity")).id, id);
    assert.deepEqual(await c("history"), full);
    await assert.rejects(c("commit"), pending);
  });
  const item = await browser("fresh", async c => {
    assert.equal(await c("unlock", replacement), "restored");
    assert.deepEqual(await c("history"), full);
    await c("login", password);
    const evidence = await c("evidence");
    assert.ok(evidence.root === pin && evidence.generation !== previous.generation);
    assert.notEqual(pendingRecovery.transition.nonce, committed.transition.nonce);
    assert.deepEqual((await c("receive", pendingRecovery)).readers, [committed.device]);
    const record = await c("future");
    assert.deepEqual(await c("recoverCopy", password, document, record), [{ kind: "break", day: "2026-04-02" }]);
    await assert.rejects(c("submit", rival.transition), denied);
    const conflict = await c("receive", rival);
    assert.equal(conflict.restricted, true);
    assert.deepEqual(conflict.readers, []);
    await assert.rejects(c("future"), /Parent superseded/);
    return record;
  });
  await browser("fresh", async c => {
    await c("unlock", replacement);
    await c("login", password);
    assert.deepEqual((await c("receive", committed)).readers, []);
    await assert.rejects(c("future"), /Parent superseded/);
    assert.deepEqual(await c("history"), full);
  });
  return { item, committed, rival };
}

async function excludeOld(grant, item) {
  for (const [name, passphrase] of [["first", owner], ["limited", applicant]]) {
    await browser(name, async old => {
      await old("unlock", passphrase);
      await old("login", password);
      await assert.rejects(old("current"), denied);
      await assert.rejects(old("checkOldIdentity"), denied);
      await assert.rejects(old("submit", grant), denied);
      if (name === "first") await assert.rejects(old("redeliver"), denied);
      assert.equal(await old("verifyExclusion", [item]), 2);
      assert.equal((await old("history")).length, name === "first" ? 3 : 2);
    });
  }
  console.log("Recovery survived both interruptions. Only the fresh device and recovery path received new copies.");
}

try {
  await start();
  const document = await setup();
  const initial = await beforePairing(document);
  const pairing = await deliver(await pair());
  await afterPairing(document, initial);
  const { item, committed, rival } = await recover(document, pairing.previous);
  await excludeOld(pairing.grant, item);
  await checkConflicts(browser, { owner, applicant, other }, pairing.previous.package,
    { pin: document.pin, secret: document.secret }, committed, rival);
} finally {
  if (publisher.listening) publisher.close();
  try {
    if (container) docker("stop", "--time", "3", container);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
