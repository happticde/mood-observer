export function transaction<T>(write: boolean, start: (tx: IDBTransaction) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("mood-observer", 3);
    request.onupgradeneeded = event => {
      if (event.oldVersion === 0) request.result.createObjectStore("vaults");
      if (event.oldVersion < 2) request.result.createObjectStore("attempts");
      request.result.createObjectStore("recovery");
    };
    request.onerror = () => reject(Error("Vault unavailable"));
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction(["vaults", "attempts", "recovery"], write ? "readwrite" : "readonly",
          { durability: "strict" });
        const result = start(tx);
        tx.oncomplete = () => resolve(result.result);
        tx.onabort = () => reject(Error("Vault changed or unavailable"));
      } catch {
        return reject(Error("Vault unavailable"));
      } finally {
        db.close();
      }
    };
  });
}
