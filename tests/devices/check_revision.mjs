import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createIdentity } from "../../client/identity.ts";
import * as hpke from "../interop/web/hpke.mjs";
import { prepareRevision, verifyAttempt, openDevice, openRecovery } from "./revision-client.mjs";

await hpke.checkSchedule();
const { document, identity } = await createIdentity(randomUUID(), randomUUID());
const { verifier, ...active } = identity;
const operation = randomBytes(16).toString("hex");
const intent = JSON.stringify(["2031-06-07", "Europe/Berlin", "zone-1", "2031-06-07T10:00:00Z", "☀", "test"]);
const make = () => prepareRevision(hpke, active, operation, intent);
const first = await make(), retry = await make();
const successor = randomBytes(32).toString("hex");
const rotated = await prepareRevision(hpke, active, operation, intent, successor);
assert.ok(rotated.record[8] === successor && rotated.record[9] === operation);
assert.ok(rotated.device[8] === successor && rotated.recovery[8] === successor);
await assert.rejects(prepareRevision(hpke, active, operation, intent, "bad tip"));
const digest = record => createHash("sha256").update(JSON.stringify(record.slice(0, -1))).digest("hex");
const read = (record, device) => openDevice(hpke, active, operation, [digest(record), record, device]);
const recover = (revision, doc = document) => openRecovery(hpke, doc, active.enrollment, operation, revision);
for (const revision of [first, retry, rotated]) {
  const { record, device, recovery } = revision;
  assert.ok(await verifyAttempt(active, operation, revision) === digest(record));
  assert.ok(await read(record, device) === intent && await recover(revision) === intent);
  assert.ok(record[9] === operation && device[11] !== recovery[11]);
  assert.ok(!JSON.stringify(revision).includes("2031-06-07"));
  await assert.rejects(read(record, recovery));
  await assert.rejects(recover({ ...revision, recovery: device }));
  await assert.rejects(openDevice(hpke, active, operation, ["0".repeat(64), record, device]));
  await assert.rejects(openDevice(hpke, active, randomBytes(16).toString("hex"), [digest(record), record, device]));
}
for (const index of [10, 12, 13]) assert.ok(first.record[index] !== retry.record[index]);
await assert.rejects(read(first.record, retry.device));
await assert.rejects(recover({ ...first, recovery: retry.recovery }));
await assert.rejects(recover(first, { ...document, contentKey: document.accountCode }));
await assert.rejects(recover(first, { ...document, fingerprint: verifier }));
const other = await createIdentity(identity.enrollment.root[3], randomUUID());
const { verifier: otherVerifier, ...foreign } = other.identity;
assert.ok(otherVerifier !== verifier);
const different = await prepareRevision(hpke, foreign, operation, intent);
await assert.rejects(read(different.record, different.device));
await assert.rejects(read(first.record, different.device));
await assert.rejects(recover({ ...first, recovery: different.recovery }));
await assert.rejects(recover(first, other.document));
await assert.rejects(prepareRevision(hpke, active, operation, "x".repeat(65537)));
await assert.rejects(prepareRevision(hpke, active, operation, "\ud800"));

// Keep both outer signatures intact and change the associated data at the receiver.
const wrongBinding = {
  async receiver(jwk) {
    const recipient = await hpke.receiver(jwk);
    return {
      point: recipient.point,
      open: (enc, sealed, aad, info) => recipient.open(enc, sealed, aad.slice(1), info),
    };
  },
};
await assert.rejects(openDevice(wrongBinding, active, operation, [digest(first.record), first.record, first.device]),
  { name: "OperationError" });
await assert.rejects(openRecovery(wrongBinding, document, active.enrollment, operation, first),
  { name: "OperationError" });

// Recompute the public digest after a substitution. It is not proof of authorship.
for (const part of ["record", "device", "recovery"]) {
  const fields = first[part];
  for (const [i, field] of fields.entries()) {
    const changed = (field.startsWith("0") ? "1" : "0") + field.slice(1);
    const altered = { ...first, [part]: fields.with(i, changed) };
    await assert.rejects(verifyAttempt(active, operation, altered));
    if (part !== "recovery") await assert.rejects(read(altered.record, altered.device));
    if (part !== "device") await assert.rejects(recover(altered));
  }
}
console.log("Device and recovery paths, fresh attempts, altered fields and foreign copies passed.");
