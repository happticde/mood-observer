// Before unlock we need only this browser's explicit override. Never open
// an account database or create a preference on a fresh page load.
export type Appearance = "system" | "dark" | "light";
const name = "mood-observer-appearance";

async function preference(next?: Appearance) {
  if (!next && !(await indexedDB.databases()).some(db => db.name === name)) return;
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("settings");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    // A read of the new value in the same tab cannot establish durability
    // when Android stops Chrome. Wait for the transaction to commit.
    const tx = next ? db.transaction("settings", "readwrite", { durability: "strict" })
      : db.transaction("settings");
    const store = tx.objectStore("settings");
    const request = !next ? store.get("appearance")
      : next === "system" ? store.delete("appearance") : store.put(next, "appearance");
    return await new Promise<unknown>((resolve, reject) => {
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export function applyAppearance(mode: Appearance) {
  const root = document.documentElement;
  if (mode === "system") delete root.dataset.appearance;
  else root.dataset.appearance = mode;
}

export async function readAppearance(): Promise<Appearance> {
  const mode = await preference().catch(() => undefined);
  return mode === "light" || mode === "dark" ? mode : "system";
}

// Keep rapid clicks in order even when the previous transaction aborted.
let writes = Promise.resolve();
export function saveAppearance(mode: Appearance) {
  const saved = writes.then(() => preference(mode));
  writes = saved.then(() => {}, () => {});
  return saved;
}
