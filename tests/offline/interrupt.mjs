// Simulate a lock, quota failure or rollback. Even a successful request is not a commit.
export async function interrupt(reason, selector = "#record", value) {
  const store = IDBObjectStore.prototype, add = store.add;
  try {
    return await new Promise(resolve => {
      let staged;
      store.add = function (...args) {
        if (reason === "quota" && this.name === "attempts" && this.transaction === staged)
          throw new DOMException("Test quota", "QuotaExceededError");
        const request = add.apply(this, args);
        if (this.name === "records") {
          staged = this.transaction;
          staged.addEventListener("abort", () => resolve(true));
          staged.addEventListener("complete", () => resolve(false));
          if (reason === "abort") request.addEventListener("success", () => staged.abort());
          if (reason === "lock") document.querySelector("#lock").click();
        }
        return request;
      };
      const input = document.querySelector(selector);
      if (value === undefined) input.click();
      else {
        input.value = value;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
  } finally {
    store.add = add;
  }
}
