import assert from "node:assert/strict";
import { captureBreak, activeBreaks, mergeEdits, moveBreak, pendingBreak, readEdit,
  undoBreak, visibleEdits } from "../../client/offline.ts";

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
const { indicators: { catalog, define, hasIndicatorGap, star, snapshot, recordChoice }, transfer } =
  await import("./revision-client.mjs");
const config = (key, change, day = clock.day) =>
  row(key, { ...clock, day, observation: JSON.stringify({ kind: "setting", change }) });
const approval = records => {
  const { settings } = activeBreaks({ records, pending: 0 });
  return snapshot(settings, clock.day);
};
const state = (records, seed) => {
  const { settings, active } = activeBreaks({ records, pending: 0 });
  return catalog(settings, seed, active, clock.day);
};
const add = config("c", define([], original, [], 1), "2031-06-07");
const initial = state([add]);
const seed = approval([add]);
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
const current = approval(records);
assert.ok(!JSON.stringify(current).includes("Short break"), "No old indicator text in the current snapshot");
assert.deepEqual(state(phone, current), expected);

// Before pairing, one writer can cross the phone's future first day in either direction.
const green = config("1", define([], original, [], 1));
const previousDay = "2031-06-07";
const second = define(state([green]), revised, [green.operation], 2);
const red = config("2", second, previousDay);
const sameDay = config("2", second);
const yellow = { ...original, name: "Walk", color: "yellow" };
const latest = define(state([green, red]), yellow, [red.operation], 3);
for (const history of [[green, red], [green, red, config("3", latest)], [green, red, config("3", latest, previousDay)],
  [green, sameDay], [green, sameDay, config("3", latest, previousDay)]]) {
  const paired = approval(history);
  const visible = visibleEdits(history, clock.day);
  const last = state(history);
  assert.deepEqual(state([], paired), last);
  for (const delivery of [[green], visible, [...visible, ...visible].reverse(), history]) {
    const choices = state(delivery, paired);
    assert.deepEqual(choices, last, "Eligible history must not revive an old definition");
    recordChoice(choices, choices[0], time, calendar);
  }
  if (history.length === 3 && history[1] === red) {
    assert.ok(!paired[0].includes(red.operation) && !paired[0].includes(revised.name),
      "Earlier definition leaked into the approved settings");
  }
  // Both writers can edit the approved definition before the phone receives any history.
  const local = config("4", define(last, original, last[0].versions, 4));
  const remote = config("5", define(last, { ...original, color: "yellow" }, last[0].versions, 5));
  assert.deepEqual(state([local, ...visible], paired), state([...history, local]));
  const both = state([local, ...visible, remote], paired);
  assert.equal(both[0].alternatives.length, 2);
  assert.throws(() => recordChoice(both, both[0], time, calendar));
  const chosen = config("6", define(both, original, both[0].versions, 6));
  assert.deepEqual(state([chosen, local, remote, ...visible], paired), state([...history, local, remote, chosen]));
}
for (const superseded of ["not a list", ["invalid"], [red.operation], [green.operation, green.operation]]) {
  const [approved] = approval([green, red]);
  assert.throws(() => state([], [JSON.stringify({ ...JSON.parse(approved), superseded })]), /Invalid indicator settings/);
}

// A is current at pairing. Its history may be absent, or cross the first
// day in either direction. Only B links the later edits C and D back to A.
const earlier = config("9", define([], revised, [], 1), previousDay);
const replace = (key, choices, value, day) =>
  config(key, define(choices, value, choices[0].versions, 1), day);
