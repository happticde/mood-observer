import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createIdentity } from "../../client/identity.ts";
import { captureBreak, moveBreak, undoBreak, visibleEdits, mergeEdits } from "../../client/offline.ts";
import { delivery, exchange, prepareRevision, transfer, verifyAttempt, writer } from "./revision-client.mjs";
import * as hpke from "../interop/web/hpke.mjs";

const { reconcile } = transfer;
const at = new Date("2026-03-31T22:30:00Z");
const config = { zone: "Europe/Berlin", calendar: "first" };
const firstDay = "2026-04-01", earlier = "2026-03-31";

// Older vaults have the original pairing and completed sends, but no
// separate calendar confirmation. An unchanged send can reuse that evidence.
async function checkCalendar() {
  const device = { calendar: { ...config, version: 1 } };
  const identity = { enrollment: { root: Array(8).fill("desktop") } };
  const request = Array(9).fill("phone"), approval = Array(14).fill("approval");
  const grant = await exchange.hash(approval);
  const context = {
    device, identity, session: { origin: "test" }, guard() {},
    sync: () => ({ grants: [[request, approval]], members: [{ id: "desktop", full: true }] }),
    writer: () => ({ records: () => ({ records: [], pendingIds: [] }) }),
    checkpoint: change => Object.assign(device, change),
  };
  const desk = transfer.transfers(context);
  assert.equal(desk.calendarPending(), false);
  device.pairing = { active: { configuration: config } };
  device.boundaries = { [grant]: firstDay };
  assert.equal(desk.calendarPending(), false);
  device.calendar = { zone: "America/New_York", calendar: "second", version: 2 };
  assert.equal(desk.calendarPending(), true);
  const phone = transfer.transfers({ ...context, identity: { ...identity, request } });
  assert.equal(phone.calendarPending(), false);
  const position = await exchange.hash([approval[13], "[]"]);
  device.sent = { [grant]: await exchange.hash([position, JSON.stringify([device.calendar, null])]) };
  const interrupted = transfer.transfers({ ...context, checkpoint() { throw Error("Write interrupted"); } });
  await assert.rejects(interrupted.sendHistory("phone"), /Write interrupted/);
  assert.equal(desk.calendarPending(), true);

  // A new local version won the lock while the old confirmation waited.
  const changed = structuredClone(device);
  const delayed = transfer.transfers({ ...context, device: changed,
    guard() { changed.calendar = { ...config, calendar: "third", version: 3 }; },
    checkpoint() { assert.fail("Stale confirmation overwrote a newer calendar"); },
  });
  await delayed.sendHistory("phone");
  assert.equal(delayed.calendarPending(), true);

  await desk.sendHistory("phone");
  assert.equal(desk.calendarPending(), false);
  await desk.changeZone("Europe/Berlin");
  assert.equal(desk.calendarPending(), true, "Returning to the original zone creates a new calendar");
  console.log("Calendar confirmation passed for earlier vaults, interrupted writes and superseded versions.");
}
await checkCalendar();

const access = { firstDay, grant: ["", "", "pair-approve"] };
const row = (operation, action) => ({ operation: operation.repeat(32), intent: JSON.stringify(action) });
const tap = row("0", captureBreak(at, config));
const move = (edit, day, records) => moveBreak({ records, pending: 0 }, edit.operation, day);
const out = row("1", move(tap, earlier, [tap]));
const back = row("2", move(out, firstDay, [tap, out]));
const next = row("3", move(back, "2026-04-02", [tap, out, back]));
const [original, withdrawal, arrival, allowed] = visibleEdits([tap, out, back, next], firstDay);
for (const edit of [out, back]) {
  assert.equal(delivery.eligible(edit.intent, access), false);
  assert.throws(() => delivery.checkParent({ 9: edit.operation, 10: "0".repeat(32) }, edit.intent));
}
for (const edit of [arrival, withdrawal]) assert.throws(() => delivery.eligible(edit.intent, access));
assert.equal(delivery.eligible(allowed.intent, access), true);
assert.equal(delivery.eligible(tap.intent, access), true);

const progress = { missing: [], waiting: [] };
let records = [];
const accept = (incoming, full = false) => {
  const applied = reconcile(records, [], progress, incoming, firstDay, full);
  const updated = new Map([...records, ...applied].map(edit => [edit.operation, edit]));
  records = [...updated.values()];
  return mergeEdits([], records).active;
};
// A child before its parent, then an empty page and a stale summary.
assert.deepEqual(accept([withdrawal, withdrawal]), []);
assert.deepEqual(progress.missing, [tap.operation]);
progress.missing.push(back.operation, out.operation);
assert.deepEqual(accept([original]), []);
assert.deepEqual(accept([]), []);
progress.missing.push(tap.operation);
assert.deepEqual(accept([original]), []);
assert.deepEqual(progress.missing, [back.operation]);
assert.equal(accept([allowed, arrival, arrival])[0].operation, next.operation);
assert.equal(progress.missing.length, 0);
assert.throws(() => accept([back]));
assert.throws(() => accept([out]));
// After an upgrade, limited views do not satisfy the expanded history.
accept([], true);
assert.deepEqual(new Set(progress.missing), new Set([out.operation, back.operation]));
accept([back], true);
assert.equal(progress.waiting.length, 1);
assert.deepEqual(new Set(progress.missing), new Set([out.operation, back.operation]));
assert.equal(accept([out], true)[0].operation, next.operation);
assert.deepEqual(progress.missing, []);
assert.throws(() => accept([arrival], true));
const undo = undoBreak({ records: [tap], pending: 0 }, tap.operation);
const stale = row("4", undo);
const view = mergeEdits([tap, stale], [out], [stale.operation]);
assert.deepEqual(view.conflicts, [stale.operation]);
assert.equal(view.active[0].operation, out.operation);

