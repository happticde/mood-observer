import assert from "node:assert/strict";
import { activeBreaks, captureBreak, mergeEdits, moveBreak, undoBreak, visibleEdits } from "../../client/offline.ts";

const time = new Date("2031-06-07T22:30:00Z");
const action = captureBreak(time, { zone: "Europe/Berlin", calendar: "zone-1" });
assert.equal(action.day, "2031-06-08");
assert.equal(captureBreak(time, { zone: "America/New_York", calendar: "zone-2" }).day, "2031-06-07");
assert.throws(() => captureBreak(time, { zone: "unknown", calendar: "zone-3" }));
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
assert.equal(mergeEdits([], history).active[0].day, earlier);
const visible = visibleEdits(history, boundary);
// The original tap already included a UTC timestamp on the previous day.
assert.ok(!JSON.stringify(visible.filter(edit => edit.operation !== first.operation)).includes(earlier));
assert.equal(mergeEdits([], visible).active.length, 0);
const arrived = visible.find(item => item.operation === back.operation);
assert.ok(!arrived.intent.includes(move.operation) && !arrived.intent.includes("Europe/Berlin"));
assert.equal(mergeEdits([], [arrived]).active[0].day, boundary);
assert.equal(mergeEdits(visible, [arrived, first]).active.length, 0);
assert.deepEqual(visibleEdits([first, move], "2031-06-09"), []);
console.log("Moves in both directions, stale edits, limited arrivals and durable removals passed.");
