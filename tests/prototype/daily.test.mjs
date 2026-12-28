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

for (const choice of ["answer", "skip"]) {
  test(`only today's explicit ${choice} reveals the result, including after sync with prompts off`, () => {
    const app = morning("off");
    app.record("red");
    app.open("phone");
    app.connect("home");
    app.sync();
    assert.equal(app.result, null);
    app.open("desktop");
    app.sync();
    assert.equal(app.result, null);
    assert.equal(app.asking, false);
    app.connect("offline");
    if (choice === "answer") {
      app.startCheck();
      app.answer("green");
    } else {
      app.skip();
      app.skip();
    }
    assert.equal(app.result.color, "red");
    assert.equal(app.pending.length, 1);
    assert.equal(app.pending[0].kind, choice);
    app.open("phone");
    app.sync();
    assert.equal(app.result, null);
    app.open("desktop");
    assert.equal(app.result.color, "red");
    app.connect("home");
    app.sync();
    app.open("phone");
    assert.equal(app.result, null);
    app.sync();
    app.sync();
    assert.equal(app.result.color, "red");
    assert.equal(app.comparisons.length, choice === "answer" ? 1 : 0);
    assert.equal(app.entries.length, 1);
    app.nextDay();
    for (const device of ["phone", "desktop"]) {
      app.open(device);
      app.sync();
      assert.equal(app.result, null);
      assert.deepEqual(app.comparisons, []);
    }
  });
}

test("an empty answer, disabling the prompt and yesterday's late skip cannot reveal today's signal", () => {
  const app = morning();
  app.skip();
  app.nextDay();
  app.open("desktop");
  app.record("red");
  app.sync();
  app.open("phone");
  assert.ok(app.asking);
  app.answer("");
  assert.ok(app.asking);
  assert.deepEqual(app.comparisons, []);
  app.configure({ ...app.settings, prompt: "off" });
  assert.equal(app.asking, false);
  assert.equal(app.result, null);
  app.connect("home");
  app.sync();
  assert.equal(app.result, null);
  app.open("desktop");
  app.sync();
  assert.equal(app.result, null);
  app.skip();
  assert.equal(app.result.color, "red");
});

