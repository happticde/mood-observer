import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

const json = JSON.stringify;
const secret = () => randomBytes(24).toString("hex");
const call = (action, ...args) => `setup.${action}(...${json(args)})`;
const recovery = (action, ...args) => `controller.${action}(...${json(args)})`;

export async function skipFirst(resume) {
  const read = session.recoveryRead;
  session.recoveryRead = async (...args) => {
    const { revisions } = await read(...args);
    return { revisions: revisions.slice(1), more: false };
  };
  try { return await resume(); } finally { session.recoveryRead = read; }
}

export async function recoveryRows() {
  const request = indexedDB.open("mood-observer");
  const db = await new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
  const store = db.transaction("recovery").objectStore("recovery");
  const keys = store.getAllKeys(), values = store.getAll();
  db.close();
  await new Promise(resolve => { store.transaction.oncomplete = resolve; });
  return keys.result.map((key, index) => [key, values.result[index]]);
}

export async function replaceCopy(key, value) {
  const request = indexedDB.open("mood-observer");
  const db = await new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
  const tx = db.transaction("recovery", "readwrite");
  const store = tx.objectStore("recovery");
  if (value) store.put(value, key);
  else store.delete(key);
  db.close();
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
}

// Neither the retired writer nor its revoked peer has a valid grant left.
// The old browser now has only an unrelated account's locked vault and queue.
export async function checkBrowserRecovery({ browser, applicant, sql, signIn, attempts, rows, local, inspect,
    abortWrite, lose, restart, first, other, exposure, history, vault, queue, checkOther, kept }) {
  const { account, root, user, recovery: { document } } = first;
  const id = json(account), passphrase = secret(), next = secret(), observation = secret();
  const oldReaders = [root[7], exposure.previous.grants[0][0][8]];
  const state = `window.controller = setup.recovery(${id}); void 0`;
  const review = recovery("review", document);
  const recover = confirmed => recovery("recover", document, passphrase, confirmed);
  const resume = recovery("resume", passphrase, document);
  const read = operation => call("restoredRevision", account, operation);
  const stored = `(${recoveryRows})()`;
  const snapshot = `Promise.all([${vault(account)}, ${stored}])`;
  const commits = () => attempts("/recovery-commit");
  const reads = () => attempts("/recovery-read");
  const evidence = () => sql(`SELECT encode(receipt, 'hex') FROM mood.first_enrollments WHERE account_id = '${account}';
    SELECT encode(receipt, 'hex') FROM mood.revisions WHERE account_id = '${account}' ORDER BY operation_id;`);
  const before = evidence();
  local.push(passphrase, next, observation);
  async function connect(screen) {
    await screen(signIn(user));
    assert.ok(await screen("session.account()") === account);
    await screen(state);
  }
  function checkVault(row, password, expected, status) {
    rows.push(json(row));
    const clear = inspect(row, password, expected, status, value => local.push(value));
    assert.ok(!clear.includes(document.contentKey) && !clear.includes(password));
  }

  await browser(async screen => {
    await connect(screen);
    await assert.rejects(screen(recovery("review", { ...document, contentKey: "0".repeat(64) })));
    await assert.rejects(screen(recovery("review", other.recovery.document)));
    assert.equal(reads().length, 0);
    // Omit the paired device and both signed removals from the public evidence.
    // Newer revisions have a tip this authentic older list cannot explain.
    await screen(`window.fetchState = session.recoveryState;
      session.recoveryState = async id => ({ ...await fetchState(id),
        state: { grants: [], changes: [], confirmations: [] } }); void 0`);
    await assert.rejects(screen(review));
    // A genuine archive from just before retirement can explain every record.
    // A newer change at confirmation requires another review, never a blind retry.
    await screen(`session.recoveryState = async id => {
      const current = await fetchState(id);
      current.state.changes.pop();
      return current;
    }; void 0`);
    const stale = await screen(review);
    assert.ok(stale.available === 2 && stale.more && stale.revoked.length === 1 && stale.notice);
    await screen("session.recoveryState = fetchState; void 0");
    await assert.rejects(screen(recover(true)));
    lose("/recovery-read");
    await assert.rejects(screen(review));
    assert.equal(reads().at(-1).status, 200);
    const preview = await screen(review);
    assert.ok(preview.notice && preview.available === 2 && oldReaders.every(key => preview.revoked.includes(key)));
    await assert.rejects(screen(recover(false)));
    await screen("setup.lock()");
    await assert.rejects(screen(recover(true)));
    assert.equal(commits().length, 0);
    const pins = await screen(stored);
    assert.ok(!await screen(vault(account)) && pins.length === 1 && pins[0][0].length === 4 &&
      /^[0-9a-f]{64}$/.test(pins[0][1]) && before === evidence());
  });

  const recovered = await applicant(async previous => {
    await connect(previous);
    await previous(review);
    await previous("controller.cancel()");
    await previous(call("unlock", account, exposure.readerKey));
    await previous(`window.readChanges = session.revocations;
      session.revocations = async id => {
        const old = await readChanges(id);
        old.changes.pop();
        return old;
      }; void 0`);
    await assert.rejects(previous(call("revocations", account)));
    await previous("session.revocations = readChanges; void 0");
    const active = await browser(async screen => {
      await connect(screen);
      // The final retirement happened after every record. Only the durable
      // digest learned in the last preview reveals this authentic rollback.
      const count = reads().length;
      await screen(`window.fetchState = session.recoveryState;
        session.recoveryState = async id => {
          const value = await fetchState(id);
          value.state.changes.pop();
          return value;
        }; void 0`);
      await assert.rejects(screen(review));
      assert.equal(reads().length, count);
      await screen("session.recoveryState = fetchState; void 0");
      await screen(review);
      lose("/recovery-commit");
      await assert.rejects(screen(recover(true)));
      assert.equal(commits().length, 1);
      assert.equal(commits()[0].status, 200);
      const { enrollment } = JSON.parse(commits()[0].sent);
      const active = enrollment.root;
      assert.ok(active[5] === root[5] && active[6] !== root[6] && !oldReaders.includes(active[7]));
      assert.ok(active.slice(8, 12).every(point => !root.includes(point)));
      const pending = (await screen(stored)).filter(([key]) => key.length === 2);
      assert.ok(pending.length === 1 && pending[0][0].length === 2 && !await screen(vault(account)));
      checkVault(pending[0][1], passphrase, active, "pending");
      await assert.rejects(screen(call("unlock", account, passphrase)));
      return active;
    });
    assert.ok(await previous("session.account()") === null);
    await connect(previous);
    await assert.rejects(previous(`session.checkInvitation(${id}, ${json(document.fingerprint)})`));
    const { entries } = await previous(`session.devices(${id})`);
    assert.ok(entries.length === 1 && entries[0].full && entries[0].id === active[7]);
    // Keep the old profile. The replacement needs new keys and a new approval.
    const joinKey = secret(), invitation = JSON.parse(commits()[0].sent).enrollment;
    local.push(joinKey);
    await previous(call("join", invitation, joinKey, { archivePrevious: true }));
    await previous(call("unlock", account, joinKey));
    const request = await previous(`setup.pairing(${id}).submit()`);
    assert.ok(!oldReaders.includes(request[8]) && request[6] === active[6]);
    await assert.rejects(previous(`setup.save(${id}, () => true)`));
    assert.equal((await previous(`session.devices(${id})`)).entries.length, 1);
    rows.push(json(await previous(stored)));
    return active;
  });

  // Verify a lost reply from disk, checkpoint the first page, then abort the
  // second page's local write and require fresh proof for that exact page.
  const checkpoint = await browser(async screen => {
    await connect(screen);
    // A reply naming another transition must not promote the pending vault.
    await screen(`window.fetchState = session.recoveryState;
      session.recoveryState = async id => {
        const current = await fetchState(id);
        current.transition[10] = "0".repeat(32);
        return current;
      }; void 0`);
    await assert.rejects(screen(resume));
    assert.ok(!await screen(vault(account)));
    await screen("session.recoveryState = fetchState; void 0");
    await screen(state);
    const short = await screen(`(${skipFirst})(() => ${resume})`);
    assert.ok(short.completed && short.missing === 1);
    await screen(call("unlock", account, passphrase));
    const incomplete = await screen(call("localBreaks", account));
    assert.ok(incomplete.provisional && !incomplete.active.length);
    await screen(state);
    const batch = await screen(resume);
    assert.ok(!batch.completed && batch.restored === 2 && batch.notice);
    checkVault(await screen(vault(account)), passphrase, recovered, "active");
    const saved = json(await screen(snapshot));
    rows.push(saved);
    await screen(state);
    assert.ok(await screen(`(${abortWrite})("add", () => ${resume})`));
    assert.ok(json(await screen(snapshot)) === saved);
    await screen(call("unlock", account, passphrase));
    const partial = await screen(call("localBreaks", account));
    assert.ok(partial.provisional && !partial.active.length && !partial.pending);
    return JSON.parse(reads().at(-1).sent);
  });
  await browser(async screen => {
    await connect(screen);
    await assert.rejects(screen(recovery("resume", passphrase, other.recovery.document)));
    await screen(state);
    const batch = await screen(resume);
    const retried = JSON.parse(reads().at(-1).sent);
    assert.ok(checkpoint.after && checkpoint.after === retried.after && checkpoint.challenge !== retried.challenge &&
      checkpoint.target === recovered[7] && retried.target === recovered[7]);
    assert.ok(batch.completed && batch.restored === 1 && batch.missing === 0);
    assert.equal(commits().length, 1);
    rows.push(json(await screen(stored)));
  });
  const queued = await browser(async (screen, offline) => {
    await offline(true);
    await assert.rejects(screen(call("unlock", account, other.passphrase)));
    await assert.rejects(screen(call("localBreaks", account)));
    await screen(call("unlock", account, passphrase));
    for (const [operation, intent] of history) assert.ok(await screen(read(operation)) === intent);
    await assert.rejects(screen(call("restoredRevision", other.account, exposure.operation)));
    await assert.rejects(screen(call("localBreaks", other.account)));
    const { active, pending: count, provisional } = await screen(call("localBreaks", account));
    assert.equal(active.length, 2, "Both recovered breaks must be discoverable offline");
    assert.equal(provisional, false);
    assert.equal(count, 0);
    assert.equal(new Set(active.map(entry => entry.operation)).size, 2);
    for (const entry of active) {
      assert.ok(entry.recovered && history.get(entry.operation) === entry.intent &&
        entry.day === JSON.parse(entry.intent).day);
      await assert.rejects(screen(call("undoBreak", account, entry.operation)));
      await assert.rejects(screen(call("moveBreak", account, entry.operation, "2026-03-31")));
    }
    assert.deepEqual(await screen(call("pendingRevisions", account)), []);
    await offline(false);
    await connect(screen);
    await screen(call("unlock", account, passphrase));
    const operation = await screen(call("stageRevision", account, observation));
    await screen(call("commitRevision", account, operation));
    const { record, device, recovery } = JSON.parse(attempts("/revisions").at(-1).sent);
    assert.ok(record[6] === recovered[6] && record[7] === recovered[7]);
    for (const open of [first.unwrap, exposure.unwrap])
      for (const copy of [device, recovery]) await assert.rejects(open(copy), { name: "OperationError" });
    const config = { zone: "UTC", calendar: observation, indicators: [], settings: [], scoring: [], recommendations: [] };
    const backup = await screen(call("exportArchive", account, document, config));
    for (const reader of oldReaders) await assert.rejects(screen(call("exportArchive", account, document, config, reader)));
    await offline(true);
    const restored = await screen(`Promise.all([import("/archive.js"), import("/hpke.js")]).then(
      ([archive, hpke]) => archive.openArchive(hpke, ...${json([backup.file, document])}))`);
    assert.ok(restored.active.length === 2 && restored.active.every(item => history.has(item.operation)));
    assert.ok(restored.other.some(item => item.operation === operation && item.intent === observation));
    assert.equal(restored.checkpoint.entries.length, 4);
    const pending = await screen(call("recordBreak", account, { zone: "UTC", calendar: observation }));
    const sealed = json(await screen(queue(account)));
    rows.push(sealed);
    const copies = (await screen(stored)).filter(([scope]) => scope.length === 7 && scope[5] === recovered[7]);
    assert.equal(copies.length, 3);
    return { pending, sealed, copies };
  });

  // Start the repair scenarios with a cold service and a separate request budget.
  await restart();
  const uploads = attempts("/revisions").length, prior = evidence();
  const list = call("localBreaks", account);
  async function checkList(screen, damaged) {
    await screen(call("unlock", account, passphrase));
    const view = await screen(list);
    assert.ok(view.pending === 1 && view.active.some(entry => entry.operation === queued.pending && !entry.recovered));
    assert.equal(view.provisional, damaged);
    assert.equal(view.active.length, damaged ? 1 : 3);
    if (!damaged) {
      for (const [operation, intent] of history) assert.ok(await screen(read(operation)) === intent);
      const restored = view.active.filter(entry => entry.recovered);
      assert.ok(restored.length === 2 && restored.every(entry => history.get(entry.operation) === entry.intent));
      await assert.rejects(screen(call("undoBreak", account, restored[0].operation)));
    }
    assert.ok(json(await screen(queue(account))) === queued.sealed && json(await screen(checkOther)) === kept);
  }

  // The current generation already has a committed edit. Its presence in a
  // recovery page must never fill a hole in the previous generation.
  for (const [key, value] of [[queued.copies[0][0], null], [queued.copies[2][0], queued.copies[1][1]]]) {
    await browser(async (screen, offline) => {
      await connect(screen);
      const count = reads().length;
      const intact = await screen(resume);
      assert.ok(intact.completed && !intact.restored && !intact.missing && reads().length === count);
      await offline(true);
      await checkList(screen, false);
      await screen(`(${replaceCopy})(...${json([key, value])})`);
    });
    await browser(async (screen, offline) => {
      await offline(true);
      await checkList(screen, true);
      await offline(false);
      await connect(screen);
      const damaged = json(await screen(snapshot));
      const count = reads().length;
      await assert.rejects(screen(recovery("resume", passphrase, other.recovery.document)));
      assert.equal(reads().length, count);
      const short = await screen(`(${skipFirst})(() => ${resume})`);
      assert.ok(!short.completed && short.missing === 1 && !short.restored && short.notice.includes("retry"));
      assert.ok(json(await screen(snapshot)) === damaged);
      assert.ok(await screen(`(${abortWrite})("put", () => ${resume})`));
      assert.ok(json(await screen(snapshot)) === damaged);
    });
    await browser(async (screen, offline) => {
      await connect(screen);
      const count = reads().length;
      const batch = await screen(resume);
      assert.ok(batch.completed && batch.missing === 0 && batch.restored === 1 && reads().length > count);
      const after = reads().length;
      const retry = await screen(resume);
      assert.ok(retry.completed && retry.missing === 0 && !retry.restored && reads().length === after);
      await offline(true);
      await checkList(screen, false);
    });
    assert.ok(commits().length === 1 && attempts("/revisions").length === uploads && evidence() === prior);
  }
  console.log("Completed archive, missing and substituted rows, interrupted repair and offline retry passed.");
  console.log("Total loss, stale evidence, lost reply, resumed batches and one new reader passed.");

  const fresh = await browser(async screen => {
    await connect(screen);
    const prior = evidence();
    await assert.rejects(screen(recovery("prepareFreshStart", false)));
    const { document, notice, accountGroup, contentGroup } = await screen(recovery("prepareFreshStart", true));
    assert.ok(notice && document.root[5] !== root[5] && document.root[12] !== root[12]);
    local.push(document.contentKey, document.accountCode);
    const code = document.accountCode.slice(8 * accountGroup, 8 * accountGroup + 8);
    const key = document.contentKey.slice(8 * contentGroup, 8 * contentGroup + 8);
    const start = (answer, confirmed) => recovery("freshStart", code, answer, next, confirmed);
    await assert.rejects(screen(start("", true)));
    await assert.rejects(screen(start(key, false)));
    assert.ok(commits().length === 1 && evidence() === prior);
    await screen(start(key, true));
    assert.ok(commits().length === 2 && commits()[1].status === 200);
    const verifier = createHash("sha256").update(document.accountCode, "hex").digest("hex");
    assert.ok(sql(`SELECT encode(replacement_verifier, 'hex') FROM mood.local_accounts
      WHERE account_id = '${account}'`) === verifier);
    return document;
  });
  await browser(async screen => {
    await connect(screen);
    const count = reads().length;
    const result = await screen(recovery("resume", next, fresh));
    assert.ok(result.completed && !result.restored && reads().length === count);
    await screen(state);
    await assert.rejects(screen(review));
    const preview = await screen(recovery("review", fresh));
    assert.ok(preview.available === 0 && !preview.more && !preview.revoked.length);
    await screen(call("unlock", account, next));
    checkVault(await screen(vault(account)), next, fresh.root, "active");
    assert.equal((await screen(call("localBreaks", account))).active.length, 0);
    assert.equal((await screen(call("syncBreaks", account))).active.length, 0);
    await assert.rejects(screen(read(exposure.operation)));
    assert.deepEqual(await screen(call("pendingRevisions", account)), []);
    const sent = attempts("/revisions").length;
    await assert.rejects(screen(call("commitRevision", account, queued.pending)));
    await assert.rejects(screen(call("importBreaks", account, passphrase, true)));
    assert.equal(attempts("/revisions").length, sent);
    assert.ok(json(await screen(queue(account))) === queued.sealed && json(await screen(checkOther)) === kept);
    const archive = await screen(stored);
    assert.ok(archive.some(([scope]) => scope.length === 6 && scope[5] === recovered[7]));
    rows.push(json(archive));
  });
  console.log("Separate loss confirmation, new document and isolation of old drafts and unrelated history passed.");
}
