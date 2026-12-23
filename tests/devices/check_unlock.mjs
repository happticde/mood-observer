// Synthetic local unlock only. Never read a user's vault, password or recovery document.
import assert from "node:assert/strict";
import { argon2Sync, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// RFC 9106 section 5.3 includes a secret and associated data. Its 32 KiB cost is test-only.
const vector = argon2Sync("argon2id", {
  message: Buffer.alloc(32, 1), nonce: Buffer.alloc(16, 2),
  secret: Buffer.alloc(8, 3), associatedData: Buffer.alloc(12, 4),
  memory: 32, passes: 3, parallelism: 4, tagLength: 32,
});
assert.ok(vector.toString("hex") === "0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659",
  "RFC 9106 Argon2id vector failed");

// Use the same Web Crypto operations on both platforms. Only the derivation adapter varies.
async function measure(derive) {
  const { subtle } = crypto;
  const random = size => crypto.getRandomValues(new Uint8Array(size));
  const aes = { name: "AES-GCM", length: 256 };
  const bound = (account, purpose, iv) => ({
    name: "AES-GCM", iv,
    additionalData: new TextEncoder().encode(JSON.stringify(["test", 1, account, "history", "g1", purpose])),
  });
  async function wrapping(passphrase, salt) {
    const raw = await derive(passphrase, salt);
    try {
      return await subtle.importKey("raw", raw, aes, false, ["wrapKey", "unwrapKey"]);
    } finally {
      raw.fill(0);
    }
  }
  async function create(account, passphrase) {
    const salt = random(16), wrapIV = random(12), iv = random(12);
    const key = await subtle.generateKey(aes, true, ["encrypt", "decrypt"]);
    const wrapper = await wrapping(passphrase, salt);
    const wrapped = await subtle.wrapKey("raw", key, wrapper, bound(account, "vault", wrapIV));
    const ciphertext = await subtle.encrypt(bound(account, "snapshot", iv), key, random(1024));
    return { salt, wrapIV, wrapped, iv, ciphertext };
  }
  async function unlock(account, passphrase, row) {
    const wrapper = await wrapping(passphrase, row.salt);
    const key = await subtle.unwrapKey("raw", row.wrapped, wrapper, bound(account, "vault", row.wrapIV),
      aes, false, ["decrypt"]);
    const clear = await subtle.decrypt(bound(account, "snapshot", row.iv), key, row.ciphertext);
    if (clear.byteLength !== 1024) throw Error("Unexpected snapshot");
  }
  async function reject(...args) {
    try {
      await unlock(...args);
    } catch (error) {
      if (error.name === "OperationError") return;
      throw error;
    }
    throw Error("Unlock accepted a mismatched credential, scope or snapshot");
  }

  const first = random(32), second = random(32);
  const a = await create("A", first), b = await create("B", second);
  await unlock("B", second, b);
  await reject("A", second, a);
  await reject("B", first, a);
  await reject("A", first, { ...a, iv: b.iv, ciphertext: b.ciphertext });
  const times = [];
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    await unlock("A", first, a);
    times.push(Math.round(performance.now() - start));
  }
  times.sort((a, b) => a - b);
  return `5 unlocks, median ${times[2]} ms, range ${times[0]}–${times[4]} ms`;
}

const derive = (message, nonce) => argon2Sync("argon2id", {
  message, nonce, memory: 65536, passes: 3, parallelism: 4, tagLength: 32,
});

async function browser(expected) {
  const result = document.querySelector("output");
  if (!crypto.subtle) {
    result.textContent = "Web Crypto unavailable. Open in a browser on localhost.";
    return;
  }
  const baseline = async (passphrase, salt) => {
    const key = await crypto.subtle.importKey("raw", passphrase, "PBKDF2", false, ["deriveBits"]);
    return new Uint8Array(await crypto.subtle.deriveBits({
      name: "PBKDF2", hash: "SHA-256", salt, iterations: 600_000,
    }, key, 256));
  };
  result.textContent = "Running local checks…";
  const lines = [];
  if (expected) {
    const argon = (password, salt) => hashwasm.argon2id({
      password, salt, memorySize: 65536, iterations: 3, parallelism: 4, hashLength: 32, outputType: "binary",
    });
    // The browser adapter lacks the RFC vector's associated-data input. Compare a shared case.
    const shared = await argon(new Uint8Array(32).fill(1), new Uint8Array(16).fill(2));
    if (shared.length !== expected.length || !shared.every((byte, i) => byte === expected[i]))
      throw Error("Browser and native Argon2id disagree");
    lines.push("Argon2id · 64 MiB, 3 passes, 4 lanes · " + await measure(argon));
  }
  lines.push("PBKDF2 · 600,000 iterations · " + await measure(baseline));
  result.textContent = lines.join(" / ");
}

if (process.argv[2] === "--html") {
  // Emit a self-contained, network-disabled test page. No account data or timing uploads.
  const directory = process.argv[3];
  let library = "", expected = null;
  if (directory) {
    // Optional local comparison with hash-wasm 4.13.0. Pin both files before inlining them.
    function checked(file, sha256) {
      const data = readFileSync(join(directory, file));
      assert.ok(createHash("sha256").update(data).digest("hex") === sha256, "Unexpected hash-wasm file");
      return data.toString("utf8");
    }
    const license = checked("LICENSE", "c14dea172f72f2714284a0ac2ab1b00b5352a01409d58255a46227ffc541debd");
    const source = checked("dist/argon2.umd.min.js", "acfe11b015852f593aaddc51116f71dc7850e4551e6b34d42c1f88cf39635f03");
    library = `/* ${license} */\n${source}\n;`;
    expected = Array.from(derive(Buffer.alloc(32, 1), Buffer.alloc(16, 2)));
  }
  const script = library + measure + "\n(" + browser + `)(${JSON.stringify(expected)}).catch(() => {
    document.querySelector("output").textContent = "Unlock test failed";
  });`;
  const hash = createHash("sha256").update(script).digest("base64");
  const wasm = directory ? " 'wasm-unsafe-eval'" : "";
  console.log(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'${wasm}">
<title>Local unlock check</title>
<h1>Local unlock check</h1>
<p>Two synthetic accounts. This page sends no data and saves no credentials.</p>
<output id="fixture">JavaScript required</output>
<script>${script}</script>
</html>`);
} else {
  console.log("RFC 9106 passed. Node Argon2id (64 MiB, 3 passes, 4 lanes):", await measure(derive));
}
