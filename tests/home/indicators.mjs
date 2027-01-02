import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { until } from "./controls.mjs";
import { checkNetwork, observe, pairByScan, rows, signIn, unlock } from "./home-sync.mjs";
import { enroll, screen } from "./phone-pairing.mjs";

const events = ["Short break", "Read a page", "Short walk", "Gentle stretch", "Music break", "Tea break"];
const daily = ["Well rested", "Focused day", "Time outdoors", "Quiet evening"];
const otherName = "Separate routine";
const earlierName = "Earlier reading", pairedName = "Read a page";
const longNames = ["A", "B"].map(end => "Quiet walk along the lake before the afternoon meeting " + end);
const additions = ["Quiet morning", "Quiet afternoon"];
const random = () => randomBytes(24).toString("hex");
const tile = name => `.indicator[data-name="${name}"]`;

async function click(ui, selector) {
  const button = `document.querySelector(${JSON.stringify(selector)})`;
  await until(() => ui.evaluate(`${button}?.checkVisibility() && !${button}.disabled`),
    "Missing active " + selector);
  await ui.evaluate(`${button}.click()`);
}

async function edit(ui, previous) {
  await ui.enter("settings");
  await ui.enter("manage-indicators");
  if (previous) await click(ui, `.configured-indicator[data-name="${previous}"] .edit-indicator`);
  else await ui.enter("add-indicator");
}

export async function change(ui, name, color, mode, previous) {
  await edit(ui, previous);
  await saveIndicator(ui, name, color, mode);
  await ui.enter("close-settings");
}

async function saveIndicator(ui, name, color, mode) {
  await ui.fill("indicator-name", name);
  for (const [field, value] of [["color", color], ["mode", mode]]) {
    await ui.evaluate(`{
      const input = document.getElementById("indicator-${field}");
      input.value = "${value}";
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }`);
  }
  await ui.enter("save-indicator");
  await ui.expect("save-result", "Indicator saved locally.");
  await ui.wait("add-indicator");
  assert.ok(!await ui.visible("indicator-name"), "Indicator editor still open after saving");
}

// Change only the capture date. Keep the actual session and approval clocks.
async function prepareEarlierDay(ui, account) {
  const berlin = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" });
  const at = Date.parse(berlin.format(Date.now())) - 12 * 3600000;
  await ui.evaluate(`window.RealDate = Date; window.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [${at}])); }
  }; void 0`);
  try {
    await change(ui, earlierName, "red", "event");
    await click(ui, tile(earlierName) + " .record-indicator");
    await ui.expect("save-result", earlierName + " saved locally.");
    await change(ui, pairedName, "yellow", "event", earlierName);
  } finally {
    await ui.evaluate("window.Date = RealDate; delete window.RealDate");
  }
  const { records } = await rows(ui, account);
  assert.equal(records.length, 3, "Expected two definitions and one prior observation");
  return { at: new Date(at).toISOString(), ids: new Set(records.map(row => row.key.at(-1))) };
}

async function pairedSettings(ui) {
  assert.deepEqual(await group(ui, "events"), [
    { name: pairedName, mode: "event", color: "yellow", star: "false", visible: true },
  ]);
  assert.deepEqual(await group(ui, "daily"), []);
  assert.ok(!await ui.visible("save") && !await ui.visible("entries"));
  const summary = await ui.configuration();
  assert.ok(summary.includes(pairedName) && !summary.includes(earlierName) && !summary.includes("Short break"));
}

async function duplicate(ui, account) {
  const before = JSON.stringify(await rows(ui, account));
  await ui.enter("add-indicator");
  await ui.fill("indicator-name", " SHORT BREAK ");
  await ui.accessible("alert");
  assert.equal(await ui.text("save-result"), "", "Previous success remained on an invalid draft");
  assert.ok(await ui.evaluate(`document.getElementById("save-indicator").disabled &&
    document.getElementById("indicator-name").getAttribute("aria-invalid") === "true"`));
  await ui.enter("cancel-indicator");
  await ui.wait("add-indicator");
  await ui.enter("close-settings");
  assert.ok(JSON.stringify(await rows(ui, account)) === before, "Duplicate name changed local settings");
}

