import assert from "node:assert/strict";
import test from "node:test";
import { withForwarding, withTab } from "./android.mjs";

// Model unrelated rules on the same authorized test device. Never contact adb here.
function device(failure) {
  const rules = { forward: new Set(["tcp:1001"]), reverse: new Set(["tcp:1002"]) };
  function adb(direction, action, port) {
    const active = rules[direction];
    if (action === "--list") return [...active].map(rule => "test " + rule + " other").join("\n");
    if (action === "--remove") {
      if (failure === direction) throw Error("Failed removal");
      assert.ok(active.delete(port));
      return "";
    }
    if (failure === "setup" && direction === "reverse") throw Error("Could not forward");
    assert.equal(action, "--no-rebind");
    assert.equal(port, "tcp:0");
    const assigned = direction === "forward" ? "2001" : "2002";
    active.add("tcp:" + assigned);
    return assigned;
  }
  return { rules, adb };
}

test("release only owned Android rules after success, setup failure or interruption", async () => {
  for (const fault of ["success", "setup", "interrupted"]) {
    const { rules, adb } = device(fault);
    const run = withForwarding(adb, 8080, async (debug, origin) => {
      assert.equal(debug, "http://127.0.0.1:2001");
      assert.equal(origin, "http://127.0.0.1:2002");
      if (fault === "interrupted") throw Error("Interrupted");
      return "complete";
    });
    if (fault === "success") assert.equal(await run, "complete");
    else await assert.rejects(run, fault === "setup" ? /Could not forward/ : /Interrupted/);
    assert.deepEqual(rules, device().rules);
  }
});

test("a failed reverse removal still releases the debugging port and fails the role", async () => {
  const { rules, adb } = device("reverse");
  await assert.rejects(withForwarding(adb, 8080, async () => {}), /Failed removal/);
  assert.deepEqual(rules.forward, device().rules.forward);
});

test("a disconnected device preserves the scenario error as well as the failed cleanup", async () => {
  const { adb } = device("forward");
  await assert.rejects(withForwarding(adb, 8080, async () => { throw Error("Scenario failed"); }),
    error => error.suppressed?.message === "Scenario failed" && error.error?.message === "Failed removal");
});

test("a failed first lookup closes only the new Android tab by its exact URL", async t => {
  const url = "http://127.0.0.1:2002/test";
  const tabs = [{ type: "page", id: "other", url }];
  const opened = (...args) => {
    assert.ok(args.includes(url));
    tabs.push({ type: "page", id: "own", url });
  };
  let first = true;
  t.mock.method(globalThis, "fetch", async address => {
    const path = new URL(address).pathname;
    if (path === "/json/list" && tabs.length === 2 && first) {
      first = false;
      throw Error("Lookup interrupted");
    }
    if (path === "/json/close/own") tabs.pop();
    return Response.json(tabs);
  });
  await assert.rejects(withTab("http://127.0.0.1:2001", url, assert.fail, opened), /Lookup interrupted/);
  assert.equal(first, false);
  assert.deepEqual(tabs.map(tab => tab.id), ["other"]);
});