// Check the grant even without the parent. A waiting undo is already an invalid target.
const limited = transfer.resume("limited");
const receive = (local, edits) => reconcile(local, [], limited, edits, firstDay, false);
assert.throws(() => receive([], [row("4", { ...undo, day: earlier })]));
for (const change of [{ day: "2026-04-02" }, { calendar: "other" }])
  assert.throws(() => receive([tap], [row("4", { ...undo, ...change })]));
assert.deepEqual(receive([], [stale]), []);
const chained = row("5", { ...undo, observation: JSON.stringify({ kind: "undo", target: stale.operation }) });
assert.throws(() => receive([], [chained]));
assert.throws(() => receive([], [row("5", undo)]));
assert.deepEqual(limited.waiting, [stale]);
assert.deepEqual(limited.missing, [tap.operation]);
// A chain of moves may wait for a missing break, but cannot supply its own ancestry.
const moves = transfer.resume("full");
const cycle = row("1", move(back, earlier, [tap, out, back]));
assert.throws(() => reconcile([], [], moves, [cycle, back], firstDay, true));
assert.deepEqual(reconcile([], [], moves, [back, out], firstDay, true), []);
assert.deepEqual(reconcile([], [], moves, [tap], firstDay, true), [tap, out, back]);
const draft = row("6", captureBreak(at, config));
const delivered = reconcile([draft], [draft.operation], transfer.resume("limited"),
  [tap, stale, tap, stale], firstDay, false);
assert.deepEqual(delivered, [tap, stale]);
assert.deepEqual(mergeEdits([draft], delivered, [draft.operation]).active.map(edit => edit.operation), [draft.operation]);

// The new ID sorts before every ID in the interrupted transfer.
const breaks = Array.from({ length: 130 }, (_, i) =>
  ({ operation: (i + 1).toString(16).padStart(32, "0"), intent: tap.intent }));
const initial = breaks.slice(0, 65), changed = [tap, ...initial];
const interrupted = transfer.sequence(initial);
const retry = transfer.sequence(changed, structuredClone(interrupted));
assert.deepEqual(retry.operations, [...interrupted.operations, tap.operation]);
assert.deepEqual(transfer.sequence(changed.toReversed(), retry), retry);
assert.deepEqual(transfer.sequence(breaks, retry).prefixes, []);

async function summary({ operations, prefixes }, day = firstDay, configuration = config.calendar) {
  const references = operations.map(operation => [operation, day]);
  const position = await exchange.hash([configuration, JSON.stringify(references)]);
  const count = Math.max(1, Math.ceil(references.length / 64));
  return Array.from({ length: count }, (_, part) => ({ kind: "summary", position, configuration, count,
    part, prefixes, references: references.slice(part * 64, part * 64 + 64) }));
}
const [old] = await summary(interrupted), [start, end] = await summary(retry);
const partial = transfer.resume("limited");
await transfer.cover(partial, old, firstDay);
const firstBatch = reconcile([], [], partial, initial.slice(0, 16), firstDay, false);
assert.equal(firstBatch.length, 16);
assert.equal(partial.missing.length, 48);
assert.deepEqual(partial.parts[old.position], [0]);
const status = (delivery, grant = "limited") => transfer.transfers({
  identity: { enrollment: { root: [] }, request: [] }, device: { delivery, pairing: { approval: [grant] } },
}).status();
assert.deepEqual(status(partial), { provisional: true, gaps: 48 });
const upgraded = transfer.resume("full", partial);
assert.equal(upgraded.blocks, undefined);
await transfer.cover(upgraded, (await summary(transfer.sequence([])))[0]);
reconcile(initial, [], upgraded, [], firstDay, true);
assert.deepEqual(status(upgraded, "full"), { provisional: true, gaps: 0 });
for (const pages of [[start, end], [end, end, start], [start, { ...end, prefixes: [] }]]) {
  let state = transfer.resume("limited", partial);
  const local = [...firstBatch];
  for (let attempt = 0; attempt < 2; ++attempt) {
    for (const page of pages) {
      await transfer.cover(state, page, firstDay);
      state = structuredClone(state);
    }
    for (let i = 0; i < changed.length; i += 16)
      local.push(...reconcile(local, [], state, changed.slice(i, i + 16), firstDay, false));
    const active = mergeEdits([], local).active;
    assert.equal(active.length, 66);
    assert.deepEqual(active.map(edit => edit.operation).sort(), changed.map(edit => edit.operation));
    assert.deepEqual(status(state), { provisional: false, gaps: 0 });
    assert.ok(status(state, "different").provisional);
    assert.deepEqual(state.parts, { [old.position]: [], [start.position]: [] });
    assert.equal(state.blocks, undefined);
    await transfer.cover(state, old, firstDay);
    assert.deepEqual(reconcile(local, [], state, [], firstDay, false), []);
    assert.equal(status(state).provisional, false);
  }
}

