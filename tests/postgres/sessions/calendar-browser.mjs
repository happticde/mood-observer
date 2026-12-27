import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureBreak } from "../../../client/offline.ts";
import { envelope } from "../../devices/revision-client.mjs";
import * as hpke from "../../interop/web/hpke.mjs";
import { initialHistory, supplementalCase } from "./supplemental.mjs";

const json = JSON.stringify;
const pair = (action, ...args) => `pair.${action}(...${json(args)})`;
const day = instant => new Date(instant).toISOString().slice(0, 10);
const hour = 3600000;

// Keep clock changes local to a single tap. Proof and session clocks stay live.
async function tapAt(account, calendar, instant) {
  const Clock = Date;
  window.Date = class extends Clock {
    constructor(...args) { super(...(args.length ? args : [instant])); }
  };
  try {
    return await setup.recordBreak(account, calendar);
  } finally {
    window.Date = Clock;
  }
}

// Deliver every signed row, with duplicates and the last batch first.
export function reorder() {
  const relay = session.relay;
  window.reordered = false;
  session.relay = async (...args) => {
    const page = await relay(...args);
    if (args[1][2] !== "inbox" || page.length < 2) return page;
    window.reordered = true;
    return [...page.toReversed(), page.at(-1)];
  };
}

async function calendarDevices({ browser, recoveryScreen, local, enroll, connect }, username) {
  function secret() {
    const value = randomBytes(24).toString("hex");
    local.push(value);
    return value;
  }
  const calendar = { zone: "Europe/Berlin", calendar: secret() };
  const config = { ...calendar, indicators: [], scoring: [], recommendations: [], settings: [] };
  const owner = await browser(async writer => {
    const account = await enroll(writer, username);
    await writer("session.logout()");
    return account;
  });
  const { account, passphrase, recovery } = owner;
  const phone = { ...owner, passphrase: secret() }, helper = { ...owner, passphrase: secret() };
  const call = (action, ...args) => `setup.${action}(...${json([account, ...args])})`;
  const tap = instant => `(${tapAt})(...${json([account, calendar, instant])})`;

  async function configure(writer, reader, device) {
    await connect(reader, owner, false);
    await reader(`setup.join(...${json([recovery.enrollment, device.passphrase])})`);
    await reader(call("unlock", device.passphrase));
    await reader(`window.pair = setup.pairing(${json(account)}); void 0`);
    const request = await reader(pair("submit"));
    const { offer, fingerprint } = await writer(pair("offer", request, config));
    const displayed = await reader(pair("compare", offer));
    await writer(pair("confirm", await reader(pair("answer", fingerprint)), displayed));
    await writer(pair("approve", passphrase));
    await writer(pair("configure"));
    const { firstDay } = await writer(pair("refresh"));
    return { id: request[8], signer: request[11], firstDay };
  }

  function fullReader(writer) {
    return recoveryScreen(async reader => {
      const peer = await configure(writer, reader, helper);
      await reader(pair("refresh"));
      await reader(pair("requestFull", helper.passphrase));
      await writer(pair("upgrade", peer.id, passphrase));
      assert.equal((await reader(pair("refresh"))).access, "full");
      await reader("session.logout()");
      return peer;
    });
  }
  return { owner, phone, helper, calendar, secret, call, tap, configure, fullReader };
}

async function pairedVisits(fixture, username, delayed = false) {
  const { browser, applicant, recoveryScreen, sql, attempts, connect } = fixture;
  const { owner, phone, helper, call, tap, configure, fullReader } =
    await calendarDevices(fixture, username);
  const { account } = owner, sync = call("syncBreaks");
  const before = attempts("/revisions").length;
  async function visit(device, run) {
    const launch = device === owner ? browser : device === phone ? applicant : recoveryScreen;
    assert.equal(sql(`SELECT count(*) FROM mood.sessions WHERE account_id = '${account}'`), "0");
    return launch(async (screen, offline) => {
      await connect(screen, device);
      const result = await run(screen, offline);
      await screen("session.logout()");
      return result;
    });
  }

  const { firstDay, id, peerId } = await visit(owner, async writer => {
    const peer = await fullReader(writer);
    const approve = () => applicant(async reader => {
      const grant = await configure(writer, reader, phone);
      assert.equal((await reader(pair("refresh"))).access, "limited");
      await reader("session.logout()");
      return grant;
    });
    const grant = await initialHistory(peer.id, approve, target => writer(call("sendHistory", target)), delayed);
    return { ...grant, peerId: peer.id };
  });
  const noon = Date.parse(firstDay) + 12 * hour;
  const operations = [], active = new Map();
  function check(result) {
    assert.ok(!result.pending && !result.provisional && result.gaps === 0);
    assert.ok(json(result.operations.toSorted()) === json(operations.toSorted()), "Expected each operation once");
    const remaining = new Map(active);
    for (const entry of result.active) assert.ok(remaining.get(entry.operation) === entry.day && remaining.delete(entry.operation));
    assert.equal(remaining.size, 0);
  }
  async function save(writer, instant) {
    const operation = await writer(tap(instant));
    operations.push(operation);
    active.set(operation, day(instant));
    return operation;
  }
  function checkRows() {
    const rows = sql(`SELECT encode(operation_id,'hex') FROM mood.revisions WHERE account_id = '${account}'`);
    assert.ok(json(rows.split("\n").sort()) === json(operations.toSorted()), "Unexpected committed operations");
  }
  async function readTwice(device) {
    for (let i = 0; i < 2; ++i) await visit(device, async reader => check(await reader(sync)));
  }
  await visit(helper, async reader => check(await reader(sync)));
  return { owner, phone, helper, call, sync, visit, save, check, checkRows, readTwice, noon, id, peerId,
    before, operations, active };
}

