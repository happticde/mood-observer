import { dispatch } from "./conflicts.js";
import { checkAuthor, checkParent, eligible, mutation } from "./delivery.js";
import { hash } from "./exchange.js";
import type { Applicant } from "./exchange.js";
import { hex } from "./identity.js";
import type { ActiveIdentity } from "./identity.js";
import type { Edit } from "./offline.js";
import type { PairState } from "./pairing.js";
import { openDevice, prepareRevision, proveRevision, verifyAttempt } from "./revision.js";
import type { Hpke, Revision } from "./revision.js";
import type { createSession } from "./session.js";
import type { Attempts } from "./vault.js";

// Keep the identity inside the unlocked writer.
export function writeAccess(state?: PairState) {
  if (!state?.active || !state.configuration || !state.approval) throw Error("Pairing incomplete");
  const { request, approval, fullRequest, fullGrant } = state;
  const chain = fullGrant && fullRequest ? [request, approval, fullRequest, fullGrant] : [request, approval];
  return { grant: fullGrant ?? approval, firstDay: state.active.firstDay, chain };
}

export async function readAttempt(hpke: Hpke, identity: ActiveIdentity | Applicant, operation: string,
    data: string, access?: ReturnType<typeof writeAccess>, rootRemoved = false) {
  const { digest, revision }: { digest: string; revision: Revision } = JSON.parse(data);
  // An older queued attempt may still contain a signed copy for the removed device.
  const withoutRoot = rootRemoved && !Object.hasOwn(revision, "recipient");
  if (digest !== await verifyAttempt(identity, operation, revision, withoutRoot)) throw Error("Unexpected attempt");
  const intent = await openDevice(hpke, identity, operation, [digest, revision.record, revision.device]);
  checkParent(revision.record, intent);
  if (access) await checkAuthor(revision.record, intent, access.chain, access.firstDay);
  return { operation, digest, revision, intent };
}

export function createWriter(identity: ActiveIdentity | Applicant, attempts: Attempts, tip?: string, state?: PairState,
    rootRemoved = false) {
  const accountId = identity.enrollment.root[4];
  const access = "request" in identity ? writeAccess(state) : undefined;

  async function encrypt(hpke: Hpke, { operation, intent }: Edit, latest = tip) {
    if (access && !eligible(intent, access)) throw Error("Outside the verified history grant");
    const revision = await prepareRevision(hpke, identity, operation, intent, latest, access?.grant,
      mutation(intent, operation).target, rootRemoved);
    const digest = await verifyAttempt(identity, operation, revision, rootRemoved);
    return { data: JSON.stringify({ digest, revision }), revision };
  }

  async function prepare(hpke: Hpke, operation: string, current: () => void, origins: string[], latest: string) {
    if (typeof operation !== "string" || !/^[0-9a-f]{32}$/.test(operation)) throw Error("Invalid operation");
    if (tip && tip !== latest) throw Error("Membership changed");
    const pending = await attempts.load(operation, current);
    const edit = await readAttempt(hpke, identity, operation, pending.data, access, rootRemoved);
    const { revision, intent: intended } = edit;
    if (!origins.includes(revision.record[8])) throw Error("Unknown attempt state");
    const legacy = revision.record[10].length === 32 && mutation(intended, operation).target;
    if (legacy || revision.record[8] !== latest || (rootRemoved && revision.recipient) ||
        access && revision.record[11] !== await hash(access.grant)) {
      // The relay may already hold every byte of the old attempt, including a reader's copy.
      const next = await encrypt(hpke, edit, latest);
      await pending.replace(next.data);
      return { pending, revision: next.revision, intended };
    }
    return { pending, revision, intended };
  }

  return {
    pending: attempts.pending,
    records: attempts.records,
    async merge(hpke: Hpke, edits: Edit[], missing: Set<string>, current: () => void, signal: AbortSignal) {
      const rows = [];
      for (const { operation, intent } of edits) {
        current();
        const data = missing.has(operation) ? (await encrypt(hpke, { operation, intent })).data : undefined;
        rows.push({ operation, intent, data });
      }
      await attempts.merge(rows, current, signal);
    },
    async recheck(hpke: Hpke, current: () => void, origins: string[], latest: string) {
      // A failure leaves every operation queued. Already rotated attempts
      // can be verified again after interruption without changing their IDs.
      for (const operation of await attempts.pending())
        await prepare(hpke, operation, current, origins, latest);
    },
    async stage(hpke: Hpke, intent: string, current: () => void,
        operation = hex(crypto.getRandomValues(new Uint8Array(16))), local?: AbortSignal) {
      current();
      const { data } = await encrypt(hpke, { operation, intent });
      await attempts.retain(operation, data, current,
        local && { intent, signal: local });
      return operation;
    },
    async commit(hpke: Hpke, session: ReturnType<typeof createSession>, operation: string,
        current: () => void, tips: string[]) {
      const { pending, revision, intended } = await prepare(hpke, operation, current, tips, tips.at(-1)!);
      current();
      const challenge = await session.challenge(accountId);
      current();
      const proof = await proveRevision(identity, revision, challenge, rootRemoved);
      const receipt = await dispatch(session.origin, accountId, async () => {
        await pending.check();
        current();
        return session.commit(accountId, revision, challenge, proof);
      });
      current();
      // The relay may already hold an earlier encryption of this same operation.
      const committed = await openDevice(hpke, identity, operation, receipt);
      if (Array.isArray(receipt)) checkParent(receipt[1], committed);
      if (!Array.isArray(receipt) || !tips.includes(receipt[1][8])) throw Error("Unknown receipt state");
      if (access) await checkAuthor(receipt[1], committed, access.chain, access.firstDay);
      current();
      if (committed !== intended) throw Error("Revision conflict");
      await pending.discard();
    },
  };
}
