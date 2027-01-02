import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { interrupt } from "../offline/interrupt.mjs";
import { until } from "./controls.mjs";
import { checkNetwork, checkPublisher, observe, pairByScan, rows, signIn, unlock } from "./home-sync.mjs";
import { change, sync } from "./indicators.mjs";
import { enroll, screen } from "./phone-pairing.mjs";

const event = "Quick break", attribute = "Well rested", second = "Time outdoors";
const button = name => `.indicator[data-name="${name}"] .record-indicator`;
const undo = id => `#entries li[data-operation="${id}"] .undo`;
const random = () => randomBytes(24).toString("hex");
const network = (ui, offline) => ui.page("Network.emulateNetworkConditions", {
  offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
});

async function openPreferences(ui) {
  if (!await ui.visible("activation")) await ui.enter("settings");
  await ui.wait("activation");
}

export async function choose(ui, mode) {
  await openPreferences(ui);
  await ui.evaluate(`{
    const input = document.getElementById("activation");
    input.value = "${mode}";
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }`);
  await ui.expect("save-result", "Recording preference saved locally.");
  await until(() => ui.evaluate('!document.querySelector("#activation").disabled'), "Preference not saved");
  await preference(ui, mode);
}

async function preference(ui, mode) {
  await openPreferences(ui);
  assert.equal(await ui.evaluate('document.querySelector("#activation")?.value'), mode, "Wrong recording preference");
  await ui.enter("close-settings");
}

async function list(ui) {
  return ui.evaluate(`Array.from(document.querySelectorAll("#entries li"), row => ({
    id: row.dataset.operation, name: row.dataset.name, at: row.querySelector("time")?.dateTime,
    visible: row.checkVisibility() && row.innerText.includes(row.dataset.name) &&
      row.querySelector("time")?.checkVisibility(),
    undo: !!row.querySelector("button.undo:enabled")?.checkVisibility(),
    state: row.innerText.includes("Pending sync") ? "pending" :
      row.innerText.includes("On home server") ? "confirmed" : "unknown"
  }))`);
}

