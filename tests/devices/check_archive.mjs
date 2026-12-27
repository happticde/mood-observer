import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { digest, matchKey, privateJwk, sign } from "../../client/identity.ts";
import { captureBreak, moveBreak, undoBreak } from "../../client/offline.ts";
import { archiveFixture } from "./archive-fixture.mjs";
import { archive, exchange, conflicts, prepareRevision, recoverWriter, recoveryAuthorization } from "./revision-client.mjs";
import * as hpke from "../interop/web/hpke.mjs";

const fixture = await archiveFixture();
const { full, restricted, document, morning, yesterday, firstDay, configuration, local, root, phone, write,
  add, active, target, state, revisions, material, session, approval, approvalKey, records } = fixture;
const { hash, nonce, signed, encode } = exchange;
const read = (file, key, checkpoint) => archive.openArchive(hpke, file, key, checkpoint);
const all = await read(full.file, document);
const limited = await read(restricted.file, restricted.ticket);
assert.deepEqual(all.active.map(e => e.operation), [morning, yesterday]);
assert.deepEqual(limited.active.map(e => e.operation), [morning]);
assert.deepEqual(limited.configuration, configuration);
assert.equal(limited.firstDay, firstDay);
assert.ok(!JSON.stringify(limited).includes(yesterday));
assert.ok(all.provisional && limited.provisional);
console.log("Full and restricted archive round trips preserved the grant, assigned days and undo.");

// Decode a disposable copy independently so changing a row, header or
// inventory also exercises verification *inside* the encrypted container.
const json = JSON.stringify;
const bytes = value => Buffer.from(value, "hex");
function inspect(file, key) {
  const fields = JSON.parse(file), prefix = fields.slice(0, 3);
  assert.deepEqual(prefix, ["mood-observer", "1", "user-archive"]);
  assert.equal(fields.length, 6);
  const [, , , salt, iv, text] = fields;
  const info = encode([...prefix, key.secret ? "restricted" : "full", key.fingerprint]);
  const derive = salt => hkdfSync("sha256", bytes(key.secret ?? key.contentKey), bytes(salt), info, 32);
  const decoder = createDecipheriv("aes-256-gcm", derive(salt), bytes(iv));
  decoder.setAAD(encode(fields.slice(0, 5)));
  decoder.setAuthTag(bytes(text).subarray(-16));
  const body = JSON.parse(Buffer.concat([decoder.update(bytes(text).subarray(0, -16)), decoder.final()]));
  function change(edit) {
    const copy = structuredClone(body);
    edit(copy);
    const salt = nonce(), iv = randomBytes(12);
    const header = [...prefix, salt, iv.toString("hex")];
    const writer = createCipheriv("aes-256-gcm", derive(salt), iv);
    writer.setAAD(encode(header));
    const data = Buffer.concat([writer.update(json(copy)), writer.final(), writer.getAuthTag()]);
    return json([...header, data.toString("hex")]);
  }
  return { body, change };
}

const backup = inspect(full.file, document), personal = inspect(restricted.file, restricted.ticket);
await assert.rejects(write(""));
await assert.rejects(write(null));
const fake = await sign(await matchKey(active.recordKey, root[9]),
  encode(["mood-observer", "1", "user-archive", "inventory", json(personal.body.inventory)]));
await assert.rejects(read(personal.change(copy => { copy.signature = fake; }), restricted.ticket));
assert.equal(backup.body.rows.length, 4);
assert.ok(backup.body.inventory.evidence.enrollment.package === active.enrollment.package);
assert.ok(backup.body.rows.every(row => row.recovery && row.record && row.device));
assert.equal(personal.body.rows.length, 3);
for (const secret of [document.contentKey, document.accountCode, active.serviceKey, active.recordKey,
  active.recipientKey, approvalKey, phone.serviceKey, phone.recipientKey, restricted.ticket.secret]) {
  assert.ok(!json(backup.body).includes(secret) && !json(personal.body).includes(secret));
}
const hidden = [active.enrollment.package, yesterday, "2031-06-06", records[1].intent, revisions[1].record[13],
  ...revisions.map(r => r.recovery[12])];
