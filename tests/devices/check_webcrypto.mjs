// Primitive checks with synthetic byte strings. No protocol codec or key distribution.
import assert from "node:assert/strict";
import { createPublicKey, verify, webcrypto } from "node:crypto";

const { subtle } = webcrypto;
const bytes = new TextEncoder();
const algorithm = { name: "ECDSA", hash: "SHA-256" };

async function checkPublishedVectors() {
  const hex = value => Buffer.from(value, "hex");
  // NIST AES-GCM, 256-bit key, example 5. Web Crypto appends the tag to the ciphertext.
  // https://csrc.nist.gov/CSRC/media/Projects/Cryptographic-Standards-and-Guidelines/documents/examples/AES_GCM.pdf#page=27
  const aes = await subtle.importKey("raw", hex("feffe9928665731c6d6a8f9467308308".repeat(2)),
    "AES-GCM", false, ["encrypt", "decrypt"]);
  const params = {
    name: "AES-GCM", iv: hex("cafebabefacedbaddecaf888"), tagLength: 128,
    additionalData: hex("3ad77bb40d7a3660a89ecaf32466ef97f5d3d585"),
  };
  const plaintext = hex("d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a72" +
    "1c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39");
  const expected = hex("522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa" +
    "8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662" +
    "e097195f4532da895fb917a5a55c6aa0");
  assert.deepEqual(Buffer.from(await subtle.encrypt(params, aes, plaintext)), expected);
  assert.deepEqual(Buffer.from(await subtle.decrypt(params, aes, expected)), plaintext);
  await assert.rejects(subtle.decrypt(params, aes, expected.subarray(0, -1)), { name: "OperationError" });

  // RFC 6979 A.2.5, SHA-256 over "sample". Verify only the public point and fixed-width r || s.
  // https://www.rfc-editor.org/rfc/rfc6979.html#appendix-A.2.5
  const point = hex("04" + "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6" +
    "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299");
  const publicKey = await subtle.importKey("raw", point, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const signature = hex("efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716" +
    "f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8");
  const message = bytes.encode("sample");
  assert.ok(await subtle.verify(algorithm, publicKey, signature, message));
  assert.equal(await subtle.verify(algorithm, publicKey, signature.subarray(0, -1), message), false);
}

await checkPublishedVectors();
console.log("NIST AES-256-GCM and RFC 6979 P-256 vectors and truncation checks passed.");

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
