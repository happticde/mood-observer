import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { controls } from "../../offline/check.mjs";
import { reorder } from "./calendar-browser.mjs";
import { recoveryRows, replaceCopy, skipFirst } from "./recovery-browser.mjs";
import { retained } from "./revision-browser.mjs";

const json = JSON.stringify;
const call = (action, ...args) => `setup.${action}(...${json(args)})`;
const pair = (action, ...args) => `pair.${action}(...${json(args)})`;
const matches = (actual, expected) => json([...actual].sort()) === json([...expected].sort());

// Serialize one page as the previous client did. Leave the authenticated
// encryption, service evidence and actual IndexedDB writes in place.
async function olderCheckpoint(resume, countOnly = false) {
  const stringify = JSON.stringify;
  JSON.stringify = (value, ...args) => {
    if (value?.restore) value = { ...value, restore: { ...value.restore, inventory: undefined,
      count: countOnly ? value.restore.count : undefined } };
    if (!countOnly && value?.receipt && value.intent) value = { ...value, generation: undefined, limited: undefined };
    return stringify(value, ...args);
  };
  try { return await resume(); } finally { JSON.stringify = stringify; }
}

// Keep two deliberate taps identical down to the millisecond. Restore the
// clock before checking the next service challenge or membership change.
async function tapAt(account, calendar, time) {
  const Clock = Date;
  window.Date = class extends Clock {
    constructor(...args) { super(...(args.length ? args : [time])); }
  };
  try {
    return await setup.recordBreak(account, calendar);
  } finally {
    window.Date = Clock;
  }
}

async function pairedDevices({ browser, applicant, sql, local, enroll, connect }, username) {
  function secret() {
    const value = randomBytes(24).toString("hex");
    local.push(value);
    return value;
  }
  const time = Date.now(), hour = new Date(time).getUTCHours();
  const calendar = { zone: hour < 6 || hour >= 18 ? "Pacific/Auckland" : "UTC", calendar: secret() };
  const settings = { ...calendar, indicators: [], scoring: [], recommendations: [], settings: [] };
  const owner = await browser(async writer => {
    const enrolled = await enroll(writer, username);
    await writer("session.logout()");
    return enrolled;
  });
  const { account, passphrase, recovery } = owner;
  const phone = { ...owner, passphrase: secret() };
  const sync = call("syncBreaks", account);
  const tap = call("recordBreak", account, calendar);
  function committed(expected) {
    const ids = sql(`SELECT encode(operation_id,'hex') FROM mood.revisions WHERE account_id = '${account}'`);
    assert.ok(matches(ids ? ids.split("\n") : [], expected), "Unexpected committed operations");
  }

  // Only the two comparison screens overlap. Re-enrollment gets a limited
  // grant, so an earlier edit made with full access must remain archived.
  async function configure(key, previous) {
    return browser(writer => applicant(async reader => {
      await connect(writer, owner);
      await connect(reader, owner, false);
      await reader(call("join", recovery.enrollment, key, ...(previous
        ? [{ archivePrevious: true, previousPassphrase: previous }] : [])));
      await reader(call("unlock", account, key));
      await reader(`window.pair = setup.pairing(${json(account)}); void 0`);
      await assert.rejects(reader(tap));
      const request = await reader(pair("submit"));
      const { offer, fingerprint } = await writer(pair("offer", request, settings));
      const displayed = await reader(pair("compare", offer));
      await writer(pair("confirm", await reader(pair("answer", fingerprint)), displayed));
      await writer(pair("approve", passphrase));
      await writer(pair("configure"));
      await writer(pair("refresh"));
      assert.equal((await reader(pair("refresh"))).access, "limited");
      if (!previous) {
        await reader(pair("requestFull", key));
        await writer(pair("upgrade", request[8], passphrase));
        // Close before fetching the upgrade. The next foreground sync must refresh the grant.
      }
      await reader("session.logout()");
      await writer("session.logout()");
      return request[8];
    }));
  }

  async function visit(device, run) {
    const launch = device === owner ? browser : applicant;
    assert.equal(sql(`SELECT count(*) FROM mood.sessions WHERE account_id = '${account}'`), "0");
    return launch(async (screen, offline, page, { android = false } = {}) => {
      // Only change permissions in a disposable desktop profile.
      if (!android && await screen("'SyncManager' in window")) {
        await page("Browser.setPermission", { origin: await screen("location.origin"),
          permission: { name: "background-sync" }, setting: "denied" });
        assert.equal(await screen('navigator.permissions.query({name:"background-sync"}).then(p => p.state)'), "denied");
      }
      assert.equal(await screen("navigator.serviceWorker.getRegistrations().then(all => all.length)"), 0);
      await connect(screen, device);
      const result = await run(screen, offline);
      await screen("session.logout()");
      return result;
    });
  }

  const target = await configure(phone.passphrase);
  return { owner, phone, target, visit, configure, committed, tap, sync, secret, time, calendar };
}

