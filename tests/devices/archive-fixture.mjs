import { randomUUID } from "node:crypto";
import { createIdentity, matchKey } from "../../client/identity.ts";
import { captureBreak, undoBreak } from "../../client/offline.ts";
import { archive, exchange, prepareRevision, sealConfiguration } from "./revision-client.mjs";
import * as hpke from "../interop/web/hpke.mjs";

export async function archiveFixture(morningOperation) {
  const { nonce, hash, signed } = exchange;
  const instance = randomUUID(), account = randomUUID();
  const { document, identity, approvalKey } = await createIdentity(instance, account);
  const { verifier, ...active } = identity;
  const { enrollment } = active, { root } = enrollment;
  const configuration = { zone: "Europe/Berlin", calendar: "zone-1", indicators: ["synthetic"],
    scoring: ["rule"], recommendations: ["pause"], settings: [] };
  const noon = new Date("2031-06-07T10:00:00Z");
  async function approve() {
    const { identity: phone } = await exchange.newApplicant(enrollment);
    const { request } = phone, firstDay = captureBreak(new Date(Date.now()), configuration).day;
    const sealed = await sealConfiguration(hpke, request, firstDay, configuration);
    const { offer, expected } = await exchange.createOffer(hpke, request, await hash(sealed),
      await matchKey(active.recordKey, root[9]));
    const answer = await signed(await matchKey(phone.serviceKey, request[10]),
      await exchange.answerBody(request, offer, expected));
    exchange.unexpired(request);
    const approval = await signed(await matchKey(approvalKey, root[10]),
      await exchange.approvalBody(request, offer, expected, answer));
    return { phone, request, firstDay, approval };
  }
  const now = Date.now;
  Date.now = () => noon.getTime();
  const { phone, request, firstDay, approval } = await approve().finally(() => { Date.now = now; });
  const target = request[8];
  const state = { grants: [[request, approval]], changes: [], confirmations: [] };
  const material = { enrollment, state, archives: [], transition: null };
  const records = [], revisions = [];
  async function add(action, parent, operation = nonce(16)) {
    const intent = JSON.stringify(action);
    records.push({ operation, intent });
    revisions.push(await prepareRevision(hpke, active, operation, intent, undefined, undefined, parent));
    return operation;
  }
  const capture = time => add(captureBreak(new Date(time), configuration));
  const morning = await add(captureBreak(new Date("2031-06-07T06:00:00Z"), configuration), undefined, morningOperation);
  const yesterday = await capture("2031-06-06T14:00:00Z");
  const third = await capture("2031-06-07T12:00:00Z");
  await add(undoBreak({ records, pending: 0 }, third), third);
  const session = {
    async recoveryState() { return structuredClone(material); },
    async challenge() { return nonce(); },
    async recoveryRead(_, { after }) {
      const remaining = revisions.filter(r => r.record[9] > after)
        .sort((a, b) => a.record[9].localeCompare(b.record[9]));
      return { revisions: remaining.slice(0, 2), more: remaining.length > 2 };
    },
    async devices() {
      return { scope: [...root.slice(3, 7), await hash(root)],
        entries: [root[7], target].map(id => ({ id, full: id !== target, blocked: false })) };
    },
  };
  const local = { current() {}, root, actor: root[7], configuration, boundaries: { [await hash(approval)]: firstDay },
    records, pending: [], receipts: [], guard: async () => {} };
  const write = recipient => archive.exportArchive(session, hpke, local, document, recipient);
  const full = await write(), restricted = await write(target);
  return { full, restricted, document, morning, yesterday, firstDay, configuration, target, records, revisions,
    root, local, session, material, write, add, active, phone, approval, state, approvalKey, third };
}
