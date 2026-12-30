import assert from "node:assert/strict";
import { preference, quiet, readyToRecord, select } from "./daily-prompt.mjs";
import { answer, capture, clock, comparison, network, participants, pause, question, red, result, showDay, undo }
  from "./daily-signal.mjs";
import { checkNetwork, checkPublisher, observe, rows, signIn, unlock } from "./home-sync.mjs";
import { change, sync } from "./indicators.mjs";
import { enroll, screen } from "./phone-pairing.mjs";
import { choose, record } from "./quick-capture.mjs";

export const phoneHandover = fixture => handover(fixture, "phone");
export const desktopHandover = fixture => handover(fixture, "desktop");

async function notice(ui, previous, local = false) {
  if (!previous) {
    assert.ok(!await ui.evaluate('!!document.querySelector("#prompt-handover")'), "Obsolete handover notice");
    return;
  }
  const name = previous === "phone" ? "Phone" : "Desktop";
  assert.ok(await ui.evaluate(`document.querySelector('#prompt-handover[role="status"]')?.checkVisibility()`),
    "Missing visible handover status");
  const text = await ui.text("prompt-handover");
  assert.ok(text.includes(name + " may still ask") && text.includes("sync"), "Wrong previous device or missing explanation");
  assert.equal(text.includes("Sync here first."), local, "Wrong sync order for the saved choice");
}

