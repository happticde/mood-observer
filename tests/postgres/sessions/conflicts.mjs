import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { matchKey, sign, verifyActiveIdentity } from "../../../client/identity.ts";
import { prepareRevision, proveRevision, recoverWriter } from "../../devices/revision-client.mjs";
import * as hpke from "../../interop/web/hpke.mjs";
import { comparison } from "./pairing.mjs";
import { deviceReset, rejectReset } from "./resets.mjs";

const digest = value => createHash("sha256").update(value).digest("hex");
const hash = fields => digest(JSON.stringify(fields));
const nonce = (bytes = 32) => randomBytes(bytes).toString("hex");
const signature = (key, fields) => sign(key, Buffer.from(JSON.stringify(fields)));
const signed = async (key, fields) => [...fields, await signature(key, fields)];
const profile = ["mood-observer", "1"];

// Independently sign each request, including the malformed successors. The
// service checks its serialized parent. Browsers check the other branch tips.
export async function checkConflicts({ request, login, sql, remember, restore, activated, authority,
    document, active, approvalKey }) {
  const { root } = active.enrollment, scope = [...root.slice(3, 7), hash(root)];
  const account = root[4], other = activated.enrollment.root[4];
  assert.ok([account, other].every(id => /^[a-f0-9-]{36}$/.test(id)));
  const handle = await login(), worker = await login();
  const key = await matchKey(approvalKey, root[10]);
  const { serviceKey, recordKey } = await verifyActiveIdentity(active);
  async function send(path, body, status = 400, session = handle) {
    const response = await request(path, session, body);
    assert.equal(response.status, status, path);
    if (status === 200) return response.json();
    assert.ok(await response.text() === "", "Unexpected rejection body");
  }
  async function issue(session = handle) {
    const { challenge } = await send("/revision-challenge", {}, 200, session);
    remember(challenge);
    return challenge;
  }
  async function pair(fields, signer, status = 400) {
    const challenge = await issue();
    const proof = await signature(signer, [...fields.slice(0, 9).with(2, "pair-service"), challenge, hash(fields)]);
    await send("/pairing", { fields, challenge, proof }, status);
  }
  const configuration = peer => signed(recordKey, [...peer.prefix("pair-config"), hash(peer.grant), ...peer.config]);
  const reader = await comparison(root, key, remember), pending = await comparison(root, key, remember);
  for (const applicant of [reader, pending]) {
    await pair(applicant.request, applicant.serviceKey, 200);
    await pair(applicant.grant, serviceKey, 200);
    if (applicant === reader) await pair(await configuration(reader), serviceKey, 200);
  }
  const grants = [[reader.request, reader.grant]];
  const target = { id: reader.request[8], key: reader.approval };
  const before = await deviceReset(request, remember, root, target);
  const path = "/revocations";
  const separate = (await send(path, {}, 200, activated.handle)).state;
  const tips = [nonce(), nonce()].sort(), removed = nonce(16);
  const intent = [...profile, "resolve", ...scope, hash(grants), root[7], hash(root), tips.join(","), removed, target.id];
  async function attempt(body, signer = key, session = handle, prover = signer) {
    const fields = await signed(signer, body), challenge = await issue(session);
    const proof = await signature(prover, [...profile, "resolve-commit", hash(fields), challenge]);
    return { fields, challenge, proof };
  }
  for (const invalid of [
    intent.with(4, other), intent.with(8, hash([])), intent.with(10, nonce()), intent.with(11, tips[0]),
    intent.with(11, [tips[0], tips[0]].join(",")), intent.with(11, tips.toReversed().join(",")),
    intent.with(12, target.id), intent.with(13, root[7]),
  ]) await send(path, await attempt(invalid));
  await send(path, await attempt(intent, key, activated.handle), 400, activated.handle);
  await send(path, await attempt(intent, serviceKey));
  await send(path, await attempt(intent, key, handle, serviceKey));
  const limited = intent.with(9, target.id).with(13, "");
  await send(path, await attempt(limited.with(12, root[7]), target.key));
  const unchanged = { grants, changes: [], confirmations: [] };
  assert.ok(isDeepStrictEqual((await send(path, {}, 200)).state, unchanged));

  const change = await attempt(intent);
  const operation = nonce(16), edit = nonce();
  remember(edit);
  const old = await prepareRevision(hpke, active, operation, edit);
  async function upload(revision, session) {
    const challenge = await issue(session);
    return { ...revision, challenge, proof: await proveRevision(active, revision, challenge) };
  }
  await Promise.all([
    send("/probe/revision-worker", await upload(old, worker), 400, worker),
    (async () => {
      await send("/probe/paused", undefined, 204, worker);
      try {
        const { state } = await send(path, change, 200);
        assert.ok(isDeepStrictEqual(state, { grants, changes: [change.fields], confirmations: [] }));
      } finally {
        await send("/probe/resume", {}, 204);
      }
    })(),
  ]);
  const tip = hash(change.fields);
  const count = () => sql(`SELECT count(*) FROM mood.revisions
    WHERE account_id = '${account}' AND operation_id = decode('${operation}', 'hex')`);
  assert.equal(count(), "0");
  await send(path, change);
  await send(path, await attempt(intent));
  const successor = intent.with(10, tip);
  await send(path, await attempt(successor.with(12, "")));
  await send(path, await attempt(successor.with(13, "")));
  await send(path, await attempt(limited.with(10, tip), target.key));
  await rejectReset(request, before);
  await rejectReset(request, await deviceReset(request, remember, root, target));
  await pair(reader.prefix("pair-read"), reader.serviceKey);
  await pair(await configuration(pending), serviceKey);
  await pair(await pending.prove(pending.body.with(8, nonce(16))), pending.serviceKey);
  const fresh = await comparison(root, key, remember);
  await pair(await fresh.prove(fresh.body.with(8, removed)), fresh.serviceKey);
  await pair(fresh.request, fresh.serviceKey, 200);
  await send("/revisions", await upload(old, handle));
  const rotated = await prepareRevision(hpke, active, operation, edit, tip);
  await send("/revisions", await upload(rotated, handle), 200);
  assert.equal(count(), "1");
  assert.ok(isDeepStrictEqual((await send(path, {}, 200, activated.handle)).state, separate));

  const next = await recoverWriter(document, active.enrollment);
  for (const secret of [next.approvalKey, next.identity.serviceKey, next.identity.recordKey, next.identity.recipientKey])
    remember(secret);
  const { enrollment, verifier } = next.identity;
  const recovery = [...profile, "recover", ...scope, tip, hash(grants), nonce(16), hash(enrollment.root),
    digest(Buffer.from(verifier, "hex")), [nonce(), nonce()].sort().join(","), removed, target.id];
  async function recover(body, status = 400) {
    const transition = await signed(authority, body), challenge = await issue();
    const proof = await signature(authority, [...profile, "recovery-commit", hash(transition), enrollment.root[7], challenge]);
    const response = await send("/recovery-commit", { transition, enrollment, verifier, challenge, proof }, status);
    if (response) assert.ok(isDeepStrictEqual(response.transition, transition));
  }
  await recover(recovery.with(13, nonce()));
  await recover(recovery.with(14, ""));
  await recover(recovery.with(15, enrollment.root[7]));
  await recover(recovery, 200);
  const current = await login();
  const saved = (await send("/recovery-state", {}, 200, current)).recovery;
  assert.ok(isDeepStrictEqual(saved.transition.slice(0, -1), recovery) &&
    isDeepStrictEqual(saved.archives.at(-1).state.changes, [change.fields]));
  await issue(current);
  await deviceReset(request, remember, enrollment.root,
    { id: enrollment.root[7], key: await matchKey(next.approvalKey, enrollment.root[10]) });
  restore("resolved");
  for (const name of ["first", "resolved"]) {
    const inspect = `SELECT account_id FROM mood.history_transitions WHERE '${removed}' = ANY(excluded)`;
    const visible = sql(`${inspect};
      BEGIN; SET LOCAL app.account_id = '${other}'; ${inspect}; COMMIT;
      BEGIN; SET LOCAL app.account_id = '${account}'; ${inspect}; COMMIT;`, "mood_runtime", name);
    assert.ok(visible === account);
  }
  console.log("Signed resolution, excluded grants, worker rotation, recovery coverage and isolated restore passed.");
}
