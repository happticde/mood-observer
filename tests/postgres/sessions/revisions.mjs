import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { sign, verifyActiveIdentity } from "../../../client/identity.ts";
import { openDevice, openRecovery, prepareRevision, proveRevision, recoveryAuthorization } from "../../devices/revision-client.mjs";
import { checkPairing, checkPairingRows } from "./pairing.mjs";
import { checkBlocks } from "./blocks.mjs";
import { checkResets } from "./resets.mjs";
import { checkRevocations } from "./revocations.mjs";
import { checkRecovery } from "./recovery.mjs";
import * as hpke from "../../interop/web/hpke.mjs";

const json = JSON.stringify;
const receipt = ({ record, device }) => [
  createHash("sha256").update(json(record.slice(0, -1))).digest("hex"), record, device,
];

// Inspect the exact committed bytes independently, including the recovery copy hidden from the runtime.
async function checkDatabase(sql, name, writers) {
  const rows = sql(`SELECT account_id, encode(history_id, 'hex'), encode(operation_id, 'hex'), encode(r.receipt, 'hex'),
      convert_from(record, 'UTF8'), convert_from(device, 'UTF8'), convert_from(recovery, 'UTF8'),
      convert_from(root, 'UTF8'), encode(signature, 'hex'), encode(package, 'hex'), encode(proof, 'hex'),
      convert_from(recipient, 'UTF8'), encode(parent_id, 'hex')
    FROM mood.revisions r JOIN mood.first_enrollments USING (account_id)`, "mood_migration", name).split("\n");
  assert.equal(rows.length, writers.length);
  for (const { revision, enrollment, document, intent, grant } of writers) {
    const { root, signature, package: sealed, proof } = enrollment;
    const operation = revision.record[9];
    const row = rows.find(value => value.startsWith([root[4], root[5], operation, ""].join("|")));
    const expected = [root[4], root[5], operation, receipt(revision)[0], json(revision.record),
      json(revision.device), json(revision.recovery), json(root), signature, sealed, proof, json(revision.recipient),
      revision.record[10].slice(32)];
    assert.ok(row === expected.join("|"), "Unexpected committed revision or enrollment");
    const [record, device, recovery, savedRoot, savedSignature, savedPackage, savedProof] = row.split("|").slice(4);
    const source = { root: JSON.parse(savedRoot), signature: savedSignature, package: savedPackage, proof: savedProof };
    const stored = { record: JSON.parse(record), device: JSON.parse(device), recovery: JSON.parse(recovery) };
    assert.ok(await openRecovery(hpke, document, source, operation, stored, grant) === intent, "Recovery mismatch");
  }

  const [a, b] = writers.map(writer => writer.enrollment.root[4]);
  assert.ok([a, b].every(id => /^[a-f0-9-]{36}$/.test(id)));
  const read = "SELECT current_setting('app.account_id', true), account_id, encode(receipt, 'hex') FROM mood.revisions;";
  const visible = sql(`BEGIN; SET LOCAL app.account_id = '${a}'; ${read}
    DO $$ BEGIN
      INSERT INTO mood.revisions (account_id, history_id, operation_id, record, device, recovery, receipt)
        SELECT '${b}', history_id, operation_id, record, device, device, receipt FROM mood.revisions;
      RAISE EXCEPTION 'Foreign revision insert succeeded';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END $$;
    COMMIT; ${read}
    BEGIN; SET LOCAL app.account_id = '${b}'; ${read} ROLLBACK; ${read}`, "mood_runtime", name);
  const expected = writers.map(writer => {
    const account = writer.enrollment.root[4];
    return [account, account, receipt(writer.revision)[0]].join("|");
  });
  assert.ok(visible.split("\n").sort().join() === expected.sort().join(), "Revision scope leaked");
  const privileges = sql(`SELECT has_column_privilege('mood_runtime', 'mood.revisions', 'recovery', 'SELECT'),
    has_table_privilege('mood_runtime', 'mood.revisions', 'UPDATE,DELETE,TRUNCATE'),
    has_any_column_privilege('mood_admin', 'mood.revisions', 'SELECT,INSERT,UPDATE')`, "mood_migration", name);
  assert.equal(privileges, "f|f|f");
}

