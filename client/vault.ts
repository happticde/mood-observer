import { coverage, covers, dispatch, merge, parseCoverage, pendingKey, review, serialize } from "./conflicts.js";
import type { Coverage, Ledger } from "./conflicts.js";
import { transaction } from "./storage.js";
import { hex, matchKey, sign, unhex, verifyActiveIdentity, verifyIdentity } from "./identity.js";
import { encode, hash, newApplicant, same, verifyApplicant } from "./exchange.js";
import type { Applicant, Enrollment } from "./exchange.js";
import { pairing } from "./pairing.js";
import type { PairState } from "./pairing.js";
import type { Hpke, RecoveryDocument, Revision } from "./revision.js";
import { revocations, verifyChanges } from "./revocation.js";
import type { ActiveIdentity, Identity } from "./identity.js";
import type { createSession } from "./session.js";
import { createWriter } from "./writer.js";
import { foreground } from "./sync.js";
import { transfers } from "./transfer.js";
import type { TransferState } from "./transfer.js";
import type { Edit, RecoveredEdit } from "./offline.js";
import { changeAccess } from "./device-access.js";
import type { AccessChange } from "./device-access.js";
import type { Transition } from "./recovery.js";
import { exportArchive } from "./archive.js";
import type { Configuration } from "./delivery.js";

// The trusted static client supplies local Argon2id. No fallback or network derivation.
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
  recoveryTip?: string;
  observedTip?: string;
  rotating?: boolean;
  conflict?: Coverage & { excludedKeys: string[] };
};
type Approval = { salt: string; sealed: string };
export type Grant = Readonly<{
  instanceId: string; accountId: string; history: string; generation: string; enrollment: string;
  access: "full" | "limited"; firstDay?: string; provisional?: boolean;
}>;
type Device = { status: "active"; identity: ActiveIdentity } | { status: "applicant"; identity: Applicant };
type Restore = {
  transition: Transition; cursor: string; completed: boolean; remaining: string[];
  count?: number; replay?: boolean; inventory?: string;
};
type LocalState = TransferState & {
  rotating?: boolean; ledger?: Ledger; pairing?: PairState; tip?: string; retiring?: string[]; restore?: Restore;
  promptedDays?: string[];
  excludedKeys?: string[];
  importFrom?: string[];
};
type Setup = ({ status: "pending"; identity: Identity } | Device) & LocalState;
type Snapshot = Setup & { approval: Approval };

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

async function encryptSnapshot(key: CryptoKey, scope: string[], data: Snapshot) {
  const bytes = utf8.encode(JSON.stringify(data));
  const snapshot = await seal(key, scope, "snapshot", bytes).finally(() => bytes.fill(0));
  if (snapshot.length > 300000) throw Error("Vault state too large");
  return snapshot;
}

const queue = (scope: string[]) => IDBKeyRange.bound([...scope, "0".repeat(32)], [...scope, "f".repeat(32)]);
const unchanged = (row: Row | undefined, previous: Row) =>
  row?.snapshot === previous.snapshot && row.recoveryTip === previous.recoveryTip &&
  row.observedTip === previous.observedTip;

// Never overwrite another tab's setup or recreate a vault deleted during an online attempt.
function transact(origin: string, accountId: string, next?: Row, previous?: Row,
    pending?: string[], finishConflict = false): Promise<Row | undefined> {
  return transaction(!!next, tx => {
    const store = tx.objectStore("vaults"), key = [origin, accountId];
    const read = store.get(key);
    read.onsuccess = () => {
      if (!next) return;
      if (finishConflict) tx.objectStore("recovery").delete(pendingKey(origin, accountId));
      if (!previous) store.add(next, key);
      else if (!unchanged(read.result, previous)) tx.abort();
      else if (!pending) store.put(next, key);
      else {
        // Freeze exactly the encrypted attempts present at consent, including replacements.
        const check = tx.objectStore("attempts").getAll(queue(previous.scope));
        check.onsuccess = () => {
          if (check.result.length !== pending.length || check.result.some((v, i) => v !== pending[i])) tx.abort();
          else store.put(next, key);
        };
      }
    };
    return read;
  });
}

async function erase(row: Row) {
  await transaction(true, tx => {
    const vaults = tx.objectStore("vaults"), id = [row.scope[0], row.scope[2]];
    const read = vaults.get(id);
    read.onsuccess = () => {
      if (!unchanged(read.result, row)) return tx.abort();
      tx.objectStore("attempts").delete(queue(row.scope));
      tx.objectStore("records").delete(queue(row.scope));
      tx.objectStore("recovery").delete(queue(row.scope));
      vaults.delete(id);
    };
    return read;
  });
}

export type Attempts = ReturnType<typeof attempts>;

