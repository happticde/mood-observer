import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function checkedArgon(directory) {
  // Optional local comparison with hash-wasm 4.13.0. Pin both files before inlining them.
  function checked(file, sha256) {
    const data = readFileSync(join(directory, file));
    assert.ok(createHash("sha256").update(data).digest("hex") === sha256, "Unexpected hash-wasm file");
    return data.toString("utf8");
  }
  const license = checked("LICENSE", "c14dea172f72f2714284a0ac2ab1b00b5352a01409d58255a46227ffc541debd");
  const source = checked("dist/argon2.umd.min.js", "acfe11b015852f593aaddc51116f71dc7850e4551e6b34d42c1f88cf39635f03");
  return `/* ${license} */\n${source}\n;`;
}
