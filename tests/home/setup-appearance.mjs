import assert from "node:assert/strict";
import { savedAppearance, system, visualStates } from "./appearance.mjs";

const page = { light: "rgb(246, 249, 252)", dark: "rgb(16, 27, 40)" };

// Observe the first frame with a body and every frame until setup is usable.
// The script belongs only to this disposable tab and runs before the app.
async function offlineReload(ui, delay = "none") {
  await ui.page("Page.enable");
  const { identifier } = await ui.page("Page.addScriptToEvaluateOnNewDocument", { source: `
    // Hold the first database lookup until the user can choose to continue.
    const databases = indexedDB.databases.bind(indexedDB);
    if (${delay !== "none"}) indexedDB.databases = () => {
      indexedDB.databases = databases;
      return new Promise(resolve => {
        window.resumeAppearance = () => resolve(databases());
      });
    };
    window.setupColors = new Set();
    requestAnimationFrame(function sample() {
      if (document.body) setupColors.add(getComputedStyle(document.documentElement).backgroundColor);
      if (document.getElementById("first-device")) window.setupReady = true;
      else requestAnimationFrame(sample);
    });
  ` });
  await ui.network(true);
  await ui.evaluate("window.setupReady = false");
  await ui.page("Page.reload");
  if (delay !== "none") {
    await ui.wait("continue-system");
    if (delay === "bypass") await ui.enter("continue-system");
    else await ui.evaluate("window.resumeAppearance()");
  }
  await ui.until(() => ui.evaluate("window.setupReady"), "Missing first offline setup frame");
  await ui.page("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  assert.ok(await ui.evaluate(`matchMedia("(prefers-color-scheme: light)").matches &&
    !!navigator.serviceWorker.controller`), "Expected a light system and a controlled offline page");
  if (delay !== "bypass")
    assert.deepEqual(await ui.evaluate("[...setupColors]"), [page.dark], "Wrong palette during offline startup");
  await ui.connection("Service unavailable");
}

export async function setupAppearance(ui) {
  async function check(color, choice = color, saved = choice) {
    assert.deepEqual(await ui.evaluate(`[
      getComputedStyle(document.documentElement).backgroundColor,
      document.documentElement.getAttribute("data-appearance"),
      document.getElementById("theme").getAttribute("aria-label")
    ]`), [page[color], choice, color === "dark" ? "Switch to light" : "Switch to dark"]);
    assert.equal(await savedAppearance(ui), saved);
  }
  async function choose(mode, color) {
    await ui.enter("appearance-" + mode);
    assert.deepEqual(await ui.evaluate(`Array.from(document.querySelectorAll(
      '#appearance[open] [aria-pressed="true"]'), button => button.id)`), ["appearance-" + mode]);
    await check(color, mode === "system" ? null : mode);
  }
  await ui.wait("first-device");
  await visualStates(ui, "welcome");
  await ui.enter("first-device");
  await ui.wait("begin");
  await visualStates(ui, "setup");
  await check("dark", null);
  await ui.enter("cancel-setup");

  // Keep the validation error and a partially edited setup in place.
  await ui.enter("continue");
  await ui.enter("resume");
  await ui.expect("setup-error", "Enter your username");
  await ui.fill("username", "Unfinished");
  async function draft() {
    assert.ok(await ui.evaluate(`document.activeElement.id === "username" &&
      document.activeElement.value === "Unfinished"`), "Appearance lost setup focus or input");
    await ui.expect("setup-error", "Enter your username");
    return ui.evaluate('getComputedStyle(document.getElementById("setup-error")).color');
  }
  const darkError = await draft();
  await system(ui, "light");
  await check("light", null);
  assert.notEqual(await draft(), darkError, "Error text did not adapt to daylight");
  const point = await ui.evaluate(`(() => {
    scrollTo(0, 0);
    const box = document.getElementById("theme").getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  })()`);
  for (const type of ["mousePressed", "mouseReleased"])
    await ui.page("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
  await check("dark");
  await draft();
  await ui.page("Emulation.setTouchEmulationEnabled", { enabled: true });
  await ui.page("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  await ui.page("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await ui.until(() => ui.evaluate('document.documentElement.dataset.appearance === "light"'), "Missing touch switch");
  await system(ui, "dark");
  await check("light");
  await draft();

  await ui.evaluate(`{
    const store = IDBObjectStore.prototype, put = store.put;
    store.put = function (...args) {
      const request = put.apply(this, args);
      if (this.transaction.db.name === "mood-observer-appearance") {
        window.appearanceDurability = this.transaction.durability;
        store.put = put;
        request.addEventListener("success", () => this.transaction.abort());
      }
      return request;
    };
    document.getElementById("theme").click();
  }`);
  await check("dark", "dark", "light");
  assert.equal(await ui.evaluate("window.appearanceDurability"), "strict");
  await draft();
  assert.ok(await ui.evaluate('document.body.innerText.includes("for this visit only")'));
  await ui.enter("settings");
  await choose("system", "dark");
  await ui.evaluate(`for (const mode of ["dark", "light", "system", "light"])
    document.getElementById("appearance-" + mode).click()`);
  await check("light");
  await choose("light", "light");
  await choose("dark", "dark");
  await ui.enter("close-settings");
  await system(ui, "light");
  await check("dark");
  await ui.blocked();
  await ui.rows(0, 0);

  await offlineReload(ui);
  await check("dark");
  await offlineReload(ui, "wait");
  await check("dark");
  await offlineReload(ui, "bypass");
  await check("light", null, "dark");
  // Check the frame after the delayed transaction completes, even on a slow runner.
  await ui.evaluate(`new Promise(resolve => {
    const store = IDBObjectStore.prototype, get = store.get;
    store.get = function (...args) {
      if (this.transaction.db.name === "mood-observer-appearance") {
        store.get = get;
        this.transaction.addEventListener("complete", () => requestAnimationFrame(() => resolve(true)));
      }
      return get.apply(this, args);
    };
    window.resumeAppearance();
  })`);
  await check("light", null, "dark");
  await ui.enter("settings");
  await choose("system", "light");
  await ui.enter("close-settings");
  await ui.blocked();
  await ui.rows(0, 0, true);
  console.log("Setup appearance passed. Live system, overrides, interrupted preference and dark offline startup.");
}