function attempts(row: Row, key: CryptoKey) {
  async function access(operation: string, current: () => void,
      change?: (store: IDBObjectStore, id: string[], previous?: string) => void,
      signal?: AbortSignal): Promise<string | undefined> {
    const id = [...row.scope, operation];
    let quota: DOMException | undefined;
    return transaction(!!change, tx => {
      const vault = tx.objectStore("vaults").get([row.scope[0], row.scope[2]]);
      const store = tx.objectStore("attempts"), read = store.get(id);
      read.onsuccess = () => {
        try {
          current();
          if (!unchanged(vault.result, row)) return tx.abort();
          change?.(store, id, read.result);
        } catch (error) {
          if (error instanceof DOMException && error.name === "QuotaExceededError") quota = error;
          // A concurrent lock or an interrupted write may have aborted it already.
          try { tx.abort(); } catch { /* No live transaction left. */ }
        }
      };
      return read;
    }, signal).catch(error => { throw quota ?? error; });
  }
  return {
    async records(current: () => void) {
      let ids: IDBRequest<IDBValidKey[]>, pending: IDBRequest<IDBValidKey[]>;
      const sealed = await transaction(false, tx => {
        const vault = tx.objectStore("vaults").get([row.scope[0], row.scope[2]]);
        vault.onsuccess = () => { if (!unchanged(vault.result, row)) tx.abort(); };
        const records = tx.objectStore("records"), range = queue(row.scope);
        ids = records.getAllKeys(range);
        pending = tx.objectStore("attempts").getAllKeys(range);
        return records.getAll(range);
      });
      current();
      const records = await Promise.all(sealed.map(async (value, i) => {
        const id = ids.result[i];
        if (!Array.isArray(id) || id.length !== row.scope.length + 1 ||
            typeof value !== "string" || value.length > 4096) throw Error("Invalid record");
        const operation = id.at(-1);
        if (typeof operation !== "string" || !/^[0-9a-f]{32}$/.test(operation)) throw Error("Invalid record");
        const bytes = await open(key, [...row.scope, operation], "record", value);
        try {
          return { operation, intent: new TextDecoder().decode(bytes) };
        } finally {
          bytes.fill(0);
        }
      }));
      current();
      const pendingIds = pending!.result.map(key => (key as string[]).at(-1)!);
      return { records, pending: pendingIds.length, pendingIds };
    },
    async pending() {
      const keys = await transaction(false, tx => tx.objectStore("attempts").getAllKeys(queue(row.scope)));
      return keys.map(id => {
        const operation = Array.isArray(id) && id.length === row.scope.length + 1 && id.at(-1);
        if (typeof operation !== "string" || !/^[0-9a-f]{32}$/.test(operation)) throw Error("Invalid operation");
        return operation;
      });
    },
    async merge(edits: (Edit & { data?: string })[], current: () => void, signal?: AbortSignal, next?: Row) {
      if (!edits.length && !next) return;
      const batch: { id: string[]; record: string; attempt?: string }[] = [];
      for (const { operation, intent, data } of edits) {
        const id = [...row.scope, operation], bytes = utf8.encode(intent);
        const record = await seal(key, id, "record", bytes).finally(() => bytes.fill(0));
        if (record.length > 4096) throw Error("Invalid record");
        const attempt = data && await seal(key, id, "attempt", utf8.encode(data));
        batch.push({ id, record, attempt });
      }
      current();
      await transaction(true, tx => {
        const read = tx.objectStore("vaults").get([row.scope[0], row.scope[2]]);
        read.onsuccess = () => {
          try {
            current();
            if (!unchanged(read.result, row)) return tx.abort();
            if (next) tx.objectStore("vaults").put(next, [row.scope[0], row.scope[2]]);
            for (const { id, record, attempt } of batch) {
              if (next) tx.objectStore("records").put(record, id);
              else tx.objectStore("records").add(record, id);
              if (attempt) tx.objectStore("attempts").add(attempt, id);
            }
          } catch { tx.abort(); }
        };
        return read;
      }, signal);
    },
    async retain(operation: string, data: string, current: () => void,
        local?: { intent: string; signal: AbortSignal }) {
      const sealed = await seal(key, [...row.scope, operation], "attempt", utf8.encode(data));
      const bytes = local && utf8.encode(local.intent);
      const record = bytes && await seal(key, [...row.scope, operation], "record", bytes).finally(() => bytes.fill(0));
      if (record && record.length > 4096) throw Error("Invalid record");
      current();
      await access(operation, current, (store, id) => {
        // A receipt removes the attempt only. The local edit survives sync.
        if (record) store.transaction.objectStore("records").add(record, id);
        current();
        store.add(sealed, id);
      }, local?.signal);
      current();
    },
    async load(operation: string, current: () => void) {
      let sealed = await access(operation, current);
      if (typeof sealed !== "string" || sealed.length > 280000) throw Error("Missing or invalid attempt");
      const data = await open(key, [...row.scope, operation], "attempt", sealed);
      return {
        data: new TextDecoder().decode(data),
        async replace(data: string) {
          const next = await seal(key, [...row.scope, operation], "attempt", utf8.encode(data));
          await access(operation, current, (store, id, previous) => {
            if (previous !== sealed) return store.transaction.abort();
            store.put(next, id);
          });
          sealed = next;
        },
        async check() {
          if (await access(operation, current) !== sealed) throw Error("Attempt changed");
        },
        discard: () => access(operation, current, (store, id, previous) => {
          // A delayed reply must never delete a replacement with the same operation ID.
          if (previous !== sealed) return store.transaction.abort();
          store.delete(id);
        }),
      };
    },
  };
}

export async function hasVault(origin: string, accountId: string) {
  return !!await transact(origin, accountId);
}

// Recovery may run while the vault is locked. Record only the public digest as an
// additional requirement for sync. It cannot replace the pin in the encrypted snapshot.
export async function rememberRecovery(origin: string, root: string[], tips: string[]) {
  const row = await transact(origin, root[4]);
  if (!row || !same(row.scope.slice(0, 5), [origin, ...root.slice(3, 7)])) return;
  if (row.recoveryTip && !tips.includes(row.recoveryTip)) throw Error("Missing a verified removal");
  if (tips.length > 1 && row.recoveryTip !== tips.at(-1))
    await transact(origin, root[4], { ...row, recoveryTip: tips.at(-1) }, row);
}

export async function storePending(origin: string, identity: Identity, approvalKey: string,
    passphrase: string, argon: Argon2id, checkCurrent: () => void, calendar?: TransferState["calendar"]) {
  await verifyIdentity(identity);
  await storeDevice(origin, { status: "pending", identity, calendar }, approvalKey, passphrase, argon, checkCurrent);
}

