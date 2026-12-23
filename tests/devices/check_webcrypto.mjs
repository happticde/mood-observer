// Primitive checks with synthetic byte strings. No protocol codec or key distribution.
import assert from "node:assert/strict";
import { createPublicKey, verify, webcrypto } from "node:crypto";

const { subtle } = webcrypto;
const bytes = new TextEncoder();
const header = ["revision", "home", "A", "history", "generation", "writer", "op", "attempt"];
const encode = (fields) => bytes.encode(JSON.stringify(fields));
const body = bytes.encode("synthetic observation");
const key = () => subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
const current = await key();
const previous = await key();
const parameters = {
  name: "AES-GCM",
  iv: webcrypto.getRandomValues(new Uint8Array(12)),
  additionalData: encode(header),
  tagLength: 128,
};
const encrypted = await subtle.encrypt(parameters, current, body);
const clear = await subtle.decrypt(parameters, current, encrypted);
assert.deepEqual(new Uint8Array(clear), body);
assert.equal(encrypted.byteLength, body.byteLength + 16);
assert.equal(current.extractable, false);
await assert.rejects(subtle.decrypt(parameters, previous, encrypted), { name: "OperationError" });
for (const index of header.keys()) {
  const changed = [...header];
  changed[index] = "different";
  const mismatch = { ...parameters, additionalData: encode(changed) };
  await assert.rejects(subtle.decrypt(mismatch, current, encrypted), { name: "OperationError" });
}
console.log("AES-GCM round trip, previous key rejection and header binding passed.");

const signer = await subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"],
);
const input = Buffer.concat([parameters.additionalData, parameters.iv, new Uint8Array(encrypted)]);
const algorithm = { name: "ECDSA", hash: "SHA-256" };
const signature = new Uint8Array(await subtle.sign(algorithm, signer.privateKey, input));
assert.equal(signature.length, 64);
assert.ok(await subtle.verify(algorithm, signer.publicKey, signature, input));
const publicKey = await subtle.exportKey("jwk", signer.publicKey);
const verifier = {
  key: createPublicKey({ key: publicKey, format: "jwk" }),
  dsaEncoding: "ieee-p1363",
};
assert.ok(verify("sha256", input, verifier, signature));
const different = Buffer.from(input);
different[different.length - 1] ^= 1;
assert.equal(verify("sha256", different, verifier, signature), false);
console.log("P-256 signature format and changed message rejection passed in Node.js.");
