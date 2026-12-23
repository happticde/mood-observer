import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createIdentity, verifyActiveIdentity } from "../../client/identity.ts";
import { exchange, recovery, prepareRevision, openRecovery } from "./revision-client.mjs";
import * as hpke from "../interop/web/hpke.mjs";

const { nonce, same } = exchange;
const instance = randomUUID(), account = randomUUID();
const setup = await createIdentity(instance, account);
const { document, identity: { enrollment, verifier, ...keys } } = setup;
const other = await createIdentity(instance, randomUUID());
const empty = () => ({ changes: [], confirmations: [], grants: [] });
let material = { enrollment, state: empty(), archives: [], transition: null };
const operation = nonce(16), intent = nonce();
const original = await prepareRevision(hpke, { enrollment, ...keys }, operation, intent);
const { verifier: foreignVerifier, ...foreign } = other.identity;
const substituted = await prepareRevision(hpke, foreign, operation, intent);
let revisions = [original], saved, attempts = 0;
const session = {
  recoveryState: async () => structuredClone(material),
  challenge: async () => nonce(),
  recoveryRead: async () => ({ revisions, more: false }),
  async recoveryCommit(id, { transition, enrollment }) {
    assert.ok(id === account && same(saved.transition, transition));
    if (++attempts === 1) throw Error("Interrupted before commit");
    const previous = { enrollment: material.enrollment, state: material.state, transition };
    material = { enrollment, state: empty(), archives: [...material.archives, previous], transition };
    return transition;
  },
};
const store = {
  checkPins: async () => {},
  async stage(_, identity, approval, transition, check, remaining) {
    check();
    saved = {
      identity, transition, active: false, cursor: "", completed: false, remaining,
      activate() { this.active = true; },
      checkpoint(cursor, completed, records) {
        this.remaining = this.remaining.filter(id => !records.some(record => record.receipt === id));
        Object.assign(this, { cursor, completed, records });
      },
    };
  },
  resume: async () => saved,
};
const controller = () => recovery.recovery(session, hpke, account, () => {}, store);
const passphrase = nonce();
const review = controller();
await assert.rejects(review.review(other.document));
await assert.rejects(review.review({ ...document, fingerprint: nonce() }));
await review.review(document);
review.cancel();
await assert.rejects(review.recover(document, passphrase, true));
const fresh = controller();
const draft = await fresh.prepareFreshStart(true);
const readGroup = (secret, group) => secret.slice(group * 8, group * 8 + 8);
const challenge = session.challenge;
session.challenge = async () => { fresh.cancel(); return nonce(); };
await assert.rejects(fresh.freshStart(readGroup(draft.document.accountCode, draft.accountGroup),
  readGroup(draft.document.contentKey, draft.contentGroup), passphrase, true), /cancelled/);
session.challenge = challenge;
assert.ok(!attempts && !saved);
const interrupted = controller();
await interrupted.review(document);
await assert.rejects(interrupted.recover(document, passphrase, true), /Interrupted before commit/);
assert.ok(!material.transition && !saved.active);
await assert.rejects(controller().resume(passphrase, other.document, true));
await assert.rejects(controller().resume(passphrase, document));
await controller().resume(passphrase, document, true);
assert.ok(attempts === 2 && !saved.active);
const committed = structuredClone(material);
for (const index of [0, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]) {
  material = structuredClone(committed);
  material.archives[0].transition[index] = nonce();
  await assert.rejects(controller().resume(passphrase, document));
  assert.ok(!saved.active);
}
material = { ...committed, archives: [] };
await assert.rejects(controller().resume(passphrase, document));
material = committed;
for (revisions of [[substituted], [original, original], [{ ...original, recovery: substituted.recovery }]]) {
  await assert.rejects(controller().resume(passphrase, document));
  assert.ok(!saved.completed && !saved.cursor && !saved.records);
}
revisions = [original];
await controller().resume(passphrase, document);
assert.ok(saved.active && saved.completed && saved.records[0].intent === intent && attempts === 2);
const { verifier: unused, ...active } = saved.identity;
await verifyActiveIdentity(active);
const second = await prepareRevision(hpke, active, nonce(16), nonce());
await openRecovery(hpke, document, active.enrollment, second.record[9], second);

// A second total loss must still use the original document. Neither generation
// may disappear from the chain or supply a record without a matching signature.
revisions = [original, second].sort((a, b) => a.record[9].localeCompare(b.record[9]));
const repeat = controller();
await repeat.review(document);
await repeat.recover(document, passphrase, true);
const archives = material.archives;
material.archives = archives.slice(1);
await assert.rejects(controller().resume(passphrase, document));
material.archives = archives;
await controller().resume(passphrase, document);
assert.ok(saved.completed && saved.records.length === 2 && attempts === 3);
const partial = controller();
await partial.review(document);
await partial.recover(document, passphrase, true);
revisions = [original];
const result = await controller().resume(passphrase, document);
assert.ok(result.missing === 1 && result.restored === 1 && result.notice.includes("missing since preview"));
console.log("Pre-commit retry, authenticated generations, missing evidence and foreign batches passed.");
