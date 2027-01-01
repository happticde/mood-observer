import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { interrupt } from "../offline/interrupt.mjs";
import { checkNetwork, checkPublisher, observe, pairByScan, rows, signIn, unlock } from "./home-sync.mjs";
import { change, sync } from "./indicators.mjs";
import { enroll, screen } from "./phone-pairing.mjs";
import { choose, record } from "./quick-capture.mjs";
import { signalViews } from "./appearance.mjs";

export { answer, capture, clock, comparison, hidden, network, participants, pause, question, red, result, showDay, undo };

const pause = "Quiet pause", yellow = "Busy day", red = "Overload", second = "Interrupted rest";
const random = () => randomBytes(24).toString("hex");
const network = (ui, offline) => ui.page("Network.emulateNetworkConditions", {
  offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
});

// Inspect the accessible descendants of each live region. An announcement
// can differ from visible text, including in an ordinary save confirmation.
async function announcements(ui) {
  const { nodes } = await ui.page("Accessibility.getFullAXTree");
  const byId = new Map(nodes.map(node => [node.nodeId, node]));
  function content(node) {
    return [node.ignored ? "" : node.name?.value, ...node.childIds?.map(id => content(byId.get(id))) ?? []].join(" ");
  }
  return nodes.filter(node => node.properties?.some(p => p.name === "live" && p.value.value !== "off"))
    .map(content);
}

async function hidden(ui, action = "Skip for today") {
  await ui.accessible("button", action);
  assert.equal(await ui.text("skip-today"), action);
  assert.ok(await ui.evaluate('!document.querySelector("#signal")?.textContent.trim()'));
  assert.ok(!await ui.visible("comparisons"));
  const confirmation = await ui.text("save-result");
  assert.doesNotMatch([confirmation, ...await announcements(ui)].join(" "), /\b(green|yellow|red|unknown|provisional)\b/i);
}

async function question(ui, action) {
  await ui.expect("question", "How does today feel?");
  assert.deepEqual(await ui.evaluate(`Array.from(document.querySelectorAll(
    '.answers button:enabled:not([aria-pressed="true"])'), button =>
    button.querySelector('svg')?.checkVisibility() && button.innerText.trim())`),
    ["Green", "Yellow", "Red"], "Expected three labeled faces without a selection");
  await hidden(ui, action);
}

async function answer(ui, impression, competing) {
  const entries = () => ui.evaluate('Array.from(document.querySelectorAll("#entries li"), row => row.dataset.operation)');
  const before = await entries();
  if (competing) {
    // Both actions arrive before the first save can disable the buttons.
    await ui.evaluate(`document.getElementById("answer-${impression}").click();
      document.getElementById("answer-${competing}").click()`);
  } else await ui.enter("answer-" + impression);
  await ui.expect("save-result", "Check-in saved for ");
  assert.ok(!await ui.visible("check-in") && !await ui.visible("question"));
  assert.ok(JSON.stringify(await entries()) === JSON.stringify(before), "Answer changed observations");
}

async function comparison(ui, ...expected) {
  await ui.wait("comparisons");
  const items = await ui.evaluate(`Array.from(document.querySelectorAll("#comparisons li"), item => {
    const time = item.querySelector("time");
    const previous = item.previousElementSibling ?? document.querySelector("#signal");
    const summary = item.querySelector("summary");
    const reason = item.querySelector("details p");
    if (!summary?.checkVisibility() || reason?.checkVisibility()) return {};
    summary.click();
    const explanation = reason?.checkVisibility() && reason.innerText;
    summary.click();
    return { text: item.innerText, explanation, at: time?.dateTime,
      gap: item.getBoundingClientRect().top - previous.getBoundingClientRect().bottom,
      visible: item.checkVisibility() && time?.checkVisibility() && /\\d{1,2}:\\d{2}/.test(time.innerText) };
  })`);
  assert.equal(items.length, expected.length);
  for (const [i, { device, impression, signal, reason, provisional, at, zone, pending }] of expected.entries()) {
    const row = items[i];
    assert.ok(row.explanation, "Expected an expandable explanation for each saved result");
    assert.ok(row.visible, "Check-in or capture time hidden");
    assert.ok(row.text.includes(device), "Wrong check-in device or order");
    // At 2.625x Chrome reported a 0.000016 CSS px overlap for touching edges.
    assert.ok(row.gap >= -0.001, `Check-in rows overlap by ${-row.gap} CSS px`);
    assert.equal(row.at, at, "Original check-in instant or order changed");
    const includes = value => row.text.replace(/\s/g, "").includes(value.replace(/\s/g, ""));
    if (zone) {
      const time = await ui.evaluate(`new Date("${at}").toLocaleTimeString(undefined, { timeZone: "${zone}" })`);
      assert.ok(includes(time), "Wrong visible capture time");
    }
    if (pending !== undefined) assert.ok(row.text.includes(pending ? "Pending sync" : "On home server"));
    assert.ok(includes("My impression " + impression), "Wrong personal impression");
    assert.ok(includes("Result at check-in " + signal), "Wrong saved result");
    assert.ok(row.explanation.includes(reason), "Original explanation lost");
    for (const name of [pause, yellow, red, second, "Short break"])
      assert.equal(row.explanation.includes(name), name === reason);
    assert.equal(row.text.includes("Provisional"), provisional);
  }
}

