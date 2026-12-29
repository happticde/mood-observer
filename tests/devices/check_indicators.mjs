import assert from "node:assert/strict";
import { captureBreak, activeBreaks, mergeEdits, moveBreak, readEdit, undoBreak, visibleEdits } from "../../client/offline.ts";

const calendar = { zone: "Europe/Berlin", calendar: "zone-1" };
const time = new Date("2031-06-07T22:30:00Z");
const clock = captureBreak(time, calendar);
const original = { id: "1".repeat(32), name: "Short break", color: "green", mode: "event" };
const revised = { ...original, name: "Pause", color: "red", mode: "daily" };
const other = { ...original, id: "2".repeat(32), name: "Stretch" };
const row = (key, action) => ({ operation: key.repeat(32), intent: JSON.stringify(action) });
const one = row("a", captureBreak(time, calendar, original));
const two = row("b", captureBreak(time, calendar, original));
assert.deepEqual(readEdit(one).indicator, original, "Capture retains its own meaning");
const { indicators: { catalog, define, star, snapshot, recordChoice } } = await import("./revision-client.mjs");
const config = (key, change, day = clock.day) =>
  row(key, { ...clock, day, observation: JSON.stringify({ kind: "setting", change }) });
const state = (records, seed) => {
  const { settings, active } = activeBreaks({ records, pending: 0 });
  return catalog(settings, seed, active, clock.day);
};
const add = config("c", define([], original, [], 1), "2031-06-07");
const initial = state([add]);
const seed = snapshot(initial);
assert.deepEqual(state([], seed), initial);
const update = config("d", define(initial, revised, [add.operation], 2));
const stretch = config("e", define(initial, other, [], 3));
const dailyStar = config("f", star(state([add, update]), revised.id, true, 4));
const eventStar = config("3", star(state([add, stretch]), other.id, true, 5));
const daily = row("4", captureBreak(time, calendar, revised));
const records = [add, stretch, one, update, two, dailyStar, eventStar, daily];
const phone = visibleEdits(records, clock.day);
assert.ok(!phone.some(edit => edit.operation === add.operation));
const expected = state(records);
for (const replay of [records, [...records].reverse(), [...phone, ...phone]]) {
  const current = state(replay, seed);
  assert.deepEqual(current, expected);
  assert.deepEqual(current.map(item => [item.name, item.favorite, !!item.selection]),
    [["Stretch", true, false], ["Pause", true, true]]);
  const view = activeBreaks({ records: replay, pending: 1, pendingIds: [two.operation] });
  assert.equal(view.active.length, 3);
  for (const edit of view.active) assert.deepEqual(edit.indicator, edit.operation === daily.operation ? revised : original);
  assert.throws(() => undoBreak({ records: replay }, update.operation));
}
const unstar = config("5", star(expected, other.id, false, 6));
assert.deepEqual(state([...records, unstar, eventStar]).map(item => item.favorite), [true, false]);
const current = snapshot(expected);
assert.ok(!JSON.stringify(current).includes("Short break"), "No old indicator text in the current snapshot");
assert.deepEqual(state(phone, current), expected);
const moved = row("6", moveBreak({ records: [two] }, two.operation, "2031-06-09"));
assert.deepEqual(mergeEdits([], [moved, two]).active[0].indicator, original);
assert.throws(() => mergeEdits([], [update, row("7", { ...clock,
  observation: JSON.stringify({ kind: "undo", target: update.operation }) })]));
assert.throws(() => define(expected, original, [add.operation], 8));
assert.throws(() => define(initial, { ...other, name: " SHORT BREAK " }, [], 8));
assert.throws(() => star(initial, other.id, true, 8));
for (const bad of [{ name: "" }, { name: " ".repeat(2) }, { name: "a".repeat(65) }, { color: "blue" },
  { mode: "weekly" }, { id: "invalid" }, { name: "a\nb" }])
  assert.throws(() => captureBreak(time, calendar, { ...original, ...bad }));
assert.throws(() => state([], ["invalid"]));
const concurrent = config("7", define(initial, { ...original, color: "yellow" }, [add.operation], 3));
const conflict = state([add, update, concurrent]);
assert.equal(conflict[0].alternatives.length, 2);
assert.deepEqual(state([concurrent, update, add]), conflict);
assert.throws(() => snapshot(conflict));
const resolve = config("8", define(conflict, original, conflict[0].versions, 9));
assert.deepEqual(state([resolve, add, update, concurrent])[0].alternatives, []);
assert.equal(state([resolve, add, update, concurrent])[0].color, original.color);
const duplicateName = config("9", define([], { ...other, name: "short break" }, [], 4));
assert.ok(state([add, duplicateName]).every(item => item.duplicate));
assert.throws(() => snapshot(state([add, duplicateName])));
const duplicateDaily = row("9", captureBreak(time, calendar, revised));
const selected = [daily, duplicateDaily, one, two];
const view = activeBreaks({ records: selected, pending: 1, pendingIds: [duplicateDaily.operation] });
assert.equal(view.active.length, 3, "Two offline selections of the same attribute count once");
const selection = view.active.find(row => row.indicator.mode === "daily");
assert.deepEqual(selection.selections, [daily.operation, duplicateDaily.operation].sort());
const oldDaily = { ...original, mode: "daily" };
const prior = row("9", captureBreak(time, calendar, oldDaily));
for (const records of [[daily, prior], [prior, daily]]) {
  const { active } = activeBreaks({ records, pending: 0 });
  assert.equal(active.length, 1);
  assert.deepEqual([active[0].indicator, ...active[0].otherMeanings], [revised, oldDaily]);
}
const clear = row("e", { ...clock, observation: JSON.stringify({ kind: "deselect",
  key: revised.id, selections: selection.selections }) });
for (const replay of [[clear, ...selected], [...selected, clear, clear]]) {
  const updates = activeBreaks({ records: replay, pending: 0 });
  assert.deepEqual(updates.active.map(row => row.indicator), [original, original]);
}
const tomorrow = row("f", captureBreak(new Date("2031-06-08T22:30:00Z"), calendar, revised));
assert.equal(activeBreaks({ records: [...selected, clear, tomorrow], pending: 0 }).active.length, 3);
const full = state([add, update, ...selected]);
assert.deepEqual(row("e", recordChoice(full, full[0], time, calendar).value), clear);
const nextDay = state([add, update]);
assert.throws(() => recordChoice(nextDay, full[0], time, calendar));
assert.deepEqual(row("f", recordChoice(nextDay, full[0], new Date("2031-06-08T22:30:00Z"), calendar).value), tomorrow);
console.log("Indicator snapshots, concurrent edits, favorites, replay and historical meaning passed.");
