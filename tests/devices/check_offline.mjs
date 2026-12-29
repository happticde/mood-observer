import assert from "node:assert/strict";
import { activeBreaks, captureBreak, correctBreak, dayCorrection, mergeEdits, moveBreak, undoBreak,
  visibleEdits } from "../../client/offline.ts";

const time = new Date("2031-06-07T22:30:00Z");
const action = captureBreak(time, { zone: "Europe/Berlin", calendar: "zone-1" });
assert.equal(action.day, "2031-06-08");
assert.equal(captureBreak(time, { zone: "America/New_York", calendar: "zone-2" }).day, "2031-06-07");
for (const zone of ["unknown", "+02:00", "", ["UTC"]])
  assert.throws(() => captureBreak(time, { zone, calendar: "zone-3" }));
const row = (id, value) => ({ operation: id.repeat(32), intent: JSON.stringify(value) });
const first = row("a", action), second = row("b", action);
const saved = { records: [first, second], pending: 2 };
assert.equal(activeBreaks(saved).active.length, 2);
assert.throws(() => undoBreak(saved, "d".repeat(32)));
const undo = undoBreak(saved, first.operation);
assert.equal(undo.day, action.day);
assert.equal(undo.calendar, action.calendar);
for (const records of [[first, second, row("c", undo)], [row("c", undo), second, first]]) {
  const state = { records, pending: 0 };
  assert.deepEqual(activeBreaks(state).active.map(record => record.operation), [second.operation]);
  assert.throws(() => undoBreak(state, first.operation));
}
assert.throws(() => activeBreaks({ records: [row("c", undo)], pending: 1 }));
// A replay may follow the undo or arrive on a second foreground reconnect.
const replays = [row("c", undo), first, second, first, row("c", undo), second];
assert.deepEqual(activeBreaks({ records: replays, pending: 0 }).active.map(item => item.operation), [second.operation]);
for (const changed of [{ ...undo, day: "2031-06-07" }, { ...undo, calendar: "zone-2" }])
  assert.throws(() => activeBreaks({ records: [first, row("c", changed)], pending: 0 }));
assert.throws(() => activeBreaks({ records: [first, row("a", undo)], pending: 0 }));
assert.throws(() => activeBreaks({ records: [row("b", { ...action, day: "2031-06-07" })], pending: 0 }));
console.log("Independent breaks, assigned day and targeted undo in either order passed.");

const earlier = "2031-06-07", boundary = "2031-06-08";
const move = row("d", moveBreak(saved, first.operation, earlier));
const back = row("e", moveBreak({ records: [first, move], pending: 0 }, move.operation, boundary));
const away = row("f", moveBreak({ records: [first, move, back], pending: 0 }, back.operation, earlier));
const history = [away, move, first, back];
assert.throws(() => moveBreak(saved, first.operation, "2031-02-29"));
assert.throws(() => moveBreak({ records: [first, move], pending: 0 }, first.operation, boundary));
assert.throws(() => mergeEdits([first, move], [row("c", undo)]));
assert.throws(() => mergeEdits([first], [{ ...move, intent: move.intent.replace(boundary, earlier) }]));
const corrected = mergeEdits([], history).active[0];
assert.equal(corrected.day, earlier);
assert.equal(corrected.at, time.toISOString(), "An authorized correction lost the capture instant");
assert.equal(corrected.zone, "Europe/Berlin");
const visible = visibleEdits(history, boundary);
assert.deepEqual(visible.find(item => item.operation === move.operation), row("d", {
  day: boundary, calendar: action.calendar, observation: JSON.stringify({ kind: "withdraw", target: first.operation }),
}));
// The original tap already included a UTC timestamp on the previous day.
assert.ok(!JSON.stringify(visible.filter(edit => edit.operation !== first.operation)).includes(earlier));
assert.equal(mergeEdits([], visible).active.length, 0);
const arrived = visible.find(item => item.operation === back.operation);
assert.ok(!arrived.intent.includes(move.operation) && !arrived.intent.includes("Europe/Berlin"));
const arrival = mergeEdits([], [arrived]).active[0];
assert.equal(arrival.day, boundary);
assert.equal(arrival.at, undefined);
assert.equal(arrival.zone, undefined);
assert.equal(mergeEdits(visible, [arrived, first]).active.length, 0);
assert.deepEqual(visibleEdits([first, move], "2031-06-09"), []);
console.log("Moves in both directions, stale edits, limited arrivals and durable removals passed.");

