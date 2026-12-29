import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { basename, dirname } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { run as runGroups } from "./parallel-enrollment.mjs";
import { expectedResults, matchesResult } from "./enrollment-results.mjs";

const run = (args, launch, snapshot = () => "same inputs") =>
  runGroups(args, launch, bundle => assert.equal(bundle, "test bundle"), snapshot);
const matrix = ["--matrix", "test bundle"];
const focus = group => ["--focused", "test bundle", group];
const output = () => console.log.mock.calls.map(call => call.arguments.join(" ")).join("\n");
// Use two existing executables for the preflight. The fixture never launches either one.
const chrome = process.execPath, brave = "/bin/sh";

// Keep simulated results out of the acceptance log.
test.beforeEach(t => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const original = process.env;
  process.env = { ...original, CHROME_BIN: chrome, BRAVE_BIN: brave, PAIRING_RECOVERY: "1" };
  t.after(() => { process.env = original; });
});

function fixture(faults = {}) {
  const started = [], finished = [], variants = [], drained = [];
  let active = 0, peak = 0;
  function launch(command, args, options) {
    const group = args.at(-1);
    assert.equal(command, "sh");
    assert.equal(options.detached, true);
    assert.equal(args[0], "tests/postgres/check-isolation.sh");
    assert.deepEqual(args.slice(2, -1), ["--enrollment-group", "test bundle"]);
    const recovery = options.env.PAIRING_RECOVERY;
    const fault = faults[started.length];
    variants.push([args[1], options.env.CHROME_BIN, recovery, group]);
    drained.push(finished.length);
    started.push(group);
    if (fault === "throw") throw Error("Could not start worker");
    peak = Math.max(peak, ++active);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    setImmediate(() => {
      const results = expectedResults(group, recovery === "1")
        .map(line => line.replace("<ms>", "132").replace("<bytes>", "11469"));
      const marker = "Enrollment group passed: " + group;
      const timeout = "Enrollment browser startup timeout: " + group + " Target.attachToTarget";
      const lines = [...results, marker];
      let code = 0;
      switch (fault) {
        case "timeout": case "cleanup": case "bad prefix": case "wrong timeout":
          lines.splice(1, lines.length, fault === "wrong timeout" ? timeout + " extra" : timeout);
          if (fault === "bad prefix") lines[0] = "unexpected";
          code = fault === "cleanup" ? 1 : 75;
          break;
        case "create":
          lines.splice(0, lines.length, timeout.replace("attachToTarget", "createTarget"));
          code = 75;
          break;
        case "late": lines[lines.length - 1] = timeout; code = 75; break;
        case "code only": code = 75; break;
        case "exit": code = 1; break;
        case "signal": code = null; break;
        case "missing": lines.pop(); break;
        case "wrong": lines[lines.length - 1] = "Enrollment group passed: other"; break;
        case "duplicate": lines.push(marker); break;
        case "mixed": lines.push(timeout); code = 75; break;
        case "gap": lines.shift(); break;
        case "replay": lines[1] = lines[0]; break;
        case "order": lines.reverse(); break;
        case "wrong upgrade": lines[2] = expectedResults("core", recovery !== "1")[2]; break;
        case "interrupt": process.emit("SIGTERM"); break;
      }
      child.stdout.write("Building fixture\nEnrollment group started: " + group + "\n");
      child.stdout.write(lines.join("\n") + "\n");
      child.stdout.end();
      child.stderr.end();
      active--;
      finished.push(group);
      if (fault === "spawn") child.emit("error", new Error("Cannot launch"));
      child.emit("close", code);
    });
    return child;
  }
  return { launch, started, finished, variants, drained, peak: () => peak };
}