for (const value of hidden) assert.ok(!json(personal.body).includes(value));
for (const [file, key] of [[full.file, document], [restricted.file, restricted.ticket]]) {
  const { change } = inspect(file, key);
  for (const edit of [
    copy => { copy.signature = nonce(64); },
    copy => { copy.inventory.scope[2] = nonce(16); },
    copy => { copy.inventory.target = nonce(16); },
    copy => { copy.rows[0] = copy.rows[1]; },
    copy => { copy.rows.push(copy.rows[0]); },
    copy => { copy.rows.reverse(); },
    copy => { copy.inventory.evidence.state.grants = []; },
    copy => { copy.inventory.entries.pop(); copy.rows.pop(); },
  ]) await assert.rejects(read(change(edit), key));
  await assert.rejects(read(change(copy => copy.rows.pop()), key), /Missing archive records/);
  await assert.rejects(read(file.slice(0, -1), key));
}
await assert.rejects(read(backup.change(copy => delete copy.rows[0].recovery), document), /Missing recovery copy/);
const foreign = await archiveFixture(morning);
for (const key of [foreign.document, { ...document, fingerprint: nonce() }, { ...document, contentKey: nonce() },
  { accountCode: document.accountCode }, restricted.ticket, phone, active]) await assert.rejects(read(full.file, key));
for (const key of [document, phone, foreign.restricted.ticket, { ...restricted.ticket, firstDay: "2031-06-06" },
  { ...restricted.ticket, target: nonce(16) }]) await assert.rejects(read(restricted.file, key));
console.log("Signed inventories, both copy sets, independent trust anchors and foreign account rejection passed.");

local.configuration = { ...configuration, zone: "America/New_York", calendar: "zone-2" };
const move = (operation, day) => add(moveBreak({ records, pending: 0 }, operation, day), operation);
const arrival = await move(yesterday, firstDay);
const inside = await write(target);
const arrived = await read(inside.file, inside.ticket, limited.checkpoint);
assert.equal(arrived.firstDay, firstDay);
assert.equal(arrived.configuration.zone, "America/New_York");
assert.ok(arrived.active.length === 2 && arrived.active.some(e => e.operation === arrival && e.kind === "arrival"));
const departure = await move(arrival, "2031-06-06");
const outside = await write(target);
const withdrawn = await read(outside.file, outside.ticket, arrived.checkpoint);
assert.ok(withdrawn.active.length === 1 && withdrawn.active[0].operation === morning);
assert.ok(withdrawn.records.some(e => e.operation === departure && JSON.parse(e.intent).day === firstDay));
for (const item of [inside, outside]) {
  const { body } = inspect(item.file, item.ticket);
  for (const value of [...hidden, ...records.slice(-2).map(record => record.intent)])
    assert.ok(!json(body).includes(value), "Hidden parent, corrected day or key material");
}
const older = await read(inside.file, inside.ticket, withdrawn.checkpoint);
assert.ok(older.provisional && !older.active.length && older.missing[0] === departure);
assert.match(older.notice, /Known records/);
const corrected = await read((await write()).file, document, all.checkpoint);
assert.ok(corrected.active.some(e => e.operation === departure && e.day === "2031-06-06"));
const last = revisions.pop();
await assert.rejects(write(target), /missing or different/);
revisions.push(last);
const guard = local.guard;
local.guard = async () => { throw Error(document.contentKey); };
await assert.rejects(write(), error => !String(error).includes(document.contentKey));
local.guard = guard;
const initial = await hash(root), signedGrant = await hash(approval);
// A staged attempt can lack an ordinary local row. A lost reply may
// deduplicate the same intent, never a conflicting draft.
local.pending.push(revisions[0]);
assert.equal((await read((await write()).file, document)).drafts.length, 0);
local.pending[0] = await prepareRevision(hpke, active, morning, records[1].intent);
await assert.rejects(write(), /draft/);
local.pending = [];
local.excludedKeys = [phone.request[13]];
await assert.rejects(write(target));
local.excludedKeys = [];
delete local.boundaries[signedGrant];
await assert.rejects(write(target), /original approval day/);
local.boundaries[signedGrant] = firstDay;
const page = session.recoveryRead;
session.recoveryRead = async (...args) => {
  const result = await page(...args);
  result.revisions[0] = foreign.revisions[0];
  return result;
};
await assert.rejects(write());
session.recoveryRead = page;
console.log("Moves in both directions, redaction, stale checkpoints and interrupted export passed.");

// A legacy observation has no break shape. Keep its verified revision in a
// full backup without ever projecting the unclassified content to a peer.
const opaque = nonce(), legacy = await prepareRevision(hpke, active, nonce(16), opaque);
revisions.push(legacy);
const retained = await read((await write()).file, document);
assert.ok(retained.other.some(row => row.intent === opaque) && retained.active.length === 2);
const projected = await write(target);
assert.ok(!json(inspect(projected.file, projected.ticket).body).includes(legacy.record[9]));