async function checkPeerDelivery(fixture, delayed) {
  const { attempts, lose } = fixture;
  const { owner, phone, helper, call, sync, visit, save, check, checkRows, readTwice, noon, id, peerId, before } =
    await pairedVisits(fixture, delayed ? "DelayedApproval" : "BlockedReturn", delayed);
  const copies = () => attempts("/relay").filter(item => {
    const fields = JSON.parse(item.sent).fields;
    return fields[2] === "relay" && fields[4] === owner.account && fields[7] === id && fields[9] === peerId;
  });
  await visit(phone, async (writer, offline) => {
    check(await writer(sync));
    if (!delayed) await writer(call("changeDeviceAccess", "block", peerId));
    await offline(true);
    await save(writer, noon);
    await save(writer, noon + 24 * hour);
    await offline(false);
    check(await writer(sync));
    check(await writer(sync));
  });
  checkRows();
  if (delayed) {
    assert.equal(copies().length, 1);
    for (let i = 0; i < 2; ++i) await visit(helper, async reader => {
      const result = await reader(sync);
      assert.equal(result.active.length, 0);
      assert.equal(result.gaps, 2);
      assert.equal(result.provisional, true);
      assert.equal(result.pending, 0);
    });
    // Only the approving device can now supply the missing day and original edits.
    await visit(owner, async writer => check(await writer(sync)));
  } else {
    // The first device stays closed. The limited writer approves the return.
    assert.equal(copies().length, 0);
    await visit(phone, async writer => {
      await writer(call("changeDeviceAccess", "unblock", peerId, phone.passphrase));
      lose("relay");
      await assert.rejects(writer(sync));
      assert.equal(copies().length, 1);
      assert.equal(copies()[0].status, 200);
      assert.equal((await writer(call("pendingRevisions"))).length, 0);
    });
    await visit(phone, async writer => check(await writer(sync)));
    assert.equal(copies().length, 2);
  }
  await readTwice(helper);
  checkRows();
  assert.ok(copies().every(item => item.status === 200));
  assert.equal(attempts("/revisions").length - before, 2);
}

export async function checkSupplemental(fixture) {
  await supplementalCase(fixture, scenario => checkPeerDelivery(scenario, true));
  console.log("Two provisional gaps survived two visits and both original edits arrived after approval evidence.");
  await fixture.restart();
  await supplementalCase(fixture, scenario => checkPeerDelivery(scenario, false));
  console.log("Blocked delivery sent no copies and recovered after approval, a lost reply and restart with the first device closed.");
}

async function checkOfflineFirstDevice(fixture) {
  const { owner, phone, helper, sync, visit, save, check, checkRows, readTwice, noon, before } =
    await pairedVisits(fixture, "OfflineFirstDevice");
  async function record(device, instant) {
    await visit(device, async (writer, offline) => {
      check(await writer(sync));
      await offline(true);
      await save(writer, instant);
      await save(writer, instant + 1);
      await offline(false);
      check(await writer(sync));
      check(await writer(sync));
    });
    checkRows();
  }
  await record(phone, noon);
  await readTwice(helper);
  await record(helper, noon + 2);
  await readTwice(phone);
  await readTwice(helper);
  // Forward the same four operations through the original enrollment.
  await visit(owner, async writer => check(await writer(sync)));
  await readTwice(helper);
  await readTwice(phone);
  checkRows();
  assert.equal(fixture.attempts("/revisions").length - before, 4);
  fixture.scan();
  fixture.sql(`DELETE FROM mood.local_accounts WHERE account_id = '${owner.account}'`);
  console.log("Both paired writers converged twice with the first device offline and after its return.");
}

