import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { interrupt } from "../offline/interrupt.mjs";
import { checkNetwork, checkPublisher, observe, pairByScan, rows, signIn, unlock } from "./home-sync.mjs";
import { change, sync } from "./indicators.mjs";
import { enroll, screen } from "./phone-pairing.mjs";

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

async function hidden(ui) {
  await ui.accessible("button", "Skip for today");
  assert.ok(await ui.evaluate('!document.querySelector("#signal")?.textContent.trim()'));
  assert.doesNotMatch((await announcements(ui)).join(" "), /\b(green|yellow|red|unknown|provisional)\b/i);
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
    for (const name of [pause, yellow, red, second]) assert.equal(value.includes(name), names.includes(name));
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

export async function dailySignal({ desktop, phone: visit, quit, invitation, committed, audit }) {
  const phone = (phase, check) => visit(phase, async tab => {
    if (audit) await tab.page("Emulation.setDeviceMetricsOverride",
      { width: 320, height: 640, deviceScaleFactor: 2, mobile: true });
    await check(screen(tab));
  });
  const account = async username => ({
    username, code: await invitation(), password: "Aa1!" + random(), passphrase: random(),
  });
  // Keep the entire delayed-delivery example away from account midnight.
  const zone = new Date().getUTCHours() < 12 ? "Asia/Tokyo" : "America/New_York";
  const user = { ...await account("DailySignal"), zone }, other = await account("SignalDraft");
  const applicant = { ...user, passphrase: random() };
  audit?.local(applicant.passphrase, zone, pause, yellow, red, second);
  let draft;
  async function isolated(ui) {
    assert.ok(JSON.stringify(await rows(ui, other.account)) === draft, "Other account's pending edit changed");
    assert.equal(await committed(other.account), 0);
  }

  await desktop(tab => phone("first", async right => {
    const left = screen(tab);
    await enroll(left, user, audit);
    await change(left, pause, "green", "event");
    await change(left, yellow, "yellow", "daily");
    await change(left, red, "red", "event");
    await change(left, second, "red", "daily");
    await capture(left, red);
    await hidden(left);
    await enroll(right, other, audit);
    await right.enter("save");
    await right.expect("count", "1 pending");
    draft = JSON.stringify(await rows(right, other.account));
    await right.enter("lock");
    await right.wait("unlock");
    applicant.account = user.account;
    await pairByScan(left, right, user, applicant.passphrase, undefined, true, pause);
    await right.page("Network.enable");
    await network(right, true);
    await checkPublisher(right, false);
    await capture(right, pause);
    await hidden(right);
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
    await isolated(right);
  });
  await quit();

  await desktop(tab => phone("restart", async right => {
    const left = screen(tab);
    await checkNetwork(right, false);
    await unlock(right, applicant);
    await result(right, "●", "Green", [pause]);
    await network(right, false);
    await observe(right);
    await signIn(right, applicant);
    await sync(right);
    // The local queue is empty, but the desktop has yet to supply its earlier red.
    await result(right, "●", "Green", [pause]);
    await unlock(left, user);
    await hidden(left);
    await observe(left);
    await signIn(left, user);
    await sync(left);
    await result(left, "◆", "Red", [red], false);
    const total = await committed(user.account);
    for (const ui of [right, left, right]) {
      await sync(ui);
      await result(ui, "◆", "Red", [red], false);
      assert.equal(await ui.evaluate('document.querySelectorAll("#entries li").length'), 8);
      assert.equal(await committed(user.account), total);
    }
    await isolated(right);
    await right.enter("lock");
    await right.wait("unlock");
    assert.ok(!await right.visible("signal"));
    await unlock(right, other);
    await hidden(right);
    await right.expect("count", "1 pending");
  }));
  await quit();
  console.log("Daily signal passed. Hidden until skip, four offline results, late red, replay and isolated drafts.");
}
