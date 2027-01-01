import assert from "node:assert/strict";
import { system, visualStates } from "./appearance.mjs";

const page = { light: "rgb(246, 249, 252)", dark: "rgb(16, 27, 40)" };

// Observe the first frame with a body and every frame until setup is usable.
// The script belongs only to this disposable tab and runs before the app.
async function offlineReload(ui) {
  await ui.page("Page.enable");
  const { identifier } = await ui.page("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.setupColors = new Set();
    requestAnimationFrame(function sample() {
      if (document.body) setupColors.add(getComputedStyle(document.documentElement).backgroundColor);
      if (document.getElementById("begin")) window.setupReady = true;
      else requestAnimationFrame(sample);
    });
  ` });
  await ui.network(true);
  await ui.page("Page.reload");
  await ui.until(() => ui.evaluate("window.setupReady"), "Missing first offline setup frame");
  await ui.page("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  assert.ok(await ui.evaluate(`matchMedia("(prefers-color-scheme: light)").matches &&
    !!navigator.serviceWorker.controller`), "Expected a light system and a controlled offline page");
  assert.deepEqual(await ui.evaluate("[...setupColors]"), [page.dark], "Wrong palette during offline startup");
  await ui.connection("Service unavailable");
}

export async function setupAppearance(ui) {
  async function check(color, choice = color, saved = choice) {
    assert.deepEqual(await ui.evaluate(`[
      getComputedStyle(document.documentElement).backgroundColor,
      document.documentElement.getAttribute("data-appearance"),
      localStorage.getItem("mood-observer:appearance"),
      document.getElementById("theme").getAttribute("aria-label")
    ]`), [page[color], choice, saved, color === "dark" ? "Switch to light" : "Switch to dark"]);
  }
  async function choose(mode, color) {
    await ui.enter("appearance-" + mode);
    assert.deepEqual(await ui.evaluate(`Array.from(document.querySelectorAll(
      '#appearance[open] [aria-pressed="true"]'), button => button.id)`), ["appearance-" + mode]);
    await check(color, mode === "system" ? null : mode);
  }
  await visualStates(ui, "setup");
  await check("dark", null);

  // Keep the validation error and a partially edited setup in place.
  await ui.enter("continue");
  await ui.enter("finish");
  await ui.expect("setup-error", "Enter the same invitation");
  await ui.fill("username", "Unfinished");
  async function draft() {
    assert.ok(await ui.evaluate(`document.activeElement.id === "username" &&
      document.activeElement.value === "Unfinished"`), "Appearance lost setup focus or input");
    await ui.expect("setup-error", "Enter the same invitation");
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
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key !== "mood-observer:appearance") return write.call(this, key, value);
      Storage.prototype.setItem = write;
      throw new DOMException("Test", "QuotaExceededError");
    };
    document.getElementById("theme").click();
  }`);
  await check("dark", "dark", "light");
  await draft();
  assert.ok(await ui.evaluate('document.body.innerText.includes("for this visit only")'));
  await ui.enter("settings");
  await choose("system", "dark");
  await choose("light", "light");
  await choose("dark", "dark");
  await ui.enter("close-settings");
  await system(ui, "light");
  await check("dark");
  await ui.blocked();
  await ui.rows(0, 0);

  await offlineReload(ui);
  await check("dark");
  await ui.enter("settings");
  await choose("system", "light");
  await ui.enter("close-settings");
  await ui.blocked();
  await ui.rows(0, 0, true);
  console.log("Setup appearance passed. Live system, overrides, interrupted preference and dark offline startup.");
}
