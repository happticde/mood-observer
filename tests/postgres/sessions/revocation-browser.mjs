import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { recipient } from "./pairing-browser.mjs";
import { checkBrowserRecovery } from "./recovery-browser.mjs";
import { checkBrowserConflicts } from "./conflicts-browser.mjs";
import { checkBrowserSync, checkConfirmedImport, checkUndoFirst } from "./sync-browser.mjs";
import { checkBrowserCalendar, checkSupplemental } from "./calendar-browser.mjs";
import { retained } from "./revision-browser.mjs";

const json = JSON.stringify;
const secret = () => randomBytes(24).toString("hex");
const call = (action, ...args) => `setup.${action}(...${json(args)})`;
const pair = (action, ...args) => `pair.${action}(...${json(args)})`;
const status = (view, id) => view.entries.find(entry => entry.id === id)?.status;

async function decrypt(raw, record) {
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: Buffer.from(record[12], "hex"),
    additionalData: Buffer.from(json(record.slice(0, 12))) }, key, Buffer.from(record[13], "hex"));
  return Buffer.from(clear).toString();
}

// Return authentic pairing evidence and any captured revision even after
// the honest service has stopped delivering to this recipient.
function replayGrant(grant, { record, device }) {
  return `window.sentCopies = [];
    session.pair = async (id, fields) => {
      if (fields[2] === "pair-source") return ${json([record, device])};
      if (fields[2] === "pair-copy") sentCopies.push(fields);
      return [...${json(grant)}, ...sentCopies];
    }; void 0`;
}

