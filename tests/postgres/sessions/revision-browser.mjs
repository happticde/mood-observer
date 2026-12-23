import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

const json = JSON.stringify;

export async function retained() {
  const request = indexedDB.open("mood-observer");
  const db = await new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
  const store = db.transaction("attempts").objectStore("attempts");
  const keys = store.getAllKeys(), values = store.getAll();
  db.close();
  await new Promise(resolve => { store.transaction.oncomplete = resolve; });
  return keys.result.map((key, index) => [key, values.result[index]]);
}

// Run a competing action after the server commits but before the writer sees the reply.
async function beforeReply(method, action, send) {
  const original = session[method];
  let interrupted = false;
  session[method] = async (...args) => {
    const response = await original(...args);
    await action();
    interrupted = true;
    return response;
  };
  try {
    await send();
    return false;
  } catch {
    return interrupted;
  } finally {
    session[method] = original;
  }
}

// Model another tab acknowledging the attempt and staging a replacement.
async function replaceAttempt(stage) {
  const request = indexedDB.open("mood-observer");
  const db = await new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
  const store = db.transaction("attempts", "readwrite").objectStore("attempts");
  store.clear();
  db.close();
  await new Promise(resolve => { store.transaction.oncomplete = resolve; });
  await stage();
}

export async function checkBrowserRevision({ browser, account, bob, signIn, unlock, attempts, abortWrite, sql,
    local, rows, loseReply, tamper }) {
  const label = randomBytes(32).toString("hex"), changed = randomBytes(32).toString("hex");
  const intent = json(["2031-06-07", "Europe/Berlin", "zone-1", "2031-06-07T10:00:00Z", "synthetic", label]);
  local.push(label, changed, "2031-06-07", "Europe/Berlin");
  const stage = `setup.stageRevision(${json(account)}, ${json(intent)})`;
  const pending = `setup.pendingRevisions(${json(account)})`;
  const count = () => sql("SELECT count(*) FROM mood.revisions");
  let operation, commit, queued;
  async function resume(evaluate) {
    await evaluate(signIn);
    assert.ok(await evaluate("session.account()") === account);
    await evaluate(unlock);
  }
  async function inspect(evaluate, expected) {
    const pending = await evaluate(`(${retained})()`);
    rows.push(json(pending));
    assert.equal(pending.length, expected);
    if (!expected) return;
    const [[key, sealed]] = pending;
    assert.ok(key[2] === account && key.at(-1) === operation && /^[a-f0-9]+$/.test(sealed));
    return sealed;
  }
  await browser(async (evaluate, offline) => {
    await assert.rejects(evaluate(stage));
    await resume(evaluate);
    await offline(true);
    await assert.rejects(evaluate(stage.replace(account, bob.accountId)));
    assert.ok(await evaluate(`(${abortWrite})("add", () => ${stage})`));
    await inspect(evaluate, 0);
    operation = await evaluate(stage);
    assert.match(operation, /^[0-9a-f]{32}$/);
    queued = await inspect(evaluate, 1);
    commit = `setup.commitRevision(${json(account)}, ${json(operation)})`;
    await assert.rejects(evaluate(commit));
    assert.equal(count(), "0");
    await offline(false);
    assert.ok(await evaluate(`(${beforeReply})("challenge", () => setup.lock(), () => ${commit})`));
    assert.equal(attempts("/revisions").length, 0);
    await evaluate(unlock);
    loseReply();
    await assert.rejects(evaluate(commit));
    assert.equal(count(), "1");
    assert.ok(await inspect(evaluate, 1) === queued);
  });
  const repeated = `setup.stageRevision(...${json([account, intent, operation])})`;
  await browser(async evaluate => {
    await assert.rejects(evaluate(pending));
    await assert.rejects(evaluate(commit));
    await resume(evaluate);
    await assert.rejects(evaluate(pending.replace(account, bob.accountId)));
    assert.ok(json(await evaluate(pending)) === json([operation]));
    commit = `(async () => setup.commitRevision(${json(account)}, (await ${pending})[0]))()`;
    await assert.rejects(evaluate(repeated));
    tamper(true);
    await assert.rejects(evaluate(commit));
    tamper(false);
    assert.ok(await evaluate(`(${abortWrite})("delete", () => ${commit})`));
    assert.ok(await inspect(evaluate, 1) === queued);
    await evaluate(commit);
    await inspect(evaluate, 0);
    await evaluate(repeated);
    await evaluate(commit);
    await inspect(evaluate, 0);
    await evaluate(repeated);
    const replace = `(${replaceAttempt})(() => ${repeated.replace(label, changed)})`;
    assert.ok(await evaluate(`(${beforeReply})("commit", () => ${replace}, () => ${commit})`));
    const conflict = await inspect(evaluate, 1);
    assert.ok(await evaluate(`${commit}.then(() => false, error => error.message === "Revision conflict")`));
    assert.ok(await inspect(evaluate, 1) === conflict);
    assert.equal(count(), "1");
  });
  const uploads = attempts("/revisions");
  assert.ok(uploads.length === 7 && uploads.every(row => row.status === 200 && row.received === uploads[0].received));
  const requests = uploads.map(row => JSON.parse(row.sent));
  const bodies = requests.map(({ record, device, recovery }) => ({ record, device, recovery }));
  assert.equal(new Set(requests.map(r => r.challenge)).size, requests.length);
  assert.ok(bodies.slice(0, 4).every(body => json(body) === json(bodies[0])));
  assert.equal(new Set(bodies.map(body => body.record[10])).size, 4);
  console.log("Offline staging, lost revision reply, restart, exact retry and retained conflict passed.");
  return { revision: bodies[0], intent };
}
