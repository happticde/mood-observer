import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { inBrowser } from "../interop/chrome.mjs";

const json = JSON.stringify;

// Inspect the whole cache, including URLs. Never print unexpected response bodies.
export async function cached(version) {
  const cache = await caches.open(version);
  return Promise.all((await cache.keys()).map(async request => {
    const body = await (await cache.match(request)).arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", body);
    return [request.url, Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("")];
  }));
}

export async function snapshot() {
  const request = indexedDB.open("mood-observer");
  const db = await new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
  const tx = db.transaction(db.objectStoreNames);
  const stores = Array.from(db.objectStoreNames, name => {
    const store = tx.objectStore(name);
    return [name, store.getAllKeys(), store.getAll()];
  });
  db.close();
  await new Promise(resolve => { tx.oncomplete = resolve; });
  return Object.fromEntries(stores.map(([name, keys, values]) =>
    [name, keys.result.map((key, i) => [key, values.result[i]])]));
}

// Simulate a lock, quota failure or rollback. Even a successful request is not a commit.
export async function interrupt(reason, selector = "#record") {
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
      document.querySelector(selector).click();
    });
  } finally {
    store.add = add;
  }
}

// Start an offline capture and a zone change on the same unlocked device.
// The tap keeps the day that was displayed when the user made it.
async function changeCalendar(api, { accountId, passphrase }) {
  const [{ createEnrollment }, { createSession }, hpke] = await Promise.all(
    ["/enrollment.js", "/session.js", "/hpke.js"].map(path => import(location.origin + path)));
  const argon = input => hashwasm.argon2id({ ...input, outputType: "binary" });
  const setup = createEnrollment(createSession(api), argon, hpke);
  const Clock = Date;
  try {
    await setup.unlock(accountId, passphrase);
    window.Date = class extends Clock {
      constructor(...args) { super(...(args.length ? args : ["2026-03-31T22:30:00Z"])); }
    };
    const saved = setup.recordBreak(accountId, { zone: "Europe/Berlin", calendar: "zone-1" });
    window.Date = Clock;
    await Promise.all([saved, setup.changeZone(accountId, "America/New_York")]);
    return await saved;
  } finally {
    window.Date = Clock;
    setup.close();
  }
}

export function controls(evaluate, target = "window") {
  const element = id => `${target}.document.querySelector("#${id}")`;
  const click = id => evaluate(`${element(id)}.click()`);
  const entries = () => evaluate(`Array.from(${element("entries")}.children, li => li.dataset.operation)`);
  async function wait(condition, message) {
    for (let i = 0; i < 100; ++i) {
      if (await evaluate(condition)) return;
      await delay(50);
    }
    assert.fail(message);
  }
  const status = text => wait(`${element("message")}.textContent.startsWith(${json(text)})`, text);
  return {
    click, entries, status, wait,
    async unlock({ accountId, passphrase }, expected = "Unlocked") {
      await evaluate(`${element("account")}.value = ${json(accountId)};
        ${element("passphrase")}.value = ${json(passphrase)}; ${element("unlock button")}.click()`);
      await status(expected);
      assert.equal(await evaluate(`${element("capture")}.hidden`), expected !== "Unlocked");
    },
    async locked() {
      assert.ok(await evaluate(`${element("capture")}.hidden && !${element("entries")}.children.length &&
        !${element("pending")}.textContent && !${element("account")}.value && !${element("passphrase")}.value`));
    },
    async check(active, pending) {
      await wait(`${element("entries")}.children.length === ${active} &&
        ${element("pending")}.textContent === "${pending}"`, "Unexpected local records or pending count");
    },
  };
}

