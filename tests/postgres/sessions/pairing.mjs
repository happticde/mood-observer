import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { deviceKeys, hex, matchKey, sign, verifyActiveIdentity } from "../../../client/identity.ts";
import * as hpke from "../../interop/web/hpke.mjs";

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
  return { prefix, body, prove, request, config, grant, approval, serviceKey };
}

export async function checkPairing({ request, other, sql, pending, activated, remember, login }) {
  const { identity, authority, revision } = pending;
  const { root } = identity.enrollment;
  const { serviceKey, recordKey } = await verifyActiveIdentity(identity);
  const approver = await matchKey(pending.approvalKey, root[10]);
  const original = await login();
  async function authorize(fields, key, handle = original) {
    const response = await request("/revision-challenge", handle, {});
    assert.equal(response.status, 200);
    const { challenge } = await response.json();
    remember(challenge);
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

  // A lost approval reply must not allow a new exchange to strand this reader.
  const third = await comparison(root, approver, remember);
  sql(`UPDATE mood.pairings SET expires_at = clock_timestamp() WHERE account_id = '${root[4]}'`);
  await check(third.request, third.serviceKey);
  const fullRequest = await signed(approval, [...prefix("pair-full-request"), hash(grant), nonce()]);
  await check(fullRequest, target);
  const settings = [...prefix("pair-config"), hash(grant), ...config];
  await check(await signed(recordKey, settings.with(-1, nonce())), serviceKey);
  const configuration = await signed(recordKey, settings);
  evidence.push(configuration);
  await check(configuration, serviceKey, evidence);
  await check(prefix("pair-read"), target, 400, activated.handle);
  await check(prefix("pair-read"), serviceKey);
  await check(prefix("pair-inspect"), target);
  const source = [...prefix("pair-source"), revision.record[9]];
  const record = [...prefix("pair-record"), hash(revision.record.slice(0, -1))];
  const foreign = hash(activated.revision.record.slice(0, -1));
  await check(source, target);
  await check(source, serviceKey, [revision.record, revision.device]);
  await check(record, target);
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

  // Keep the wire requests here so the block tests can retry genuine signed operations.
  return {
    original, fresh,
    grants: [[candidate, grant, fullRequest, full], [third.request, third.grant]]
      .sort(([a], [b]) => a[8].localeCompare(b[8])),
    writer: { id: root[7], key: approver, serviceKey },
    peer: { id: candidate[8], key: approval, serviceKey: target },
    limited: { id: third.request[8], key: third.approval, serviceKey: third.serviceKey },
    async revokedWriter(handle) {
      assert.equal((await request("/enrollment", handle, identity.enrollment)).status, 400);
      await check(third.prefix("pair-inspect"), serviceKey, 400, handle);
      await check([...third.prefix("pair-source"), revision.record[9]], serviceKey, 400, handle);
      await check(third.grant, serviceKey, 400, handle);
    },
    async blockedReader(handle = fresh) {
      await check(candidate, target, 400, handle);
      await check(prefix("pair-read"), target, 400, handle);
      await check(record, target, 400, handle);
      await check(fullRequest, target, 400, handle);
      await check(delivered, authority, 400, handle);
      // Changing only the identifier cannot make the same keys new.
      await check(await prove(body.with(8, nonce(16))), target, 400, handle);
    },
    async blockedWriter() {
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
    },
    async configure() {
      const settings = await signed(recordKey, [...third.prefix("pair-config"), hash(third.grant), ...third.config]);
      await check(settings, serviceKey, [third.request, third.grant, settings]);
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
    SELECT to_jsonb(c) FROM mood.pairing_copies c ORDER BY account_id, device_id, grant_digest, receipt`,
    "mood_migration", name));
}