// Keep sign-in and inactivity clocks running. Only the capture clock moves.
const clock = at => `window.RealDate ??= Date; window.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [${at}])); }
};`;

const showDay = (ui, { at }) => ui.evaluate(clock(Date.parse(at)) + 'document.dispatchEvent(new Event("visibilitychange"))');

async function newDay(ui, sample) {
  await showDay(ui, sample);
  await ui.wait("skip-today");
  assert.ok(!await ui.visible("question"));
  await hidden(ui);
  await ui.enter("check-in");
  await question(ui);
}

async function result(ui, symbol, color, names, provisional = true) {
  const text = await ui.text("signal");
  assert.ok(await ui.evaluate(`document.querySelector('#signal[role="status"][aria-atomic="true"] h2')
    ?.innerText.trim().replace(/\\s/g, "") === "${symbol}${color}" && document.documentElement.scrollWidth <= innerWidth`),
    "Missing visible symbol, color or atomic status, or layout overflow");
  const live = (await announcements(ui)).find(value => value.includes("Today’s signal"));
  assert.ok(live, "Missing accessible daily signal");
  for (const value of [text, live]) {
    assert.ok(value.includes(color));
    assert.equal(value.includes("Provisional"), provisional);
    for (const name of [pause, yellow, red, second, "Short break"]) assert.equal(value.includes(name), names.includes(name));
    if (!names.length) assert.ok(value.includes("No entries here for today."));
  }
  assert.ok(!await ui.visible("skip-today"));
}

async function capture(ui, name, remove = false) {
  await ui.evaluate(`document.querySelector('.indicator[data-name="${name}"] .record-indicator').click()`);
  await ui.expect("save-result", remove ? "Daily selection removed locally." : name + " saved locally.");
}

async function undo(ui, name) {
  await ui.evaluate(`document.querySelector('#entries li[data-name="${name}"] .undo').click()`);
  await ui.expect("save-result", "Event undone locally.");
}

async function participants({ phone: visit, invitation, committed, audit }, name) {
  const phone = (phase, check) => visit(phase, async tab => {
    if (audit) {
      await tab.page("Emulation.setDeviceMetricsOverride",
        { width: 320, height: 640, deviceScaleFactor: 2, mobile: true });
      await tab.page("Emulation.setTouchEmulationEnabled", { enabled: true });
    }
    await check(screen(tab));
  });
  const account = async username => ({
    username, code: await invitation(), password: "Aa1!" + random(), passphrase: random(),
  });
  // Keep the entire delayed-delivery example away from account midnight.
  const zone = new Date().getUTCHours() < 12 ? "Asia/Tokyo" : "America/New_York";
  const user = { ...await account(name), zone }, other = await account(name + "Draft");
  const applicant = { ...user, passphrase: random() };
  audit?.local(applicant.passphrase, zone, pause, yellow, red, second);
  let draft;
  async function isolated(ui) {
    assert.ok(JSON.stringify(await rows(ui, other.account)) === draft, "Other account's pending edit changed");
    assert.equal(await committed(other.account), 0);
  }
  async function pair(left, right, expected = pause, prepareOther) {
    await enroll(right, other, audit);
    await right.enter("save");
    await right.expect("count", "1 pending");
    if (prepareOther) await prepareOther(right);
    draft = JSON.stringify(await rows(right, other.account));
    await right.enter("lock");
    await right.wait("unlock");
    applicant.account = user.account;
    await pairByScan(left, right, user, applicant.passphrase, undefined, true, expected);
  }
  return { phone, user, applicant, other, pair, isolated };
}

