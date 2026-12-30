import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inBrowser } from "../interop/chrome.mjs";
import { until } from "./controls.mjs";
import { preference, select } from "./daily-prompt.mjs";
import { capture, participants, pause, showDay } from "./daily-signal.mjs";
import { observe, rows, signIn, unlock } from "./home-sync.mjs";
import { change, sync } from "./indicators.mjs";
import { enroll, screen } from "./phone-pairing.mjs";
import { choose } from "./quick-capture.mjs";
import { backup, checkRestored, migrate } from "./restore.mjs";

// Keep the old page alive until both browsers have staged the next shell.
async function stage(ui) {
  await ui.evaluate("navigator.serviceWorker.ready.then(r => r.update()).then(() => true)");
  await until(() => ui.evaluate('navigator.serviceWorker.ready.then(r => r.waiting?.state === "installed")'),
    "Missing replacement offline shell");
}

async function entries(ui) {
  return ui.evaluate(`Array.from(document.querySelectorAll("#entries li"), row => {
    const time = row.querySelector("time");
    return { id: row.dataset.operation, name: row.dataset.name, at: time.dateTime,
      day: time.innerText.slice(0, 10), visible: time.checkVisibility() && row.innerText.includes(row.dataset.name),
      state: row.innerText.includes("Pending sync") ? "pending" :
        row.innerText.includes("On home server") ? "confirmed" : "unknown" };
  })`);
}