async function events(ui, expected, state) {
  const actual = await list(ui);
  assert.ok(actual.every(row => row.visible && row.name === event && row.undo && row.state === state),
    "Unexpected name, state or undo control in the ordinary list");
  const values = records => records.map(({ id, at }) => id + " " + at).sort();
  assert.ok(JSON.stringify(values(actual)) === JSON.stringify(values(expected)), "Unexpected set of breaks");
  assert.ok(await ui.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Capture page overflows");
}

async function repeats(ui, count) {
  const actual = await ui.evaluate(`(() => {
    const badge = document.querySelector('${button(event)} .repeat');
    return badge?.checkVisibility() ? badge.innerText.trim() : null;
  })()`);
  assert.equal(actual, count ? String(count) : null, "Incorrect visible repeat count");
}

async function selected(ui, name, active) {
  assert.ok(await ui.evaluate(`(() => {
    const tile = document.querySelector('${button(name)}');
    return tile.ariaPressed === "${active}" && (!${active} || tile.querySelector("svg")?.checkVisibility());
  })()`), "Incorrect daily selection mark");
}

async function point(ui, selector, scroll) {
  return ui.evaluate(`(async () => {
    const target = document.querySelector('${selector}');
    if (${scroll}) {
      target.scrollIntoView({ block: "center", behavior: "instant" });
      // Let Chrome paint the scroll and any viewport adjustment before aiming the single input.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
    const box = target.getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    if (target.disabled || !target.contains(document.elementFromPoint(x, y))) throw Error("Input target unavailable");
    return { x, y };
  })()`);
}

// Dispatch a pointer sequence in Chrome. Include input transport and observation
// latency in the upper bound. Never use the simulated capture clock for timing.
async function press(ui, selector, touch, gesture = "tap", scroll = true) {
  const { x, y } = await point(ui, selector, scroll);
  const started = performance.now();
  if (touch) {
    await ui.page("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    if (gesture === "hold" || gesture === "cancel-hold") {
      await until(() => ui.evaluate(`!!document.querySelector('${selector}.ready')`), "Missing hold cue");
      assert.ok(performance.now() - started >= 500, "Release cue appeared before half a second");
      assert.ok(await ui.evaluate(`!document.querySelector('${selector}').disabled &&
        !document.querySelector("#entries li")`), "Hold started saving before release");
    }
    if (gesture === "scroll") {
      const before = await ui.evaluate("scrollY");
      await ui.page("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - 80 }] });
      await until(() => ui.evaluate(`scrollY > ${before}`), "Vertical touch did not scroll");
    }
    await ui.page("Input.dispatchTouchEvent", {
      type: gesture.startsWith("cancel") ? "touchCancel" : "touchEnd", touchPoints: [],
    });
  } else {
    const send = (type, x) => ui.page("Input.dispatchMouseEvent", {
      type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1,
    });
    await send("mousePressed", x);
    if (gesture === "swipe") await send("mouseMoved", x + 48);
    await send("mouseReleased", gesture === "swipe" ? x + 48 : x);
  }
  return started;
}

async function heldEnter(ui) {
  const target = `document.querySelector('${button(event)}')`;
  const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
  await ui.evaluate(target + ".focus()");
  await ui.page("Input.dispatchKeyEvent", { ...key, type: "keyDown", text: "\r" });
  await ui.expect("save-result", event + " saved locally.");
  // Saving temporarily disables the button. Exercise repeat after it is enabled again.
  await ui.evaluate(target + ".focus()");
  assert.ok(await ui.evaluate("document.activeElement === " + target));
  await ui.page("Input.dispatchKeyEvent", { ...key, type: "keyDown", text: "\r", autoRepeat: true });
  await ui.page("Input.dispatchKeyEvent", { ...key, type: "keyUp" });
  await until(() => ui.evaluate("!" + target + ".disabled"), "Keyboard capture still busy");
  const entries = await list(ui);
  assert.equal(entries.length, 1, "Held Enter created more than one break");
  await remove(ui, entries[0]);
}

export async function record(ui, user, touch, label, name = event, { scroll = true } = {}) {
  const before = new Set((await rows(ui, user.account)).records.map(row => row.key.at(-1)));
  const count = (await list(ui)).length;
  const start = await press(ui, button(name), touch, "tap", scroll);
  await until(() => ui.evaluate(`(() => {
    const result = document.getElementById("save-result");
    const box = result.getBoundingClientRect();
    const entries = [...document.querySelectorAll("#entries li")];
    return entries.length === ${count + 1} && entries.every(row => row.checkVisibility()) &&
      result.checkVisibility() && box.top >= 0 && box.bottom <= innerHeight &&
      result.innerText.startsWith("${name} saved locally.") &&
      document.querySelector('#events .record-indicator:enabled') !== null;
  })()`), "Expected one new saved break and visible confirmation");
  const elapsed = Math.ceil(performance.now() - start);
  const entries = await list(ui);
  const added = (await rows(ui, user.account)).records.filter(row => !before.has(row.key.at(-1)));
  assert.equal(added.length, 1, "One input must create exactly one operation");
  const entry = entries.find(row => row.id === added[0].key.at(-1));
  assert.ok(entry?.visible && entry.state === "pending" && entry.at, "New break missing from the list");
  if (label) console.log(`Quick capture ${label} <= ${elapsed} ms`);
  assert.ok(elapsed < 5000, "In-app recording took at least five seconds");
  return entry;
}

async function remove(ui, entry, touch = false) {
  const selector = undo(entry.id);
  await ui.evaluate(`document.querySelector('${selector}').addEventListener("click", function () {
    this.dataset.clicked = "yes";
  }, { once: true })`);
  await press(ui, selector, touch);
  try {
    await until(() => ui.evaluate(`!document.querySelector('${selector}') &&
      document.querySelector("#events .record-indicator:enabled") !== null`), "Undo did not finish");
  } catch (error) {
    const state = await ui.evaluate(`(() => {
      const target = document.querySelector('${selector}');
      return { present: !!target, clicked: target ? target.dataset.clicked === "yes" : null,
        enabled: !!document.querySelector("#events .record-indicator:enabled"),
        alert: !!document.querySelector("#setup-error")?.checkVisibility() };
    })()`).catch(() => null);
    console.error("Undo controls after failure", state);
    throw error;
  }
  await ui.expect("save-result", "Event undone locally.");
  assert.ok(!(await list(ui)).some(row => row.id === entry.id));
}

async function failed(ui, user, selector, reason, value) {
  const snapshot = async () => JSON.stringify([await list(ui), await rows(ui, user.account)]);
  const before = await snapshot();
  assert.ok(await ui.evaluate(`(${interrupt})("${reason}", ${JSON.stringify(selector)}, ${JSON.stringify(value)})`),
    "Partial write committed");
  await ui.expect("setup-error", reason === "quota" ? "Storage full" : "Save failed");
  assert.equal(await ui.text("save-result"), "");
  assert.ok(await snapshot() === before, "Failed write changed the list or encrypted storage");
}

// Hold the observation day across cold restarts. Session, performance and idle clocks run.
async function setTime(ui, at) {
  await ui.evaluate(`window.RealDate ??= Date; window.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [${at}])); }
  }; document.dispatchEvent(new Event("visibilitychange"))`);
}

async function series(ui, user, count, start) {
  const saved = [];
  for (let i = 0; i < count; ++i) {
    const at = start + (count === 3 ? 0 : i === 3 ? 2 : i) * 1000;
    await setTime(ui, at);
    const row = await record(ui, user, true, i === 0 && count === 7 ? "phone offline" : undefined);
    assert.equal(row.at, new Date(at).toISOString());
    saved.push(row);
  }
  await events(ui, saved, "pending");
  if (count === 3) {
    // Equal instants have no capture order. Follow the visible rows across devices.
    assert.equal(new Set(saved.map(row => row.at)).size, 1);
    return list(ui);
  }
  return saved;
}

async function reconnect(ui, user, lose = false) {
  await network(ui, false);
  await observe(ui, lose);
  await signIn(ui, user);
  await ui.checkSync();
}

// A custom name may itself end in a number. It must not be mistaken for a row number.
async function similarNames(ui) {
  const similar = event + " · 1";
  await change(ui, similar, "green", "event");
  await setTime(ui, await ui.evaluate("new Date().getTime()") + 86400000);
  for (const [i, name] of [event, event, similar].entries()) {
    await ui.evaluate(`document.querySelector('${button(name)}').click()`);
    await ui.expect("entry-count", String(i + 1));
  }
  const labels = await ui.evaluate(`Array.from(document.querySelectorAll("#entries li"), row => [
    row.querySelector("b").innerText, row.querySelector(".undo").ariaLabel
  ])`);
  for (const column of [0, 1]) assert.equal(new Set(labels.map(pair => pair[column])).size, 3,
    "A numbered name and a repeated break must stay distinguishable");
}

export async function quickCapture({ desktop, phone: visit, quit, invitation, committed, audit }) {
  // Only the simulated phone gets a fixed viewport. Preserve real Android metrics.
  const phone = (phase, check) => visit(phase, async tab => {
    if (audit) {
      await tab.page("Emulation.setDeviceMetricsOverride",
        { width: 320, height: 640, deviceScaleFactor: 2, mobile: true });
      await tab.page("Emulation.setTouchEmulationEnabled", { enabled: true });
    }
    await check(tab);
  });
  const account = async username => ({
    username, code: await invitation(), password: "Aa1!" + random(), passphrase: random(),
  });
  const user = await account("Capture"), other = await account("SeparateDraft");
  const applicant = { ...user, passphrase: random() };
  audit?.local(applicant.passphrase, event, attribute, second);
  let draft, three, survivors, baseline, noon;
  async function isolated(ui) {
    assert.ok(JSON.stringify(await rows(ui, other.account)) === draft, "Other account's pending edit changed");
    assert.equal(await committed(other.account), 0);
  }

  await desktop(tab => phone("first", async mobile => {
    const left = screen(tab), right = screen(mobile);
    await enroll(left, user, audit);
    await change(left, event, "green", "event");
    await change(left, attribute, "yellow", "daily");
    await change(left, second, "green", "daily");
    await preference(left, "hold");
    await press(left, button(event), false);
    await choose(left, "tap");
    await events(left, [], "pending");
    await enroll(right, other, audit);
    await change(right, "Separate routine", "red", "event");
    await right.expect("count", "1 pending");
    draft = JSON.stringify(await rows(right, other.account));
    await right.enter("lock");
    await right.wait("unlock");
    applicant.account = user.account;
    await pairByScan(left, right, user, applicant.passphrase, undefined, true, event);
    await preference(right, "tap");
    await signIn(right, applicant);
    await right.checkSync();
    await observe(left);
    await sync(left);
    await sync(right);
    if (audit) {
      await openPreferences(right);
      await failed(right, user, "#activation", "quota", "hold");
      await preference(right, "tap");
    }
    await choose(right, "hold");
    await sync(right);
    await sync(left);
    await preference(left, "hold");
    const beforeHold = JSON.stringify(await rows(right, user.account));
    await press(right, button(event), true, "cancel-hold");
    await events(right, [], "pending");
    assert.ok(JSON.stringify(await rows(right, user.account)) === beforeHold, "Cancelled hold changed storage");
    await press(right, button(event), true, "hold");
    await right.expect("save-result", event + " saved locally.");
    const held = await list(right);
    assert.equal(held.length, 1);
    await repeats(right, 1);
    const saved = JSON.stringify(await rows(right, user.account));
    await press(right, button(event), true);
    assert.equal(await right.text("save-result"), "", "Short press repeated an earlier success message");
    assert.ok(!await right.visible("indicator-name") && await right.visible("events"),
      "Short press activated a different control when the confirmation cleared");
    await events(right, held, "pending");
    assert.ok(JSON.stringify(await rows(right, user.account)) === saved, "Brief tap changed storage");
    await remove(right, held[0], true);
    await repeats(right, 0);
    await choose(left, "tap");
    await sync(left);
    await sync(right);
    await preference(right, "tap");
    await press(left, button(event), false, "swipe");
    await press(right, button(event), true, "cancel");
    if (audit) await press(right, button(event), true, "scroll");
    for (const ui of [left, right]) await events(ui, [], "pending");
    await heldEnter(left);

    await remove(left, await record(left, user, false, "desktop online"));
    const online = await record(right, user, true, "phone online");
    await press(right, button(event), true, "cancel");
    assert.equal(await right.text("save-result"), "", "Cancelled press retained a success message");
    await events(right, [online], "pending");
    await remove(right, online, true);
    await left.page("Network.enable");
    await network(left, true);
    await checkPublisher(left, false);
    await remove(left, await record(left, user, false, "desktop offline"));
    await network(left, false);
    for (const ui of [left, right, left]) await sync(ui);
    await right.page("Network.enable");
    await network(right, true);
    await checkPublisher(right, false);
    noon = Date.parse((await right.text("access")).slice(-10) + "T12:00:00Z");
    three = await series(right, user, 3, noon);
    await isolated(right);
  }));
  await quit();

  await phone("capture", async mobile => {
    const right = screen(mobile);
    await checkNetwork(right, false);
    await setTime(right, noon);
    await unlock(right, applicant);
    await events(right, three, "pending");
    const ids = entries => entries.map(row => row.id).join();
    assert.ok(ids(await list(right)) === ids(three), "Same-time rows reordered on restart");
    await reconnect(right, applicant);
    await sync(right);
    await sync(right);
    await events(right, three, "confirmed");
    await isolated(right);
  });
  await quit();

  await desktop(async tab => {
    const left = screen(tab);
    await setTime(left, noon);
    await unlock(left, user);
    await reconnect(left, user);
    await sync(left);
    await events(left, three, "confirmed");
    for (const mode of ["hold", "tap"]) {
      await choose(left, mode);
      await events(left, three, "confirmed");
    }
    const visible = await list(left);
    assert.ok(visible.every((row, i) => row.id === three[i].id), "Same-time rows reordered on desktop");
    const labels = await left.evaluate(`Array.from(document.querySelectorAll("#entries li"), row => [
      row.querySelector("b").innerText, row.querySelector(".undo").ariaLabel
    ])`);
    for (const index of [0, 1]) assert.equal(new Set(labels.map(pair => pair[index])).size, 3);
    await press(left, "#entries li:nth-child(2) .undo", false);
    await left.expect("save-result", "Event undone locally.");
    await events(left, [three[0], three[2]], "confirmed");
    await sync(left);
    await sync(left);
    await events(left, [three[0], three[2]], "confirmed");
  });

  await phone("capture", async mobile => {
    const right = screen(mobile);
    await checkNetwork(right, false);
    await setTime(right, noon);
    await unlock(right, applicant);
    await events(right, three, "confirmed");
    await reconnect(right, applicant);
    await sync(right);
    await sync(right);
    await events(right, [three[0], three[2]], "confirmed");
    if (audit) {
      // Simulate a phone correcting the viewport after the driver centered the first undo.
      await right.evaluate(`(() => {
        const target = document.querySelector('${undo(three[0].id)}');
        target.scrollIntoView = function (options) {
          delete this.scrollIntoView;
          this.scrollIntoView(options);
          queueMicrotask(() => scrollBy(0, 64));
        };
      })()`);
    }
    for (const entry of [three[0], three[2]]) await remove(right, entry, true);
    await sync(right);
    baseline = await committed(user.account);
    await network(right, true);
    await checkPublisher(right, false);
    await preference(right, "tap");
    const seven = await series(right, user, 7, noon);
    assert.equal(seven[2].at, seven[3].at);
    const labels = await right.evaluate(`Array.from(document.querySelectorAll("#entries li"), row => [
      row.querySelector("time").innerText + row.querySelector("b").innerText, row.querySelector(".undo").ariaLabel
    ])`);
    for (const index of [0, 1]) assert.equal(new Set(labels.map(pair => pair[index])).size, 7);
    const target = seven[audit ? 3 : 2];
    await failed(right, user, button(event), "quota");
    for (const name of [attribute, second]) {
      await selected(right, name, false);
      await press(right, button(name), true);
      await right.expect("save-result", name + " saved locally.");
      await selected(right, name, true);
    }
    const daily = (await list(right)).filter(row => row.name === attribute);
    assert.ok(daily.length === 1 && daily[0].visible && !daily[0].undo);
    await failed(right, user, undo(target.id), "abort");
    await remove(right, target, true);
    assert.ok((await list(right)).some(row => row.id === daily[0].id), "Undo removed a daily attribute");
    await press(right, button(second), true);
    await right.expect("save-result", "Daily selection removed locally.");
    await selected(right, second, false);
    await selected(right, attribute, true);
    assert.ok((await list(right)).some(row => row.id === daily[0].id), "Other daily selection lost");
    await press(right, button(attribute), true);
    await until(async () => (await list(right)).length === 6, "Daily selections did not clear");
    await right.expect("save-result", "Daily selection removed locally.");
    await selected(right, attribute, false);
    survivors = seven.filter(row => row.id !== target.id);
    await events(right, survivors, "pending");
    await right.expect("count", "12 pending");
    await right.expect("entry-count", "6");
    assert.ok((await right.text("sync-options")).includes("12"), "Missing pending count on phone");
    await isolated(right);
  });
  await quit();

  await phone("restart", async mobile => {
    const right = screen(mobile);
    await checkNetwork(right, false);
    await setTime(right, noon);
    await unlock(right, applicant);
    await preference(right, "tap");
    await events(right, survivors, "pending");
    await right.expect("count", "12 pending");
    await reconnect(right, applicant, true);
    await right.syncAction();
    await right.expect("setup-error", "Sync unconfirmed");
    assert.equal(await committed(user.account), baseline + 1);
    await events(right, survivors, "pending");
    for (let i = 0; i < 2; ++i) {
      await sync(right);
      await events(right, survivors, "confirmed");
      assert.equal(await committed(user.account), baseline + 12);
      await isolated(right);
    }
    await right.enter("lock");
    await unlock(right, other);
    await preference(right, "hold");
    await right.expect("count", "1 pending");
  });
  await quit();
  await desktop(async tab => {
    const left = screen(tab);
    await setTime(left, noon);
    await unlock(left, user);
    await reconnect(left, user);
    for (let i = 0; i < 2; ++i) {
      await sync(left);
      await events(left, survivors, "confirmed");
    }
    if (audit) await similarNames(left);
  });
  console.log("Quick capture passed. Middle correction, seven taps, targeted undo, restart, failed writes and isolated retry.");
}
