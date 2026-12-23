import { createEnrollment } from "./enrollment.js";
import type { Configuration } from "./delivery.js";
import type { Hpke } from "./revision.js";
import { createSession } from "./session.js";
import type { Argon2id } from "./vault.js";

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

async function storage(request = false) {
  let persistent = false, space = "";
  try {
    persistent = await (request ? navigator.storage.persist() : navigator.storage.persisted());
    const { quota, usage } = await navigator.storage.estimate();
    if (quota && usage !== undefined)
      space = " About " + Math.floor((quota - usage) / 1048576) + " MiB available.";
  } catch { /* Storage estimates and persistence can be independently unavailable. */ }
  element("persistence").textContent = (persistent ? "Persistent storage granted." :
    "Storage is temporary. The browser may evict unsynced edits when space runs low.") + space;
  element("persist").hidden = persistent;
}

function prepareShell() {
  const shell = element("shell"), worker = navigator.serviceWorker;
  if (!worker) {
    shell.textContent = "Offline startup is unavailable in this browser.";
    return;
  }
  const expected = new URL("/shell.js", location.href).href;
  function status(failed = false) {
    if (worker.controller?.scriptURL === expected) shell.textContent = "Ready to reopen offline.";
    else if (failed || worker.controller) shell.textContent = "Offline setup failed. Reconnect and reload.";
  }
  status();
  worker.addEventListener("controllerchange", () => status());
  void worker.register(expected, { updateViaCache: "none" }).then(registration => {
    const installing = registration.installing;
    const check = () => status(installing?.state === "redundant" || !(
      registration.installing || registration.active || registration.waiting));
    installing?.addEventListener("statechange", check);
    check();
  }).catch(() => status(true));
}

export function start(api: string, argon: Argon2id, hpke: Hpke, calendar: Pick<Configuration, "zone" | "calendar">) {
  const form = element<HTMLFormElement>("unlock"), capture = element("capture");
  const entries = element("entries"), pending = element("pending");
  const message = element("message"), record = element<HTMLButtonElement>("record");
  const submit = form.querySelector("button")!;
  let generation = 0, timer: number, expires = 0;
  let account: string | undefined;
  function show(text: string, failed = false) {
    message.setAttribute("role", failed ? "alert" : "status");
    message.textContent = text;
  }
  function clear() {
    generation++;
    window.clearTimeout(timer);
    account = undefined;
    entries.replaceChildren();
    pending.textContent = "";
    capture.hidden = true;
    form.reset();
    form.hidden = submit.disabled = record.disabled = false;
    show("Locked");
  }
  const setup = createEnrollment(createSession(api), argon, hpke, clear);
  const timeout = 5 * 60 * 1000;
  function checkIdle() {
    if (account && Date.now() >= expires) setup.lock();
  }
  function activity() {
    checkIdle();
    if (!account) return;
    window.clearTimeout(timer);
    expires = Date.now() + timeout;
    timer = window.setTimeout(setup.lock, timeout);
  }
  element("lock").onclick = setup.lock;
  window.addEventListener("pagehide", setup.lockPage);
  document.addEventListener("visibilitychange", checkIdle);
  for (const event of ["pointerdown", "keydown"]) window.addEventListener(event, activity);
  element("persist").onclick = () => storage(true);
  void storage();

  async function render(id: string, start: number) {
    const { active, pending: count } = await setup.localBreaks(id);
    if (start !== generation) return;
    pending.textContent = String(count);
    element("empty").hidden = active.length !== 0;
    entries.replaceChildren(...active.map(({ at, day, zone, operation }) => {
      const row = document.createElement("li"), button = document.createElement("button");
      row.dataset.operation = operation;
      const time = new Date(at).toLocaleTimeString(undefined, { timeZone: zone });
      row.textContent = day + " · " + time;
      button.textContent = "Undo";
      button.setAttribute("aria-label", "Undo break on " + day + " at " + time);
      button.onclick = () => { if (start === generation) void save(operation); };
      row.append(button);
      return row;
    }));
  }

  form.onsubmit = async event => {
    event.preventDefault();
    const id = element<HTMLInputElement>("account").value.trim();
    // Starting any unlock also clears the form and invalidates prior callbacks.
    const unlocking = setup.unlock(id, element<HTMLInputElement>("passphrase").value);
    const start = generation;
    submit.disabled = true;
    show("Unlocking…");
    try {
      await unlocking;
      await render(id, start);
      if (start !== generation) return;
      account = id;
      expires = Date.now() + timeout;
      form.hidden = true;
      capture.hidden = false;
      show("Unlocked on this device");
      record.focus();
      activity();
    } catch {
      if (start !== generation) return;
      setup.lock();
      show("Unlock failed. Check your account and passphrase. If site data was removed, enroll again online.", true);
    }
  };

  async function save(target?: string) {
    checkIdle();
    if (!account || record.disabled) return;
    const start = generation, id = account;
    record.disabled = true;
    show("Saving…");
    let committed = false;
    try {
      if (target) await setup.undoBreak(id, target);
      else await setup.recordBreak(id, calendar);
      committed = true;
      await render(id, start);
      if (start === generation) show(target ? "Undone locally · Pending sync" : "Saved locally · Pending sync");
    } catch (error) {
      if (start !== generation) return;
      if (committed) {
        setup.lock();
        show("Saved locally. Unlock again to reload the list.", true);
      } else if (error instanceof DOMException && error.name === "QuotaExceededError") {
        show("Storage full. Free space without clearing this site and try again.", true);
      } else show("Save failed. Check local storage and try again.", true);
    } finally {
      if (start === generation) record.disabled = false;
    }
  }
  record.onclick = () => save();
  clear();
  prepareShell();
}