export async function checkUndoFirst(fixture) {
  const { attempts, scan, sql } = fixture;
  const { owner, phone, target, visit, committed, tap, sync } = await pairedDevices(fixture, "UndoFirst");
  const { account } = owner;
  const history = call("sendHistory", account, target), local = call("localBreaks", account);
  const operations = [], receipts = [];
  const messages = purpose => attempts("/pairing").map(row => JSON.parse(row.sent).fields)
    .filter(fields => fields[2] === purpose && fields[4] === account);

  async function sendUndo(writer) {
    const parent = await writer(tap);
    const undo = await writer(call("undoBreak", account, parent));
    operations.push(parent, undo);
    const view = await writer(call("syncBreaks", account, false));
    assert.ok(!view.pending && !view.active.length);
    committed(operations);
    receipts.push(await writer(pair("deliver", undo)));
    assert.ok(receipts.at(-1) && matches(messages("pair-copy").map(fields => fields[10]), receipts));
  }

  async function receive(reader) {
    const before = attempts("/relay").length;
    const view = await reader(sync);
    assert.equal(attempts("/relay").length - before, 1);
    assert.equal(messages("pair-receipt").length, 0);
    assert.ok(matches(new Set(messages("pair-record").map(fields => fields[9])), receipts));
    return view;
  }

  await visit(owner, async writer => {
    await sendUndo(writer);
    await writer(history);
  });
  for (let attempt = 0; attempt < 2; ++attempt) {
    await visit(phone, async reader => {
      const view = await receive(reader);
      assert.ok(matches(view.operations, operations) && !view.active.length && !view.pending &&
        !view.gaps && !view.provisional);
    });
  }

  // An empty inbox after a complete summary must reopen the gap. Keep
  // the waiting undo and an independent offline tap across a restart.
  await visit(owner, sendUndo);
  const draft = await visit(phone, async (reader, offline) => {
    const view = await receive(reader);
    assert.ok(view.provisional && view.gaps === 1 && !view.active.length &&
      matches(view.operations, operations.slice(0, 2)));
    await offline(true);
    const draft = await reader(tap);
    await offline(false);
    return draft;
  });
  await visit(owner, writer => writer(history));
  await visit(phone, async reader => {
    const saved = await reader(local);
    assert.ok(saved.provisional && saved.gaps === 1 && saved.pending === 1 && saved.active.length === 1 &&
      saved.active[0].operation === draft);
    await reader(`(${reorder})()`);
    const view = await receive(reader);
    assert.ok(await reader("reordered") && !view.provisional && !view.gaps && !view.pending &&
      matches(view.operations, [...operations, draft]) && matches(view.active.map(item => item.operation), [draft]));
  });
  committed([...operations, draft]);
  scan();
  sql(`DELETE FROM mood.local_accounts WHERE account_id = '${account}'`);
  console.log("Undo before history, empty inbox, restart, reversed duplicates and independent offline tap passed.");
}

