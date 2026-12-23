import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { createIdentity } from "../../../client/identity.ts";

// Keep a second account pending while the browser activates the first.
export async function prepareEnrollment(request, code, remember) {
  const response = await request("/registration-scope", "", { code });
  assert.equal(response.status, 200);
  const { instanceId, accountId } = await response.json();
  const { identity, document, approvalKey } = await createIdentity(instanceId, accountId);
  for (const secret of [document.accountCode, document.contentKey, approvalKey,
    identity.serviceKey, identity.recordKey, identity.recipientKey]) remember(secret);
  const { verifier, ...active } = identity;
  return { enrollment: active.enrollment, registration: { commitment: active.commitment, verifier },
    identity: active, document, approvalKey };
}

// Commit malformed synthetic roots up front so the service must check more than the digest.
export async function checkMalformedSetups({ sql, request, login, remember }) {
  function signer() {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const { x, y } = publicKey.export({ format: "jwk" });
    return {
      point: "04" + Buffer.from(x, "base64url").toString("hex") + Buffer.from(y, "base64url").toString("hex"),
      sign: message => sign("sha256", Buffer.from(message), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("hex"),
    };
  }
  for (const username of ["InvalidSignature", "InvalidPoint"]) {
    const code = sql("SELECT code FROM mood.issue_invitation()", "mood_admin");
    const password = "Aa1!" + randomBytes(24).toString("hex");
    remember(code);
    remember(password);
    const { enrollment, registration: { verifier } } = await prepareEnrollment(request, code, remember);
    const service = signer(), recovery = signer();
    enrollment.root[8] = service.point;
    enrollment.root[12] = recovery.point;
    if (username === "InvalidPoint") enrollment.root[13] = "04" + "0".repeat(128);
    const body = JSON.stringify(enrollment.root);
    enrollment.signature = username === "InvalidSignature" ? service.sign(body) : recovery.sign(body);
    const commitment = createHash("sha256").update(body).update(enrollment.signature, "hex")
      .update(verifier, "hex").digest("hex");
    enrollment.proof = service.sign("mood-observer:activate:1:" + commitment);
    assert.equal((await request("/register", "", { username, password, code, commitment, verifier })).status, 201);
    const handle = await login({ username, password });
    assert.equal((await request("/enrollment", handle, enrollment)).status, 400);
  }
}

function stored(sql, { enrollment, registration }) {
  const { root, signature, package: ciphertext, proof } = enrollment;
  const account = root[4];
  assert.ok(/^[a-f0-9-]{36}$/.test(account));
  const row = sql(`SELECT encode(a.commitment, 'hex'), encode(a.recovery_verifier, 'hex'),
      convert_from(e.root, 'UTF8'), encode(e.signature, 'hex'), encode(e.package, 'hex'), encode(e.proof, 'hex')
    FROM mood.local_accounts a JOIN mood.first_enrollments e USING (account_id)
    WHERE account_id = '${account}'`);
  assert.ok(row === [registration.commitment, registration.verifier, JSON.stringify(root), signature,
    ciphertext, proof].join("|"), "Unexpected committed enrollment");
  const visible = sql(`BEGIN; SET LOCAL app.account_id = '${account}';
    SELECT account_id FROM mood.first_enrollments; ROLLBACK;`, "mood_runtime");
  assert.ok(visible === account, "Unfiltered enrollment read crossed accounts");
}

export async function checkEnrollment({ request, sql, pending, activated, handle, other }) {
  const { enrollment, registration } = pending;
  const { root } = enrollment;
  const count = () => sql("SELECT count(*) FROM mood.first_enrollments");
  assert.equal(count(), "1");
  stored(sql, activated);
  assert.ok(root[3] === activated.enrollment.root[3] && root[4] !== activated.enrollment.root[4]);
  assert.ok(root[3] !== sql("SELECT instance_id FROM mood.registration_policy", "mood_migration", "second"));

  async function submit(bearer, body, status, expected) {
    const response = await request("/enrollment", bearer, body);
    assert.equal(response.status, status);
    const result = await response.text();
    assert.ok(result === (expected ? JSON.stringify({ commitment: expected }) : ""),
      "Unexpected enrollment response");
  }
  await submit("", enrollment, 401);
  await submit(handle, activated.enrollment, 400);
  await submit(activated.handle, enrollment, 400);
  assert.equal((await other.request("/enrollment", handle, enrollment)).status, 401);
  assert.equal((await request("/enrollment", handle)).status, 405);

  // A second correctly signed setup for the same scope must fail even before the first grant.
  const substitute = (await createIdentity(root[3], root[4])).identity.enrollment;
  await submit(handle, substitute, 400);
  for (const change of [
    { proof: substitute.proof }, { signature: substitute.signature }, { package: substitute.package },
    { Proof: enrollment.proof }, { package: enrollment.package + "00" },
    { root: root.with(8, substitute.root[8]) }, { root: root.with(9, root[8]) },
    { root: root.with(10, "04" + "0".repeat(128)) }, { root: root.with(11, null) },
    { root: [...root, "extra"] }, { signature: "00" }, { proof: undefined }, { verifier: registration.verifier },
  ]) await submit(handle, { ...enrollment, ...change }, 400);
  assert.equal(count(), "1");

  const retry = () => submit(handle, enrollment, 200, registration.commitment);
  assert.equal((await request("/revision-challenge", handle, {})).status, 400);
  await Promise.all([retry(), retry()]);
  await submit(handle, substitute, 400);
  await submit(activated.handle, activated.enrollment, 200, activated.registration.commitment);
  assert.equal((await request("/logout", handle, {})).status, 204);
  await submit(handle, enrollment, 401);
  assert.equal(count(), "2");
  stored(sql, pending);
  stored(sql, activated);

  assert.equal(sql("SELECT account_id FROM mood.first_enrollments", "mood_runtime"), "");
  for (const role of ["mood_admin", "mood_runtime"]) {
    assert.equal(sql(`SELECT has_column_privilege('${role}', 'mood.local_accounts', 'recovery_verifier', 'SELECT'),
      has_column_privilege('${role}', 'mood.first_enrollments', 'package', 'SELECT'),
      has_table_privilege('${role}', 'mood.first_enrollments', 'UPDATE,DELETE,TRUNCATE')`), "f|f|f");
  }
  console.log("Registration binding, two-account activation, substitution, retries and scoped storage passed.");
}
