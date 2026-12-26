import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { basename, dirname } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { run as runGroups } from "./parallel-enrollment.mjs";

const run = (args, launch) => runGroups(args, launch, bundle => assert.equal(bundle, "test bundle"));

// Keep simulated results out of the acceptance log.
test.beforeEach(t => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
});

function fixture(failure) {
  const started = [], finished = [], variants = [];
  let active = 0, peak = 0;
  function launch(command, args, options) {
    const group = args.at(-1);
    assert.equal(command, "sh");
    assert.equal(options.detached, true);
    assert.equal(args[0], "tests/postgres/check-isolation.sh");
    assert.deepEqual(args.slice(2, -1), ["--enrollment-group", "test bundle"]);
    variants.push([args[1], options.env.CHROME_BIN, options.env.PAIRING_RECOVERY, group]);
    started.push(group);
    peak = Math.max(peak, ++active);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    setImmediate(() => {
      const fault = group === "core" && failure;
      if (fault !== "missing") child.stdout.write("Enrollment group passed: " + (fault === "wrong" ? "sync" : group) + "\n");
      child.stdout.end();
      child.stderr.end();
      active--;
      finished.push(group);
      if (fault === "spawn") child.emit("error", new Error("Cannot launch"));
      child.emit("close", fault === "exit" ? 1 : fault === "signal" ? null : 0);
    });
    return child;
  }
  return { launch, started, finished, variants, peak: () => peak };
}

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
  const original = process.env;
  // Use two existing executables for the preflight. The fixture never launches either one.
  const chrome = process.execPath, brave = "/bin/sh";
  process.env = { ...original, CHROME_BIN: chrome, BRAVE_BIN: brave, PAIRING_RECOVERY: "1" };
  try {
    const f = fixture();
    assert.equal(await run(["--matrix", "test bundle", "3"], f.launch), 0);
    assert.equal(f.peak(), 3);
    assert.deepEqual(f.variants, [
      ["18", brave, "0"], ["17", chrome, "0"], ["18", chrome, "0"], ["18", chrome, "1"],
    ].flatMap(variant => groups.map(group => [...variant, group])));
    const failed = fixture("missing");
    assert.equal(await run(["--matrix", "test bundle"], failed.launch), 1);
    assert.equal(failed.finished.length, 16);
  } finally {
    process.env = original;
  }
});

test("the matrix rejects duplicate browser paths, PATH aliases and missing executables before launch", async () => {
  const original = process.env;
  process.env = { ...original, PATH: dirname(process.execPath), CHROME_BIN: basename(process.execPath),
    BRAVE_BIN: process.execPath };
  try {
    await assert.rejects(run(["--matrix", "test bundle"], assert.fail), /distinct/);
    delete process.env.CHROME_BIN;
    process.env.BRAVE_BIN = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    await assert.rejects(run(["--matrix", "test bundle"], assert.fail), /distinct/);
    process.env.CHROME_BIN = process.execPath;
    process.env.BRAVE_BIN = "missing-browser-fixture";
    await assert.rejects(run(["--matrix", "test bundle"], assert.fail), /executable/);
  } finally {
    process.env = original;
  }
});

test("a missing marker, failure or signal fails the complete run without retry", async () => {
  for (const fault of ["missing", "wrong", "exit", "signal", "spawn"]) {
    const f = fixture(fault);
    assert.equal(await run(["18", "test bundle", "2"], f.launch), 1);
    assert.equal(f.started.length, 4);
  }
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