async function handover(fixture, target) {
  const mobile = target === "phone";
  const previous = mobile ? "desktop" : "phone";
  const { phone, user, applicant, pair, isolated, other } = await participants(fixture,
    mobile ? "ToPhone" : "ToDesktop");
  const { zone } = user;
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(Date.now());
  const day = 86400000, now = Math.floor(Date.now() / 60000) * 60000;
  const at = offset => new Date(now + day * offset).toISOString();
  const selected = mobile ? applicant : user, peer = mobile ? user : applicant;
  let excluded;

  await fixture.desktop(tab => phone("first", async right => {
    const left = screen(tab);
    await left.page("Emulation.setDeviceMetricsOverride",
      { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await enroll(left, user, fixture.audit);
    await change(left, pause, "green", "event");
    await change(left, red, "red", "event");
    await choose(left, "tap");
    await showDay(left, { at: at(-1) });
    await capture(left, pause);
    excluded = await left.evaluate('document.querySelector("#entries li").dataset.operation');
    await showDay(left, { at: at(0) });
    await pair(left, right);
    await signIn(right, applicant);
    await observe(left);
    await sync(left);
    await sync(right);
    await select(left, previous);
    const chosen = mobile ? right : left, old = mobile ? left : right;
    for (const ui of [left, right, left, right]) {
      await sync(ui);
      await preference(ui, previous);
      await (ui === old ? question : quiet)(ui);
    }
    await old.page("Network.enable");
    await network(old, true);
    await checkPublisher(old, false);
    await old.enter("lock");
    await old.wait("unlock");

    await showDay(chosen, { at: at(1) });
    await quiet(chosen);
    await chosen.evaluate(`{
      const input = document.getElementById("daily-prompt");
      input.closest("details").open = true;
      input.scrollIntoView({ block: "center", behavior: "instant" });
    }`);
    await select(chosen, target);
    await notice(chosen, previous, true);
    await chosen.page("Network.enable");
    for (const offline of [false, true]) {
      await network(chosen, offline);
      await checkPublisher(chosen, !offline);
      await readyToRecord(chosen);
      assert.ok(await chosen.evaluate(`(() => {
        const box = document.getElementById("prompt-handover").getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight;
      })()`), "Handover status outside the viewport");
      await record(chosen, selected, mobile, target + (offline ? " offline" : " online") + " during handover",
        pause, { scroll: false });
      await question(chosen);
    }
    await network(chosen, false);
    for (let i = 0; i < 2; ++i) {
      await sync(chosen);
      await notice(chosen, previous);
      await question(chosen);
    }
    await isolated(right);
  }));
  await fixture.quit();

  async function reopen(offset, check, last = false) {
    await fixture.desktop(tab => phone(last ? "restart" : "capture", async right => {
      const left = screen(tab);
      for (const [ui, account] of [[left, user], [right, applicant]]) {
        await checkNetwork(ui, false);
        await ui.evaluate(clock(now + offset * day) + "void 0");
        await notice(ui);
        await unlock(ui, account);
        await ui.expect("access", ui === left ? "Full history" : "Limited from " + today);
        assert.equal(await ui.evaluate('!!document.querySelector("#apply-zone")'), ui === left);
      }
      await check(mobile ? right : left, mobile ? left : right);
      for (const ui of [left, right]) {
        const { records } = await rows(ui, user.account);
        assert.equal(records.some(row => row.key.at(-1) === excluded), ui === left, "Pre-approval history changed");
      }
      await isolated(right);
    }), true);
    await fixture.quit();
  }

  async function reconnect(ui, account, loseReply = false) {
    await network(ui, false);
    await observe(ui, loseReply);
    await signIn(ui, account);
    await ui.wait("sync");
    await ui.wait(account === user ? "send-history" : "receive-history");
  }

  await reopen(1, async (chosen, old) => {
    await preference(chosen, target);
    await quiet(chosen);
    await notice(chosen, previous);
    await preference(old, previous);
    await question(old);
    // Nothing else is pending here. Lose the response to the committed
    // receipt and retry without creating another confirmation.
    await old.expect("count", "0 pending");
    const before = await fixture.committed(user.account);
    await reconnect(old, peer, true);
    await question(old);
    await old.enter("sync");
    await old.expect("setup-error", "Sync unconfirmed");
    await old.expect("count", "1 pending");
    await preference(old, target);
    await quiet(old);
    assert.equal(await fixture.committed(user.account), before + 1);
    await notice(chosen, previous);
    await sync(old);
    assert.equal(await fixture.committed(user.account), before + 1);
    await preference(old, target);
    await quiet(old);
    await notice(chosen, previous);
    await reconnect(chosen, selected);
    await notice(chosen, previous);
    await sync(chosen);
    await notice(chosen);

    // A skip already known here must survive a switch. Reverse that
    // switch before the other device has seen it, during a manual check.
    await old.enter("skip-today");
    await old.expect("save-result", "Check-in skipped for ");
    await select(old, previous, 2);
    await notice(old, target, true);
    await result(old, "●", "Green", [pause], false);
    await old.enter("check-in");
    await select(old, target, 3);
    await question(old);
    await old.expect("prompt-handover", (mobile ? "Phone" : "Desktop") + " may not ask yet");
    await sync(old);
    await question(old);
    await sync(chosen);
    await result(chosen, "●", "Green", [pause], false);
    await sync(old);
    await notice(old);
    await question(old);
  });

  const earlier = { device: "Phone", at: at(2), zone, impression: "▲ Yellow", signal: "● Green",
    reason: pause, provisional: false, pending: false };
  const later = { device: "Desktop", at: new Date(now + 2 * day + 30000).toISOString(), zone,
    impression: "● Green", signal: "◆ Red", reason: red, provisional: false, pending: false };
  async function both(ui, corrected) {
    await comparison(ui, later, earlier);
    if (corrected) await result(ui, "●", "Green", [pause], false);
    else await result(ui, "◆", "Red", [red], false);
    assert.ok(!await ui.visible("question"));
  }

  await reopen(2, async (chosen, old) => {
    await question(chosen);
    await notice(chosen);
    await quiet(old);
    await old.enter("check-in");
    const left = mobile ? old : chosen, right = mobile ? chosen : old;
    for (const [ui, sample, color] of [[right, earlier, "yellow"], [left, later, "green"]]) {
      await showDay(ui, sample);
      await capture(ui, sample.reason);
      await question(ui);
      await answer(ui, color);
      await comparison(ui, { ...sample, pending: true });
    }

    // The automatic answer syncs first. This reverses delivery order
    // between the two runs while keeping capture times and results fixed.
    const before = await fixture.committed(user.account);
    for (const [ui, account] of [[chosen, selected], [old, peer]]) {
      await reconnect(ui, account);
      await sync(ui);
    }
    for (const ui of [chosen, old]) {
      await sync(ui);
      await both(ui, false);
    }
    assert.equal(await fixture.committed(user.account), before + 4);
    await undo(left, red);
    for (const ui of [left, right]) {
      await sync(ui);
      await both(ui, true);
    }
    assert.equal(await fixture.committed(user.account), before + 5);
  });

  await reopen(2, async (chosen, old) => {
    for (const ui of [chosen, old]) {
      await preference(ui, target);
      await both(ui, true);
      await notice(ui);
    }
    // A prior receipt cannot clear a later switch to the same device.
    await reconnect(chosen, selected);
    await select(chosen, previous);
    await sync(chosen);
    await select(chosen, target);
    await both(chosen, true);
    // Reconnect in reverse order. The old device can only confirm the
    // intermediate choice, even though the new browser switched back.
    await reconnect(old, peer);
    await sync(old);
    await preference(old, previous);
    await sync(chosen);
    await notice(chosen, previous);
    await sync(old);
    await preference(old, target);
    await sync(chosen);
    await notice(chosen);
    await both(chosen, true);

    await select(old, "off");
    await notice(old, target, true);
    await sync(old);
    await notice(old, target);
    await sync(chosen);
    await preference(chosen, "off");
    await sync(old);
    await notice(old);
    await both(old, true);
  });

  await reopen(3, async (chosen, old) => {
    for (const ui of [chosen, old]) {
      await preference(ui, "off");
      await quiet(ui);
      await notice(ui);
      await ui.enter("check-in");
      await question(ui);
    }
    const right = mobile ? chosen : old;
    await right.enter("lock");
    await unlock(right, other);
    await quiet(right);
    await preference(right, "off");
    await notice(right);
    await right.expect("count", "1 pending");
  }, true);
  console.log("Prompt handover passed (to " + target + "). Offline switch, lost receipt reply, two comparisons, undo and disabling.");
}
