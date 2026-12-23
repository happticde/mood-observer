import { deviceList } from "./device-access.js";
import type { Identity } from "./identity.js";
import type { Revision } from "./revision.js";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

// One instance per open page and selected service. The bearer never leaves this closure.
export function createSession(origin: string) {
  const service = new URL(origin);
  if (service.protocol !== "https:" || service.origin !== origin)
    throw new Error("Select an HTTPS origin without credentials, path, query or fragment");

  const locks = new EventTarget();
  let session: { handle: string; locked: boolean; accountId?: string } | undefined;
  let pending = false;
  let generation = 0;
  function lock() {
    // Even a rejected switch or logout must take effect locally immediately.
    ++generation;
    if (session) session.locked = true;
    locks.dispatchEvent(new Event("lock"));
  }
  type Path = "/login" | "/session" | "/logout" | "/registration-scope" | "/register" | "/enrollment" |
    "/revision-challenge" | "/revisions" | "/pairing" | "/pairing-root" | "/devices" | "/device-access";

  function requireAccount(accountId: string) {
    if (!session || session.locked || session.accountId !== accountId) throw Error("Sign in first");
  }

  async function request(path: Path, payload?: object): Promise<Record<string, unknown> | null> {
    if (pending) throw new Error("A session request is already in progress");
    pending = true;
    try {
      const headers = new Headers();
      if (session && path !== "/registration-scope" && path !== "/register")
        headers.set("Authorization", "Bearer " + session.handle);
      if (payload) headers.set("Content-Type", "application/json");
      const response = await fetch(service.origin + path, {
        method: path === "/session" ? "GET" : "POST", headers, body: JSON.stringify(payload),
        credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
      });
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

  return {
    origin,
    onLock(lock: () => void) {
      locks.addEventListener("lock", lock);
      return () => locks.removeEventListener("lock", lock);
    },
    allowsLocal(accountId: string): boolean {
      return !session || (!session.locked && session.accountId === accountId);
    },
    async login(username: string, password: string): Promise<void> {
      lock();
      const start = generation;
      const handle = (await request("/login", { username, password }))?.handle;
      if (typeof handle !== "string" || !/^[a-f0-9]{64}$/.test(handle)) throw new Error("Invalid session");
      // Retain a superseded handle only to rotate or revoke it on retry.
      session = { handle, locked: start !== generation };
      if (session.locked) throw Error("Sign-in interrupted");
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
    async devices(accountId: string) {
      requireAccount(accountId);
      const data = await request("/devices", {});
      requireAccount(accountId);
      return deviceList(accountId, data?.devices);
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
    async pair(accountId: string, fields: string[], challenge: string, proof: string): Promise<string[][]> {
      requireAccount(accountId);
      const result = (await request("/pairing", { fields, challenge, proof }))?.result;
      if (!Array.isArray(result) || !result.every(row => Array.isArray(row) &&
          row.every(value => typeof value === "string"))) throw Error("Invalid pairing response");
      return result;
    },
  };
}
