import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createIdentity, matchKey } from "../../client/identity.ts";
import * as hpke from "../interop/web/hpke.mjs";
import { exchange, prepareRevision, proveRevision, verifyAttempt, openDevice, openRecovery, recovery, writer as queue,
  withPeerRevisionKey } from "./revision-client.mjs";

await hpke.checkSchedule();
const { document, identity, approvalKey } = await createIdentity(randomUUID(), randomUUID());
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

// A paired writer keeps its own retry copy and sends a separate copy to the first enrollment.
const { enrollment } = active, { root } = enrollment;
const { identity: peer, approvalKey: upgradeKey } = await exchange.newApplicant(enrollment);
const { request } = peer;
const { hash, nonce, signed } = exchange;
const writer = await matchKey(active.recordKey, root[9]);
const { offer, expected } = await exchange.createOffer(hpke, request, nonce(), writer);
const answer = await signed(await matchKey(peer.serviceKey, request[10]),
  await exchange.answerBody(request, offer, expected));
const approver = await matchKey(approvalKey, root[10]);
const limited = await signed(approver, await exchange.approvalBody(request, offer, expected, answer));
const approval = [request, limited];
const fullRequest = await signed(await matchKey(upgradeKey, request[12]),
  [...exchange.prefix(request, "pair-full-request"), await hash(limited), nonce()]);
const full = await signed(approver,
  [...exchange.prefix(request, "pair-peer-full"), await hash(limited), await hash(fullRequest)]);
const upgraded = [...approval, fullRequest, full];
const write = (grant, tip) => prepareRevision(hpke, peer, operation, intent, tip, grant);
const paired = await write(limited), upgradedWrite = await write(full);
await assert.rejects(write(undefined));
await assert.rejects(write(fullRequest));
await assert.rejects(write(limited.with(-1, nonce(64))));
const receive = ({ record, recipient }, chain = upgraded, reader = active) =>
  withPeerRevisionKey(hpke, reader, { record, recipient }, chain, async (value, raw, receipt) => {
    assert.ok(raw.length === 32 && receipt === digest(record));
    return value;
  });
for (const revision of [paired, upgradedWrite]) {
  const { record, device, recovery, recipient } = revision;
  assert.ok(record[7] === request[8] && record[9] === operation);
  assert.ok(record[11] === await hash(revision === paired ? limited : full));
  assert.ok(device[10] === request[13] && recipient[10] === root[11] && recovery[10] === root[13]);
  assert.ok(await verifyAttempt(peer, operation, revision) === digest(record));
  assert.ok(await openDevice(hpke, peer, operation, [digest(record), record, device]) === intent);
  assert.ok(await openRecovery(hpke, document, enrollment, operation, { record, device, recovery }, upgraded) === intent);
  assert.ok(await receive(revision) === intent);
  await assert.rejects(receive(revision, upgraded, foreign));
  await assert.rejects(receive({ record, recipient: device }));
  await assert.rejects(verifyAttempt(peer, operation, { record, device, recovery }));
  await assert.rejects(openDevice(hpke, peer, operation, [digest(record), record, recipient]));
  await assert.rejects(read(record, recipient));
  const challenge = nonce(), proof = await proveRevision(peer, revision, challenge);
  const commitment = [...record.slice(0, 9).with(2, "commit"), challenge];
  assert.ok(await exchange.verifies(request[10],
    [...commitment, await hash([record, device, recovery, recipient])], proof));
  assert.ok(!await exchange.verifies(request[10], [...commitment, await hash([record, device, recovery])], proof));
  for (const [i, field] of recipient.entries()) {
    const changed = (field.startsWith("0") ? "1" : "0") + field.slice(1);
    const altered = { ...revision, recipient: recipient.with(i, changed) };
    await assert.rejects(receive(altered));
    await assert.rejects(verifyAttempt(peer, operation, altered));
  }
}
assert.ok(await receive(paired, approval) === intent);
const { verifier: unused, ...newHistory } = (await createIdentity(root[3], root[4])).identity;
await assert.rejects(receive(paired, approval, newHistory));
await assert.rejects(receive(upgradedWrite, approval));
await assert.rejects(receive(paired, [request, limited.with(-1, nonce(64))]));
await assert.rejects(receive({ ...paired, recipient: upgradedWrite.recipient }));
console.log("Paired signatures, independent key copies, commit proof and historical grants passed.");