// A peer's complete summary can precede both the proof and the old fragment.
const reversed = transfer.resume("limited");
for (const page of [{ ...start, prefixes: [] }, { ...end, prefixes: [] }, end, start, old])
  await transfer.cover(reversed, page, firstDay);
reconcile(changed, [], reversed, [], firstDay, false);
assert.deepEqual(status(reversed), { provisional: false, gaps: 0 });

// Interrupt again, then grow to three pages. Identical first pages share
// one encrypted checkpoint entry until the complete proof arrives.
const again = transfer.resume("limited", partial);
await transfer.cover(again, start, firstDay);
const extended = transfer.sequence([tap, ...breaks], retry);
const more = await summary(extended);
await transfer.cover(again, more[0], firstDay);
assert.equal(Object.keys(again.blocks).length, 1);
await transfer.cover(again, more[2], firstDay);
assert.ok(status(again).provisional);
await transfer.cover(again, more[1], firstDay);
reconcile(breaks, [], again, [tap], firstDay, false);
assert.equal(status(again).provisional, false);
assert.equal(again.pages, undefined);

// Neither a high count nor the first 64 IDs establish what was on the unseen page.
const unrelated = transfer.sequence([...initial.slice(0, 64), ...breaks.slice(65, 68)]);
for (const pages of [[], [start], await summary(transfer.sequence(initial.slice(0, 64))),
    await summary({ ...unrelated, prefixes: [65] }), await summary(retry, "2026-04-02"),
    await summary(retry, firstDay, "other"), await summary({ ...retry, prefixes: [] })]) {
  const state = structuredClone(partial);
  for (const page of pages) await transfer.cover(state, page, firstDay);
  reconcile(breaks, [], state, [tap], firstDay, false);
  assert.deepEqual(status(state), { provisional: true, gaps: 0 });
  assert.deepEqual(state.parts[old.position], [0]);
  // A second supplier can prove the prefix even after this exact position was complete.
  for (const page of [end, start]) await transfer.cover(state, page, firstDay);
  reconcile(breaks, [], state, [tap], firstDay, false);
  assert.equal(status(state).provisional, false);
}
const blocked = structuredClone(partial);
await transfer.cover(blocked, start, firstDay);
await assert.rejects(transfer.cover(structuredClone(blocked), { ...end, references: end.references.toReversed() }, firstDay));
await assert.rejects(transfer.cover(structuredClone(blocked), { ...end, count: 3 }, firstDay));
await assert.rejects(transfer.cover(structuredClone(blocked), { ...end, prefixes: [66] }, firstDay));
await assert.rejects(transfer.cover(structuredClone(blocked), (await summary(retry, earlier))[1], firstDay));
await transfer.cover(blocked, end, firstDay);
assert.deepEqual(reconcile(initial, [], blocked, [stale], firstDay, false), []);
assert.deepEqual(status(blocked), { provisional: true, gaps: 1 });
assert.deepEqual(blocked.waiting, [stale]);
const applied = reconcile(initial, [], blocked, [tap, tap], firstDay, false);
assert.equal(mergeEdits(initial, applied).active.length, 65);
assert.equal(status(blocked).provisional, false);
console.log("Interrupted 65 to 66 delivery, replay, unrelated summaries and withheld undo parent passed.");

// Open a real C2 attempt. Rebind the target when retrying, even if the
// membership tip did not change. The original signed receipt remains readable.
const { identity } = await createIdentity(randomUUID(), randomUUID());
const { verifier, ...active } = identity;
const tip = await exchange.hash(active.enrollment.root);
const legacy = await prepareRevision(hpke, active, stale.operation, stale.intent);
const digest = await verifyAttempt(active, stale.operation, legacy);
let data = JSON.stringify({ revision: legacy, digest });
const attempts = {
  pending: async () => [stale.operation],
  load: async () => ({ data, replace: value => { data = value; } }),
};
const current = writer.createWriter(active, attempts);
const open = () => writer.readAttempt(hpke, active, stale.operation, data);
assert.equal((await open()).intent, stale.intent);
await current.recheck(hpke, () => {}, [tip], tip);
const bound = await open();
assert.equal(bound.revision.record[10].slice(32), tap.operation);
assert.equal(bound.intent, stale.intent);
assert.throws(() => delivery.checkParent(bound.revision.record, next.intent));
console.log("Reordered changes, shorter summaries, grant upgrades, stale edits and earlier undo attempts passed.");