// A correction offered on a stale screen must still match the active event,
// current account calendar and both dates of the verified grant when saved.
const berlin = { zone: "Europe/Berlin", calendar: action.calendar };
const newYork = { zone: "America/New_York", calendar: "zone-2" };
const full = { access: "full" }, both = { access: "limited", firstDay: earlier };
const phone = { access: "limited", firstDay: boundary };
const original = activeBreaks(saved).active.find(entry => entry.operation === first.operation);
const moved = { records: [move, second, first, move], pending: 1, pendingIds: [move.operation] };
const shifted = activeBreaks(moved).active.find(entry => entry.operation === move.operation);
for (const grant of [full, both]) {
  assert.equal(dayCorrection(original, newYork, grant).correction, earlier);
  assert.equal(dayCorrection(shifted, newYork, grant).correction, undefined);
  assert.equal(dayCorrection(shifted, berlin, grant).correction, boundary);
  assert.deepEqual(row("d", correctBreak(saved, first.operation, earlier, newYork, grant)), move);
  assert.deepEqual(row("e", correctBreak(moved, move.operation, boundary, berlin, grant)), back);
}
for (const [state, entry, to, calendar] of [[saved, original, earlier, newYork], [moved, shifted, boundary, berlin]]) {
  assert.deepEqual(dayCorrection(entry, calendar, phone), { correction: undefined, restricted: true });
  assert.throws(() => correctBreak(state, entry.operation, to, calendar, phone), /history grant/);
}
assert.throws(() => correctBreak(moved, first.operation, earlier, newYork, full));
assert.throws(() => correctBreak(saved, first.operation, earlier, berlin, full));
assert.throws(() => correctBreak(saved, first.operation, earlier, undefined, full));
assert.throws(() => correctBreak(saved, first.operation, "2031-06-06", newYork, full));
const daily = row("7", captureBreak(time, berlin, {
  id: "8".repeat(32), name: "Rested", color: "green", mode: "daily",
}));
for (const edit of [daily, arrived]) {
  const state = { records: [edit], pending: 0 };
  assert.deepEqual(dayCorrection(activeBreaks(state).active[0], newYork, full),
    { correction: undefined, restricted: false });
  assert.throws(() => correctBreak(state, edit.operation, earlier, newYork, full));
}
console.log("Calendar corrections checked both days, current event, verified zone and redacted arrivals.");

// A returning device can have both an unconfirmed sibling and an unrelated tap.
// The committed undo must win even if it is also replayed from the archive.
const winner = row("c", undo), stale = row("9", undo);
for (const candidates of [[stale, second], [second, stale], [back, second, move]]) {
  const pending = new Set([...candidates, winner].map(edit => edit.operation));
  const view = mergeEdits([first, winner], [...candidates, winner], [], pending);
  assert.deepEqual(view.active.map(edit => edit.operation), [second.operation]);
  assert.deepEqual(new Set(view.conflicts), new Set([...pending].filter(id =>
    id !== second.operation && id !== winner.operation)));
}
// A live draft keeps precedence over an unconfirmed import. A matching
// receipt instead makes the archived change a committed successor.
const draft = [move.operation];
assert.deepEqual(mergeEdits([first, move], [stale], draft, new Set([stale.operation])).conflicts, [stale.operation]);
assert.deepEqual(mergeEdits([first, move], [stale], draft).conflicts, draft);
assert.throws(() => mergeEdits([first, winner], [stale], [], new Set([winner.operation])), /Revision conflict/);
assert.throws(() => mergeEdits([first], [row("a", undo)], [], new Set([first.operation])), /Revision conflict/);
assert.throws(() => mergeEdits([first, winner], [row("9", { ...undo, calendar: "other" })],
  [], new Set([stale.operation])), /invalid target/);
console.log("Archived siblings, dependent changes, receipt precedence and unchanged local drafts passed.");

const generation = "1".repeat(32);
const archived = (edit, changes) => ({ generation, limited: false, ...edit, ...changes });
const restored = (records, local = []) => activeBreaks({ records: local, pending: local.length },
  { records: records.map(edit => archived(edit)), provisional: false });
const removed = row("c", undo);
// Child on the first page, parent on the last. Neither cursor order nor an
// opaque observation should decide which of two identical taps survives.
for (const edits of [[removed, second, first], [first, second, removed]]) {
  const view = restored([...edits, row("f", "opaque")]);
  assert.deepEqual(view.active.map(item => [item.operation, item.day, item.recovered]),
    [[second.operation, action.day, true]]);
  assert.ok(!view.pending && !view.provisional && !view.conflicts.length);
}
assert.deepEqual(restored(history).active.map(item => [item.operation, item.day]), [[away.operation, earlier]]);
assert.equal(restored([arrived]).active.length, 0);
const current = restored([first, second], [first, removed]);
assert.deepEqual(current.active.map(item => item.operation), [second.operation]);
assert.equal(current.pending, 2);
for (const edits of [[removed], [first, removed, move], [first, archived(move, { limited: true })],
    [first, archived(removed, { generation: "2".repeat(32) })], [first, row("c", { ...undo, calendar: "other" })]]) {
  const view = restored([second, ...edits]);
  assert.ok(view.provisional);
  assert.deepEqual(view.active.map(item => item.operation), [second.operation]);
}
const limited = restored([archived(first, { limited: true })]);
assert.ok(limited.provisional && limited.active[0].recovered);
assert.deepEqual(dayCorrection(limited.active[0], newYork, full), { correction: undefined, restricted: false });
console.log("Read-only recovery, reversed pages, moves, undo, independent gaps and live work passed.");
