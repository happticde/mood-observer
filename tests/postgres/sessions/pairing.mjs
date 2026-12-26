import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { deviceKeys, hex, matchKey, sign, verifyActiveIdentity } from "../../../client/identity.ts";
import { prepareRevision, proveRevision } from "../../devices/revision-client.mjs";
import * as hpke from "../../interop/web/hpke.mjs";
import { relayProbe } from "./relay.mjs";

const json = JSON.stringify;
const hash = fields => createHash("sha256").update(json(fields)).digest("hex");
const nonce = (bytes = 32) => randomBytes(bytes).toString("hex");
const signature = (key, fields) => sign(key, Buffer.from(json(fields)));
const signed = async (key, fields) => [...fields, await signature(key, fields)];

// Independently sign the wire arrays so a rejected request can still have a valid outer proof.
export async function comparison(root, approver, remember) {
  const keys = await deviceKeys(), target = nonce(16);
  for (const key of keys) remember(hex(key.scalar));
  const [serviceKey, recordKey, approval] = keys.map(key => key.privateKey);
  const prefix = purpose => ["mood-observer", "1", purpose, ...root.slice(3, 7), hash(root), target];
  const body = [...prefix("pair-request"), String(Date.now() + 600000), ...keys.map(key => key.point), nonce()];
  async function prove(fields) {
    return [...fields, await signature(serviceKey, [...fields, "service"]),
      await signature(recordKey, [...fields, "record"]), await signature(approval, [...fields, "approval"])];
  }
  const request = await prove(body);
  // The service only sees opaque comparison values and encrypted envelopes.
  const config = [hpke.hex((await hpke.receiver()).point), nonce(48), nonce(12), nonce()];
  const binding = [hash(request), nonce(), nonce()];
  const answer = await signature(serviceKey, [...prefix("pair-answer"), ...binding, hash(config)]);
  const grant = await signed(approver, [...prefix("pair-approve"), ...binding, answer, hash(config)]);
  const author = enrollment => ({ request, enrollment,
    serviceKey: hex(keys[0].scalar), recordKey: hex(keys[1].scalar), recipientKey: hex(keys[3].scalar) });
  return { prefix, body, prove, request, config, grant, approval, serviceKey, recordKey, author };
}

