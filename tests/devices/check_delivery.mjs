import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createIdentity, matchKey, privateJwk, unhex } from "../../client/identity.ts";
import { captureBreak, moveBreak, undoBreak } from "../../client/offline.ts";
import { delivery, deliverRevision, exchange, openConfiguration, openDelivery, prepareRevision, recoveryAuthorization, revocation,
  sealConfiguration } from "./revision-client.mjs";
import * as hpke from "../interop/web/hpke.mjs";

const { encode, hash, nonce, signed, verifyChain } = exchange;
const instance = randomUUID(), account = randomUUID();
const { identity, document, approvalKey } = await createIdentity(instance, account);
const { verifier, ...active } = identity;
const { enrollment } = active, { root } = enrollment;
const { identity: applicant, approvalKey: applicantApproval } = await exchange.newApplicant(enrollment);
const { request, recipientKey } = applicant;
const prefix = purpose => exchange.prefix(request, purpose);
const configuration = { zone: "Europe/Berlin", calendar: "zone-2", indicators: ["synthetic"],
  scoring: ["rule"], recommendations: ["pause"], settings: [] };
const firstDay = "2031-06-07";
const seal = (config = configuration) => sealConfiguration(hpke, request, firstDay, config);
const sealed = await seal();
assert.ok(JSON.stringify(sealed) !== JSON.stringify(await seal()));
assert.deepEqual(await openConfiguration(hpke, request, recipientKey, sealed), { firstDay, configuration });
await assert.rejects(seal({ ...configuration, history: [] }));
await assert.rejects(seal({ ...configuration, zone: "Invalid/Zone" }));
await assert.rejects(openConfiguration(hpke, request, active.recipientKey, sealed));
await assert.rejects(openConfiguration(hpke, request.with(14, nonce()), recipientKey, sealed));
for (const [i, field] of sealed.entries()) {
  const replacement = (field[0] === "f" ? "0" : "f") + field.slice(1);
  await assert.rejects(openConfiguration(hpke, request, recipientKey, sealed.with(i, replacement)));
}

// Verify the signed chain separately from classifying and distributing the revision keys.
const peer = await matchKey(approvalKey, root[10]), recovery = await recoveryAuthorization(document, enrollment);
const writer = await matchKey(active.recordKey, root[9]);
const { offer, expected } = await exchange.createOffer(hpke, request, await hash(sealed), writer);
assert.ok(expected === await exchange.inspectOffer(hpke, applicant, offer));
const service = await matchKey(applicant.serviceKey, request[10]);
const answer = await signed(service, await exchange.answerBody(request, offer, expected));
const grant = await signed(peer, await exchange.approvalBody(request, offer, expected, answer));
const config = async values => signed(writer, [...prefix("pair-config"), await hash(grant), ...values]);
const chain = [request, grant, await config(sealed)], saved = { request, offer, expected, answer };
await verifyChain(root, saved, chain);
await assert.rejects(verifyChain(root, saved, [request, grant, await config(await seal())]));
const limited = { enrollment, request, grant, firstDay };
const applicantKey = await matchKey(applicantApproval, request[12]);
const fullRequest = await signed(applicantKey, [...prefix("pair-full-request"), await hash(grant), nonce()]);
const upgrade = async (purpose, signer) => {
  const full = await signed(signer, [...prefix(purpose), await hash(grant), await hash(fullRequest)]);
  await verifyChain(root, saved, [...chain, fullRequest, full]);
  return { ...limited, grant: full };
};
await assert.rejects(upgrade("pair-peer-full", applicantKey));
await assert.rejects(upgrade("pair-recover-full", peer));
const full = await upgrade("pair-peer-full", peer);
const restored = await upgrade("pair-recover-full", recovery);
const observation = day => JSON.stringify({ day, calendar: "zone-1", observation: "08:00 synthetic" });
const make = (intent, parent) => prepareRevision(hpke, active, nonce(16), intent, undefined, undefined, parent);
const morning = await make(observation(firstDay)), earlier = await make(observation("2031-06-06"));
const send = (revision, scope = limited, source = active) => deliverRevision(hpke, scope, revision, source);
const read = (copy, scope = limited, revision = morning) =>
  openDelivery(hpke, scope, revision.record, copy, recipientKey);