export async function storeApplicant(origin: string, enrollment: Enrollment,
    passphrase: string, argon: Argon2id, checkCurrent: () => void, previous?: Row, tip?: string, ledger?: Ledger,
    importFrom?: string[]) {
  const { identity, approvalKey } = await newApplicant(enrollment);
  await storeDevice(origin, { status: "applicant", identity, tip, ledger, importFrom }, approvalKey, passphrase,
    argon, checkCurrent, previous);
}

async function storeDevice(origin: string, device: Setup,
    approvalKey: string, passphrase: string, argon: Argon2id, checkCurrent: () => void, previous?: Row) {
  const row = await prepareDevice(origin, device, approvalKey, passphrase, argon);
  if (previous?.recoveryTip) row.recoveryTip = previous.recoveryTip;
  if (device.tip) row.observedTip = device.tip;
  checkCurrent();
  await transact(origin, row.scope[2], row, previous);
  checkCurrent();
}

async function prepareDevice(origin: string, device: Setup, approvalKey: string, passphrase: string,
    argon: Argon2id): Promise<Row> {
  if (passphrase.length < 15 || passphrase.length > 1024 || /[\ud800-\udfff]/u.test(passphrase))
    throw Error("Choose a local password of 15 to 1024 characters.");
  const root = device.identity.enrollment.root;
  const scope = [origin, ...root.slice(3, 7), device.status === "applicant" ? device.identity.request[8] : root[7]];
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
  const snapshot = await encryptSnapshot(key, scope, { ...device, approval });
  return { version: 1, scope, salt, wrapped, snapshot };
}

async function unlockSnapshot(origin: string, accountId: string, passphrase: string, argon: Argon2id,
    row: Row | undefined) {
  if (typeof window === "undefined") throw Error("Unlock requires a window");
  if (!row || row.version !== 1 || !Array.isArray(row.scope) || row.scope.length !== 6 ||
      row.scope[0] !== origin || row.scope[2] !== accountId ||
      !row.scope.every(value => typeof value === "string" && value.length <= 2048) ||
      typeof row.salt !== "string" || !/^[0-9a-f]{32}$/.test(row.salt) ||
      typeof row.wrapped !== "string" || !/^[0-9a-f]{120}$/.test(row.wrapped) ||
      typeof row.snapshot !== "string" || row.snapshot.length > 300000) throw Error("Invalid vault");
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
  else if (saved.status === "applicant") await verifyApplicant(saved.identity);
  else throw Error("Invalid vault state");
  const expected = [origin, ...saved.identity.enrollment.root.slice(3, 8)];
  if (saved.status === "applicant") expected[5] = saved.identity.request[8];
  if (scope.some((value, i) => value !== expected[i])) throw Error("Invalid vault binding");
  return { row, saved, key };
}

export type RecoveryStore = ReturnType<typeof recoveryVault>;
type Restored = RecoveredEdit & { key: string; receipt: string };

async function sealRestored(key: CryptoKey, scope: string[], record: Restored) {
  if (!/^[0-9a-f]{32}$/.test(record.operation) || !/^[0-9a-f]{64}$/.test(record.key))
    throw Error("Invalid restored revision");
  const id = [...scope, record.operation], data = utf8.encode(JSON.stringify(record));
  const sealed = await seal(key, id, "restored", data).finally(() => data.fill(0));
  return { id, sealed };
}

// Keep a fixed-size commitment in the sealed checkpoint. Page boundaries may
// change when newer edits appear between the original operations.
async function extendInventory(previous: string, records: { operation: string; receipt: string }[]) {
  for (const { operation, receipt } of records) previous = await hash([previous, operation, receipt]);
  return previous;
}

async function openRestored(key: CryptoKey, scope: string[], operation: unknown, sealed: unknown) {
  if (typeof operation !== "string" || !/^[0-9a-f]{32}$/.test(operation) || typeof sealed !== "string")
    throw Error("Unknown restored revision");
  const data = await open(key, [...scope, operation], "restored", sealed);
  try {
    const record: Restored = JSON.parse(new TextDecoder().decode(data));
    if (record.operation !== operation || typeof record.intent !== "string") throw Error("Invalid restored revision");
    const { intent, generation, limited, receipt } = record;
    return { operation, intent, generation, limited, receipt };
  } finally {
    data.fill(0);
  }
}

async function readArchive(key: CryptoKey, scope: string[], range: IDBKeyRange, limit: number) {
  let ids: IDBRequest<IDBValidKey[]>;
  const sealed = await transaction(false, tx => {
    const store = tx.objectStore("recovery");
    ids = store.getAllKeys(range, limit + 1);
    return store.getAll(range, limit + 1);
  });
  if (sealed.length > limit) throw Error("Unexpected restored revision");
  return Promise.all(sealed.map(async (value, i) => {
    const id = ids.result[i];
    if (!Array.isArray(id) || id.length !== scope.length + 1) throw Error("Invalid recovery scope");
    const operation = id.at(-1);
    if (typeof operation !== "string" || !/^[0-9a-f]{32}$/.test(operation)) throw Error("Invalid recovery operation");
    const record = await openRestored(key, scope, operation, value).catch(() => undefined);
    return { operation, record, sealed: value };
  }));
}

async function archiveInventory(key: CryptoKey, scope: string[], restore: Restore) {
  if (restore.count === undefined) throw Error("Missing archive count");
  const entries = await readArchive(key, scope, queue(scope), restore.count);
  const rows = entries.flatMap(({ record }) =>
    record?.generation && typeof record.limited === "boolean" ? [record] : []);
  const missing = restore.count - rows.length;
  if (!missing && ((rows.at(-1)?.operation ?? "") !== restore.cursor ||
      restore.inventory !== undefined && await extendInventory("", rows) !== restore.inventory))
    throw Error("Archive does not match checkpoint");
  return { entries, rows, missing };
}