export async function checkOffline({ profile, origin, api, accounts, assets, version, disconnect, observe }) {
  const [a, b] = accounts;
  const browser = (offline, run) => inBrowser(profile, origin, offline, run, { observe });
  const expected = [...assets].map(([path, body]) =>
    [origin + path, createHash("sha256").update(body).digest("hex")]).sort();
  async function inspect(evaluate, countA, countB = 0) {
    const rows = await evaluate(`(${snapshot})()`);
    assert.ok(rows.vaults.length === 2 && !rows.recovery.length &&
      accounts.every(user => !json(rows).includes(user.passphrase)));
    assert.equal(rows.records.length, countA + countB);
    assert.equal(rows.attempts.length, rows.records.length);
    for (const [i, [key, sealed]] of rows.records.entries()) {
      const [id, attempt] = rows.attempts[i];
      assert.ok(key[0] === api && json(key) === json(id) && /^[a-f0-9]{32}$/.test(key.at(-1)));
      assert.ok(/^[a-f0-9]+$/.test(sealed) && /^[a-f0-9]+$/.test(attempt) && sealed !== attempt);
    }
    const forAccount = user => rows.records.filter(([key]) => key[2] === user.accountId);
    assert.equal(forAccount(a).length, countA);
    assert.equal(forAccount(b).length, countB);
    assert.ok(await evaluate("!document.cookie && !localStorage.length && !sessionStorage.length"));
    assert.ok(json((await evaluate(`(${cached})(${json(version)})`)).sort()) === json(expected));
    return rows;
  }

  // Mix two builds after the publisher has pinned the manifest. Retry with the correct file.
  const css = assets.get("/capture.css");
  assets.set("/capture.css", "/* stale build */");
  try {
    await inBrowser(profile, origin, false, async evaluate => {
      await controls(evaluate).wait('document.querySelector("#shell").textContent.startsWith("Offline setup failed")',
        "Missing warning after an incomplete install");
      assert.ok(await evaluate("!navigator.serviceWorker.controller && caches.keys().then(keys => !keys.length)"));
    }, { observe, requireWorker: false });
  } finally {
    assets.set("/capture.css", css);
  }

  let first, second, before, after;
  await browser(false, async (evaluate, offline) => {
    const ui = controls(evaluate);
    assert.ok(json(await evaluate("caches.keys()")) === json([version]));
    await disconnect(evaluate);
    await offline(true);
    await ui.locked();
    await evaluate(`navigator.storage.persist = async () => { window.refused = true; return false; }; void 0`);
    await ui.click("persist");
    await ui.wait('window.refused && /evict/i.test(document.querySelector("#persistence").textContent)',
      "Missing persistence refusal warning");
    await ui.unlock(a);
    await ui.click("record");
    await ui.check(1, 1);
    [first] = await ui.entries();
    await ui.click("record");
    await ui.check(2, 2);
    await ui.status("Saved locally");
    second = (await ui.entries()).find(id => id !== first);
    before = await inspect(evaluate, 2);
    assert.ok([first, second].every(id => before.records.some(([key]) => key.at(-1) === id)));
  });

  await browser(true, async (evaluate, _, page) => {
    const ui = controls(evaluate);
    assert.equal(await evaluate("navigator.onLine"), false);
    await ui.locked();
    assert.ok(json(await inspect(evaluate, 2)) === json(before));
    assert.ok(await evaluate('document.getElementById("passphrase").labels[0].innerText.trim() === "Local password"'));
    await ui.unlock({ ...a, passphrase: b.passphrase }, "Unlock failed. Check your account and local password.");
    await ui.unlock(a);
    await ui.check(2, 2);
    await evaluate(`document.querySelector('#entries li[data-operation="${first}"] button').click()`);
    await ui.status("Undone locally");
    await ui.check(1, 3);
    assert.ok(json(await ui.entries()) === json([second]));
    after = await inspect(evaluate, 3);
    for (const [reason, status] of [["abort", "Save failed"], ["quota", "Storage full"], ["lock", "Locked"]]) {
      assert.ok(await evaluate(`(${interrupt})(${json(reason)})`), "Partial save committed");
      await ui.status(status);
      assert.ok(json(await inspect(evaluate, 3)) === json(after));
    }
    await ui.locked();
    await ui.unlock(a);
    await page("Runtime.evaluate", { expression: "window.peer = window.open('/'); void 0", userGesture: true });
    await ui.wait("!!peer?.fixture", "Second offline tab failed to start");
    const peer = controls(evaluate, "peer");
    await peer.locked();
    // Let B invalidate A after encryption starts but before A can access the database.
    await evaluate(`const encrypt = crypto.subtle.encrypt;
      crypto.subtle.encrypt = async function (...args) {
        this.encrypt = encrypt;
        await new Promise(resolve => { window.resume = resolve; });
        return encrypt.apply(this, args);
      }; void 0`);
    await ui.click("record");
    await ui.wait("!!window.resume", "Expected a paused local write");
    await peer.unlock(b);
    await peer.check(0, 0);
    await ui.status("Locked");
    await evaluate(`resume(); import(location.origin + "/conflicts.js").then(({ serialize }) =>
      serialize(${json(api)}, ${json(a.accountId)}, async () => {}))`);
    await ui.locked();
    assert.ok(json(await inspect(evaluate, 3)) === json(after));
    await peer.click("record");
    await peer.check(1, 1);
    const [foreign] = await peer.entries();
    await ui.unlock(a);
    await peer.status("Locked");
    await peer.locked();
    await evaluate("peer.close()");
    await ui.wait("peer.closed", "Peer tab did not close");
    const both = await inspect(evaluate, 3, 1);
    assert.ok(both.records.some(([key]) => key[2] === b.accountId && key.at(-1) === foreign));
    for (const store of ["records", "attempts"])
      assert.ok(json(both[store].filter(([key]) => key[2] === a.accountId)) === json(after[store]));
    await ui.status("Unlocked");
    assert.ok(json(await ui.entries()) === json([second]));
    // A throttled idle timer must not extend the unlock when the user returns.
    await evaluate(`const now = Date.now;
      Date.now = () => now() + 6 * 60 * 1000;
      window.dispatchEvent(new PointerEvent("pointerdown"));
      Date.now = now; void 0`);
    await ui.status("Locked");
    await ui.locked();
    // A broad cache lookup would serve an unrelated response for this unlisted URL.
    await evaluate('caches.open("unrelated").then(cache => cache.put("/?old", new Response("stale")))');
  });

  await browser(true, async (evaluate, _, page) => {
    const ui = controls(evaluate);
    await ui.locked();
    for (const url of ["/?old", "/prepare/", api + "/session"])
      assert.equal(await evaluate(`fetch(${json(url)}).then(r => r.ok, () => false)`), false);
    assert.equal(await evaluate(`fetch("/config.js", { headers: { Authorization: "synthetic" } })
      .then(r => r.ok, () => false)`), false);
    // Substitute B's ciphertext under A's operation without changing the queue.
    const both = await inspect(evaluate, 3, 1);
    const [id, original] = both.records.find(([key]) => key[2] === a.accountId && key.at(-1) === second);
    const [, foreign] = both.records.find(([key]) => key[2] === b.accountId);
    const replace = value => evaluate(`import(location.origin + "/storage.js").then(({ transaction }) =>
      transaction(true, tx => tx.objectStore("records").put(${json(value)}, ${json(id)})))`);
    await replace(foreign);
    try {
      await ui.unlock(a, "Unlock failed");
      await ui.locked();
    } finally {
      await replace(original);
    }
    await ui.unlock(a);
    await ui.check(1, 3);
    assert.ok(json(await ui.entries()) === json([second]));
    await ui.click("lock");
    await ui.locked();
    assert.ok(json(await inspect(evaluate, 3, 1)) === json(both));
    const captured = await evaluate(`(${changeCalendar})(...${json([api, a])})`);
    await ui.unlock(a);
    await ui.check(2, 4);
    const selector = `#entries li[data-operation="${captured}"]`;
    assert.ok(await evaluate(`document.querySelector('${selector}').textContent.startsWith("2026-04-01") &&
      document.querySelector('${selector} button:last-child').textContent === "Move to 2026-03-31"`));
    await evaluate(`document.querySelector('${selector} button:last-child').click()`);
    await ui.check(2, 5);
    await ui.click("lock");
    await ui.unlock(a);
    assert.ok(!(await ui.entries()).includes(captured) &&
      await evaluate('document.querySelector("#entries").textContent.includes("2026-03-31")'));
    await ui.click("lock");
    await inspect(evaluate, 5, 1);
    console.log("Concurrent zone change, explicit day correction and offline reopen passed.");
    await page("Storage.clearDataForOrigin", { origin, storageTypes: "indexeddb" });
    await ui.unlock(a, "Unlock failed");
    console.log("Offline restarts, targeted undo, failed saves, tab isolation, static cache and eviction passed.");
  });
}