for (const history of [[green], [add], [earlier, replace("1", state([earlier]), original)],
  [green, sameDay, replace("9", state([green, sameDay]), original, previousDay)]]) {
  const approved = approval(history), a = state(history);
  const b = replace("f", a, yellow);
  const c = replace("0", state([...history, b]), { ...original, color: "red" });
  const d = replace("3", state([...history, b, c]), revised);
  const visible = visibleEdits(history, clock.day);
  const local = [], progress = transfer.resume("limited");
  progress.missing = [b.operation, c.operation, d.operation];
  for (const batch of [[c], [d, ...visible], [c, ...visible, d]]) {
    local.push(...transfer.reconcile(local, [], progress, batch, clock.day, false));
    assert.ok(hasIndicatorGap(local.map(readEdit), approved));
    const choices = state(local, approved);
    const saved = recordChoice(choices, choices[0], time, calendar);
    assert.deepEqual(readEdit(row("b", saved.value)).indicator, original);
    assert.deepEqual(choices, a, "An incomplete branch must not replace the approved event");
    assert.deepEqual(state([...history, ...local]), a, "Direct copies must keep the same event usable");
  }
  assert.deepEqual(progress.missing, [b.operation]);
  assert.deepEqual(state([b, ...visible], approved), state([...history, b]), "B first applies immediately");
  const separate = replace("4", state(local, approved), yellow);
  const sibling = replace("5", a, { ...original, color: "red" });
  const conflict = state([...local, separate, sibling], approved);
  assert.equal(conflict[0].alternatives.length, 2, "A gap must not hide independent edits of A");
  assert.throws(() => recordChoice(conflict, conflict[0], time, calendar), /Indicator changed/);
  assert.throws(() => approval([...history, c, d]), "Do not approve an incomplete branch as superseded");

  local.push(...transfer.reconcile(local, [], progress, [b, c, d], clock.day, false));
  assert.deepEqual(progress.missing, []);
  assert.ok(!hasIndicatorGap(local.map(readEdit), approved), "Do not wait for history outside the grant");
  const complete = state(local, approved);
  assert.deepEqual(complete, state([...history, b, c, d]));
  assert.deepEqual(complete[0].versions, [d.operation]);
  assert.throws(() => recordChoice(complete, a[0], time, calendar), /Indicator changed/);
  const competing = state([...local, separate], approved);
  assert.deepEqual(competing[0].versions, [d.operation, separate.operation]);
  assert.throws(() => recordChoice(competing, competing[0], time, calendar), /Indicator changed/);
  const chosen = replace("6", competing, original);
  assert.deepEqual(state([chosen, ...local], approved), complete, "A partial resolution must wait for both edits");
  assert.deepEqual(state([chosen, separate, ...local], approved)[0].versions, [chosen.operation]);
  const identical = state([b, separate, ...visible], approved);
  assert.deepEqual(identical[0].alternatives, []);
  assert.deepEqual(identical[0].versions, [separate.operation, b.operation]);
  // The resolution and both tips have arrived, but C still separates
  // D from B. The other branch cannot prove that missing link.
  const interrupted = [b, separate, d, chosen];
  assert.deepEqual(state([...history, ...interrupted]), identical);
  assert.deepEqual(state([...visible, ...interrupted], approved), identical);
  assert.ok(hasIndicatorGap([...history, ...interrupted].map(readEdit)));
  assert.ok(hasIndicatorGap(interrupted.map(readEdit), approved));
}
console.log("Interrupted indicator delivery passed. Verified capture, replay, delayed predecessors and real conflicts.");

// A completed recovery withholds a limited author's setting permanently.
// The full author's replacement must remain usable without disclosing it.
const archive = { provisional: false, records: [
  { ...add, generation: "old", limited: true }, { ...update, generation: "old", limited: false },
] };
const restored = activeBreaks({ records: [], pending: 0 }, archive);
assert.ok(restored.provisional);
assert.deepEqual(restored.settings.map(row => row.operation), [update.operation]);
assert.deepEqual(catalog(restored.settings), state([add, update]));
const restoredSeed = snapshot(restored.settings, clock.day);
assert.ok(!restoredSeed[0].includes(add.operation) && !restoredSeed[0].includes(original.name));
assert.deepEqual(state([], restoredSeed), state([add, update]));
const live = replace("6", catalog(restored.settings), yellow);
const delayed = replace("7", state([stretch]), { ...other, color: "red" });
const mixed = activeBreaks({ records: [live, delayed], pending: 0 }, archive);
assert.ok(hasIndicatorGap(mixed.settings));
assert.deepEqual(catalog(mixed.settings), state([add, update, live]));
console.log("Restored indicators passed. Withheld settings stay private and live gaps remain provisional.");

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
assert.throws(() => approval([add, update, concurrent]));
const resolve = config("8", define(conflict, original, conflict[0].versions, 9));
assert.deepEqual(state([resolve, add, update, concurrent])[0].alternatives, []);
assert.equal(state([resolve, add, update, concurrent])[0].color, original.color);

