import { createEnrollment } from "../enrollment.js";
import { createSession } from "../session.js";
import type { Argon2id } from "../vault.js";
import type { Hpke } from "../revision.js";
import { probe, type Instance } from "./probe.js";

type Preparation = Awaited<ReturnType<ReturnType<typeof createEnrollment>["prepare"]>>;

// Keep the machine-readable document intact. Number the groups for people
// reading the downloaded copy alongside the browser.
export function recoveryFile(document: Preparation["document"]) {
  const groups = (value: string) => Object.fromEntries(
    value.match(/.{8}/g)!.map((part, index) => [index + 1, part]));
  return new Blob([JSON.stringify({
    warning: "Keep both parts private. During setup enter only the two numbered groups requested.",
    accountPurpose: "Reset your password. This cannot unlock encrypted content.",
    accountGroups: groups(document.accountCode),
    contentPurpose: "Restore encrypted content. This cannot reset your password.",
    contentGroups: groups(document.contentKey),
    ...document,
  }, null, 2)], { type: "application/json" });
}

export function firstBrowser(home: Instance, argon: Argon2id, hpke: Hpke, onLock: () => void) {
  let target: string | undefined;
  let interrupted = false;
  let switching = false;

  function check() {
    if (interrupted) throw Error("Setup interrupted");
  }

  // The controller locks tabs synchronously when starting a session change.
  // Other locks invalidate even an operation waiting on the service.
  function change<T>(start: () => T) {
    check();
    switching = true;
    try { return start(); }
    finally { switching = false; }
  }

  function match(account: string) {
    check();
    if (target && account !== target) throw Error("Different account");
  }

  function connect() {
    const session = createSession(home.origin);
    let reserved: string | undefined;
    const device = createEnrollment({
      ...session,
      async scope(code) {
        const scope = await session.scope(code);
        match(scope.accountId);
        if (scope.instanceId !== home.instance) throw Error("Unexpected instance");
        reserved = scope.accountId;
        return scope;
      },
      async register(...args) {
        check();
        await session.register(...args);
        check();
        target = reserved;
      },
      async account() {
        const id = await session.account();
        if (id) match(id);
        return id;
      },
      async activate(account, enrollment, commitment) {
        match(account);
        if (enrollment.root[3] !== home.instance) throw Error("Unexpected instance");
        await session.activate(account, enrollment, commitment);
        check();
        target = account;
      },
    }, argon, hpke, () => {
      if (switching) return;
      interrupted = true;
      target = undefined;
      onLock();
    });
    return { session, device };
  }
  let connection = connect();

  async function atHome() {
    if (await probe(home) !== "Instance reachable") throw Error("Check home connection");
    check();
  }

  return {
    close: () => connection.device.close(),
    lock: () => connection.device.lock(),
    async prepare(code: string) {
      await atHome();
      const draft = await change(() => connection.device.prepare(code));
      check();
      target = draft.document.root[4];
      return draft;
    },
    confirm: (code: string, key: string, passphrase: string) =>
      connection.device.confirm(code, key, passphrase),
    async finish(username: string, password: string, passphrase: string, invitation?: string) {
      if (!username || !password || !passphrase || password === passphrase || invitation === "")
        throw Error("Separate credentials required");
      await atHome();
      const { session, device } = connection;
      try {
        if (invitation !== undefined)
          await change(() => device.register(username, password, invitation, passphrase));
        await change(() => session.login(username, password));
        await change(() => device.activate(passphrase));
        check();
        if (!target) throw Error("Missing first account");
        device.save(target, grant => {
          if (grant.instanceId !== home.instance || grant.accountId !== target || grant.access !== "full")
            throw Error("First browser access required");
        });
      } catch (error) {
        // A valid sign-in can still be for the wrong account. Discard its
        // session before retrying. Keep the checked account and pending vault.
        if (!interrupted) {
          change(device.close);
          connection = connect();
        }
        throw error;
      }
    },
    async save() {
      check();
      if (!target) throw Error("History locked");
      const { device } = connection;
      // The same protected writer as offline recording. This fixture uses
      // the Berlin test calendar until the account has a verified calendar.
      await device.recordBreak(target, { zone: "Europe/Berlin", calendar: "zone-1" });
      check();
      return (await device.localBreaks(target)).pending;
    },
  };
}
