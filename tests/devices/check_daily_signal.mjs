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
const view = (records, access = full, delivery) => {
  const { active, skipped, provisional } = activeBreaks(state(records));
  const receiving = access.access === "limited" && transfer.transfers({
    identity: { enrollment: { root: [] }, request: [] }, device: { delivery, pairing: { approval: ["limited"] } },
  }).status().provisional;
  return { ...access, entries: active, skipped, provisional: provisional || receiving };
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
const deselect = (...selected) => row({ day: first, calendar: berlin.calendar, observation: JSON.stringify({
  kind: "deselect", key: "d".repeat(32), selections: selected.map(edit => edit.operation),
}) });
const both = deselect(another, renamed);
for (const records of [concurrent, concurrent.toReversed()]) {
  assert.deepEqual(signalFor(records).names, ["No sleep"]);
  assert.deepEqual(signalFor([both, ...records, another]), signalFor([yellow]));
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
const progress = { ...transfer.resume("limited"), summarized: true, missing: [yellow.operation, red.operation] };
const records = [skip];
for (const [batch, color, provisional] of [
  [[], "unknown", true], [green, "green", true], [[red, red], "red", true],
  [[yellow], "red", false], [[...green, skip, yellow, red], "red", false],
]) {
  records.push(...transfer.reconcile(records, [], progress, batch, first, false));
  const result = dailySignal(first, view(records, phone, progress));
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
// The encrypted answer contains the result visible on this device at capture.
// It must stay independent of observation order, later changes and the skip.
const answer = (result, changes = {}) => row({ day: first, calendar: berlin.calendar,
  observation: JSON.stringify({ kind: "answer", at: instant.toISOString(), zone: berlin.zone,
    enrollment: "2".repeat(32), device: "Phone", impression: "yellow", result, ...changes }) });
// A direct copy can arrive on the first browser without any transfer summary.
// The deselection covers only the original selection, never a later one.
const clear = deselect(another);
const reselected = event("No sleep", "red", "d", "daily");
const partial = [green[0], clear];
const initial = signalFor(partial);
assert.deepEqual(initial, { color: "green", names: ["Pause"], provisional: true });
assert.deepEqual(signalFor([both, another, both]), { color: "unknown", names: [], provisional: true });
const saved = answer(initial);
for (const edits of [[...partial, saved, reselected], [saved, reselected, ...partial, clear]]) {
  assert.deepEqual(signalFor(edits), { color: "red", names: ["No sleep"], provisional: true });
  const complete = [...edits, another, another];
  assert.deepEqual(signalFor(complete), { color: "red", names: ["No sleep"], provisional: false });
  assert.deepEqual(activeBreaks(state(complete)).answers[0].result, initial);
}

// Two overlapping deselections can arrive in any order. Check every
// distinct delivery prefix once, then replay it backwards with duplicates.
const selections = [another, renamed, reselected];
function checkOrder(received, remaining) {
  const removed = received.includes(both) ? [another, renamed] : received.includes(clear) ? [another] : [];
  const missing = removed.some(edit => !received.includes(edit));
  const active = selections.filter(edit => received.includes(edit) && !removed.includes(edit));
  for (const batch of [[green[0], ...received], [...received, green[0], ...received.toReversed()]]) {
    const history = view(batch);
    const versions = history.entries.flatMap(row => row.selections ?? []);
    assert.deepEqual(versions, active.map(edit => edit.operation).sort());
    const signal = dailySignal(first, history);
    assert.equal(signal.color, active.some(edit => edit !== renamed) ? "red" : "green");
    assert.equal(signal.provisional, missing);
  }
  for (const next of remaining)
    checkOrder([...received, next], remaining.filter(edit => edit !== next));
}
checkOrder([], [...selections, clear, both]);

for (const edits of [[saved, skip, ...green], [...green, saved, red, saved], [red, saved, ...green, skip]]) {
  const { active, answers } = activeBreaks(state(edits));
  assert.deepEqual(active, activeBreaks(state(edits.filter(edit => edit !== saved))).active);
  assert.equal(answers.length, 1);
  assert.equal(answers[0].impression, "yellow");
  assert.deepEqual(answers[0].result, { color: "green", names: ["Pause"], provisional: true });
  assert.equal(signalFor(edits).color, edits.includes(red) ? "red" : "green");
}
assert.deepEqual(activeBreaks(state([skip])).answers, []);
assert.deepEqual(visibleEdits([saved], "2031-04-02"), []);
assert.throws(() => undoBreak(state([saved]), saved.operation));
const undoRed = row(undoBreak(state([red]), red.operation));
for (const evidence of [[], [red], [yellow], [red, another]]) {
  const signal = signalFor(evidence);
  const edit = answer(signal, { impression: "green" });
  const after = [...evidence, edit, ...green, ...(evidence.includes(red) ? [undoRed] : [])];
  assert.deepEqual(activeBreaks(state(after)).answers[0].result, signal);
  assert.deepEqual(signalFor(after), signalFor(after.filter(item => item !== edit)));
}

// Two independent answers in the same minute. The phone's operation sorts
// first on an exact tie, even if the desktop sent its answer first.
const atSecond = seconds => new Date(instant.getTime() + seconds * 1000).toISOString();
const mobile = answer(dailySignal(first, view([green[0]], phone)), { at: atSecond(10) });
function snapshot({ operation, intent }) {
  const { day, observation } = JSON.parse(intent);
  return { operation, day, ...JSON.parse(observation) };
}
for (const seconds of [20, 10, 0]) {
  const desktop = answer(signalFor([red]), { at: atSecond(seconds), enrollment: "3".repeat(32),
    device: "Desktop", impression: "green" });
  const expected = (seconds > 10 ? [desktop, mobile] : [mobile, desktop]).map(snapshot);
  const batches = [[green[0], mobile], [red, desktop]];
  for (const order of [batches, batches.toReversed()]) {
    const local = [], delivery = { missing: [mobile.operation, desktop.operation], waiting: [] };
    const receive = batch => local.push(...transfer.reconcile(local, [], delivery, batch, first, false));
    receive(order[0]);
    assert.deepEqual(activeBreaks(state(local)).answers, [snapshot(order[0][1])]);
    receive(order[1]);
    assert.deepEqual(delivery, { missing: [], waiting: [] });
    for (const correction of [[], [undoRed]]) {
      receive(correction);
      assert.deepEqual(activeBreaks(state(local)).answers, expected);
      receive([...order.flat(), ...correction].toReversed());
      assert.equal(local.length, 4 + correction.length);
      const { answers, active } = activeBreaks(state(local));
      assert.deepEqual(answers, expected);
      const evidence = [green[0], red, ...correction];
      assert.deepEqual(active, activeBreaks(state(evidence)).active);
      assert.deepEqual(signalFor(local), signalFor(evidence));
    }
  }
  const tomorrow = "2031-04-02";
  assert.deepEqual(visibleEdits([mobile, desktop], tomorrow), []);
  for (const edit of [mobile, desktop])
    assert.throws(() => transfer.reconcile([], [], { missing: [], waiting: [] }, [edit], tomorrow, false));
}

for (const limited of [false, true]) {
  const archive = { records: [{ ...saved, generation: "1".repeat(32), limited }], provisional: false };
  const restored = activeBreaks(state([]), archive);
  assert.equal(restored.answers.length, limited ? 0 : 1);
  assert.equal(restored.provisional, limited);
  assert.equal(activeBreaks(state([saved]), archive).answers.length, 1);
}
for (const change of [{ impression: "unknown" }, { device: "Other" }, { enrollment: "" },
    { at: "2031-04-02T00:01:00.000Z" }, { zone: "America/New_York" }, { extra: true }])
  assert.throws(() => readEdit(answer(initial, change)));
for (const change of [{ color: "unknown" }, { color: "blue" }, { provisional: 1 }, { names: [] },
    { names: ["x", "x"] }, { names: ["a\nb"] }, { names: ["x".repeat(65)] }, { more: -1 }])
  assert.throws(() => readEdit(answer({ ...initial, ...change })));

// Even the longest indicator labels must fit the existing sealed local record.
for (const char of ["界", '"', "\\"]) {
  const many = Array.from({ length: 10 }, (_, i) => event(i + char.repeat(63), "red", String(i)));
  const explanation = signalFor(many);
  const long = answer(explanation);
  assert.ok((Buffer.byteLength(long.intent) + 28) * 2 <= 4096);
  assert.ok(explanation.names.length >= 2 && explanation.names.length + explanation.more === 10);
  assert.deepEqual(activeBreaks(state([long])).answers[0].result, explanation);
}
console.log("Daily signal passed. Rules, corrections, gaps, skips, original comparisons and limited views.");
