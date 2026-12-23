import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createHash, randomUUID } from "node:crypto";
import { createIdentity, verifyActiveIdentity, verifyIdentity } from "../../client/identity.ts";

const bytes = value => Buffer.from(value, "hex");
const digest = value => createHash("sha256").update(value).digest("hex");
const first = await createIdentity(randomUUID(), randomUUID());
const { document, identity, approvalKey } = first;
const { root } = identity.enrollment;
const other = await createIdentity(root[3], root[4]);
await verifyIdentity(structuredClone(identity));
const { verifier, ...active } = identity;
await verifyActiveIdentity(active);
await assert.rejects(verifyActiveIdentity(identity));
await assert.rejects(verifyIdentity(active));
assert.ok(other.identity.enrollment.root.slice(5, 14).every((item, i) => item !== root[5 + i]));
assert.ok(document.root !== root && JSON.stringify(document.root) === JSON.stringify(root));
assert.ok(digest(JSON.stringify(root)) === document.fingerprint);
assert.ok(digest(bytes(document.accountCode)) === verifier);
assert.ok(!JSON.stringify(active).includes(verifier));

// Use the independent Node interface to open the two recovery keys, without logging any bytes.
function open(secret, header) {
  const data = bytes(identity.enrollment.package);
  const decipher = createDecipheriv("aes-256-gcm", bytes(secret), data.subarray(0, 12));
  decipher.setAuthTag(data.subarray(-16));
  decipher.setAAD(Buffer.from(JSON.stringify(["mood-observer", "1", "recovery", ...header.slice(3, 14)])));
  return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]);
}
const recovered = open(document.contentKey, root);
assert.equal(recovered.length, 64);
const signing = recovered.subarray(0, 32).toString("hex"), recipient = recovered.subarray(32).toString("hex");
for (const secret of [document.accountCode, document.contentKey, signing, recipient, approvalKey])
  assert.ok(!JSON.stringify(identity).includes(secret));
const keys = [identity.serviceKey, identity.recordKey, approvalKey, identity.recipientKey, signing, recipient];
assert.equal(new Set(keys).size, 6);
for (const [i, key] of keys.entries()) {
  const point = createECDH("prime256v1").setPrivateKey(bytes(key)).getPublicKey("hex");
  assert.ok(point === root[8 + i]);
}
for (const secret of [document.accountCode, other.document.contentKey])
  assert.throws(() => open(secret, root));
for (let index = 3; index <= 13; ++index) {
  const altered = root.with(index, index < 5 ? randomUUID() : other.identity.enrollment.root[index]);
  assert.throws(() => open(document.contentKey, altered));
  const enrollment = { ...identity.enrollment, root: altered };
  await assert.rejects(verifyIdentity({ ...identity, enrollment }));
  await assert.rejects(verifyActiveIdentity({ ...active, enrollment }));
}
await assert.rejects(verifyIdentity({ ...identity, verifier: other.identity.verifier }));
for (const key of ["serviceKey", "recordKey", "recipientKey", "commitment"]) {
  await assert.rejects(verifyIdentity({ ...identity, [key]: other.identity[key] }));
  await assert.rejects(verifyActiveIdentity({ ...active, [key]: other.identity[key] }));
}
for (const key of ["signature", "proof", "package", "root"]) {
  const enrollment = { ...identity.enrollment, [key]: other.identity.enrollment[key] };
  await assert.rejects(verifyIdentity({ ...identity, enrollment }));
  await assert.rejects(verifyActiveIdentity({ ...active, enrollment }));
}
await assert.rejects(verifyIdentity({ ...identity, enrollment: { ...identity.enrollment, verifier } }));
await assert.rejects(createIdentity(randomUUID(), "invalid"));
console.log("Independent enrollment keys, signed scope, recovery package and substitution checks passed.");