const today = await send({ record: morning.record, device: morning.device });
await verifyChain(root, saved, [...chain, today]);
assert.ok(await read(today) === observation(firstDay));
assert.ok(await send(earlier) === null);
for (const day of [firstDay, "2031-06-06"]) {
  const intent = JSON.stringify(captureBreak(new Date(day + "T06:00:00Z"), configuration));
  const original = await make(intent), operation = original.record[9];
  const undo = JSON.stringify(undoBreak({ records: [{ operation, intent }], pending: 1 }, operation));
  for (const revision of [original, await make(undo), await make(undo, operation)]) {
    const copy = await send(revision);
    if (day < firstDay) assert.equal(copy, null);
    else assert.ok(copy && await read(copy, limited, revision) === (revision === original ? intent : undo));
  }
  if (day === firstDay) {
    // Both signatures are valid, but the signed parent differs from the encrypted undo target.
    const mismatch = await make(undo, morning.record[9]);
    const copy = await send(mismatch);
    assert.ok(copy);
    await assert.rejects(read(copy, limited, mismatch));
  }
}
for (const bad of [observation("2031-02-29"), "unknown", JSON.stringify({ day: firstDay, history: [] })])
  await assert.rejects(send(await make(bad)));
// Do not release the key of a correction even when its destination alone
// would qualify. Check the original grant independently of today's upgrade.
for (const [from, to] of [[firstDay, "2031-06-06"], ["2031-06-06", firstDay], [firstDay, "2031-06-08"]]) {
  const intent = JSON.stringify(captureBreak(new Date(from + "T06:00:00Z"), configuration));
  const operation = randomBytes(16).toString("hex");
  const action = JSON.stringify(moveBreak({ records: [{ operation, intent }], pending: 0 }, operation, to));
  const id = randomBytes(16).toString("hex");
  const revision = await prepareRevision(hpke, active, id, action, undefined, undefined, operation);
  assert.equal(await send(revision), null);
  const signedMove = await prepareRevision(hpke, applicant, id, action, undefined, grant, operation);
  const check = delivery.checkAuthor(signedMove.record, action, [request, grant, fullRequest, full.grant], firstDay);
  if (from < firstDay || to < firstDay) await assert.rejects(check);
  else await check;
}
await assert.rejects(send(earlier, limited, document));
await assert.rejects(send(earlier, full, document));
await assert.rejects(send({ record: earlier.record, device: earlier.device }, restored, document));
await assert.rejects(send(morning, { ...limited, request: request.with(13, root[11]) }));
await assert.rejects(send(morning, { ...limited, grant: fullRequest }));
await assert.rejects(send(morning, { ...limited, grant: grant.with(5, nonce(16)) }));
await assert.rejects(send({ ...morning, recovery: earlier.recovery }));
await assert.rejects(read(today, full));
await assert.rejects(read(await signed(recovery, today.slice(0, -1))));
await assert.rejects(read(await signed(applicantKey, today.slice(0, -1))));
await assert.rejects(read(today, limited, earlier));
await assert.rejects(read(today, { ...limited, firstDay: "2031-06-08" }));
for (const [i, field] of today.entries()) {
  const replacement = (field[0] === "f" ? "0" : "f") + field.slice(1);
  await assert.rejects(read(today.with(i, replacement)));
}

// Bypass application checks. Hand the limited browser all records and all original copies.
const receiver = await hpke.receiver(privateJwk(unhex(recipientKey), request[13]));
const unwrap = copy => receiver.open(unhex(copy.at(-3)), unhex(copy.at(-2)),
  encode(copy.slice(0, -3)), encode(copy.slice(0, 3)));
