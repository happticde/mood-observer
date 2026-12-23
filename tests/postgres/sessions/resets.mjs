import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { sign } from "../../../client/identity.ts";

const hash = value => createHash("sha256").update(value).digest("hex");
const valid = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

function passwordForTest(remember) {
  const password = "Aa1!ö" + randomBytes(24).toString("hex");
  remember(password);
  return password;
}

async function rejected(response, status = 400) {
  assert.equal(response.status, status);
  assert.ok(await response.text() === "", "Unexpected reset response");
}

export async function rejectReset(request, body) {
  await rejected(await request("/reset-device", "", body));
}

// Use a real reset challenge and an independent encoding of the signed request.
export async function deviceReset(request, remember, root, target, key = target.key) {
  const response = await request("/reset-challenge", "", { accountId: root[4], device: target.id });
  assert.equal(response.status, 200);
  const nonce = await response.json();
  assert.ok(Object.keys(nonce).length === 1 && valid(nonce.challenge));
  const { challenge } = nonce;
  remember(challenge);
  const fields = ["mood-observer", "1", "device-reset", ...root.slice(3, 7), hash(JSON.stringify(root)), target.id];
  const password = passwordForTest(remember);
  const message = [...fields, challenge, Buffer.from(password).toString("hex")];
  const proof = await sign(key, Buffer.from(JSON.stringify(message)));
  remember(proof);
  return { fields, challenge, password, proof };
}

export async function checkResets({ request, concurrent, sql, bob, pending, activated, pairing, remember, login,
    raceCode, resetWhileQueued }) {
  const { accountId, username } = bob;
  const { root } = pending.enrollment;
  const code = pending.document.accountCode;
  const { writer, peer, limited } = pairing;
  const other = activated.enrollment.root[4];
  assert.ok([accountId, other].every(id => /^[a-f0-9-]{36}$/.test(id)));
  const foreign = () => hash(sql(`SELECT to_jsonb(a) FROM mood.local_accounts a WHERE account_id = '${other}'`));
  const before = foreign();

  async function replacement(response) {
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.ok(Object.keys(data).length === 1 && valid(data.accountCode) && data.accountCode !== code);
    remember(data.accountCode);
    return data.accountCode;
  }
  function verify(generation, activeCode) {
    const stored = sql(`SELECT session_generation, encode(recovery_verifier, 'hex'), encode(replacement_verifier, 'hex')
      FROM mood.local_accounts WHERE account_id = '${accountId}'`);
    assert.ok(stored === [generation, pending.registration.verifier, hash(Buffer.from(activeCode, "hex"))].join("|"),
      "Unexpected password generation, registration or replacement verifier");
    assert.ok(foreign() === before, "Reset changed the other account");
  }
  async function stale(handle, password) {
    await rejected(await request("/session", handle), 401);
    await rejected(await request("/login", "", { username, password }), 401);
  }

  const password = passwordForTest(remember), loser = passwordForTest(remember);
  const redeem = (change = {}) => ({ accountId, code, password, ...change });
  for (const change of [{ accountId: other }, { code: pending.invitation }, { code: pending.registration.verifier },
    { password: "short" }]) await rejected(await request("/reset-code", "", redeem(change)));
  await rejected(await request("/recovery-code", pairing.fresh, { accountId, password: bob.password }));
  const outstanding = await deviceReset(request, remember, root, writer);
  const digest = sql(`SELECT encode(digest, 'hex') FROM mood.reset_challenges WHERE account_id = '${accountId}'
    AND expires_at BETWEEN clock_timestamp() AND clock_timestamp() + interval '1 minute'`);
  assert.ok(digest === hash(Buffer.from(outstanding.challenge, "hex")), "Unexpected reset nonce or expiry");
  const initial = bob.password;
  let issued;
  await resetWhileQueued(async () => {
    // Both services wait for the same account row. Only the winner sets its password.
    await raceCode(async () => {
      issued = await replacement(await request("/reset-code", "", redeem()));
    }, async () => {
      await rejected(await concurrent.request("/reset-code", "", redeem({ password: loser })));
    }, accountId);
    bob.password = password;
  });
  verify(1, issued);
  await stale(pairing.fresh, initial);
  await stale(pairing.original, loser);
  await rejectReset(request, outstanding);
  await rejected(await request("/reset-code", "", redeem()));

  // Recover a lost reply. A session alone, a foreign session and a stale session must all fail.
  const fresh = await login();
  const replace = (handle, secret = password) => request("/recovery-code", handle, { accountId, password: secret });
  await rejected(await replace(fresh, initial));
  await rejected(await replace(activated.handle));
  await rejected(await replace(pairing.fresh), 401);
  const aged = await login();
  sql(`UPDATE mood.local_accounts SET replacement_issued_at = clock_timestamp() - interval '7 minutes'
    WHERE account_id = '${accountId}';
    UPDATE mood.sessions SET authenticated_at = clock_timestamp() - interval '6 minutes'
    WHERE verifier = decode('${hash(aged)}', 'hex')`);
  await rejected(await replace(aged));
  const saved = await replacement(await replace(fresh));
  assert.ok(saved !== issued);
  await rejected(await replace(fresh)); // A second replacement requires another sign-in.
  verify(1, saved);
  await rejected(await request("/reset-code", "", redeem({ code: issued })));
  assert.equal((await request("/enrollment", fresh, pending.enrollment)).status, 200);

  const send = concurrent.request;
  const attempt = (target, key) => deviceReset(send, remember, root, target, key);
  await rejectReset(send, await attempt(peer)); // Blocked full-history reader.
  await rejectReset(send, await attempt(writer, limited.key));
  const changed = await attempt(writer);
  await rejectReset(send, { ...changed, password: loser });
  await rejectReset(send, changed); // A failed signature consumes its challenge.
  const superseded = await attempt(writer);
  const expired = await attempt(writer);
  await rejectReset(send, superseded);
  sql(`UPDATE mood.reset_challenges SET expires_at = clock_timestamp() WHERE account_id = '${accountId}'`);
  await rejectReset(send, expired);
  const substituted = await attempt(writer);
  await rejectReset(send, { ...substituted, fields: substituted.fields.with(4, other) });

  // A configured limited peer can reset without receiving history or consuming the account code.
  const device = await attempt(limited);
  await resetWhileQueued(async () => {
    const response = await send("/reset-device", "", device);
    assert.equal(response.status, 200);
    assert.ok(await response.text() === JSON.stringify({ accountId }));
    bob.password = device.password;
  });
  verify(2, saved);
  await stale(fresh, password);
  await rejectReset(send, device);
  const last = await replacement(await request("/reset-code", "", redeem({ code: saved, password: loser })));
  bob.password = loser;
  verify(3, last);
  await rejected(await request("/reset-code", "", redeem({ code: saved })));
  assert.equal((await request("/session", activated.handle)).status, 200);
  await attempt(writer); // Leave an unused nonce for the restore check.
  console.log("Single-use code race, replacement, device reset, stale sessions, worker retries and isolation passed.");
}
