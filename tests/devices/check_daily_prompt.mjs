import assert from "node:assert/strict";
import { activeBreaks, readEdit, visibleEdits } from "../../client/offline.ts";
import { indicators } from "./revision-client.mjs";

const { preferences, setPrompt, catalog, pendingPrompt, promptReceipt } = indicators;
const desktop = "a".repeat(32), phone = "b".repeat(32);
const pair = { desktop, target: phone, active: true };
const choice = (key, change, day = "2031-06-07") => ({
  operation: key.repeat(32),
  intent: JSON.stringify({ day, calendar: "zone-1", observation: JSON.stringify({ kind: "setting", change }) }),
});
const view = records => activeBreaks({ records, pending: 0 });
const initial = preferences([]).prompt;
assert.equal(initial.target, "off");
assert.throws(() => setPrompt(initial, "phone", { desktop, target: phone }, 10), "Approval is required");
assert.throws(() => setPrompt(initial, "off", pair, 10));
assert.throws(() => setPrompt(initial, "other", pair, 10));
const selected = choice("1", setPrompt(initial, "desktop", { desktop }, 10), "2031-06-06");
const mode = choice("2", { type: "activation", mode: "tap", rank: 20 });
const { prompt, recording } = preferences(view([selected, mode]).settings);
assert.equal(prompt.target, desktop);
assert.equal(recording.mode, "tap");
assert.deepEqual(visibleEdits([selected], "2031-06-07"), []);
const seed = [JSON.stringify(recording), JSON.stringify(prompt)];
assert.deepEqual(preferences([], seed), { prompt, recording });
assert.deepEqual(preferences([], seed.slice(0, 1)).prompt, initial, "Existing recording-only snapshots");
assert.deepEqual(preferences([], seed.slice(1)).prompt, prompt);
assert.throws(() => preferences([], [...seed, seed[1]]));
assert.throws(() => preferences([], [JSON.stringify({ ...prompt, operation: "invalid" })]));
for (const change of [{ target: "phone", rank: 10 }, { target: desktop, rank: -1 }, { target: null, rank: 1 }])
  assert.throws(() => readEdit(choice("3", { type: "prompt", ...change })));

// A phone with an earlier clock can replace the verified selection. A
// concurrent disable wins the tie by operation, independent of delivery.
const next = choice("3", setPrompt(prompt, "phone", pair, 9));
const disabled = choice("4", setPrompt(prompt, "off", pair, 9));
assert.equal(preferences(view([next]).settings, seed).prompt.target, phone);
for (const edits of [[next, disabled], [disabled, next, disabled, mode], [disabled, selected]]) {
  const { settings, active, skipped, answers } = view(edits);
  const result = preferences(settings, seed);
  assert.equal(result.prompt.target, "off");
  assert.equal(result.prompt.rank, 11);
  assert.deepEqual(result.recording, recording);
  assert.deepEqual(catalog(settings), []);
  assert.deepEqual([active, skipped, answers], [[], [], []]);
  assert.deepEqual(preferences(view([next]).settings, [JSON.stringify(result.prompt)]).prompt, result.prompt);
}
assert.deepEqual(preferences([]).prompt, initial, "A separate account keeps its default");
// The phone only knows the previous selection from its limited approval.
const mobile = { ...pair, applicant: true };
const change = choice("5", setPrompt(prompt, "phone", mobile, 30));
const pending = view([change]).settings;
const switched = preferences(pending, seed).prompt;
assert.equal(change.intent.includes(desktop), true, "Request confirmation from the previous device");
assert.ok(pendingPrompt(pending, switched, desktop));
assert.ok(!pendingPrompt(pending, switched, phone));
assert.equal(promptReceipt(pending, phone), undefined, "A sender cannot confirm its own switch");
const receipt = promptReceipt(pending, desktop);
assert.deepEqual(receipt, { day: "2031-06-07", calendar: "zone-1",
  observation: JSON.stringify({ kind: "setting", change: {
    type: "prompt-received", prompt: change.operation, enrollment: desktop,
  } }) });
const seen = { operation: "6".repeat(32), intent: JSON.stringify(receipt) };
const wrong = choice("7", { type: "prompt-received", prompt: change.operation, enrollment: phone });
assert.ok(pendingPrompt(view([change, wrong]).settings, switched, desktop));
assert.throws(() => readEdit(choice("7", { type: "prompt-received", prompt: "bad", enrollment: phone })));
assert.throws(() => readEdit(choice("7", { type: "prompt", rank: 1, target: phone, notify: "bad" })));
for (const records of [[change, seen], [seen, change, seen, mode]]) {
  const { settings, active, answers, skipped } = view(records);
  assert.ok(!pendingPrompt(settings, switched, desktop));
  assert.equal(promptReceipt(settings, desktop), undefined, "Replayed delivery cannot queue another confirmation");
  assert.deepEqual(preferences(settings, seed), { prompt: switched, recording });
  assert.deepEqual([catalog(settings), active, answers, skipped], [[], [], [], []]);
}
// A stale confirmation for the same target must not end a later handover.
const back = choice("8", setPrompt(switched, "desktop", mobile, 31, pending));
const again = choice("9", setPrompt(preferences(view([back]).settings).prompt, "phone", mobile, 32));
const repeated = view([seen, again, change, back]).settings;
assert.ok(pendingPrompt(repeated, preferences(repeated).prompt, desktop));
assert.equal(JSON.parse(promptReceipt(repeated, desktop).observation).change.prompt, again.operation);
const off = choice("a", setPrompt(switched, "off", mobile, 33, pending));
const transition = view([change, off]).settings;
assert.ok(pendingPrompt(transition, preferences(transition).prompt, desktop), "Disabling must retain the warning");
assert.equal(promptReceipt(view([selected]).settings, phone), undefined, "No request on an earlier unpaired setting");
assert.equal(promptReceipt(view([change, disabled, again]).settings, "c".repeat(32)), undefined);
console.log("Prompt handover, exact peer confirmation, switchback, disabling and replay passed.");
console.log("Daily prompt selection, limited approval, replay and independent recording preference passed.");
