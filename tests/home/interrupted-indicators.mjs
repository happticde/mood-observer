import assert from "node:assert/strict";
import { answer, capture, comparison, hidden, network, participants, pause, question, red, result } from "./daily-signal.mjs";
import { expectList, list } from "./day-correction.mjs";
import { checkNetwork, checkPublisher, observe, rows, signIn, unlock } from "./home-sync.mjs";
import { change, group, sync } from "./indicators.mjs";
import { enroll, screen } from "./phone-pairing.mjs";
import { choose, record } from "./quick-capture.mjs";

export const interruptedHistory = fixture => interrupted(fixture, false);
export const interruptedUpload = fixture => interrupted(fixture, true);

// Simulate key order in the sender's disposable tab only. Move keys and
// values together, leaving the encrypted records and operation IDs intact.
function interrupt(account, index, fromPhone, position = "last") {
  for (const method of ["getAllKeys", "getAll"]) {
    const read = IDBObjectStore.prototype[method];
    IDBObjectStore.prototype[method] = function (...args) {
      const request = read.apply(this, args);
      if (this.name === "records" && args[0]?.lower?.[2] === account)
        request.addEventListener("success", () => {
          const [edit] = request.result.splice(index, 1);
          if (position === "first") request.result.unshift(edit);
          else request.result.push(edit);
        });
      return request;
    };
  }
  const send = window.fetch;
  let relays = 0;
  window.fetch = async (url, options) => {
    if (!fromPhone && url.endsWith("/relay") && ++relays === 3)
      throw Error("Interrupted after the summary and first batch");
    const reply = await send(url, options);
    if (fromPhone && reply.ok && url.endsWith("/revisions")) {
      window.fetch = send;
      throw Error("Lost first upload confirmation");
    }
    return reply;
  };
}

async function ready(ui, color) {
  assert.ok(await ui.evaluate(`document.querySelector("#events .record-indicator:enabled")?.checkVisibility()`),
    "Successive edits must not disable recording");
  await ui.enter("settings");
  await ui.enter("manage-indicators");
  assert.equal(await ui.evaluate('document.querySelector(".configured-indicator .edit-indicator").innerText'), "Edit",
    "Successive edits must not offer Resolve");
  await ui.enter("close-settings");
  assert.deepEqual(await group(ui, "events"), [
    { name: pause, mode: "event", color, star: "false", visible: true },
  ]);
}

