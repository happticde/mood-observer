import { compareCheckpoint, openArchive } from "./archive.js";
import type { ArchiveCheckpoint, ArchiveKey } from "./archive.js";
import { same } from "./exchange.js";
import { digest } from "./identity.js";
import type { Hpke } from "./revision.js";

const live = "mood-observer";
const identifier = (file: string) => digest(new TextEncoder().encode(file));

// Only a successful restore may create storage. Never create or upgrade a
// live database, even if it disappears between discovery and the read.
function transaction(action: "save" | "read" | "check", run: (tx: IDBTransaction) => void, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const checking = action === "check", writing = action === "save";
    const request = indexedDB.open(checking ? live : "mood-observer-archives");
    const fail = () => reject(Error(checking ? "Check local device changes before restoring this archive."
      : "Archive storage interrupted or unavailable. Keep the original file and retry."));
    let blocked = false;
    request.onblocked = () => { blocked = true; fail(); };
    request.onerror = fail;
    request.onupgradeneeded = () => {
      if (blocked || !writing || signal?.aborted) return request.transaction!.abort();
      request.result.createObjectStore("files");
    };
    request.onsuccess = () => {
      const db = request.result;
      try {
        if (blocked || signal?.aborted) return fail();
        const tx = db.transaction(checking ? ["vaults", "recovery"] : "files", writing ? "readwrite" : "readonly",
          { durability: "strict" });
        function abort() {
          try { tx.abort(); } catch { /* The browser may already have started committing. */ }
        }
        signal?.addEventListener("abort", abort);
        const done = () => signal?.removeEventListener("abort", abort);
        tx.oncomplete = () => { done(); resolve(); };
        tx.onabort = () => { done(); fail(); };
        try { run(tx); } catch { abort(); }
      } catch {
        fail();
      } finally {
        db.close();
      }
    };
  });
}

// A service can move to a new origin. Compare all public evidence for this
// instance and account, without unlocking any vault or reading queued edits.
async function checkLocal({ scope, tips }: ArchiveCheckpoint) {
  if (!(await indexedDB.databases()).some(db => db.name === live)) return;
  const [instance, account, history] = scope;
  await transaction("check", tx => {
    const recovery = tx.objectStore("recovery");
    for (const store of [tx.objectStore("vaults"), recovery]) {
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        for (const key of keys.result) {
          if (!Array.isArray(key) || key[1] !== account) continue;
          if (store === recovery && key.length === 4 && key[2] === instance && key[3] === history) {
            const pin = recovery.get(key);
            pin.onsuccess = () => { if (!tips.includes(pin.result)) tx.abort(); };
          }
          if (store === recovery && key.length === 3 && key[2] === "membership") {
            // Only a vault for a different instance can disambiguate this marker.
            const vault = tx.objectStore("vaults").get(key.slice(0, 2));
            vault.onsuccess = () => {
              const known = vault.result?.scope?.[1];
              if (!known || known === instance) tx.abort();
            };
          }
          if (key.length !== 2) continue;
          const read = store.get(key);
          read.onsuccess = () => {
            const row = read.result;
            if (!Array.isArray(row?.scope) || row.scope[0] !== key[0] || row.scope[2] !== account) return tx.abort();
            if (row.scope[1] !== instance) return;
            // A recovery row at [origin, account] is a staged transition.
            if (store === recovery || !same(row.scope.slice(1, 5), scope) || row.conflict || row.rotating ||
                [row.observedTip, row.recoveryTip].some(tip => tip !== undefined && !tips.includes(tip)))
              return tx.abort();
          };
        }
      };
    }
  });
}

export function archiveStore(hpke: Hpke, checkpoint?: ArchiveCheckpoint) {
  // Tickets are per file. Keep verified references across reads in this
  // page, never the material used to unlock them or the observations.
  const known = new Map<string, ArchiveCheckpoint>();
  async function inspect(id: string, file: string, key: ArchiveKey) {
    const view = await openArchive(hpke, file, key, checkpoint);
    const current = view.checkpoint;
    // On a cold start, a document can also verify earlier saved full
    // backups. Ignore files we cannot authenticate with this document.
    if ("contentKey" in key && (await indexedDB.databases()).some(db => db.name === "mood-observer-archives")) {
      let candidates: string[] = [];
      await transaction("read", tx => {
        const request = tx.objectStore("files").getAll();
        request.onsuccess = () => { candidates = request.result; };
      });
      for (const candidate of candidates) {
        if (typeof candidate !== "string" || candidate === file) continue;
        const other = await identifier(candidate);
        if (known.has(other)) continue;
        const prior = await openArchive(hpke, candidate, key).catch(() => undefined);
        if (prior) known.set(other, prior.checkpoint);
      }
    }
    const missing = new Set(view.missing);
    for (const prior of known.values()) {
      if (!same(prior.scope.slice(0, 3), current.scope.slice(0, 3))) continue;
      for (const operation of compareCheckpoint(current, prior)) missing.add(operation);
    }
    await checkLocal(current);
    known.set(id, structuredClone(current));
    if (!missing.size) return view;
    return { ...view, active: [], missing: [...missing],
      notice: view.notice + " A trusted copy contains additional records. Check it before viewing breaks." };
  }
  return {
    async restore(file: string, key: ArchiveKey, signal?: AbortSignal) {
      const id = await identifier(file);
      const view = await inspect(id, file, structuredClone(key));
      await transaction("save", tx => {
        const files = tx.objectStore("files"), read = files.get(id);
        read.onsuccess = () => {
          if (read.result === undefined) files.add(file, id);
          else if (read.result !== file) tx.abort();
        };
      }, signal);
      await checkLocal(view.checkpoint);
      return { id, ...view };
    },
    async reopen(id: string, key: ArchiveKey) {
      let file: unknown;
      await transaction("read", tx => {
        const read = tx.objectStore("files").get(id);
        read.onsuccess = () => { file = read.result; };
      });
      if (typeof file !== "string" || id !== await identifier(file)) throw Error("Archive missing or changed.");
      const view = await inspect(id, file, structuredClone(key));
      return { id, ...view };
    },
  };
}
