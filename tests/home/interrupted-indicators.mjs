import assert from "node:assert/strict";
import { capture, network, participants, pause } from "./daily-signal.mjs";
import { expectList, list } from "./day-correction.mjs";
import { checkNetwork, observe, rows, signIn, unlock } from "./home-sync.mjs";
import { change, group, sync } from "./indicators.mjs";
import { enroll, screen } from "./phone-pairing.mjs";
import { choose, record } from "./quick-capture.mjs";

export const interruptedHistory = fixture => interrupted(fixture, false);
export const interruptedUpload = fixture => interrupted(fixture, true);

// In the sender's disposable tab, simulate the key order that puts yellow
// last. Move both halves of each read together. Never change stored records.
function interrupt(account, index, fromPhone) {
  for (const method of ["getAllKeys", "getAll"]) {
    const read = IDBObjectStore.prototype[method];
    IDBObjectStore.prototype[method] = function (...args) {
      const request = read.apply(this, args);
      if (this.name === "records" && args[0]?.lower?.[2] === account)
        request.addEventListener("success", () => request.result.push(...request.result.splice(index, 1)));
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
  assert.ok(await ui.evaluate(`document.querySelector("#events .record-indicator:enabled")?.checkVisibility() &&
    document.querySelector("#events .edit-indicator").innerText === "Edit"`),
    "Successive edits must not disable recording or offer Resolve");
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