async function checkArchives({ attempts, foreign, queue, lose, local }, { owner, call, visit, id, noon, operations }) {
  const { account, recovery: { document } } = owner;
  const [kept, undone] = operations, yesterday = new Date(noon - 24 * hour);
  const zone = "America/New_York";
  await visit(owner, async (writer, offline) => {
    const { configuration, firstDay, target } = await writer(pair("refresh"));
    assert.ok(target === id && firstDay === day(noon));
    const unrelated = await writer(queue(foreign));
    assert.equal(unrelated.length, 1);
    // Reuse the other account's pending operation ID for a late, service-only edit.
    const hidden = unrelated[0][0].at(-1), intent = json(captureBreak(yesterday, configuration));
    local.push(intent, yesterday.toISOString());
    await writer(call("stageRevision", intent, hidden));
    await writer(call("commitRevision", hidden));
    await writer(call("commitRevision", await writer(call("undoBreak", undone))));
    await writer(call("changeZone", zone));
    const draft = await writer(call("recordBreak", configuration));
    const queued = await writer(queue(account));
    const full = call("exportArchive", document, configuration);
    const restricted = call("exportArchive", document, configuration, id);
    const writes = () => ["/revisions", "/recovery-commit", "/enrollment"].map(path => attempts(path).length);
    const before = writes(), reads = attempts("/recovery-read").length;
    lose("/recovery-read");
    await assert.rejects(writer(full));
    assert.equal(attempts("/recovery-read").length, reads + 1);
    const backup = await writer(full), limited = await writer(restricted);
    await writer(call("changeDeviceAccess", "block", id));
    await assert.rejects(writer(restricted));
    await writer("setup.lock()");
    await writer(`Promise.all([import("/archive.js"), import("/hpke.js")]).then(([archive, hpke]) => {
      window.restore = (file, key) => archive.openArchive(hpke, file, key);
    })`);
    await offline(true);
    const all = await writer(`restore(...${json([backup.file, document])})`);
    const view = await writer(`restore(...${json([limited.file, limited.ticket])})`);
    assert.ok(all.drafts.length === 1 && all.drafts[0].operation === draft && !view.drafts.length);
    assert.ok(all.provisional && view.provisional && view.firstDay === firstDay && view.configuration.zone === zone);
    assert.ok(all.active.length === 2 && all.active.some(e => e.operation === hidden && e.day === day(yesterday)));
    assert.ok(view.active.length === 1 && !json(view).includes(hidden) && !json(view).includes(draft));
    for (const result of [all, view]) assert.ok(result.active.some(e => e.operation === kept && e.day === firstDay));
    assert.ok(json(await writer(queue(foreign))) === json(unrelated));
    assert.ok(json(await writer(queue(account))) === json(queued));
    assert.deepEqual(writes(), before);
    await offline(false);
  });
}

async function checkRecipientOrder(fixture) {
  const { attempts, lose, vault, rows, inspect, local } = fixture;
  const paired = await pairedVisits(fixture, "RecipientOrder");
  const { owner, phone, helper, call, sync, visit, save, check, checkRows, readTwice, noon, id, peerId, before } = paired;
  const { account, root, passphrase } = owner;
  await visit(phone, async reader => check(await reader(sync)));
  const sends = () => attempts("/relay").map(item => JSON.parse(item.sent).fields)
    .filter(fields => fields[2] === "relay" && fields[4] === account);
  const grants = new Map(sends().filter(fields => fields[7] === root[7]).map(fields => [fields[9], fields[10]]));
  async function progress(writer, target) {
    const row = await writer(vault(account));
    rows.push(json(row));
    const saved = JSON.parse(inspect(row, passphrase, root, "active", value => local.push(value)));
    const grant = grants.get(target);
    assert.ok(grant && saved.sent[grant]);
    return json([saved.sent[grant], saved.sending?.[grant], saved.requests?.[grant], saved.received?.[grant]]);
  }

  // The service orders grants by device ID. Exercise both positions regardless of which peer is full.
  const recipients = [id, peerId].sort();
  for (const index of [1, 0]) {
    const blocked = recipients[index], active = recipients[1 - index];
    const start = sends().length;
    const saved = await visit(owner, async (writer, offline) => {
      await writer(call("changeDeviceAccess", "block", blocked));
      const previous = await progress(writer, blocked);
      await offline(true);
      await save(writer, noon + index);
      await offline(false);
      check(await writer(sync));
      check(await writer(sync));
      assert.ok(await progress(writer, blocked) === previous);
      return previous;
    });
    checkRows();
    await readTwice(active === id ? phone : helper);
    const delivered = sends().slice(start);
    assert.ok(!delivered.some(fields => fields[9] === blocked));
    assert.equal(delivered.filter(fields => fields[7] === root[7] && fields[9] === active).length, 2);

    // Lose the first summary reply on return. A new visit must retry without another upload.
    await visit(owner, async writer => {
      assert.ok(await progress(writer, blocked) === saved);
      await writer(call("changeDeviceAccess", "unblock", blocked, passphrase));
      // A list for a different root cannot select recipients for this history.
      await writer(`const devices = session.devices;
        session.devices = async account => {
          session.devices = devices;
          const list = await devices(account);
          list.scope[4] = "0".repeat(64);
          return list;
        }; void 0`);
      await assert.rejects(writer(sync));
      assert.equal(sends().length, start + delivered.length);
      lose("relay");
      await assert.rejects(writer(sync));
      assert.equal(sends().length, start + delivered.length + 1);
      assert.equal(attempts("/relay").at(-1).status, 200);
    });
    await visit(owner, async writer => {
      assert.ok(await progress(writer, blocked) === saved);
      check(await writer(sync));
      assert.ok(await progress(writer, blocked) !== saved);
    });
    const retried = sends().slice(start + delivered.length);
    assert.ok(retried.length === 3 && retried.every(fields => fields[7] === root[7] && fields[9] === blocked));
    await readTwice(helper);
    await readTwice(phone);
    checkRows();
  }
  assert.equal(attempts("/revisions").length - before, 2);
  await checkArchives(fixture, paired);
  fixture.scan();
  fixture.sql(`DELETE FROM mood.local_accounts WHERE account_id = '${account}'`);
  console.log("Both recipient orders, unchanged blocked checkpoints and approved return after lost replies passed.");
}

