import { createIdentity } from "./identity.js";
import type { createSession } from "./session.js";
import { hasVault, storePending, unlockVault } from "./vault.js";
import type { Argon2id, Grant } from "./vault.js";

type Draft = Pick<Awaited<ReturnType<typeof createIdentity>>, "identity" | "approvalKey"> &
  { accountPart: string; contentPart: string };

// One controller per session. A session is only required to activate, never to reopen offline.
export function createEnrollment(session: ReturnType<typeof createSession>, argon: Argon2id) {
  const { origin } = session;
  const tabs = new BroadcastChannel("mood-observer:lock:" + origin);
  let draft: Draft | undefined, active: Grant | undefined;
  let epoch = 0;
  function lock() {
    ++epoch;
    draft = undefined;
    active = undefined;
  }
  tabs.onmessage = lock;
  function lockTabs() {
    lock();
    tabs.postMessage("lock");
  }
  const unsubscribe = session.onLock(lockTabs);

  function current(start: number, accountId: string) {
    if (start !== epoch || !session.allowsLocal(accountId)) throw Error("Enrollment locked");
  }

  return {
    lock: lockTabs,
    close() {
      lock();
      unsubscribe();
      tabs.close();
    },
    async prepare(code: string) {
      lockTabs();
      const start = epoch;
      const { instanceId, accountId } = await session.scope(code);
      if (await hasVault(origin, accountId)) throw Error("Resume the existing setup");
      const { identity, approvalKey, document } = await createIdentity(instanceId, accountId);
      current(start, accountId);
      // Ask for one of eight groups of eight hex digits in each saved secret.
      const [a, b] = crypto.getRandomValues(new Uint8Array(2));
      const accountGroup = a % 8, contentGroup = b % 8;
      draft = { identity, approvalKey,
        accountPart: document.accountCode.slice(8 * accountGroup, 8 * accountGroup + 8),
        contentPart: document.contentKey.slice(8 * contentGroup, 8 * contentGroup + 8) };
      return { document, accountGroup, contentGroup };
    },
    async confirm(accountPart: string, contentPart: string, passphrase: string) {
      if (!draft || accountPart !== draft.accountPart || contentPart !== draft.contentPart)
        throw Error("Check both answers in the saved document");
      if (passphrase.length < 15 || passphrase.length > 1024 || /[\ud800-\udfff]/u.test(passphrase))
        throw Error("Choose a long local passphrase");
      const start = epoch;
      const { identity, approvalKey } = draft;
      await storePending(origin, identity, approvalKey, passphrase, argon,
        () => current(start, identity.enrollment.root[4]));
      if (draft?.identity === identity) draft = undefined;
    },
    async register(username: string, password: string, code: string, passphrase: string) {
      lockTabs();
      const start = epoch;
      if (password === passphrase) throw Error("Choose a separate passphrase");
      const { instanceId, accountId } = await session.scope(code);
      const vault = await unlockVault(origin, accountId, passphrase, argon);
      current(start, accountId);
      if (vault.status !== "pending" || vault.instanceId !== instanceId) throw Error("Wrong setup");
      await session.register(username, password, code, vault.commitment, vault.verifier);
    },
    async activate(passphrase: string) {
      lockTabs();
      const start = epoch;
      const accountId = await session.account();
      if (!accountId) throw Error("Sign in first");
      const vault = await unlockVault(origin, accountId, passphrase, argon);
      current(start, accountId);
      if (vault.status !== "pending") throw Error("Already activated");
      const grant = await vault.activate(session);
      current(start, accountId);
      active = grant;
    },
    async unlock(accountId: string, passphrase: string) {
      lockTabs();
      const start = epoch;
      current(start, accountId);
      const vault = await unlockVault(origin, accountId, passphrase, argon);
      current(start, accountId);
      if (vault.status !== "active") throw Error("Finish activation online");
      active = vault.grant;
    },
    // All personal writes, including offline queueing, enter through this gate.
    save<T>(accountId: string, write: (grant: Grant) => T): T {
      if (!active || active.accountId !== accountId || !session.allowsLocal(accountId)) throw Error("Recording locked");
      return write(active);
    },
  };
}
