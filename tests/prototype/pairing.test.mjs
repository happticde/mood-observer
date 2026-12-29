import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { pairingExample } from "./pair-server.mjs";

function fixture() {
  let time = Date.parse("2026-03-31T12:00Z");
  const step = pairingExample(() => time);
  const desk = randomUUID(), phone = randomUUID();
  const { id } = step("invite", desk);
  return {
    desktop: action => step(action, desk, id),
    mobile: action => step(action, phone, id),
    stranger: action => step(action, randomUUID(), id),
    expire() { time += 600_000; },
  };
}

test("one scan and one local password still need a separate desktop decision", () => {
  const { desktop, mobile, stranger } = fixture();
  assert.equal(desktop("approve").stage, "stopped");
  assert.equal(mobile("scan").stage, "password");
  assert.equal(stranger("scan").stage, "stopped");
  assert.equal(desktop("poll").stage, "scanned");
  const request = mobile("request");
  assert.equal(request.stage, "waiting");
  assert.equal(desktop("poll").match, request.match);
  assert.ok(request.match);
  for (const other of [mobile, stranger]) assert.equal(other("approve").stage, "stopped");
  assert.equal(mobile("poll").stage, "waiting");
  assert.equal(desktop("approve").stage, "sending");
  assert.equal(mobile("poll").stage, "paired");
  assert.equal(desktop("poll").stage, "paired");
  assert.equal(stranger("poll").stage, "stopped");
  assert.equal(stranger("scan").stage, "stopped");
});

test("expiry, cancellation and rejection leave the request unusable", () => {
  for (const reason of ["timeout", "phone", "desktop", "declined"]) {
    const { desktop, mobile, stranger, expire } = fixture();
    mobile("scan");
    mobile("request");
    if (reason === "timeout") expire();
    if (reason === "phone") mobile("cancel");
    if (reason === "desktop") desktop("cancel");
    if (reason === "declined") desktop("decline");
    for (const action of [desktop, mobile, stranger]) {
      assert.deepEqual(action("poll"), { stage: "stopped" });
      assert.deepEqual(action("approve"), { stage: "stopped" });
      assert.deepEqual(action("scan"), { stage: "stopped" });
    }
  }
});

test("a new code replaces the previous request and cannot cross desktop tabs", () => {
  const step = pairingExample(Date.now);
  const a = randomUUID(), b = randomUUID(), phone = randomUUID();
  const old = step("invite", a).id;
  const other = step("invite", b).id;
  step("scan", phone, old);
  const fresh = step("invite", a).id;
  assert.notEqual(fresh, old);
  assert.equal(step("request", phone, old).stage, "stopped");
  assert.equal(step("poll", b, other).stage, "invited");
  assert.equal(step("approve", b, fresh).stage, "stopped");
  assert.equal(step("scan", phone, fresh).stage, "password");
});

test("lost replies and a late cancel do not contradict an existing decision", () => {
  const { desktop, mobile } = fixture();
  for (const action of ["scan", "request"]) {
    const first = mobile(action);
    assert.deepEqual(mobile(action), first);
  }
  assert.equal(desktop("approve").stage, "sending");
  assert.equal(desktop("approve").stage, "sending");
  assert.equal(mobile("cancel").stage, "paired");
  assert.equal(desktop("poll").stage, "paired");
});

test("an absent phone cannot leave the preview waiting forever", () => {
  const { desktop, mobile, expire } = fixture();
  mobile("scan");
  mobile("request");
  desktop("approve");
  expire();
  assert.equal(desktop("poll").stage, "stopped");
});

test("both screens stop at Berlin midnight before approval", () => {
  let time = Date.parse("2026-03-31T21:59:30Z");
  const step = pairingExample(() => time);
  const desk = randomUUID(), phone = randomUUID();
  const { id } = step("invite", desk);
  step("scan", phone, id);
  step("request", phone, id);
  time += 45_000;
  assert.equal(step("approve", desk, id).stage, "stopped");
  assert.equal(step("poll", phone, id).stage, "stopped");
});