export async function checkPairing({ request, other, sql, pending, activated, remember, login }) {
  const { identity, authority, revision } = pending;
  const { root } = identity.enrollment;
  const { serviceKey, recordKey } = await verifyActiveIdentity(identity);
  const approver = await matchKey(pending.approvalKey, root[10]);
  const original = await login();
  async function issue(handle) {
    const response = await request("/revision-challenge", handle, {});
    assert.equal(response.status, 200);
    const { challenge } = await response.json();
    remember(challenge);
    return challenge;
  }
  async function authorize(fields, key, handle = original) {
    const challenge = await issue(handle);
    const proof = await signature(key, [...fields.slice(0, 9).with(2, "pair-service"), challenge, hash(fields)]);
    return { fields, challenge, proof };
  }
  async function submit(attempt, expected, handle = original, send = request) {
    const response = await send("/pairing", handle, attempt);
    assert.equal(response.status, Array.isArray(expected) ? 200 : expected);
    assert.ok(await response.text() === (Array.isArray(expected) ? json({ result: expected }) : ""),
      "Unexpected pairing response");
  }
  async function check(fields, key, expected = 400, handle = original) {
    await submit(await authorize(fields, key, handle), expected, handle);
  }

  const expired = await comparison(root, approver, remember);
  await check(expired.request, expired.serviceKey, [expired.request]);
  assert.ok(/^[a-f0-9-]{36}$/.test(root[4]));
  sql(`UPDATE mood.pairings SET expires_at = clock_timestamp() WHERE account_id = '${root[4]}'`);
  await check(expired.grant, serviceKey);
  await check(expired.request, expired.serviceKey);

  const next = await comparison(root, approver, remember);
  const { prefix, body, prove, request: candidate, grant, config, approval, serviceKey: target } = next;
  const author = next.author(identity.enrollment);
  const revisions = [];
  async function sync(handle, status, tip = hash(root), key = serviceKey) {
    const challenge = await issue(handle);
    const proof = await signature(key, ["mood-observer", "1", "sync", ...root.slice(3, 8), tip, challenge]);
    const response = await request("/sync", handle, { challenge, proof });
    assert.equal(response.status, status);
    assert.ok(await response.text() === (status === 200 ? json({ revisions }) : ""), "Unexpected sync data");
    assert.equal((await request("/sync", handle, { challenge, proof })).status, 400);
  }
  // Sign a peer attempt for an operation already owned by the first
  // writer. Only an authorized request reaches the collision check. Neither
  // a conflict nor rejected credentials may disclose the other writer's copy.
  async function collide(handle, status, current, tip = hash(root),
      { peer = next, rootRemoved = false, recipientPoint } = {}) {
    const writer = peer.author(identity.enrollment);
    const attempt = await prepareRevision(hpke, writer, revision.record[9], nonce(), tip, current, undefined, rootRemoved);
    assert.equal(!!attempt.recipient, !rootRemoved);
    if (recipientPoint) attempt.recipient = await signed(peer.recordKey,
      attempt.recipient.slice(0, -1).with(10, recipientPoint));
    const challenge = await issue(handle);
    const proof = await proveRevision(writer, attempt, challenge, rootRemoved);
    const response = await request("/revisions", handle, { ...attempt, challenge, proof });
    assert.equal(response.status, status);
    assert.ok(await response.text() === "", "Unexpected collision evidence");
  }
  const receipt = [...prefix("pair-receipt"), revision.record[9]];
  for (const changed of [body.with(3, randomUUID()), body.with(4, activated.enrollment.root[4]),
    body.with(5, nonce(16)), body.with(6, nonce(16)), body.with(9, String(Date.now() - 60000)),
    body.with(13, root[11]), body.with(13, body[10])]) await check(await prove(changed), target);
  await check(candidate.with(-1, candidate.at(-2)), target);
  await check(candidate, target, 400, activated.handle);
  const attempt = await authorize(candidate, target);
  await submit(attempt, 401, original, other.request);
  await submit(attempt, 401, "");
  await submit(attempt, [candidate]);
  await submit(attempt, 400);
  await check(expired.grant, serviceKey);
  await check(await signed(approval, grant.slice(0, -1)), serviceKey);
  await check(await signed(approver, grant.slice(0, -1).with(11, nonce())), serviceKey);
  await check(grant, target);
  const evidence = [candidate, grant];
  await check(grant, serviceKey, evidence);
  await check(grant, serviceKey, evidence);
  await check(receipt, target);
  await collide(original, 400, grant);

  // A lost approval reply must not allow a new exchange to strand this reader.
  const third = await comparison(root, approver, remember);
  const relay = relayProbe({ request, issue, root, serviceKey, recordKey, peer: next, third });
  await relay.pending(original, next);
  sql(`UPDATE mood.pairings SET expires_at = clock_timestamp() WHERE account_id = '${root[4]}'`);
  await check(third.request, third.serviceKey);
  const fullRequest = await signed(approval, [...prefix("pair-full-request"), hash(grant), nonce()]);
  await check(fullRequest, target);
  const settings = [...prefix("pair-config"), hash(grant), ...config];
  await check(await signed(recordKey, settings.with(-1, nonce())), serviceKey);
  const configuration = await signed(recordKey, settings);
  evidence.push(configuration);
  await check(configuration, serviceKey, evidence);
  await relay.configured(original, activated.handle);
  await check(prefix("pair-read"), target, 400, activated.handle);
  await check(prefix("pair-read"), serviceKey);
  await check(prefix("pair-inspect"), target);
  const source = [...prefix("pair-source"), revision.record[9]];
  const record = [...prefix("pair-record"), hash(revision.record.slice(0, -1))];
  const foreign = hash(activated.revision.record.slice(0, -1));
  await check(source, target);
  await check(source, serviceKey, [revision.record, revision.device]);
  await check(record, target);
  await check(receipt, target, [[record[9]]]);
  await check(receipt.with(9, nonce(16)), target, []);
  await check(receipt, target, 400, activated.handle);
  await check(receipt, serviceKey);
  await sync(original, 200);
  await sync(activated.handle, 400);
  await sync(original, 400, hash(root), target);
  await sync(original, 400, nonce());
  await collide(activated.handle, 400, grant);
  await collide(original, 400, grant, nonce());
  await collide(original, 400, grant, hash(root), { recipientPoint: candidate[13] });
  await collide(original, 400, grant, hash(root), { rootRemoved: true });
  await collide(original, 409, grant);
  evidence.push(fullRequest);
  await check(fullRequest, target, evidence);
  await check(prefix("pair-read"), target, evidence);

  const upgrade = [hash(grant), hash(fullRequest)];
  await check(await signed(approval, [...prefix("pair-peer-full"), ...upgrade]), serviceKey);
  const recovery = [...prefix("pair-recover-full"), ...upgrade];
  const full = await signed(authority, recovery);
  await check(full, authority); // Signed in before the comparison.
  const fresh = await login();
  await check(await signed(approval, recovery), authority, 400, fresh);
  await check(await signed(authority, recovery.with(-1, nonce())), authority, 400, fresh);
  const proof = await authorize(full, authority, fresh);
  evidence.push(full);
  await submit(proof, evidence, fresh);
  await submit(proof, 400, fresh);
  await relay.upgraded(fresh, full);
  await collide(fresh, 400, grant);
  await collide(fresh, 409, full);

  const intent = nonce(), operation = nonce(16);
  remember(intent);
  const paired = await prepareRevision(hpke, author, operation, intent, undefined, full);
  const challenge = await issue(fresh);
  const response = await request("/revisions", fresh, { ...paired, challenge,
    proof: await proveRevision(author, paired, challenge) });
  assert.equal(response.status, 200);
  const digest = hash(paired.record.slice(0, -1));
  assert.ok(await response.text() === json({ receipt: [digest, paired.record, paired.device] }));
  revisions.push({ record: paired.record, recipient: paired.recipient });
  await sync(fresh, 200);
  await check(source.with(9, operation), serviceKey, [paired.record, paired.recipient]);
  await check(receipt.with(9, operation), target, [[digest]]);

  const copy = [...prefix("pair-copy"), hash(full), record[9], candidate[13],
    hpke.hex((await hpke.receiver()).point), nonce(48)];
  for (const changed of [copy.with(9, hash(grant)), copy.with(10, foreign), copy.with(11, root[11])])
    await check(await signed(authority, changed), authority, 400, fresh);
  const delivered = await signed(authority, copy);
  evidence.push(delivered);
  await check(delivered, authority, evidence, fresh);
  await check(delivered, authority, evidence, fresh);
  await check(prefix("pair-read"), target, evidence);
  await check(record.with(9, foreign), target);
  await check(record, target, [revision.record]);
  console.log("Pairing expiry, substitution, role and scope checks, recovery reauthentication and replay passed.");

  const authored = [], page = [...third.prefix("pair-authored"), ""];
  const operations = Array.from({ length: 17 }, () => nonce(16)).sort();
  const ownCopies = () => authored.flatMap(({ revision }) => [revision.record, revision.device]);
  // Commit in reverse cursor order so the two earlier uploads straddle the page boundary.
  async function uploadAuthored(handle, ids, tip, rootRemoved) {
    const writer = third.author(identity.enrollment);
    for (const id of ids.toReversed()) {
      const intent = nonce();
      remember(intent);
      const revision = await prepareRevision(hpke, writer, id, intent, tip, third.grant, undefined, rootRemoved);
      assert.equal(!!revision.recipient, !rootRemoved);
      const challenge = await issue(handle);
      const proof = await proveRevision(writer, revision, challenge, rootRemoved);
      const response = await request("/revisions", handle, { ...revision, challenge, proof });
      assert.equal(response.status, 200);
      const { record, device } = revision;
      assert.ok(await response.text() === json({ receipt: [hash(record.slice(0, -1)), record, device] }));
      if (revision.recipient) revisions.push({ record, recipient: revision.recipient });
      authored.unshift({ revision, intent, grant: [third.request, third.grant] });
    }
  }
  async function checkAuthored(handle, tip) {
    // Exclude the first writer's and full peer's records and all first-device copies.
    await check(page, third.serviceKey, ownCopies(), handle);
    await check(page, target, 400, handle);
    await check(page, third.serviceKey, 400, activated.handle);
    await check(page.with(6, nonce(16)), third.serviceKey, 400, handle);
    await check(page.with(9, nonce(15)), third.serviceKey, 400, handle);

    await uploadAuthored(handle, operations.slice(0, 15), tip, true);
    const expected = ownCopies();
    const read = await authorize(page, third.serviceKey, handle);
    await submit(read, expected.slice(0, 32), handle);
    await submit(read, 400, handle);
    await check(page.with(9, operations[15]), third.serviceKey, expected.slice(32), handle);
    await check(page.with(9, operations[16]), third.serviceKey, [], handle);
  }

  // Keep the wire requests here so the block tests can retry genuine signed operations.
  return {
    original, fresh, authored, stored: { revision: paired, intent, grant: [candidate, grant, fullRequest, full] },
    grants: [[candidate, grant, fullRequest, full], [third.request, third.grant]]
      .sort(([a], [b]) => a[8].localeCompare(b[8])),
    writer: { id: root[7], key: approver, serviceKey },
    peer: { id: candidate[8], key: approval, serviceKey: target },
    limited: { id: third.request[8], key: third.approval, serviceKey: third.serviceKey },
    async revokedWriter(handle, tip) {
      await relay.writerUnavailable(handle, third, third.grant, tip);
      await sync(handle, 400, tip);
      assert.equal((await request("/enrollment", handle, identity.enrollment)).status, 400);
      await check(third.prefix("pair-inspect"), serviceKey, 400, handle);
      await check([...third.prefix("pair-source"), revision.record[9]], serviceKey, 400, handle);
      await check(third.grant, serviceKey, 400, handle);
      // Only the remaining peer can reach the collision check, and only
      // without a copy for the removed first enrollment.
      await collide(handle, 400, full, tip, { rootRemoved: true });
      await collide(handle, 400, third.grant, tip, { peer: third });
      await collide(handle, 409, third.grant, tip, { peer: third, rootRemoved: true });
      await checkAuthored(handle, tip);
    },
    async blockedReader(handle = fresh, tip = hash(root)) {
      await relay.excluded(handle, full, tip);
      await sync(handle, 200, tip);
      await check(receipt, target, 400, handle);
      await collide(handle, 400, full, tip);
      await check(candidate, target, 400, handle);
      await check(prefix("pair-read"), target, 400, handle);
      await check(record, target, 400, handle);
      await check(fullRequest, target, 400, handle);
      await check(delivered, authority, 400, handle);
      // Changing only the identifier cannot make the same keys new.
      await check(await prove(body.with(8, nonce(16))), target, 400, handle);
    },
    async blockedWriter() {
      await relay.writerUnavailable(original, next, full);
      await sync(original, 400);
      await collide(original, 400, full);
      await collide(original, 400, full, hash(root), { rootRemoved: true });
      const retry = await request("/enrollment", original, identity.enrollment);
      assert.equal(retry.status, 400);
      assert.ok(await retry.text() === "");
      await check(source, serviceKey);
      await check(prefix("pair-inspect"), serviceKey);
      await check(prefix("pair-read"), target, evidence);
      await check(third.request, third.serviceKey, [third.request]);
      await check(third.grant, serviceKey);
    },
    async approve() {
      await check(third.grant, serviceKey, [third.request, third.grant]);
      await relay.pending(original, third);
    },
    async configure() {
      const settings = await signed(recordKey, [...third.prefix("pair-config"), hash(third.grant), ...third.config]);
      await check(settings, serviceKey, [third.request, third.grant, settings]);
      await uploadAuthored(original, operations.slice(15), hash(root), false);
      revisions.sort((a, b) => a.record[9].localeCompare(b.record[9]));
      // Only the configured limited author can read its own copies while the first device is offline.
      await check(page, third.serviceKey, ownCopies());
      await check(page, target, 400);
      await check(page, third.serviceKey, 400, activated.handle);
      await check([...prefix("pair-authored"), ""], target, 400);
      await relay.forward(original);
      await check([...third.prefix("pair-record"), record[9]], third.serviceKey);
      await check(prefix("pair-read"), target, evidence);
    },
  };
}

