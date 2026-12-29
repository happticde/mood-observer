import { deviceList } from "./device-access.js";
import { nonce } from "./exchange.js";
import type { Identity } from "./identity.js";
import type { Revision } from "./revision.js";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const secret = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const review = "Sign in again to review your devices and block any you don't recognize.";
const replacement = "The previous account code is spent. Save the new code. " +
  "Your content key is still valid. Keep the old document until you have backed up that key.";
const interrupted = "Code replacement unconfirmed. Keep the old document. " +
  "Sign in with the new password and request another code if the reset succeeded.";

// One instance per open page and selected service. The bearer never leaves this closure.
export function createSession(origin: string, checkCurrent?: () => void, requestSignal?: () => AbortSignal) {
  const service = new URL(origin);
  if (service.protocol !== "https:" || service.origin !== origin)
    throw new Error("Select an HTTPS origin without credentials, path, query or fragment");

  const locks = new EventTarget();
  type Lock = "access" | "reset" | "sync";
  let session: { handle: string; locked?: Lock; accountId?: string } | undefined;
  let phone: string | undefined;
  let pending = false;
  let generation = 0;
  function lock(resetAccount?: string) {
    // Even a rejected switch or logout must take effect locally immediately.
    ++generation;
    if (session && session.locked !== "access") session.locked = resetAccount ? "reset" : "access";
    locks.dispatchEvent(new CustomEvent("lock", { detail: resetAccount }));
  }
  type Path = "/login" | "/session" | "/logout" | "/registration-scope" | "/register" | "/enrollment" |
    "/revision-challenge" | "/revisions" | "/sync" | "/pairing" | "/pairing-root" | "/comparison" | "/devices" | "/device-access" |
    "/reset-challenge" | "/reset-code" | "/reset-device" | "/recovery-code" | "/revocations" |
    "/recovery-state" | "/recovery-read" | "/recovery-commit" | "/relay" | "/qr";

  function requireAccount(accountId: string) {
    if (!session || session.locked || session.accountId !== accountId) throw Error("Sign in first");
  }

  async function request(path: Path, payload?: object, handle = session?.handle): Promise<Record<string, unknown> | null> {
    checkCurrent?.();
    if (pending) throw new Error("A session request is already in progress");
    pending = true;
    try {
      const headers = new Headers();
      if (handle && path !== "/registration-scope" && path !== "/register" && !path.startsWith("/reset-"))
        headers.set("Authorization", "Bearer " + handle);
      if (payload) headers.set("Content-Type", "application/json");
      const response = await fetch(service.origin + path, {
        method: path === "/session" ? "GET" : "POST", headers, body: JSON.stringify(payload),
        signal: requestSignal?.(),
        credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
      });
      checkCurrent?.();
      if (path === "/register" && response.status === 201) return null;
      if ((path === "/session" && response.status === 401) || (path === "/logout" && response.status === 204)) {
        session = undefined;
        return null;
      }
      if (response.status !== 200 || path === "/logout" || path === "/register")
        throw new Error("Service request failed");
      // A JSON parser error can include an excerpt of the response.
      const data: unknown = await response.json().catch(() => null);
      if (data && typeof data === "object" && !Array.isArray(data) &&
          Object.keys(data).length === (path === "/registration-scope" ? 2 : 1))
        return data as Record<string, unknown>;
      throw new Error("Invalid session response");
    } finally {
      pending = false;
    }
  }

  async function loginHandle(username: string, password: string) {
    const handle = (await request("/login", { username, password }))?.handle;
    if (!secret(handle)) throw new Error("Invalid session");
    return handle;
  }

  async function devices(accountId: string) {
    requireAccount(accountId);
    const data = await request("/devices", {});
    requireAccount(accountId);
    return deviceList(accountId, data?.devices);
  }

  function checkResetAccount(accountId: string) {
    if (typeof accountId !== "string" || !uuid.test(accountId) || (session && session.accountId !== accountId))
      throw Error("Check the recovery account");
  }

  // Dispatch without the old handle. On a lost reply keep it locked for logout or rotation only.
  async function reset<T>(accountId: string, path: "/reset-code" | "/reset-device", body: object,
      confirm: (data: Record<string, unknown>) => T) {
    checkResetAccount(accountId);
    if (pending) throw Error("A session request is already in progress");
    lock(accountId);
    const start = generation;
    const data = await request(path, body).catch(() => null);
    if (!data || start !== generation)
      throw Error(path === "/reset-code" ? interrupted : "Reset unconfirmed. Try signing in with the new password.");
    const result = confirm(data);
    session = undefined;
    return result;
  }

  function afterReset(accountId: string, notice = review) {
    return { accountId, notice, reviewDevices: () => devices(accountId) };
  }

  function renewed(accountId: string, accountCode: unknown, notice = replacement) {
    if (!secret(accountCode)) throw Error(interrupted);
    return { ...afterReset(accountId, notice), accountCode };
  }

  return {
    origin,
    onLock(handler: (resetAccount?: string) => void) {
      const listen = (event: Event) => handler((event as CustomEvent<string | null>).detail ?? undefined);
      locks.addEventListener("lock", listen);
      return () => locks.removeEventListener("lock", listen);
    },
    allowsLocal(accountId: string): boolean {
      // An interrupted reset must still permit a fresh offline unlock on the same account.
      return !session || (session.locked !== "access" && session.accountId === accountId);
    },
    async login(username: string, password: string): Promise<void> {
      lock();
      const start = generation;
      const handle = await loginHandle(username, password);
      // Retain a superseded handle only to rotate or revoke it on retry.
      session = start === generation ? { handle } : { handle, locked: "access" };
      if (session.locked) throw Error("Sign-in interrupted");
    },
    // Sync can attach online access to an existing local unlock, never switch
    // accounts. Keep a previous handle only for rotation on a retry.
    async signInForSync(accountId: string, fingerprint: string, username: string, password: string) {
      if (pending || !uuid.test(accountId) || !secret(fingerprint) ||
          (session && (session.accountId !== accountId || (session.locked && session.locked !== "sync"))))
        throw Error("Expected the same local account");
      const start = ++generation;
      function current() {
        checkCurrent?.();
        if (start !== generation) throw Error("Sign-in interrupted");
      }
      if (session) session.locked = "sync";
      const candidate = await loginHandle(username, password);
      current();
      const account = await request("/session", undefined, candidate);
      current();
      if (account?.accountId !== accountId) throw Error("Different account");
      const root = await request("/pairing-root", {}, candidate);
      current();
      if (root?.fingerprint !== fingerprint) throw Error("Wrong enrollment");
      session = { handle: candidate, accountId };
    },
    async account(): Promise<string | null> {
      if (!session || session.locked) return null;
      const data = await request("/session");
      if (!data || session.locked) return null;
      if (typeof data.accountId !== "string" || !uuid.test(data.accountId)) throw new Error("Invalid account");
      session.accountId = data.accountId;
      return data.accountId;
    },
    async logout(): Promise<void> {
      lock();
      await request("/logout");
    },
    async resetWithCode(accountId: string, code: string, password: string) {
      if (!secret(code) || typeof password !== "string" || !password || password === code)
        throw Error("Enter the account code and a separate new password");
      return reset(accountId, "/reset-code", { accountId, code, password }, data => {
        if (data.accountCode === code) throw Error(interrupted);
        return renewed(accountId, data.accountCode, replacement + " " + review);
      });
    },
    async replaceRecoveryCode(accountId: string, password: string) {
      requireAccount(accountId);
      if (typeof password !== "string" || !password) throw Error("Confirm the current password");
      const data = await request("/recovery-code", { accountId, password })
        .catch(() => { throw Error(interrupted); });
      requireAccount(accountId);
      return renewed(accountId, data?.accountCode);
    },
    checkResetAccount,
    async resetChallenge(accountId: string, device: string) {
      checkResetAccount(accountId);
      const challenge = (await request("/reset-challenge", { accountId, device }))?.challenge;
      if (!secret(challenge)) throw Error("Invalid reset challenge");
      return challenge;
    },
    async submitDeviceReset(fields: string[], challenge: string, password: string, proof: string) {
      const accountId = fields[4];
      return reset(accountId, "/reset-device", { fields, challenge, password, proof }, data => {
        if (data.accountId !== accountId) throw Error("Unconfirmed password reset");
        return afterReset(accountId);
      });
    },
    async scope(code: string) {
      const data = await request("/registration-scope", { code });
      if (!data || typeof data.instanceId !== "string" || !uuid.test(data.instanceId) ||
          typeof data.accountId !== "string" || !uuid.test(data.accountId)) throw new Error("Invalid scope");
      return { instanceId: data.instanceId, accountId: data.accountId };
    },
    async register(username: string, password: string, code: string, commitment: string, verifier: string) {
      await request("/register", { username, password, code, commitment, verifier });
    },
    async activate(accountId: string, enrollment: Identity["enrollment"], commitment: string) {
      requireAccount(accountId);
      const data = await request("/enrollment", enrollment);
      if (data?.commitment !== commitment) throw new Error("Unconfirmed enrollment");
    },
    async challenge(accountId: string, unblock?: string) {
      requireAccount(accountId);
      const challenge = (await request("/revision-challenge", { unblock }))?.challenge;
      if (typeof challenge !== "string" || !/^[a-f0-9]{64}$/.test(challenge)) throw Error("Invalid challenge");
      return challenge;
    },
    async commit(accountId: string, revision: Revision, challenge: string, proof: string) {
      requireAccount(accountId);
      return (await request("/revisions", { ...revision, challenge, proof }))?.receipt;
    },
    async sync(accountId: string, challenge: string, proof: string) {
      requireAccount(accountId);
      const data = await request("/sync", { challenge, proof });
      requireAccount(accountId);
      if (!Array.isArray(data?.revisions)) throw Error("Invalid sync response");
      return data.revisions;
    },
    async relay(accountId: string, fields: string[], challenge: string, proof: string): Promise<string[][]> {
      requireAccount(accountId);
      const result = (await request("/relay", { fields, challenge, proof }))?.result;
      requireAccount(accountId);
      if (!Array.isArray(result) || result.length > (fields[2] === "inbox" ? 16 : 0) ||
          !result.every(row => Array.isArray(row) && row.length === 17 &&
            row.every(value => typeof value === "string"))) throw Error("Invalid relay response");
      return result;
    },
    devices,
    async recoveryState(accountId: string) {
      requireAccount(accountId);
      const data = await request("/recovery-state", {});
      requireAccount(accountId);
      return data?.recovery;
    },
    async recoveryRead(accountId: string, body: { challenge: string; proof: string; after: string; target?: string }) {
      requireAccount(accountId);
      const data = await request("/recovery-read", body);
      requireAccount(accountId);
      return data?.batch;
    },
    async recoveryCommit(accountId: string, body: {
      transition: string[]; enrollment: Identity["enrollment"]; verifier: string; challenge: string; proof: string;
    }) {
      requireAccount(accountId);
      const data = await request("/recovery-commit", body);
      requireAccount(accountId);
      session = undefined;
      lock(accountId);
      return data?.transition;
    },
    async revocations(accountId: string,
        change?: { fields: string[]; challenge: string; proof: string; recoveryProof?: string }, fingerprint?: string) {
      requireAccount(accountId);
      const data = await request("/revocations", change ?? { fingerprint });
      requireAccount(accountId);
      return data?.state;
    },
    async finishRetirement(accountId: string, signedOut: boolean) {
      requireAccount(accountId);
      if (!signedOut) await request("/logout");
      session = undefined;
      lock(accountId);
    },
    async changeAccess(accountId: string, fields: string[], challenge: string, proof: string) {
      requireAccount(accountId);
      const data = await request("/device-access", { fields, challenge, proof });
      requireAccount(accountId);
      return deviceList(accountId, data?.devices);
    },
    async checkInvitation(accountId: string, fingerprint: string) {
      requireAccount(accountId);
      if ((await request("/pairing-root", {}))?.fingerprint !== fingerprint) throw Error("Wrong enrollment");
    },
    async retiredOffer(accountId: string, fields: string[]) {
      requireAccount(accountId);
      const reply = await request("/comparison", { kind: "retired", code: fields[8], fields });
      requireAccount(accountId);
      return reply?.retired === true;
    },
    async invitePhone(accountId: string, code: string, kind: "open" | "poll" | "offer" | "answer" | "cancel",
        fields?: string[], proof?: string) {
      requireAccount(accountId);
      const result = await request("/qr", { kind, code, fields, proof });
      requireAccount(accountId);
      return result?.value;
    },
    async scannedPhone(code: string, kind: "scan" | "challenge" | "submit" | "compare" | "respond" | "ready" | "finish" |
        "leave" | "replace",
        fields?: string[], challenge?: string, proof?: string) {
      if (session) throw Error("Open in a separate phone browser");
      phone ??= nonce();
      return (await request("/qr", { kind, code, phone, fields, challenge, proof }))?.value;
    },
    async comparison(accountId: string, kind: "first-full" | "pair-request" | "pair-offer" | "pair-answer",
        code: string, fields?: string[]): Promise<string[]> {
      requireAccount(accountId);
      const row = (await request("/comparison", { kind, code, fields }))?.fields;
      requireAccount(accountId);
      if (!Array.isArray(row) || !row.every(item => typeof item === "string") ||
          row[2] !== kind || row[4] !== accountId || (code.length === 32 && row[8] !== code) ||
          (fields && JSON.stringify(fields) !== JSON.stringify(row))) throw Error("Unexpected comparison");
      return row;
    },
    async pair(accountId: string, fields: string[], challenge: string, proof: string): Promise<string[][]> {
      requireAccount(accountId);
      const result = (await request("/pairing", { fields, challenge, proof }))?.result;
      if (!Array.isArray(result) || !result.every(row => Array.isArray(row) &&
          row.every(value => typeof value === "string"))) throw Error("Invalid pairing response");
      return result;
    },
  };
}
