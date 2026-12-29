import assert from "node:assert/strict";
import { activeBreaks, captureBreak, correctBreak, readEdit, undoBreak, visibleEdits } from "../../client/offline.ts";
import { dailySignal } from "../../client/daily-signal.ts";
import { transfer } from "./revision-client.mjs";

const first = "2031-04-01", prior = "2031-03-31";
const berlin = { zone: "Europe/Berlin", calendar: "home" };
const west = { zone: "America/New_York", calendar: "away" };
const instant = new Date("2031-03-31T22:30:00Z");
const full = { access: "full" }, phone = { access: "limited", firstDay: first };
let serial = 0;
const row = value => ({ operation: (++serial).toString(16).padStart(32, "0"), intent: JSON.stringify(value) });
const event = (name, color, id = "a", mode = "event", calendar = berlin) =>
  row(captureBreak(instant, calendar, { name, color, id: id.repeat(32), mode }));
const state = records => ({ records, pending: 0 });
const view = (records, access = full, provisional = false) => {
  const { active, skipped } = activeBreaks(state(records));
  return { ...access, entries: active, skipped, provisional };
};
const green = Array.from({ length: 7 }, () => event("Pause", "green"));
const yellow = event("Restless", "yellow", "b", "daily");
const red = event("Overload", "red", "c");
const another = event("No sleep", "red", "d", "daily");
const before = event("Earlier", "green", "e", "event", west);
const signalFor = (records, day = first) => dailySignal(day, view(records));

assert.deepEqual(signalFor([]), { color: "unknown", names: [], provisional: false });
assert.deepEqual(signalFor(green), { color: "green", names: ["Pause"], provisional: false });
assert.deepEqual(signalFor([yellow, ...green]), { color: "yellow", names: ["Restless"], provisional: false });
const all = [before, ...green, red, yellow, another];
for (const edits of [all, all.toReversed(), [...all, red, ...all]]) {
  assert.deepEqual(signalFor(edits), { color: "red", names: ["No sleep", "Overload"], provisional: false });
  assert.deepEqual(signalFor(edits, prior).names, ["Earlier"]);
}

// Two devices can select the same daily attribute with different saved meanings.
const renamed = event("Renamed", "green", "d", "daily");
const concurrent = [renamed, another, yellow];
for (const records of [concurrent, concurrent.toReversed()]) {
  assert.deepEqual(signalFor(records).names, ["No sleep"]);
  const clear = row({ day: first, calendar: berlin.calendar, observation: JSON.stringify({
    kind: "deselect", key: "d".repeat(32), selections: [another.operation, renamed.operation],
  }) });
  assert.deepEqual(signalFor([clear, ...records, another]).names, ["Restless"]);
}

const original = [before, red, yellow];
const move = row(correctBreak(state(original), red.operation, prior, west, full));
const moved = [...original, move];
const back = row(correctBreak(state(moved), move.operation, first, berlin, full));
for (const records of [moved, [move, ...original, move]]) {
  assert.equal(signalFor(records).color, "yellow");
  assert.deepEqual(signalFor(records, prior).names, ["Overload"]);
  assert.equal(signalFor([back, ...records]).color, "red");
  assert.equal(signalFor([back, ...records], prior).color, "green");
  const undo = row(undoBreak(state(records), move.operation));
  assert.equal(signalFor([undo, ...records], prior).color, "green");
}
assert.equal(signalFor([move, red]).color, "unknown");
assert.throws(() => correctBreak(state(original), red.operation, prior, west, phone));
const withdrawn = view(visibleEdits(moved, first), phone);
assert.equal(dailySignal(first, withdrawn).color, "yellow");
assert.equal(dailySignal(prior, withdrawn), undefined);
assert.deepEqual(dailySignal(first, view(visibleEdits([...moved, back], first), phone)).names, ["Overload"]);

// A decision is not evidence. Keep it with the same account day through delivery.
const skip = row({ day: first, calendar: berlin.calendar, observation: JSON.stringify({ kind: "skip" }) });
assert.deepEqual(view([skip, skip]).skipped, [first]);
assert.deepEqual(view([]).skipped, []);
assert.deepEqual(visibleEdits([skip], "2031-04-02"), []);
assert.throws(() => readEdit(row({ day: first, calendar: berlin.calendar,
  observation: JSON.stringify({ kind: "skip", impression: "red" }) })));
assert.throws(() => undoBreak(state([skip]), skip.operation));
const progress = { missing: [yellow.operation, red.operation], waiting: [] };
const records = [skip];
for (const [batch, color, provisional] of [
  [[], "unknown", true], [green, "green", true], [[red, red], "red", true],
  [[yellow], "red", false], [[...green, skip, yellow, red], "red", false],
]) {
  records.push(...transfer.reconcile(records, [], progress, batch, first, false));
  const result = dailySignal(first, view(records, phone, progress.missing.length > 0));
  assert.equal(result.color, color);
  assert.equal(result.provisional, provisional);
}
assert.equal(records.length, 10);
const recovered = limited => activeBreaks(state([]), {
  records: [skip, red].map(edit => ({ ...edit, generation: "1".repeat(32), limited })), provisional: false,
});
assert.deepEqual(recovered(false).skipped, [first]);
assert.deepEqual(recovered(true).skipped, [], "An unverifiable grant cannot reveal a result");
assert.equal(recovered(true).provisional, true);
console.log("Daily signal passed. All rules, captured meanings, corrections, gaps, skip and limited views.");