export async function dailySignal(fixture) {
  const { desktop, quit, committed, audit } = fixture;
  const { phone, user, applicant, other, pair, isolated } = await participants(fixture, "DailySignal");
  const now = Date.now();
  const original = { device: "Phone", impression: "▲ Yellow", signal: "● Green",
    reason: pause, provisional: true, at: new Date(now).toISOString() };
  const difference = { device: "Desktop", impression: "● Green", signal: "◆ Red",
    reason: red, provisional: false, at: new Date(now + 86400000).toISOString() };
  const empty = { device: "Phone", impression: "◆ Red", signal: "? Unknown",
    reason: "No entries here for today.", provisional: false, at: new Date(now + 2 * 86400000).toISOString() };

  await desktop(tab => phone("first", async right => {
    const left = screen(tab);
    await enroll(left, user, audit);
    await change(left, pause, "green", "event");
    await change(left, yellow, "yellow", "daily");
    await change(left, red, "red", "event");
    await change(left, second, "red", "daily");
    await choose(left, "tap");
    await capture(left, red);
    await hidden(left);
    await pair(left, right);
    await right.page("Network.enable");
    await network(right, true);
    await checkPublisher(right, false);
    await right.accessible("button", "Check in");
    await right.enter("check-in");
    await question(right);
    await record(right, applicant, true, "phone offline during manual check-in", pause);
    await question(right);
    await isolated(right);
  }));
  await quit();

  await phone("capture", async right => {
    await checkNetwork(right, false);
    await unlock(right, applicant);
    await hidden(right);
    const before = JSON.stringify(await rows(right, user.account));
    assert.ok(await right.evaluate(`(${interrupt})("abort", "#skip-today")`));
    await right.expect("setup-error", "Save failed");
    assert.equal(await right.text("save-result"), "");
    assert.ok(JSON.stringify(await rows(right, user.account)) === before, "Aborted skip changed pending edits");
    await hidden(right);
    await undo(right, pause);
    await right.enter("skip-today");
    await right.expect("save-result", "Check-in skipped for ");
    await right.expect("count", "3 pending");
    assert.ok(!await right.visible("entries"));
    assert.ok(!await right.visible("comparisons"));
    await result(right, "?", "Unknown", []);
    for (let i = 0; i < 7; ++i) await capture(right, pause);
    assert.equal(await right.evaluate('document.querySelectorAll("#entries li").length'), 7);
    await result(right, "●", "Green", [pause]);
    await capture(right, yellow);
    await result(right, "▲", "Yellow", [yellow]);
    // Let an open, unlocked tab cross midnight without a navigation or write.
    const pressed = () => right.evaluate(`document.querySelector('.indicator[data-name="${yellow}"] .record-indicator')
      .getAttribute("aria-pressed")`);
    assert.equal(await pressed(), "true");
    await right.evaluate(`window.RealDate = Date; window.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [RealDate.now() + 86400000])); }
    }; void 0`);
    await right.wait("skip-today");
    await hidden(right);
    assert.equal(await pressed(), "false", "Yesterday’s selection is still checked");
    await right.evaluate("window.Date = RealDate; delete window.RealDate");
    await right.wait("signal-day");
    await result(right, "▲", "Yellow", [yellow]);
    assert.equal(await pressed(), "true");
    await capture(right, red);
    await capture(right, second);
    await result(right, "◆", "Red", [red, second]);
    await capture(right, second, true);
    await result(right, "◆", "Red", [red]);
    await undo(right, red);
    await result(right, "▲", "Yellow", [yellow]);
    await capture(right, yellow, true);
    await result(right, "●", "Green", [pause]);
    // A skip allows a later manual answer. Hide the result again while asking.
    await right.enter("check-in");
    await question(right, "Close");
    await right.evaluate(clock(now) + "void 0");
    await answer(right, "yellow");
    await result(right, "●", "Green", [pause]);
    await comparison(right, original);
    await isolated(right);
  });
  await quit();

  await desktop(tab => phone("capture", async right => {
    const left = screen(tab);
    await checkNetwork(right, false);
    await unlock(right, applicant);
    await result(right, "●", "Green", [pause]);
    await comparison(right, original);
    await network(right, false);
    await observe(right);
    await signIn(right, applicant);
    await sync(right);
    // The local queue is empty, but the desktop has yet to supply its earlier red.
    await result(right, "●", "Green", [pause]);
    await comparison(right, original);
    await unlock(left, user);
    await hidden(left);
    await left.enter("check-in");
    await question(left);
    await observe(left);
    await signIn(left, user);
    await question(left);
    await sync(left);
    // Today's decision arrived, but the local question must stay open.
    await question(left, "Close");
    const received = JSON.stringify(await rows(left, user.account));
    await left.enter("skip-today");
    await result(left, "◆", "Red", [red], false);
    await comparison(left, original);
    assert.ok(JSON.stringify(await rows(left, user.account)) === received, "Redundant skip changed storage");
    // With a decision already known, skipping closes the question without
    // a write. Cross midnight just before the click, ahead of the timer.
    await left.enter("check-in");
    await question(left, "Close");
    assert.ok(await left.evaluate(clock(now + 86400000) + `(async () => {
      document.getElementById("skip-today").click();
      await Promise.resolve();
      return !document.querySelector("#signal").textContent.trim() && !document.querySelector("#comparisons");
    })()`), "Dismissing a stale question revealed yesterday’s comparison");
    await hidden(left);
    assert.ok(JSON.stringify(await rows(left, user.account)) === received, "Stale dismissal wrote a decision");
    await showDay(left, original);
    const total = await committed(user.account);
    for (const ui of [right, left, right]) {
      await sync(ui);
      await result(ui, "◆", "Red", [red], false);
      await comparison(ui, original);
      assert.equal(await ui.evaluate('document.querySelectorAll("#entries li").length'), 8);
      assert.equal(await committed(user.account), total);
    }
    await left.page("Network.enable");
    await network(left, true);
    await network(right, true);
    await newDay(left, difference);
    await record(left, user, false, "desktop offline during manual check-in", red);
    await question(left);
    const before = JSON.stringify(await rows(left, user.account));
    assert.ok(await left.evaluate(`(${interrupt})("abort", "#answer-green")`));
    await left.expect("setup-error", "Save failed");
    assert.equal(await left.text("save-result"), "");
    assert.ok(JSON.stringify(await rows(left, user.account)) === before, "Aborted answer changed pending edits");
    await question(left);
    await answer(left, "green", "yellow");
    await left.expect("count", "2 pending");
    await result(left, "◆", "Red", [red], false);
    await comparison(left, difference);
    await undo(left, red);
    await result(left, "?", "Unknown", [], false);
    await comparison(left, difference);
    await newDay(right, empty);
    const saved = JSON.stringify(await rows(right, user.account));
    await right.evaluate(clock(now + 3 * 86400000) + 'document.getElementById("answer-red").click()');
    await right.expect("setup-error", "The day or check-in has changed");
    assert.ok(JSON.stringify(await rows(right, user.account)) === saved, "Stale answer changed pending edits");
    await right.evaluate('document.dispatchEvent(new Event("visibilitychange"))');
    await right.wait("check-in");
    await newDay(right, empty);
    await answer(right, "red");
    await result(right, "?", "Unknown", [], false);
    await comparison(right, empty);
    await capture(right, pause);
    await result(right, "●", "Green", [pause], false);
    await comparison(right, empty);
    // Neither later day has a skip. The answer alone reveals the result
    // on its peer, even if an observation has since been undone.
    await network(left, false);
    await network(right, false);
    await sync(left);
    await sync(right);
    await sync(left);
    await showDay(right, difference);
    await result(right, "?", "Unknown", [], false);
    await comparison(right, difference);
    await showDay(left, empty);
    await result(left, "●", "Green", [pause], false);
    await comparison(left, empty);
    await isolated(right);
  }));
  await quit();

  await desktop(tab => phone("restart", async right => {
    const left = screen(tab);
    for (const [ui, account] of [[left, user], [right, applicant]]) {
      await checkNetwork(ui, false);
      await unlock(ui, account);
      await result(ui, "◆", "Red", [red], false);
      await comparison(ui, original);
    }
    await showDay(left, difference);
    await result(left, "?", "Unknown", [], false);
    await comparison(left, difference);
    await showDay(right, empty);
    await result(right, "●", "Green", [pause], false);
    await comparison(right, empty);
    await isolated(right);
    await right.enter("lock");
    await right.wait("unlock");
    assert.ok(!await right.visible("signal") && !await right.visible("comparisons"));
    await right.evaluate("window.Date = RealDate; delete window.RealDate");
    await unlock(right, other);
    await hidden(right);
    await right.expect("count", "1 pending");
  }), true);
  await quit();
  console.log("Daily signal passed. Hidden until skip, four offline results, late red, replay and isolated drafts.");
  console.log("Manual check-in passed. Interrupted and stale answers, open check across sync, frozen comparisons and cold restart.");
}