export async function favorite(ui, name, overflow = "daily") {
  await ui.enter("settings");
  await ui.enter("favorites");
  await ui.wait("edit-favorites");
  assert.ok(!await ui.evaluate('!!document.querySelector(".record-indicator, #save")'),
    "Recording still available during favorites editing");
  if (!await ui.evaluate(`!!document.querySelector('${tile(name)}')?.checkVisibility()`))
    await click(ui, "#" + overflow + " .next-page");
  const order = () => ui.evaluate('Array.from(document.querySelectorAll(".indicator"), item => item.dataset.name)');
  const before = await order();
  const selector = tile(name) + " .favorite-indicator";
  const pressed = () => ui.evaluate(`document.querySelector('${selector}').ariaPressed`);
  const wasFavorite = await pressed();
  await click(ui, selector);
  await ui.expect("save-result", "Favorite saved locally.");
  assert.equal(await pressed(), wasFavorite === "true" ? "false" : "true");
  assert.deepEqual(await order(), before, "Favorite moved before editing finished");
  if (name === "Tea break") {
    await ui.enter("settings");
    await ui.enter("favorites");
    assert.deepEqual(await order(), before, "Reopening favorites moved a choice before Done");
  }
  await ui.enter("edit-favorites");
}

// Drive real pointer events in the desktop fixture. A horizontal drag
// begins over the same button as a hold but must only turn the page.
async function pointer(ui, gesture, name = "Short break") {
  const { x, y } = await ui.evaluate(`(() => {
    const button = document.querySelector('${tile(name)} .record-indicator');
    button.scrollIntoView({ block: "center", behavior: "instant" });
    const box = button.getBoundingClientRect();
    return { x: box.right - 12, y: box.top + box.height / 2 };
  })()`);
  const send = (type, x) => ui.page("Input.dispatchMouseEvent", {
    type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1,
  });
  await send("mousePressed", x);
  if (gesture === "swipe") await send("mouseMoved", x - 60);
  else await until(() => ui.evaluate('!!document.querySelector(".record-indicator.ready")'), "No release cue");
  if (gesture === "scroll") {
    // Cancelling the gesture also removes the old confirmation. Scroll
    // anchoring can then reduce scrollY again before the next poll.
    await ui.evaluate(`window.scrolled = false;
      window.addEventListener("scroll", () => { window.scrolled = true; }, { once: true })`);
    await ui.page("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: 16 });
    await until(() => ui.evaluate("window.scrolled"), "Stationary pointer did not scroll");
    assert.ok(!await ui.evaluate('!!document.querySelector(".record-indicator.ready")'), "Scroll left the hold active");
  }
  await send("mouseReleased", gesture === "swipe" ? x - 60 : x);
}

async function capture(ui, hold = false) {
  if (hold) await pointer(ui, "hold");
  else await click(ui, tile("Short break") + " .record-indicator");
  await ui.expect("save-result", "Short break saved locally.");
}

export async function sync(ui) {
  const previous = await ui.evaluate("results.downloads");
  await ui.syncAction();
  await until(() => ui.evaluate(`results.downloads > ${previous} &&
    document.getElementById("sync")?.disabled === false`), "Missing fresh indicator sync");
  await ui.expect("save-result", "Home server confirmed");
  await ui.expect("count", "0 pending");
}

export async function group(ui, id) {
  return ui.evaluate(`Array.from(document.querySelectorAll("#${id} .indicator"))
    .filter(item => item.checkVisibility())
    .map(item => {
      const { name, mode, color, favorite: star } = item.dataset;
      const button = item.querySelector(".record-indicator");
      const visible = button.checkVisibility() && button.innerText.includes(name) &&
        button.querySelector(".color").textContent.includes(color) &&
        button.scrollWidth <= button.clientWidth + 1 && button.scrollHeight <= button.clientHeight + 1;
      return { name, mode, color, star, visible };
    })`);
}

// Check both pages, including duplicate or missing indicators after replay.
async function settings(ui, { revised = false, eventStar = false, swipe = false } = {}) {
  const first = await group(ui, "events");
  const second = await group(ui, "daily");
  assert.equal(first.length, revised ? 5 : 6);
  assert.equal(second.length, 4);
  assert.ok(await ui.evaluate('!document.querySelector("#events .next-page")'), "Extra event page");
  assert.ok(first.every(item => item.mode === "event"));
  if (eventStar) assert.equal(first[0].name, "Tea break");
  if (revised) assert.equal(second[0].name, "Short break");
  const all = [...first, ...second];
  if (revised) {
    if (swipe) await pointer(ui, "swipe");
    else await click(ui, "#daily .next-page");
    const page = await group(ui, "daily");
    assert.equal(page.length, 1);
    all.push(...page);
    assert.deepEqual(await group(ui, "events"), first, "Paging daily attributes moved events");
    await click(ui, "#daily .previous-page");
    assert.deepEqual(await group(ui, "daily"), second);
  }
  assert.ok(all.slice(first.length).every(item => item.mode === "daily"));
  assert.deepEqual(all.map(item => item.name).sort(), [...events, ...daily].sort());
  for (const { name, mode, color, star, visible } of all) {
    const changed = revised && name === "Short break";
    const favorite = (eventStar && name === "Tea break") || changed;
    assert.ok(visible);
    assert.equal(mode, changed || daily.includes(name) ? "daily" : "event");
    assert.equal(color, changed ? "red" : daily.includes(name) ? "yellow" : "green");
    assert.equal(star, String(favorite));
  }
  assert.ok(await ui.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Indicator layout overflows");
}

// The phone already has five events and five daily choices. Add two events
// distinguished only by their final letter and overflow both groups at once.
async function overflow(ui) {
  await ui.page("Emulation.setDeviceMetricsOverride",
    { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  for (const name of longNames) await change(ui, name, "green", "event");
  const first = await group(ui, "events"), attributes = await group(ui, "daily");
  assert.equal(first.length, 6);
  assert.equal(first.at(-1).name, longNames[0]);
  assert.equal(attributes.length, 4);
  await pointer(ui, "scroll", first[0].name);
  assert.ok(await ui.evaluate('!document.querySelector(".record-indicator:disabled")'), "Scroll started a save");
  await ui.expect("count", "2 pending");
  await pointer(ui, "swipe", first[0].name);
  const last = await group(ui, "events");
  assert.deepEqual(last.map(item => item.name), [longNames[1]]);
  assert.deepEqual(await group(ui, "daily"), attributes);
  await pointer(ui, "swipe");
  assert.deepEqual(await group(ui, "events"), last);
  const fifth = await group(ui, "daily");
  assert.equal(fifth.length, 1);
  await click(ui, "#events .previous-page");
  assert.deepEqual(await group(ui, "events"), first);
  assert.deepEqual(await group(ui, "daily"), fifth);
  await click(ui, "#daily .previous-page");
  for (const name of longNames) await favorite(ui, name, "events");
  const reordered = await group(ui, "events");
  assert.deepEqual(reordered.slice(0, 2).map(item => item.name), [...longNames].reverse());
  assert.ok(reordered.every(item => item.visible), "Long names must be readable side by side");
  assert.deepEqual(await group(ui, "daily"), attributes);
  await ui.expect("count", "4 pending");

  // Two new choices can arrive from settings or sync while stars are open.
  await ui.enter("settings");
  await ui.enter("favorites");
  for (const name of additions) await change(ui, name, "green", "daily");
  await favorite(ui, additions[1]);
  assert.equal((await group(ui, "daily"))[0].name, additions[1]);
  await ui.expect("count", "7 pending");
}

async function lockDuringEdit(ui) {
  await edit(ui, pairedName);
  await ui.fill("indicator-name", "Unfinished change");
  await ui.evaluate(`{
    const now = Date.now;
    Date.now = () => now() + 301000;
    document.dispatchEvent(new Event("visibilitychange"));
    Date.now = now;
    void 0;
  }`);
  await ui.wait("unlock");
  assert.ok(!await ui.evaluate('!!document.querySelector("dialog[open], #indicator-name, .configured-indicator, .indicator")'),
    "Idle lock left account choices or an unfinished edit open");
}

async function history(ui, expected, earlier) {
  await ui.allDays();
  const actual = await ui.evaluate(`Array.from(document.querySelectorAll("#entries li"), row => {
    const { name, mode, color } = row.dataset;
    const text = row.innerText.toLowerCase();
    return {
      name, visible: row.checkVisibility() && text.includes(name.toLowerCase()) &&
        text.includes(color) && text.includes(mode),
      at: row.querySelector("time")?.dateTime,
      meaning: color + " " + mode,
      state: [color, mode, text.includes("pending sync") ? "pending" :
        text.includes("on home server") ? "confirmed" : "unknown"].join(" ")
    };
  })`);
  assert.ok(actual.every(row => row.visible && row.at), "Observation lost its original meaning or date");
  const previous = actual.filter(row => row.name === earlierName);
  assert.equal(previous.length, earlier ? 1 : 0, "Incorrect access to the prior observation");
  if (earlier) {
    assert.equal(previous[0].at, earlier.at);
    assert.equal(previous[0].meaning, "red event");
  }
  const current = actual.filter(row => row.name !== earlierName);
  assert.ok(current.every(row => row.name === "Short break"));
  assert.deepEqual(current.map(row => row.state).sort(), [...expected].sort());
  return current.map(row => row.at + " " + row.meaning).sort();
}

export async function indicators({ desktop, phone, quit, invitation, committed, audit }) {
  const account = async username => ({
    username, code: await invitation(), password: "Aa1!" + random(), passphrase: random(),
  });
  const user = await account("Indicators"), other = await account("OtherSettings");
  const applicant = { ...user, passphrase: random() };
  const green = "green event confirmed", red = "red daily confirmed";
  let draft, original, final, earlier;
  audit?.local(applicant.passphrase, ...events, ...daily, otherName, earlierName, ...longNames, ...additions);

  async function isolated(ui) {
    assert.ok(JSON.stringify(await rows(ui, other.account)) === draft, "Other account's settings changed");
    assert.equal(await committed(other.account), 0);
    const { records } = await rows(ui, user.account);
    assert.ok(records.every(row => !earlier.ids.has(row.key.at(-1))), "Earlier settings or history reached the phone");
  }

  await desktop(tab => phone("first", async mobile => {
    const left = screen(tab), right = screen(mobile);
    await enroll(left, user, audit);
    earlier = await prepareEarlierDay(left, user.account);
    await enroll(right, other, audit);
    await change(right, otherName, "yellow", "event");
    const saved = await rows(right, other.account);
    assert.ok(saved.attempts.length > 0, "Missing pending settings for second account");
    draft = JSON.stringify(saved);
    await right.enter("lock");
    await right.wait("unlock");
    applicant.account = user.account;
    await pairByScan(left, right, user, applicant.passphrase, undefined, true, pairedName);
    await pairedSettings(right);
    await isolated(right);
    await signIn(right, applicant);
    await right.checkSync();
    await observe(left);
    // Supersede the version in the pairing snapshot without sending its history.
    for (const name of events) await change(left, name, "green", "event", name === pairedName ? pairedName : undefined);
    await edit(left);
    for (const name of daily) {
      if (name !== daily[0]) await left.enter("add-indicator");
      await saveIndicator(left, name, "yellow", "daily");
    }
    await duplicate(left, user.account);
    await settings(left);
    await history(left, [], earlier);
    await pairedSettings(right);
    await sync(left);
    await sync(right);
    await settings(right);
    await history(right, []);
    await capture(right, !!audit);
    await sync(right);
    await sync(left);
    original = await history(left, [green], earlier);
    await isolated(right);
  }));
  await quit();

  await desktop(tab => phone("capture", async mobile => {
    const left = screen(tab), right = screen(mobile);
    await checkNetwork(right, false);
    await unlock(right, applicant);
    await settings(right);
    await capture(right);
    await favorite(right, "Tea break");
    const before = await history(right, [green, "green event pending"]);
    assert.ok(before.includes(original[0]));
    await unlock(left, user);
    await signIn(left, user);
    await left.checkSync();
    await observe(left);
    await change(left, "Short break", "red", "daily", "Short break");
    await favorite(left, "Short break");
    await sync(left);
    await settings(left, { revised: true, swipe: !!audit });
    assert.deepEqual(await history(left, [green], earlier), original);
    await settings(right, { eventStar: true });
    assert.deepEqual(await history(right, [green, "green event pending"]), before);
    await isolated(right);

    await right.page("Network.emulateNetworkConditions", {
      offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
    });
    await signIn(right, applicant);
    await right.checkSync();
    await observe(right);
    for (const ui of [right, left, right]) await sync(ui);
    for (const ui of [left, right]) {
      await settings(ui, { revised: true, eventStar: true });
      assert.deepEqual(await history(ui, [green, green], ui === left ? earlier : undefined), before);
    }
    await capture(right);
    const recorded = await history(right, [green, green, "red daily pending"]);
    assert.ok(before.every(item => recorded.includes(item)), "A new daily selection replaced a previous event");
    await favorite(left, "Tea break");
    for (const ui of [left, right, left, right]) await sync(ui);
    final = await history(right, [green, green, red]);
    assert.deepEqual(final, recorded);
    assert.deepEqual(await history(left, [green, green, red], earlier), final);
    await isolated(right);
  }));
  await quit();

  await desktop(tab => phone("restart", async mobile => {
    const left = screen(tab), right = screen(mobile);
    for (const [ui, owner] of [[left, user], [right, applicant]]) {
      await checkNetwork(ui, false);
      await unlock(ui, owner);
      await settings(ui, { revised: true });
      assert.deepEqual(await history(ui, [green, green, red], ui === left ? earlier : undefined), final);
      await ui.expect("count", "0 pending");
    }
    if (audit) {
      await overflow(right);
      assert.deepEqual(await history(right, [green, green, red]), final);
    }
    await isolated(right);
    await lockDuringEdit(right);
    await unlock(right, other);
    await right.expect("count", "1 pending");
    await isolated(right);
    assert.deepEqual(await group(right, "events"), [
      { name: otherName, mode: "event", color: "yellow", star: "false", visible: true },
    ]);
    assert.deepEqual(await group(right, "daily"), []);
    await history(right, []);
  }), true);
  await quit();
  console.log("Indicators passed. Ten choices, offline edits, original meanings, independent favorites and isolated settings.");
}
