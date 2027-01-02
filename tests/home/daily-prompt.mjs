import assert from "node:assert/strict";
import { interrupt } from "../offline/interrupt.mjs";
import { answer, capture, clock, comparison, hidden, network, participants, question, red, result, showDay }
  from "./daily-signal.mjs";
import { checkNetwork, checkPublisher, observe, rows, signIn, unlock } from "./home-sync.mjs";
import { change, favorite, sync } from "./indicators.mjs";
import { enroll, screen } from "./phone-pairing.mjs";
import { choose, record } from "./quick-capture.mjs";
import { chooseAppearance, retained, signalViews, visualStates } from "./appearance.mjs";

export const phonePrompt = fixture => dailyPrompt(fixture, "phone");
export const desktopPrompt = fixture => dailyPrompt(fixture, "desktop");
const pause = "Short break";

export { preference, quiet, readyToRecord, select };

async function quiet(ui) {
  await ui.wait("check-in");
  assert.ok(!await ui.visible("question"), "Unexpected automatic question");
  await hidden(ui);
}

async function readyToRecord(ui) {
  await question(ui);
  const missing = await ui.evaluate(`["#question", "#answer-green", "#answer-yellow", "#answer-red",
    "#skip-today", "#events .record-indicator"].filter(selector => {
    const node = document.querySelector(selector);
    const rect = node.getBoundingClientRect();
    return rect.top < 0 || rect.bottom > innerHeight ||
      !node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  })`);
  assert.deepEqual(missing, [], "Prompt and first break must be usable without scrolling");
}

async function preference(ui, expected) {
  assert.equal(await ui.evaluate('document.querySelector("#daily-prompt")?.value'), expected,
    "Wrong daily prompt device");
}

async function select(ui, target, pending = 1) {
  await ui.enter("settings");
  await ui.wait("daily-prompt");
  await ui.evaluate(`{
    const input = document.getElementById("daily-prompt");
    input.value = "${target}";
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }`);
  await ui.expect("count", pending + " pending");
  await preference(ui, target);
  assert.ok(await ui.evaluate('document.querySelector("dialog[open] #daily-prompt")?.checkVisibility()'));
  const warning = await ui.evaluate(`(() => {
    const notice = document.querySelector("dialog[open] #prompt-handover");
    return notice?.checkVisibility() ? notice.innerText : "";
  })()`);
  await ui.enter("close-settings");
  assert.equal(warning, await ui.evaluate('document.getElementById("prompt-handover")?.innerText ?? ""'),
    "Show the same handover warning in Settings and on Today");
}

