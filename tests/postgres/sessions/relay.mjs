import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { sign } from "../../../client/identity.ts";
import * as hpke from "../../interop/web/hpke.mjs";

const hash = fields => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
const nonce = (bytes = 32) => randomBytes(bytes).toString("hex");
const signature = (key, fields) => sign(key, Buffer.from(JSON.stringify(fields)));

// Independently sign each request, including malformed messages. Payloads
// here are synthetic bytes. The browser checks the encrypted contents.
export function relayProbe({ request, issue, root, serviceKey, recordKey, peer, third }) {
  const tip = hash(root);
  const scope = (purpose, id, state) => ["mood-observer", "1", purpose, ...root.slice(3, 7), id, state];
  const inbox = (target, grant = target.grant, after = "", state = tip) =>
    [...scope("inbox", target.request[8], state), hash(grant), after];
  const signed = async (body, key = recordKey) => [...body, await signature(key, body)];
  async function message(target, grant = target.grant, sender, state = tip) {
    const body = [...scope("relay", sender?.request[8] ?? root[7], state), target.request[8], hash(grant),
      hpke.hex((await hpke.receiver()).point), nonce(48), nonce(12), nonce()];
    return signed(body, sender?.recordKey);
  }
  async function exchange(handle, fields, key, expected = 400) {
    const challenge = await issue(handle);
    const proof = await signature(key, [...fields.slice(0, 9), challenge, hash(fields)]);
    const body = { fields, challenge, proof };
    const response = await request("/relay", handle, body);
    assert.equal(response.status, Array.isArray(expected) ? 200 : expected);
    const text = await response.text();
    assert.ok(text === (Array.isArray(expected) ? JSON.stringify({ result: expected }) : ""),
      "Unexpected relay response");
    if (response.status === 200) assert.equal((await request("/relay", handle, body)).status, 400);
  }
  let first, forwarded;
  return {
    async pending(handle, target) {
      await exchange(handle, await message(target), serviceKey);
      await exchange(handle, inbox(target), target.serviceKey);
    },
    async configured(handle, foreign) {
      first = await message(peer);
      const body = first.slice(0, -1);
      await exchange(foreign, first, serviceKey);
      await exchange(handle, first, peer.serviceKey);
      await exchange(handle, await signed(body, peer.recordKey), serviceKey);
      for (const changed of [body.with(6, nonce(16)), body.with(8, nonce()), body.with(9, third.request[8]),
        body.with(10, nonce()), body.with(11, peer.request[13]), body.with(11, "04" + "0".repeat(128)),
        body.with(12, nonce(47)), body.with(13, nonce(11)), body.with(14, nonce(16))])
        await exchange(handle, await signed(changed), serviceKey);
      await exchange(handle, first, serviceKey, []);
      await exchange(handle, first, serviceKey, []);
      await exchange(foreign, inbox(peer), peer.serviceKey);
      await exchange(handle, inbox(peer), serviceKey);
      await exchange(handle, inbox(peer, peer.grant, "-1"), peer.serviceKey);
      await exchange(handle, inbox(peer), peer.serviceKey, [[...first, "1"]]);
    },
    async upgraded(handle, full) {
      await exchange(handle, first, serviceKey);
      await exchange(handle, inbox(peer), peer.serviceKey);
      await exchange(handle, inbox(peer, full), peer.serviceKey, []);
      const rows = [];
      for (let i = 1; i <= 17; i++) {
        const fields = await message(peer, full);
        await exchange(handle, fields, serviceKey, []);
        rows.push([...fields, String(i)]);
      }
      await exchange(handle, inbox(peer, full), peer.serviceKey, rows.slice(0, 16));
      await exchange(handle, inbox(peer, full, "16"), peer.serviceKey, rows.slice(16));
      await exchange(handle, inbox(peer, full, "17"), peer.serviceKey, []);
    },
    async forward(handle) {
      forwarded = await message(third, third.grant, peer);
      await exchange(handle, forwarded, peer.serviceKey, []);
      await exchange(handle, inbox(third), third.serviceKey, [[...forwarded, "1"]]);
    },
    async excluded(handle, full, current) {
      await exchange(handle, await message(peer, full, undefined, current), serviceKey);
      await exchange(handle, inbox(peer, full, "", current), peer.serviceKey);
      if (current !== tip) {
        await exchange(handle, await message(third, third.grant, peer, current), peer.serviceKey);
        await exchange(handle, inbox(third), third.serviceKey);
        await exchange(handle, inbox(third, third.grant, "", current), third.serviceKey, [[...forwarded, "1"]]);
      }
    },
    async writerUnavailable(handle, target, grant, current = tip) {
      await exchange(handle, await message(target, grant, undefined, current), serviceKey);
    },
  };
}
