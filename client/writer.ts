import { hex } from "./identity.js";
import type { ActiveIdentity } from "./identity.js";
import { openDevice, prepareRevision, proveRevision, verifyAttempt } from "./revision.js";
import type { Hpke, Revision } from "./revision.js";
import type { createSession } from "./session.js";
import type { Attempts } from "./vault.js";

// Keep the identity inside the unlocked writer. Only encrypted attempts survive a restart.
export function createWriter(identity: ActiveIdentity, attempts: Attempts, tip?: string) {
  const accountId = identity.enrollment.root[4];
  return {
    pending: attempts.pending,
    async stage(hpke: Hpke, intent: string, current: () => void,
        operation = hex(crypto.getRandomValues(new Uint8Array(16)))) {
      const revision = await prepareRevision(hpke, identity, operation, intent, tip);
      const digest = await verifyAttempt(identity, operation, revision);
      await attempts.retain(operation, JSON.stringify({ digest, revision }), current);
      return operation;
    },
    async commit(hpke: Hpke, session: ReturnType<typeof createSession>, operation: string,
        current: () => void, tips: string[]) {
      if (typeof operation !== "string" || !/^[0-9a-f]{32}$/.test(operation)) throw Error("Invalid operation");
      if (tip && tip !== tips.at(-1)) throw Error("Membership changed");
      const pending = await attempts.load(operation, current);
      let { digest, revision }: { digest: string; revision: Revision } = JSON.parse(pending.data);
      if (digest !== await verifyAttempt(identity, operation, revision) || !tips.includes(revision.record[8]))
        throw Error("Unexpected attempt");
      const intended = await openDevice(hpke, identity, operation, [digest, revision.record, revision.device]);
      if (revision.record[8] !== tips.at(-1)) {
        // The relay may already hold every byte of the old attempt, including a reader's copy.
        revision = await prepareRevision(hpke, identity, operation, intended, tips.at(-1));
        digest = await verifyAttempt(identity, operation, revision);
        await pending.replace(JSON.stringify({ digest, revision }));
      }
      current();
      const challenge = await session.challenge(accountId);
      current();
      const proof = await proveRevision(identity, revision, challenge);
      await pending.check();
      current();
      const receipt = await session.commit(accountId, revision, challenge, proof);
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