export async function rehearse(fixture, signal, browser = inBrowser) {
  const directory = mkdtempSync(join(tmpdir(), "mood-rehearsal-"));
  let diagnostics = "";
  const guard = operation => (...args) => {
    signal.throwIfAborted();
    return operation(...args);
  };
  const visit = guard((profile, run) => browser(join(directory, profile), fixture.origin, false,
    (evaluate, network, page) => run({ evaluate: guard(evaluate), page: guard(page) }),
    { pin: fixture.pin, readySelector: "#preparation[data-ready]", observe: data => { diagnostics += data; } }));
  try {
    await journey(fixture, visit);
    signal.throwIfAborted();
    fixture.inspect(diagnostics);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function journey(fixture, visit) {
  const { sql, stop, start, publish, session } = fixture;
  const committed = id => Number(sql(`SELECT count(*) FROM mood.revisions WHERE account_id = '${id}'`));
  const { user, applicant, other, phone, pair, isolated } = await participants({
    phone: (_, run) => visit("phone", run), committed, audit: fixture,
    invitation: () => sql("SELECT code FROM mood.issue_invitation()", "mood_admin"),
  }, "Rehearsal");
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: user.zone });
  const today = day.format(Date.now());
  let excluded, confirmed, unsent, pending, total, invalid, restore;

  async function compare(left, right, delivered = false) {
    for (const ui of [left, right]) {
      const limited = ui === right;
      await ui.expect("access", limited ? "Limited from " + today : "Full history");
      await preference(ui, "phone");
      assert.ok(!await ui.visible("prompt-handover"), "Lost the previous device's confirmation");
      const queued = limited && !delivered;
      await ui.expect("count", (queued ? 1 : 0) + " pending");
      const expected = [confirmed];
      if (!limited) expected.push(excluded);
      if (limited || delivered) expected.push({ ...unsent, state: queued ? "pending" : "confirmed" });
      const actual = await entries(ui);
      assert.ok(actual.length === expected.length && expected.every(row =>
        actual.filter(item => JSON.stringify(item) === JSON.stringify(row)).length === 1),
        "Expected each permitted break once with the original day, time and status");
      const { records, attempts } = await rows(ui, user.account);
      const stored = id => records.some(row => row.key.at(-1) === id);
      assert.equal(stored(excluded.id), !limited, "Changed access to earlier history");
      assert.equal(stored(unsent.id), limited || delivered, "Unexpected copy of the phone edit");
      assert.ok(queued ? JSON.stringify(attempts) === pending : !attempts.length, "Pending queue changed");
    }
    await isolated(right);
    assert.equal(committed(user.account), total + Number(delivered));
  }

  async function both(build, run) {
    await visit("desktop", tab => phone("first", async right => {
      const left = screen(tab);
      for (const ui of [left, right]) {
        await ui.expect("status", "Instance reachable");
        assert.equal(await ui.evaluate("document.documentElement.dataset.build"), build, "Wrong cached client");
      }
      await run(left, right);
    }));
  }

  async function replacement(build, left, right) {
    publish(build);
    for (const ui of [left, right]) await stage(ui);
  }

  await both("baseline", async (left, right) => {
    await enroll(left, user, fixture);
    await change(left, pause, "green", "event");
    await choose(left, "tap");
    const yesterday = Date.now() - 86400000;
    await showDay(left, { at: new Date(yesterday).toISOString() });
    await capture(left, pause);
    await showDay(left, { at: new Date().toISOString() });
    await pair(left, right);
    await signIn(right, applicant);
    await observe(left);
    await sync(left);
    await sync(right);
    await select(left, "desktop");
    await sync(left);
    await sync(right);
    await select(right, "phone");
    assert.ok((await right.text("prompt-handover")).includes("Desktop may still ask"));
    await sync(right);
    await sync(left);
    await sync(right);
    await capture(left, pause);
    await sync(left);
    await sync(right);
    const history = await entries(left);
    excluded = history.find(row => row.day === day.format(yesterday));
    confirmed = history.find(row => row.day === today);
    assert.ok([excluded, confirmed].every(row => row?.visible && row.name === pause && row.state === "confirmed"));
    total = committed(user.account);
    invalid = await session();
    stop();
    await right.enter("retry");
    await right.expect("status", "Service unavailable");
    await capture(right, pause);
    unsent = (await entries(right)).find(row => row.state === "pending");
    assert.ok(unsent?.visible && unsent.name === pause && unsent.day === today && unsent.id !== confirmed.id);
    const { attempts } = await rows(right, user.account);
    assert.ok(attempts.length === 1 && attempts[0].key.at(-1) === unsent.id);
    pending = JSON.stringify(attempts);
    await right.enter("sync");
    await right.expect("setup-error", "Sync unconfirmed");
    await right.accessible("alert");
    await compare(left, right);
    console.log("Baseline passed. Service unavailable, sync unconfirmed and both pending edits preserved.");

    restore = backup(fixture);
    restore("updated");
    console.log("Backup verified. Durable tables match and sessions and challenges are absent.");
    migrate(sql, "updated");
    await start("updated");
    await session(invalid);
    await replacement("updated", left, right);
  });

  async function reopen(left, right, delivered = false) {
    await unlock(left, user);
    await unlock(right, applicant);
    await compare(left, right, delivered);
  }

  await both("updated", async (left, right) => {
    await reopen(left, right);
    // Exercise a live reader on the updated service without uploading the phone queue.
    await observe(left);
    await signIn(left, user);
    await sync(left);
    await compare(left, right);
    const previous = await session();
    stop();
    console.log("Updated service and both updated shells passed. Original lists, prompt and queues intact.");
    restore("interrupted");
    migrate(sql, "interrupted");
    console.log("Interrupted migration rolled back on disconnect. The failed copy remains isolated.");
    restore("restored");
    await start("restored");
    await session(invalid);
    await session(previous);
    await replacement("baseline", left, right);
  });

  await both("baseline", async (left, right) => {
    await reopen(left, right);
    await checkRestored({ ...fixture, user, other, invalid });
    await compare(left, right);
    for (const [ui, account] of [[left, user], [right, applicant]]) {
      await observe(ui);
      await signIn(ui, account);
      await ui.wait(ui === left ? "send-history" : "receive-history");
    }
    for (const ui of [right, left, right, left]) await sync(ui);
    assert.equal(await right.evaluate("results.uploads"), 1);
    assert.equal(await left.evaluate("results.uploads"), 0);
    await compare(left, right, true);
  });
  await both("baseline", (left, right) => reopen(left, right, true));
  console.log("Rollback and fresh restore passed. Both old sessions rejected. One upload, two syncs each, " +
    "unique breaks after cold restart, limited history and separate draft intact.");
}