export async function checkRevisions({ request, other, concurrent, race, raceBlocks, raceCode, sql, pending,
    activated, remember, restore, login, bob, restart }) {
  const { identity } = pending;
  const operation = activated.revision.record[9];
  const intent = randomBytes(32).toString("hex"), changed = randomBytes(32).toString("hex");
  for (const value of [intent, changed, activated.intent]) remember(value);
  const revision = await prepareRevision(hpke, identity, operation, intent);
  const replacement = await prepareRevision(hpke, identity, operation, changed);
  const { record, device, recovery } = revision;
  const first = await login(), second = await login();
  const count = () => sql("SELECT count(*) FROM mood.revisions");

  async function signed(handle, body = revision, signer = identity) {
    const response = await request("/revision-challenge", handle, {});
    assert.equal(response.status, 200);
    const { challenge } = await response.json();
    assert.ok(/^[0-9a-f]{64}$/.test(challenge));
    remember(challenge);
    return { ...body, challenge, proof: await proveRevision(signer, body, challenge) };
  }

  async function checkReceipt(response, status, expected) {
    assert.equal(response.status, status);
    const text = await response.text();
    assert.ok(text === (status === 200 ? json({ receipt: receipt(expected) }) : ""), "Unexpected receipt");
    if (status === 200) return JSON.parse(text).receipt;
  }

  async function submit(handle, body, status, send = request, expected = revision) {
    return checkReceipt(await send("/revisions", handle, body), status, expected);
  }

  const initial = activated.additional.length + 1;
  assert.equal(Number(count()), initial);
  assert.equal((await request("/revision-challenge", "", {})).status, 401);
  const wrongSession = await signed(first);
  const account = pending.enrollment.root[4];
  assert.ok(/^[a-f0-9-]{36}$/.test(account));
  const challenges = "SELECT encode(digest, 'hex') FROM mood.revision_challenges;";
  const visible = sql(`${challenges} BEGIN; SET LOCAL app.account_id = '${account}';
    ${challenges} ROLLBACK;`, "mood_runtime");
  assert.ok(visible === createHash("sha256").update(wrongSession.challenge, "hex").digest("hex"),
    "Unexpected session challenge scope or digest");
  await submit("", wrongSession, 401);
  await submit(first, wrongSession, 401, other.request);
  await submit(second, wrongSession, 400);
  await submit(activated.handle, wrongSession, 400);
  const expired = await signed(first);
  await submit(first, wrongSession, 400);
  sql("UPDATE mood.revision_challenges SET expires_at = clock_timestamp()");
  await submit(first, expired, 400);
  await submit(first, { ...await signed(first), proof: pending.enrollment.proof }, 400);
  await submit(first, { ...await signed(first), ...replacement }, 400);
  await submit(first, { ...await signed(first), extra: "unexpected" }, 400);

  const { recordKey } = await verifyActiveIdentity(identity);
  const resign = async fields => fields.with(-1, await sign(recordKey, Buffer.from(json(fields.slice(0, -1)))));
  // Sign each altered upload afresh so that the service must check the inner signatures and scope.
  for (const change of [
    activated.revision, { record: record.with(4, activated.enrollment.root[4]) },
    { record: record.with(6, randomBytes(16).toString("hex")) }, { record: record.with(-1, device.at(-1)) },
    { device: activated.revision.device }, { recovery: activated.revision.recovery },
    { device: replacement.device }, { recovery: replacement.recovery },
    { device: device.with(-1, record.at(-1)) }, { recovery: recovery.with(-1, device.at(-1)) },
    { device: recovery, recovery: device }, { record: [...record, "extra"] },
    // Even the correct writer cannot substitute the recipient, grant or signed record reference.
    { device: await resign(device.with(10, activated.enrollment.root[11])) },
    { recovery: await resign(recovery.with(8, activated.revision.recovery[8])) },
    { recovery: await resign(recovery.with(9, replacement.recovery[9])) },
    { device: await resign(device.with(11, recovery[11])) },
    { recovery: await resign(recovery.with(11, "04" + "0".repeat(128))) },
  ]) await submit(first, await signed(first, { ...revision, ...change }), 400);
  // Only the other account owns this operation so far.
  const amend = (parent, id = randomBytes(16).toString("hex")) =>
    prepareRevision(hpke, identity, id, changed, undefined, undefined, parent);
  await submit(first, await signed(first, await amend(operation)), 409);
  assert.equal(Number(count()), initial);

  const attempt = await signed(first), duplicate = await signed(second);
  await race(() => submit(first, attempt, 200), () => submit(second, duplicate, 200, concurrent.request));
  await submit(first, attempt, 400);
  const original = await submit(first, await signed(first, replacement), 200);
  assert.ok(await openDevice(hpke, identity, operation, original) === intent, "Replaced committed intent");
  assert.equal(Number(count()), initial + 1);

  // Two valid edits observed the same parent. Either service can win.
  const results = [];
  async function contender(handle, send) {
    const edit = await amend(operation);
    const body = await signed(handle, edit);
    return async () => {
      const response = await send("/revisions", handle, body);
      results.push({ edit, response });
    };
  }
  await race(await contender(first, request), await contender(second, concurrent.request));
  results.sort((a, b) => a.response.status - b.response.status);
  const [winner, stale] = results;
  await checkReceipt(winner.response, 200, winner.edit);
  await checkReceipt(stale.response, 409);
  await submit(first, await signed(first, stale.edit), 409);
  const successor = await amend(winner.edit.record[9]);
  await submit(second, await signed(second, successor), 200, request, successor);
  const wrongParent = await amend(operation, successor.record[9]);
  await submit(second, await signed(second, wrongParent), 409);
  await submit(first, await signed(first, winner.edit), 200, request, winner.edit);
  await submit(second, await signed(second), 200);
  assert.equal(Number(count()), initial + 3);
  console.log("Foreign parent, concurrent changes, stale retry and replay after a successor passed.");

  const loggedOut = await signed(first);
  assert.equal((await request("/logout", first, {})).status, 204);
  await submit(first, loggedOut, 401);
  const writers = [activated, { ...pending, revision, intent },
    ...[winner.edit, successor].map(revision => ({ ...pending, revision, intent: changed })),
    ...activated.additional.map(entry => ({ ...activated, ...entry }))];
  await checkDatabase(sql, "first", writers);
  const authority = await recoveryAuthorization(pending.document, pending.enrollment);
  const pairing = await checkPairing({ request, other, sql, pending: { ...pending, authority, revision },
    activated, remember, login });
  writers.push({ ...pending, ...pairing.stored });
  async function interruptWorker(change, handle = second, status = 400) {
    const queued = await prepareRevision(hpke, identity, randomBytes(16).toString("hex"), intent);
    const body = await signed(handle, queued);
    await Promise.all([
      request("/probe/revision-worker", handle, body).then(async response => {
        assert.equal(response.status, status);
        assert.ok(await response.text() === "");
      }),
      (async () => {
        assert.equal((await request("/probe/paused", handle)).status, 204);
        try {
          assert.equal(Number(count()), writers.length + pairing.authored.length);
          await change();
        } finally {
          assert.equal((await request("/probe/resume", handle, {})).status, 204);
        }
      })(),
    ]);
    assert.equal(Number(count()), writers.length + pairing.authored.length);
    return { body, queued };
  }
  await checkBlocks({ request, concurrent, raceBlocks, sql, login, remember, activated,
    root: pending.enrollment.root, authority, pairing, interruptWorker,
    retry: async status => submit(second, await signed(second), status, concurrent.request) });
  const paired = checkPairingRows(sql, "first");
  // Both writers have encrypted edits ready. Only the unaffected account
  // can still commit with a challenge and session issued before the reset.
  async function resetWhileQueued(change) {
    const handle = await login();
    const foreign = await prepareRevision(hpke, activated.identity, randomBytes(16).toString("hex"), changed);
    const ready = await signed(activated.handle, foreign, activated.identity);
    const { body, queued } = await interruptWorker(change, handle, 401);
    await submit(handle, body, 401);
    await submit(activated.handle, ready, 200, request, foreign);
    writers.push({ ...activated, revision: foreign, intent: changed });
    const fresh = await login();
    await submit(fresh, body, 400);
    await submit(fresh, { ...await signed(fresh, queued), proof: body.proof }, 400);
    await submit(fresh, await signed(fresh, queued), 200, request, queued);
    writers.push({ ...pending, revision: queued, intent });
  }
  await checkResets({ request, concurrent, sql, bob, pending, activated, pairing, remember, login, raceCode,
    resetWhileQueued });
  assert.ok(paired === checkPairingRows(sql, "first"), "Password reset changed grants, blocks or copies");
  await restart(); // Start a separate budget for permanent removal and reset attempts.
  await checkRevocations({ request, concurrent, raceBlocks, sql, login, remember, activated,
    root: pending.enrollment.root, authority, pairing, interruptWorker,
    async retry(handle, queued, tip) {
      await submit(handle, await signed(handle, queued), 400);
      const rotated = await prepareRevision(hpke, identity, queued.record[9], intent, tip);
      assert.ok(rotated.record[8] === tip && rotated.record[13] !== queued.record[13]);
      await submit(handle, await signed(handle, rotated), 200, concurrent.request, rotated);
      writers.push({ ...pending, revision: rotated, intent });
    },
    async rejectWriter(handle, tip) {
      const attempt = await prepareRevision(hpke, identity, randomBytes(16).toString("hex"), intent, tip);
      await submit(handle, await signed(handle, attempt), 400);
    },
  });
  writers.push(...pairing.authored.map(entry => ({ ...pending, ...entry })));
  const revoked = checkPairingRows(sql, "first");
  await checkDatabase(sql, "first", writers);
  await signed(await login());
  restore();
  assert.ok(revoked === checkPairingRows(sql, "restored"), "Restored pairing or revocation mismatch");
  await checkDatabase(sql, "restored", writers);
  console.log("Revision proofs, cross-account collisions, concurrent retries, restored bytes, recovery and isolation passed.");
  await restart();
  await checkRecovery({ request, login, sql, remember, restore, pending, activated, authority, pairing, revision });
}