async function changedReceipt(operation, confirm) {
  const send = session.pair;
  let changed = false;
  session.pair = async (id, fields, ...args) => {
    const result = await send(id, fields, ...args);
    if (fields[2] !== "pair-receipt" || fields[9] !== operation) return result;
    changed = true;
    return [["0".repeat(64)]];
  };
  try {
    await confirm();
    return false;
  } catch {
    return changed;
  } finally {
    session.pair = send;
  }
}

export async function checkConfirmedImport(fixture) {
  const { attempts, lose, queue, abortWrite, scan, sql } = fixture;
  for (const competing of [false, true]) {
    const { owner, phone, target, visit, configure, committed, tap, sync, secret } =
      await pairedDevices(fixture, competing ? "CompetingUndo" : "ImportControl");
    const { account, passphrase } = owner;
    const pending = call("pendingRevisions", account), local = call("localBreaks", account);
    const parent = await visit(owner, async writer => {
      const parent = await writer(tap);
      await writer(sync);
      return parent;
    });
    const undo = call("undoBreak", account, parent);
    const { stale, missing, archived } = await visit(phone, async (reader, offline) => {
      const initial = await reader(sync);
      assert.ok(matches(initial.operations, [parent]) && !initial.pending);
      await offline(true);
      const stale = competing && await reader(undo);
      const missing = await reader(tap);
      assert.ok(matches(await reader(pending), competing ? [stale, missing] : [missing]));
      const archived = await reader(queue(account));
      await offline(false);
      return { stale, missing, archived };
    });
    const winner = await visit(owner, async writer => {
      const winner = await writer(undo);
      await writer(sync);
      await writer(call("revoke", account, target, passphrase));
      return winner;
    });
    committed([parent, winner]);
    const fresh = { ...owner, passphrase: secret() };
    const current = await configure(fresh.passphrase, phone.passphrase);
    await visit(owner, writer => writer(sync));
    const confirm = call("importBreaks", account, phone.passphrase, true);
    const before = attempts("/revisions").length;
    const { draft, saved } = await visit(fresh, async reader => {
      const initial = await reader(sync);
      assert.ok(matches(initial.operations, [parent, winner]) && !initial.active.length && !initial.pending);
      assert.ok(json(await reader(queue(account))) === json(archived));
      const draft = await reader(tap);
      // Include the replacement's draft, the archived attempts and other accounts.
      const saved = json(await reader(`(${retained})()`));
      assert.equal(await reader(call("importBreaks", account, phone.passphrase, false)), 0);
      if (stale) assert.ok(await reader(`(${changedReceipt})(${json(stale)}, () => ${confirm})`));
      assert.ok(await reader(`(${abortWrite})("add", () => ${confirm})`));
      assert.ok(json(await reader(`(${retained})()`)) === saved);
      assert.ok(matches((await reader(local)).active.map(item => item.operation), [draft]));
      assert.equal(await reader(confirm), 1);
      assert.ok(matches(await reader(pending), [draft, missing]));
      lose("/revisions");
      await assert.rejects(reader(call("commitRevision", account, missing)));
      committed([parent, winner, missing]);
      return { draft, saved };
    });
    await visit(fresh, async reader => {
      assert.equal(await reader(confirm), 0);
      assert.ok(matches(await reader(pending), [draft, missing]));
      const retainedWork = await reader(`(${retained})()`);
      assert.ok(json(retainedWork.filter(([key]) => key[5] !== current || key.at(-1) !== missing)) === saved);
      const view = await reader(sync);
      assert.ok(!view.pending && matches(view.operations, [parent, winner, missing, draft]) &&
        matches(view.active.map(item => item.operation), [missing, draft]));
      assert.ok(json(await reader(queue(account))) === json(archived));
    });
    const uploads = attempts("/revisions").slice(before);
    assert.ok(uploads.every(row => row.status === 200 && JSON.parse(row.sent).record[7] === current) &&
      matches(uploads.map(row => JSON.parse(row.sent).record[9]), [missing, missing, draft]));
    committed([parent, winner, missing, draft]);
    scan();
    sql(`DELETE FROM mood.local_accounts WHERE account_id = '${account}'`);
    console.log("Confirmed import", competing ? "with" : "without", "a competing undo, lost reply and restart passed.");
  }
}

