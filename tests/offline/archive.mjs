import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { undoBreak } from "../../client/offline.ts";
import { archiveFixture } from "../devices/archive-fixture.mjs";
import { inBrowser } from "../interop/chrome.mjs";
import { cached, controls, snapshot } from "./check.mjs";
import { createPublisher } from "./publisher.mjs";

const json = JSON.stringify;
const { server, version } = createPublisher(process.argv[2], "https://127.0.0.1:1");
let diagnostics = "";
const observe = data => { diagnostics += data; };
server.on("request", req => observe(json([req.url, req.headers])));
async function stop() {
  if (!server.listening) return;
  server.close();
  server.closeAllConnections();
  await once(server, "close");
}

// Inspect the whole isolated database, including keys. No material may
// survive the restart except the original ciphertext and its opaque ID.
async function files() {
  const name = "mood-observer-archives";
  if (!(await indexedDB.databases()).some(db => db.name === name)) return [];
  const request = indexedDB.open(name);
  const db = await new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
  if (db.objectStoreNames.length !== 1 || !db.objectStoreNames.contains("files"))
    throw Error("Unexpected archive storage");
  const tx = db.transaction("files");
  const store = tx.objectStore("files"), keys = store.getAllKeys(), values = store.getAll();
  db.close();
  await new Promise(resolve => { tx.oncomplete = resolve; });
  return keys.result.map((key, i) => [key, values.result[i]]);
}

// Simulate public metadata left by an interrupted membership change, even
// at another origin. Keep B's encrypted draft and vault intact throughout.
async function localEvidence({ id, checkpoint: { scope } }, file, material) {
  const { transaction } = await import(location.origin + "/storage.js");
  const [instance, account, history] = scope, origin = "https://127.0.0.1:2";
  const key = [origin, account], row = { scope: [origin, ...scope, material.target] };
  const tip = "0".repeat(64), pending = ["recovery", [...key, "membership"], "pending"];
  const otherInstance = { scope: row.scope.with(1, crypto.randomUUID()) };
  for (const [allowed, ...changes] of [
    [false, ["recovery", [...key, instance, history], tip]],
    [false, ["recovery", key, row]],
    [false, ["vaults", key, { ...row, observedTip: tip }]],
    [false, ["vaults", key, { ...row, rotating: true }]],
    [false, ["vaults", key, { ...row, conflict: true }]],
    [false, ["vaults", key, row], pending],
    [false, pending],
    [true, ["vaults", key, otherInstance], pending],
  ]) {
    const change = add => transaction(true, tx => changes.map(([name, address, value]) => {
      const store = tx.objectStore(name);
      return add ? store.add(value, address) : store.delete(address);
    }).at(-1));
    await change(true);
    try {
      const accepted = job => job.then(view => view.id === id, () => false);
      if (await accepted(reader.reopen(id, material)) !== allowed ||
          await accepted(reader.restore(file, material)) !== allowed) return false;
    } finally {
      await change(false);
    }
  }
  return (await reader.reopen(id, material)).id === id;
}

async function substitute(id, file, other, material) {
  const request = indexedDB.open("mood-observer-archives");
  const db = await new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
  const replace = value => new Promise((resolve, reject) => {
    const tx = db.transaction("files", "readwrite");
    tx.objectStore("files").put(value, id);
    tx.oncomplete = resolve;
    tx.onabort = reject;
  });
  try {
    await replace(other);
    // Even valid material for the substituted file cannot change the saved ID.
    return await reader.reopen(id, material).then(() => false, () => true);
  } finally {
    await replace(file);
    db.close();
  }
}

// Interrupt after a successful write request, before the transaction commits.
async function interrupted(file, material) {
  const controller = new AbortController();
  const prototype = IDBObjectStore.prototype, { add, put } = prototype;
  for (const original of [add, put]) {
    prototype[original.name] = function (...args) {
      const request = original.apply(this, args);
      if (this.name === "files") request.addEventListener("success", () => controller.abort());
      return request;
    };
  }
  try {
    await reader.restore(file, material, controller.signal);
    return false;
  } catch {
    return controller.signal.aborted;
  } finally {
    Object.assign(prototype, { add, put });
  }
}

