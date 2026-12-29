import assert from "node:assert/strict";
import { activeBreaks, captureBreak, readEdit, undoBreak, visibleEdits } from "../../client/offline.ts";
import { indicators } from "./revision-client.mjs";

const { activation, setActivation } = indicators;
const calendar = { zone: "Europe/Berlin", calendar: "zone-1" };
const event = { id: "c".repeat(32), name: "Quick break", mode: "event", color: "green" };
const time = new Date("2031-06-07T10:00:00Z");
const row = (key, value) => ({ operation: key.repeat(32), intent: JSON.stringify(value) });
const preference = (key, change, day = "2031-06-07") => row(key, {
  day, calendar: calendar.calendar, observation: JSON.stringify({ kind: "setting", change }),
});
const settings = records => activeBreaks({ records, pending: 0 }).settings;

assert.equal(activation([]).mode, "hold");
const enabled = preference("1", setActivation(activation([]), "tap", 10), "2031-06-06");
const current = activation(settings([enabled]));
assert.equal(current.mode, "tap");
const seed = [JSON.stringify(current)];
assert.deepEqual(visibleEdits([enabled], "2031-06-07"), []);
assert.deepEqual(activation([], seed), current, "Share only the current preference at approval");
const disabled = preference("2", setActivation(current, "hold", 9));
assert.throws(() => setActivation(current, "tap", 12));
assert.throws(() => readEdit(preference("3", { type: "activation", mode: "other", rank: 1 })));
assert.throws(() => readEdit(preference("4", { type: "activation", mode: "tap", rank: 0 })));
assert.throws(() => activation([], ["broken"]));
assert.throws(() => activation([], [JSON.stringify({ ...current, operation: "invalid" })]));
const concurrent = preference("0", setActivation(activation([]), "tap", 11));
for (const replay of [[enabled, disabled, concurrent], [concurrent, disabled, enabled, disabled], [disabled]]) {
  assert.equal(activation(settings(replay), seed).mode, "hold");
}
assert.equal(activation([]).mode, "hold", "Other accounts keep the default");

const seven = Array.from("3456789", (key, i) =>
  row(key, captureBreak(new Date(+time + (i === 3 ? 2 : i) * 1000), calendar, event)));
assert.equal(seven[2].intent, seven[3].intent);
const undo = row("a", undoBreak({ records: seven }, seven[2].operation));
const daily = row("b", captureBreak(time, calendar, { ...event, mode: "daily" }));
assert.throws(() => undoBreak({ records: [daily] }, daily.operation), "Daily attributes use the toggle");
assert.throws(() => undoBreak({ records: [...seven, undo] }, seven[2].operation));
const expected = seven.filter((_, i) => i !== 2).map(row => row.operation);
for (const edits of [[...seven, undo], [undo, ...seven.toReversed(), undo]]) {
  const view = activeBreaks({ records: [...edits, enabled, disabled], pending: 0 });
  assert.deepEqual(view.active.map(item => item.operation).sort(), expected);
}
console.log("Recording preferences, approval, seven taps and targeted event undo passed.");
