import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { sign } from "../../../client/identity.ts";
import { recoveryAuthorization } from "../../devices/revision-client.mjs";

const hash = value => createHash("sha256").update(value).digest("hex");
const account = { id: "account" };

export async function checkBlocks({ request, concurrent, raceBlocks, sql, login, remember, activated,
    root, authority, pairing, retry, interruptWorker }) {
  const { writer, peer, limited, original, fresh } = pairing;
  const scope = [...root.slice(3, 7), hash(JSON.stringify(root))];
  const recovery = { id: "recovery", key: authority };
  const foreign = { id: "recovery", key: await recoveryAuthorization(activated.document, activated.enrollment) };
  const second = await login();
  const devices = [writer, peer];
  async function list(handle) {
    const response = await request("/devices", handle, {});
    assert.equal(response.status, 200);
    return response.json();
  }
  async function expect(...blocked) {
    const entries = devices.map(device => ({
      id: device.id, full: device !== limited, blocked: blocked.includes(device),
    })).sort((a, b) => a.id.localeCompare(b.id));
    assert.ok(isDeepStrictEqual(await list(fresh), { devices: { scope, entries } }), "Unexpected device state");
  }
  async function attempt(action, target, actor = account, handle = fresh, purpose = action) {
    const response = await request("/revision-challenge", handle, purpose === "unblock" ? { unblock: target.id } : {});
    assert.equal(response.status, 200);
    const { challenge } = await response.json();
    remember(challenge);
    const fields = ["mood-observer", "1", action, ...scope, target.id];
    if (action !== "device-reset") fields.push(actor.id);
    const proof = actor.key ? await sign(actor.key, Buffer.from(JSON.stringify([...fields, challenge]))) : "";
    return { fields, challenge, proof };
  }
  async function submit(body, status = 400, handle = fresh, send = request, path = "/device-access") {
    const response = await send(path, handle, body);
    assert.equal(response.status, status);
    if (status === 200) assert.ok((await response.json()).devices.entries.length === devices.length);
    else assert.ok(await response.text() === "", "Unexpected access response");
  }
  async function reset(body, status = 400) {
    await submit(body, status, second, request, "/probe/device-reset");
  }
  async function race(first, last) {
    const a = await attempt("block", first), b = await attempt("block", last, account, second);
    await raceBlocks(() => submit(a, 200), () => submit(b, 400, second, concurrent.request), root[4]);
    await expect(first);
    await submit(await attempt("block", last));
  }

  assert.equal((await request("/devices", "", {})).status, 401);
  const unaffected = await list(activated.handle);
  assert.ok(unaffected.devices.scope[1] === activated.enrollment.root[4] &&
    unaffected.devices.entries.length === 2 && unaffected.devices.entries.every(entry => !entry.blocked));
  await expect();
  // The earlier sign-in predates the peer. Age it further to exercise the root's time limit.
  await submit(await attempt("block", peer, account, original), 400, original);
  sql(`UPDATE mood.sessions SET authenticated_at = clock_timestamp() - interval '6 minutes'
    WHERE verifier = decode('${hash(original)}', 'hex')`);
  await submit(await attempt("block", writer, account, original), 400, original);
  await submit(await attempt("block", peer, account, activated.handle), 400, activated.handle);
  await submit(await attempt("block", { id: activated.enrollment.root[7] }));
  const valid = await attempt("device-reset", peer, peer, second);
  await reset(valid, 204);
  await reset(valid);
  await reset(await attempt("device-reset", peer, writer, second));

  assert.equal((await request("/revision-challenge", fresh, { unblock: peer.id })).status, 400);
  const delayed = await login();
  const premature = await attempt("unblock", peer, writer, delayed, "generic");
  await race(peer, writer);
  await submit(premature, 400, delayed);
  await pairing.blockedReader();
  await reset(await attempt("device-reset", peer, peer, second));
  await submit(await attempt("unblock", peer));
  await submit(await attempt("unblock", peer, peer));
  await submit(await attempt("unblock", peer, foreign));
  const wrongPurpose = await attempt("block", peer, writer, fresh, "unblock");
  await submit({ ...wrongPurpose, fields: wrongPurpose.fields.with(2, "unblock") });
  const expired = await attempt("unblock", peer, writer);
  sql(`UPDATE mood.revision_challenges SET expires_at = clock_timestamp()
    WHERE digest = decode('${hash(Buffer.from(expired.challenge, "hex"))}', 'hex')`);
  await submit(expired);
  const lift = await attempt("unblock", peer, writer);
  await submit(lift, 400, second);
  await submit(lift, 200);
  await expect();

  await interruptWorker(() => race(writer, peer));
  await pairing.blockedWriter();
  await retry(400);
  // A signature made during the block cannot be banked until after the return.
  const stale = await attempt("device-reset", writer, writer, second);
  await submit(await attempt("unblock", writer, peer), 200);
  await reset(stale);
  await reset(await attempt("device-reset", writer, writer, second), 204);
  await retry(200);
  await pairing.approve();
  await expect(); // An approval without its configuration is not an active device.
  await pairing.configure();
  devices.push(limited);
  await expect();

  // A limited device does not protect full history. Once both full devices are
  // blocked with extra proof, the limited device is independently protected.
  const recent = await login();
  await race(writer, peer);
  await submit(await attempt("block", peer, limited));
  await submit(await attempt("block", peer, peer), 200);
  await expect(writer, peer);
  await submit(await attempt("block", limited, account, recent), 400, recent);
  await submit(await attempt("block", limited, recovery, recent), 200, recent);
  await expect(writer, peer, limited);
  await submit(await attempt("unblock", writer, peer));
  await submit(await attempt("unblock", writer, writer));
  await submit(await attempt("unblock", limited, recovery, recent), 200, recent);
  await submit(await attempt("unblock", writer, limited), 200);
  await submit(lift); // Same target and signer as before, but an already spent proof.
  await submit(await attempt("unblock", peer, writer), 200);
  await race(peer, writer);
  assert.ok(isDeepStrictEqual(await list(activated.handle), unaffected), "Foreign account changed");
  console.log("Both block orders with and without a limited peer, reset proofs, all blocked and recovery passed.");
}
