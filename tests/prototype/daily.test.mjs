import assert from "node:assert/strict";
import { test } from "node:test";
import DailyExample from "../../prototype/model.js";

function morning(prompt = "phone") {
  const app = new DailyExample({ color: "green", mode: "repeat", prompt });
  app.nextDay();
  app.open("phone");
  app.connect("away");
  return app;
}

test("capture before answering, reopen offline, retry at home and undo just the middle break", () => {
  const app = morning();
  assert.ok(app.asking);
  const a = app.record("break");
  assert.ok(app.asking);
  assert.equal(app.result, null);
  app.open("phone");
  assert.equal(app.asking, false);
  assert.equal(app.result, null);
  assert.deepEqual(app.pending, [a]);
  const b = app.record("break"), c = app.record("break");
  assert.equal(app.sync(), false);
  app.open("desktop");
  app.sync();
  assert.deepEqual(app.entries, []);
  app.open("phone");
  app.connect("home");
  assert.deepEqual(app.pending, [a, b, c]);
  app.sync();
  app.sync();
  assert.deepEqual(app.pending, []);
  app.connect("offline");
  app.open("desktop");
  app.sync();
  assert.deepEqual(app.entries, [a, b, c]);
  app.undo(b.id);
  app.sync();
  app.open("phone");
  assert.equal(app.sync(), false);
  assert.deepEqual(app.entries, [a, b, c]);
  app.connect("home");
  app.sync();
  app.sync();
  assert.deepEqual(app.entries, [a, c]);
  assert.equal(app.result, null);
});

test("comparison survives correction, reopening, skip and a blank new day", () => {
  const app = morning();
  const red = app.record("red");
  app.record("break");
  app.record("break");
  assert.equal(app.result, null);
  app.answer("green");
  assert.equal(app.result.color, "red");
  assert.match(app.result.reason, /Overload/);
  app.open("phone");
  assert.equal(app.asking, false);
  app.undo(red.id);
  assert.equal(app.result.color, "green");
  assert.equal(app.comparisons[0].result.color, "red");

  app.nextDay();
  app.open("phone");
  assert.ok(app.asking);
  assert.equal(app.result, null);
  app.record("red");
  app.record("break");
  app.reveal();
  app.open("phone");
  assert.equal(app.asking, false);
  assert.equal(app.result.color, "red");
  assert.deepEqual(app.comparisons, []);

  app.nextDay();
  app.open("phone");
  app.answer("green");
  app.record("break");
  assert.equal(app.result.color, "green");
  assert.equal(app.comparisons[0].result.color, "unknown");
  assert.equal(app.comparisons[0].result.provisional, true);
  app.record("yellow");
  assert.equal(app.result.color, "yellow");
});

test("disabled prompts, new selection and stale offline choice affect neither recording nor sync", () => {
  const app = morning();
  app.configure({ ...app.settings, prompt: "off" });
  assert.equal(app.asking, false);
  app.record("break");
  app.connect("home");
  app.sync();
  app.open("desktop");
  app.sync();
  app.nextDay();
  for (const name of ["phone", "desktop"]) {
    app.open(name);
    assert.equal(app.asking, false);
    assert.equal(app.result, null);
    app.record("break");
    app.sync();
  }
  app.configure({ ...app.settings, prompt: "phone" });
  app.sync();
  app.open("phone");
  app.sync();
  app.connect("offline");
  app.open("desktop");
  app.configure({ ...app.settings, prompt: "desktop" });
  app.sync();
  assert.match(app.handover, /Phone/);
  app.open("phone");
  assert.equal(app.settings.prompt, "phone");
  assert.equal(app.entries.length, 2);
  app.connect("home");
  app.sync();
  app.open("desktop");
  app.sync();
  assert.equal(app.handover, "");
  app.nextDay();
  app.open("desktop");
  assert.ok(app.asking);
  app.open("phone");
  assert.equal(app.asking, false);
  app.startCheck();
  assert.ok(app.asking);
});

for (const first of ["phone", "desktop"]) {
  test(`two answers remain distinct, ${first} syncs first`, () => {
    const app = morning("desktop");
    assert.equal(app.asking, false);
    app.startCheck();
    app.record("break");
    app.answer("yellow");
    app.open("desktop");
    assert.ok(app.asking);
    app.record("red");
    app.answer("green");
    const other = first === "phone" ? "desktop" : "phone";
    for (const name of [first, other, first, other]) {
      app.open(name);
      app.connect("home");
      app.sync();
      app.sync();
    }
    for (const name of [first, other]) {
      app.open(name);
      assert.equal(app.result.color, "red");
      assert.deepEqual(app.comparisons.map(c => [c.device, c.impression, c.result.color]),
        [["phone", "yellow", "green"], ["desktop", "green", "red"]]);
      assert.equal(app.comparisons[0].result.provisional, true);
    }
  });
}

