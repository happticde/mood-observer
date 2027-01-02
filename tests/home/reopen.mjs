import assert from "node:assert/strict";
import { interrupt } from "../offline/interrupt.mjs";
import { visualStates } from "./appearance.mjs";

const json = JSON.stringify;

// Use only the temporary profile. Never include a row, account or credential in an error.
async function replaceRecord(key, value) {
  const request = indexedDB.open("mood-observer");
  const db = await new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = reject;
  });
  const tx = db.transaction("records", "readwrite");
  db.close();
  tx.objectStore("records").put(value, key);
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
}

async function unchanged(ui, expected) {
  const actual = await ui.rows(2, expected.records.length);
  assert.ok(json(actual) === json(expected), "Unexpected change to a vault, record or pending edit");
}

async function locked(ui) {
  await ui.blocked();
  await ui.accessible("textbox", "Local password");
  assert.ok(await ui.evaluate(`!document.querySelector("#invitation, #account-part, #first-device, #join-phone, #continue") &&
    !document.getElementById("passphrase").value && !document.getElementById("save-result").innerText`),
    "Locked browser still shows private state or recording controls");
}

async function unlock(ui, user, passphrase = user.passphrase) {
  const id = json(user.root[4]);
  assert.ok(await ui.evaluate(`(() => {
    const select = document.getElementById("account");
    select.value = ${id};
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return select.value === ${id};
  })()`), "Missing local account");
  await ui.fill("passphrase", passphrase);
  await ui.enter("unlock");
}

async function rejected(ui, user, passphrase, expected) {
  await unlock(ui, user, passphrase);
  await ui.expect("setup-error", "Unlock failed. Check the account and local password.");
  await ui.accessible("alert");
  await locked(ui);
  await unchanged(ui, expected);
}

async function list(ui, saved, count) {
  await ui.expect("access", "Full history");
  await ui.today();
  await ui.expect("count", count + " pending");
  // The account day can change while Chrome is closed.
  await ui.enter("all-days");
  assert.ok(await ui.evaluate(`(() => {
    const option = document.querySelector("#sync-options");
    const entries = [...document.querySelectorAll("#entries li")];
    return option?.innerText.includes("${count}") && entries.length === ${count} &&
      entries.every(row => row.querySelector(".state svg")?.checkVisibility() &&
        row.querySelector(".state").innerText.includes("Pending sync") &&
        row.querySelector(".undo")?.checkVisibility());
  })()`), "Offline unlock must show the pending total, a clock, status and undo for each break");
  assert.ok(await ui.evaluate(`(() => {
    const entries = [...document.querySelectorAll("#entries li")];
    return entries.length === ${count} && entries.every(e => e.innerText.includes("Pending")) &&
      entries.filter(e => e.querySelector("time")?.dateTime === ${json(saved.at)} &&
        e.innerText.includes(${json(saved.day)})).length === 1 &&
      document.documentElement.scrollWidth <= innerWidth;
  })()`), "Expected the original pending break exactly once in the visible list");
  await ui.enter("all-days");
}

