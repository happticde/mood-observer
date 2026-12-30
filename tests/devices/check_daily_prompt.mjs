import assert from "node:assert/strict";
import { activeBreaks, readEdit, visibleEdits } from "../../client/offline.ts";
import { indicators } from "./revision-client.mjs";

const { preferences, setPrompt, catalog } = indicators;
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
console.log("Daily prompt selection, limited approval, replay and independent recording preference passed.");
