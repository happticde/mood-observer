import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { matchKey, sign } from "../../../client/identity.ts";
import { prepareRevision, recoverWriter, recoveryAuthorization, proveRevision } from "../../devices/revision-client.mjs";
import * as hpke from "../../interop/web/hpke.mjs";
import { deviceReset, rejectReset } from "./resets.mjs";
import { checkConflicts } from "./conflicts.mjs";

const digest = value => createHash("sha256").update(value).digest("hex");
const hash = fields => digest(JSON.stringify(fields));
const signature = (key, fields) => sign(key, Buffer.from(JSON.stringify(fields)));

// Exercise the wire format independently of the browser orchestration. One
// authorized limited reader and two known removals survive the B7 fixture.
export async function checkRecovery({ request, login, sql, remember, restore, pending, activated, authority,
    pairing, revision }) {
  const { root } = pending.enrollment;
  const account = root[4], other = activated.enrollment.root[4];
  assert.ok([account, other].every(id => /^[a-f0-9-]{36}$/.test(id)));
  const handle = await login(), old = await login(), aged = await login();
  async function send(path, body, status = 400, bearer = handle) {
    const response = await request(path, bearer, body);
    assert.equal(response.status, status, path);
    if (status === 200) return response.json();
    assert.ok(await response.text() === "", "Unexpected rejection body");
  }
  async function nonce(bearer = handle) {
    const { challenge } = await send("/revision-challenge", {}, 200, bearer);
    remember(challenge);
    return challenge;
  }
  const state = "/recovery-state", read = "/recovery-read", commit = "/recovery-commit";
  await send(state, {}, 401, "");
  sql(`UPDATE mood.sessions SET authenticated_at = clock_timestamp() - interval '6 minutes'
    WHERE verifier = decode('${digest(aged)}', 'hex')`);
  await send(state, {}, 400, aged);
  const { recovery } = await send(state, {}, 200);
  assert.ok(isDeepStrictEqual(recovery.enrollment, pending.enrollment) && !recovery.archives.length &&
    !recovery.transition && !JSON.stringify(recovery).includes(revision.record[13]));
  const { grants, changes } = recovery.state;
  assert.ok(isDeepStrictEqual(grants, pairing.grants) && changes.length === 2);
  const scope = [...root.slice(3, 7), hash(root)], profile = ["mood-observer", "1"];
  async function proof(bearer = handle, key = authority) {
    const challenge = await nonce(bearer);
    return { challenge, after: "", proof: await signature(key, [...profile, "recovery-read", ...scope, "", challenge]) };
  }
  const foreign = await recoveryAuthorization(activated.document, activated.enrollment);
  await send(read, await proof(aged), 400, aged);
  await send(read, await proof(handle, foreign));
  await send(read, await proof(activated.handle), 400, activated.handle);
  await send(read, { ...await proof(), after: revision.record[9] });
  const challenge = await proof();
  const page = await send(read, challenge, 200);
  assert.ok(page.batch.revisions.length && page.batch.revisions.every(({ record }) => record[4] === account));
  await send(read, challenge);
  const unused = await proof(old);
  const outstanding = await deviceReset(request, remember, root, pairing.limited);

  const { identity, approvalKey } = await recoverWriter(pending.document, pending.enrollment);
  const { verifier, ...active } = identity, { enrollment } = active, next = enrollment.root;
  for (const secret of [approvalKey, identity.serviceKey, identity.recordKey, identity.recipientKey]) remember(secret);
  const fields = [...profile, "recover", ...scope, hash(changes.at(-1)), hash(grants), randomBytes(16).toString("hex"),
    hash(next), digest(Buffer.from(verifier, "hex"))];
  async function prepare(body = fields, bearer = handle, key = authority) {
    const transition = [...body, await signature(key, body)];
    const challenge = await nonce(bearer);
    return { transition, enrollment, verifier, challenge,
      proof: await signature(key, [...profile, "recovery-commit", hash(transition), next[7], challenge]) };
  }
  const history = (name = "first") => digest(sql(`SELECT to_jsonb(r) FROM mood.revisions r
    WHERE account_id = '${account}' ORDER BY operation_id`, "mood_migration", name));
  const code = () => sql(`SELECT encode(replacement_verifier, 'hex') FROM mood.local_accounts
    WHERE account_id = '${account}'`);
  const original = history(), reset = code();
  await send(commit, await prepare(fields, aged), 400, aged);
  await send(commit, await prepare(fields, activated.handle), 400, activated.handle);
  await send(commit, await prepare(fields, handle, foreign));
  await send(commit, await prepare(fields.with(8, hash(changes[0]))));
  await send(commit, await prepare(fields.with(9, hash(grants.slice(1)))));
  await send(commit, await prepare(fields.with(2, "fresh-start")));
  await send(commit, { ...await prepare(), enrollment: activated.enrollment });
  const bad = await prepare();
  await send(commit, { ...bad, proof: bad.transition.at(-1) });
  await send(commit, bad);
  assert.ok(isDeepStrictEqual((await send(state, {}, 200)).recovery, recovery) && original === history());

  const attempt = await prepare();
  // The writer is already revoked. Pause an account job that is still
  // permitted before recovery and must lose its session on retry.
  const worker = await login();
  await Promise.all([
    send("/probe/worker", { accountId: account, operationId: randomUUID() }, 401, worker),
    (async () => {
      assert.equal((await request("/probe/paused", worker)).status, 204);
      try {
        const result = await send(commit, attempt, 200);
        assert.ok(isDeepStrictEqual(result.transition, attempt.transition));
      } finally {
        assert.equal((await request("/probe/resume", activated.handle, {})).status, 204);
      }
    })(),
  ]);
  assert.equal(sql("SELECT count(*) FROM mood.account_operations"), "0");
  for (const previous of [handle, old, aged]) assert.equal((await request("/session", previous)).status, 401);
  assert.equal((await request("/session", activated.handle)).status, 200);
  await rejectReset(request, outstanding);
  assert.ok(reset && code() === reset && original === history());
  const current = await login();
  await send(read, unused, 400, current);
  await send(commit, await prepare(fields, current), 400, current);
  await send("/enrollment", pending.enrollment, 400, current);
  await send("/revocations", { fingerprint: hash(root) }, 400, current);
  const access = (await send("/devices", {}, 200, current)).devices;
  assert.ok(access.entries.length === 1 && access.entries[0].id === next[7] && access.entries[0].full);
  const saved = (await send(state, {}, 200, current)).recovery;
  assert.ok(isDeepStrictEqual(saved.enrollment, enrollment) && isDeepStrictEqual(saved.transition, attempt.transition) &&
    isDeepStrictEqual(saved.archives, [{ enrollment: pending.enrollment, state: recovery.state,
      transition: attempt.transition }]));
  // The recovered history still has the peer's revision, but its original
  // recipient copy belongs to a different generation.
  const syncChallenge = await nonce(current);
  const syncProof = await signature(await matchKey(active.serviceKey, next[8]),
    [...profile, "sync", ...next.slice(3, 8), hash(next), syncChallenge]);
  const synced = await send("/sync", { challenge: syncChallenge, proof: syncProof }, 200, current);
  assert.ok(isDeepStrictEqual(synced, { revisions: [] }));
  const previous = await prepareRevision(hpke, active, randomBytes(16).toString("hex"),
    pairing.stored.intent, undefined, undefined, pairing.stored.revision.record[9]);
  const freshChallenge = await nonce(current);
  await send("/revisions", { ...previous, challenge: freshChallenge,
    proof: await proveRevision(active, previous, freshChallenge) }, 409, current);
  const oldChallenge = await nonce(current);
  await send("/revisions", { ...revision, challenge: oldChallenge,
    proof: await proveRevision(pending.identity, revision, oldChallenge) }, 400, current);
  const grant = grants.find(([request]) => request[8] === pairing.limited.id);
  for (const row of [grant[0], grant[1]]) {
    const challenge = await nonce(current);
    const key = row === grant[0] ? pairing.limited.serviceKey : pairing.writer.serviceKey;
    const proof = await signature(key, [...row.slice(0, 9).with(2, "pair-service"), challenge, hash(row)]);
    await send("/pairing", { fields: row, challenge, proof }, 400, current);
  }

  await nonce(current);
  await deviceReset(request, remember, next, { id: next[7], key: await matchKey(approvalKey, next[10]) });
  restore("recovered");
  const durable = name => digest(sql(`SELECT to_jsonb(h) FROM mood.history_transitions h ORDER BY ordinal;
    SELECT to_jsonb(e) FROM mood.first_enrollments e ORDER BY account_id;
    SELECT to_jsonb(d) FROM mood.device_access d ORDER BY account_id`, "mood_migration", name));
  assert.ok(original === history("recovered") && durable("first") === durable("recovered"));
  for (const name of ["first", "recovered"]) {
    assert.equal(sql(`SELECT count(*) FROM mood.delivery_messages WHERE account_id = '${account}'`,
      "mood_migration", name), "0");
    const visible = sql(`SELECT account_id FROM mood.history_transitions;
      BEGIN; SET LOCAL app.account_id = '${other}'; SELECT account_id FROM mood.history_transitions; COMMIT;
      BEGIN; SET LOCAL app.account_id = '${account}'; SELECT account_id FROM mood.history_transitions; COMMIT;
      SELECT account_id FROM mood.history_transitions`, "mood_runtime", name);
    assert.ok(visible === account);
    assert.equal(sql(`SELECT has_column_privilege('mood_runtime', 'mood.history_transitions', 'evidence', 'SELECT'),
      has_table_privilege('mood_runtime', 'mood.history_transitions', 'INSERT,UPDATE,DELETE,TRUNCATE'),
      has_any_column_privilege('mood_admin', 'mood.history_transitions', 'SELECT,INSERT,UPDATE')`,
      "mood_migration", name), "f|f|f");
  }
  console.log("Recovery proofs, stale grants, interrupted worker, retained history and isolated archive restore passed.");
  await checkConflicts({ request, login, sql, remember, restore, activated, authority,
    document: pending.document, active, approvalKey });
}
