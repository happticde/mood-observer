import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createIdentity, digest, matchKey } from "../../client/identity.ts";
import { conflicts, exchange, recoverWriter, recoveryAuthorization, revocation } from "./revision-client.mjs";
import * as hpke from "../interop/web/hpke.mjs";

const { hash, nonce, prefix, signed } = exchange;
const { observe, review } = conflicts;
const { identity, document, approvalKey } = await createIdentity(randomUUID(), randomUUID());
const { enrollment } = identity, { root } = enrollment;
const writer = await matchKey(identity.recordKey, root[9]);
const first = { id: root[7], key: await matchKey(approvalKey, root[10]) };
const initial = await hash(root);
const header = purpose => ["mood-observer", "1", purpose, ...root.slice(3, 7), initial];

async function applicant() {
  const { identity, approvalKey } = await exchange.newApplicant(enrollment);
  const { request } = identity;
  return { request, id: request[8], key: await matchKey(approvalKey, request[12]), identity };
}

async function pair(full) {
  const peer = await applicant();
  const { request, identity, key } = peer;
  const { offer, expected } = await exchange.createOffer(hpke, request, nonce(), writer);
  const service = await matchKey(identity.serviceKey, request[10]);
  const answer = await signed(service, await exchange.answerBody(request, offer, expected));
  const approval = await signed(first.key, await exchange.approvalBody(request, offer, expected, answer));
  const grant = [request, approval];
  if (full) {
    const limited = await hash(approval);
    const ask = await signed(key, [...prefix(request, "pair-full-request"), limited, nonce()]);
    grant.push(ask, await signed(first.key, [...prefix(request, "pair-peer-full"), limited, await hash(ask)]));
  }
  return { ...peer, grant };
}

const phone = await pair(true), reader = await pair(false);
const grants = [phone.grant, reader.grant].sort(([a], [b]) => a[8].localeCompare(b[8]));
const grantHash = await hash(grants);
const receive = (ledger, changes, branch) => observe(root, ledger, { grants, changes, branch });
const remove = async (target, actor) => [...await signed(actor.key, [...header("revoke"), target.id, actor.id,
  initial, String(Date.now()), nonce()]), ""];
const grant = async (actor, { request, id }, parent = initial) => ({ request,
  fields: await signed(actor.key, [...header("grant-limited"), id, actor.id, parent, await hash(request), nonce(16)]) });
const tablet = await applicant(), child = await applicant();
const add = await grant(phone, tablet), dependent = await grant(tablet, child, await hash(add.fields));
const branch = [add, dependent];
const removePhone = await remove(phone, first), removeReader = await remove(reader, first);
const parent = await hash(removePhone);

// Invalid evidence cannot add a revocation. Check the actor at the claimed parent,
// including a valid signature from a signer who had already been removed there.
const foreign = await createIdentity(root[3], randomUUID());
await assert.rejects(observe(foreign.identity.enrollment.root, undefined, { grants, changes: [removePhone] }));
await assert.rejects(receive(undefined, [await remove(first, reader)]));
await assert.rejects(receive(undefined, [removePhone.with(8, reader.id)]));
await assert.rejects(receive(undefined, [removePhone], [await grant(phone, tablet, parent)]));
await assert.rejects(receive(undefined, [], [dependent]));
await assert.rejects(receive(undefined, [], [{ ...add, request: child.request }]));
await assert.rejects(receive(undefined, [], [{ ...add, fields: add.fields.with(9, first.id) }]));

const expected = [parent, await hash(dependent.fields)].sort();
let fork;
for (const grantFirst of [true, false]) {
  let ledger = grantFirst ? await receive(undefined, [], branch) : await receive(undefined, [removePhone]);
  ledger = grantFirst ? await receive(ledger, [removePhone]) : await receive(ledger, [], branch);
  const state = review(ledger);
  assert.ok(state.restricted && state.notice);
  assert.deepEqual(state.tips, expected);
  assert.deepEqual(state.revoked, [phone.id]);
  assert.deepEqual(state.suspended, [tablet.id, child.id].sort());
  // Replay the grant prefix and each sibling after a serialization boundary.
  ledger = await receive(structuredClone(ledger), [], [add]);
  ledger = await receive(ledger, [removePhone]);
  ledger = await receive(ledger, [], branch);
  assert.deepEqual(review(ledger), state);
  fork = await receive(ledger, [removeReader]);
}

const current = review(fork);
assert.deepEqual(current.tips, [...expected, await hash(removeReader)].sort());
assert.deepEqual(current.revoked, [phone.id, reader.id].sort());
async function successor({ tips, revoked, suspended }, signer = first) {
  return signed(signer.key, [...header("resolve"), grantHash, signer.id, parent,
    tips.join(","), revoked.join(","), suspended.join(",")]);
}

