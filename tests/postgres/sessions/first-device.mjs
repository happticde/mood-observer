import assert from "node:assert/strict";
import { argon2Sync, createDecipheriv, createECDH, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inBrowser } from "../../interop/chrome.mjs";
import { withAndroid } from "./android.mjs";
import { checkBrowserRevision, retained } from "./revision-browser.mjs";
import { checkBrowserPairing } from "./pairing-browser.mjs";
import { checkBrowserResets } from "./reset-browser.mjs";
import { checkBrowserRevocation } from "./revocation-browser.mjs";

const json = JSON.stringify;
const bytes = value => Buffer.from(value, "hex");

// Independently inspect the encrypted row with Node. Never print the decrypted snapshot.
function inspect(row, passphrase, root, status, remember, inspectApproval) {
  function derive(salt) {
    return argon2Sync("argon2id", { message: Buffer.from(passphrase), nonce: bytes(salt),
      memory: 65536, passes: 3, parallelism: 4, tagLength: 32 });
  }
  function open(key, purpose, value) {
    const data = bytes(value);
    const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    cipher.setAAD(Buffer.from(json(["mood-observer", 1, purpose, ...row.scope])));
    cipher.setAuthTag(data.subarray(-16));
    return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]);
  }
  const key = open(derive(row.salt), "vault", row.wrapped);
  const clear = open(key, "snapshot", row.snapshot).toString();
  const saved = JSON.parse(clear);
  const { identity, approval } = saved;
  assert.ok(saved.status === status && json(identity.enrollment.root) === json(root));
  assert.equal("verifier" in identity, status === "pending");
  assert.notEqual(row.salt, approval.salt);
  assert.throws(() => open(key, "approval", approval.sealed));
  const scalar = open(derive(approval.salt), "approval", approval.sealed);
  const point = status === "applicant" ? identity.request[12] : root[10];
  assert.ok(createECDH("prime256v1").setPrivateKey(scalar).getPublicKey("hex") === point);
  assert.ok(!clear.includes(scalar.toString("hex")));
  for (const secret of [key.toString("hex"), scalar.toString("hex"), identity.recordKey,
    identity.serviceKey, identity.recipientKey]) remember(secret);
  inspectApproval?.(scalar.toString("hex"), point);
  return clear;
}

async function readRow(accountId) {
  const request = indexedDB.open("mood-observer");
  const db = await new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
  const store = db.transaction("vaults").objectStore("vaults");
  if (accountId) {
    const row = store.get([session.origin, accountId]);
    db.close();
    await new Promise(resolve => { store.transaction.oncomplete = resolve; });
    return row.result;
  }
  const rows = store.getAll(), keys = store.getAllKeys();
  db.close();
  await new Promise(resolve => { store.transaction.oncomplete = resolve; });
  if (rows.result.length !== 1 || JSON.stringify(keys.result[0]) !==
      JSON.stringify([session.origin, rows.result[0].scope[2]])) throw Error("Unexpected vaults");
  return rows.result[0];
}

async function replaceRow(row) {
  const request = indexedDB.open("mood-observer");
  const db = await new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
  const tx = db.transaction("vaults", "readwrite");
  tx.objectStore("vaults").put(row, [session.origin, row.scope[2]]);
  db.close();
  await new Promise(resolve => { tx.oncomplete = resolve; });
}

// Simulate a failed local commit after a successful server response.
async function abortWrite(method, operation) {
  const store = IDBObjectStore.prototype, original = store[method];
  let aborted = false;
  store[method] = function (...args) {
    const request = original.apply(this, args);
    this.transaction.abort();
    aborted = true;
    return request;
  };
  try {
    await operation();
    return false;
  } catch {
    return aborted;
  } finally {
    store[method] = original;
  }
}