export async function checkBrowserSync(fixture) {
  const { recoveryScreen, sql, attempts, rows, lose, connect, queue, scan, foreign, abortWrite } = fixture;
  const { owner, phone, target: revoked, visit, configure, committed, tap, sync, secret, time, calendar } =
    await pairedDevices(fixture, "AlternatingDevices");
  const { account, passphrase, recovery } = owner;
  const phoneKey = phone.passphrase, replacement = secret(), fresh = { ...owner, passphrase: replacement };
  const pending = call("pendingRevisions", account);
  const at = time => `(${tapAt})(...${json([account, calendar, time])})`;
  const uploads = () => attempts("/revisions");
  const lookups = () => attempts("/pairing").map(row => JSON.parse(row.sent).fields)
    .filter(fields => fields[2] === "pair-receipt" && fields[4] === account).map(fields => fields[9]);

  async function lost(screen, edits, active) {
    const before = uploads().length;
    lose("/revisions");
    await assert.rejects(screen(sync));
    const sent = uploads().at(-1);
    assert.ok(uploads().length === before + 1 && sent.status === 200 && edits.includes(JSON.parse(sent.sent).record[9]));
    assert.ok(matches(await screen(pending), edits));
    const view = await screen(call("localBreaks", account));
    assert.ok(view.pending === edits.length && matches(view.active.map(item => item.operation), active));
  }

  async function reconnect(screen, offline, operations, active) {
    for (let retry = 0; retry < 2; ++retry) {
      await offline(true);
      await offline(false);
      const view = await screen(sync);
      assert.ok(view.pending === 0 && matches(view.operations, operations) &&
        matches(view.active.map(item => item.operation), active), "Unexpected synchronized view");
      committed(operations);
    }
  }

  const taps = await visit(owner, async (writer, offline) => {
    await offline(true);
    const taps = [await writer(at(time)), await writer(at(time))];
    const { active } = await writer(call("localBreaks", account));
    assert.ok(taps[0] !== taps[1] && active.length === 2 && active[0].intent === active[1].intent);
    await offline(false);
    await lost(writer, taps, taps);
    return taps;
  });
  await visit(owner, (writer, offline) => reconnect(writer, offline, taps, taps));
  const [undo, added] = await visit(phone, async (reader, offline) => {
    await reconnect(reader, offline, taps, taps);
    await offline(true);
    const undo = await reader(call("undoBreak", account, taps[0]));
    const added = await reader(tap);
    await offline(false);
    await lost(reader, [undo, added], [taps[1], added]);
    return [undo, added];
  });
  const operations = [...taps, undo, added], active = [taps[1], added];
  for (const device of [phone, owner])
    await visit(device, (screen, offline) => reconnect(screen, offline, operations, active));
  console.log("Alternating foreground uploads, two lost replies, identical taps and replay after targeted undo passed.");

  // Do not fetch the lost receipt or share its record again before import.
  const { acknowledged, missing, archived } = await visit(phone, async (reader, offline) => {
    const acknowledged = await reader(tap);
    await lost(reader, [acknowledged], [...active, acknowledged]);
    await offline(true);
    const missing = await reader(tap);
    const earlier = await reader(at(time - 86400000));
    assert.ok(matches(await reader(pending), [acknowledged, missing, earlier]));
    const archived = await reader(queue(account));
    rows.push(json(archived));
    await offline(false);
    return { acknowledged, missing, archived };
  });
  committed([...operations, acknowledged]);
  await visit(owner, writer => writer(call("revoke", account, revoked, passphrase)));
  const before = uploads().length;
  const retainedAfterRemoval = await visit(phone, async reader => {
    await reader(call("revocations", account));
    await assert.rejects(reader(sync));
    assert.ok(json(await reader(queue(account))) === json(archived));
    // Local work is still possible, but a known removal cannot authorize a new import.
    await reader(tap);
    const retained = await reader(queue(account));
    assert.equal(retained.length, archived.length + 1);
    return retained;
  });
  const current = await configure(replacement, phoneKey);
  assert.ok(current !== revoked);
  const confirm = call("importBreaks", account, phoneKey, true);
  await visit(fresh, async reader => {
    await assert.rejects(reader(at(time - 86400000)));
    const requests = attempts("/pairing").length;
    assert.equal(await reader(call("importBreaks", account, phoneKey, false)), 0);
    assert.equal(attempts("/pairing").length, requests);
    await assert.rejects(reader(call("importBreaks", foreign, phoneKey, true)));
    await assert.rejects(reader(call("importBreaks", account, replacement, true)));
    assert.ok(await reader(`(${changedReceipt})(${json(acknowledged)}, () => ${confirm})`));
    assert.ok(lookups().length > 0);
    assert.ok(await reader(`(${abortWrite})("add", () => ${confirm})`));
    assert.equal((await reader(pending)).length, 0);
    assert.equal((await reader(call("localBreaks", account))).active.length, 0);
    assert.equal(await reader(confirm), 1);
    const view = await reader(call("localBreaks", account));
    assert.ok(view.pending === 1 && matches(view.active.map(item => item.operation), [acknowledged, missing]));
    assert.ok(matches(await reader(pending), [missing]));
  });
  await visit(fresh, async reader => {
    assert.equal(await reader(confirm), 0);
    assert.ok(matches(await reader(pending), [missing]));
    assert.equal(uploads().length, before);
    await reader(sync);
    const { record } = JSON.parse(uploads().at(-1).sent);
    assert.ok(uploads().length === before + 1 && record[7] === current && record[9] === missing);
    assert.equal(await reader(confirm), 0);
    const records = await reader(`(${retained})("records")`);
    rows.push(json(records));
    assert.ok(matches(records.filter(([key]) => key[5] === current).map(([key]) => key.at(-1)),
      [acknowledged, missing]));
    assert.ok(json(await reader(queue(account))) === json(retainedAfterRemoval));
  });
  for (const device of [owner, fresh])
    await visit(device, (screen, offline) =>
      reconnect(screen, offline, [...operations, acknowledged, missing], [...active, acknowledged, missing]));
  assert.equal(uploads().length, before + 1);
  assert.ok(matches(new Set(lookups()), [acknowledged, missing]));
  console.log("Revoked queue, fresh limited enrollment, declined and repeated import of only the missing edit passed.");

  // Recover on a third profile. The six committed operations include an undo
  // by the revoked writer and one edit uploaded by its limited replacement.
  const restored = { ...owner, passphrase: secret() };
  const controller = `window.controller = setup.recovery(${json(account)}); void 0`;
  const resume = `controller.resume(...${json([restored.passphrase, recovery.document])})`;
  await recoveryScreen(async screen => {
    await connect(screen, owner, false);
    await screen(controller);
    const preview = await screen(`controller.review(${json(recovery.document)})`);
    assert.ok(preview.more && preview.revoked.includes(revoked));
    await screen(`controller.recover(...${json([recovery.document, restored.passphrase, true])})`);
  });
  await recoveryScreen(async screen => {
    await connect(screen, owner, false);
    await screen(controller);
    const first = await screen(`(${olderCheckpoint})(() => ${resume})`);
    assert.ok(!first.completed && first.restored === 2);
  });
  await recoveryScreen(async screen => {
    await connect(screen, owner, false);
    await screen(controller);
    // Verify the older page again before combining its edits with later pages.
    await assert.rejects(screen(`(${skipFirst})(() => ${resume})`));
    for (const completed of [false, false, true]) {
      const batch = await screen(completed ? `(${olderCheckpoint})(() => ${resume}, true)` : resume);
      assert.ok(batch.restored === 2 && batch.completed === completed && batch.missing === 0);
    }
    const retry = await screen(resume);
    assert.ok(retry.completed && retry.restored === 0);
    // The count-only client remembered the last operation but cannot
    // identify a deleted interior row. Never guess which receipt was lost.
    const copies = (await screen(`(${recoveryRows})()`)).filter(([scope]) =>
      scope.length === 7 && scope[2] === account);
    assert.equal(copies.length, 6);
    const replace = (key, value) => screen(`(${replaceCopy})(...${json([key, value])})`);
    await replace(copies[1][0], null);
    const gap = await screen(resume);
    assert.ok(!gap.completed && gap.missing === 1 && !gap.restored && gap.notice.includes("known good copy"));
    await replace(...copies[1]);
    await replace(copies.at(-1)[0], null);
    const repaired = await screen(resume);
    assert.ok(repaired.completed && repaired.restored === 1 && repaired.missing === 0);
    await screen("session.logout()");
  });

  function checkRecovered(view) {
    assert.ok(view.provisional && view.pending === 0 && view.active.every(entry => entry.recovered === true) &&
      matches(view.active.map(entry => entry.operation), [...active, acknowledged, missing]),
      "Expected four recovered breaks with the targeted undo still applied");
  }
  await recoveryScreen(async (screen, offline) => {
    await offline(true);
    await screen(call("unlock", account, restored.passphrase));
    const view = await screen(call("localBreaks", account));
    checkRecovered(view);
    for (const entry of view.active)
      assert.ok(await screen(call("restoredRevision", account, entry.operation)) === entry.intent);
    await assert.rejects(screen(call("localBreaks", foreign)));
    await assert.rejects(screen(call("restoredRevision", foreign, added)));
    await assert.rejects(screen(call("undoBreak", account, added)));
    await assert.rejects(screen(call("moveBreak", account, taps[1], "2000-01-01")));
    assert.equal((await screen(pending)).length, 0);
    await offline(false);
    await connect(screen, restored);
    for (let retry = 0; retry < 2; ++retry) {
      const synced = await screen(sync);
      checkRecovered(synced);
      assert.equal(synced.operations.length, 0);
    }
    await screen("session.logout()");

    // Load the recording screen from the fixture, then unlock and render offline.
    const main = readFileSync("client/index.html", "utf8").match(/<main>[\s\S]*<\/main>/)[0];
    await screen(`(async () => {
      setup.close();
      document.body.innerHTML = ${json(main)};
      const { start } = await import("/capture.js");
      start(session.origin, input => hashwasm.argon2id({ ...input, outputType: "binary" }),
        await import("/hpke.js"), ${json(calendar)});
    })()`);
    await offline(true);
    const ui = controls(screen);
    await ui.unlock({ accountId: account, passphrase: restored.passphrase });
    await ui.check(4, 0);
    assert.ok(matches(await ui.entries(), [...active, acknowledged, missing]));
    assert.ok(await screen(`!document.querySelector("#entries button") &&
      [...document.querySelectorAll("#entries li")].every(row => row.textContent.includes("Recovered (read-only)")) &&
      document.querySelector("#delivery").textContent.includes("Provisional")`));
    await ui.click("lock");
    await ui.locked();
  });
  assert.equal(uploads().length, before + 1);
  committed([...operations, acknowledged, missing]);
  scan();
  sql(`DELETE FROM mood.local_accounts WHERE account_id = '${account}'`);
  console.log("Recovered owner and paired breaks, targeted undo, offline read-only access and sync without uploads passed.");
}