// Recovery can still read a peer's historical records after the peer is revoked.
const initial = await hash(root);
const removal = [...await signed(approver, ["mood-observer", "1", "revoke", ...root.slice(3, 7), initial,
  request[8], root[7], initial, String(Date.now()), nonce()]), ""];
async function preview({ record, device, recovery: copy }, chain = upgraded, change = removal) {
  const state = { grants: [chain], changes: [change], confirmations: [] };
  const session = {
    recoveryState: async () => ({ enrollment, state, archives: [], transition: null }),
    challenge: async () => nonce(),
    recoveryRead: async () => ({ revisions: [{ record, device, recovery: copy }], more: false }),
  };
  const store = { conflict: async () => undefined, checkPins: async () => {} };
  return recovery.recovery(session, hpke, root[4], () => {}, store).review(document);
}
assert.equal((await preview(paired)).available, 1);
assert.equal((await preview(upgradedWrite)).available, 1);
await assert.rejects(preview(upgradedWrite, approval));
await assert.rejects(preview({ ...paired, recovery: upgradedWrite.recovery }));
await assert.rejects(preview(await write(full, await hash(removal))));
console.log("Paired recovery retained earlier writes and rejected a post-removal revision.");

// Keep both an offline edit and an attempt staged by the old client after
// removal. Neither may send a copy to the former first device on retry.
const removeFirst = [...await signed(await matchKey(upgradeKey, request[12]),
  ["mood-observer", "1", "revoke", ...root.slice(3, 7), initial, root[7], request[8], initial,
    String(Date.now()), nonce()]), ""];
const tip = await hash(removeFirst);
const edit = JSON.stringify({ day: "2031-06-07", calendar: "zone-1", observation: "test" });
const state = { request, approval: limited, fullRequest, fullGrant: full, configuration: offer,
  active: { firstDay: "2031-06-07" } };
for (const previous of [initial, tip]) {
  const original = await prepareRevision(hpke, peer, operation, edit, previous, full);
  let data = JSON.stringify({ revision: original, digest: digest(original.record) });
  const attempts = {
    pending: async () => [operation],
    load: async () => ({ data, replace: value => { data = value; } }),
  };
  const current = queue.createWriter(peer, attempts, tip, state, true);
  await current.recheck(hpke, () => {}, [initial, tip], tip);
  const { revision } = JSON.parse(data);
  const { record, device, recovery: copy } = revision;
  assert.ok(record[8] === tip && record[9] === operation && record[13] !== original.record[13]);
  assert.ok(!Object.hasOwn(revision, "recipient"));
  assert.ok(await verifyAttempt(peer, operation, revision, true) === digest(record));
  assert.ok(await openDevice(hpke, peer, operation, [digest(record), record, device]) === edit);
  await assert.rejects(verifyAttempt(peer, operation, original, true));
  await assert.rejects(proveRevision(peer, original, nonce(), true));
  await assert.rejects(proveRevision(peer, revision, nonce()));
  const challenge = nonce(), proof = await proveRevision(peer, revision, challenge, true);
  assert.ok(await exchange.verifies(request[10],
    [...record.slice(0, 9).with(2, "commit"), challenge, await hash([record, device, copy])], proof));
  assert.equal((await preview(revision, upgraded, removeFirst)).available, 1);
  const saved = data;
  await current.recheck(hpke, () => {}, [initial, tip], tip);
  assert.ok(data === saved);
}
assert.equal((await preview(upgradedWrite, upgraded, removeFirst)).available, 1);
await assert.rejects(preview(await prepareRevision(hpke, active, operation, intent, tip), upgraded, removeFirst));
console.log("Peer retries rotated without a first-device copy and recovery checked the actual author.");
