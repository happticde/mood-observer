import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const json = JSON.stringify;

export async function until(test, message) {
  for (let i = 0; i < 150; ++i) {
    if (await test()) return;
    await delay(100);
  }
  throw Error(message);
}

// Exercise the disclosure without moving focus or scrolling away from the daily question.
export async function toggleConnection(evaluate, open) {
  await until(() => evaluate(`document.getElementById("preparation")?.hasAttribute("data-ready") &&
    document.getElementById("connection-toggle")?.checkVisibility()`), "Missing connection control or offline readiness");
  assert.ok(await evaluate(`(() => {
    const details = document.getElementById("connection");
    const fields = ["instance", "service", "preparation", "status", "retry"];
    const matches = visible => details.open === visible &&
      fields.every(id => document.getElementById(id).checkVisibility() === visible);
    if (!matches(${!open})) return false;
    document.getElementById("connection-toggle").click();
    return matches(${open});
  })()`), "Connection diagnostics must be hidden until opened and hidden again on close");
}

export function controls(evaluate, page) {
  const element = id => 'document.getElementById(' + json(id) + ')';
  const visible = id => evaluate(element(id) + '?.checkVisibility()');
  const wait = id => until(() => visible(id), "Missing visible #" + id);
  const expect = (id, value) => until(() => evaluate(element(id) + '?.checkVisibility() && ' +
    element(id) + '.innerText.startsWith(' + json(value) + ')'), "Unexpected #" + id);
  async function fill(id, value) {
    await wait(id);
    await evaluate(element(id) + '.focus(); ' + element(id) + '.select()');
    if (value) await page("Input.insertText", { text: value });
    else for (const type of ["keyDown", "keyUp"])
      await page("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    assert.ok(await evaluate(element(id) + ".value.length === " + value.length), "Incomplete test input #" + id);
  }
  async function enter(id) {
    await wait(id);
    await until(() => evaluate('!' + element(id) + '.disabled'), "Still disabled #" + id);
    await evaluate(element(id) + ".focus()");
    assert.ok(await evaluate("document.activeElement === " + element(id)), "Focus missing on #" + id);
    for (const type of ["keyDown", "keyUp"])
      await page("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  }
  async function accessible(role, name) {
    const { nodes } = await page("Accessibility.getFullAXTree");
    assert.ok(nodes.some(node => !node.ignored && node.role.value === role &&
      (!name || node.name?.value.includes(name))), "Missing accessible " + role);
  }
  async function connection(status, retry = false) {
    await toggleConnection(evaluate, true);
    if (retry) await enter("retry");
    await expect("status", status);
    await toggleConnection(evaluate, false);
  }
  async function blocked(step) {
    assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth"), "Setup overflows");
    await expect("access", "History locked");
    assert.ok(await evaluate(`!document.querySelector(
      ".journal, #save, #count, #entries, #sync-options, #add-indicator, #check-in, #signal, #lock")`),
      "Private state or daily controls present before activation");
    if (step) {
      assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[aria-current="step"]'),
        node => node.innerText.trim())`), ["First device · " + step + " of 4"]);
      assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll(
        "#begin, #download, #verify, #finish, #resume, #unlock, #first-device, #join-phone"), el => el.id)`),
        [["begin"], ["download"], ["verify"], ["finish"]][step - 1], "Expected one setup step");
      await wait("cancel-setup");
    }
  }
  async function firstDevice() {
    await until(async () => await visible("setup") || await visible("first-device"), "Missing setup entry");
    if (await visible("setup")) await enter("setup");
    await wait("first-device");
    await wait("join-phone");
    await blocked();
    assert.ok(await evaluate('!document.querySelector("article input, #unlock")'), "Choose a path before entering credentials");
    await enter("first-device");
    await wait("begin");
    await blocked(1);
    await accessible("button", "Check invitation");
  }
  async function today() {
    await wait("entry-count");
    assert.ok(await evaluate(`document.querySelector("h1").innerText.trim() === "Today" &&
      document.querySelector(".journal")?.checkVisibility() && document.querySelector("#save")?.checkVisibility() &&
      !document.querySelector(".setup, #invitation, #first-device, #account-part, #passphrase, #unlock, #join-phone") &&
      !document.querySelector("#service").checkVisibility()`), "Expected Today without setup or diagnostics");
  }
  async function credentials(user, action) {
    if (action === "finish" && await visible("register-instead")) await enter("register-instead");
    if (action === "finish" && await visible("invitation")) await fill("invitation", user.code);
    await fill("username", user.username);
    await fill("password", user.password);
    await fill("passphrase", user.passphrase);
    await enter(action);
  }
  return { visible, wait, expect, fill, enter, accessible, connection, blocked, firstDevice, today, credentials };
}

// Run in the disposable browser. Never open a missing database just to inspect it.
export async function storage(navigated = false, appearanceOnly = false) {
  const names = await indexedDB.databases();
  // SvelteKit saves scroll positions when a scan replaces a document.
  // No application values, snapshots, credentials or URLs may be stored.
  const unexpected = Object.entries(sessionStorage).some(([key, value]) => {
    if (!navigated || !["sveltekit:snapshot", "sveltekit:navigation-snapshot", "sveltekit:history-info"].includes(key))
      return true;
    const data = JSON.parse(value);
    if (typeof data !== "object" || !data || Array.isArray(data)) return true;
    for (const [id, entry] of Object.entries(data)) {
      if (!/^\d{1,16}$/.test(id) || !entry || typeof entry !== "object" || Array.isArray(entry)) return true;
      for (const [field, item] of Object.entries(entry)) {
        if (key !== "sveltekit:history-info") return true;
        if (field === "resetIndex" && Number.isSafeInteger(item)) continue;
        if (field !== "scroll" || !item || typeof item !== "object" || Array.isArray(item)) return true;
        if (Object.entries(item).some(([axis, n]) => !["x", "y"].includes(axis) || !Number.isFinite(n))) return true;
      }
    }
    return false;
  });
  const appearance = "mood-observer-appearance";
  if (localStorage.length || unexpected || document.cookie ||
      names.some(entry => entry.name !== "mood-observer" && entry.name !== appearance))
    throw Error("Unexpected storage");
  function existing(name) {
    const open = indexedDB.open(name);
    return new Promise((resolve, reject) => {
      open.onupgradeneeded = () => open.transaction.abort();
      open.onsuccess = () => resolve(open.result);
      open.onerror = reject;
    });
  }
  let choice = null;
  if (names.some(entry => entry.name === appearance)) {
    const db = await existing(appearance);
    const tx = db.transaction(db.objectStoreNames);
    db.close();
    const store = tx.objectStore("settings");
    const keys = store.getAllKeys(), values = store.getAll();
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
    if (db.version !== 1 || tx.objectStoreNames.length !== 1 || store.indexNames.length ||
        keys.result.length > 1 || (keys.result.length && (keys.result[0] !== "appearance" ||
          !["light", "dark"].includes(values.result[0])))) throw Error("Unexpected appearance data");
    choice = values.result[0] ?? null;
  }
  if (appearanceOnly) return choice;
  const result = { vaults: [], records: [], attempts: [] };
  if (!names.some(entry => entry.name === "mood-observer")) return result;
  const db = await existing("mood-observer");
  const tx = db.transaction(db.objectStoreNames);
  db.close();
  const requests = Array.from(tx.objectStoreNames, name => {
    const store = tx.objectStore(name);
    return { name, keys: store.getAllKeys(), rows: store.getAll() };
  });
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
  for (const { name, keys, rows } of requests)
    result[name] = rows.result.map((value, i) => ({ key: keys.result[i], value }));
  return result;
}