// A returning phone can import a same-day edit of a predecessor that
// predates its new grant. The approved edit identifies their shared parent.
const fresh = approval([add, update]);
assert.ok(!fresh[0].includes(add.operation));
for (const edits of [[update, concurrent], [concurrent, update]]) {
  const imported = state(edits, fresh);
  assert.deepEqual(imported, conflict);
  assert.throws(() => recordChoice(imported, imported[0], time, calendar), /Indicator changed/);
  assert.deepEqual(state([resolve, ...edits], fresh), state([resolve, add, update, concurrent]));
}
// Even if the approved edit itself is outside the grant, an explicit
// resolution of both known branches must converge on the limited device.
const priorUpdate = config("d", readEdit(update).change, previousDay);
const limitedSeed = approval([add, priorUpdate]);
assert.deepEqual(state([concurrent, resolve], limitedSeed), state([resolve, add, priorUpdate, concurrent]));
assert.ok(!hasIndicatorGap([resolve, concurrent].map(readEdit), limitedSeed));
const afterPairing = replace("6", state([add, priorUpdate]), yellow);
const branches = [add, priorUpdate, afterPairing, concurrent];
const decision = replace("5", state(branches), original);
for (const edits of [[afterPairing, concurrent, decision], [decision, concurrent, afterPairing]]) {
  assert.deepEqual(state(edits, limitedSeed), state([...branches, decision]));
  assert.ok(!hasIndicatorGap(edits.map(readEdit), limitedSeed));
}

const duplicateName = config("9", define([], { ...other, name: "short break" }, [], 4));
assert.ok(state([add, duplicateName]).every(item => item.duplicate));
assert.throws(() => approval([add, duplicateName]));
const duplicateDaily = row("9", captureBreak(time, calendar, revised));
const selected = [daily, duplicateDaily, one, two];
const view = activeBreaks({ records: selected, pending: 1, pendingIds: [duplicateDaily.operation] });
assert.equal(view.active.length, 3, "Two offline selections of the same attribute count once");
const selection = view.active.find(row => row.indicator.mode === "daily");
assert.deepEqual(selection.selections, [daily.operation, duplicateDaily.operation].sort());

// A new phone can select a restored indicator without receiving the old
// generation. A desktop toggle must never send a reference to that archive.
for (const offset of [-1000, 0, 1000]) {
  const old = row("8", captureBreak(new Date(time.getTime() + offset), calendar, revised));
  const history = { records: [add, update, old].map(edit => ({ ...edit, generation: "old", limited: false })),
    provisional: false };
  const restored = activeBreaks({ records: [], pending: 0 }, history);
  const paired = snapshot(restored.settings, clock.day);
  const choices = state([], paired);
  const current = row("4", recordChoice(choices, choices[0], time, calendar).value);
  const local = { records: [current], pending: 1, pendingIds: [current.operation] };
  const combined = activeBreaks(local, history);
  const items = catalog(combined.settings, [], combined.active, clock.day);
  assert.throws(() => recordChoice(items, items[0], time, calendar), /Selection changed/,
    "A mixed daily selection cannot clear read-only history");
  assert.equal(combined.active.length, 1);
  assert.equal(combined.provisional, false);
  assert.deepEqual(combined.active[0].selections, [current.operation, old.operation]);
  assert.ok(combined.active[0].recovered);
  assert.ok(pendingBreak(combined.active[0], new Set(local.pendingIds)));
  assert.ok(!pendingBreak(combined.active[0], new Set([one.operation])));
  const phone = state([current], paired);
  const remove = row("9", recordChoice(phone, phone[0], time, calendar).value);
  assert.deepEqual(readEdit(remove).selections, [current.operation]);
  assert.equal(activeBreaks({ records: [remove, current], pending: 0 }).provisional, false);
  const after = activeBreaks({ records: [current, remove], pending: 0 }, history);
  assert.deepEqual(after.active, restored.active);
  assert.equal(after.provisional, false);
}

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