// Two more synthetic accounts share the first profile. One retires voluntarily
// while the other keeps a remotely revoked device's unsent work.
export async function checkBrowserRevocation({ browser, applicant, recoveryScreen, android, sql, signIn, attempts,
    rows, local, secrets, readRow, inspect, abortWrite, lose, scan, restart, group = "all" }) {
  const vault = account => `(${readRow})(${json(account)})`;
  const queue = account => `(${retained})().then(items => items.filter(([key]) => key[2] === ${json(account)}))`;
  const snapshot = account => `Promise.all([${vault(account)}, ${queue(account)}])`;
  const uploads = () => attempts("/revisions");
  const latest = () => JSON.parse(uploads().at(-1).sent);

  async function enroll(writer, username, onPrepared) {
    const user = { username, password: "Aa1!" + secret() }, passphrase = secret();
    const code = sql("SELECT code FROM mood.issue_invitation()", "mood_admin");
    const { document, accountGroup, contentGroup } = await writer(call("prepare", code));
    const { root, accountCode, contentKey, fingerprint } = document;
    const account = root[4];
    assert.match(account, /^[0-9a-f-]{36}$/);
    onPrepared?.(account);
    secrets.push(code, user.password);
    local.push(passphrase, accountCode, contentKey);
    await writer(call("confirm", accountCode.slice(accountGroup * 8, accountGroup * 8 + 8),
      contentKey.slice(contentGroup * 8, contentGroup * 8 + 8), passphrase));
    await writer(call("register", username, user.password, code, passphrase));
    await writer(signIn(user));
    await writer(call("activate", passphrase));
    const enrollment = await writer(`setup.pairing(${json(account)}).invitation()`);
    const row = await writer(vault(account));
    rows.push(json(row));
    const clear = inspect(row, passphrase, root, "active", value => local.push(value));
    const unwrap = await recipient(JSON.parse(clear).identity);
    return { user, passphrase, account, root, unwrap, recovery: { enrollment, document: { root, contentKey, fingerprint } } };
  }

  async function connect(screen, { user, account, passphrase }, unlock = true) {
    await screen(signIn(user));
    assert.ok(await screen("session.account()") === account);
    if (unlock) {
      await screen(call("unlock", account, passphrase));
      await screen(`window.pair = setup.pairing(${json(account)}); void 0`);
    }
  }

  async function interrupt(writer, { account, passphrase, recovery }) {
    await writer(`window.sendChange = session.revocations; window.interrupted = false;
      session.revocations = async (id, change) => {
        if (change?.fields[2] === "retire") {
          interrupted = true;
          throw Error("Offline");
        }
        return sendChange(id, change);
      }; void 0`);
    await assert.rejects(writer(call("retire", account, passphrase, { discard: true, document: recovery.document })));
    assert.ok(await writer("interrupted"));
    await writer("session.revocations = sendChange; void 0");
    await assert.rejects(writer(call("stageRevision", account, "unsent")));
  }

  async function prepareOther(writer, offline) {
    const other = await enroll(writer, "RemoteRemoval");
    const label = secret();
    local.push(label);
    await offline(true);
    other.edit = await writer(call("stageRevision", other.account, label));
    other.pending = json(await writer(queue(other.account)));
    rows.push(other.pending);
    await offline(false);
    await writer(call("retirement", other.account));
    await interrupt(writer, other);
    await writer("session.logout()");
    return other;
  }

  async function removeOther(writer, other) {
    await applicant(async second => {
      await connect(second, other, false);
      await second(call("revoke", other.account, other.root[7], other.recovery));
    });
    // A remote change won while retirement was interrupted. Unlock locally, keep the exact queue.
    await connect(writer, other, false);
    await assert.rejects(writer(call("unlock", other.account, other.passphrase)));
    await assert.rejects(writer(call("resumeRetirement", other.account, other.passphrase, other.recovery.document)));
    await writer(call("unlock", other.account, other.passphrase));
    const denied = uploads().length;
    await assert.rejects(writer(call("commitRevision", other.account, other.edit)));
    assert.equal(uploads().length, denied);
    const newPassword = "Aa1!" + secret();
    secrets.push(newPassword);
    await assert.rejects(writer(call("resetWithDevice", other.account, other.passphrase, newPassword)));
    await connect(writer, other);
    assert.ok(json(await writer(queue(other.account))) === other.pending);
    const kept = json(await writer(snapshot(other.account)));
    rows.push(kept);
    return kept;
  }

  async function checkDelivery(other, kept) {
    const checkOther = () => browser(async writer => {
      assert.ok(json(await writer(snapshot(other.account))) === kept);
      assert.equal(sql(`SELECT count(*) FROM mood.first_enrollments WHERE account_id = '${other.account}'`), "1");
    });
    const fixture = { browser, applicant, recoveryScreen, sql, attempts, rows, local, lose, enroll, connect,
      queue, abortWrite, scan, foreign: other.account, vault, inspect, restart, checkOther };
    if (group === "supplemental") {
      await restart();
      return checkSupplemental(fixture);
    }
    if (group === "android-limited" || group === "android-full") {
      // Only the selected peer moves to the device. Retain the unrelated draft on desktop.
      const limited = group === "android-limited";
      fixture[limited ? "applicant" : "recoveryScreen"] = android;
      const scenarios = limited
        ? [checkBrowserCalendar, checkConfirmedImport, checkUndoFirst, checkBrowserSync, checkBrowserConflicts]
        : [checkBrowserCalendar, checkBrowserSync];
      for (const scenario of scenarios) {
        await restart();
        await scenario(fixture);
      }
      return checkOther();
    }
    if (group === "all" || group === "sync") {
      await restart();
      await checkBrowserConflicts(fixture);
      await restart();
      await checkUndoFirst(fixture);
      await restart();
      await checkConfirmedImport(fixture);
      await restart();
      await checkBrowserSync(fixture);
    }
    if (group !== "sync") {
      await restart();
      await checkBrowserCalendar(fixture, group);
    }
    await checkOther();
  }

  // Each independent group needs a real second account with a retained encrypted draft.
  if (group !== "all" && group !== "core") {
    const other = await browser(prepareOther);
    try {
      const kept = await browser(writer => removeOther(writer, other));
      await checkDelivery(other, kept);
      scan();
    } finally {
      sql(`DELETE FROM mood.local_accounts WHERE account_id = '${other.account}'`);
    }
    return;
  }

  const { first, other, exposure } = await browser(async (writer, offline) => {
    const other = await prepareOther(writer, offline);
    const first = await enroll(writer, "Retirement");
    const { account, root, recovery, passphrase } = first;
    const calendar = secret(), observation = secret(), readerKey = secret();
    local.push(calendar, observation, readerKey);
    const config = { zone: "UTC", calendar, indicators: [], scoring: [], recommendations: [], settings: [] };
    await writer(`window.pair = setup.pairing(${json(account)}); void 0`);
    const exposure = await applicant(async second => {
      await connect(second, first, false);
      await second(call("join", recovery.enrollment, readerKey));
      await second(call("unlock", account, readerKey));
      await second(`window.pair = setup.pairing(${json(account)}); void 0`);
      const request = await second(pair("submit"));
      const { offer, fingerprint, firstDay } = await writer(pair("offer", request, config));
      const displayed = await second(pair("compare", offer));
      await writer(pair("confirm", await second(pair("answer", fingerprint)), displayed));
      await writer(pair("approve", passphrase));
      await writer(pair("configure"));
      await second(pair("refresh"));
      const row = await second(vault(account));
      rows.push(json(row));
      const clear = inspect(row, readerKey, root, "applicant", value => local.push(value));
      const unwrap = await recipient(JSON.parse(clear).identity);
      await writer(pair("refresh"));
      const grant = JSON.parse(attempts("/pairing").at(-1).received).result;
      const previous = await writer(`session.revocations(${json(account)})`);
      await offline(true);
      // The third screen has no enrolled device, just the saved document and encrypted backup.
      const view = await recoveryScreen(async control => {
        await connect(control, first, false);
        return control(call("revoke", account, request[8], recovery));
      });
      assert.ok(view.started && status(view, root[7]) === "pending" && status(view, request[8]) === "revoked");
      // Recovery on a locked vault still learns the removal, even when the target is already gone.
      await connect(second, first, false);
      await assert.rejects(second(call("revoke", account, request[8], recovery)));
      await second(call("unlock", account, readerKey));
      await second(`session.revocations = async () => (${json(previous)}); void 0`);
      await assert.rejects(second(call("revocations", account)));
      const intent = json({ day: firstDay, calendar, observation });
      const operation = await writer(call("stageRevision", account, intent));
      await offline(false);

      // Withhold the change. The honest service rejects the stale upload, but a
      // dishonest relay already has its bytes and can return them for distribution.
      await writer(`window.fetchState = session.revocations;
        session.revocations = async () => (${json(previous)}); void 0`);
      const before = uploads().length;
      await assert.rejects(writer(call("commitRevision", account, operation)));
      assert.ok(uploads().length === before + 1 && uploads().at(-1).status === 400);
      const stale = latest();
      await writer(replayGrant(grant, stale));
      await writer(pair("deliver", operation));
      const copies = await writer("sentCopies");
      assert.equal(copies.length, 1);
      const oldKey = await unwrap(copies[0]);
      assert.ok(await decrypt(oldKey, stale.record) === intent);

      await writer("session.revocations = fetchState; void 0");
      // A failed durable update must never acknowledge the rotation.
      const confirms = () => attempts("/revocations").filter(item => JSON.parse(item.sent).fields?.[2] === "confirm");
      const count = confirms().length;
      assert.ok(await writer(`(${abortWrite})("put", () => ${call("revocations", account)})`));
      assert.equal(confirms().length, count);
      const applied = await writer(call("revocations", account));
      assert.ok(applied.tip === view.tip && status(applied, root[7]) === "confirmed" &&
        status(applied, request[8]) === "revoked");
      assert.equal(confirms().length, count + 1);
      await assert.rejects(writer(pair("deliver", operation)));
      assert.equal(await writer("sentCopies.length"), 1);
      return { operation, intent, previous, grant, stale, oldKey, unwrap, readerKey };
    });
    return { first, other, exposure };
  });

  const { account, root, passphrase, recovery } = first;
  const { operation, intent, previous, grant, stale, oldKey, unwrap } = exposure;
  const history = new Map([[operation, intent]]);
  const commit = call("commitRevision", account, operation);
  const checkOther = snapshot(other.account);
  // An expired request gets new keys. It must keep the revocation pinned for this history.
  const replacement = { ...first, passphrase: secret() };
  local.push(replacement.passphrase);
  await recoveryScreen(async control => {
    await connect(control, replacement, false);
    await control(call("join", recovery.enrollment, replacement.passphrase));
    await control(call("unlock", account, replacement.passphrase));
    await control(call("revocations", account));
    await control("window.now = Date.now; Date.now = () => now() + 700000; void 0");
    await control(call("renewPairing", account, replacement.passphrase));
  });
  await recoveryScreen(async control => {
    await connect(control, replacement);
    await control(`session.revocations = async () => (${json(previous)}); void 0`);
    await assert.rejects(control(call("revocations", account)));
  });
  const kept = await browser(async (writer, offline) => {
    await offline(true);
    await writer(call("unlock", account, passphrase));
    assert.ok((await writer(call("pendingRevisions", account))).includes(operation));
    const queued = json(await writer(queue(account)));
    rows.push(queued);
    await offline(false);
    await connect(writer, first);
    const before = uploads().length;
    await writer(`window.fetchState = session.revocations;
      session.revocations = async () => (${json(previous)}); void 0`);
    await assert.rejects(writer(commit));
    assert.equal(uploads().length, before);
    assert.ok(json(await writer(queue(account))) === queued);
    await writer("session.revocations = fetchState; void 0");
    const verified = await writer(call("revocations", account));
    assert.equal(status(verified, root[7]), "confirmed");
    assert.ok(await writer(`(${abortWrite})("put", () => ${commit})`));
    assert.equal(uploads().length, before);
    assert.ok(json(await writer(queue(account))) === queued);
    lose("/revisions");
    await assert.rejects(writer(commit));
    assert.equal(uploads().at(-1).status, 200);
    const fresh = latest();
    assert.ok(fresh.record[8] === verified.tip && fresh.record[8] !== stale.record[8] &&
      fresh.record[9] === operation && stale.record[9] === operation &&
      fresh.record[10] !== stale.record[10] && fresh.record[13] !== stale.record[13]);
    assert.ok(await decrypt(await first.unwrap(fresh.device), fresh.record) === intent);
    await assert.rejects(decrypt(oldKey, fresh.record), { name: "OperationError" });
    for (const copy of [fresh.device, fresh.recovery]) await assert.rejects(unwrap(copy), { name: "OperationError" });
    await writer(commit);
    assert.ok(["record", "device", "recovery"].every(field => json(fresh[field]) === json(latest()[field])));
    assert.equal(sql(`SELECT count(*) FROM mood.revisions WHERE account_id = '${account}'`), "1");
    assert.equal(sql(`SELECT count(*) FROM mood.pairing_copies WHERE account_id = '${account}'`), "0");
    assert.deepEqual(await writer(call("pendingRevisions", account)), []);
    await writer(replayGrant(grant, fresh));
    await assert.rejects(writer(pair("deliver", operation)));
    assert.equal(await writer("sentCopies.length"), 0);
    console.log("Withheld removal exposed one edit. Durable confirmation, rollback rejection and fresh retry passed.");

    const kept = await removeOther(writer, other);

    await connect(writer, first);
    // Keep an opaque revision and two ordinary breaks across recovery batches.
    for (let i = 0; i < 2; i++) {
      const id = await writer(call("recordBreak", account, { zone: "Europe/Berlin", calendar: "zone-1" }));
      const { active } = await writer(call("localBreaks", account));
      assert.equal(active.length, i + 1);
      const observation = active.find(entry => entry.operation === id).intent;
      local.push(observation);
      await writer(call("commitRevision", account, id));
      history.set(id, observation);
    }
    await writer(call("retirement", account));
    const discard = await writer(call("stageRevision", account, intent));
    // New work arrived after review. Even explicit consent for the older queue cannot discard it.
    await assert.rejects(writer(call("retire", account, passphrase, { discard: true, document: recovery.document })));
    const preview = await writer(call("retirement", account));
    assert.ok(preview.needsRecovery && preview.warning && json(preview.pending) === json([discard]));
    const retire = (secret, discard, document) => call("retire", account, secret, { discard, document });
    await assert.rejects(writer(retire(passphrase, false, recovery.document)));
    await assert.rejects(writer(retire(passphrase, true)));
    await assert.rejects(writer(retire(passphrase, true, other.recovery.document)));
    await assert.rejects(writer(retire(other.passphrase, true, recovery.document)));
    assert.ok((await writer(call("pendingRevisions", account))).includes(discard));
    // Interrupt dispatch after consent. Even before the service commits,
    // a restart cannot admit a new edit to the queue selected for deletion.
    await interrupt(writer, first);
    return kept;
  });

  const finish = call("resumeRetirement", account, passphrase, recovery.document);
  const retirement = await browser(async writer => {
    await connect(writer, first, false);
    await assert.rejects(writer(call("unlock", account, passphrase)));
    lose("retire");
    await assert.rejects(writer(finish));
    const sent = attempts("/revocations").at(-1);
    assert.ok(sent.status === 200 && JSON.parse(sent.sent).fields[2] === "retire");
    const retirement = json(await writer(snapshot(account)));
    rows.push(retirement);
    assert.equal((await writer(queue(account))).length, 1);
    return retirement;
  });

  await browser(async writer => {
    assert.ok(json(await writer(snapshot(account))) === retirement);
    await connect(writer, first, false);
    await assert.rejects(writer(call("unlock", account, passphrase)));
    assert.ok(await writer(`(${abortWrite})("delete", () => ${finish})`));
    assert.ok(await writer(vault(account)) && (await writer(queue(account))).length === 1);
  });
  await browser(async (writer, offline) => {
    await connect(writer, first, false);
    await writer(finish);
    assert.ok(await writer("session.account()") === null);
    assert.ok(!await writer(vault(account)));
    assert.equal((await writer(queue(account))).length, 0);
    assert.ok(json(await writer(checkOther)) === kept);
    await offline(true);
    await writer(call("unlock", other.account, other.passphrase));
    assert.ok((await writer(call("pendingRevisions", other.account))).includes(other.edit));
    assert.ok(json(await writer(queue(other.account))) === other.pending);
  });
  console.log("Remote queue retention, last-device proof, explicit loss and scoped retirement across restarts passed.");
  await restart();
  await checkBrowserRecovery({ browser, applicant, sql, signIn, attempts, rows, local, inspect, abortWrite, lose, restart,
    first, other, exposure, history, vault, queue, checkOther, kept });
  if (group === "all") await checkDelivery(other, kept);
  scan();
  // Restore the two-account service fixture after inspecting all disposable rows.
  sql(`DELETE FROM mood.local_accounts WHERE account_id IN ('${account}', '${other.account}')`);
}