export async function checkReopening({ visit, stop, restore, user, other, before, attempts, saved, control }) {
  await stop();
  let after;
  await visit(true, async ui => {
    await locked(ui);
    await visualStates(ui, "unlock");
    await ui.accessible("button", "Unlock locally");
    await ui.accessible("combobox", "Local account");
    await unchanged(ui, before);
    await rejected(ui, user, user.passphrase + "x", before);
    await rejected(ui, user, other.passphrase, before);

    // Keep the correct key and vault, but supply the other account's protected record.
    const changed = structuredClone(before);
    const original = before.records.find(row => row.key[2] === user.root[4]);
    const foreign = before.records.find(row => row.key[2] === other.root[4]);
    changed.records.find(row => row.key[2] === user.root[4]).value = foreign.value;
    const replace = value => ui.evaluate(`(${replaceRecord})(${json(original.key)}, ${json(value)})`);
    await replace(foreign.value);
    try { await rejected(ui, user, user.passphrase, changed); }
    finally { await replace(original.value); }
    await unchanged(ui, before);

    // Simulate a suspended tab resuming after the deadline during the local read.
    await ui.evaluate(`const originalNow = Date.now, get = IDBObjectStore.prototype.getAll;
      IDBObjectStore.prototype.getAll = function (...args) {
        if (this.name === "records") {
          IDBObjectStore.prototype.getAll = get;
          Date.now = () => originalNow() + 301000;
        }
        return get.apply(this, args);
      }; void 0`);
    await unlock(ui, user);
    await ui.until(() => ui.evaluate('Date.now !== originalNow && !!document.querySelector("#setup:enabled, #lock")'),
      "Unlock did not finish after suspension");
    await ui.evaluate("Date.now = originalNow; void 0");
    await locked(ui);
    await unchanged(ui, before);

    await ui.evaluate("navigator.storage.persisted = async () => false; navigator.storage.persist = async () => false; void 0");
    await unlock(ui, user);
    await list(ui, saved, 1);
    await unchanged(ui, before);
    await ui.enter("persist");
    await ui.expect("persistence", "Persistent storage declined");
    assert.ok(await ui.evaluate('document.getElementById("persistence").innerText.includes("Clearing site data can erase pending edits")'));
    await unchanged(ui, before);

    for (const [reason, warning] of [["abort", "Save failed"], ["quota", "Storage full"], ["lock", ""]]) {
      assert.ok(await ui.evaluate(`(${interrupt})(${json(reason)}, "#save")`), "Partial save committed");
      if (warning) {
        await ui.expect("setup-error", warning);
        await ui.accessible("alert");
        assert.ok(!await ui.evaluate('document.getElementById("save-result").innerText'));
        await list(ui, saved, 1);
      } else await locked(ui);
      await unchanged(ui, before);
    }
    await unlock(ui, user);
    await ui.enter("persist");
    await ui.expect("persistence", "Persistent storage declined");
    await ui.enter("save");
    await ui.expect("save-result", "Short break saved locally.");
    await ui.expect("persistence", "Persistent storage declined");
    await list(ui, saved, 2);
    after = await ui.rows(2, 3);
    for (const name of ["records", "attempts"])
      assert.ok(before[name].every(row => after[name].some(item => json(item) === json(row))),
        "Retry replaced an earlier edit");

    // A suspended page must check the deadline before accepting another save.
    await ui.evaluate(`const now = Date.now; Date.now = () => now() + 301000;
      document.getElementById("save").click(); Date.now = now; void 0`);
    await locked(ui);
    await unchanged(ui, after);
  });

  // Internet is available again, but the publisher and home service are still stopped.
  await visit(false, async ui => {
    await ui.connection("Service unavailable");
    await locked(ui);
    await unchanged(ui, after);
    await unlock(ui, user);
    await list(ui, saved, 2);
    await ui.enter("lock");
    await locked(ui);
    await unchanged(ui, after);
    await unlock(ui, other);
    await list(ui, control, 1);
    await ui.enter("lock");
    await locked(ui);
    await unchanged(ui, after);
    await restore();
    await ui.enter("setup");
    await ui.enter("continue");
    await ui.credentials({ ...user, password: user.password + "x" }, "resume");
    await ui.expect("setup-error", "Setup not confirmed");
    assert.equal(attempts("/login").at(-1)?.status, 401);
    await ui.blocked();
    await unchanged(ui, after);
  });
  await visit(false, async ui => {
    await locked(ui);
    await unlock(ui, user);
    await list(ui, saved, 2);
    await unchanged(ui, after);

    // The edit committed, but refreshing the list failed. Reopen instead of saving twice.
    await ui.evaluate(`const get = IDBObjectStore.prototype.getAll;
      IDBObjectStore.prototype.getAll = function (...args) {
        if (this.name === "records") {
          IDBObjectStore.prototype.getAll = get;
          throw Error("Interrupted list read");
        }
        return get.apply(this, args);
      }; void 0`);
    await ui.enter("save");
    await ui.expect("setup-error", "Saved locally, but the list could not be refreshed");
    await locked(ui);
    const committed = await ui.rows(2, 4);
    await unlock(ui, user);
    await list(ui, saved, 3);
    await unchanged(ui, committed);
  });
  console.log("Integrated offline unlock passed. Expiry, rejected login, two cold starts, storage failures and isolated retries.");
}
