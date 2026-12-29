import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { browserClosed } from "../interop/chrome.mjs";

test("a helper holding stderr open cannot delay browser cleanup indefinitely", { timeout: 3000 }, async () => {
  const child = spawn(process.execPath, ["-e", `
    const { spawn } = require("node:child_process");
    spawn(process.execPath, ["-e", "setTimeout(() => {}, 4000)"],
      { stdio: ["ignore", "ignore", 2] }).unref();
    setTimeout(() => {
      process.stderr.write("final diagnostic");
      process.exitCode = 17;
    }, 750);
  `], { stdio: ["ignore", "ignore", "pipe"] });
  let diagnostics = "";
  child.stderr.on("data", data => { diagnostics += data; });
  assert.deepEqual(await browserClosed(child), [17, null]);
  assert.equal(diagnostics, "final diagnostic");
});
