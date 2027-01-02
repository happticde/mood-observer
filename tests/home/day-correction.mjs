import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { interrupt } from "../offline/interrupt.mjs";
import { chooseAppearance, retained } from "./appearance.mjs";
import { checkNetwork, checkPublisher, observe, pairByScan, rows, signIn, unlock } from "./home-sync.mjs";
import { change, favorite, group, sync } from "./indicators.mjs";
import { enroll, screen } from "./phone-pairing.mjs";
import { choose, record } from "./quick-capture.mjs";
import { answer, comparison } from "./daily-signal.mjs";

const event = "Quiet pause", berlin = "Europe/Berlin", west = "America/New_York";
const random = () => randomBytes(24).toString("hex");
const network = (ui, offline) => ui.page("Network.emulateNetworkConditions", {
  offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
});
const button = id => `#entries li[data-operation="${id}"] .move`;

async function zone(ui, name) {
  await ui.enter("settings");
  await ui.evaluate('document.querySelector("#zone").closest("details").open = true');
  await ui.wait("zone");
  await ui.evaluate(`{
    const zone = document.getElementById("zone");
    zone.value = "${name}";
    zone.dispatchEvent(new Event("change", { bubbles: true }));
  }`);
  await ui.enter("apply-zone");
  await ui.expect("current-zone", name);
  await ui.expect("save-result", "Time zone saved locally.");
  await ui.enter("close-settings");
}

async function pendingChanges(ui, count) {
  const label = count === 0 ? "No pending changes" : count === 1 ? "1 change pending" : count + " changes pending";
  assert.equal(await ui.text("count"), count + " pending sync");
  await ui.accessible("button", "Sync options · " + count + " pending");
  await ui.syncMenu();
  assert.equal(await ui.evaluate('document.querySelector("#sync-actions strong").innerText'), label);
  await ui.enter("close-sync");
}

// The first relay carries the calendar summary. The next one carries entries.
async function loseRelayReply(ui, index) {
  await ui.evaluate(`window.relays = 0;
    window.fetch = (send => async (url, options) => {
      const reply = await send(url, options);
      if (reply.ok && url.endsWith("/relay") && ++relays === ${index}) {
        window.fetch = send;
        throw Error("Lost relay confirmation");
      }
      return reply;
    })(fetch); void 0`);
}

async function retryZone(ui, user) {
  await reopen(ui, user);
  await retained(ui, "dark");
  await ui.enter("settings");
  await ui.expect("current-zone", west);
  await ui.enter("close-settings");
  await pendingChanges(ui, 1);
  await network(ui, false);
  await observe(ui);
  await signIn(ui, user);
  await ui.checkSync();
  await pendingChanges(ui, 1);

  await loseRelayReply(ui, 1);
  await ui.syncAction();
  await ui.expect("setup-error", "Sync unconfirmed");
  assert.ok(await ui.evaluate("relays === 1 && results.uploads === 0"));
  await pendingChanges(ui, 1);
  await sync(ui);
  await pendingChanges(ui, 0);
  await sync(ui);
}

export async function list(ui) {
  await ui.allDays();
  return ui.evaluate(`Array.from(document.querySelectorAll("#entries li"), row => {
    const time = row.querySelector("time");
    return { id: row.dataset.operation, at: time.dateTime, day: time.innerText.slice(0, 10),
      move: row.querySelector(".move:enabled")?.innerText,
      restricted: row.innerText.includes("Request earlier history"),
      pending: row.innerText.includes("Pending sync"),
      visible: time.checkVisibility() && row.innerText.includes("${event} · green · event") &&
        (row.innerText.includes("On home server") || row.innerText.includes("Pending sync")) };
  })`);
}