export function checkPairingRows(sql, name) {
  const accounts = sql("SELECT DISTINCT account_id FROM mood.pairings ORDER BY account_id", "mood_migration", name)
    .split("\n");
  assert.ok(accounts.length === 2 && accounts.every(id => /^[a-f0-9-]{36}$/.test(id)));
  const [a, b] = accounts;
  const inboxes = "SELECT account_id, count(*) FROM mood.delivery_messages GROUP BY account_id ORDER BY account_id;";
  const expected = sql(inboxes, "mood_migration", name);
  // One limited message, 17 after upgrade, one forwarded to the third reader.
  assert.ok(expected.split("\n").some(row => row.endsWith("|19")), "Missing relay page or duplicate delivery");
  const delivered = sql(`${inboxes}
    BEGIN; SET LOCAL app.account_id = '${a}'; ${inboxes}
    DO $$ BEGIN
      INSERT INTO mood.delivery_messages (account_id, device_id, grant_digest, position, envelope)
        VALUES ('${b}', repeat('a', 32), sha256('foreign'), 1, 'foreign');
      RAISE EXCEPTION 'Foreign delivery succeeded';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END $$;
    ROLLBACK; ${inboxes}
    BEGIN; SET LOCAL app.account_id = '${b}'; ${inboxes} COMMIT; ${inboxes}`, "mood_runtime", name);
  assert.ok(delivered === expected, "Unfiltered relay read crossed account boundaries");
  assert.equal(sql(`SELECT has_table_privilege('mood_runtime', 'mood.delivery_messages', 'UPDATE,DELETE,TRUNCATE'),
    has_any_column_privilege('mood_admin', 'mood.delivery_messages', 'SELECT,INSERT,UPDATE')`,
    "mood_migration", name), "f|f");
  const read = `SELECT DISTINCT account_id FROM mood.pairings;
    SELECT DISTINCT account_id FROM mood.pairing_copies;
    SELECT account_id FROM mood.device_access;
    DO $$ BEGIN
      BEGIN
        UPDATE mood.device_access SET revocations = '{}' WHERE cardinality(revocations) > 0;
      EXCEPTION WHEN raise_exception THEN RETURN;
      END;
      IF FOUND THEN RAISE EXCEPTION 'Runtime erased a revocation'; END IF;
    END $$;`;
  const visible = sql(`${read}
    BEGIN; SET LOCAL app.account_id = '${a}'; ${read}
    DO $$ BEGIN
      UPDATE mood.device_access SET blocked = '{}' WHERE account_id = '${b}';
      IF FOUND THEN RAISE EXCEPTION 'Foreign block update succeeded'; END IF;
      UPDATE mood.device_access SET revocations = '{}', confirmations = '{}' WHERE account_id = '${b}';
      IF FOUND THEN RAISE EXCEPTION 'Foreign revocation update succeeded'; END IF;
      UPDATE mood.pairings SET request = request WHERE account_id = '${b}';
      IF FOUND THEN RAISE EXCEPTION 'Foreign pairing update succeeded'; END IF;
      INSERT INTO mood.pairing_copies (account_id, device_id, grant_digest, receipt, copy)
        SELECT '${b}', device_id, grant_digest, receipt, copy FROM mood.pairing_copies;
      RAISE EXCEPTION 'Foreign copy insert succeeded';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END $$;
    ROLLBACK; ${read}
    BEGIN; SET LOCAL app.account_id = '${b}'; ${read} COMMIT; ${read}`, "mood_runtime", name);
  assert.ok(visible === [a, a, a, b, b, b].join("\n"), "Unfiltered device reads crossed account boundaries");
  assert.equal(sql("SELECT sum(cardinality(blocked)) FROM mood.device_access", "mood_migration", name), "1");
  assert.equal(sql(`SELECT has_column_privilege('mood_runtime', 'mood.device_access', 'revoked', 'UPDATE'),
    has_table_privilege('mood_runtime', 'mood.device_access', 'INSERT,DELETE,TRUNCATE'),
    has_any_column_privilege('mood_admin', 'mood.device_access', 'SELECT,INSERT,UPDATE')`,
    "mood_migration", name), "f|f|f");
  return hash(sql(`SELECT to_jsonb(d) FROM mood.device_access d ORDER BY account_id;
    SELECT to_jsonb(p) FROM mood.pairings p ORDER BY account_id, device_id;
    SELECT to_jsonb(m) FROM mood.delivery_messages m ORDER BY account_id, device_id, grant_digest, position;
    SELECT to_jsonb(c) FROM mood.pairing_copies c ORDER BY account_id, device_id, grant_digest, receipt`,
    "mood_migration", name));
}
