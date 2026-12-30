import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { run } from "./docker.mjs";

// Use a real child with synthetic output and no connection to Docker.
const child = script => (command, args, options) => {
  assert.equal(command, "docker");
  return spawnSync(process.execPath, ["-e", script], options);
};

test("the complete home audit includes rows beyond the first MiB", () => {
  const rows = run(["exec"], null, false, child('process.stdout.write("x".repeat(2 ** 21) + "last row")'));
  assert.ok(rows.endsWith("last row"));
  assert.equal(rows.length, 2 ** 21 + 8);
});

test("an unsuccessful home audit never returns partial data or prints either stream", () => {
  const fail = child('console.log("synthetic row"); console.error("synthetic log"); process.exitCode = 1');
  assert.throws(() => run(["exec", "synthetic argument"], "synthetic input", true, fail),
    { message: "Home fixture Docker command failed: exec (1)" });
  const overflow = child('process.stdout.write("x".repeat(9 * 1024 * 1024))');
  assert.throws(() => run(["exec"], null, false, overflow),
    { message: "Home fixture Docker command failed: exec (ENOBUFS)" });
});