test("a skip reaches the prompt device without interrupting a manual check or inventing an answer", () => {
  const app = morning("desktop");
  app.skip();
  app.connect("home");
  app.sync();
  app.open("desktop");
  assert.ok(app.asking);
  assert.equal(app.result, null);
  app.sync();
  assert.equal(app.asking, false);
  assert.equal(app.result.color, "unknown");
  assert.deepEqual(app.comparisons, []);
  app.startCheck();
  app.sync();
  assert.ok(app.asking);
  assert.equal(app.result, null);
  app.answer("yellow");
  assert.equal(app.comparisons.length, 1);
  assert.equal(app.comparisons[0].impression, "yellow");
  assert.equal(app.result.color, "unknown");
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
  app.skip();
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

for (const target of ["desktop", "phone"]) {
  const previous = target === "desktop" ? "phone" : "desktop";
  test(`switching back to ${target} warns even before learning the other device received the last choice`, () => {
    const app = new DailyExample({ color: "green", mode: "repeat", prompt: "off" });
    app.open(target);
    app.configure({ ...app.settings, prompt: previous });
    app.sync();
    app.open(previous);
    app.sync();
    assert.ok(app.asking);
    app.connect("offline");
    app.open(target);
    app.configure({ ...app.settings, prompt: target });
    assert.ok(app.asking);
    assert.match(app.handover, previous === "phone" ? /Phone may still ask/ : /Desktop may still ask/);
    app.sync();
    assert.match(app.handover, /may still ask/);
    app.open(previous);
    app.connect("home");
    app.sync();
    app.open(target);
    app.sync();
    assert.equal(app.handover, "");
  });

  test(`switching to ${target} asks now and warns until the old device acknowledges the choice`, () => {
    const app = new DailyExample({ color: "green", mode: "repeat", prompt: previous });
    app.open(previous);
    app.connect("offline");
    app.nextDay();
    app.open(target);
    assert.equal(app.asking, false);
    app.configure({ ...app.settings, prompt: target });
    assert.ok(app.asking);
    const warning = previous === "phone" ? /Phone may still ask.*sync/i : /Desktop may still ask.*sync/i;
    assert.match(app.handover, warning);
    const entry = app.record("break");
    assert.equal(app.result, null);
    app.sync();
    app.sync();
    assert.ok(app.asking);
    assert.match(app.handover, warning);
    app.open(previous);
    assert.ok(app.asking);
    assert.equal(app.settings.prompt, previous);
    assert.equal(app.sync(), false);
    app.connect("home");
    app.sync();
    assert.equal(app.asking, false);
    assert.equal(app.settings.prompt, target);
    assert.deepEqual(app.entries, [entry]);
    app.open(target);
    assert.match(app.handover, warning);
    app.sync();
    assert.equal(app.handover, "");
    assert.equal(app.asking, false);
    assert.equal(app.result, null);
    app.nextDay();
    app.open(previous);
    assert.equal(app.asking, false);
    app.open(target);
    assert.ok(app.asking);
  });
}

test("switching devices respects today's known answer or skip", () => {
  for (const choice of ["answer", "skip"]) {
    const app = morning();
    if (choice === "answer") app.answer("green");
    else app.skip();
    app.connect("home");
    app.sync();
    app.open("desktop");
    app.sync();
    const result = app.result;
    app.configure({ ...app.settings, prompt: "desktop" });
    assert.equal(app.asking, false);
    assert.deepEqual(app.result, result);
    assert.match(app.handover, /Phone may still ask/);
    app.sync();
    assert.equal(app.asking, false);
    assert.deepEqual(app.result, result);
    assert.equal(app.comparisons.length, choice === "answer" ? 1 : 0);
  }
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
  test(`show the latest impression first with its original signal, ${first} syncs first`, () => {
    const app = morning("desktop");
    assert.equal(app.asking, false);
    app.startCheck();
    app.record("break");
    app.answer("yellow");
    app.open("desktop");
    assert.ok(app.asking);
    const red = app.record("red");
    app.answer("green");
    const other = first === "phone" ? "desktop" : "phone";
    for (const name of [first, other, first, other]) {
      app.open(name);
      app.connect("home");
      app.sync();
      app.sync();
    }
    const expected = [
      ["08:45", "desktop", "green", "red", false],
      ["08:15", "phone", "yellow", "green", true],
    ];
    const comparisons = () => app.comparisons.map(c =>
      [c.time, c.device, c.impression, c.result.color, c.result.provisional]);
    for (const name of [first, other]) {
      app.open(name);
      assert.equal(app.result.color, "red");
      assert.deepEqual(comparisons(), expected);
    }
    app.undo(red.id);
    app.sync();
    for (const name of [first, other]) {
      app.open(name);
      app.sync();
      assert.equal(app.result.color, "green");
      assert.deepEqual(comparisons(), expected);
      assert.match(app.comparisons[0].result.reason, /Overload/);
      assert.match(app.comparisons[1].result.reason, /Short break/);
    }
  });
}

test("two answers in the same simulated minute keep capture order, latest first", () => {
  const app = morning();
  app.minutes = 1439;
  app.answer("yellow");
  app.open("desktop");
  app.startCheck();
  app.answer("green");
  for (const device of ["desktop", "phone", "desktop"]) {
    app.open(device);
    app.connect("home");
    app.sync();
  }
  for (const device of ["phone", "desktop"]) {
    app.open(device);
    assert.deepEqual(app.comparisons.map(c => [c.time, c.device]),
      [["23:59", "desktop"], ["23:59", "phone"]]);
  }
});

test("a daily selection toggles without reinterpreting earlier repeats", () => {
  const app = morning();
  const original = app.record("break");
  app.configure({ ...app.settings, mode: "daily", color: "red" });
  app.record("break");
  app.skip();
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
  app.skip();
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

test("favorites travel both ways at home without adding observations or revealing a signal", () => {
  const app = morning();
  const entry = app.record("break");
  app.toggleFavorite("walk");
  assert.ok(app.asking);
  assert.equal(app.result, null);
  assert.equal(app.sync(), false);
  app.open("phone");
  assert.deepEqual(app.favorites, ["walk", "break", "lunch"]);
  assert.deepEqual(app.entries, [entry]);
  assert.equal(app.pending.length, 2);
  app.open("desktop");
  app.sync();
  assert.deepEqual(app.favorites, ["break", "lunch"]);
  app.open("phone");
  app.connect("home");
  app.sync();
  app.open("desktop");
  assert.deepEqual(app.favorites, ["break", "lunch"]);
  app.sync();
  assert.deepEqual(app.favorites, ["walk", "break", "lunch"]);
  app.toggleFavorite("walk");
  app.toggleFavorite("sleep");
  app.sync();
  app.sync();
  app.open("phone");
  app.sync();
  assert.deepEqual(app.entries, [entry]);
  assert.equal(app.result, null);
  assert.deepEqual(app.pending, []);
  app.nextDay();
  for (const device of ["phone", "desktop"]) {
    app.open(device);
    assert.deepEqual(app.favorites, ["sleep", "break", "lunch"]);
    assert.deepEqual(app.entries, []);
  }
});

test("offline star changes merge per indicator in either sync order", () => {
  for (const first of ["phone", "desktop"]) {
    const app = morning();
    app.toggleFavorite("break");
    app.toggleFavorite("walk");
    app.toggleFavorite("sleep");
    app.open("desktop");
    app.connect("offline");
    app.toggleFavorite("lunch");
    app.toggleFavorite("walk");
    app.toggleFavorite("stretch");
    app.configure({ ...app.settings, activation: "tap" });
    const second = first === "phone" ? "desktop" : "phone";
    app.open(first);
    app.connect("home");
    app.sync();
    for (const device of [second, first, second]) {
      app.open(device);
      app.connect("home");
      app.sync();
      assert.deepEqual(app.favorites, ["stretch", "walk", "sleep"]);
      assert.equal(app.settings.activation, "tap");
      assert.deepEqual(app.entries, []);
      assert.deepEqual(app.comparisons, []);
      assert.deepEqual(app.pending, []);
    }
  }
});