async function interrupted(fixture, fromPhone) {
  const direction = fromPhone ? "Upload" : "History";
  const { phone, user, applicant, pair, isolated } = await participants(fixture, direction);
  const ids = async ui => (await rows(ui, user.account)).records.map(row => row.key.at(-1));
  const committed = () => fixture.committed(user.account);
  const first = new Intl.DateTimeFormat("sv-SE", { timeZone: user.zone }).format(Date.now());
  const earlier = fromPhone ? 1 : 13; // A, tap preference, 13 observations and C fill one history batch.
  let original, all, delivered, saved;

  async function partial(ui) {
    const expected = saved ? [...delivered, saved.id].sort() : delivered;
    assert.ok(JSON.stringify(await ids(ui)) === JSON.stringify(expected), "Expected red C without yellow B");
    await ready(ui, "green");
    await ui.wait("history-gap");
    await expectList(ui, saved ? [...original, saved] : original, saved ? [saved.id] : []);
  }

  async function checkPhone(right) {
    await right.expect("access", "Limited from " + first);
    await isolated(right);
  }

  await fixture.desktop(tab => phone("first", async right => {
    const left = screen(tab);
    await enroll(left, user, fixture.audit);
    await change(left, pause, "green", "event");
    await choose(left, "tap");
    for (let i = 0; i < earlier; ++i) {
      await capture(left, pause);
      await left.expect("count", (i + 3) + " pending");
    }
    original = await list(left);
    assert.equal(original.length, earlier);
    await pair(left, right);
    await ready(right, "green");
    await signIn(right, applicant);
    await right.wait("sync");
    await observe(left);
    const writer = fromPhone ? right : left, reader = fromPhone ? left : right;
    if (fromPhone) {
      await sync(left);
      await sync(right);
      await network(right, true);
    }
    const initial = await ids(writer);
    assert.equal(initial.length, earlier + 2);
    await change(writer, pause, "yellow", "event", pause);
    const yellow = (await ids(writer)).find(id => !initial.includes(id));
    assert.ok(yellow);
    await change(writer, pause, "red", "event", pause);
    all = await ids(writer);
    delivered = all.filter(id => id !== yellow);
    assert.equal(delivered.length, initial.length + 1);
    if (fromPhone) await network(right, false);
    await writer.evaluate(`(${interrupt})("${user.account}", ${all.indexOf(yellow)}, ${fromPhone})`);
    await writer.enter("sync");
    await writer.expect("setup-error", "Sync unconfirmed");
    assert.equal(await committed(), fromPhone ? initial.length + 1 : all.length);
    await network(writer, true);
    for (let i = 0; i < 2; ++i) {
      await sync(reader);
      await partial(reader);
    }
    await checkPhone(right);
  }));

  // Both Chrome processes have exited. Save in the gap and reopen offline
  // once more before allowing the missing edit to arrive.
  for (let visit = 0; visit < 2; ++visit) {
    await fixture.desktop(tab => phone("restart", async right => {
      const left = screen(tab);
      const writer = fromPhone ? right : left, reader = fromPhone ? left : right;
      for (const [ui, account] of [[left, user], [right, applicant]]) {
        await checkNetwork(ui, false);
        await unlock(ui, account);
      }
      await checkPhone(right);
      await ready(writer, "red");
      await writer.expect("count", (fromPhone ? 2 : 0) + " pending");
      await partial(reader);
      if (!visit) {
        const entry = await record(reader, user, !fromPhone, undefined, pause);
        saved = { ...entry, day: first };
        await partial(reader);
        await checkPhone(right);
        return;
      }
      for (const [ui, account] of [[left, user], [right, applicant]]) {
        await network(ui, false);
        await observe(ui);
        await signIn(ui, account);
        await ui.wait("sync");
      }
      for (const ui of [writer, reader, writer, reader]) await sync(ui);
      for (const ui of [left, right]) {
        await ready(ui, "red");
        await expectList(ui, [...original, saved]);
        assert.ok(JSON.stringify(await ids(ui)) === JSON.stringify([...all, saved.id].sort()),
          "Expected both devices to retain exactly the same operations");
        assert.ok(!await ui.visible("history-gap"));
      }
      assert.equal(await committed(), delivered.length + 2, "Unexpected resolution or duplicate upload");
      await checkPhone(right);
    }), true);
  }
  console.log(direction + " passed. Red before yellow, offline green capture, retry, convergence and isolated draft.");
}