// Each order needs a fresh grant so the phone sees a provisional result
// before either writer has supplied today's history.
export const desktopFirst = fixture => independentChecks(fixture, false);
export const phoneFirst = fixture => independentChecks(fixture, true);

async function independentChecks(fixture, mobileFirst) {
  const { desktop, quit, committed, audit } = fixture;
  const name = mobileFirst ? "PhoneFirst" : "DesktopFirst";
  const { phone, user, applicant, other, pair, isolated } = await participants(fixture, name);
  const zone = user.zone;
  const minute = Math.floor(Date.now() / 60000) * 60000;
  const at = offset => new Date(minute + offset).toISOString();
  const earlier = { device: "Phone", at: at(0), zone, impression: "▲ Yellow", signal: "● Green",
    reason: pause, provisional: true, pending: false };
  const later = { device: "Desktop", at: at(30000), zone, impression: "● Green", signal: "◆ Red",
    reason: red, provisional: false, pending: false };
  const otherDay = { at: at(2 * 86400000) };
  const operations = async ui => (await rows(ui, user.account)).records.map(row => row.key.at(-1));
  async function saveAnswer(ui, color) {
    const before = await operations(ui);
    await answer(ui, color);
    const added = (await operations(ui)).filter(id => !before.includes(id));
    assert.equal(added.length, 1);
    return added[0];
  }
  let excluded, lost, total;
  await desktop(tab => phone("first", async right => {
    const left = screen(tab);
    await enroll(left, user, audit);
    await change(left, pause, "green", "event");
    await change(left, red, "red", "event");
    await choose(left, "tap");
    await newDay(left, { at: at(-86400000) });
    excluded = await saveAnswer(left, "red");
    await showDay(left, later);
    await hidden(left);
    await pair(left, right, pause, async ui => {
      // This separate account has a pending break and a skip on a different day.
      await showDay(ui, otherDay);
      await ui.enter("skip-today");
      await ui.expect("count", "2 pending");
      await result(ui, "?", "Unknown", [], false);
      await ui.evaluate("window.Date = RealDate; delete window.RealDate");
    });
    for (const ui of [left, right]) {
      await ui.page("Network.enable");
      await network(ui, true);
      await checkPublisher(ui, false);
    }
    for (const [ui, sample, color] of [[right, earlier, "yellow"], [left, later, "green"]]) {
      await showDay(ui, sample);
      await capture(ui, sample.reason);
      await hidden(ui);
      await ui.enter("check-in");
      await question(ui);
      const id = await saveAnswer(ui, color);
      if (mobileFirst === (ui === right)) lost = id;
      await comparison(ui, { ...sample, pending: true });
    }
    await isolated(right);
    total = (await operations(left)).length + (await operations(right)).length;
    assert.equal(await committed(user.account), 0);
  }));
  await quit();

  // Close the other browser for each visit. Restart offline even when
  // the previous session lost a reply after the server committed.
  async function visit(who, check, last = false) {
    async function open(ui) {
      await checkNetwork(ui, false);
      await unlock(ui, who);
      if (who === applicant) await isolated(ui);
      await check(ui);
      if (who === applicant) {
        await isolated(ui);
        assert.ok(!(await operations(ui)).includes(excluded), "Pre-grant comparison reached the phone");
      }
    }
    if (who === user) return desktop(tab => open(screen(tab)), true);
    await phone(last ? "restart" : "capture", open);
    await quit();
  }
  const order = mobileFirst ? [applicant, user] : [user, applicant];
  const original = who => ({ ...(who === user ? later : earlier), pending: true });
  async function reconnect(ui, who) {
    await network(ui, false);
    await observe(ui);
    await signIn(ui, who);
    await ui.checkSync();
  }
  await visit(order[0], async ui => {
    await comparison(ui, original(order[0]));
    await reconnect(ui, order[0]);
    // Queue order depends on random operation IDs. Drop only the check-in receipt.
    await ui.evaluate(`window.fetch = (send => async (url, options) => {
      const reply = await send(url, options);
      if (reply.ok && url.endsWith("/revisions") && JSON.parse(options.body).record[9] === "${lost}") {
        results.lostCheckIn = true;
        throw Error("Lost check-in confirmation");
      }
      return reply;
    })(fetch); void 0`);
    await ui.syncAction();
    await ui.expect("setup-error", "Sync unconfirmed");
    assert.equal(await ui.evaluate("results.lostCheckIn"), true, "Wrong upload interrupted");
    const uploads = await ui.evaluate("results.uploads");
    assert.ok(uploads > 0);
    assert.equal(await committed(user.account), uploads);
    await comparison(ui, original(order[0]));
  });

  async function both(ui, corrected) {
    await comparison(ui, later, earlier);
    if (corrected) await result(ui, "●", "Green", [pause], false);
    else await result(ui, "◆", "Red", [red], false);
    const names = await ui.evaluate('Array.from(document.querySelectorAll("#entries li"), row => row.dataset.name)');
    assert.deepEqual(names.sort(), corrected ? [pause] : [red, pause].sort());
    await ui.expect("count", "0 pending");
    assert.ok(!await ui.visible("check-in"));
    assert.equal(await committed(user.account), total + Number(corrected));
  }
  for (const round of [1, 2]) {
    for (const who of order) await visit(who, async ui => {
      if (round === 1) await comparison(ui, original(who));
      await reconnect(ui, who);
      await sync(ui);
      if (round === 2) await both(ui, false);
      if (audit && !mobileFirst && round === 2 && who === user) await signalViews(ui, "comparisons");
    });
  }
  for (const who of [user, applicant]) await visit(who, async ui => {
    await comparison(ui, later, earlier);
    if (who === user) {
      await undo(ui, red);
      await ui.expect("count", "1 pending");
      await ui.expect("entry-count", "1");
      assert.deepEqual(await ui.evaluate(`Array.from(document.querySelectorAll("#entries li"), row =>
        [row.dataset.name, row.querySelector(".state").innerText.trim()])`), [[pause, "On home server"]]);
      await result(ui, "●", "Green", [pause], false);
      await comparison(ui, later, earlier);
    }
    await reconnect(ui, who);
    await sync(ui);
    await sync(ui);
    await both(ui, true);
  });
  for (const who of order) await visit(who, async ui => {
    await both(ui, true);
    await showDay(ui, { at: at(86400000) });
    await hidden(ui);
    await showDay(ui, { at: at(-86400000) });
    if (who === user) {
      await comparison(ui, { device: "Desktop", at: at(-86400000), zone, impression: "◆ Red",
        signal: "? Unknown", reason: "No entries here for today.", provisional: false, pending: false });
    } else {
      assert.ok(!await ui.visible("signal") && !await ui.visible("comparisons"));
      await ui.enter("lock");
      await ui.wait("unlock");
      await ui.evaluate("window.Date = RealDate; delete window.RealDate");
      await unlock(ui, other);
      await hidden(ui);
      await ui.expect("count", "2 pending");
      await showDay(ui, otherDay);
      await result(ui, "?", "Unknown", [], false);
      assert.ok(!await ui.visible("comparisons"));
    }
  }, true);
  console.log("Independent impressions passed (" + name + "). Lost answer reply, retry, undo, cold restart and limited history.");
}