async function checkEarlierUploads(fixture, forward) {
  const { attempts, lose, scan, sql } = fixture;
  const { owner, phone, helper, call, sync, visit, save, check, checkRows, noon, id, before, operations, active } =
    await pairedVisits(fixture, forward ? "Forwarded" : "Unforwarded");
  const { root, account } = owner;
  // Stop after upload so only the first device can forward before removal.
  const upload = call("syncBreaks", false);
  const parent = await visit(phone, async (writer, offline) => {
    check(await writer(sync));
    await offline(true);
    const parent = await save(writer, noon);
    await save(writer, noon + 24 * hour);
    await offline(false);
    check(await writer(upload));
    check(await writer(upload));
    return parent;
  });
  if (forward) await visit(owner, async writer => check(await writer(sync)));
  await visit(helper, async reader => {
    const initial = await reader(sync);
    if (forward) check(initial);
    else assert.equal(initial.operations.length, 0);
    await reader(call("revoke", root[7], helper.passphrase));
  });

  // Retry the committed relay send after a restart. Read both envelopes in reverse order.
  await visit(phone, async writer => {
    await save(writer, noon + 48 * hour);
    lose("relay");
    await assert.rejects(writer(sync));
    assert.equal((await writer(call("pendingRevisions"))).length, 0);
  });
  async function alternate(replay) {
    for (let visitNumber = 0; visitNumber < 2; ++visitNumber) {
      await visit(phone, async writer => check(await writer(sync)));
      await visit(helper, async reader => {
        if (replay && !visitNumber) await reader(`(${reorder})()`);
        check(await reader(sync));
        if (replay && !visitNumber) assert.ok(await reader("reordered"));
      });
      checkRows();
    }
  }
  await alternate(true);
  await visit(phone, async writer => {
    operations.push(await writer(call("undoBreak", parent)));
    active.delete(parent);
    check(await writer(sync));
  });
  await alternate(false);
  const uploads = attempts("/revisions").slice(before);
  assert.ok(uploads.length === 4 && uploads.every((item, index) => {
    const { record, recipient } = JSON.parse(item.sent);
    return item.status === 200 && record[7] === id && !!recipient === (index < 2);
  }));
  scan();
  sql(`DELETE FROM mood.local_accounts WHERE account_id = '${account}'`);
  console.log(`Earlier uploads and targeted undo passed ${forward ? "with" : "without"} prior forwarding.`);
}

