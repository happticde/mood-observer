import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { visitDesktop } from "./together.mjs";
import { withPhone } from "./android.mjs";

const browser = "/devtools/browser/00000000-0000-4000-8000-000000000001";

function sockets(t, reply, steps, closed) {
  const original = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  globalThis.WebSocket = class extends EventTarget {
    constructor(url) {
      super();
      this.path = new URL(url).pathname;
      queueMicrotask(() => this.dispatchEvent(new Event("open")));
    }
    send(data) {
      const { id, method } = JSON.parse(data);
      const answer = message => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
      if (method !== "Browser.close") {
        return answer({ id, result: method === "Runtime.evaluate" ? { result: { value: true } } : {} });
      }
      steps.push(this.path === browser ? "browser close" : "page close");
      if (reply === "silent") return;
      if (reply === "unsent") throw Error("Cannot send");
      if (reply === "disconnect") return this.dispatchEvent(new Event("close"));
      if (reply === "error") return answer({ id, error: { message: "private diagnostic" } });
      if (reply === "wrong") return answer({ id: id + 1, result: {} });
      if (reply === "empty") return answer({ id });
      answer({ id, result: {} });
    }
    close() { closed.push(this.path); }
  };
}

function fixture(t, { reply = "ok", primary, exit, setup = true } = {}) {
  const steps = [], closed = [];
  sockets(t, reply, steps, closed);
  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async () => ({ ok: setup, json: async () => ({ id: "page" }) }));
  const host = {
    async call(name) {
      steps.push(name);
      if (name === "desktop-launch") return browser;
      if (exit) throw exit;
    },
    async tunnel(name, run) {
      assert.equal(name, "desktop");
      return run("http://127.0.0.1:1234");
    },
  };
  const run = () => visitDesktop({ origin: "http://127.0.0.1:1235" }, host, async () => {
    steps.push("visit");
    if (primary) throw primary;
  });
  return { steps, closed, run };
}

test("close the launched browser independently and confirm exit before returning", async t => {
  const { run, steps, closed } = fixture(t);
  await run();
  assert.deepEqual(steps, ["desktop-launch", "visit", "browser close", "desktop-exit"]);
  assert.deepEqual(closed, ["/devtools/page/page", browser]);
});

test("failed tab creation still closes Chrome and checks its process", async t => {
  const { run, steps } = fixture(t, { setup: false });
  await assert.rejects(run, /Cannot open the desktop test tab/);
  assert.deepEqual(steps, ["desktop-launch", "browser close", "desktop-exit"]);
});

test("keep the original error when both shutdown checks fail", async t => {
  const primary = Error("Synthetic visit failure"), exit = Error("Missing process exit");
  const { run, steps } = fixture(t, { primary, reply: "error", exit });
  await assert.rejects(run, error => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors.length, 3);
    assert.equal(error.errors[0], primary);
    assert.match(error.errors[1].message, /Browser.close/);
    assert.doesNotMatch(error.errors[1].message, /private diagnostic/);
    assert.equal(error.errors[2], exit);
    return true;
  });
  assert.deepEqual(steps, ["desktop-launch", "visit", "browser close", "desktop-exit"]);
});

test("a successful reply cannot replace a missing process exit", async t => {
  const exit = Error("Missing process exit");
  const { run } = fixture(t, { exit });
  await assert.rejects(run, error => error === exit);
});

test("a timeout after a failed visit retains both failures despite a clean exit", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const primary = Error("Synthetic visit failure");
  const { run, steps } = fixture(t, { primary, reply: "silent" });
  const rejected = assert.rejects(run, error => {
    assert.equal(error.errors[0], primary);
    assert.equal(error.errors[1].message, "Browser.close: timeout");
    return true;
  });
  await setImmediate();
  t.mock.timers.tick(15000);
  await rejected;
  assert.equal(steps.at(-1), "desktop-exit");
});

test("an unsent close and a still-running browser both fail the visit", async t => {
  const exit = Error("Desktop Chrome exit timed out");
  const { run } = fixture(t, { reply: "unsent", exit });
  await assert.rejects(run, error => {
    assert.equal(error.errors[0].message, "Browser.close: send failed");
    assert.equal(error.errors[1], exit);
    return true;
  });
});

test("a failed cleanup between visits keeps the desktop shutdown failure", async t => {
  sockets(t, "ok", [], []);
  t.mock.method(console, "log", () => {});
  const tabs = [];
  const primary = Error("Browser.close: timeout"), cleanup = Error("Synthetic cleanup failure");
  let launches = 0;
  const host = {
    tunnel: (_, run) => run("http://127.0.0.1:1234"),
    async call(name, url) {
      if (name === "android-launch" && ++launches === 2) throw cleanup;
      if (name === "android-open") tabs.push({ id: "test", type: "page", url });
    },
  };
  t.mock.method(globalThis, "fetch", async address => {
    const path = new URL(address).pathname;
    if (path === "/json/version") return Response.json({ "Android-Package": "com.android.chrome", Browser: "Chrome/1.0" });
    if (path === "/json/close/test") tabs.pop();
    return Response.json(tabs);
  });
  await assert.rejects(withPhone({ origin: "http://127.0.0.1:1235" }, host, async visit => {
    await visit("first", async () => {});
    throw primary;
  }), error => error.suppressed === primary && error.error === cleanup);
  assert.equal(launches, 2);
  assert.deepEqual(tabs, []);
});

for (const reply of ["disconnect", "error", "wrong", "empty", "silent"]) {
  test("clean exit cannot replace a valid Browser.close reply: " + reply, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { run, steps, closed } = fixture(t, { reply });
    const rejected = assert.rejects(run, error => {
      assert.match(error.message, /Browser\.close/);
      assert.equal(error.message.endsWith("timeout"), reply === "silent");
      return true;
    });
    await setImmediate();
    if (reply === "silent") assert.ok(!steps.includes("desktop-exit"));
    t.mock.timers.tick(15000);
    await rejected;
    assert.deepEqual(steps, ["desktop-launch", "visit", "browser close", "desktop-exit"]);
    assert.deepEqual(closed, ["/devtools/page/page", browser]);
  });
}
