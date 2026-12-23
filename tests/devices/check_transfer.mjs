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
const pages = { parts: {}, summarized: false };
const position = "a".repeat(64);
for (const part of [1, 1, 0, 1]) transfer.cover(pages, { position, count: 2, part });
assert.ok(pages.summarized && pages.parts[position].length === 0);
const stale = row("4", undoBreak({ records: [tap], pending: 0 }, tap.operation));
const view = mergeEdits([tap, stale], [out], [stale.operation]);
assert.deepEqual(view.conflicts, [stale.operation]);
assert.equal(view.active[0].operation, out.operation);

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