export async function checkBrowserCalendar(fixture, group = "all") {
  const { browser, applicant, recoveryScreen, sql, attempts, rows, local, lose, connect, vault, inspect,
    scan, abortWrite, restart } = fixture;
  if (group !== "history") {
    await checkRecipientOrder(fixture);
    await restart();
    await checkOfflineFirstDevice(fixture);
    if (group === "peers") return;
    await restart();
  }
  for (const forward of [true, false]) {
    await checkEarlierUploads(fixture, forward);
    await restart();
  }
  const { owner, phone, helper, calendar, secret, call, tap, configure, fullReader } =
    await calendarDevices(fixture, "CalendarDelivery");
  const { account, root, passphrase } = owner, zone = "America/New_York";
  const upload = call("syncBreaks", false), sync = call("syncBreaks"), view = call("localBreaks");
  const receive = call("receiveHistory"), committed = () => attempts("/revisions");
  const visible = [];

  // Drop the reply after the chosen envelope has reached the relay.
  async function interrupt(writer, target, envelopes) {
    await writer(`window.send = session.relay; window.sent = 0;
      session.relay = async (...args) => {
        const reply = await send(...args);
        if (++sent === ${envelopes}) throw Error("Interrupted");
        return reply;
      }; void 0`);
    await assert.rejects(writer(call("sendHistory", target)));
    assert.equal(await writer("session.relay = send; sent"), envelopes);
  }

  async function snapshot(reader, device) {
    const row = await reader(vault(account));
    rows.push(json(row));
    return JSON.parse(inspect(row, device.passphrase, root, "applicant", value => local.push(value)));
  }

  async function changedHistory(writer, peer, hidden, instant) {
    // The full reader can see all 65 breaks, including the previous day.
    await interrupt(writer, peer.id, 2);
    async function partial(reader) {
      const { delivery } = await snapshot(reader, helper);
      const { provisional, gaps, active } = await reader(view);
      assert.ok(provisional && gaps === 48 && delivery.missing.length === 48 && active.length === 16);
      assert.equal(delivery.after, "2");
      assert.deepEqual(Object.values(delivery.parts), [[0]]);
      return json([delivery, active.map(entry => entry.operation)]);
    }
    const before = await recoveryScreen(async reader => {
      await connect(reader, helper);
      await reader(receive);
      const saved = await partial(reader);
      await reader("session.logout()");
      return saved;
    });
    // Reopen the supplier's encrypted checkpoint before changing its log.
    await writer("session.logout()");
    await connect(writer, owner);
    visible.push(await writer(tap(instant)));
    assert.equal((await writer(upload)).pending, 0);
    // Two summary pages and five batches. Lose the last reply so that
    // retry sends fresh envelopes for both pages of the changed history.
    await interrupt(writer, peer.id, 7);
    await recoveryScreen(async reader => {
      await connect(reader, helper);
      assert.ok(await partial(reader) === before);
      await reader(`(${reorder})()`);
      for (let attempt = 0; attempt < 2; ++attempt) {
        if (attempt) await writer(call("sendHistory", peer.id));
        await reader(receive);
        const { delivery } = await snapshot(reader, helper);
        assert.equal(Number(delivery.after), 2 + 7 * (attempt + 1));
        const { active, gaps, provisional } = await reader(view);
        const expected = new Set([hidden, ...visible]);
        assert.ok(await reader("reordered") && active.length === 66 && expected.size === 66 &&
          active.every(item => expected.delete(item.operation)));
        assert.ok(gaps === 0 && !provisional && Object.values(delivery.parts).every(parts => !parts.length));
      }
      const sent = attempts("/relay").length;
      await writer(call("sendHistory", peer.id));
      assert.equal(attempts("/relay").length, sent);
      await reader("session.logout()");
    });
    console.log("Interrupted delivery of 65 breaks converged to 66 after restart, reversed pages and retry.");
  }

  // Measure JSON body bytes at the loopback proxy. No login, setup,
  // browser launch, history fetch or HTTP framing is in this interval.
  async function firstSave(reader, offline, firstDay, instant) {
    await assert.rejects(reader(tap(instant)));
    const paths = ["/pairing", "/revocations", "/revision-challenge", "/devices", "/session", "/relay",
      "/sync", "/revisions"];
    const before = paths.map(path => attempts(path).length);
    const start = performance.now();
    const active = await reader(pair("refresh"));
    await offline(true);
    const saved = await reader(tap(instant));
    const elapsed = Math.round(performance.now() - start);
    const traffic = paths.flatMap((path, i) => attempts(path).slice(before[i]));
    const bytes = traffic.reduce((n, r) => n + Buffer.byteLength(r.sent) + Buffer.byteLength(r.received), 0);
    assert.ok(bytes > 0 && active.firstDay === firstDay && active.access === "limited" &&
      !traffic.some(r => ["/relay", "/sync", "/revisions"].includes(r.url)));
    const initial = await reader(view);
    assert.ok(initial.provisional && initial.active.length === 1 && initial.active[0].operation === saved &&
      initial.active[0].day === firstDay && initial.active[0].zone === calendar.zone);
    await offline(false);
    console.log(`Configuration refresh through first offline save with 129 committed breaks: ${elapsed} ms, ${bytes} payload bytes.`);
    return saved;
  }

  const { peer, target, firstDay, earlier, hidden, saved, tip } = await browser(async writer => {
    await connect(writer, owner);
    // Removing a fourth device rotates membership while both suppliers stay eligible.
    const directory = mkdtempSync(join(tmpdir(), "mood-calendar-"));
    let disposable;
    try {
      disposable = await browser(async reader => {
        const paired = await configure(writer, reader, { passphrase: secret() });
        await reader(pair("refresh"));
        await reader("session.logout()");
        return paired.id;
      }, directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    const peer = await fullReader(writer);
    const partial = await applicant(async (reader, offline) => {
      const { id: target, firstDay } = await configure(writer, reader, phone);
      const midnight = Date.parse(firstDay), earlier = day(midnight - 24 * hour);
      const hidden = await writer(tap(midnight - 12 * hour));
      const noon = midnight + 12 * hour;
      for (let i = 0; i < 128; ++i) {
        if (i === 64) await changedHistory(writer, peer, hidden, noon + i);
        else visible.push(await writer(tap(noon + i)));
        if (i % 16 === 15) assert.equal((await writer(upload)).pending, 0);
      }
      assert.equal(sql(`SELECT count(*) FROM mood.revisions WHERE account_id = '${account}'`), "129");
      // 01:00 UTC belongs to the first authorized day in Berlin and to yesterday in New York.
      await writer(call("changeZone", zone));
      const saved = await firstSave(reader, offline, firstDay, midnight + hour);
      await writer(call("sendHistory", peer.id));
      // Interrupt after a committed summary and 16 edits.
      await interrupt(writer, target, 2);
      await reader(`(${reorder})()`);
      assert.ok(await reader(`(${abortWrite})("put", () => ${receive})`));
      assert.equal((await reader(view)).active.length, 1);
      await reader(receive);
      const partial = await reader(view);
      // 48 missing IDs are known. Another 64 are on an unseen summary page.
      assert.ok(await reader("reordered") && partial.provisional && partial.gaps === 48 &&
        partial.active.length === 17 && partial.active.some(item =>
          item.operation === saved && item.day === firstDay && item.restricted && !item.correction));
      await reader("session.logout()");
      return { target, firstDay, earlier, hidden, saved };
    });
    await recoveryScreen(async reader => {
      await connect(reader, helper);
      await reader(receive);
      const history = await reader(view);
      assert.ok(history.active.length === 129 && history.active.some(item => item.operation === partial.hidden));
      await reader("session.logout()");
    });
    const { tip } = await writer(call("revoke", disposable, passphrase));
    return { ...partial, tip, peer };
  });

  const next = await applicant(async (reader, offline) => {
    await connect(reader, phone);
    const partial = await reader(view);
    assert.ok(partial.provisional && partial.gaps === 48 && partial.pending === 1);
    lose("/revisions");
    await assert.rejects(reader(sync));
    const lost = committed().at(-1);
    const { record } = JSON.parse(lost.sent);
    assert.ok(lost.status === 200 && record[9] === saved && record[8] === tip);
    const retried = await reader(sync);
    assert.ok(retried.pending === 0 && retried.provisional && json(JSON.parse(committed().at(-1).sent).record) === json(record));
    const original = retried.active.find(item => item.operation === saved);
    assert.ok(original?.day === firstDay && original.zone === calendar.zone);
    await offline(true);
    await assert.rejects(reader(tap(Date.parse(firstDay) + hour)));
    await assert.rejects(reader(call("moveBreak", saved, earlier)));
    const next = await reader(tap(Date.parse(firstDay) + 12 * hour));
    const changed = (await reader(view)).active.find(item => item.operation === next);
    assert.ok(changed?.day === firstDay && changed.zone === zone && changed.calendar !== original.calendar);
    await offline(false);
    await reader(sync);
    await reader(call("requestHistory", peer.id));
    await reader("session.logout()");
    return next;
  });
  await recoveryScreen(async reader => {
    await connect(reader, helper);
    await reader(`(${reorder})()`);
    await reader(receive);
    const updated = await reader(view);
    assert.ok(await reader("reordered") && [saved, next].every(id => updated.active.some(item =>
      item.operation === id && item.day === firstDay)));
    await reader("session.logout()");
  });
  // The earlier request must still match after the two new edits enter the log.
  await recoveryScreen(async reader => {
    await connect(reader, helper);
    await interrupt(reader, target, 1);
    await reader("session.logout()");
  });
  await recoveryScreen(async reader => {
    await connect(reader, helper);
    await reader(call("sendHistory", target));
    await reader("session.logout()");
  });

  const noon = Date.parse(firstDay) + 12 * hour, pending = call("pendingRevisions");
  const { stale, unsent } = await applicant(async reader => {
    await connect(reader, phone);
    await reader(`(${reorder})()`);
    await reader(receive);
    await reader(receive);
    const complete = await reader(view);
    const expected = new Set([...visible, saved, next]);
    assert.ok(await reader("reordered") && !complete.provisional && complete.gaps === 0 &&
      complete.active.length === expected.size && complete.active.every(item => expected.delete(item.operation)));
    console.log("The assigned day survived rotation and a dropped reply. Another peer filled all 112 gaps after restart.");
    const queued = await browser(async writer => {
      await connect(writer, owner);
      async function move(targetId, to) {
        const operation = await writer(call("moveBreak", targetId, to));
        await writer(upload);
        await writer(call("sendHistory", target));
        return operation;
      }
      const arrival = await move(hidden, firstDay);
      await reader(receive);
      const entry = (await reader(view)).active.find(item => item.operation === arrival);
      assert.ok(entry?.day === firstDay && entry.kind === "arrival" && !entry.intent.includes(earlier) &&
        !entry.intent.includes(hidden));
      const stale = await reader(call("undoBreak", arrival));
      await move(arrival, earlier);
      const before = committed().length;
      const result = await reader(sync);
      assert.ok(result.conflicts.includes(stale) && committed().length === before &&
        !result.active.some(item => item.operation === arrival || item.day === earlier));
      const unsent = await writer(tap(noon));
      await writer("session.logout()");
      return { stale, unsent };
    });
    await reader("session.logout()");
    return queued;
  });

  // The first browser stays closed throughout the change and all peer visits.
  const { control, operation, rotated } = await recoveryScreen(async writer => {
    await connect(writer, helper);
    const before = committed().length;
    const control = await writer(tap(noon + 1));
    assert.equal((await writer(upload)).pending, 0);
    const sent = JSON.parse(committed().at(-1).sent);
    assert.ok(committed().length === before + 1 && committed().at(-1).status === 200 &&
      sent.record[7] === peer.id && sent.record[9] === control && sent.recipient[10] === root[11]);
    const { entries, tip: rotated } = await writer(call("revoke", root[7], helper.passphrase));
    const remaining = entries.filter(entry => entry.status !== "revoked");
    assert.ok(rotated !== tip && entries.some(entry => entry.id === root[7] && entry.status === "revoked") &&
      remaining.length === 2 && remaining.some(entry => entry.id === peer.id && entry.full && entry.status === "confirmed") &&
      remaining.some(entry => entry.id === target && !entry.full));
    const operation = await writer(tap(noon + 2));
    assert.ok(json(await writer(pending)) === json([operation]));
    await writer("session.logout()");
    return { control, operation, rotated };
  });
  async function checkRetry(before, author, id) {
    const uploads = committed().slice(before);
    assert.ok(uploads.length === 2 && uploads.every(row => row.status === 200));
    const [lost, repeated] = uploads.map(row => JSON.parse(row.sent));
    assert.ok(lost.record[7] === author && lost.record[8] === rotated && lost.record[9] === id &&
      !lost.recipient && !repeated.recipient &&
      ["record", "device", "recovery"].every(field => json(lost[field]) === json(repeated[field])));
    for (const copy of [lost.device, lost.recovery]) await assert.rejects(owner.unwrap(copy), { name: "OperationError" });
    assert.equal(sql(`SELECT count(*) FROM mood.revisions WHERE account_id = '${account}'
      AND encode(operation_id, 'hex') = '${id}' AND recipient IS NULL`), "1");
  }
  const before = committed().length;
  await recoveryScreen(async writer => {
    await connect(writer, helper);
    assert.ok(json(await writer(pending)) === json([operation]));
    lose("/revisions");
    await assert.rejects(writer(upload));
    const first = committed().length - before;
    assert.ok(json(await writer(pending)) === json([operation]));
    await writer("setup.lock()");
    await writer(call("unlock", helper.passphrase));
    const retry = await writer(sync).catch(async error => {
      const retained = json(await writer(pending)) === json([operation]);
      throw Error(`Peer revision requests: ${first} then ${committed().length - before - first}. Edit retained: ${retained}.`,
        { cause: error });
    });
    assert.ok(first === 1 && retry.pending === 0);
    await checkRetry(before, peer.id, operation);
    // A temporary block must defer delivery without acknowledging the page.
    await writer(call("changeDeviceAccess", "block", peer.id, helper.passphrase));
    await writer("session.logout()");
  });
  const limited = await applicant(async (reader, offline) => {
    await connect(reader, phone);
    const result = await reader(sync);
    assert.ok(result.conflicts.includes(stale) && json(await reader(pending)) === json([stale]));
    assert.ok([control, operation].every(id => result.active.filter(item =>
      item.operation === id && item.day === firstDay).length === 1) &&
      !result.active.some(item => item.day === earlier || item.operation === hidden));
    // The limited author must be able to send its own tap in the other direction.
    // Leave the conflicting undo in its queue throughout the retry.
    await offline(true);
    const id = await reader(tap(noon + 3));
    await offline(false);
    lose("/revisions");
    await assert.rejects(reader(sync));
    assert.ok(committed().length === before + 3 && committed().at(-1).status === 200 &&
      JSON.parse(committed().at(-1).sent).record[9] === id);
    await reader("session.logout()");
    return id;
  });
  function checkTap(result) {
    for (const id of [saved, next, limited]) {
      const assignedZone = id === saved ? calendar.zone : zone;
      assert.ok(result.operations.filter(operation => operation === id).length === 1 &&
        result.active.filter(item => item.operation === id && item.day === firstDay && item.zone === assignedZone).length === 1,
        "Expected each limited-author break once on its assigned day");
    }
  }
  const authorMessages = () => attempts("/relay").filter(item => {
    const fields = JSON.parse(item.sent).fields;
    return fields[2] === "relay" && fields[4] === account && fields[7] === target && fields[9] === peer.id &&
      fields[8] === rotated;
  });
  await applicant(async writer => {
    await connect(writer, phone);
    assert.ok(json(await writer(pending)) === json([limited, stale].sort()));
    await assert.rejects(writer(call("sendHistory", peer.id)));
    checkTap(await writer(sync));
    assert.equal(authorMessages().length, 0);
    await checkRetry(before + 2, target, limited);
    assert.ok(json(await writer(pending)) === json([stale]));
    await writer(call("changeDeviceAccess", "unblock", peer.id, phone.passphrase));
    // A lost relay reply must not require another revision to resume.
    lose("relay");
    await assert.rejects(writer(sync));
    assert.ok(authorMessages().length === 1 && json(await writer(pending)) === json([stale]));
    await writer("session.logout()");
  });
  await applicant(async writer => {
    await connect(writer, phone);
    const result = await writer(sync);
    checkTap(result);
    assert.equal(authorMessages().length, 2);
    assert.ok(result.conflicts.includes(stale) && json(await writer(pending)) === json([stale]));
    await writer("session.logout()");
  });
  for (let visit = 0; visit < 2; ++visit) {
    await recoveryScreen(async reader => {
      await connect(reader, helper);
      if (!visit) await reader(`(${reorder})()`);
      const result = await reader(sync);
      checkTap(result);
      if (!visit) assert.ok(await reader("reordered"));
      assert.ok(!result.pending && !result.provisional && result.gaps === 0 && !result.operations.includes(stale) &&
        [control, operation].every(id => result.active.some(item => item.operation === id)));
      await reader("session.logout()");
    });
  }
  await applicant(async reader => {
    await connect(reader, phone);
    const result = await reader(sync);
    checkTap(result);
    assert.ok(result.conflicts.includes(stale) && json(await reader(pending)) === json([stale]) &&
      !result.active.some(item => item.day === earlier || item.operation === hidden));
    // Include replies from both full-reader visits in the scope check.
    const { identity, pairing } = await snapshot(reader, phone);
    const messages = attempts("/relay").map(item => JSON.parse(item.sent).fields)
      .filter(fields => fields[2] === "relay" && fields[4] === account && fields[9] === target);
    assert.ok(messages.some(fields => fields[7] === peer.id) && messages.some(fields => fields[7] === root[7]));
    let forwarded = 0;
    for (const fields of messages) {
      const signer = fields[7] === peer.id ? peer.signer : root[9];
      const payload = await envelope.openEnvelope(hpke, identity, pairing.approval, signer, fields);
      if (fields[7] === peer.id && fields[8] === tip && payload.kind === "batch") forwarded += payload.edits.length;
      const clear = json(payload);
      assert.ok(!clear.includes(earlier) && !clear.includes(hidden), "Excluded history in limited delivery");
    }
    assert.equal(forwarded, 112);
    await reader("session.logout()");
  });
  await browser(async writer => {
    await connect(writer, owner);
    await assert.rejects(writer(sync));
    assert.ok(json(await writer(pending)) === json([unsent]));
    await writer("session.logout()");
  });
  assert.equal(committed().length, before + 4);
  assert.equal(authorMessages().length, 2);
  assert.ok(authorMessages().every(item => item.status === 200));
  assert.ok(!attempts("/relay").some(item => {
    const fields = JSON.parse(item.sent).fields;
    return fields[2] === "relay" && fields[4] === account && fields[9] === root[7];
  }));
  console.log("Full and limited peers each retried once after first-device removal. Both delivery directions passed.");
  scan();
  sql(`DELETE FROM mood.local_accounts WHERE account_id = '${account}'`);
  console.log("Moves in both directions, a stale undo and removal without disclosing the hidden day passed.");
}