export async function expectList(ui, expected, pending = []) {
  const actual = await list(ui);
  assert.ok(actual.length === expected.length && expected.every(item => actual.some(row =>
    row.id === item.id && row.day === item.day && row.at === item.at && row.visible &&
    row.pending === pending.includes(row.id))), "Wrong events, dates, instants or sync states in history");
  await ui.expect("count", pending.length + " pending");
  assert.ok(await ui.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Date controls overflow");
}

async function added(ui, act) {
  const before = new Set((await list(ui)).map(row => row.id));
  await act();
  const added = (await list(ui)).filter(row => !before.has(row.id));
  assert.ok(added.length === 1 && added[0].pending, "Expected exactly one new pending event version");
  return added[0];
}

// Vary the observation instant only. Keep the actual approval, session and idle clocks.
async function capture(ui, at, day) {
  await ui.evaluate(`window.RealDate = Date; window.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [${at}])); }
  }; void 0`);
  try {
    const record = () => ui.evaluate('document.querySelector("#events .record-indicator").click()');
    if (!day) {
      await record();
      await ui.expect("setup-error", "This day is outside your access.");
      assert.equal(await ui.text("save-result"), "");
      return;
    }
    const row = await added(ui, async () => {
      await record();
      await ui.expect("save-result", event + " saved locally.");
    });
    assert.equal(row.day, day);
    assert.equal(row.at, new Date(at).toISOString());
    return row;
  } finally { await ui.evaluate("window.Date = RealDate; delete window.RealDate"); }
}

async function move(ui, entry, day) {
  assert.equal((await list(ui)).find(item => item.id === entry.id)?.move, "Move to " + day);
  await ui.accessible("button", "Move to " + day);
  const moved = await added(ui, async () => {
    await ui.evaluate(`document.querySelector('${button(entry.id)}').click()`);
    await ui.expect("save-result", "Event moved to " + day);
  });
  assert.equal(moved.day, day);
  assert.equal(moved.at, entry.at);
  assert.ok(!moved.move && !moved.restricted);
  return moved;
}

async function reopen(ui, user) {
  await checkNetwork(ui, false);
  await unlock(ui, user);
}

async function retry(ui, user, committed, count) {
  await network(ui, false);
  await observe(ui, true);
  await signIn(ui, user);
  await ui.syncAction();
  await ui.expect("setup-error", "Sync unconfirmed");
  assert.equal(await committed(user.account), count + 1);
  await sync(ui);
  await sync(ui);
  assert.equal(await committed(user.account), count + 1, "Duplicate correction after retry");
}

// Change only the account clock in this open tab. Leave the session clock alone.
async function clock(ui, day, hour = 12) {
  const at = Date.parse(day) + hour * 3600000;
  await ui.evaluate(`window.RealDate ??= Date; window.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [${at}])); }
  }; document.dispatchEvent(new Event("visibilitychange"))`);
}

async function correctedSignals(left, right, first, next) {
  const red = "Overload";
  const saved = { device: "Desktop", impression: "▲ Yellow", signal: "● Green", reason: event,
    provisional: false, zone: west, at: new Date(Date.parse(next) + 3600000).toISOString() };
  async function expect(ui, day, color, name) {
    await ui.expect("signal-day", day);
    await ui.accessible("heading", color);
    const text = await ui.text("signal");
    assert.ok(text.includes(name) && !text.includes(name === red ? event : red),
      "Signal names the wrong determining indicator after a move");
    if (day === first) await comparison(ui, saved);
  }
  await network(left, true);
  await clock(left, next, 1);
  await change(left, red, "red", "event");
  const selected = await added(left, async () => {
    await left.evaluate(`document.querySelector('.indicator[data-name="${red}"] .record-indicator').click()`);
    await left.expect("save-result", red + " saved locally.");
  });
  assert.equal(selected.day, next);
  await left.enter("skip-today");
  await expect(left, next, "Red", red);
  const tomorrow = new Date(Date.parse(next) + 86400000).toISOString().slice(0, 10);
  await clock(left, tomorrow);
  await left.wait("skip-today");
  await left.expect("save-result", "Check-in skipped for " + next + ".");
  await clock(left, next, 1);
  await expect(left, next, "Red", red);

  // The account day changed without a reload. The same instant now falls on the first day.
  await zone(left, west);
  await left.wait("skip-today");
  assert.equal(await left.evaluate('document.getElementById("signal").textContent.trim()'), "");
  await left.enter("check-in");
  await answer(left, "yellow");
  await expect(left, first, "Green", event);
  const changed = await move(left, selected, first);
  await expect(left, first, "Red", red);
  await clock(left, next);
  await expect(left, next, "Green", event);

  await network(left, false);
  await sync(left);
  await sync(right);
  await sync(left);
  await sync(right);
  for (const ui of [left, right]) {
    await clock(ui, first);
    await expect(ui, first, "Red", red);
    await clock(ui, next);
    await expect(ui, next, "Green", event);
  }
  await zone(left, berlin);
  await move(left, changed, next);
  await sync(left);
  await sync(right);
  await sync(left);
  await sync(right);
  for (const ui of [left, right]) {
    await expect(ui, next, "Red", red);
    await clock(ui, first);
    await expect(ui, first, "Green", event);
    await clock(ui, tomorrow);
    await ui.wait("skip-today");
    assert.equal(await ui.evaluate('document.getElementById("signal").textContent.trim()'), "");
    // The clock advances after rendering the button, before the writer checks the day.
    const before = await ui.text("count");
    await ui.evaluate(`window.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [${Date.parse(tomorrow) + 36 * 3600000}])); }
    }; document.getElementById("skip-today").click()`);
    await ui.expect("setup-error", "The day or check-in has changed");
    assert.equal(await ui.text("count"), before);
    await clock(ui, tomorrow);
    await ui.wait("skip-today");
  }
  console.log("Both daily signals passed after offline correction, delivery, reversal and replay.");
}

async function currentSettings(ui, color) {
  assert.deepEqual(await group(ui, "events"), [
    { name: "Overload", mode: "event", color: "red", star: "true", visible: true },
    { name: event, mode: "event", color, star: "false", visible: true },
  ]);
  assert.equal(await ui.evaluate('document.querySelector("#activation").value'), "tap");
  assert.ok(await ui.evaluate('document.querySelectorAll("#events .record-indicator:enabled").length === 2'),
    "A sequential edit must not require conflict resolution");
}

export async function dayCorrection({ desktop, phone: visit, quit, invitation, committed, audit }) {
  const phone = (phase, check) => visit(phase, async tab => {
    if (audit) {
      await tab.page("Emulation.setDeviceMetricsOverride",
        { width: 320, height: 568, deviceScaleFactor: 2, mobile: true });
      await tab.page("Emulation.setTimezoneOverride", { timezoneId: "Pacific/Honolulu" });
    }
    await check(tab);
  });
  const account = async username => ({
    username, code: await invitation(), password: "Aa1!" + random(), passphrase: random(),
  });
  const user = { ...await account("Traveller"), zone: "Asia/Tokyo" }, other = await account("OtherDraft");
  const applicant = { ...user, passphrase: random() };
  audit?.local(user.zone, west, event, applicant.passphrase);
  let draft, first, next, prior, boundary, twin, selected, control, moved, hidden, baseline, returned, arrival;
  const ready = ui => ui.evaluate(`document.querySelectorAll('#events .indicator').length === 1 &&
    document.querySelector('#events .indicator[data-name="${event}"][data-color="green"] .record-indicator:enabled')
      ?.checkVisibility()`);
  async function isolated(ui) {
    await ui.expect("access", "Limited from " + first);
    assert.ok(JSON.stringify(await rows(ui, other.account)) === draft, "Other account's pending edit changed");
    assert.equal(await committed(other.account), 0);
  }

  await desktop(tab => phone("first", async mobile => {
    const left = screen(tab), right = screen(mobile);
    await enroll(left, user, audit);
    // The first version belongs to the approval day. Its replacement
    // belongs to the previous day and can only arrive as current settings.
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: user.zone }).format(Date.now());
    await clock(left, today, 1);
    await change(left, event, "red", "event");
    const definitions = async () => (await rows(left, user.account)).records.map(row => row.key.at(-1));
    const [red] = await definitions();
    await zone(left, west);
    await change(left, event, "green", "event", event);
    const green = (await definitions()).find(id => id !== red);
    assert.ok(red && green);
    await zone(left, user.zone);
    await left.evaluate("window.Date = RealDate; delete window.RealDate");
    await enroll(right, other, audit);
    await right.enter("save");
    await right.expect("count", "1 pending");
    draft = JSON.stringify(await rows(right, other.account));
    await right.enter("lock");
    await right.wait("unlock");
    applicant.account = user.account;
    await pairByScan(left, right, user, applicant.passphrase, undefined, true, event);
    first = (await right.text("access")).slice(-10);
    assert.equal(first, today);
    assert.ok(await ready(right), "Missing current event at pairing");
    const day = offset => new Date(Date.parse(first) + offset * 86400000).toISOString().slice(0, 10);
    next = day(1);
    prior = day(-1);
    await signIn(right, applicant);
    await right.checkSync();
    await observe(left);
    await zone(left, berlin);
    await sync(left);
    await sync(right);
    await right.expect("current-zone", berlin);
    const delivered = (await rows(right, user.account)).records.map(row => row.key.at(-1));
    assert.ok(delivered.includes(red) && !delivered.includes(green));
    assert.ok(await ready(right), "Pre-pairing history disabled the current event");
    assert.ok(!await right.evaluate('!!document.querySelector("#zone")'));
    await left.page("Network.enable");
    await network(left, true);
    await checkPublisher(left, false);
    await chooseAppearance(left, "dark");
    await pendingChanges(left, 0);
    await zone(left, west);
    await pendingChanges(left, 1);
    assert.equal((await rows(left, user.account)).attempts.length, 0);
    await sync(right);
    await right.expect("current-zone", berlin);
    await isolated(right);
  }));
  await quit();

  await desktop(tab => phone("capture", async mobile => {
    const left = screen(tab), right = screen(mobile);
    await retryZone(left, user);
    await reopen(right, applicant);
    await right.expect("current-zone", berlin);
    await isolated(right);
    const midnight = Date.parse(first), hour = 3600000;
    // 01:00 UTC is still the previous day in New York in both summer and winter.
    boundary = await capture(right, midnight + hour, first);
    selected = await capture(right, midnight + 25 * hour, next);
    twin = await capture(right, midnight + 25 * hour, next);
    if (audit) [selected, twin] = [twin, selected];
    await expectList(right, [boundary, selected, twin], [boundary.id, selected.id, twin.id]);
    await network(right, false);
    await observe(right);
    await signIn(right, applicant);
    await right.checkSync();
    await right.expect("current-zone", berlin);
    for (const ui of [right, right, left]) {
      await sync(ui);
      if (ui === left) await ui.enter("settings");
      await ui.expect("current-zone", west);
      if (ui === left) await ui.enter("close-settings");
      await expectList(ui, [boundary, selected, twin]);
    }
    console.log("Offline time zone passed through restart, sign-in, lost relay reply, retry and later phone sync.");
    const restricted = (await list(right)).find(row => row.id === boundary.id);
    assert.ok(restricted.restricted && !restricted.move, "Phone offered a move before its grant");
    await network(right, true);
    control = await capture(right, midnight + 25 * hour, first);
    const snapshot = async () => JSON.stringify([await list(right), await rows(right, user.account)]);
    const before = await snapshot();
    await capture(right, midnight + hour);
    assert.ok(await snapshot() === before, "Rejected day changed existing pending work");
    await network(right, false);
    await sync(right);
    await sync(left);
    baseline = await committed(user.account);
    await network(right, true);
    const original = await snapshot();
    assert.ok(await right.evaluate(`(${interrupt})("abort", '${button(selected.id)}')`));
    await right.expect("setup-error", "Save failed");
    assert.ok(await snapshot() === original, "Rolled back correction changed history or storage");
    moved = await move(right, selected, first);
    await expectList(right, [boundary, twin, control, moved], [moved.id]);
    await isolated(right);
  }), true);
  await quit();

  await desktop(tab => phone("capture", async mobile => {
    const left = screen(tab), right = screen(mobile);
    await reopen(right, applicant);
    assert.ok(await ready(right), "Offline restart lost the current event");
    console.log("Pre-pairing settings passed across the first day, sync, capture and offline restart.");
    const all = [boundary, twin, control, moved];
    await expectList(right, all, [moved.id]);
    await retry(right, applicant, committed, baseline);
    await unlock(left, user);
    await observe(left);
    await signIn(left, user);
    for (const ui of [left, left, right]) {
      await sync(ui);
      await expectList(ui, all);
    }
    await isolated(right);
    await network(right, true);
    await left.page("Network.enable");
    await network(left, true);
    hidden = await move(left, boundary, prior);
    await expectList(left, [hidden, twin, control, moved], [hidden.id]);
  }));
  await quit();

  await desktop(tab => phone("capture", async mobile => {
    const left = screen(tab), right = screen(mobile);
    await reopen(left, user);
    await reopen(right, applicant);
    const visible = [twin, control, moved];
    await expectList(left, [hidden, ...visible], [hidden.id]);
    await retry(left, user, committed, baseline + 1);
    await network(right, false);
    await observe(right);
    await signIn(right, applicant);
    for (let i = 0; i < 2; ++i) {
      await sync(right);
      await expectList(right, visible);
      await isolated(right);
      // The withdrawal keeps the operation ID. The direct model test
      // verifies its exact payload, without the hidden day or ancestry.
      assert.equal((await rows(right, user.account)).records.filter(row => row.key.at(-1) === hidden.id).length, 1);
      assert.ok(!await right.evaluate(`document.getElementById("entries").outerHTML.includes("${prior}")`),
        "Hidden date disclosed");
    }
    await zone(left, berlin);
    await pendingChanges(left, 1);
    await loseRelayReply(left, 2);
    await left.syncAction("send-history");
    await left.expect("setup-error", "Delivery unconfirmed");
    assert.equal(await left.evaluate("relays"), 2);
    await pendingChanges(left, 0);
    await sync(left);
    await sync(right);
    await right.expect("current-zone", berlin);
    await expectList(right, visible);
    assert.ok(await right.evaluate(`document.querySelector('${button(moved.id)}').closest("li")
      .querySelector("time").innerText.includes("Recorded ${next}")`), "Assigned day obscured the original date");
    for (const ui of [right, left]) await network(ui, true);
    returned = await move(right, moved, next);
    arrival = await move(left, hidden, first);
    await isolated(right);
  }), true);
  await quit();

  let earlier;
  await desktop(tab => phone("capture", async mobile => {
    const left = screen(tab), right = screen(mobile);
    await reopen(right, applicant);
    await reopen(left, user);
    await expectList(right, [twin, control, returned], [returned.id]);
    await expectList(left, [twin, control, moved, arrival], [arrival.id]);
    await retry(right, applicant, committed, baseline + 2);
    await retry(left, user, committed, baseline + 3);
    const final = [twin, control, returned, arrival];
    for (let i = 0; i < 2; ++i) {
      await sync(left);
      await sync(right);
      await expectList(left, final);
      await expectList(right, [twin, control, returned, { ...arrival, at: first }]);
      await isolated(right);
    }
    assert.ok(!(await list(right)).find(row => row.id === arrival.id).move, "Arrival exposes hidden history");
    assert.equal(await committed(user.account), baseline + 4);
    await correctedSignals(left, right, first, next);

    // Both browsers are now in Berlin. Only the new settings should cross
    // the phone's fixed boundary when New York is still on the previous day.
    for (const ui of [left, right]) await clock(ui, first, 1);
    await zone(left, west);
    earlier = await added(left, async () => {
      await left.evaluate(`document.querySelector('.indicator[data-name="${event}"] .record-indicator').click()`);
      await left.expect("save-result", event + " saved locally.");
    });
    assert.equal(earlier.day, prior);
    await pendingChanges(left, 2);
    await change(left, event, "red", "event", event);
    await favorite(left, "Overload");
    await choose(left, "tap");
    for (const ui of [left, right, left, right]) await sync(ui);
    await right.expect("current-zone", west);
    for (const ui of [left, right]) await currentSettings(ui, "red");
    await isolated(right);
  }), true);
  await quit();

  await desktop(tab => phone("restart", async mobile => {
    const left = screen(tab), right = screen(mobile);
    for (const [ui, account] of [[left, user], [right, applicant]]) {
      await clock(ui, first);
      await reopen(ui, account);
      await currentSettings(ui, "red");
      await network(ui, false);
      await observe(ui);
      await signIn(ui, account);
      await ui.checkSync();
    }
    // A missing red version would make this later edit conflict with green.
    await change(left, event, "yellow", "event", event);
    for (const ui of [left, right, left, right]) await sync(ui);
    for (const ui of [left, right]) {
      await currentSettings(ui, "yellow");
      assert.ok((await list(ui)).some(row => row.id === twin.id && row.visible && row.day === next),
        "Current settings changed a previous green break");
    }
    assert.ok((await list(left)).some(row => row.id === earlier.id && row.day === prior && row.visible && !row.pending),
      "Desktop lost the confirmed green break from the previous day");
    assert.ok(!(await list(right)).some(row => row.id === earlier.id));
    assert.ok(!(await rows(right, user.account)).records.some(row => row.key.at(-1) === earlier.id));
    if (audit) await right.page("Emulation.setTouchEmulationEnabled", { enabled: true });
    const saved = await record(right, applicant, true, undefined, event);
    assert.equal(await right.evaluate(`document.querySelector('#entries li[data-operation="${saved.id}"]').dataset.color`),
      "yellow");
    await isolated(right);
  }), true);
  await quit();
  console.log("Current settings passed across the first day, offline restart, sequential edit and one tap.");
  console.log("Day correction passed. Fixed grant, both directions, offline restarts, limited views and isolated retries.");
}
