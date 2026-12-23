export function transaction<T>(write: boolean, start: (tx: IDBTransaction) => IDBRequest<T>,
    signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("mood-observer", 4);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(Error("Close older tabs and retry"));
    };
    request.onupgradeneeded = event => {
      if (blocked) return request.transaction!.abort();
      if (event.oldVersion === 0) request.result.createObjectStore("vaults");
      if (event.oldVersion < 2) request.result.createObjectStore("attempts");
      if (event.oldVersion < 3) request.result.createObjectStore("recovery");
      request.result.createObjectStore("records");
    };
    request.onerror = () => reject(Error("Vault unavailable"));
    request.onsuccess = () => {
      const db = request.result;
      let tx: IDBTransaction | undefined;
      function abort() {
        // A lock after the browser has started committing cannot roll back that save.
        try { tx?.abort(); } catch { /* Already committing or finished. */ }
      }
      try {
        if (blocked) return;
        signal?.throwIfAborted();
        tx = db.transaction(["vaults", "attempts", "recovery", "records"], write ? "readwrite" : "readonly",
          { durability: "strict" });
        signal?.addEventListener("abort", abort);
        const done = () => signal?.removeEventListener("abort", abort);
        tx.onabort = () => {
          done();
          reject(tx?.error?.name === "QuotaExceededError" ? tx.error : Error("Vault changed or unavailable"));
        };
        const result = start(tx);
        tx.oncomplete = () => {
          done();
          resolve(result.result);
        };
      } catch (error) {
        abort();
        reject(error instanceof DOMException && error.name === "QuotaExceededError" ? error : Error("Vault unavailable"));
      } finally {
        db.close();
      }
    };
  });
}
