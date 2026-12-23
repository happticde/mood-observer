import { hex } from "./identity.js";
import type { ActiveIdentity } from "./identity.js";
import { openDevice, prepareRevision, proveRevision, verifyAttempt } from "./revision.js";
import type { Hpke, Revision } from "./revision.js";
import type { createSession } from "./session.js";
import type { Attempts } from "./vault.js";

// Keep the identity inside the unlocked writer. Only encrypted attempts survive a restart.
export function createWriter(identity: ActiveIdentity, attempts: Attempts) {
  const accountId = identity.enrollment.root[4];
  return {
    pending: attempts.pending,
    async stage(hpke: Hpke, intent: string, current: () => void,
        operation = hex(crypto.getRandomValues(new Uint8Array(16)))) {
      const revision = await prepareRevision(hpke, identity, operation, intent);
      const digest = await verifyAttempt(identity, operation, revision);
      await attempts.retain(operation, JSON.stringify({ digest, revision }), current);
      return operation;
    },
    async commit(hpke: Hpke, session: ReturnType<typeof createSession>, operation: string, current: () => void) {
      if (typeof operation !== "string" || !/^[0-9a-f]{32}$/.test(operation)) throw Error("Invalid operation");
      const pending = await attempts.load(operation, current);
      const { digest, revision }: { digest: string; revision: Revision } = JSON.parse(pending.data);
      if (digest !== await verifyAttempt(identity, operation, revision)) throw Error("Unexpected attempt");
      current();
      const challenge = await session.challenge(accountId);
      current();
      const proof = await proveRevision(identity, revision, challenge);
      current();
      const receipt = await session.commit(accountId, revision, challenge, proof);
      current();
      // The relay may already hold an earlier encryption of this same operation.
      const committed = await openDevice(hpke, identity, operation, receipt);
      const intended = await openDevice(hpke, identity, operation, [digest, revision.record, revision.device]);
      current();
      if (committed !== intended) throw Error("Revision conflict");
      await pending.discard();
    },
  };
}