// Exercise the same offline tap that succeeds in checkBrowserRevision after activation.
async function refuseBreak(evaluate, account) {
  assert.ok(await evaluate(`(async () => {
    try {
      await setup.recordBreak(${json(account)}, { zone: "Europe/Berlin", calendar: "zone-1" });
      return false;
    } catch (error) { return error.message === "Recording locked"; }
  })()`), "Expected recording to be locked before activation");
  for (const store of ["records", "attempts"])
    assert.equal(await evaluate(`(${retained})("${store}").then(rows => rows.length)`), 0,
      "A refused break must leave " + store + " empty");
}

export async function enrollInBrowser({ origin, api, pin, proxy, publish, service, sql, login, bob, remember,
    restart, separate, inspect: inspectRows, group = "all" }) {
  const code = sql("SELECT code FROM mood.issue_invitation()", "mood_admin");
  const username = "FirstDevice";
  let password = "Aa1!" + randomBytes(24).toString("hex");
  const passphrase = randomBytes(24).toString("hex");
  const secrets = [code, password, passphrase, bob.password], local = [passphrase];
  const traffic = [], rows = [];
  let diagnostics = "", drop, incorrect = false, unsafe = false;

  // Discard the first replies only after the service has committed both transactions.
  function forward(req, res) {
    const { method, url, headers } = req;
    if (!["/registration-scope", "/register", "/login", "/session", "/enrollment", "/logout",
        "/revision-challenge", "/revisions", "/sync", "/relay", "/pairing-root", "/pairing", "/devices", "/device-access",
        "/reset-code", "/reset-challenge", "/reset-device", "/recovery-code", "/revocations",
        "/recovery-state", "/recovery-read", "/recovery-commit"].includes(url) ||
        (url.startsWith("/reset-") && headers.authorization) ||
        headers.cookie || headers.referer || headers.origin !== origin) {
      unsafe = true;
      return res.writeHead(400).end();
    }
    diagnostics += json({ ...headers, authorization: undefined });
    let sent = "", received = "";
    req.on("data", data => { sent += data; });
    const upstream = request(service + url, { method, headers }, response => {
      diagnostics += json(response.headers);
      response.on("data", data => { received += data; });
      response.on("end", () => {
        if (method === "OPTIONS") return res.writeHead(response.statusCode, response.headers).end();
        if (response.headers["cache-control"] !== "no-store" || response.headers["set-cookie"]) unsafe = true;
        traffic.push({ url, sent, received, status: response.statusCode });
        if (url === "/login" && response.statusCode === 200) secrets.push(JSON.parse(received).handle);
        if (url === drop || (drop && ["/pairing", "/revocations", "/relay"].includes(url) &&
            JSON.parse(sent).fields?.[2] === drop)) {
          drop = undefined;
          return res.writeHead(503, { "Access-Control-Allow-Origin": origin }).end();
        }
        if (url === "/enrollment" && incorrect)
          return res.writeHead(200, { "Access-Control-Allow-Origin": origin }).end(json({ commitment: "0".repeat(64) }));
        if (url === "/revisions" && incorrect) {
          const { receipt } = JSON.parse(received);
          receipt[0] = "0".repeat(64);
          return res.writeHead(200, { "Access-Control-Allow-Origin": origin }).end(json({ receipt }));
        }
        res.writeHead(response.statusCode, response.headers).end(received);
      });
    });
    upstream.on("error", () => res.writeHead(502).end());
    req.pipe(upstream);
  }
  const profile = mkdtempSync(join(tmpdir(), "mood-enrollment-"));
  const second = mkdtempSync(join(tmpdir(), "mood-applicant-"));
  const control = mkdtempSync(join(tmpdir(), "mood-recovery-"));
  const browser = (test, directory = profile) => inBrowser(directory, origin, false, test, {
    pin, requireWorker: false, observe: message => { diagnostics += message; },
  });
  const signIn = user => `session.login(${json(user.username)}, ${json(user.password)})`;
  const prepare = `setup.prepare(${json(code)})`;
  const register = `setup.register(...${json([username, password, code, passphrase])})`;
  const activate = `setup.activate(${json(passphrase)})`;
  let account, root, unlock, save, savedDocument, identity;
  const attempts = path => traffic.filter(entry => entry.url === path);
  const count = () => sql("SELECT count(*) FROM mood.first_enrollments");
  async function beforeActivation(evaluate) {
    await assert.rejects(evaluate(save));
    await refuseBreak(evaluate, account);
  }
  async function checkRow(evaluate, page, status) {
    assert.ok(await evaluate(`(async () => !document.cookie && !localStorage.length && !sessionStorage.length &&
      !(await caches.keys()).length && (await indexedDB.databases()).length === 1)()`));
    assert.equal((await page("Network.getCookies", { urls: [origin, api] })).cookies.length, 0);
    const row = await evaluate(`(${readRow})()`);
    assert.ok(Object.keys(row).sort().join() === "salt,scope,snapshot,version,wrapped" &&
      row.version === 1 && json(row.scope) === json([api, ...root.slice(3, 8)]));
    const clear = inspect(row, passphrase, root, status, secret => local.push(secret));
    assert.ok(secrets.every(secret => !clear.includes(secret)), "Secret in decrypted vault");
    if (status === "active") identity = JSON.parse(clear).identity;
    rows.push(json(row));
  }
  function scenarios(android) {
    return checkBrowserRevocation({
      browser, android, applicant: test => browser(test, second), recoveryScreen: test => browser(test, control),
      sql, signIn, attempts, rows, local, secrets, restart, group,
      readRow, inspect, abortWrite, lose: purpose => { drop = purpose; },
      scan() {
        for (const value of [...secrets, ...local]) remember(value);
        inspectRows();
      },
    });
  }
  function checkTraffic() {
    // Only the redemption request may contain the account code, including its setup answer.
    const inspected = json(traffic.map(item => !savedDocument || item.url !== "/reset-code" ? item :
      { ...item, sent: item.sent.replace(`"code":"${savedDocument.accountCode}"`, "") }));
    assert.ok(!unsafe && local.every(secret => !inspected.includes(secret)), "Local secret in transit");
    for (const value of [...secrets, ...local]) {
      assert.ok(!diagnostics.includes(value) && rows.every(row => !row.includes(value)), "Unexpected stored secret");
      remember(value);
    }
  }
  proxy.on("request", forward);
  try {
    if (group !== "all" && group !== "core") {
      if (group.startsWith("android-")) {
        await withAndroid({ publish, proxy, origin, group, observe: message => { diagnostics += message; } }, scenarios);
      } else await scenarios();
      assert.equal(count(), "0");
      checkTraffic();
      return;
    }
    await browser(async evaluate => {
      // Interrupt an in-flight local confirmation before any durable setup exists.
      const interrupted = await evaluate(`(async () => {
        const { document, accountGroup, contentGroup } = await ${prepare};
        const confirming = setup.confirm(document.accountCode.slice(8 * accountGroup, 8 * accountGroup + 8),
          document.contentKey.slice(8 * contentGroup, 8 * contentGroup + 8), ${json(passphrase)});
        setup.lock();
        return confirming.then(() => null, () => document.root[4]);
      })()`);
      assert.ok(interrupted);
      await refuseBreak(evaluate, interrupted);
    });
    await browser(async (evaluate, offline, page) => {
      const result = await evaluate(prepare);
      const { document, accountGroup, contentGroup } = result;
      savedDocument = document;
      root = document.root;
      account = root[4];
      const first = document.accountCode.slice(8 * accountGroup, 8 * accountGroup + 8);
      const second = document.contentKey.slice(8 * contentGroup, 8 * contentGroup + 8);
      for (const secret of [document.accountCode, document.contentKey, first, second]) {
        local.push(secret);
        secrets.push(secret);
      }
      unlock = `setup.unlock(${json(account)}, ${json(passphrase)})`;
      save = `setup.save(${json(account)}, grant => {
        window.writes = (window.writes || 0) + 1;
        const scope = [grant.instanceId, grant.accountId, grant.history, grant.generation, grant.enrollment];
        return grant.access === "full" && JSON.stringify(scope) === '${json(root.slice(3, 8))}' && window.writes;
      })`;
      const confirm = (a, b) => `setup.confirm(...${json([a, b, passphrase])})`;
      for (const pair of [["", ""], ["", second], [first, ""], ["wrong", second], [first, "wrong"]]) {
        await assert.rejects(evaluate(confirm(...pair)));
        await beforeActivation(evaluate);
        await offline(true);
        await beforeActivation(evaluate);
        await offline(false);
      }
      assert.equal(await evaluate("window.writes || 0"), 0);
      assert.equal(traffic.length, 2);
      assert.ok(await evaluate(`(${abortWrite})("add", () => ${confirm(first, second)})`));
      await beforeActivation(evaluate);
      await evaluate(confirm(first, second));
      assert.equal(traffic.length, 2);
      await beforeActivation(evaluate);
      await checkRow(evaluate, page, "pending");
    });
    assert.equal(attempts("/register").length, 0);
    await browser(async evaluate => {
      await assert.rejects(evaluate(prepare));
      await assert.rejects(evaluate(register.replace(password, passphrase)));
      await assert.rejects(evaluate(unlock));
      drop = "/register";
      await assert.rejects(evaluate(register));
      assert.equal(attempts("/register")[0]?.status, 201);
      await beforeActivation(evaluate);
    });
    assert.equal(count(), "0");
    await browser(async evaluate => {
      await evaluate(signIn(bob));
      await assert.rejects(evaluate(activate));
      await assert.rejects(evaluate(unlock));
      await beforeActivation(evaluate);
      await evaluate(signIn({ username, password }));
      await assert.rejects(evaluate(activate.replace(passphrase, password)));
      assert.equal(attempts("/enrollment").length, 0);
      drop = "/enrollment";
      await assert.rejects(evaluate(activate));
      assert.equal(attempts("/enrollment")[0]?.status, 200);
      await beforeActivation(evaluate);
    });
    assert.equal(count(), "1");
    await browser(async (evaluate, offline, page) => {
      await offline(true);
      await assert.rejects(evaluate(unlock));
      await beforeActivation(evaluate);
      await assert.rejects(evaluate(`setup.stageRevision(${json(account)}, "pending")`));
      await offline(false);
      await checkRow(evaluate, page, "pending");
      await evaluate(signIn({ username, password }));
      incorrect = true;
      await assert.rejects(evaluate(activate));
      await beforeActivation(evaluate);
      incorrect = false;
      assert.ok(await evaluate(`(${abortWrite})("put", () => ${activate})`));
      await beforeActivation(evaluate);
      await checkRow(evaluate, page, "pending");
      await evaluate(activate);
      await checkRow(evaluate, page, "active");
      assert.equal(await evaluate(save), 1);
      await assert.rejects(evaluate(save.replace(account, bob.accountId)));
      // Sign-out locks the page even when another request prevents dispatch.
      await assert.rejects(evaluate("window.refresh = session.account(); session.logout()"));
      await assert.rejects(evaluate(save));
      assert.equal(await evaluate("window.refresh"), null);
      await evaluate("session.logout()");
    });
    const commits = attempts("/enrollment");
    assert.ok(commits.length === 4 && commits.every(entry => entry.status === 200 && entry.sent === commits[0].sent));
    const written = await checkBrowserRevision({
      browser, account, bob, signIn: signIn({ username, password }), unlock, attempts, abortWrite, sql,
      local, rows, loseReply: () => { drop = "/revisions"; }, tamper: value => { incorrect = value; },
    });
    const additional = await checkBrowserPairing({
      browser, applicant: test => browser(test, second), account, passphrase, signIn: signIn({ username, password }),
      foreign: signIn(bob), attempts, sql, local, rows, readRow, abortWrite, lose: purpose => { drop = purpose; },
      recovery: process.env.PAIRING_RECOVERY === "1" ? savedDocument : undefined,
      inspectApplicant(row, key) {
        const clear = inspect(row, key, root, "applicant", value => local.push(value));
        assert.ok([...secrets, key].every(value => !clear.includes(value)), "Unexpected credential in applicant vault");
        return JSON.parse(clear).identity;
      },
    });
    // Separate the reset sign-ins from the pairing and first enrollment rate limit budget.
    await restart();
    password = await checkBrowserResets({
      browser, applicant: test => browser(test, second), account, passphrase, password, unlock,
      login: password => signIn({ username, password }), accountCode: savedDocument.accountCode,
      lose: path => { drop = path; }, attempts, sql, readRow, checkRow, rows, local, secrets, additional,
    });
    await browser(async (evaluate, offline, page) => {
      await page("Runtime.evaluate", { expression: "window.peer = window.open('/'); void 0", userGesture: true });
      await evaluate(`(async () => {
        while (!peer?.setup) await new Promise(resolve => setTimeout(resolve, 50));
      })()`);
      await offline(true);
      await assert.rejects(evaluate(save));
      await assert.rejects(evaluate(unlock.replace(passphrase, password)));
      await assert.rejects(evaluate(save));
      const active = await evaluate(`(${readRow})()`);
      for (const change of [{ version: 2 }, { scope: active.scope.with(3, randomBytes(16).toString("hex")) },
        { snapshot: active.snapshot.slice(2) }]) {
        await evaluate(`(${replaceRow})(${json({ ...active, ...change })})`);
        await assert.rejects(evaluate(unlock));
        await assert.rejects(evaluate(save));
      }
      await evaluate(`(${replaceRow})(${json(active)})`);
      await evaluate(unlock);
      assert.equal(await evaluate(save), 1);
      // Reset a different account in a sessionless tab. This writer must stay unlocked.
      await offline(false);
      const next = "Aa1!" + randomBytes(24).toString("hex");
      const reset = [separate.accountId, separate.pending.document.accountCode, next];
      const replacement = await evaluate(`(async () => {
        const signal = new BroadcastChannel("mood-observer:lock:" + session.origin);
        const notified = new Promise(resolve => { signal.onmessage = () => resolve(); });
        const result = await peer.session.resetWithCode(...${json(reset)});
        await notified;
        signal.close();
        return result.accountCode;
      })()`);
      assert.ok(/^[a-f0-9]{64}$/.test(replacement) && replacement !== reset[1]);
      secrets.push(reset[1], next, replacement);
      assert.equal(await evaluate(save), 2);
      await offline(true);
      // Another tab attempting to switch local accounts must lock this one too.
      await evaluate(`(async () => {
        const signal = new BroadcastChannel("mood-observer:lock:" + session.origin);
        const locked = new Promise(resolve => { signal.onmessage = () => resolve(); });
        await peer.setup.unlock(${json(bob.accountId)}, "unknown").catch(() => {});
        await locked;
        signal.close();
        peer.close();
      })()`);
      await assert.rejects(evaluate(save));
      await evaluate(unlock);
      await offline(false);
      await evaluate(signIn(bob));
      await assert.rejects(evaluate(save));
      await page("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
    });
    await browser(async evaluate => {
      await evaluate(signIn({ username, password }));
      for (const action of [prepare, activate, unlock, save]) await assert.rejects(evaluate(action));
    });
    assert.equal(count(), "1");
    await restart();
    await scenarios();
    assert.equal(count(), "1");
    checkTraffic();
    const registration = JSON.parse(attempts("/register")[0].sent);
    const enrollment = JSON.parse(commits[0].sent);
    assert.ok(json(enrollment.root) === json(root) && !commits[0].sent.includes(registration.verifier));
    console.log("Document gate, protected vault, lost replies, exact activation, offline unlock and clearing passed.");
    return { enrollment, registration, identity, handle: await login({ username, password }), document: savedDocument,
      ...written, additional };
  } finally {
    proxy.off("request", forward);
    rmSync(profile, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
    rmSync(control, { recursive: true, force: true });
  }
}