// Keep uncommitted identities out of ordinary unlock and first activation.
// The recovery store uses account keys for pending setups, full scopes for
// archived vaults and full scopes plus operation IDs for restored revisions.
export function recoveryVault(origin: string, accountId: string, argon: Argon2id, current: () => void) {
  const id = [origin, accountId];
  const pending = (): Promise<Row | undefined> => transaction(false, tx => tx.objectStore("recovery").get(id));

  // Recheck the unlocked snapshot and the lock inside each write transaction.
  async function update(previous: Row | undefined, staged: boolean,
      apply: (vaults: IDBObjectStore, recovery: IDBObjectStore, active?: Row) => void) {
    current();
    await transaction(true, tx => {
      const vaults = tx.objectStore("vaults"), recovery = tx.objectStore("recovery");
      const active = vaults.get(id), candidate = recovery.get(id);
      candidate.onsuccess = () => {
        if (!staged && candidate.result) return tx.abort();
        const row = staged ? candidate.result : active.result;
        if (previous ? !unchanged(row, previous) : row !== undefined) return tx.abort();
        try {
          current();
          apply(vaults, recovery, active.result);
        } catch {
          tx.abort();
        }
      };
      return candidate;
    });
    current();
  }

  async function conflict() {
    const row = await transact(origin, accountId);
    if (await transaction(false, tx => tx.objectStore("recovery").count(pendingKey(origin, accountId))))
      throw Error("Unlock and verify interrupted device changes first");
    current();
    if (row?.conflict) return { ...row.conflict, generation: row.scope[4] };
  }

  return {
    conflict,
    submit<T>(transition: Transition, send: () => Promise<T>) {
      return serialize(origin, accountId, async () => {
        const known = await conflict();
        if (known && transition[2] === "recover" &&
            !same(coverage(known), transition.slice(13, 16)))
          throw Error("Review all conflicting changes before recovery");
        current();
        return send();
      });
    },
    async checkPins(root: string[], tips: string[], remember: boolean) {
      if (root[4] !== accountId) throw Error("Wrong recovery account");
      // Only a public tip survives a cancelled preview. Check archived generations
      // too, so a newer root cannot conceal a previously observed removal.
      const key = [...id, root[3], root[5]];
      await transaction(remember, tx => {
        const recovery = tx.objectStore("recovery");
        const active = tx.objectStore("vaults").get(id), read = recovery.get(key);
        read.onsuccess = () => {
          try {
            current();
            const row: Row | undefined = active.result;
            const known = [read.result], tip = tips.at(-1);
            const local = row && same(row.scope.slice(0, 4), [origin, ...root.slice(3, 6)]);
            if (local) known.push(row.recoveryTip, row.observedTip);
            if (known.some(pin => pin && !tips.includes(pin))) return tx.abort();
            if (!remember) return;
            if (read.result !== tip) recovery.put(tip, key);
            // Ordinary sync on a locked or returning device must enforce the
            // same removal even if the user later cancels this recovery.
            if (local && row.observedTip !== tip && row.recoveryTip !== tip)
              tx.objectStore("vaults").put({ ...row, recoveryTip: tip }, id);
          } catch {
            tx.abort();
          }
        };
        return read;
      });
      current();
    },
    async stage(passphrase: string, identity: Identity, approvalKey: string, transition: Transition,
        confirmed: () => void, remaining: string[]) {
      current();
      await verifyIdentity(identity);
      const { root } = identity.enrollment;
      if (root[4] !== accountId || transition[11] !== await hash(root)) throw Error("Wrong recovery target");
      const previous = await pending();
      if (previous) {
        // A newly confirmed transition can replace a stale parent. Resume the
        // exact pending enrollment if its outcome is still in question.
        const { saved } = await unlockSnapshot(origin, accountId, passphrase, argon, previous);
        if (saved.status !== "pending" || !saved.restore ||
            (same(saved.restore.transition.slice(7, 10), transition.slice(7, 10)) &&
              same(saved.restore.transition.slice(13, -1), transition.slice(13, -1))) ||
            (saved.restore.transition[11] === transition[7] &&
              !transition[13].split(",").includes(await hash(saved.restore.transition))))
          throw Error("Resume pending recovery");
      }
      const restore = { transition, cursor: "", completed: false, remaining, count: 0 };
      const excludedKeys = transition[2] === "recover" ? (await conflict())?.excludedKeys : undefined;
      const next = await prepareDevice(origin, { status: "pending", identity, restore, excludedKeys },
        approvalKey, passphrase, argon);
      await update(previous, true, (_, recovery) => {
        confirmed();
        if (previous) recovery.add(previous, previous.scope);
        recovery.put(next, id);
      });
    },
    async rejoin(enrollment: Enrollment, passphrase: string, session: ReturnType<typeof createSession>,
        previousPassphrase?: string) {
      const old = await transact(origin, accountId);
      const { root } = enrollment;
      if (!old || await conflict() || !same(old.scope.slice(0, 3), [origin, root[3], root[4]]))
        throw Error("Expected the previous account");
      const change: LocalState = {};
      if (old.scope[4] === root[6]) {
        if (!previousPassphrase) throw Error("Unlock the previous device");
        const { saved } = await unlockSnapshot(origin, accountId, previousPassphrase, argon, old);
        if (saved.status !== "applicant" || !saved.pairing?.active || saved.retiring ||
            !same(saved.identity.enrollment.root, root)) throw Error("Wrong previous enrollment");
        current();
        const state = await verifyChanges(root, await session.revocations(accountId, undefined, await hash(root)),
          saved.tip);
        const ledger = await merge(saved.ledger, state, root);
        if (review(ledger).restricted || !ledger.revoked.includes(old.scope[5]) ||
            ledger.revoked.includes(root[7]) || old.recoveryTip && !state.tips.includes(old.recoveryTip))
          throw Error("Verify revocation before pairing again");
        Object.assign(change, { tip: state.tip, ledger, importFrom: old.scope });
      }
      const { identity, approvalKey } = await newApplicant(enrollment);
      const next = await prepareDevice(origin, { status: "applicant", identity, ...change }, approvalKey, passphrase, argon);
      if (change.tip) next.observedTip = change.tip;
      await update(old, false, (vaults, recovery) => {
        recovery.add(old, old.scope);
        vaults.put(next, id);
      });
    },
    async resume(passphrase: string) {
      current();
      const staged = await pending();
      const { row, saved, key } = await unlockSnapshot(origin, accountId, passphrase, argon,
        staged ?? await transact(origin, accountId));
      current();
      if (!saved.restore || saved.retiring || saved.status === "applicant" || !!staged !== (saved.status === "pending"))
        throw Error("No matching recovery");
      const { scope } = row;
      let latest = row, state = saved, restore = saved.restore;
      // Older checkpoints have neither an inventory nor signed parent checks.
      // On explicit resume, reverify from the beginning. Keep the old sealed
      // rows until the service returns their exact authenticated receipts.
      if (restore.transition[2] === "recover" &&
          (restore.count === undefined || restore.completed && restore.remaining.length))
        restore = { ...restore, cursor: "", completed: false, count: 0, inventory: undefined, replay: true };
      return {
        get active() { return state.status === "active"; },
        get identity() { return state.identity; },
        get transition() { return restore.transition; },
        get cursor() { return restore.cursor; },
        get completed() { return restore.completed; },
        get remaining() { return restore.remaining; },
        async activate(tip: string) {
          if (state.status !== "pending") throw Error("Already activated");
          const { verifier, ...identity } = state.identity;
          const progress = { ...restore, completed: restore.transition[2] === "fresh-start" };
          const active: Snapshot = { status: "active", identity, tip, restore: progress, approval: state.approval,
            excludedKeys: state.excludedKeys };
          const next = { ...row, observedTip: tip, snapshot: await encryptSnapshot(key, scope, active) };
          await update(row, true, (vaults, recovery, old) => {
            const change = restore.transition;
            if (old?.conflict && change[2] === "recover" &&
                (change.length !== 17 || !covers(parseCoverage(change.slice(13, 16)), old.conflict)))
              throw Error("Recovery does not cover all device changes");
            // The old queue stays bound to its old keys. Never move an attempt.
            if (old) recovery.add(old, old.scope);
            vaults.put(next, id);
            recovery.delete(id);
          });
          latest = next;
          state = active;
          restore = progress;
        },
        async repair(read: (after: string) => Promise<{ cursor: string; completed: boolean; records: Restored[] }>) {
          if (state.status !== "active" || !restore.completed || restore.count === undefined ||
              restore.remaining.length || restore.transition[2] !== "recover") throw Error("No completed archive");
          const { entries, missing } = await archiveInventory(key, scope, restore).catch(() => {
            throw Error("Cannot verify the local archive. Keep this browser's data and compare with a known good copy.");
          });
          current();
          if (!missing) return { restored: 0, missing: 0 };

          // Keep the completed checkpoint and every readable receipt. A new
          // write in the live generation cannot stand in for a lost archive row.
          const prior = new Map(entries.map(({ operation, record }) => [operation, record]));
          const copies: { id: string[]; sealed: string }[] = [];
          let cursor = "", last = "", inventory = "", count = 0;
          while (cursor < restore.cursor) {
            const batch = await read(cursor);
            for (const record of batch.records) {
              const { operation, receipt } = record;
              if (operation > restore.cursor) break;
              const old = prior.get(operation);
              if (!prior.has(operation)) {
                if (record.generation === scope[4]) continue;
                // A count-only checkpoint identifies a deleted final row by
                // its cursor. It cannot identify a deleted interior row.
                if (restore.inventory === undefined && operation !== restore.cursor) return { restored: 0, missing };
              }
              if (old && old.receipt !== receipt) return { restored: 0, missing };
              if (!old?.generation || typeof old.limited !== "boolean")
                copies.push(await sealRestored(key, scope, record));
              prior.delete(operation);
              inventory = await extendInventory(inventory, [record]);
              last = operation;
              count++;
            }
            cursor = batch.cursor;
            if (batch.completed) break;
          }
          if (prior.size || last !== restore.cursor || count !== restore.count || copies.length !== missing ||
              restore.inventory !== undefined && inventory !== restore.inventory)
            return { restored: 0, missing };
          await update(latest, false, (_, recovery) => {
            // Another tab can repair the archive without changing the vault.
            const range = queue(scope);
            const ids = recovery.getAllKeys(range, entries.length + 1);
            const values = recovery.getAll(range, entries.length + 1);
            values.onsuccess = () => {
              if (values.result.length !== entries.length || entries.some(({ operation, sealed }, i) =>
                  values.result[i] !== sealed || indexedDB.cmp(ids.result[i], [...scope, operation]) !== 0))
                recovery.transaction.abort();
            };
            for (const copy of copies) recovery.put(copy.sealed, copy.id);
          });
          return { restored: copies.length, missing: 0 };
        },
        async checkpoint(cursor: string, completed: boolean, records: Restored[]) {
          if (state.status !== "active" || restore.completed || restore.count === undefined)
            throw Error("No restore in progress");
          const remaining = restore.remaining.filter(id => !records.some(record => record.receipt === id));
          const count = restore.count + records.length;
          const inventory = restore.count > 0 && restore.inventory === undefined ? undefined :
            await extendInventory(restore.inventory ?? "", records);
          const previous = latest, progress = { ...restore, cursor, completed, remaining, count, inventory,
            replay: completed ? undefined : restore.replay };
          const active = { ...state, restore: progress };
          const next = { ...previous, snapshot: await encryptSnapshot(key, scope, active) };
          // A shortened reply cannot advance past a known row, including at the end.
          const prior = restore.replay ? await readArchive(key, scope, IDBKeyRange.bound(
            [...scope, restore.cursor], [...scope, completed ? "f".repeat(32) : cursor], true), records.length) : [];
          if (prior.some(old => !old.record ||
              !records.some(row => row.operation === old.operation && row.receipt === old.record?.receipt)))
            throw Error("Restored revision missing or changed");
          const copies = await Promise.all(records.map(record => sealRestored(key, scope, record)));
          await update(previous, false, (vaults, recovery) => {
            for (const copy of copies) {
              if (prior.some(old => old.operation === copy.id.at(-1))) recovery.put(copy.sealed, copy.id);
              else recovery.add(copy.sealed, copy.id);
            }
            vaults.put(next, id);
          });
          latest = next;
          state = active;
          restore = progress;
        },
      };
    },
  };
}

