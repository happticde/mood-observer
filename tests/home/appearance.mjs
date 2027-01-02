import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { storage, until } from "./controls.mjs";

// Measurements and colors from the reviewed desktop, phone and setup pages.
const sizes = [[1280, 890, 980], [390, 844, 358], [320, 640, 296]];
const palettes = {
  light: ["rgb(246, 249, 252)", "rgb(25, 55, 83)", "rgb(234, 242, 250)", "rgb(255, 255, 255)"],
  dark: ["rgb(16, 27, 40)", "rgb(229, 239, 249)", "rgb(27, 49, 72)", "rgb(26, 41, 58)"],
};

export async function system(ui, value) {
  await ui.page("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
  await ui.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
}

async function pixels(data) {
  const image = await createImageBitmap(new Blob([Uint8Array.fromBase64(data)], { type: "image/png" }));
  const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
  context.drawImage(image, 0, 0);
  return context;
}

// Only call with blank setup forms or synthetic Today. Sample the painted scene,
// independent of the SVG's structure, to catch a missing or obscured offline asset.
async function scene(ui, name, mode, clip) {
  const { data } = await ui.page("Page.captureScreenshot", { format: "png", clip, captureBeyondViewport: !!clip });
  if (process.env.MOOD_LAKE_PREVIEWS)
    writeFileSync(join(process.env.MOOD_LAKE_PREVIEWS, name + ".png"), Buffer.from(data, "base64"), { flag: "wx" });
  const pixel = await ui.evaluate(`(async () => {
    const context = await (${pixels})("${data}");
    const lake = document.querySelector(".lake").getBoundingClientRect();
    const x = lake.left + lake.width * 451 / 640, y = lake.top + lake.height * 113 / 330;
    return [...context.getImageData(x, y, 1, 1).data];
  })()`);
  checkPaint(pixel, mode, name);
}

// Sample the rendered symbol in memory only. Check the quiet zone and the
// three fixed finder patterns independently of the changing invitation.
function readableQr(context) {
  const qr = document.getElementById("pair-qr");
  const box = qr.getBoundingClientRect(), grid = qr.viewBox.baseVal;
  const size = grid.width, unit = box.width / size;
  if (grid.x !== -4 || grid.y !== -4 || size !== grid.height || unit < 3 ||
      box.width !== box.height || box.top < 0 || box.bottom > innerHeight) return false;
  const { data } = context.getImageData(0, 0, innerWidth, innerHeight);
  function matches(x, y, color) {
    const column = Math.floor(box.left + (x + .5) * unit);
    const row = Math.floor(box.top + (y + .5) * unit);
    const i = 4 * (row * innerWidth + column);
    return data[i] === color && data[i + 1] === color && data[i + 2] === color;
  }
  for (let x = 0; x < size; x++) for (let y = 0; y < size; y++) {
    if (Math.min(x, y, size - x - 1, size - y - 1) < 4 && !matches(x, y, 255)) return false;
  }
  for (const [cx, cy] of [[7, 7], [size - 8, 7], [7, size - 8]]) {
    for (let x = -3; x <= 3; x++) for (let y = -3; y <= 3; y++) {
      const white = Math.max(Math.abs(x), Math.abs(y)) === 2;
      if (!matches(cx + x, cy + y, white ? 255 : 0)) return false;
    }
  }
  return true;
}

function pairingStep(state) {
  const visible = id => document.getElementById(id)?.checkVisibility();
  const tag = document.querySelector(".setup .guided .tag");
  if (!tag?.checkVisibility() || !tag.innerText.trim() ||
      document.querySelector(".journal, #save, #count, #entries, #sync-options, #signal, #first-device")) return false;
  if (state === "scan") return visible("pair-qr") && !visible("invite-code");
  if (state === "approval")
    return ["qr-label", "exposure", "approve-secret", "approve", "cancel-qr"].every(visible) && !visible("pair-qr");
  // Only these three blank screens may be written to the preview directory.
  const inputs = [...document.querySelectorAll("input, select, textarea")];
  if (inputs.some(field => field.value) || /\b[0-9a-f]{8,}\b/i.test(document.body.innerText) ||
      document.querySelector("#invite-code, #pair-qr, #pair-link, #fingerprint, #qr-label, #exposure")) return false;
  if (state === "invite") return !inputs.length && visible("show-qr") && visible("manual-pair");
  if (state === "phone") return inputs.length === 1 && visible("qr-secret") && visible("qr-join");
  return state === "sign-in" && inputs.length === 2 && visible("pair-name") && visible("pair-password");
}

export async function pairingViews(ui, state) {
  for (const [width, height, area] of sizes) {
    await ui.page("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 720 });
    for (const [mode, [background, text, , surface]] of Object.entries(palettes)) {
      const name = state + "-" + width + "-" + mode;
      await ui.evaluate("scrollTo(0, 0)");
      await system(ui, mode);
      const page = await ui.evaluate(`(${layout})(true)`);
      assert.deepEqual(page.colors, [background, text, surface], name);
      assert.ok(page.width === area && page.centered && page.columns && !page.overflow && !page.cropped.length,
        name + " pairing layout");
      assert.ok(await ui.evaluate(`(${pairingStep})("${state}")`), name + " focused pairing step");
      if (state === "scan") {
        await ui.evaluate('document.getElementById("pair-qr").scrollIntoView({ block: "center" })');
        const { data } = await ui.page("Page.captureScreenshot", { format: "png" });
        assert.ok(await ui.evaluate(`(${pixels})("${data}").then(${readableQr})`), name + " QR contrast and margin");
      } else if (state !== "approval") {
        const bottom = await ui.evaluate('Math.ceil(document.querySelector(".setup").getBoundingClientRect().bottom)');
        await scene(ui, name, mode, { x: 0, y: 0, width, height: Math.max(height, bottom), scale: 1 });
      }
      console.log("Lake appearance passed: " + name);
    }
  }
}

// Include rows below the fold on a phone. Keep the header and lake in the same picture.
export async function entryViews(ui, state) {
  const pending = state === "pending";
  for (const [width, height] of sizes) {
    await ui.page("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 720 });
    for (const [mode, [background, text]] of Object.entries(palettes)) {
      const name = state + "-" + width + "-" + mode;
      await ui.evaluate("scrollTo(0, 0)");
      await system(ui, mode);
      const page = await ui.evaluate(`(${layout})(false)`);
      assert.deepEqual(page.colors.slice(0, 2), [background, text], name);
      assert.ok(!page.overflow && !page.cropped.length, name + " controls");
      assert.ok(await ui.evaluate(`(() => {
        const total = document.querySelector("#sync-options");
        const rows = [...document.querySelectorAll("#entries li")];
        const box = element => element.getBoundingClientRect();
        const brand = document.querySelector(".brand");
        return Math.abs(box(total).top + box(total).height / 2 - box(brand).top - box(brand).height / 2) < 1 &&
          total.innerText.trim() === (innerWidth <= 415 && ${pending} ? "3" : "${pending ? "3 pending" : "Sync"}") &&
          !document.querySelector("#sync-actions").checkVisibility() && rows.length === 3 &&
          rows.every(row => {
            const cells = ["time", "b", ".state", ".undo"].map(selector => row.querySelector(selector));
            const [time, label, status, undo] = cells;
            return cells.every((cell, index) => cell.checkVisibility() &&
              (!index || box(cells[index - 1]).right <= box(cell).left)) &&
              box(row).width >= box(document.querySelector(".history")).width - 1 &&
              box(row).height <= 64 && box(undo).width >= 44 && box(undo).height >= 44 &&
              label.innerText === "Short break" && /[0-9]{2}:[0-9]{2}/.test(time.innerText) &&
              undo.ariaLabel.includes(time.innerText) && !row.innerText.includes(row.dataset.operation) &&
              status.querySelector("svg").checkVisibility() && status.innerText.trim() ===
                "${pending ? "Pending sync" : "On home server"}";
          });
      })()`), name + " readable rows with separate actions");
      const bottom = await ui.evaluate('Math.ceil(document.querySelector(".history").getBoundingClientRect().bottom)');
      await scene(ui, name, mode, { x: 0, y: 0, width, height: Math.max(height, bottom), scale: 1 });
      await ui.syncMenu();
      assert.ok(await ui.evaluate(`(() => {
        const dialog = document.querySelector("#sync-actions");
        return dialog.scrollWidth <= dialog.clientWidth && dialog.innerText.includes("${pending ? "3 changes" : "No pending"}") &&
          dialog.innerText.includes("home server") && dialog.innerText.includes("other devices") &&
          dialog.innerText.includes("within their access");
      })()`), name + " server confirmation scope");
      await ui.enter("close-sync");
      console.log("Lake appearance passed: " + name);
    }
  }
}

export function checkPaint(pixel, mode, name) {
  const expected = mode === "dark" ? [236, 237, 218] : [255, 220, 155];
  // Linux Chrome painted the moon's red channel at 235 instead of 236.
  // Allow rounding only in the screenshot. Computed palette colors stay exact.
  assert.ok(pixel[3] === 255 && expected.every((value, i) => Math.abs(pixel[i] - value) <= 1),
    name + " moon or sun, got " + pixel);
}

function layout(setup) {
  const box = selector => document.querySelector(selector).getBoundingClientRect();
  const style = selector => getComputedStyle(document.querySelector(selector));
  const page = style("html"), hero = box(".hero"), shell = box("main");
  const desktop = innerWidth > 720;
  const controls = Array.from(document.querySelectorAll("button, input, select, summary"));
  const cropped = controls.filter(node => {
    if (!node.checkVisibility()) return false;
    const rect = node.getBoundingClientRect();
    return rect.left < 0 || rect.right > innerWidth || rect.width === 0 || rect.height === 0 ||
      node.scrollWidth > node.clientWidth + 1;
  }).map(node => node.id || node.className);
  const surface = style(setup ? ".setup" : ".indicator");
  const start = box(setup ? ".step" : ".capture");
  const other = box(setup ? ".hero" : ".daily");
  const field = setup && document.querySelector(".step input");
  return {
    width: Math.round(shell.width), centered: Math.abs(shell.x * 2 + shell.width - document.documentElement.clientWidth) < 1,
    columns: desktop ? (setup ? hero.right <= start.left : start.right < other.left &&
      Math.abs(start.width / other.width - 1.34) < .02) : other.bottom <= start.top,
    colors: [page.backgroundColor, page.color, surface.backgroundColor],
    input: field ? [getComputedStyle(field).color, getComputedStyle(field).backgroundColor] : null,
    title: style("h1").fontSize, question: setup ? null : style(".daily").backgroundColor,
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth, cropped,
    icons: ["#theme", "#settings"].every(id => box(id + " svg").width >= 18),
    details: document.querySelector("#service").checkVisibility(),
  };
}

// Check the blank form before capturing it. Never return account labels or input values to the driver.
function blankSetup(state) {
  const visible = selector => document.querySelector(selector)?.checkVisibility();
  const fields = [...document.querySelectorAll("input, select, textarea")];
  if (fields.some(field => field.value) || document.querySelector("#count, #entries, #save, #sync-options, .journal"))
    return false;
  if (state === "welcome") {
    const choices = [...document.querySelectorAll("button.choice")];
    return !fields.length && visible("#continue") && choices.length === 2 &&
      choices.every((button, i) => button.id === ["first-device", "join-phone"][i] &&
        button.checkVisibility() && button.querySelector("svg")?.checkVisibility() && button.innerText.trim() &&
        button.getBoundingClientRect().bottom <= innerHeight) &&
      choices[0].getBoundingClientRect().bottom <= choices[1].getBoundingClientRect().top;
  }
  if (state === "setup")
    return fields.length === 1 && visible("#invitation") && visible("#begin") && visible("#cancel-setup");
  const account = document.querySelector("#account");
  return fields.length === 2 && visible("#account") && account.options.length >= 3 &&
    account.selectedOptions[0]?.text === "Choose an account" && visible("#passphrase") && visible("#unlock");
}

function todayLayout() {
  const box = selector => document.querySelector(selector).getBoundingClientRect();
  const history = box(".history"), capture = box(".capture"), question = box(".daily");
  function grid(group, columns) {
    const buttons = [...document.querySelectorAll(group + " .record-indicator")];
    const rects = buttons.map(button => button.getBoundingClientRect());
    return buttons.length === columns * 2 && buttons.every((button, i) =>
      button.checkVisibility() && button.querySelector("svg")?.checkVisibility() &&
      button.innerText.includes(button.parentElement.dataset.name) &&
      rects[i].top === rects[i < columns ? 0 : columns].top &&
      (i % columns === 0 || rects[i].left > rects[i - 1].right) &&
      (i < columns || rects[i].top > rects[i - columns].bottom));
  }
  const first = document.querySelector("#events .indicator");
  return {
    favorite: first.dataset.name === "Short break" && first.dataset.favorite === "true" &&
      first.querySelector(".repeat")?.innerText === "2",
    events: grid("#events", 3), daily: grid("#daily", 2),
    history: innerWidth > 720 ? history.left === question.left && history.top >= question.bottom
      : history.top >= capture.bottom,
    separate: ![...document.querySelectorAll("#save, #invitation, #add-indicator, #activation, .edit-indicator, .favorite-indicator, table")]
      .some(element => element.checkVisibility()),
    reachable: ["#question", "#answer-green", "#answer-yellow", "#answer-red", "#skip-today", "#events .record-indicator"]
      .every(selector => {
        const node = document.querySelector(selector), rect = box(selector);
        return rect.top >= 0 && rect.bottom <= innerHeight &&
          node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }),
  };
}

function signalLayout() {
  const live = document.querySelector("#signal");
  const saved = [...document.querySelectorAll("#comparisons li")];
  const inside = element => {
    const box = element.getBoundingClientRect();
    return element.checkVisibility() && box.left >= 0 && box.right <= innerWidth &&
      element.scrollWidth <= element.clientWidth + 1;
  };
  return {
    red: inside(live) && live.innerText.includes("◆ Red") && live.innerText.includes("Overload"),
    comparisons: saved.map((item, index) => {
      const previous = index ? saved[index - 1] : live;
      return inside(item) && item.getBoundingClientRect().top >= previous.getBoundingClientRect().bottom &&
        inside(item.querySelector("summary")) &&
        [...item.querySelectorAll(":scope > p")].map(row => row.innerText.replace(/\s+/g, " ").trim());
    }),
    manual: !!document.querySelector("#check-in")?.checkVisibility(),
  };
}

export async function signalViews(ui, state) {
  // The earlier prompt journey leaves this desktop with an explicit Light choice.
  await ui.enter("settings");
  await ui.enter("appearance-system");
  await ui.enter("close-settings");
  await visualStates(ui, state);
}

export async function visualStates(ui, state) {
  const setup = ["welcome", "setup", "unlock"].includes(state);
  for (const [width, height, area] of sizes) {
    const desktop = width > 720;
    await ui.page("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: !desktop });
    for (const [mode, [background, text, wash, surface]] of Object.entries(palettes)) {
      const name = state + "-" + width + "-" + mode;
      await ui.evaluate("scrollTo(0, 0)");
      await system(ui, mode);
      assert.deepEqual(await ui.evaluate(`(${layout})(${setup})`), {
        width: area, centered: true, columns: true, colors: [background, text, surface],
        input: setup && state !== "welcome" ? [text, mode === "dark" ? background : surface] : null,
        title: setup ? desktop ? "40px" : "32px" : desktop ? "56px" : "36px",
        question: setup ? null : wash, overflow: false, cropped: [], icons: true, details: false,
      }, name);
      if (state === "today") assert.deepEqual(await ui.evaluate(`(${todayLayout})()`), {
        favorite: true, events: true, daily: true, history: true, separate: true, reachable: true,
      }, name + " quick capture");
      else if (!setup) {
        const desktopAnswer = ["My impression ● Green", "Result at check-in ◆ Red"];
        const phoneAnswer = ["My impression ▲ Yellow", "Result at check-in ● Green · Provisional"];
        assert.deepEqual(await ui.evaluate(`(${signalLayout})()`), {
          red: true, manual: state === "skipped",
          comparisons: { skipped: [], answered: [desktopAnswer], comparisons: [desktopAnswer, phoneAnswer] }[state],
        }, name + " live and saved results");
      }
      if (setup) {
        assert.ok(await ui.evaluate(`(${blankSetup})(${JSON.stringify(state)})`), name + " blank setup controls");
        const bottom = await ui.evaluate('Math.ceil(document.querySelector(".setup").getBoundingClientRect().bottom)');
        await scene(ui, name, mode, { x: 0, y: 0, width, height: Math.max(height, bottom), scale: 1 });
      } else await scene(ui, name, mode);
      await ui.enter("settings");
      await ui.wait("appearance-system");
      assert.deepEqual(await ui.evaluate(`(() => {
        const dialog = document.querySelector("#appearance[open]");
        const bounds = dialog.getBoundingClientRect();
        const focus = getComputedStyle(document.activeElement);
        return [getComputedStyle(dialog).backgroundColor, dialog.scrollWidth <= dialog.clientWidth,
          bounds.left >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight,
          dialog.contains(document.activeElement) && focus.outlineStyle !== "none",
          document.getElementById("appearance-system").ariaPressed];
      })()`), [surface, true, true, true, "true"], name + " settings and keyboard focus");
      await ui.enter("close-settings");
      console.log("Lake appearance passed: " + name);
    }
  }
}

export async function chooseAppearance(ui, mode) {
  await ui.enter("settings");
  await ui.enter("appearance-" + mode);
  await ui.enter("close-settings");
  await retained(ui, mode);
}

export async function retained(ui, mode) {
  assert.equal(await savedAppearance(ui), mode);
  assert.deepEqual(await ui.evaluate(`[document.documentElement.dataset.appearance,
    getComputedStyle(document.documentElement).backgroundColor]`), [mode, palettes[mode][0]]);
}

export async function savedAppearance(ui) {
  await until(() => ui.evaluate('document.getElementById("theme")?.ariaBusy !== "true"'), "Appearance still saving");
  return ui.evaluate(`(${storage})(true, true)`);
}