test("a daily selection toggles without reinterpreting earlier repeats", () => {
  const app = morning();
  const original = app.record("break");
  app.configure({ ...app.settings, mode: "daily", color: "red" });
  app.record("break");
  app.reveal();
  assert.equal(app.result.color, "red");
  app.record("break");
  assert.deepEqual(app.entries, [original]);
  assert.equal(app.result.color, "green");
});

test("changing only the offline color cannot override a pending device switch", () => {
  const app = morning();
  app.open("desktop");
  app.configure({ ...app.settings, prompt: "desktop" });
  app.sync();
  app.open("phone");
  app.configure({ ...app.settings, color: "yellow" });
  app.connect("home");
  app.sync();
  app.open("desktop");
  app.sync();
  assert.deepEqual(app.settings, { color: "yellow", mode: "repeat", prompt: "desktop", activation: "hold" });
  app.configure(app.settings);
  assert.deepEqual(app.pending, []);
});

test("receiving another answer and retrying sync keep a manual check open", () => {
  const app = morning("desktop");
  app.open("desktop");
  app.answer("yellow");
  app.sync();
  app.open("phone");
  app.startCheck();
  app.record("break");
  app.connect("home");
  app.sync();
  app.sync();
  assert.ok(app.asking);
  assert.equal(app.result, null);
  app.answer("green");
  assert.equal(app.comparisons.length, 2);
});

test("concurrent daily selections represent one toggle, separate from a repeat", () => {
  const app = morning();
  const original = app.record("break");
  app.configure({ ...app.settings, mode: "daily" });
  app.connect("home");
  app.sync();
  app.connect("offline");
  app.record("break");
  app.open("desktop");
  app.sync();
  app.record("break");
  app.sync();
  app.open("phone");
  app.connect("home");
  app.sync();
  assert.equal(app.entries.length, 2);
  app.record("break");
  app.sync();
  app.open("desktop");
  app.sync();
  assert.deepEqual(app.entries, [original]);
});

test("ten choices preserve independent daily selections through offline retry and correction", () => {
  const app = morning();
  assert.equal(app.indicators.length, 10);
  const a = app.record("break");
  app.record("lunch");
  const sleep = app.record("sleep");
  app.record("lunch");
  assert.deepEqual(app.entries, [a, sleep]);
  assert.ok(app.asking);
  assert.equal(app.result, null);
  app.connect("home");
  app.sync();
  app.open("desktop");
  app.sync();
  app.record("lunch");
  app.undo(sleep.id);
  app.sync();
  app.open("phone");
  app.sync();
  app.sync();
  assert.deepEqual(app.entries.map(e => e.key), ["break", "lunch"]);
  app.configure({ ...app.settings, mode: "daily" });
  app.record("break");
  app.record("break");
  assert.deepEqual(app.entries.map(e => e.key), ["break", "lunch"]);
  app.reveal();
  assert.equal(app.result.color, "green");
});

test("hold is the default and tap follows the simulated account only after sync", () => {
  const app = morning();
  assert.equal(app.settings.activation, "hold");
  assert.deepEqual(app.indicators.map(i => i.mode), [...Array(6).fill("repeat"), ...Array(4).fill("daily")]);
  const pending = app.record("break");
  app.open("desktop");
  app.configure({ ...app.settings, activation: "tap" });
  app.sync();
  app.open("phone");
  assert.equal(app.settings.activation, "hold");
  assert.deepEqual(app.pending, [pending]);
  app.configure({ ...app.settings, color: "yellow" });
  app.connect("home");
  app.sync();
  app.sync();
  assert.equal(app.settings.activation, "tap");
  assert.equal(app.settings.color, "yellow");
  assert.equal(app.result, null);
  assert.deepEqual(app.entries, [pending]);
  app.open("desktop");
  app.sync();
  assert.equal(app.settings.activation, "tap");
  app.configure({ ...app.settings, activation: "hold" });
  app.sync();
  app.open("phone");
  app.sync();
  assert.equal(app.settings.activation, "hold");
  assert.deepEqual(app.entries, [pending]);
});