async function dailyPrompt(fixture, target) {
  const mobile = target === "phone";
  const device = mobile ? "Phone" : "Desktop";
  const { phone, user, applicant, other, pair, isolated } = await participants(fixture, device + "Prompt");
  const { zone } = user;
  const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone: zone });
  const today = calendar.format(Date.now());
  let midnight = Date.parse(today);
  while (calendar.format(midnight) <= today) midnight += 3600000;
  assert.equal(calendar.format(midnight - 1), today);
  const saved = { at: new Date(midnight).toISOString(), zone, device, impression: "▲ Yellow", signal: "● Green",
    reason: pause, provisional: false };
  const selected = mobile ? applicant : user, peer = mobile ? user : applicant;

  await fixture.desktop(tab => phone("first", async right => {
    const left = screen(tab);
    await enroll(left, user, fixture.audit);
    for (const name of ["Walk", "Stretch", "Restless", "Time pressure", red, pause])
      await change(left, name, name === red ? "red" : ["Restless", "Time pressure"].includes(name) ? "yellow" : "green", "event");
    for (const name of ["Slept well", "Lunch break", "Overtime", "Headache"])
      await change(left, name, name === "Headache" ? "red" : "green", "daily");
    await favorite(left, pause);
    await choose(left, "tap");
    await pair(left, right, pause);
    await signIn(right, applicant);
    await observe(left);
    for (const ui of [left, right]) {
      await sync(ui);
      await preference(ui, "off");
      await quiet(ui);
    }
    if (fixture.audit) {
      const before = JSON.stringify(await rows(left, user.account));
      await left.enter("settings");
      assert.ok(await left.evaluate(`(${interrupt})("quota", "#daily-prompt", "desktop")`));
      await left.expect("setup-error", "Storage full");
      await left.enter("close-settings");
      assert.ok(JSON.stringify(await rows(left, user.account)) === before, "Failed preference changed storage");
      await preference(left, "off");
      await quiet(left);
    }
    await select(left, target);
    await (mobile ? quiet : question)(left);
    await quiet(right);
    const chosen = mobile ? right : left;
    for (const ui of [left, right, left, right]) {
      await sync(ui);
      await preference(ui, target);
      await (ui === chosen ? question : quiet)(ui);
    }
    await record(chosen, selected, mobile, undefined, pause);
    await question(chosen);
    await sync(chosen);
    await question(chosen);
    await isolated(right);
  }));
  await fixture.quit();

  // Each cold visit starts with both browsers offline. Account midnight
  // falls inside a single UTC date in both test account zones.
  let checkAppearance = false;
  async function reopen(at, check, last = false) {
    await fixture.desktop(tab => phone(last ? "restart" : "capture", async right => {
      const left = screen(tab);
      for (const [ui, account] of [[left, user], [right, applicant]]) {
        await checkNetwork(ui, false);
        if (ui === left || fixture.audit)
          await ui.page("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
        if (ui === left) await ui.page("Emulation.setDeviceMetricsOverride",
          { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
        await ui.evaluate(clock(at) + "void 0");
        assert.ok(!await ui.visible("question"));
        if (checkAppearance) await retained(ui, ui === left ? "light" : "dark");
        await unlock(ui, account);
        await ui.expect("access", ui === left ? "Full history" : "Limited from " + today);
        await preference(ui, last ? "off" : target);
      }
      await check(mobile ? right : left, mobile ? left : right);
      await isolated(right);
    }), true);
    await fixture.quit();
  }

  await reopen(midnight - 1, async (chosen, away) => {
    for (const ui of [chosen, away]) {
      await ui.expect("count", "0 pending");
      await quiet(ui); // Unanswered on the first opening.
      await showDay(ui, saved);
      await quiet(ui); // Crossing midnight alone is not an opening.
    }
    if (!mobile && fixture.audit) {
      // Interrupt only the local offer marker. Keep manual access and
      // retry the first opening after the following cold restart.
      await chosen.enter("lock");
      const before = JSON.stringify(await rows(chosen, user.account));
      await chosen.evaluate(`{
        const store = IDBObjectStore.prototype, put = store.put;
        store.put = function (...args) {
          const request = put.apply(this, args);
          if (this.name === "vaults") {
            store.put = put;
            request.addEventListener("success", () => this.transaction.abort());
          }
          return request;
        };
        void 0;
      }`);
      await unlock(chosen, user);
      await chosen.expect("prompt-warning", "Could not save");
      await quiet(chosen);
      await chosen.enter("check-in");
      await question(chosen);
      assert.ok(JSON.stringify(await rows(chosen, user.account)) === before, "Interrupted offer changed storage");
    }
    // Read the second account while the first one's preference is active.
    const right = mobile ? chosen : away;
    await right.enter("lock");
    await unlock(right, other);
    await preference(right, "off");
    await quiet(right);
    await right.expect("count", "1 pending");
  });
  await reopen(midnight, async (chosen, away) => {
    await question(chosen);
    await quiet(away);
    const first = '#events .indicator:first-child';
    assert.ok(await chosen.evaluate(`document.querySelector('${first}[data-favorite="true"][data-name="Short break"]')
      ?.checkVisibility() && !document.querySelector('${first} .repeat')`), "Expected today's favorite with no prior count");
    for (const offline of [false, true]) {
      await network(chosen, offline);
      await checkPublisher(chosen, !offline);
      await readyToRecord(chosen);
      await record(chosen, selected, mobile, target + (offline ? " offline" : " online") + " during daily prompt",
        pause, { scroll: false });
      await question(chosen);
      assert.equal(await chosen.evaluate(`document.querySelector('${first} .repeat')?.innerText`), offline ? "2" : "1");
    }
    await chosen.expect("count", "2 pending");
    if (mobile) {
      const before = JSON.stringify(await rows(chosen, user.account));
      const entries = await chosen.text("entries");
      assert.equal(await chosen.evaluate('document.querySelector(".hero time").dateTime'), calendar.format(midnight));
      if (fixture.audit) await visualStates(chosen, "today");
      await chooseAppearance(chosen, "dark");
      await chooseAppearance(away, "light");
      checkAppearance = true;
      await question(chosen);
      assert.equal(await chosen.evaluate('document.querySelector(".hero time").dateTime'), calendar.format(midnight));
      await chosen.expect("count", "2 pending");
      assert.equal(await chosen.text("entries"), entries);
      assert.ok(JSON.stringify(await rows(chosen, user.account)) === before, "Appearance changed local data");
    }
    await answer(chosen, "yellow");
    await chosen.expect("count", "3 pending");
    await result(chosen, "●", "Green", [pause], false);
    await comparison(chosen, { ...saved, pending: true });
    await quiet(away);
  });
  await reopen(midnight, async (chosen, away) => {
    await comparison(chosen, { ...saved, pending: true });
    await quiet(away);
    await away.enter("check-in");
    await question(away);
    for (const [ui, account] of [[chosen, selected], [away, peer]]) {
      await network(ui, false);
      await observe(ui);
      await signIn(ui, account);
      await sync(ui);
    }
    // The chosen device's answer arrives while the peer asks manually.
    await question(away, "Close");
    await away.enter("skip-today");
    await away.expect("count", "0 pending");
    for (const ui of [chosen, away]) {
      await sync(ui);
      await comparison(ui, { ...saved, pending: false });
      await result(ui, "●", "Green", [pause], false);
      assert.equal(await ui.text("entry-count"), "2");
      await ui.allDays();
      assert.equal(await ui.evaluate('document.querySelectorAll("#entries li").length'), 3);
      if (mobile) await retained(ui, ui === chosen ? "dark" : "light");
    }
  });
  // Use noon so even a 25-hour account day has ended.
  const tomorrow = midnight + 36 * 3600000;
  await reopen(tomorrow, async (chosen, away) => {
    await question(chosen);
    await quiet(away);
    await chosen.enter("skip-today");
    await chosen.expect("save-result", "Check-in skipped for ");
    await chosen.expect("count", "1 pending");
  });
  await reopen(tomorrow, async (chosen, away) => {
    await result(chosen, "?", "Unknown", [], false);
    assert.ok(!await chosen.visible("comparisons"));
    await quiet(away);
    for (const [ui, account] of [[chosen, selected], [away, peer]]) {
      await network(ui, false);
      await observe(ui);
      await signIn(ui, account);
      await sync(ui);
      await result(ui, "?", "Unknown", [], false);
      assert.ok(!await ui.visible("comparisons"));
    }
  });
  // Unlike an open manual check, an automatic prompt closes as soon
  // as the browser receives today's explicit decision from its peer.
  await reopen(tomorrow + 86400000, async (chosen, away) => {
    await question(chosen);
    await quiet(away);
    await away.enter("skip-today");
    await away.expect("count", "1 pending");
    for (const [ui, account] of [[away, peer], [chosen, selected]]) {
      await network(ui, false);
      await observe(ui);
      await signIn(ui, account);
      await ui.checkSync();
      if (ui === chosen) await question(ui);
      await sync(ui);
      await result(ui, "?", "Unknown", [], false);
      assert.ok(!await ui.visible("comparisons"));
    }
  });
  let later = tomorrow + 2 * 86400000;
  let expectedEntries = 3;
  if (!mobile && fixture.audit) {
    // Repeat the same offline observations on two days. Only the answer
    // creates a comparison, and neither choice changes the live signal.
    const observations = [red, pause, pause, pause];
    for (const state of ["answered", "skipped"]) {
      const sample = { at: new Date(later).toISOString(), zone, device, impression: "● Green",
        signal: "◆ Red", reason: red, provisional: false, pending: true };
      await reopen(later, async chosen => {
        await question(chosen);
        for (const name of observations) {
          await capture(chosen, name);
          await question(chosen);
        }
        if (state === "skipped") {
          await chosen.enter("skip-today");
          await chosen.expect("save-result", "Check-in skipped for ");
          await result(chosen, "◆", "Red", [red], false);
          assert.ok(!await chosen.visible("comparisons"));
        }
      });
      if (state === "answered") await reopen(later, async chosen => {
        await quiet(chosen);
        await chosen.enter("check-in");
        await question(chosen);
        await answer(chosen, "green");
        await result(chosen, "◆", "Red", [red], false);
        await comparison(chosen, sample);
      });
      expectedEntries += observations.length;
      await reopen(later, async chosen => {
        assert.ok(!await chosen.visible("question"));
        await chosen.expect("entry-count", "4");
        await chosen.allDays();
        assert.equal(await chosen.evaluate('document.querySelectorAll("#entries li").length'), expectedEntries);
        await chosen.enter("all-days");
        await result(chosen, "◆", "Red", [red], false);
        if (state === "answered") await comparison(chosen, sample);
        else assert.ok(!await chosen.visible("comparisons"));
        await signalViews(chosen, state);
      });
      later += 86400000;
    }
    console.log("Matching offline days passed. One red and three green entries, green answer versus skip and cold restart.");
  }
  await reopen(later, async (chosen, away) => {
    await question(chosen);
    await quiet(away);
    for (const [ui, account] of [[chosen, selected], [away, peer]]) {
      await network(ui, false);
      await observe(ui);
      await signIn(ui, account);
      await ui.checkSync();
    }
    if (mobile) {
      // Simulate the account calendar falling behind the fixed phone grant.
      // The new preference must reach the phone, the earlier break must not.
      await showDay(away, { at: new Date(midnight - 36 * 3600000).toISOString() });
      await record(away, peer, false, undefined, pause);
      await sync(away);
    }
    await away.enter("check-in");
    await select(away, "off");
    await question(away);
    for (const ui of [away, chosen]) {
      await sync(ui);
      await preference(ui, "off");
    }
    await question(away);
    await quiet(chosen);
    await chosen.allDays();
    assert.equal(await chosen.evaluate('document.querySelectorAll("#entries li").length'), expectedEntries);
  });
  await reopen(later + 86400000, async (chosen, away) => {
    for (const ui of [chosen, away]) {
      await quiet(ui);
      await ui.enter("check-in");
      await question(ui);
    }
  }, true);
  console.log("Daily prompt passed (" + device + "). Account midnight, offline reopening, answer, skip and disabling.");
}
