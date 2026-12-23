import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { sign } from "../../../client/identity.ts";
import { recoveryAuthorization } from "../../devices/revision-client.mjs";
import { deviceReset, rejectReset } from "./resets.mjs";

const hash = value => createHash("sha256").update(value).digest("hex");
const tip = fields => hash(JSON.stringify(fields));
const signature = (key, fields) => sign(key, Buffer.from(JSON.stringify(fields)));

// Independently encode each proof. Use a fresh session challenge even for invalid changes.
export async function checkRevocations({ request, concurrent, raceBlocks, sql, login, remember, activated,
    root, authority, pairing, interruptWorker, retry, rejectWriter }) {
  const { writer, peer, limited, grants } = pairing;
  const recovery = { id: "recovery", key: authority };
  const foreign = await recoveryAuthorization(activated.document, activated.enrollment);
  const scope = [...root.slice(3, 7), tip(root)];
  const handle = await login(), other = await login();
  const changes = [];
  const parent = () => changes.length ? tip(changes.at(-1)) : tip(root);

  async function attempt(action, target, actor, { session = handle, previous = parent(),
      key = action === "confirm" ? actor.serviceKey : actor.key, backup } = {}) {
    const response = await request("/revision-challenge", session, {});
    assert.equal(response.status, 200);
    const { challenge } = await response.json();
    remember(challenge);
    const fields = ["mood-observer", "1", action, ...scope, target.id, actor.id, previous,
      String(Date.now()), hash(Buffer.from(challenge, "hex"))];
    return { fields, challenge, proof: await signature(key, fields),
      recoveryProof: backup && await signature(backup, fields) };
  }
  async function submit(body, status = 400, session = handle, send = request) {
    const response = await send("/revocations", session, body);
    assert.equal(response.status, status);
    if (status === 200) return (await response.json()).state;
    assert.ok(await response.text() === "", "Unexpected revocation response");
  }
  const list = (session = handle) => submit({}, 200, session);
  const unchanged = await list(activated.handle);
  async function expect(...confirmations) {
    // Account access can read signed grants, never encrypted settings or content key copies.
    const state = await list();
    assert.ok(isDeepStrictEqual(state, { grants, changes, confirmations }), "Unexpected signed history");
  }

  await expect();
  await submit({}, 401, "");
  await submit(await attempt("confirm", writer, writer));
  await submit(await attempt("revoke", writer, writer));
  await submit(await attempt("revoke", writer, limited));
  await submit(await attempt("revoke", limited, peer)); // The full-history peer is blocked.
  await submit(await attempt("revoke", peer, writer, { key: writer.serviceKey }));
  await submit(await attempt("revoke", peer, recovery, { key: foreign }));
  await submit(await attempt("revoke", peer, writer, { session: activated.handle }), 400, activated.handle);
  const changed = await attempt("revoke", peer, writer);
  await submit({ ...changed, fields: changed.fields.with(8, limited.id) });
  await expect();

  // Capture a genuine return proof before the temporary block becomes permanent.
  const delayed = await login();
  const { challenge } = await (await request("/revision-challenge", delayed, { unblock: peer.id })).json();
  remember(challenge);
  const fields = ["mood-observer", "1", "unblock", ...scope, peer.id, writer.id];
  const proof = await signature(writer.key, [...fields, challenge]);

  // Two valid removals share a parent. Hold a rolled-back worker until the
  // second service has checked the now stale parent under the same row lock.
  const remove = await attempt("revoke", peer, writer);
  const competing = await attempt("revoke", limited, recovery, { session: other });
  const { queued } = await interruptWorker(() => raceBlocks(
    () => submit(remove, 200), () => submit(competing, 400, other, concurrent.request), root[4]), await login());
  changes.push([...remove.fields, remove.proof, ""]);
  await submit(remove);
  await submit(await attempt("revoke", limited, recovery, { previous: tip(root) }));
  await submit(await attempt("revoke", peer, recovery));
  await expect();
  await retry(handle, queued, parent());
  assert.equal((await request("/device-access", delayed, { fields, challenge, proof })).status, 400);
  await pairing.blockedReader(handle, parent());
  assert.equal((await request("/revision-challenge", handle, { unblock: peer.id })).status, 400);
  await rejectReset(request, await deviceReset(request, remember, root, peer));

  await submit(await attempt("confirm", peer, peer));
  await submit(await attempt("confirm", limited, writer));
  await submit(await attempt("confirm", writer, writer, { key: writer.key }));
  const confirmed = await attempt("confirm", writer, writer);
  await submit(confirmed, 200);
  await submit(confirmed);
  await submit(await attempt("confirm", writer, writer), 200); // Lost reply, fresh challenge.
  await expect([...confirmed.fields, confirmed.proof]);

  // The writer is now the last full-history device. A limited reader remains.
  const before = await deviceReset(request, remember, root, writer);
  await submit(await attempt("retire", writer, writer));
  await submit(await attempt("retire", writer, writer, { backup: foreign }));
  await submit(await attempt("retire", writer, writer, { key: authority, backup: authority }));
  sql(`UPDATE mood.sessions SET authenticated_at = clock_timestamp() - interval '6 minutes'
    WHERE verifier = decode('${hash(other)}', 'hex')`);
  await submit(await attempt("retire", writer, writer, { session: other, backup: authority }), 400, other);
  const recent = await login();
  const retire = await attempt("retire", writer, writer, { session: recent, backup: authority });
  await submit(retire, 200, recent);
  changes.push([...retire.fields, retire.proof, retire.recoveryProof]);
  assert.equal((await request("/session", recent)).status, 401);
  await expect();
  await rejectReset(request, before);
  await rejectReset(request, await deviceReset(request, remember, root, writer));
  await rejectWriter(handle, parent());
  await pairing.revokedWriter(handle, parent());
  await submit(await attempt("revoke", limited, writer));
  await submit(await attempt("retire", limited, limited)); // Last remaining enrollment.
  await submit(await attempt("confirm", limited, limited, { previous: tip(changes[0]) }));
  const current = await attempt("confirm", limited, limited);
  await submit(current, 200);
  await expect([...current.fields, current.proof]);
  const result = await request("/devices", handle, {});
  const { entries } = (await result.json()).devices;
  assert.ok(entries.length === 3 && entries.every(entry => !!entry.revoked === (entry.id !== limited.id)));
  assert.ok(isDeepStrictEqual(await list(activated.handle), unchanged), "Revocation crossed accounts");
  await deviceReset(request, remember, root, limited); // An unused nonce must not survive restore.
  console.log("Revocation race, worker rotation, confirmations, last-device proof, reset denial and scope passed.");
}
