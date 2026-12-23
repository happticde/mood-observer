import { hex, unhex, verifyActiveIdentity, verifyIdentity } from "./identity.js";
import type { ActiveIdentity, Identity } from "./identity.js";
import type { createSession } from "./session.js";

// The trusted static client supplies a local Argon2id worker. No fallback or network derivation.
type Bytes = Uint8Array<ArrayBuffer>;
export type Argon2id = (input: {
  password: Bytes; salt: Bytes; memorySize: number; iterations: number; parallelism: number; hashLength: number;
}) => Promise<Bytes>;

type Row = {
  version: 1;
  scope: string[];
  salt: string;
  wrapped: string;
  snapshot: string;
};
type Approval = { salt: string; sealed: string };
export type Grant = Readonly<{
  instanceId: string; accountId: string; history: string; generation: string; enrollment: string; access: "full";
}>;
type Snapshot = { status: "pending"; identity: Identity; approval: Approval } |
  { status: "active"; identity: ActiveIdentity; approval: Approval };

const utf8 = new TextEncoder();
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
const aes = (raw: Bytes) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);

async function derive(argon: Argon2id, passphrase: string, salt: string) {
  const password = utf8.encode(passphrase);
  try {
    const raw = await argon({ password, salt: unhex(salt), memorySize: 65536, iterations: 3,
      parallelism: 4, hashLength: 32 });
    try {
      if (raw.length !== 32) throw Error("Invalid derivation");
      return await aes(raw);
    } finally {
      raw.fill(0);
    }
  } finally {
    password.fill(0);
  }
}

function parameters(scope: string[], purpose: string, iv: Bytes) {
  const additionalData = utf8.encode(JSON.stringify(["mood-observer", 1, purpose, ...scope]));
  return { name: "AES-GCM", iv, additionalData };
}

async function seal(key: CryptoKey, scope: string[], purpose: string, bytes: Bytes) {
  const iv = random(12);
  const encrypted = await crypto.subtle.encrypt(parameters(scope, purpose, iv), key, bytes);
  return hex(new Uint8Array([...iv, ...new Uint8Array(encrypted)]));
}

async function open(key: CryptoKey, scope: string[], purpose: string, ciphertext: string) {
  const bytes = unhex(ciphertext);
  return new Uint8Array(await crypto.subtle.decrypt(parameters(scope, purpose, bytes.subarray(0, 12)),
    key, bytes.subarray(12)));
}

// Never overwrite another tab's setup or recreate a vault deleted during an online attempt.
function transact(origin: string, accountId: string, next?: Row, previous?: Row): Promise<Row | undefined> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("mood-observer", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("vaults");
    request.onerror = () => reject(Error("Vault unavailable"));
    request.onsuccess = () => {
      const db = request.result;
      let tx: IDBTransaction;
      try {
        tx = db.transaction("vaults", next ? "readwrite" : "readonly", { durability: "strict" });
      } catch {
        return reject(Error("Vault unavailable"));
      } finally {
        db.close();
      }
      const store = tx.objectStore("vaults"), key = [origin, accountId];
      const read = store.get(key);
      read.onsuccess = () => {
        if (!next) return;
        if (!previous) store.add(next, key);
        else if (read.result?.snapshot === previous.snapshot) store.put(next, key);
        else tx.abort();
      };
      tx.oncomplete = () => resolve(read.result);
      tx.onabort = () => reject(Error("Vault changed or unavailable"));
    };
  });
}

export async function hasVault(origin: string, accountId: string) {
  return !!await transact(origin, accountId);
}

export async function storePending(origin: string, identity: Identity, approvalKey: string,
    passphrase: string, argon: Argon2id, checkCurrent: () => void) {
  await verifyIdentity(identity);
  const scope = [origin, ...identity.enrollment.root.slice(3, 8)];
  const salt = hex(random(16)), approvalSalt = hex(random(16));
  // Routine unlock never derives the second key or exposes the approval scalar.
  const approval = {
    salt: approvalSalt,
    sealed: await seal(await derive(argon, passphrase, approvalSalt), scope, "approval", unhex(approvalKey)),
  };
  const wrapper = await derive(argon, passphrase, salt);
  const raw = random(32);
  const key = await aes(raw);
  const wrapped = await seal(wrapper, scope, "vault", raw);
  raw.fill(0);
  const pending: Snapshot = { status: "pending", identity, approval };
  const snapshot = await seal(key, scope, "snapshot", utf8.encode(JSON.stringify(pending)));
  checkCurrent();
  await transact(origin, scope[2], { version: 1, scope, salt, wrapped, snapshot });
  checkCurrent();
}

export async function unlockVault(origin: string, accountId: string, passphrase: string, argon: Argon2id) {
  const row = await transact(origin, accountId);
  if (!row || row.version !== 1 || !Array.isArray(row.scope) || row.scope.length !== 6 ||
      row.scope[0] !== origin || row.scope[2] !== accountId ||
      !row.scope.every(value => typeof value === "string" && value.length <= 2048) ||
      typeof row.salt !== "string" || !/^[0-9a-f]{32}$/.test(row.salt) ||
      typeof row.wrapped !== "string" || !/^[0-9a-f]{120}$/.test(row.wrapped) ||
      typeof row.snapshot !== "string" || row.snapshot.length > 16384) throw Error("Invalid vault");
  const { scope } = row;
  const wrapper = await derive(argon, passphrase, row.salt);
  const raw = await open(wrapper, scope, "vault", row.wrapped);
  const key = await aes(raw);
  raw.fill(0);
  const bytes = await open(key, scope, "snapshot", row.snapshot);
  const saved: Snapshot = JSON.parse(new TextDecoder().decode(bytes));
  bytes.fill(0);
  if (saved.status === "pending") await verifyIdentity(saved.identity);
  else if (saved.status === "active") await verifyActiveIdentity(saved.identity);
  else throw Error("Invalid vault state");
  const expected = [origin, ...saved.identity.enrollment.root.slice(3, 8)];
  if (scope.some((value, i) => value !== expected[i])) throw Error("Invalid vault binding");
  const grant: Grant = Object.freeze({ instanceId: scope[1], accountId, history: scope[3],
    generation: scope[4], enrollment: scope[5], access: "full" });
  if (saved.status === "active") return { status: "active" as const, grant };

  const { verifier, ...identity } = saved.identity;
  return {
    status: "pending" as const, accountId, verifier, commitment: identity.commitment, instanceId: scope[1],
    async activate(session: ReturnType<typeof createSession>) {
      if (session.origin !== origin) throw Error("Wrong service");
      await session.activate(accountId, identity.enrollment, identity.commitment);
      const active: Snapshot = { status: "active", identity, approval: saved.approval };
      const snapshot = await seal(key, scope, "snapshot", utf8.encode(JSON.stringify(active)));
      await transact(origin, accountId, { ...row, snapshot }, row);
      return grant;
    },
  };
}