const foreign = await createIdentity(instance, randomUUID());
const { verifier: otherVerifier, ...other } = foreign.identity;
const outside = await prepareRevision(hpke, other, morning.record[9], observation(firstDay));
await assert.rejects(send(outside));
await assert.rejects(send({ ...morning, device: outside.device }));
await assert.rejects(send(earlier, restored, foreign.document));
await assert.rejects(recoveryAuthorization({ ...document, contentKey: document.accountCode }, enrollment));
for (const revision of [earlier, morning, outside]) {
  for (const copy of [revision.device, revision.recovery])
    await assert.rejects(unwrap(copy), { name: "OperationError" });
}
const contentKey = await crypto.subtle.importKey("raw", await unwrap(today), "AES-GCM", false, ["decrypt"]);
const decrypt = ({ record }) => crypto.subtle.decrypt({ name: "AES-GCM", iv: unhex(record[12]),
  additionalData: encode(record.slice(0, 12)) }, contentKey, unhex(record[13]));
assert.ok(new TextDecoder().decode(await decrypt(morning)) === observation(firstDay));
await assert.rejects(decrypt(earlier), { name: "OperationError" });
for (const [scope, source] of [[full, active], [restored, document]]) {
  const yesterday = await send(earlier, scope, source);
  await verifyChain(root, saved, [...chain, fullRequest, scope.grant, today, yesterday]);
  assert.ok(await read(yesterday, scope, earlier) === observation("2031-06-06"));
  await assert.rejects(read(yesterday, limited, earlier));
}
console.log("Encrypted configuration, direct day isolation, foreign copies and both history upgrades passed.");

// Verify public membership evidence with neither the saved comparison nor the encrypted configuration.
const initial = await hash(root);
const fields = (action, target, actor, parent = initial) =>
  ["mood-observer", "1", action, ...root.slice(3, 7), initial, target, actor, parent, String(Date.now()), nonce()];
const basic = [request, grant], upgraded = [...basic, fullRequest, full.grant];
const remove = [...await signed(peer, fields("revoke", request[8], root[7])), ""];
const tip = await hash(remove);
const confirm = await signed(await matchKey(active.serviceKey, root[8]), fields("confirm", root[7], root[7], tip));
const state = (changes, confirmations = [], evidence = basic) => ({ grants: [evidence], changes, confirmations });
const verify = async (value, pinned) => revocation.verifyConfirmations(
  await revocation.verifyChanges(root, value, pinned));
assert.equal((await verify(state([remove]))).members[0].status, "pending");
assert.deepEqual((await verify(state([remove], [confirm]), tip)).members.map(m => m.status), ["confirmed", "revoked"]);
await assert.rejects(verify(state([]), tip));
await assert.rejects(verify(state([remove, remove])));
await assert.rejects(verify(state([remove], [confirm, confirm])));
await assert.rejects(verify(state([remove], [await signed(service, fields("confirm", request[8], request[8], tip))])));
const pinned = [];
await assert.rejects(revocation.verifyChanges(root, state([remove, []]), initial, async t => { pinned.push(t); }));
assert.deepEqual(pinned, [tip]);
const substitute = row => row.map((field, i) => row.with(i, (field.startsWith("0") ? "1" : "0") + field.slice(1)));
for (const altered of substitute(remove)) await assert.rejects(verify(state([altered])));
for (const altered of substitute(confirm)) await assert.rejects(verify(state([remove], [altered])));
for (const [i, row] of upgraded.entries())
  await assert.rejects(verify(state([], [], upgraded.with(i, row.with(-1, nonce(64))))));
const revokeRoot = [...await signed(applicantKey, fields("revoke", root[7], request[8])), ""];
await assert.rejects(verify(state([revokeRoot]))); // A limited peer cannot revoke a full one.
await verify(state([revokeRoot], [], upgraded));
const retired = await signed(peer, fields("retire", root[7], root[7]));
await assert.rejects(verify(state([[...retired, ""]])));
await verify(state([[...retired, ""]], [], upgraded));
const recoveryChange = [...await signed(recovery, fields("revoke", root[7], "recovery", tip)), ""];
await verify(state([remove, recoveryChange]), tip);
await assert.rejects(verify(state([remove, recoveryChange], [confirm]), tip));
console.log("Signed grant roles, removal history, prefix retention and confirmation scope passed.");

