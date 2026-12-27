import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

function run(group, fault, status, failure) {
  const child = spawnSync(process.execPath, ["--import", "./worker-fixture.mjs", "check.mjs",
    fault, "builder", "sdk", "bundle", group], { cwd: import.meta.dirname, encoding: "utf8", timeout: 5000 });
  assert.ifError(child.error);
  assert.doesNotMatch(child.stderr, /ReferenceError/);
  assert.equal(child.status, status, child.stderr);
  if (failure) assert.match(child.stderr, failure);
  const lines = ["Enrollment group started: " + group, "Scenario " + group, "Fixture closed", "Stopping service"];
  if (status === 0) lines.push("Enrollment group passed: " + group);
  if (status === 75) lines.push("Enrollment browser startup timeout: " + group + " Target.attachToTarget");
  assert.deepEqual(child.stdout.trim().split("\n"), lines);
}

test("focused workers finish only after scenario and cleanup succeed", () => {
  for (const group of ["android-limited", "android-full", "supplemental"]) run(group, "pass", 0);
  run("android-limited", "scenario", 1, /Scenario failed/);
  run("android-full", "cleanup", 1, /Cleanup failed/);
  run("android-limited", "stop", 1, /Docker stop failed/);
});

test("only a driver startup timeout followed by clean teardown exits 75", () => {
  run("peers", "startup", 75);
  run("android-limited", "startup", 75);
  run("android-full", "deadline", 1, /Target.createTarget: timeout/);
  run("android-limited", "startup-cleanup", 1, /Cleanup failed/);
});
