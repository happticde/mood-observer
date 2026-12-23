import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createIdentity, matchKey, privateJwk, unhex } from "../../client/identity.ts";
import { deliverRevision, exchange, openConfiguration, openDelivery, prepareRevision, recoveryAuthorization,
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
const make = intent => prepareRevision(hpke, active, randomBytes(16).toString("hex"), intent);
const morning = await make(observation(firstDay)), earlier = await make(observation("2031-06-06"));
const send = (revision, scope = limited, source = active) => deliverRevision(hpke, scope, revision, source);
const read = (copy, scope = limited, revision = morning) =>
  openDelivery(hpke, scope, revision.record, copy, recipientKey);
const today = await send({ record: morning.record, device: morning.device });
await verifyChain(root, saved, [...chain, today]);
assert.ok(await read(today) === observation(firstDay));
assert.ok(await send(earlier) === null);
for (const bad of [observation("2031-02-29"), "unknown", JSON.stringify({ day: firstDay, history: [] })])
  await assert.rejects(send(await make(bad)));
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
