import { dispatch } from "./conflicts.js";
import { hex } from "./identity.js";
import type { ActiveIdentity } from "./identity.js";
import { openDevice, prepareRevision, proveRevision, verifyAttempt } from "./revision.js";
import type { Hpke, Revision } from "./revision.js";
import type { createSession } from "./session.js";
import type { Attempts } from "./vault.js";

// Keep the identity inside the unlocked writer.
export function createWriter(identity: ActiveIdentity, attempts: Attempts, tip?: string) {
  const accountId = identity.enrollment.root[4];
  async function prepare(hpke: Hpke, operation: string, current: () => void, origins: string[], latest: string) {
    if (typeof operation !== "string" || !/^[0-9a-f]{32}$/.test(operation)) throw Error("Invalid operation");
    if (tip && tip !== latest) throw Error("Membership changed");
    const pending = await attempts.load(operation, current);
    let { digest, revision }: { digest: string; revision: Revision } = JSON.parse(pending.data);
    if (digest !== await verifyAttempt(identity, operation, revision) || !origins.includes(revision.record[8]))
      throw Error("Unexpected attempt");
    const intended = await openDevice(hpke, identity, operation, [digest, revision.record, revision.device]);
    if (revision.record[8] !== latest) {
      // The relay may already hold every byte of the old attempt, including a reader's copy.
      revision = await prepareRevision(hpke, identity, operation, intended, latest);
      digest = await verifyAttempt(identity, operation, revision);
      await pending.replace(JSON.stringify({ digest, revision }));
    }
    return { pending, revision, intended };
  }

  return {
    pending: attempts.pending,
    records: attempts.records,
    async recheck(hpke: Hpke, current: () => void, origins: string[], latest: string) {
      // A failure leaves every operation queued. Already rotated attempts
      // can be verified again after interruption without changing their IDs.
      for (const operation of await attempts.pending())
        await prepare(hpke, operation, current, origins, latest);
    },
    async stage(hpke: Hpke, intent: string, current: () => void,
        operation = hex(crypto.getRandomValues(new Uint8Array(16))), local?: AbortSignal) {
      current();
      const revision = await prepareRevision(hpke, identity, operation, intent, tip);
      const digest = await verifyAttempt(identity, operation, revision);
      await attempts.retain(operation, JSON.stringify({ digest, revision }), current,
        local && { intent, signal: local });
      return operation;
    },
    async commit(hpke: Hpke, session: ReturnType<typeof createSession>, operation: string,
        current: () => void, tips: string[]) {
      const { pending, revision, intended } = await prepare(hpke, operation, current, tips, tips.at(-1)!);
      current();
      const challenge = await session.challenge(accountId);
      current();
      const proof = await proveRevision(identity, revision, challenge);
      const receipt = await dispatch(session.origin, accountId, async () => {
        await pending.check();
        current();
        return session.commit(accountId, revision, challenge, proof);
      });
      current();
      // The relay may already hold an earlier encryption of this same operation.
      const committed = await openDevice(hpke, identity, operation, receipt);
      if (!Array.isArray(receipt) || !tips.includes(receipt[1][8])) throw Error("Unknown receipt state");
      current();
      if (committed !== intended) throw Error("Revision conflict");
      await pending.discard();
    },
  };
}