test("focused adapters run just the requested group on 18 and require every result and a clean exit", async () => {
  for (const [group, count] of [["core", 27], ["sync", 8], ["history", 7], ["supplemental", 2],
    ["android-limited", 17], ["android-full", 12]]) {
    const attempt = fixture();
    assert.equal(await run(focus(group), attempt.launch), 0, group);
    assert.deepEqual(attempt.variants, [["18", chrome, "1", group]]);
    assert.equal(expectedResults(group).length, count);
    assert.ok(output().endsWith(`(1/1 groups, ${count}/${count} results)`));
    for (const fault of ["gap", "order", "replay", "missing", "exit", "cleanup", "timeout", "late", "interrupt"]) {
      const failed = fixture([fault]);
      assert.equal(await run(focus(group), failed.launch), 1);
      assert.deepEqual(failed.started, [group]);
      assert.deepEqual(failed.finished, [group]);
    }
  }
  const invalid = fixture();
  assert.equal(await run(focus("other"), invalid.launch), 2);
  assert.deepEqual(invalid.started, []);
});

const groups = ["core", "sync", "history", "peers"];

test("each group runs once within the worker limit", async () => {
  for (const jobs of [[], ["1"], ["2"], ["3"]]) {
    const f = fixture();
    assert.equal(await run(["18", "test bundle", ...jobs], f.launch), 0);
    assert.equal(f.peak(), Number(jobs[0] ?? 4));
    assert.deepEqual(f.started, groups);
    assert.ok(f.variants.every(([major]) => major === "18"));
  }
});

test("the matrix covers all four variants under one limit and overrides inherited recovery mode", async () => {
  const f = fixture();
  assert.equal(await run([...matrix, "3"], f.launch), 0);
  assert.equal(f.peak(), 3);
  assert.deepEqual(f.variants, [
    ["18", brave, "0"], ["17", chrome, "0"], ["18", chrome, "0"], ["18", chrome, "1"],
  ].flatMap(variant => groups.map(group => [...variant, group])));
  assert.match(output(), /passed on first attempt .*16\/16 groups, 176\/176 results/);
  const failed = fixture({ 0: "missing" });
  assert.equal(await run(matrix, failed.launch), 1);
  assert.equal(failed.finished.length, 16);
});

test("the matrix rejects duplicate browser paths, PATH aliases and missing executables before launch", async () => {
  process.env.PATH = dirname(chrome);
  process.env.CHROME_BIN = basename(chrome);
  process.env.BRAVE_BIN = chrome;
  await assert.rejects(run(matrix, assert.fail), /distinct/);
  delete process.env.CHROME_BIN;
  process.env.BRAVE_BIN = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  await assert.rejects(run(matrix, assert.fail), /distinct/);
  process.env.CHROME_BIN = chrome;
  process.env.BRAVE_BIN = "missing-browser-fixture";
  await assert.rejects(run(matrix, assert.fail), /executable/);
});

test("a missing marker, failure or signal fails the complete run without retry", async () => {
  for (const fault of ["missing", "wrong", "exit", "signal", "spawn", "timeout"]) {
    const f = fixture({ 0: fault });
    assert.equal(await run(["18", "test bundle", "2"], f.launch), 1);
    assert.equal(f.started.length, 4);
  }
});

test("the 15 successful groups survive one fresh Brave core attempt", async () => {
  const f = fixture({ 0: "timeout" });
  assert.equal(await run(matrix, f.launch), 0);
  assert.equal(f.finished.length, 17);
  assert.equal(f.drained[16], 16);
  assert.deepEqual(f.variants[16], f.variants[0]);
  assert.equal(f.peak(), 4);
  assert.match(output(), /\[brave-18\/core\] Failed in .* at .*Z/);
  assert.match(output(), /\[brave-18\/core retry\] Passed in .* at .*Z/);
  assert.match(output(), /Original startup failures: brave-18\/core Target.attachToTarget/);
  assert.match(output(), /passed after retry .*16\/16 groups, 176\/176 results/);
});

test("independent failures retry only the exact variants and respect a single slot", async () => {
  const f = fixture({ 2: "create", 12: "timeout" });
  assert.equal(await run([...matrix, "1"], f.launch), 0);
  assert.deepEqual(f.variants.slice(16), [f.variants[2], f.variants[12]]);
  assert.equal(f.peak(), 1);
});