export async function unlockVault(origin: string, accountId: string, passphrase: string, argon: Argon2id) {
  const { row, saved, key } = await unlockSnapshot(origin, accountId, passphrase, argon, await transact(origin, accountId));
  if (saved.status === "pending" && saved.restore) throw Error("Finish recovery online");
  // An older vault may already know a removal while still holding the pairing.
  // Keep the approval day for delayed, pre-removal writes before replacing it.
  if (saved.status === "active" && saved.pairing?.approval && saved.pairing.snapshot) {
    const { approval, request, snapshot } = saved.pairing;
    saved.boundaries = { ...saved.boundaries, [await hash(approval)]: snapshot.firstDay };
    if (saved.ledger?.revoked.includes(request[8])) saved.pairing = undefined;
  }
  const { scope } = row;
  const grant: Grant = Object.freeze({ instanceId: scope[1], accountId, history: scope[3],
    generation: scope[4], enrollment: scope[5], access: "full" });
  function unlocked(device: Device & LocalState & { approval: Approval }, initial: Row) {
    let latest = initial;
    return {
      status: "active" as const,
      retiring: !!device.retiring,
      connect(session: ReturnType<typeof createSession>, hpke: Hpke, current: () => void) {
        if (session.origin !== origin) throw Error("Wrong service");
        const { identity, approval } = device;
        const point = device.status === "active" ? identity.enrollment.root[10] : device.identity.request[12];
        async function approvalKey(secret: string) {
          const wrapper = await derive(argon, secret, approval.salt);
          const scalar = await open(wrapper, scope, "approval", approval.sealed);
          try {
            current();
            return await matchKey(hex(scalar), point);
          } finally {
            scalar.fill(0);
          }
        }
        function available() {
          current();
          if (device.retiring) throw Error("Finish removing this device");
        }
        async function guard(tips?: string[]) {
          const row = await transact(origin, accountId);
          current();
          if (!unchanged(row, latest) || (tips && device.tip && device.tip !== tips.at(-1)))
            throw Error("Unlock the updated vault");
        }
        async function persist(change: LocalState, pending?: string[]) {
          const previous = latest;
          const snapshot = await encryptSnapshot(key, scope, { ...device, ...change });
          const next = { ...previous, snapshot };
          if (change.rotating) next.rotating = true;
          else if (change.rotating === false) delete next.rotating;
          if (change.tip) next.observedTip = change.tip;
          const ledger = change.ledger;
          if (ledger) {
            if (review(ledger).restricted) {
              const { tips, revoked, suspended, excludedKeys } = ledger;
              // Recovery can review public exclusions without a device passphrase.
              next.conflict = { tips, revoked, suspended, excludedKeys };
              // A failed snapshot write must not permit a worker (or a new
              // tab after restart) to use the previous unrestricted state.
              if (!await interrupted()) {
                const bytes = utf8.encode(JSON.stringify(ledger));
                const sealed = await seal(key, scope, "membership", bytes);
                current();
                await transaction(true, tx => {
                  const before = tx.objectStore("vaults").get([origin, accountId]);
                  before.onsuccess = () => {
                    if (!unchanged(before.result, previous)) return tx.abort();
                    tx.objectStore("recovery").add(sealed, pendingKey(origin, accountId));
                  };
                  return before;
                });
              }
            } else delete next.conflict;
          }
          current();
          await transact(origin, accountId, next, previous, pending, !!ledger && (!!previous.conflict || !!next.conflict));
          Object.assign(device, change);
          latest = next;
        }
        async function interrupted(): Promise<Ledger | undefined> {
          const value = await transaction(false, tx => tx.objectStore("recovery").get(pendingKey(origin, accountId)));
          if (value === undefined) return;
          return JSON.parse(new TextDecoder().decode(await open(key, scope, "membership", value)));
        }
        async function pin(tip: string | undefined, ledger: Ledger, initialGrant = false) {
          // A resolution predating the first verified phone grant is part of
          // its baseline. Later resolutions still invalidate pending offers.
          const resolved = !initialGrant && ledger.covered.length > (device.ledger?.covered.length ?? 0);
          const removed = device.status === "active" && device.pairing && ledger.revoked.includes(device.pairing.request[8]);
          if (!removed && !resolved && !review(ledger).restricted) return persist({ tip, ledger });
          const pairing = invalidate([...ledger.revoked, ...ledger.suspended]);
          await persist({ tip, ledger, pairing, rotating: resolved || device.rotating });
        }
        const membership = revocations(identity, session, approvalKey, guard, () => device.tip,
          pin, latest.recoveryTip, device.ledger, interrupted);
        function writer() {
          available();
          const first = identity.enrollment.root[7], { ledger } = device;
          const rootRemoved = ledger?.revoked.includes(first) || ledger?.suspended.includes(first);
          return createWriter(identity, attempts(latest, key), device.tip, device.pairing, rootRemoved);
        }
        async function sync(fields?: string[], request?: string[]) {
          if (request?.slice(10, 14).some(point => device.excludedKeys?.includes(point)))
            throw Error("Pair again with fresh device keys");
          const state = await membership.syncState(fields, request);
          const { tips } = state;
          if (!fields && device.status === "applicant") {
            const chain = state.grants.find(([candidate]) => same(candidate, device.identity.request));
            const grant = device.pairing?.fullGrant ?? device.pairing?.approval;
            if (!chain || !grant || !same(chain.at(-1)!, grant))
              throw Error("Verify the current pairing before syncing");
          }
          if (device.rotating) {
            await serialize(origin, accountId, async () => {
              await guard(tips);
              if (!device.rotating || latest.conflict || !device.ledger) throw Error("Review device changes");
              // Only local attempts may originate on a covered sibling.
              // Server receipts must still belong to the live linear history.
              await writer().recheck(hpke, current, device.ledger.seen, tips.at(-1)!);
              await persist({ rotating: false });
            });
          }
          return state;
        }
        const boundary = async (approval: string[]) => device.boundaries?.[await hash(approval)];
        async function savePair(pairing: PairState | undefined) {
          if (device.status !== "active" || !pairing?.approval || !pairing.snapshot) return persist({ pairing });
          const boundaries = { ...device.boundaries, [await hash(pairing.approval)]: pairing.snapshot.firstDay };
          const { zone, calendar } = pairing.snapshot.configuration;
          await persist({ pairing, boundaries, calendar: device.calendar ?? { zone, calendar, version: 1 } });
        }
        // The relay cursor, calendar, outstanding references and applied
        // records must survive or roll back together on interruption.
        async function checkpoint(change: TransferState, edits: Edit[], signal?: AbortSignal) {
          const previous = latest;
          const snapshot = await encryptSnapshot(key, scope, { ...device, ...change });
          const next = { ...previous, snapshot };
          await attempts(previous, key).merge(edits, available, signal, next);
          Object.assign(device, change);
          latest = next;
          available();
        }
        const { invalidate, receiveAll, receipt, authored, ...controller } = pairing(identity, session, hpke, available,
          approvalKey, device.pairing, savePair, sync, guard, boundary, () => transfer.calendar(),
          membership.acceptPairing);
        const transfer = transfers({ session, hpke, identity, device, writer, current: available, guard, sync,
          checkpoint, receipt, authored });
        async function archive(secret: string) {
          const from = device.importFrom;
          if (!from || !same(from.slice(0, 5), scope.slice(0, 5)) || from[5] === scope[5])
            throw Error("No earlier device in this history");
          const previous = await transaction(false, tx => tx.objectStore("recovery").get(from));
          const old = await unlockSnapshot(origin, accountId, secret, argon, previous);
          if (!same(old.row.scope, from) || old.saved.status !== "applicant" || !old.saved.pairing?.active)
            throw Error("Invalid archived enrollment");
          await guard();
          let ids: IDBRequest<IDBValidKey[]>;
          const sealed = await transaction(false, tx => {
            const store = tx.objectStore("attempts");
            ids = store.getAllKeys(queue(from));
            return store.getAll(queue(from));
          });
          const attempts = [];
          for (const [index, value] of sealed.entries()) {
            const id = ids!.result[index];
            if (!Array.isArray(id) || id.length !== from.length + 1 || typeof value !== "string" ||
                value.length > 280000) throw Error("Invalid archived attempt");
            const operation = id.at(-1);
            if (typeof operation !== "string" || !/^[0-9a-f]{32}$/.test(operation)) throw Error("Invalid operation");
            const bytes = await open(old.key, [...from, operation], "attempt", value);
            attempts.push({ operation, data: new TextDecoder().decode(bytes) });
            bytes.fill(0);
          }
          await guard();
          return { identity: old.saved.identity, pairing: old.saved.pairing, attempts };
        }
        const changes = { ...membership, sync };
        const authorized = () => {
          available();
          return device.status === "active" ? grant :
            Object.freeze({ ...controller.grant(), provisional: transfer.status().provisional });
        };
        let preview: string[] | undefined;
        return {
          accountId, controller, changes, available, transfer,
          // An offer is local to this enrollment. It must never enter the
          // sync queue as an answer, a skip or a change to the preference.
          rememberPrompt(day: string) {
            return serialize(origin, accountId, async () => {
              const { access, firstDay } = authorized();
              if (access === "limited" && (!firstDay || day < firstDay))
                throw Error("Outside the verified history grant");
              await guard();
              const days = device.promptedDays ?? [];
              if (days.includes(day)) return false;
              // Keep adjacent dates in case a time zone change crosses midnight.
              await persist({ promptedDays: [...days.slice(-2), day] });
              available();
              return true;
            });
          },
          exportArchive(document: RecoveryDocument, configuration: Configuration, target?: string, prior?: string) {
            return dispatch(origin, accountId, async () => {
              const { enrollment: actor, access, provisional } = authorized();
              if (access !== "full") throw Error("Unlock a full-history device first");
              if (provisional) throw Error("Finish receiving history before exporting from this peer");
              const { root } = identity.enrollment, { restore } = device;
              const previous = latest, store = recoveryVault(origin, accountId, argon, available);
              const calendar = transfer.calendar();
              if (calendar) Object.assign(configuration, { zone: calendar.zone, calendar: calendar.calendar });
              const boundaries = { ...device.boundaries };
              if (device.pairing?.active && device.pairing.approval)
                boundaries[await hash(device.pairing.approval)] = device.pairing.active.firstDay;
              const receipts = [];
              if (restore?.transition[2] === "recover") {
                if (!restore.completed || restore.remaining.length) throw Error("Finish recovery first");
                const inventory = await archiveInventory(key, scope, restore);
                if (inventory.missing) throw Error("Repair the local archive first");
                for (const { operation, receipt } of inventory.rows) receipts.push({ operation, receipt });
              }
              const queue = attempts(previous, key);
              const { records, pendingIds } = await queue.records(available);
              const pending: Revision[] = [];
              for (const operation of pendingIds) {
                const { data } = await queue.load(operation, available);
                try {
                  const { revision } = JSON.parse(data);
                  if (revision.record[9] !== operation) throw Error();
                  pending.push(revision);
                } catch {
                  throw Error("Cannot verify a pending draft");
                }
              }
              const excludedKeys = [...(device.excludedKeys ?? []), ...(device.ledger?.excludedKeys ?? [])];
              return exportArchive(session, hpke, { root, actor, boundaries, configuration, receipts, excludedKeys,
                records, pending, current: available, async guard(tips) {
                  await guard();
                  if (previous !== latest || device.retiring || device.rotating || latest.conflict ||
                      review(device.ledger).restricted || device.ledger?.tips.some(tip => !tips.includes(tip)) ||
                      device.tip && !tips.includes(device.tip) ||
                      await transaction(false, tx => tx.objectStore("recovery").count([origin, accountId])) ||
                      await store.conflict() || !same(pendingIds, await queue.pending()))
                    throw Error("Verify device changes before exporting");
                  await store.checkPins(root, tips, false);
                } }, document, target, prior);
            });
          },
          async retirement() {
            authorized();
            const needsRecovery = await changes.retirement();
            // Read the displayed operations and their encrypted bytes in one transaction.
            const pending: string[] = [];
            preview = await transaction(false, tx => {
              const store = tx.objectStore("attempts"), keys = store.getAllKeys(queue(scope));
              keys.onsuccess = () => {
                for (const id of keys.result) {
                  if (!Array.isArray(id) || typeof id.at(-1) !== "string") return tx.abort();
                  pending.push(id.at(-1) as string);
                }
              };
              return store.getAll(queue(scope));
            });
            available();
            return { pending, needsRecovery, warning: needsRecovery
              ? "Removing this device can leave you without access to history. Verify your saved content key."
              : "Removing this device deletes its local keys and any unsent edits." };
          },
          async retire(secret: string, document: RecoveryDocument | undefined, discard: boolean) {
            const intent = device.retiring, consent = preview;
            if (!intent) {
              authorized();
              if (!consent || (consent.length && discard !== true)) throw Error("Review and confirm unsent edits");
            }
            await changes.retire(secret, document, intent, row => persist({ retiring: row }, intent ? undefined : consent));
            await erase(latest);
          },
          async resetPassword(secret: string, password: string) {
            const actor = authorized().enrollment;
            const { root } = identity.enrollment;
            const fields = ["mood-observer", "1", "device-reset", ...root.slice(3, 7), await hash(root), actor];
            current();
            const challenge = await session.resetChallenge(accountId, actor);
            current();
            const key = await approvalKey(secret);
            current();
            // Bind the password to this one action without adding a password verifier to the fields.
            const message = encode([...fields, challenge, hex(utf8.encode(password))]);
            const proof = await sign(key, message).finally(() => message.fill(0));
            current();
            return dispatch(origin, accountId, async () => {
              await guard();
              return session.submitDeviceReset(fields, challenge, password, proof);
            });
          },
          async approveAccess(action: AccessChange, target: string, secret: string) {
            return changeAccess(session, accountId, action, target, current, {
              actor: authorized().enrollment, root: identity.enrollment.root, unlock: () => approvalKey(secret),
            });
          },
          async renew(secret: string, scan?: string) {
            if (latest.conflict || await interrupted()) throw Error("Resolve device changes first");
            await controller.canReplace(scan);
            await approvalKey(secret);
            await storeApplicant(origin, identity.enrollment, secret, argon, current, latest, device.tip,
              device.ledger, device.importFrom);
          },
          grant: authorized,
          async restoredRevision(operation: string) {
            available();
            if (device.status !== "active" || device.restore?.transition[2] !== "recover" || typeof operation !== "string" ||
                !/^[0-9a-f]{32}$/.test(operation))
              throw Error("Unknown restored revision");
            const id = [...scope, operation];
            const sealed = await transaction(false, tx => tx.objectStore("recovery").get(id));
            const { intent } = await openRestored(key, scope, operation, sealed);
            await guard();
            return intent;
          },
          async restoredEdits() {
            available();
            const { restore } = device;
            if (device.status !== "active" || restore?.transition[2] !== "recover") return;
            // A missing page or row might contain an undo. Never publish a partial prefix.
            if (!restore.completed || restore.remaining.length || restore.count === undefined)
              return { records: [], provisional: true };
            const inventory = await archiveInventory(key, scope, restore).catch(() => undefined);
            await guard();
            if (!inventory || inventory.missing) return { records: [], provisional: true };
            const records = inventory.rows.filter(row => row.generation !== scope[4])
              .map(({ operation, intent, generation, limited }) => ({ operation, intent, generation, limited }));
            return { records, provisional: false };
          },
          writer,
          ...foreground({ session, hpke, identity, transfer, pair: { receiveAll, receipt, refresh: controller.refresh },
            pairingState: () => device.pairing, writer, sync, guard, current, boundary, archive }),
        };
      },
    };
  }
  if (saved.status !== "pending") return unlocked(saved, row);

  const { verifier, ...identity } = saved.identity;
  return {
    status: "pending" as const, accountId, verifier, commitment: identity.commitment, instanceId: scope[1],
    async activate(session: ReturnType<typeof createSession>) {
      if (session.origin !== origin) throw Error("Wrong service");
      await session.activate(accountId, identity.enrollment, identity.commitment);
      const active: Snapshot = { status: "active", identity, approval: saved.approval, calendar: saved.calendar };
      const snapshot = await encryptSnapshot(key, scope, active);
      const updated = { ...row, snapshot };
      await transact(origin, accountId, updated, row);
      return unlocked(active, updated);
    },
  };
}
