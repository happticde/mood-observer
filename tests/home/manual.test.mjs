import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";
import { operate } from "./manual.mjs";

test("end of operator input exits every manual step without advancing", { timeout: 2000 }, async () => {
  const steps = ["stop", "replace", "restore"];
  for (let count = 0; count <= 4; ++count) {
    const calls = [];
    const actions = Object.fromEntries(steps.map(name => [name, () => calls.push(name)]));
    const run = operate(actions, Readable.from(["\n".repeat(count)]), new PassThrough());
    if (count < 4) await assert.rejects(run, /interrupted/);
    else await run;
    assert.deepEqual(calls, steps.slice(0, count));
  }
});