// Keep a second limited reader. Exercise the same approval, persistence and confirmation order as the vault.
const { identity: survivor } = await exchange.newApplicant(enrollment);
const target = survivor.request;
const settings = await sealConfiguration(hpke, target, firstDay, configuration);
const proposal = await exchange.createOffer(hpke, target, await hash(settings), writer);
const reply = await signed(await matchKey(survivor.serviceKey, target[10]),
  await exchange.answerBody(target, proposal.offer, proposal.expected));
const approved = await signed(peer, await exchange.approvalBody(target, proposal.offer, proposal.expected, reply));

// In a separate history the full peer removes the first enrollment. The
// limited writer can forward its own committed tap to the full peer.
const author = [target, approved];
const removed = await verify({ grants: [upgraded, author], changes: [revokeRoot], confirmations: [] });
const authored = async (intent, parent) => {
  const { record, device } = await prepareRevision(hpke, survivor, nonce(16), intent, removed.tip, approved, parent, true);
  return { record, device };
};
const forward = (revision, day = firstDay, recipient = upgraded) =>
  delivery.copyAuthored(hpke, survivor, author, day, revision, recipient);
const receive = (message, receipt, day = firstDay) =>
  delivery.openAuthored(hpke, applicant, full.grant, author, day, message, receipt);
const intent = JSON.stringify(captureBreak(new Date(firstDay + "T06:00:00Z"), configuration));
const tap = await authored(intent), operation = tap.record[9];
const receipt = await hash(tap.record.slice(0, -1));
const message = await forward(tap);
assert.deepEqual(await receive(message, receipt), { operation, intent });
await assert.rejects(forward(tap, "2031-06-08"));
await assert.rejects(receive(message, receipt, "2031-06-08"));
await assert.rejects(forward(tap, firstDay, basic));
await assert.rejects(delivery.openAuthored(hpke, applicant, grant, author, firstDay, message, receipt));
await assert.rejects(delivery.openAuthored(hpke, applicant, full.grant, basic, firstDay, message, receipt));
await assert.rejects(forward({ record: outside.record, device: outside.device }));
await assert.rejects(receive(message));
await assert.rejects(receive(message, nonce()));
const another = await forward(await authored(intent));
await assert.rejects(receive({ record: message.record, copy: another.copy }, receipt));
const move = JSON.stringify(moveBreak({ records: [{ operation, intent }], pending: 0 }, operation, "2031-06-06"));
const correction = await authored(move, operation);
await assert.rejects(forward(correction));
// A sender's earlier claimed day cannot override the recipient's saved binding.
const premature = await forward(correction, "2031-06-06");
await assert.rejects(receive(premature, await hash(correction.record.slice(0, -1))));
console.log("Limited author delivery, full recipient, original day, signed record and committed receipt passed.");

const history = { grants: [basic, [target, approved]], changes: [], confirmations: [] };
let durable;
const relay = {
  challenge: async () => nonce(),
  async revocations(id, change) {
    assert.ok(id === account);
    if (change) {
      const { fields, proof } = change;
      if (fields[2] === "revoke") history.changes.push([...fields, proof, ""]);
      else {
        assert.ok(fields[2] === "confirm" && durable && fields[10] === durable);
        history.confirmations.push([...fields, proof]);
      }
    }
    return structuredClone(history);
  },
};
const controls = revocation.revocations(active, relay, async () => peer, async () => {},
  () => durable, async value => { durable = value; });
const review = await controls.remove(request[8], "synthetic");
assert.deepEqual(review.entries.map(m => m.status), ["confirmed", "revoked", "pending"]);
const current = { enrollment, request: target, grant: approved, firstDay };
const rotated = await prepareRevision(hpke, active, morning.record[9], observation(firstDay), review.tip);
const addressed = await send(rotated, current);
await controls.sync(addressed, target);
await assert.rejects(controls.sync(today, request));
assert.ok(await openDelivery(hpke, current, rotated.record, addressed, survivor.recipientKey) === observation(firstDay));
assert.equal(await send(earlier, current), null);
for (const copy of [rotated.device, rotated.recovery, addressed])
  await assert.rejects(unwrap(copy), { name: "OperationError" });
await assert.rejects(decrypt(rotated), { name: "OperationError" });
console.log("The surviving reader kept its day boundary. The removed reader could open no new copy.");