test("the final foreign-account visit still needs a successful browser and cleanup", async () => {
  const f = fixture({ 3: "late" });
  assert.equal(await run(matrix, f.launch), 0);
  assert.equal(f.finished.length, 17);
  assert.deepEqual(f.variants[16], f.variants[3]);
  assert.match(output(), /passed after retry .*176\/176 results/);
});

test("a synchronous launch failure drains the other workers and blocks the retry", async () => {
  const f = fixture({ 0: "throw", 1: "timeout" });
  assert.equal(await run(matrix, f.launch), 1);
  assert.equal(f.started.length, 16);
  assert.equal(f.finished.length, 15);
});

test("an invalid retry, second timeout or interruption never triggers a third attempt", async () => {
  for (const fault of ["timeout", "exit", "missing", "gap", "interrupt"]) {
    const f = fixture({ 0: "timeout", 16: fault });
    assert.equal(await run(matrix, f.launch), 1, fault);
    assert.equal(f.finished.length, 17);
    assert.match(output().split("\n").at(-1), /Enrollment failed/);
  }
});

test("a timeout cannot cover a failed check, wrong evidence or repeated browser failure", async () => {
  for (const fault of ["exit", "signal", "spawn", "cleanup", "bad prefix", "code only", "wrong timeout",
    "mixed", "missing", "wrong", "duplicate", "gap", "replay", "order", "wrong upgrade", "timeout"]) {
    const f = fixture({ 0: "timeout", 1: fault });
    assert.equal(await run(matrix, f.launch), 1, fault);
    assert.equal(f.started.length, 16, fault);
  }
  const f = fixture({ 12: "wrong upgrade" });
  assert.equal(await run(matrix, f.launch), 1);
});

test("a changed input invalidates the run before or after retry", async () => {
  for (const boundary of [2, 3]) {
    const f = fixture({ 0: "timeout" });
    let checks = 0;
    assert.equal(await run(matrix, f.launch, () => ++checks === boundary ? "changed" : "original"), 1);
    assert.equal(f.started.length, boundary === 2 ? 16 : 17);
    assert.match(output().split("\n").at(-1), /Enrollment failed .*0\/16 groups, 0\/176 results/);
  }
});

test("an interrupt queued during the input check prevents retry and first-pass acceptance", async () => {
  for (const faults of [{ 0: "timeout" }, {}]) {
    const f = fixture(faults);
    let checks = 0;
    const result = await run(matrix, f.launch, () => {
      if (++checks === 2) setImmediate(() => process.emit("SIGTERM"));
      return "same inputs";
    });
    assert.equal(result, 1);
    assert.equal(f.started.length, 16);
    assert.match(output().split("\n").at(-1), /Enrollment failed/);
  }
});

test("only the two measured numbers can vary in the history result", () => {
  assert.deepEqual(groups.map(group => expectedResults(group, false).length), [27, 8, 7, 2]);
  const expected = expectedResults("history", false)[3];
  const actual = expected.replace("<ms>", "0").replace("<bytes>", "11469");
  assert.ok(matchesResult(expected, actual));
  for (const wrong of [expected, actual.replace("11469", "0"), actual.replace("129", "1"), actual + " "])
    assert.equal(matchesResult(expected, wrong), false);
});

test("interrupting the runner drains active groups and cancels queued groups", async () => {
  const f = fixture();
  const result = run(["18", "test bundle", "2"], f.launch);
  process.emit("SIGTERM");
  assert.equal(await result, 1);
  assert.deepEqual(f.started, ["core", "sync"]);
  assert.deepEqual(f.finished, f.started);
});

test("invalid arguments fail before launch", async () => {
  for (const args of [["19", "bundle"], ["17"], ["17", "bundle", "0"], ["18", "bundle", "5"],
    ["18", "bundle", "1.5"], ["18", "bundle", "2", "extra"]]) {
    assert.equal(await run(args, assert.fail), 2);
  }
  await assert.rejects(runGroups(["--matrix", import.meta.filename], assert.fail), { code: "ENOTDIR" });
});
