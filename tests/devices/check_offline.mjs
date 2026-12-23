import assert from "node:assert/strict";
import { activeBreaks, captureBreak, undoBreak } from "../../client/offline.ts";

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
