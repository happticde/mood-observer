import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createIdentity, matchKey, privateJwk, unhex } from "../../client/identity.ts";
import { envelope, exchange } from "./revision-client.mjs";
import * as hpke from "../interop/web/hpke.mjs";

const { inbox, openEnvelope, proveEnvelope, sealEnvelope } = envelope;
const { encode, hash, newApplicant, nonce, prefix, signed, verifies } = exchange;
const { identity, approvalKey } = await createIdentity(randomUUID(), randomUUID());
const { verifier, ...active } = identity;
const { enrollment } = active, { root } = enrollment;
const { identity: peer } = await newApplicant(enrollment);
const { identity: phone, approvalKey: phoneKey } = await newApplicant(enrollment);
const { request } = phone, tip = await hash(root);
const writer = await matchKey(active.recordKey, root[9]);
const approver = await matchKey(approvalKey, root[10]);
const { offer, expected } = await exchange.createOffer(hpke, request, nonce(), writer);
const answer = await signed(await matchKey(phone.serviceKey, request[10]),
  await exchange.answerBody(request, offer, expected));
const limited = await signed(approver, await exchange.approvalBody(request, offer, expected, answer));
const ask = await signed(await matchKey(phoneKey, request[12]),
  [...prefix(request, "pair-full-request"), await hash(limited), nonce()]);
const full = await signed(approver, [...prefix(request, "pair-peer-full"), await hash(limited), await hash(ask)]);
await exchange.verifyGrant(root, [request, limited, ask, full]);

async function checkProof(sender, point, fields) {
  const challenge = nonce(), proof = await proveEnvelope(sender, fields, challenge);
  const scope = fields.slice(0, 9), digest = await hash(fields);
  assert.ok(await verifies(point, [...scope, challenge, digest], proof));
  assert.ok(!await verifies(point, [...scope, nonce(), digest], proof));
  assert.ok(!await verifies(point, [...scope, challenge, nonce()], proof));
}

const payload = { calendar: "Synthetic calendar", pending: [nonce(16)] };
const excluded = await hpke.receiver(privateJwk(unhex(peer.recipientKey), peer.request[13]));
for (const [sender, signer, service, grant] of [
  [active, root[9], root[8], limited], [peer, peer.request[11], peer.request[10], full],
]) {
  const seal = () => sealEnvelope(hpke, sender, tip, request, grant, payload);
  const open = fields => openEnvelope(hpke, phone, grant, signer, fields);
  const fields = await seal();
  assert.equal(fields.length, 16);
  assert.ok(!JSON.stringify(fields).includes(payload.calendar));
  assert.deepEqual(await open(fields), payload);
  assert.notEqual(fields[14], (await seal())[14]);
  await checkProof(sender, service, fields);
  await assert.rejects(openEnvelope(hpke, phone, grant, service, fields));
  await assert.rejects(openEnvelope(hpke, phone, grant === limited ? full : limited, signer, fields));
  await assert.rejects(openEnvelope(hpke, peer, grant, signer, fields));
  // Supply the complete public binding directly to another reader.
  await assert.rejects(excluded.open(unhex(fields[11]), unhex(fields[12]),
    encode([...fields.slice(0, 11), request[13]]), encode(fields.slice(0, 3))), { name: "OperationError" });
  await assert.rejects(open(fields.slice(0, -1)));
  await assert.rejects(open([...fields, ""]));
  for (const [i, field] of fields.entries())
    await assert.rejects(open(fields.with(i, (field.startsWith("0") ? "1" : "0") + field.slice(1))));

  // Even a new signature cannot rebind ciphertext to a different membership tip.
  const key = await matchKey(sender.recordKey, signer);
  await assert.rejects(open(await signed(key, fields.slice(0, -1).with(8, nonce()))));
  const query = await inbox(phone, tip, grant, "12");
  assert.deepEqual(query, ["mood-observer", "1", "inbox", ...root.slice(3, 7), request[8], tip,
    await hash(grant), "12"]);
  await checkProof(phone, request[10], query);
  await assert.rejects(proveEnvelope(peer, query, nonce()));
}

const foreign = await createIdentity(root[3], randomUUID());
const { verifier: foreignVerifier, ...other } = foreign.identity;
await assert.rejects(sealEnvelope(hpke, other, tip, request, limited, payload));
await assert.rejects(sealEnvelope(hpke, phone, tip, request, limited, payload));
await assert.rejects(sealEnvelope(hpke, active, tip, peer.request, limited, payload));
await assert.rejects(sealEnvelope(hpke, active, tip, request, limited, "X".repeat(131072)));
for (const cursor of ["-1", "01", "9223372036854775808"]) await assert.rejects(inbox(phone, tip, limited, cursor));
await assert.rejects(inbox(phone, tip, full.with(-1, nonce(64)), ""));
console.log("Encrypted relay from two writers, grant changes, scope, altered envelopes and service proofs passed.");
