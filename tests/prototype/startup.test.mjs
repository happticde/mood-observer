import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { BrowserStartupTimeout } from "../interop/chrome.mjs";
import { runPrototype } from "./startup.mjs";

for (const method of ["Target.createTarget", "Target.attachToTarget"]) {
  test(`one ${method} deadline gets a fresh profile after cleanup`, async t => {
    const warning = t.mock.method(console, "warn", () => {});
    const profiles = [];
    await runPrototype(async profile => {
      assert.ok(existsSync(profile));
      profiles.push(profile);
      if (profiles.length === 1) throw new BrowserStartupTimeout(method);
      assert.notEqual(profile, profiles[0]);
      assert.ok(!existsSync(profiles[0]));
    });
    assert.equal(profiles.length, 2);
    assert.ok(!existsSync(profiles[1]));
    assert.equal(warning.mock.callCount(), 1);
    assert.ok(warning.mock.calls[0].arguments[0].includes(method));
  });
}

test("a second startup deadline fails the prototype and removes both profiles", async t => {
  t.mock.method(console, "warn", () => {});
  const profiles = [];
  const second = new BrowserStartupTimeout("Target.attachToTarget");
  await assert.rejects(runPrototype(async profile => {
    profiles.push(profile);
    if (profiles.length === 1) throw new BrowserStartupTimeout("Target.createTarget");
    if (profiles.length === 2) throw second;
    assert.fail("Unexpected third attempt");
  }), error => error === second);
  assert.equal(profiles.length, 2);
  assert.ok(!profiles.some(existsSync));
});

test("protocol, navigation, assertion and shutdown errors fail immediately", async () => {
  for (const failure of [
    Error("Target.createTarget: timeout"), Error("Page.navigate: timeout"),
    new assert.AssertionError({ message: "Expected visible control" }),
    Error("Chrome did not shut down cleanly"),
  ]) {
    const profiles = [];
    await assert.rejects(runPrototype(async profile => {
      profiles.push(profile);
      throw failure;
    }), error => error === failure);
    assert.equal(profiles.length, 1);
    assert.ok(!existsSync(profiles[0]));
  }
});