const phoneEdit = nonce(16);
const tap = JSON.stringify(captureBreak(new Date("2031-06-07T07:00:00Z"), configuration));
const { recipient, ...authored } = await prepareRevision(hpke, phone, phoneEdit, tap, initial, approval);
revisions.push(authored);
const previous = await write();
delete local.boundaries[signedGrant];
const uncertain = await read((await write()).file, document);
assert.ok(uncertain.active.length === 2 && uncertain.active.every(e => e.operation !== phoneEdit));
assert.match(uncertain.notice, /approval day/);
const undo = JSON.stringify(undoBreak({ records, pending: 0 }, morning));
const { recipient: undoCopy, ...phoneUndo } = await prepareRevision(hpke, phone, nonce(16), undo, initial, approval, morning);
revisions.push(phoneUndo);
const uncertainUndo = await read((await write()).file, document);
assert.ok(uncertainUndo.active.length === 1 && uncertainUndo.active[0].operation === departure);
revisions.pop();
const backed = await archive.exportArchive(session, hpke, local, document, undefined, previous.file);
const verified = await read(backed.file, document);
assert.ok(verified.active.length === 3 && verified.active.some(e => e.operation === phoneEdit));
local.boundaries[signedGrant] = firstDay;
await assert.rejects(archive.exportArchive(session, hpke, local, document, target, foreign.full.file));

// Preserve historic grants and changes while protecting replacement writes.
const change = (action, subject, actor, tip) => ["mood-observer", "1", action,
  ...root.slice(3, 7), initial, subject, actor, tip, String(Date.now()), nonce()];
const removal = [...await signed(await matchKey(approvalKey, root[10]),
  change("revoke", target, root[7], initial)), ""];
const tip = await hash(removal);
const confirmation = await signed(await matchKey(active.serviceKey, root[8]),
  change("confirm", root[7], root[7], tip));
const devices = session.devices;
let calls = 0;
session.devices = async () => {
  const list = await devices();
  if (++calls === 2) list.entries[1].blocked = true;
  return list;
};
await assert.rejects(write(target));
session.devices = devices;
state.changes.push(removal);
state.confirmations.push(confirmation);
await assert.rejects(write());
session.devices = async () => {
  const list = await devices();
  list.entries[1].revoked = true;
  return list;
};
await assert.rejects(write(target));
await assert.rejects(archive.exportArchive(session, hpke, { ...local, actor: target }, document));
const replacement = await prepareRevision(hpke, active, nonce(16), tap, tip);
revisions.push(replacement);
const rotated = await write();
const newer = await read(rotated.file, document, verified.checkpoint);
assert.ok(newer.active.length === 4 && newer.checkpoint.tips.includes(tip));
await assert.rejects(read(restricted.file, restricted.ticket, newer.checkpoint), /Device history/);
await assert.rejects(read(previous.file, document, newer.checkpoint), /Device history/);
const oldKey = await hpke.receiver(privateJwk(bytes(phone.recipientKey), phone.request[13]));
for (const copy of [revisions[1].device, revisions[1].recovery, replacement.device, replacement.recovery]) {
  await assert.rejects(oldKey.open(bytes(copy[11]), bytes(copy[12]), encode(copy.slice(0, -3)),
    encode(copy.slice(0, 3))), { name: "OperationError" });
}
await assert.rejects(read(rotated.file, restricted.ticket));
const { recipient: ignored, ...late } = await prepareRevision(hpke, phone, nonce(16), tap, tip, approval);
revisions.push(late);
await assert.rejects(write());
revisions.pop();
console.log("Historic limited authors, legacy observations, a blocked handoff and removal before rotation passed.");

// A recovery changes every device key. The same saved document anchors the
// chain. Carry earlier approval days only from the verified full archive.
const signer = await recoveryAuthorization(document, active.enrollment);
const next = (await recoverWriter(document, active.enrollment)).identity.enrollment;
const transition = await signed(signer, ["mood-observer", "1", "recover", ...root.slice(3, 7), initial, tip,
  await conflicts.grantDigest(state.grants), nonce(16), await hash(next.root), await digest(new Uint8Array(32))]);
material.archives.push({ enrollment: active.enrollment, transition, state });
Object.assign(material, { enrollment: next, state: { changes: [], grants: [], confirmations: [] }, transition });
local.root = next.root;
local.actor = next.root[7];
local.records = [];
local.boundaries = {};
session.devices = async () => ({ scope: [...next.root.slice(3, 7), await hash(next.root)],
  entries: [{ id: next.root[7], full: true, blocked: false }] });
const combined = await archive.exportArchive(session, hpke, local, document, undefined, rotated.file);
const restored = await read(combined.file, document, newer.checkpoint);
assert.ok(restored.active.length === 4 && restored.checkpoint.scope[3] === next.root[6]);
assert.ok(restored.checkpoint.boundaries[signedGrant] === firstDay);
await assert.rejects(write(target));
material.archives[0].transition = transition.with(11, nonce());
await assert.rejects(write());
console.log("The original document verified both generations, removals and the prior signed approval day.");