export async function interruptedSelection(fixture) {
  const { phone, user, applicant, pair, isolated } = await participants(fixture, "DailyGap");
  const firstDay = new Intl.DateTimeFormat("sv-SE", { timeZone: user.zone }).format(Date.now());
  const ids = async ui => (await rows(ui, user.account)).records.map(row => row.key.at(-1));
  const committed = () => fixture.committed(user.account);
  let initial, green, clear, last, phoneEdits, decision, at;

  async function operations(ui, expected) {
    assert.ok(JSON.stringify(await ids(ui)) === JSON.stringify(expected.toSorted()), "Unexpected daily operations");
  }

  async function added(ui, save) {
    const before = await ids(ui);
    await save();
    const changes = (await ids(ui)).filter(id => !before.includes(id));
    assert.equal(changes.length, 1, "Expected exactly one new operation");
    return changes[0];
  }

  async function observations(ui, selected) {
    const entries = await ui.evaluate(`Array.from(document.querySelectorAll("#entries li"), row => ({
      id: row.dataset.operation, color: row.dataset.color, visible: row.checkVisibility()
    }))`);
    assert.ok(entries.length === (selected ? 2 : 1) && entries.every(row => row.visible) &&
      entries.some(row => row.id === green && row.color === "green") &&
      (!selected || entries.some(row => row.id === selected && row.color === "red")), "Wrong daily entries");
    assert.equal(await ui.evaluate('document.querySelector("#daily .record-indicator")?.getAttribute("aria-pressed")'),
      String(!!selected));
  }

  async function checkAnswer(ui, pending) {
    await comparison(ui, { device: "Desktop", impression: "● Green", signal: "● Green",
      reason: pause, provisional: true, at, zone: user.zone, pending });
  }

  await fixture.desktop(tab => phone("first", async right => {
    const left = screen(tab);
    await enroll(left, user, fixture.audit);
    await change(left, pause, "green", "event");
    await change(left, red, "red", "daily");
    await choose(left, "tap");
    green = await added(left, () => capture(left, pause));
    await pair(left, right);
    await signIn(right, applicant);
    await right.wait("sync");
    await observe(left);
    await sync(left);
    await sync(right);
    initial = await ids(left);
    assert.equal(initial.length, 4);
    await operations(right, initial);
    for (const ui of [left, right]) assert.ok(!await ui.visible("history-gap"));

    await network(right, true);
    await checkPublisher(right, false);
    const first = await added(right, () => capture(right, red));
    await observations(right, first);
    clear = await added(right, () => capture(right, red, true));
    await observations(right);
    last = await added(right, () => capture(right, red));
    await observations(right, last);
    phoneEdits = [...initial, first, clear, last].sort();
    await operations(right, phoneEdits);
    await network(right, false);
    await right.evaluate(`(${interrupt})("${user.account}", ${phoneEdits.indexOf(clear)}, true, "first")`);
    await right.enter("sync");
    await right.expect("setup-error", "Sync unconfirmed");
    await right.expect("count", "3 pending");
    assert.equal(await committed(), initial.length + 1);
    await network(right, true);
    for (let i = 0; i < 2; ++i) {
      await sync(left);
      await operations(left, [...initial, clear]);
      await observations(left);
      await hidden(left);
    }
    await isolated(right);
  }));

  async function reopen(check) {
    await fixture.desktop(tab => phone("restart", async right => {
      const left = screen(tab);
      for (const [ui, account] of [[left, user], [right, applicant]]) {
        await checkNetwork(ui, false);
        await unlock(ui, account);
      }
      await right.expect("access", "Limited from " + firstDay);
      await check(left, right);
      await isolated(right);
    }), true);
  }

  await reopen(async (left, right) => {
    await operations(left, [...initial, clear]);
    await right.expect("count", "3 pending");
    await left.enter("check-in");
    await question(left);
    decision = await added(left, () => answer(left, "green"));
    at = await left.evaluate('document.querySelector("#comparisons time").dateTime');
    await result(left, "●", "Green", [pause], true);
    await checkAnswer(left, true);
    await left.wait("history-gap");
  });

  async function complete(left, right) {
    for (const ui of [left, right]) {
      await operations(ui, [...phoneEdits, decision]);
      await ui.expect("count", "0 pending");
      await observations(ui, last);
      assert.ok(!await ui.visible("history-gap"));
      await result(ui, "◆", "Red", [red], false);
      await checkAnswer(ui, false);
    }
    assert.equal(await committed(), 8);
  }

  await reopen(async (left, right) => {
    await operations(left, [...initial, clear, decision]);
    await operations(right, phoneEdits);
    await result(left, "●", "Green", [pause], true);
    await checkAnswer(left, true);
    for (const [ui, account] of [[right, applicant], [left, user]]) {
      await network(ui, false);
      await observe(ui);
      await signIn(ui, account);
      await ui.wait("sync");
    }
    for (const ui of [right, left, right, left]) await sync(ui);
    await complete(left, right);
  });
  await reopen(complete);
  console.log("Daily deselection passed. Provisional green at check-in, live red after retry and offline restart.");
}