// Exercise the actual file controls on a cold offline page. The browser
// receives a ticket or a recovery document, never a separate inventory.
function chooseArchive(file, id, material) {
  const choose = (selector, text) => {
    const data = new DataTransfer();
    data.items.add(new File([text], "test.json", { type: "application/json" }));
    document.querySelector(selector).files = data.files;
  };
  document.querySelector("#archives").open = true;
  if (id) document.querySelector("#saved-id").value = id;
  else choose("#archive-file", file);
  choose("#archive-key", JSON.stringify(material));
  document.querySelector("#open-archive").requestSubmit();
}

const directory = mkdtempSync(join(tmpdir(), "mood-archives-"));
try {
  await once(server.listen(0, "127.0.0.1"), "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const visit = (profile, offline, run) => inBrowser(join(directory, profile), origin, offline, run, { observe });
  const other = { passphrase: randomUUID() };
  let draft, before, cache;

  // The full reader has no account. The restricted reader has only B's
  // simulated local enrollment and a real unsent edit with a colliding ID.
  await inBrowser(join(directory, "restricted"), origin + "/prepare", false, async evaluate => {
    other.accountId = await evaluate(`fixture(${json(other.passphrase)}, true)`);
  }, { observe, requireWorker: false });
  await visit("restricted", false, async evaluate => {
    const ui = controls(evaluate);
    await ui.unlock(other);
    await ui.click("record");
    await ui.check(1, 1);
    [draft] = await ui.entries();
    await ui.click("lock");
    before = await evaluate(`(${snapshot})()`);
    assert.ok(before.attempts.length === 1 && before.attempts[0][0].at(-1) === draft);
  });
  await visit("full", false, async evaluate => {
    cache = await evaluate(`(${cached})(${json(version)})`);
  });
  await stop();

  const source = await archiveFixture(draft), foreign = await archiveFixture();
  const { morning, yesterday, firstDay, configuration } = source;
  assert.ok(morning === draft);
  const undo = await source.add(undoBreak({ records: source.records, pending: 0 }, morning), morning);
  for (const scope of ["full", "restricted"]) {
    const limited = scope === "restricted";
    const material = fixture => limited ? fixture.restricted.ticket : fixture.document;
    const { file } = source[scope];
    const expected = [[morning, firstDay]];
    if (!limited) expected.push([yesterday, "2031-06-06"]);
    let id;
    async function inspect(evaluate) {
      await controls(evaluate).locked();
      assert.ok(await evaluate(`document.querySelector("#archive-view")?.hidden &&
        !document.querySelector("#archive-entries").children.length &&
        !document.querySelector("#archive-id").textContent &&
        !document.querySelector("#archive-notice").textContent &&
        !document.querySelector("#archive-scope").textContent &&
        !Array.from(document.querySelectorAll("#open-archive input")).some(input => input.value)`),
        "Expected an empty, locked archive viewer");
      assert.ok(await evaluate("!navigator.onLine && !document.cookie && !localStorage.length && !sessionStorage.length"));
      assert.ok(await evaluate(`caches.keys().then(keys => keys.length === 1 && keys[0] === ${json(version)})`));
      assert.ok(json((await evaluate(`(${cached})(${json(version)})`)).sort()) === json(cache.sort()));
      const databases = await evaluate("indexedDB.databases().then(list => list.map(db => db.name).sort())");
      assert.ok(databases.every(name => name === "mood-observer-archives" || limited && name === "mood-observer"));
      if (limited) assert.ok(json(await evaluate(`(${snapshot})()`)) === json(before));
      assert.ok(json(await evaluate(`(${files})()`)) === json(id ? [[id, file]] : []));
    }
    for (const action of ["restore", "reopen"]) await visit(scope, true, async evaluate => {
      await inspect(evaluate);
      await evaluate(`(async () => {
        const { archiveStore } = await import(location.origin + "/archive.js");
        window.reader = archiveStore(await import(location.origin + "/hpke.js"));
        window.requests = 0;
        window.fetch = async () => { requests++; throw Error("Unexpected service call"); };
      })()`);
      const call = fixture => `reader.${action}(${json(id ?? file)}, ${json(material(fixture))})`;
      assert.ok(await evaluate(`${call(foreign)}.then(() => false, () => true)`));
      await inspect(evaluate);
      if (action === "restore") {
        assert.ok(await evaluate(`(${interrupted})(${json(file)}, ${json(material(source))})`));
        await inspect(evaluate);
      }
      const ui = controls(evaluate);
      const choose = fixture => evaluate(`(${chooseArchive})(...${json([id ? null : file, id, material(fixture)])})`);
      await choose(foreign);
      await ui.status("Archive unavailable");
      await inspect(evaluate);
      if (action === "restore") {
        await evaluate(`const readFile = File.prototype.text;
          File.prototype.text = async function () {
            File.prototype.text = readFile;
            await new Promise(resolve => { window.resumeRead = resolve; });
            return readFile.call(this);
          }; void 0`);
        await choose(source);
        await ui.wait("!!window.resumeRead", "Expected an interrupted file read");
        await evaluate('window.dispatchEvent(new Event("pagehide")); resumeRead()');
        await ui.status("Locked");
        await inspect(evaluate);
      }
      await choose(source);
      await ui.status("Archive open");
      assert.ok(await evaluate(`!document.querySelector("#archive-view").hidden &&
        document.querySelector("#capture").hidden && document.querySelector("#unlock").hidden &&
        !document.querySelector("#archive-view button") &&
        document.querySelector("#archive-notice").textContent.includes("Provisional")`),
        "Expected a provisional, read-only archive view");
      const rows = await evaluate(`Array.from(document.querySelectorAll("#archive-entries li"),
        li => [li.dataset.operation, li.textContent.slice(0, 10)])`);
      assert.ok(json(rows) === json(expected));
      const scopeText = await evaluate('document.querySelector("#archive-scope").textContent');
      assert.ok(scopeText.includes(limited ? firstDay : "Full"));
      id = await evaluate('document.querySelector("#archive-id").textContent');
      if (action === "restore") await ui.click("lock");
      else await evaluate(`const now = Date.now;
        Date.now = () => now() + 6 * 60 * 1000;
        window.dispatchEvent(new PointerEvent("pointerdown"));
        Date.now = now; void 0`);
      await ui.status("Locked");
      await inspect(evaluate);
      const view = await evaluate(`reader.reopen(${json(id)}, ${json(material(source))})`);
      assert.ok(view.id === createHash("sha256").update(file).digest("hex") && view.provisional);
      id = view.id;
      assert.ok(json(view.active.map(e => [e.operation, e.day])) === json(expected));
      assert.ok(json(view.configuration) === json(configuration));
      if (limited) assert.ok(view.firstDay === firstDay && !json(view).includes(yesterday));
      if (action === "reopen") {
        assert.ok(await evaluate(`(${substitute})(...${json([id, file, foreign[scope].file, material(foreign)])})`));
        if (limited) {
          const args = [{ id, checkpoint: view.checkpoint }, file, material(source)];
          assert.ok(await evaluate(`(${localEvidence})(...${json(args)})`));
        }
      }
      assert.equal(await evaluate("requests"), 0);
      await inspect(evaluate);
      if (limited && action === "reopen") {
        await ui.unlock(other);
        await ui.check(1, 1);
        assert.ok(await evaluate('document.querySelector("#archives").hidden && document.querySelector("#archive-view").hidden'));
        assert.ok((await ui.entries())[0] === draft);
        await ui.click("lock");
      }
      if (action === "reopen") {
        const newer = await source.write(limited ? source.target : undefined);
        const current = await evaluate(`reader.restore(...${json([newer.file, newer.ticket ?? source.document])})`);
        assert.ok(!current.active.some(item => item.operation === morning));
        if (!limited) await evaluate(`(async () => {
          window.reader = (await import(location.origin + "/archive.js")).archiveStore(await import("/hpke.js"));
        })()`);
        const older = await evaluate(`reader.reopen(${json(id)}, ${json(material(source))})`);
        assert.ok(!older.active.length && older.missing.includes(undo), "A known undo must suppress the stale view");
      }
    });
  }
  for (const fixture of [source, foreign]) {
    const { document, restricted, root } = fixture;
    for (const marker of [other.passphrase, fixture.morning, fixture.yesterday, fixture.third, firstDay,
      root[3], root[4], document.contentKey, document.accountCode, restricted.ticket.secret, restricted.ticket.target])
      assert.ok(!diagnostics.includes(marker) && !source.full.file.includes(marker) &&
        !source.restricted.file.includes(marker));
  }
  console.log("Both archives reopened offline after interruption and retry. The other account kept its pending edit.");
} finally {
  await stop();
  rmSync(directory, { recursive: true, force: true });
}