// Each incomplete resolution has a valid signature. Even the partial tip
// list covers two verified branches, missing only the second removal.
for (const partial of [
  { tips: expected },
  { revoked: [phone.id] },
  { suspended: [tablet.id] },
]) {
  const row = await successor({ ...current, ...partial });
  await assert.rejects(receive(fork, [removePhone, row]));
  assert.deepEqual(review(fork), current);
}
await assert.rejects(receive(fork, [removePhone, await successor(current, reader)]));
const resolved = await successor(current);
const complete = await receive(fork, [removePhone, resolved]);
assert.equal(review(complete).restricted, false);
assert.deepEqual(review(complete).revoked, current.revoked);
assert.deepEqual(review(complete).suspended, current.suspended);
assert.deepEqual(review(complete).tips, [await hash(resolved)]);
assert.deepEqual(review(await receive(complete, [], branch)), review(complete));
// A returning client sees the committed successor before either covered sibling.
const returning = await receive(undefined, [removePhone, resolved]);
const replayed = await receive(await receive(returning, [removeReader]), [], branch);
assert.deepEqual(review(replayed), review(complete));
const late = await remove(reader, phone);
const reopened = review(await receive(complete, [late]));
assert.ok(reopened.restricted);
assert.deepEqual(reopened.tips, [await hash(resolved), await hash(late)].sort());
assert.deepEqual(reopened.revoked, current.revoked);
console.log("Signed grant ancestry, late siblings, complete resolution and rejected omissions passed.");

const removeFirst = await remove(first, phone);
for (const [a, b] of [[removeFirst, removePhone], [removePhone, removeFirst]]) {
  const mutual = await receive(await receive(undefined, [a]), [b]);
  const state = review(mutual);
  assert.ok(state.restricted);
  assert.deepEqual(state.revoked, [first.id, phone.id].sort());
  assert.deepEqual(state.tips, [parent, await hash(removeFirst)].sort());
  await assert.rejects(receive(mutual, [removePhone, await successor(state)]));
  await assert.rejects(receive(mutual, [removePhone, await successor(state, reader)]));
}

const authority = await recoveryAuthorization(document, enrollment);
async function recover() {
  const { identity: next } = await recoverWriter(document, enrollment);
  const transition = await signed(authority, [...header("recover"), initial, grantHash, nonce(16),
    await hash(next.enrollment.root), await digest(new Uint8Array(32))]);
  return { transition, enrollment: next.enrollment };
}
const left = await recover(), right = await recover();
await assert.rejects(receive(undefined, [], [{ ...left, enrollment: right.enrollment }]));
await assert.rejects(receive(undefined, [], [{ ...left, transition: left.transition.with(9, nonce()) }]));
for (const [a, b] of [[left, right], [right, left]]) {
  const one = await receive(undefined, [], [a]);
  const both = await receive(one, [], [b]);
  const state = review(both);
  assert.ok(state.restricted && state.tips.length === 2);
  assert.deepEqual(review(await receive(both, [], [a])), state);
  // Even an otherwise eligible peer cannot settle two recovery attempts.
  const withRemoval = await receive(both, [removePhone]);
  await assert.rejects(receive(withRemoval, [removePhone, await successor(review(withRemoval))]));
}
console.log("Mutual revocations and competing recoveries in both orders require fresh recovery.");

// A later complete successor can cover an earlier partial one plus a
// sibling that reached this client before either resolution arrived.
const firstResolution = await successor({ ...current, tips: expected, revoked: [phone.id] });
const priorTip = await hash(firstResolution);
const final = await signed(first.key, [...header("resolve"), grantHash, first.id, priorTip,
  [priorTip, await hash(removeReader)].sort().join(), current.revoked.join(), current.suspended.join()]);
const repaired = await receive(fork, [removePhone, firstResolution, final]);
assert.deepEqual(review(repaired).tips, [await hash(final)]);
assert.deepEqual(review(repaired).revoked, current.revoked);

// A local pin may be an ancestor of a covered tip on the other branch.
// The service chain never contained that pin.
let pinned = parent;
const childRemoval = [...await signed(first.key, [...header("revoke"), reader.id, first.id, parent,
  String(Date.now()), nonce()]), ""];
const extended = await receive(fork, [removePhone, childRemoval]);
const joined = await signed(first.key, [...header("resolve"), grantHash, first.id, await hash(removeReader),
  ...conflicts.coverage(extended)]);
const joinedTip = await hash(joined);
const history = { grants, changes: [removeReader, joined], confirmations: [] };
const relay = {
  challenge: async () => nonce(),
  async revocations(_, request) {
    if (request) history.confirmations.push([...request.fields, request.proof]);
    return structuredClone(history);
  },
};
const controls = revocation.revocations(identity, relay, async () => first.key, async () => {}, () => pinned,
  async tip => { pinned = tip; }, undefined, extended);
assert.equal((await controls.sync()).at(-1), joinedTip);
assert.equal(pinned, joinedTip);
console.log("Late catch-up through a partial successor and a covered ancestor passed.");
