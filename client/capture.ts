import { archiveStore } from "./archive.js";
import type { ArchiveKey } from "./archive.js";
import { ArchiveError } from "./archive-history.js";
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
  const archives = element<HTMLDetailsElement>("archives"), viewer = element("archive-view");
  const open = element<HTMLFormElement>("open-archive"), key = element<HTMLInputElement>("archive-key");
  const copy = element<HTMLInputElement>("archive-file"), saved = element<HTMLInputElement>("saved-id");
  const store = archiveStore(hpke);
  let generation = 0, timer: number, expires = 0;
  let account: string | undefined;
  let reading: AbortController | undefined;
  function show(text: string, failed = false) {
    message.setAttribute("role", failed ? "alert" : "status");
    message.textContent = text;
  }
  function clear() {
    generation++;
    window.clearTimeout(timer);
    reading?.abort();
    reading = undefined;
    viewer.hidden = true;
    element("archive-empty").hidden = true;
    for (const id of ["archive-scope", "archive-id", "archive-notice", "archive-entries"])
      element(id).replaceChildren();
    archives.open = archives.hidden = false;
    open.reset();
    account = undefined;
    entries.replaceChildren();
    pending.textContent = "";
    element("delivery").textContent = "";
    capture.hidden = true;
    form.reset();
    form.hidden = submit.disabled = record.disabled = false;
    show("Locked");
  }
  const setup = createEnrollment(createSession(api), argon, hpke, clear);
  const timeout = 5 * 60 * 1000;
  const unlocked = () => account || reading || key.files?.length;
  function checkIdle() {
    if (unlocked() && Date.now() >= expires) setup.lock();
  }
  function activity() {
    checkIdle();
    if (!unlocked()) return;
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

  key.onchange = () => {
    expires = Date.now() + timeout;
    activity();
  };
  archives.ontoggle = () => { if (!archives.open) open.reset(); };
  open.onsubmit = async event => {
    event.preventDefault();
    const file = copy.files?.[0], id = saved.value.trim(), material = key.files?.[0];
    if (!material || !!file === !!id) {
      show("Choose an archive file or enter a saved ID. Select the matching document or ticket.", true);
      return;
    }
    // Drop both file controls before reading. Locking cancels any pending
    // save and prevents an earlier callback from revealing the result.
    setup.lock();
    archives.hidden = form.hidden = true;
    reading = new AbortController();
    const { signal } = reading;
    expires = Date.now() + timeout;
    activity();
    show("Checking archive…");
    try {
      const [text, data] = await Promise.all([material.text(), file?.text()]);
      checkIdle();
      if (signal.aborted) return;
      const unlock: ArchiveKey = JSON.parse(text);
      const result = data === undefined ? await store.reopen(id, unlock) : await store.restore(data, unlock, signal);
      checkIdle();
      if (signal.aborted) return;
      element("archive-scope").textContent = result.firstDay ?
        "Restricted archive from " + result.firstDay : "Full archive";
      element("archive-notice").textContent = "Provisional list. " + result.notice;
      element("archive-id").textContent = result.id;
      element("archive-empty").hidden = result.active.length > 0;
      element("archive-entries").replaceChildren(...result.active.map(({ operation, day, at, zone }) =>
        breakRow(operation, day, at, zone).row));
      viewer.hidden = false;
      show("Archive open · Read-only");
      viewer.querySelector("h1")!.focus();
    } catch (error) {
      if (signal.aborted) return;
      setup.lock();
      archives.open = true;
      show("Archive unavailable. " + (error instanceof ArchiveError ? error.message :
        "Check the file or ID, trusted document or ticket, device access and local storage."), true);
    }
  };

  function breakRow(operation: string, day: string, at?: string, zone?: string) {
    const row = document.createElement("li");
    row.dataset.operation = operation;
    const time = at && new Date(at).toLocaleTimeString(undefined, { timeZone: zone });
    row.textContent = time ? day + " · " + time : day;
    return { row, time };
  }

  async function render(id: string, start: number) {
    const { active, pending: count, provisional, conflicts } = await setup.localBreaks(id);
    if (start !== generation) return;
    pending.textContent = String(count);
    element("delivery").textContent = [
      provisional ? "Provisional list. Some history may still be missing." : "",
      conflicts.length ? "An entry changed elsewhere. A pending edit needs review." : "",
    ].filter(Boolean).join(" ");
    element("empty").hidden = active.length !== 0;
    entries.replaceChildren(...active.map(({ at, day, zone, operation, correction, restricted, recovered }) => {
      const { row, time } = breakRow(operation, day, at, zone);
      if (recovered) {
        row.append(" · Recovered (read-only)");
        return row;
      }
      const button = document.createElement("button");
      button.textContent = "Undo";
      button.setAttribute("aria-label", "Undo break on " + day + (time ? " at " + time : ""));
      button.onclick = () => { if (start === generation) void save(operation); };
      row.append(button);
      if (correction) {
        const move = document.createElement("button");
        move.textContent = "Move to " + correction;
        move.onclick = () => { if (start === generation) void save(operation, correction); };
        row.append(move);
      } else if (restricted) row.append("Request earlier history before moving this break.");
      return row;
    }));
  }

  form.onsubmit = async event => {
    event.preventDefault();
    const id = element<HTMLInputElement>("account").value.trim();
    // Starting any unlock also clears the form and invalidates prior callbacks.
    const unlocking = setup.unlock(id, element<HTMLInputElement>("passphrase").value);
    const start = generation;
    archives.hidden = submit.disabled = true;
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
      show("Unlock failed. Check your account and local password. If site data was removed, enroll again online.", true);
    }
  };

  async function save(target?: string, correction?: string) {
    checkIdle();
    if (!account || record.disabled) return;
    const start = generation, id = account;
    record.disabled = true;
    show("Saving…");
    let committed = false;
    try {
      if (target && correction) await setup.moveBreak(id, target, correction);
      else if (target) await setup.undoBreak(id, target);
      else await setup.recordBreak(id, calendar);
      committed = true;
      await render(id, start);
      if (start === generation) show(target && !correction ? "Undone locally · Pending sync" : "Saved locally · Pending sync");
    } catch (error) {
      if (start !== generation) return;
      if (committed) {
        setup.lock();
        show("Saved locally. Unlock again to reload the list.", true);
      } else if (error instanceof DOMException && error.name === "QuotaExceededError") {
        show("Storage full. Free space without clearing this site and try again.", true);
      } else if (error instanceof Error && error.message === "Outside the verified history grant") {
        show("This day is outside your access. Request earlier history before recording.", true);
      } else show("Save failed. Check local storage and try again.", true);
    } finally {
      if (start === generation) record.disabled = false;
    }
  }
  record.onclick = () => save();
  clear();
  prepareShell();
}
